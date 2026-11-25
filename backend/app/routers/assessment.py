import asyncio
import json
import random
import re
import uuid
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import List

from bson import ObjectId
from fastapi import APIRouter, Depends, File, Form, HTTPException, Query, UploadFile, status
from fastapi.responses import FileResponse
from pymongo.errors import DuplicateKeyError

from app.config import settings
from app.database import get_database
from app.database.seed_questions import seed_question_bank
from app.dependencies import require_role
from app.services.notifications import create_notification
from app.services.pdf_question_parser import parse_and_validate_pdf_mcqs
from app.services.question_selection import select_balanced_questions
from app.services.recruiter_ai import _generate_gemini_response
from app.schemas.assessment import (
    PDFImportRequest,
    PDFImportResponse,
    PDFParseResponse,
    PDFQuestionItem,
    QuestionCreate,
    QuestionPublic,
    QuestionResponse,
    QuestionStatusUpdate,
    QuestionTopicSummary,
    QuestionUpdate,
    SubtopicCount,
    TopicCount,
    canonical_difficulty,
    DifficultyDistribution,
    QuestionAvailabilityRequest,
    QuestionAvailabilityResponse,
    AssessmentCreate,
    AssessmentUpdate,
    AssessmentResponse,
    AssessmentDetail,
    AssessmentCandidateView,
    AssessmentSubmit,
    CandidateSaveAnswer,
    CandidateAnswer,
    CandidateAssessmentSession,
    AttemptResponse,
    AttemptDetail,
    AssessmentResultSummary,
)

router = APIRouter(prefix="/api/assessment", tags=["Assessment"])


def serialize(doc: dict) -> dict:
    result = dict(doc)
    if "_id" in result:
        result["id"] = str(result.pop("_id"))
    return result


def question_text_key(text: str) -> str:
    return " ".join(text.casefold().split())


def parse_question_id(question_id: str) -> ObjectId:
    if not ObjectId.is_valid(question_id):
        raise HTTPException(status_code=400, detail="Invalid question ID")
    return ObjectId(question_id)


def parse_difficulty_filter(difficulty: str | None) -> str | None:
    if difficulty is None or not str(difficulty).strip():
        return None
    try:
        return canonical_difficulty(difficulty)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail="Difficulty must be Easy, Medium, or Hard") from exc


def question_filters(
    *,
    topic: str | None,
    subtopic: str | None,
    difficulty: str | None,
    search: str | None,
    active_only: bool,
    is_active: bool | None,
    topics: list[str] | str | None = None,
) -> dict:
    query: dict = {}
    clauses: list[dict] = []
    if active_only:
        clauses.append({"is_active": {"$ne": False}})
    elif is_active is not None:
        clauses.append({"is_active": is_active} if is_active else {"is_active": False})
    
    # Handle multiple topics or single topic
    topic_list = []
    if isinstance(topics, str) and topics.strip():
        topic_list = [t.strip() for t in topics.split(",") if t.strip()]
    elif isinstance(topics, (list, tuple, set)):
        topic_list = [str(t).strip() for t in topics if str(t).strip()]

    if topic_list:
        topic_clauses = []
        for t in topic_list:
            t_pat = f"^{re.escape(t)}$"
            topic_clauses.append({"topic": {"$regex": t_pat, "$options": "i"}})
            topic_clauses.append({"technology": {"$regex": t_pat, "$options": "i"}})
        clauses.append({"$or": topic_clauses})
    elif topic and topic.strip():
        pattern = f"^{re.escape(topic.strip())}$"
        clauses.append({"$or": [
            {"topic": {"$regex": pattern, "$options": "i"}},
            {"technology": {"$regex": pattern, "$options": "i"}},
        ]})
    if subtopic and subtopic.strip():
        clauses.append({"subtopic": {"$regex": f"^{re.escape(subtopic.strip())}$", "$options": "i"}})
    canonical = parse_difficulty_filter(difficulty)
    if canonical:
        clauses.append({"difficulty": {"$in": [canonical, canonical.lower()]}})
    if search and search.strip():
        s_pattern = re.escape(search.strip())
        clauses.append({"$or": [
            {"question_text": {"$regex": s_pattern, "$options": "i"}},
            {"topic": {"$regex": s_pattern, "$options": "i"}},
            {"subtopic": {"$regex": s_pattern, "$options": "i"}},
        ]})
    if clauses:
        query["$and"] = clauses
    return query


async def find_question_or_404(db, question_id: str, *, active_only: bool = False) -> dict:
    query: dict = {"_id": parse_question_id(question_id)}
    if active_only:
        query["is_active"] = {"$ne": False}
    doc = await db.question_bank.find_one(query)
    if not doc:
        raise HTTPException(status_code=404, detail="Question not found")
    return doc


async def reject_duplicate_question(db, text: str, exclude_id: ObjectId | None = None) -> str:
    key = question_text_key(text)
    text_pattern = r"^\s*" + r"\s+".join(re.escape(part) for part in text.split()) + r"\s*$"
    clauses = [
        {"question_text_key": key},
        {"question_text": {"$regex": text_pattern, "$options": "i"}},
    ]
    query: dict = {"$or": clauses}
    if exclude_id is not None:
        query = {"$and": [query, {"_id": {"$ne": exclude_id}}]}
    existing = await db.question_bank.find_one(query, {"_id": 1})
    if existing:
        raise HTTPException(status_code=409, detail="A question with the same text already exists")
    return key


def hide_answer_key(question: dict) -> dict:
    hidden = dict(question)
    hidden.pop("correct_answer", None)
    hidden.pop("explanation", None)
    hidden.pop("expected_answer", None)
    hidden.pop("question_text_key", None)
    return hidden


def candidate_safe_question(question: dict) -> dict:
    """Hide answer keys and internal difficulty metadata from candidates."""
    hidden = hide_answer_key(question)
    hidden.pop("difficulty", None)
    return hidden


async def record_application_assessment_result(db, application_id: str, new_status: str, now: datetime):
    if not ObjectId.is_valid(application_id):
        return
    application = await db.applications.find_one({"_id": ObjectId(application_id)}, {"status": 1})
    previous = (application or {}).get("status", "shortlisted")
    if previous == new_status:
        return
    await db.applications.update_one(
        {"_id": ObjectId(application_id)},
        {
            "$set": {"status": new_status, "updated_at": now},
            "$push": {"status_history": {"previous_status": previous, "new_status": new_status, "status": new_status, "at": now, "actor_role": "system", "actor_name": "Assessment system"}},
        },
    )


def normalize_assessment_question(raw: dict, index: int) -> dict:
    """Validate question snapshots; objective questions reuse the MCQ schema."""
    values = dict(raw)
    kind = str(values.get("question_type", "objective")).strip().lower()
    if kind == "subjective":
        topic = str(values.get("topic") or values.get("technology") or "General").strip()
        subtopic = str(values.get("subtopic") or values.get("category") or "General").strip()
        text = str(values.get("question_text", "")).strip()
        marks = float(values.get("marks", 1))
        if len(text) < 5 or marks <= 0 or marks > 100:
            raise ValueError(f"Question {index}: provide question text and positive marks")
        return {
            "question_type": "subjective", "topic": topic, "subtopic": subtopic,
            "difficulty": canonical_difficulty(values.get("difficulty", "Medium")),
            "question_text": text, "options": [], "correct_answer": None,
            "marks": marks, "explanation": "", "expected_answer": str(values.get("expected_answer", ""))[:5000],
        }
    if kind != "objective":
        raise ValueError(f"Question {index}: type must be objective or subjective")
    values["topic"] = values.get("topic") or values.get("technology") or "General"
    values["subtopic"] = values.get("subtopic") or values.get("category") or "General"
    values.setdefault("difficulty", "Medium")
    normalized = QuestionCreate.model_validate({key: values[key] for key in ("topic", "subtopic", "difficulty", "question_text", "options", "correct_answer", "marks", "explanation", "is_active") if key in values}).model_dump()
    normalized["question_type"] = "objective"
    return normalized


async def insert_question(db, payload: QuestionCreate) -> dict:
    key = await reject_duplicate_question(db, payload.question_text)
    now = datetime.now(timezone.utc)
    doc = {
        **payload.model_dump(),
        "question_text_key": key,
        "created_at": now,
        "updated_at": now,
    }
    try:
        inserted = await db.question_bank.insert_one(doc)
    except DuplicateKeyError as exc:
        raise HTTPException(status_code=409, detail="A question with the same text already exists") from exc
    doc["_id"] = inserted.inserted_id
    return doc


async def apply_question_update(db, question_id: str, payload: QuestionUpdate) -> dict:
    oid = parse_question_id(question_id)
    existing = await db.question_bank.find_one({"_id": oid})
    if not existing:
        raise HTTPException(status_code=404, detail="Question not found")
    update_data = {key: value for key, value in payload.model_dump(exclude_unset=True).items() if value is not None}
    if not update_data:
        raise HTTPException(status_code=400, detail="No fields to update")
    if "question_text" in update_data:
        update_data["question_text_key"] = await reject_duplicate_question(db, update_data["question_text"], oid)
    next_options = update_data.get("options", existing.get("options") or [])
    next_answer = update_data.get("correct_answer", existing.get("correct_answer"))
    labels = {opt.get("label") if isinstance(opt, dict) else opt.label for opt in next_options}
    if next_answer not in labels:
        raise HTTPException(status_code=400, detail="Correct answer must match one of the options")
    update_data["updated_at"] = datetime.now(timezone.utc)
    try:
        await db.question_bank.update_one({"_id": oid}, {"$set": update_data})
    except DuplicateKeyError as exc:
        raise HTTPException(status_code=409, detail="A question with the same text already exists") from exc
    return await db.question_bank.find_one({"_id": oid})


async def topic_summary(db, *, active_only: bool) -> QuestionTopicSummary:
    match = {"is_active": {"$ne": False}} if active_only else {}
    pipeline = [
        {"$match": match},
        {"$group": {
            "_id": {
                "topic": {"$ifNull": ["$topic", {"$ifNull": ["$technology", "General"]}]},
                "subtopic": {"$ifNull": ["$subtopic", "General"]},
            },
            "count": {"$sum": 1},
        }},
        {"$sort": {"_id.topic": 1, "_id.subtopic": 1}},
    ]

    cursor = await db.question_bank.aggregate(pipeline)
    rows = await cursor.to_list(length=1000)

    grouped: dict[str, list[SubtopicCount]] = {}
    for row in rows:
        topic = str((row.get("_id") or {}).get("topic") or "General")
        subtopic = str((row.get("_id") or {}).get("subtopic") or "General")
        grouped.setdefault(topic, []).append(SubtopicCount(subtopic=subtopic, count=row["count"]))
    topics = [
        TopicCount(topic=topic, count=sum(item.count for item in subtopics), subtopics=subtopics)
        for topic, subtopics in grouped.items()
    ]
    return QuestionTopicSummary(total=sum(topic.count for topic in topics), topics=topics)


# -----------------------------------------------------------
# Question Bank - Recruiter read-only access to the central bank
# -----------------------------------------------------------

@router.get("/question-bank/topics", response_model=QuestionTopicSummary)
async def recruiter_question_topics(
    user=Depends(require_role("recruiter", "admin")),
    db=Depends(get_database),
):
    return await topic_summary(db, active_only=True)


@router.get("/question-bank/questions", response_model=List[QuestionPublic])
async def recruiter_list_questions(
    user=Depends(require_role("recruiter", "admin")),
    db=Depends(get_database),
    topic: str | None = Query(default=None, max_length=100),
    topics: str | None = Query(default=None, description="Comma-separated topics list"),
    subtopic: str | None = Query(default=None, max_length=100),
    difficulty: str | None = Query(default=None),
    search: str | None = Query(default=None, max_length=200),
    skip: int = Query(default=0, ge=0),
    limit: int = Query(default=100, ge=1, le=500),
):
    query = question_filters(
        topic=topic, topics=topics, subtopic=subtopic, difficulty=difficulty, search=search,
        active_only=True, is_active=None,
    )
    cursor = db.question_bank.find(query, {"correct_answer": 0, "explanation": 0, "question_text_key": 0}).sort("created_at", -1).skip(skip).limit(limit)
    docs = await cursor.to_list(length=limit)
    return [QuestionPublic.model_validate(doc) for doc in docs]


@router.get("/question-bank/questions/{question_id}", response_model=QuestionPublic)
async def recruiter_get_question(
    question_id: str,
    user=Depends(require_role("recruiter", "admin")),
    db=Depends(get_database),
):
    doc = await find_question_or_404(db, question_id, active_only=True)
    return QuestionPublic.model_validate(hide_answer_key(doc))


# Recruiter-owned questions stay separate from the verified central bank.
@router.get("/question-bank/mine")
async def list_my_questions(user=Depends(require_role("recruiter")), db=Depends(get_database), search: str | None = Query(default=None, max_length=200), technology: str | None = None, difficulty: str | None = None):
    query = {"recruiter_id": str(user["_id"])}
    if technology:
        query["technology"] = {"$regex": re.escape(technology.strip()), "$options": "i"}
    if difficulty:
        query["difficulty"] = canonical_difficulty(difficulty)
    if search and search.strip():
        pattern = re.escape(search.strip())
        query["$or"] = [{key: {"$regex": pattern, "$options": "i"}} for key in ("question_text", "technology", "role", "category", "topic")]
    docs = await db.recruiter_questions.find(query).sort("updated_at", -1).to_list(length=500)
    return [serialize(doc) for doc in docs]


@router.post("/question-bank/mine", status_code=status.HTTP_201_CREATED)
async def create_my_question(payload: dict, user=Depends(require_role("recruiter")), db=Depends(get_database)):
    values = dict(payload)
    values["topic"] = values.get("topic") or values.get("technology") or values.get("category") or "General"
    values["subtopic"] = values.get("subtopic") or values.get("category") or values.get("topic") or "General"
    try:
        clean = QuestionCreate.model_validate({key: values[key] for key in ("topic", "subtopic", "difficulty", "question_text", "options", "correct_answer", "marks", "explanation", "is_active") if key in values}).model_dump()
    except Exception as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    now = datetime.now(timezone.utc)
    doc = {**clean, "technology": values.get("technology", clean["topic"]), "role": values.get("role", ""), "category": values.get("category", clean["topic"]), "recruiter_id": str(user["_id"]), "created_at": now, "updated_at": now}
    inserted = await db.recruiter_questions.insert_one(doc)
    doc["_id"] = inserted.inserted_id
    return serialize(doc)


@router.put("/question-bank/mine/{question_id}")
async def update_my_question(question_id: str, payload: dict, user=Depends(require_role("recruiter")), db=Depends(get_database)):
    if not ObjectId.is_valid(question_id):
        raise HTTPException(status_code=400, detail="Invalid question ID")
    existing = await db.recruiter_questions.find_one({"_id": ObjectId(question_id), "recruiter_id": str(user["_id"])})
    if not existing:
        raise HTTPException(status_code=404, detail="Question not found")
    values = {**existing, **payload}
    values["topic"] = values.get("topic") or values.get("technology") or "General"
    values["subtopic"] = values.get("subtopic") or values.get("category") or "General"
    try:
        clean = QuestionCreate.model_validate({key: values[key] for key in ("topic", "subtopic", "difficulty", "question_text", "options", "correct_answer", "marks", "explanation", "is_active") if key in values}).model_dump()
    except Exception as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    clean.update({key: payload.get(key, existing.get(key, "")) for key in ("technology", "role", "category")})
    clean["updated_at"] = datetime.now(timezone.utc)
    await db.recruiter_questions.update_one({"_id": existing["_id"], "recruiter_id": str(user["_id"])}, {"$set": clean})
    return serialize(await db.recruiter_questions.find_one({"_id": existing["_id"]}))


@router.delete("/question-bank/mine/{question_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_my_question(question_id: str, user=Depends(require_role("recruiter")), db=Depends(get_database)):
    if not ObjectId.is_valid(question_id):
        raise HTTPException(status_code=400, detail="Invalid question ID")
    result = await db.recruiter_questions.delete_one({"_id": ObjectId(question_id), "recruiter_id": str(user["_id"])})
    if not result.deleted_count:
        raise HTTPException(status_code=404, detail="Question not found")


@router.post("/questions/generate")
async def generate_assessment_questions(payload: dict, user=Depends(require_role("recruiter")), db=Depends(get_database)):
    job_id = str(payload.get("job_id", ""))
    if not ObjectId.is_valid(job_id):
        raise HTTPException(status_code=400, detail="Choose a job to generate questions for")
    job = await db.jobs.find_one({"_id": ObjectId(job_id), "recruiter_id": str(user["_id"])})
    if not job:
        raise HTTPException(status_code=404, detail="Job not found")
    from app.config import settings
    if not settings.gemini_api_key:
        raise HTTPException(status_code=503, detail="AI question generation is unavailable: Gemini API key is not configured.")
    count = max(1, min(50, int(payload.get("count", 10))))
    prompt = f'''Create exactly {count} original first-round technical MCQ questions for this job. Use the job title, description, domain/category, required skills, and requirements to tailor the content. Choose a balanced mix of easy, medium, and hard questions appropriate for a first-round screening. Return JSON object {{"questions":[{{"technology":"...","role":"...","category":"...","topic":"...","subtopic":"...","difficulty":"Easy|Medium|Hard","marks":1,"question_text":"...","options":[{{"label":"A","text":"..."}},{{"label":"B","text":"..."}},{{"label":"C","text":"..."}},{{"label":"D","text":"..."}}],"correct_answer":"A","explanation":"..."}}]}}. Four distinct plausible options, exactly one correct answer, and a concise explanation. Job: {json.dumps({k: job.get(k) for k in ("title", "description", "category", "domain", "industry", "required_skills", "preferred_skills", "requirements")}, default=str)}'''
    try:
        generated = await asyncio.to_thread(_generate_gemini_response, prompt)
        rows = generated.get("questions", [])
        if len(rows) != count:
            raise ValueError("The AI did not return the requested number of questions.")
        cleaned = []
        for row in rows:
            row["topic"] = row.get("topic") or row.get("technology") or "General"
            row["subtopic"] = row.get("subtopic") or row.get("category") or "General"
            cleaned.append(QuestionCreate.model_validate({key: row[key] for key in ("topic", "subtopic", "difficulty", "question_text", "options", "correct_answer", "marks", "explanation", "is_active") if key in row}).model_dump())
        return {"questions": cleaned, "source": "gemini", "job_id": job_id}
    except Exception as exc:
        raise HTTPException(status_code=502, detail=f"AI question generation failed: {exc}") from exc


@router.get("/templates")
async def list_assessment_templates(user=Depends(require_role("recruiter")), db=Depends(get_database)):
    docs = await db.assessment_templates.find({"recruiter_id": str(user["_id"])}).sort("updated_at", -1).to_list(length=300)
    return [serialize({**doc, "question_count": len(doc.get("question_snapshots", []))}) for doc in docs]


@router.post("/templates", status_code=status.HTTP_201_CREATED)
async def create_assessment_template(payload: dict, user=Depends(require_role("recruiter")), db=Depends(get_database)):
    job_id = str(payload.get("job_id", ""))
    if not ObjectId.is_valid(job_id):
        raise HTTPException(status_code=400, detail="Select one of your jobs")
    job = await db.jobs.find_one({"_id": ObjectId(job_id), "recruiter_id": str(user["_id"])})
    if not job:
        raise HTTPException(status_code=404, detail="Job not found")
    count = max(1, min(100, int(payload.get("question_count", 1))))
    marks_each = float(payload.get("marks_per_question", 1))
    if not 0 < marks_each <= 100:
        raise HTTPException(status_code=422, detail="Marks per question must be between 0 and 100")
    selected_docs = []
    if payload.get("question_data"):
        for idx, raw in enumerate(payload["question_data"]):
            try:
                question = normalize_assessment_question(raw, idx + 1)
            except Exception as exc:
                raise HTTPException(status_code=422, detail=f"Question {idx + 1}: {exc}") from exc
            question["_id"] = ObjectId()
            selected_docs.append(question)
    else:
        ids = payload.get("question_ids") or []
        if not ids:
            raise HTTPException(status_code=400, detail="Add or select questions before saving a draft")
        if len(ids) < count:
            raise HTTPException(status_code=422, detail="Select at least the requested number of questions")
        for qid in ids:
            if not ObjectId.is_valid(str(qid)):
                raise HTTPException(status_code=400, detail="Invalid question ID")
            q = await db.question_bank.find_one({"_id": ObjectId(qid), "is_active": {"$ne": False}})
            if not q:
                q = await db.recruiter_questions.find_one({"_id": ObjectId(qid), "recruiter_id": str(user["_id"]), "is_active": {"$ne": False}})
            if not q:
                raise HTTPException(status_code=404, detail=f"Question not found or not owned by you: {qid}")
            selected_docs.append(q)
    if len(selected_docs) > count:
        selected_docs = select_balanced_questions(selected_docs, count)
    if len(selected_docs) != count:
        raise HTTPException(status_code=422, detail="Question count must match the number of added/generated questions")
    randomize = True
    snapshots, _ = randomize_and_snapshot_questions(selected_docs)
    for q in snapshots:
        q["marks"] = marks_each
    distribution = {"easy": 34, "medium": 33, "hard": 33}
    title = str(payload.get("title", "")).strip()
    if len(title) < 3:
        raise HTTPException(status_code=422, detail="Assessment title must be at least 3 characters")
    duration = max(1, min(480, int(payload.get("duration_minutes", 30))))
    passing = float(payload.get("passing_marks", 0))
    total = count * marks_each
    if passing < 0 or passing >= total:
        raise HTTPException(status_code=422, detail="Passing marks must be less than total marks")
    now = datetime.now(timezone.utc)
    doc = {"recruiter_id": str(user["_id"]), "job_id": job_id, "job_title": job.get("title", ""), "title": title, "question_snapshots": snapshots, "question_ids": [q["id"] for q in snapshots], "question_count": count, "duration_minutes": duration, "marks_per_question": marks_each, "total_marks": total, "passing_marks": passing, "difficulty_distribution": distribution, "technology": str(payload.get("technology", "")).strip(), "topic": str(payload.get("topic", "")).strip(), "randomize": randomize, "status": "draft", "created_at": now, "updated_at": now}
    result = await db.assessment_templates.insert_one(doc)
    doc["_id"] = result.inserted_id
    return serialize(doc)


@router.patch("/templates/{template_id}")
async def update_assessment_template(template_id: str, payload: dict, user=Depends(require_role("recruiter")), db=Depends(get_database)):
    if not ObjectId.is_valid(template_id):
        raise HTTPException(status_code=400, detail="Invalid template ID")
    doc = await db.assessment_templates.find_one({"_id": ObjectId(template_id), "recruiter_id": str(user["_id"])})
    if not doc:
        raise HTTPException(status_code=404, detail="Assessment template not found")
    if doc.get("status") != "draft":
        raise HTTPException(status_code=409, detail="Only draft templates can be edited")
    allowed = {key: payload[key] for key in ("title", "duration_minutes", "passing_marks", "marks_per_question", "difficulty_distribution", "technology", "topic", "randomize") if key in payload}
    if "title" in allowed and len(str(allowed["title"]).strip()) < 3:
        raise HTTPException(status_code=422, detail="Assessment title must be at least 3 characters")
    if "duration_minutes" in allowed:
        allowed["duration_minutes"] = max(1, min(480, int(allowed["duration_minutes"])))
    if "passing_marks" in allowed:
        allowed["passing_marks"] = float(allowed["passing_marks"])
    if "marks_per_question" in allowed:
        allowed["marks_per_question"] = float(allowed["marks_per_question"])
    selected_docs = []
    if payload.get("question_data"):
        for idx, raw in enumerate(payload["question_data"]):
            try:
                q = normalize_assessment_question(raw, idx + 1)
            except Exception as exc:
                raise HTTPException(status_code=422, detail=f"Question {idx + 1}: {exc}") from exc
            q["_id"] = ObjectId()
            selected_docs.append(q)
    elif payload.get("question_ids") is not None:
        for qid in payload["question_ids"]:
            if not ObjectId.is_valid(str(qid)):
                raise HTTPException(status_code=400, detail="Invalid question ID")
            q = await db.question_bank.find_one({"_id": ObjectId(qid), "is_active": {"$ne": False}})
            if not q:
                q = await db.recruiter_questions.find_one({"_id": ObjectId(qid), "recruiter_id": str(user["_id"]), "is_active": {"$ne": False}})
            if not q:
                raise HTTPException(status_code=404, detail=f"Question not found or not owned by you: {qid}")
            selected_docs.append(q)
    if selected_docs:
        if len(selected_docs) > 100:
            raise HTTPException(status_code=422, detail="An assessment can have at most 100 questions")
        requested_count = max(1, min(100, int(payload.get("question_count", len(selected_docs)))))
        if requested_count > len(selected_docs):
            raise HTTPException(status_code=422, detail="Select at least the requested number of questions")
        if requested_count < len(selected_docs):
            selected_docs = select_balanced_questions(selected_docs, requested_count)
        randomize = True
        snapshots, _ = randomize_and_snapshot_questions(selected_docs)
        marks_each = float(payload.get("marks_per_question", doc.get("marks_per_question", 1)))
        for question in snapshots:
            question["marks"] = marks_each
        allowed.update({"question_snapshots": snapshots, "question_ids": [q["id"] for q in snapshots], "question_count": len(snapshots), "marks_per_question": marks_each, "total_marks": len(snapshots) * marks_each})
    elif "marks_per_question" in allowed:
        allowed["total_marks"] = int(doc.get("question_count", 0)) * allowed["marks_per_question"]
    total = float(allowed.get("total_marks", doc.get("total_marks", 0)))
    passing = allowed.get("passing_marks", doc.get("passing_marks", 0))
    if passing < 0 or passing >= total:
        raise HTTPException(status_code=422, detail="Passing marks must be less than total marks")
    # Legacy payloads may still carry this field; it is retained for stored-template compatibility.
    allowed.pop("difficulty_distribution", None)
    allowed["randomize"] = True
    allowed["updated_at"] = datetime.now(timezone.utc)
    allowed["questions_approved"] = False
    await db.assessment_templates.update_one({"_id": doc["_id"]}, {"$set": allowed, "$unset": {"approved_at": "", "approved_by": ""}})
    return serialize(await db.assessment_templates.find_one({"_id": doc["_id"]}))


@router.delete("/templates/{template_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_assessment_template(template_id: str, user=Depends(require_role("recruiter")), db=Depends(get_database)):
    if not ObjectId.is_valid(template_id):
        raise HTTPException(status_code=400, detail="Invalid template ID")
    result = await db.assessment_templates.delete_one({"_id": ObjectId(template_id), "recruiter_id": str(user["_id"]), "status": "draft"})
    if not result.deleted_count:
        raise HTTPException(status_code=409, detail="Draft template not found or already published")


@router.post("/templates/{template_id}/approve")
@router.post("/templates/{template_id}/publish")
async def approve_assessment_template(template_id: str, user=Depends(require_role("recruiter")), db=Depends(get_database)):
    if not ObjectId.is_valid(template_id):
        raise HTTPException(status_code=400, detail="Invalid template ID")
    result = await db.assessment_templates.update_one(
        {"_id": ObjectId(template_id), "recruiter_id": str(user["_id"]), "status": "draft"},
        {"$set": {"status": "published", "questions_approved": True, "approved_by": str(user["_id"]), "approved_at": datetime.now(timezone.utc), "published_at": datetime.now(timezone.utc), "updated_at": datetime.now(timezone.utc)}},
    )
    if not result.modified_count:
        template = await db.assessment_templates.find_one({"_id": ObjectId(template_id), "recruiter_id": str(user["_id"]), "status": "draft"})
        if not template:
            raise HTTPException(status_code=404, detail="Draft assessment not found")
        if template.get("questions_approved"):
            return {"id": template_id, "questions_approved": True}
        raise HTTPException(status_code=409, detail="Assessment could not be approved")
    return {"id": template_id, "status": "published", "questions_approved": True}


@router.post("/templates/{template_id}/assign")
async def assign_assessment_template(template_id: str, payload: dict, user=Depends(require_role("recruiter")), db=Depends(get_database)):
    if not ObjectId.is_valid(template_id):
        raise HTTPException(status_code=400, detail="Invalid template ID")
    template = await db.assessment_templates.find_one({"_id": ObjectId(template_id), "recruiter_id": str(user["_id"])})
    if not template:
        raise HTTPException(status_code=404, detail="Assessment template not found")
    if not template.get("questions_approved"):
        raise HTTPException(status_code=409, detail="Preview and approve the assessment questions before publishing")
    job = await db.jobs.find_one({"_id": ObjectId(template["job_id"]), "recruiter_id": str(user["_id"])})
    if not job:
        raise HTTPException(status_code=404, detail="Job not found")
    ids = list(dict.fromkeys(str(value) for value in payload.get("application_ids", [])))
    if not ids:
        raise HTTPException(status_code=422, detail="Select at least one shortlisted candidate")
    assigned, skipped = [], []
    now = datetime.now(timezone.utc)
    for app_id in ids:
        if not ObjectId.is_valid(app_id):
            continue
        application = await db.applications.find_one({"_id": ObjectId(app_id), "job_id": template["job_id"], "status": "shortlisted"})
        if not application:
            skipped.append(app_id)
            continue
        existing = await db.assessments.find_one({"application_id": app_id})
        if existing:
            skipped.append(app_id)
            continue
        snapshots = [dict(q) for q in template["question_snapshots"]]
        snapshots, answer_key = randomize_and_snapshot_questions(snapshots)
        deadline = now + timedelta(days=7)
        candidate_id = str(application.get("candidate_id", ""))
        assessment = {"application_id": app_id, "candidate_id": candidate_id, "job_id": template["job_id"], "recruiter_id": str(user["_id"]), "template_id": str(template["_id"]), "title": template["title"], "instructions": "Complete all questions within the time limit.", "total_questions": len(snapshots), "total_marks": template["total_marks"], "passing_marks": template["passing_marks"], "duration_minutes": template["duration_minutes"], "deadline": deadline, "status": "sent", "selected_topics": [template.get("topic", "")], "selected_subtopics": [], "question_ids": [q["id"] for q in snapshots], "question_snapshots": snapshots, "answer_key": answer_key, "created_at": now, "updated_at": now, "sent_at": now}
        inserted = await db.assessments.insert_one(assessment)
        assessment_id = str(inserted.inserted_id)
        await db.assessment_attempts.insert_one({"assessment_id": assessment_id, "candidate_id": candidate_id, "status": "not_started", "started_at": None, "submitted_at": None, "obtained_marks": None, "total_marks": template["total_marks"], "passing_marks": template["passing_marks"], "result": "pending", "evaluated_at": None, "answers": [], "created_at": now, "updated_at": now})
        await create_notification(db, candidate_id, "First Round Assessment Invited", f"You have been invited to take the '{template['title']}' assessment.", "assessment_invited", assessment_id, "/candidate/assessments")
        assigned.append(app_id)
    if assigned:
        await db.assessment_templates.update_one({"_id": template["_id"]}, {"$set": {"status": "published", "published_at": now, "updated_at": now}, "$addToSet": {"assigned_application_ids": {"$each": assigned}}})
    return {"assigned_application_ids": assigned, "skipped_application_ids": skipped, "publication_status": "published" if assigned else template.get("status", "draft")}


# -----------------------------------------------------------
# Question Bank - Admin management of the central bank
# -----------------------------------------------------------

admin_question_router = APIRouter(prefix="/api/admin/question-bank", tags=["Question Bank"])


@admin_question_router.post("/pdf/parse", response_model=PDFParseResponse)
async def admin_parse_pdf_questions(
    file: UploadFile = File(...),
    default_topic: str = Form(default=""),
    default_subtopic: str = Form(default=""),
    default_difficulty: str = Form(default="Medium"),
    user=Depends(require_role("admin")),
    db=Depends(get_database),
):
    """Uploads a PDF, extracts MCQ questions, checks validation and duplicate status."""
    filename = file.filename or "uploaded_questions.pdf"
    if not filename.lower().endswith(".pdf") and file.content_type != "application/pdf":
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Only PDF files (.pdf) are supported.",
        )

    # Max 10MB file size guard
    max_bytes = 10 * 1024 * 1024
    content = await file.read()
    if len(content) > max_bytes:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"File exceeds maximum size of {max_bytes // (1024 * 1024)}MB.",
        )

    try:
        result = await parse_and_validate_pdf_mcqs(
            pdf_bytes=content,
            db=db,
            default_topic=default_topic,
            default_subtopic=default_subtopic,
            default_difficulty=default_difficulty,
        )
    except ValueError as exc:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc)) from exc
    except Exception as exc:
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=f"Error extracting questions from PDF: {str(exc)}",
        ) from exc

    return PDFParseResponse(
        filename=filename,
        total_extracted=result["total_extracted"],
        valid_count=result["valid_count"],
        invalid_count=result["invalid_count"],
        db_duplicate_count=result["db_duplicate_count"],
        file_duplicate_count=result["file_duplicate_count"],
        questions=result["questions"],
    )


@admin_question_router.get("/topics", response_model=QuestionTopicSummary)
async def admin_question_topics(
    user=Depends(require_role("admin")),
    db=Depends(get_database),
    active_only: bool = Query(default=False),
):
    return await topic_summary(db, active_only=active_only)


@admin_question_router.get("/questions", response_model=List[QuestionResponse])
async def admin_list_questions(
    user=Depends(require_role("admin")),
    db=Depends(get_database),
    topic: str | None = Query(default=None, max_length=100),
    topics: str | None = Query(default=None, description="Comma-separated topics list"),
    subtopic: str | None = Query(default=None, max_length=100),
    difficulty: str | None = Query(default=None),
    search: str | None = Query(default=None, max_length=200),
    is_active: bool | None = Query(default=None),
    skip: int = Query(default=0, ge=0),
    limit: int = Query(default=100, ge=1, le=500),
):
    query = question_filters(
        topic=topic, topics=topics, subtopic=subtopic, difficulty=difficulty, search=search,
        active_only=False, is_active=is_active,
    )
    cursor = db.question_bank.find(query, {"question_text_key": 0}).sort("created_at", -1).skip(skip).limit(limit)
    docs = await cursor.to_list(length=limit)
    return [QuestionResponse.model_validate(doc) for doc in docs]


@admin_question_router.get("/questions/{question_id}", response_model=QuestionResponse)
async def admin_get_question(
    question_id: str,
    user=Depends(require_role("admin")),
    db=Depends(get_database),
):
    return QuestionResponse.model_validate(await find_question_or_404(db, question_id))


# -----------------------------------------------------------
# Assessment Management - Automatic Question Generation & Storage
# -----------------------------------------------------------

def select_20_questions(all_eligible: list[dict], difficulty_dist: dict | None) -> list[dict]:
    if len(all_eligible) < 20:
        raise HTTPException(
            status_code=400,
            detail=f"Insufficient active questions in Question Bank for selected topics/subtopics. Found {len(all_eligible)} questions, but at least 20 are required.",
        )

    selected = select_balanced_questions(all_eligible, 20)

    if len(selected) != 20:
        raise HTTPException(
            status_code=400,
            detail=f"Unable to select exactly 20 questions. Found {len(selected)} eligible questions.",
        )

    return selected


def randomize_and_snapshot_questions(questions: list[dict]) -> tuple[list[dict], dict[str, str]]:
    shuffled_qs = list(questions)
    random.shuffle(shuffled_qs)

    snapshots = []
    answer_key = {}
    labels = ["A", "B", "C", "D"]

    for q in shuffled_qs:
        qid = str(q.get("_id") or q.get("id"))
        if q.get("question_type") == "subjective":
            snapshots.append({"id": qid, "question_type": "subjective", "question_text": q.get("question_text"), "options": [], "marks": float(q.get("marks", 1.0)), "difficulty": q.get("difficulty", "Medium"), "topic": q.get("topic", "General"), "subtopic": q.get("subtopic", "General"), "expected_answer": q.get("expected_answer", "")})
            continue
        orig_options = q.get("options", [])
        orig_correct = str(q.get("correct_answer", "A")).strip().upper()

        correct_text = None
        for opt in orig_options:
            lbl = opt.get("label") if isinstance(opt, dict) else opt.label
            txt = opt.get("text") if isinstance(opt, dict) else opt.text
            if str(lbl).strip().upper() == orig_correct:
                correct_text = txt
                break

        shuffled_opts = list(orig_options)
        random.shuffle(shuffled_opts)

        new_options = []
        new_correct_label = None
        for idx, opt in enumerate(shuffled_opts):
            lbl = labels[idx] if idx < len(labels) else "A"
            txt = opt.get("text") if isinstance(opt, dict) else opt.text
            new_options.append({"label": lbl, "text": txt})
            if correct_text is not None and txt == correct_text:
                new_correct_label = lbl

        if not new_correct_label:
            new_correct_label = orig_correct if orig_correct in labels else "A"

        answer_key[qid] = new_correct_label

        snapshot = {
            "id": qid,
            "question_type": "objective",
            "question_text": q.get("question_text"),
            "options": new_options,
            "marks": float(q.get("marks", 1.0)),
            "difficulty": q.get("difficulty", "Medium"),
            "topic": q.get("topic") or q.get("technology", "General"),
            "subtopic": q.get("subtopic", "General"),
            "correct_answer": new_correct_label,  # Protected backend-only
            "explanation": q.get("explanation", ""),  # Protected backend-only
        }
        snapshots.append(snapshot)

    return snapshots, answer_key


def snapshot_questions_in_order(questions: list[dict]) -> tuple[list[dict], dict[str, str]]:
    snapshots, answer_key = [], {}
    for question in questions:
        qid = str(question.get("_id") or question.get("id"))
        if question.get("question_type") == "subjective":
            snapshots.append({"id": qid, "question_type": "subjective", "question_text": question.get("question_text"), "options": [], "marks": float(question.get("marks", 1)), "difficulty": question.get("difficulty", "Medium"), "topic": question.get("topic", "General"), "subtopic": question.get("subtopic", "General"), "expected_answer": question.get("expected_answer", "")})
            continue
        options = question.get("options", [])
        answer = str(question.get("correct_answer", "A")).upper()
        normalized = [{"label": str(option.get("label", "")), "text": option.get("text", "")} for option in options]
        answer_key[qid] = answer
        snapshots.append({"id": qid, "question_type": "objective", "question_text": question.get("question_text"), "options": normalized, "marks": float(question.get("marks", 1)), "difficulty": question.get("difficulty", "Medium"), "topic": question.get("topic") or question.get("technology", "General"), "subtopic": question.get("subtopic", "General"), "correct_answer": answer, "explanation": question.get("explanation", "")})
    return snapshots, answer_key


@router.post("/question-bank/check-availability", response_model=QuestionAvailabilityResponse)
async def check_question_availability(
    payload: QuestionAvailabilityRequest,
    user=Depends(require_role("recruiter", "admin")),
    db=Depends(get_database),
):
    query_clauses = [{"is_active": {"$ne": False}}]

    if payload.topics:
        topic_clauses = []
        for t in payload.topics:
            t_pat = f"^{re.escape(t.strip())}$"
            topic_clauses.append({"topic": {"$regex": t_pat, "$options": "i"}})
            topic_clauses.append({"technology": {"$regex": t_pat, "$options": "i"}})
        query_clauses.append({"$or": topic_clauses})

    if payload.subtopics:
        sub_clauses = []
        for s in payload.subtopics:
            s_pat = f"^{re.escape(s.strip())}$"
            sub_clauses.append({"subtopic": {"$regex": s_pat, "$options": "i"}})
        query_clauses.append({"$or": sub_clauses})

    cursor = db.question_bank.find({"$and": query_clauses})
    docs = await cursor.to_list(length=1000)

    by_diff = {"Easy": 0, "Medium": 0, "Hard": 0}
    topics_found = set()
    subtopics_found = set()

    for doc in docs:
        d = canonical_difficulty(doc.get("difficulty", "Medium"))
        by_diff[d] = by_diff.get(d, 0) + 1
        t = doc.get("topic") or doc.get("technology")
        if t:
            topics_found.add(t)
        st = doc.get("subtopic")
        if st:
            subtopics_found.add(st)

    total = len(docs)
    return QuestionAvailabilityResponse(
        total_eligible=total,
        by_difficulty=by_diff,
        meets_minimum=(total >= 20),
        minimum_required=20,
        topics_found=sorted(list(topics_found)),
        subtopics_found=sorted(list(subtopics_found)),
    )


@router.post("/assessments", response_model=AssessmentResponse, status_code=status.HTTP_201_CREATED)
async def create_assessment(
    payload: AssessmentCreate,
    user=Depends(require_role("recruiter")),
    db=Depends(get_database),
):
    if not ObjectId.is_valid(payload.application_id):
        raise HTTPException(status_code=400, detail="Invalid application ID")
    
    application = await db.applications.find_one({"_id": ObjectId(payload.application_id)})
    if not application:
        raise HTTPException(status_code=404, detail="Application not found")

    # Verify recruiter ownership
    owned = False
    if application.get("recruiter_id") == str(user["_id"]):
        owned = True
    elif application.get("job_id") and ObjectId.is_valid(application["job_id"]):
        job = await db.jobs.find_one({"_id": ObjectId(application["job_id"]), "recruiter_id": str(user["_id"])})
        if job:
            owned = True
    if not owned:
        raise HTTPException(status_code=403, detail="You do not have permission to create an assessment for this application")

    if application.get("status") not in {"shortlisted", "under_review"}:
        raise HTTPException(status_code=400, detail="Only shortlisted or reviewed applications can receive an assessment")

    # Prevent duplicate assessment invitations for this application
    existing = await db.assessments.find_one({"application_id": payload.application_id})
    if existing:
        raise HTTPException(status_code=409, detail="An assessment already exists for this application")

    # Assessments use recruiter-authored or AI-generated questions when supplied;
    # otherwise retain the existing balanced 20-question central-bank flow.
    if payload.question_data:
        chosen_docs = []
        for index, raw in enumerate(payload.question_data):
            values = dict(raw)
            values["topic"] = values.get("topic") or values.get("technology") or "General"
            values["subtopic"] = values.get("subtopic") or values.get("category") or "General"
            try:
                question = QuestionCreate.model_validate({key: values[key] for key in ("topic", "subtopic", "difficulty", "question_text", "options", "correct_answer", "marks", "explanation", "is_active") if key in values}).model_dump()
            except Exception as exc:
                raise HTTPException(status_code=422, detail=f"Question {index + 1}: {exc}") from exc
            question["_id"] = ObjectId()
            chosen_docs.append(question)
    elif payload.question_ids:
        chosen_docs = []
        for qid in payload.question_ids:
            if not ObjectId.is_valid(qid):
                raise HTTPException(status_code=400, detail=f"Invalid question ID: {qid}")
            q = await db.question_bank.find_one({"_id": ObjectId(qid), "is_active": {"$ne": False}})
            if not q:
                q = await db.recruiter_questions.find_one({"_id": ObjectId(qid), "recruiter_id": str(user["_id"]), "is_active": {"$ne": False}})
            if not q:
                raise HTTPException(status_code=404, detail=f"Question not found, inactive, or not owned by you: {qid}")
            chosen_docs.append(q)
    else:
        query_clauses = [{"is_active": {"$ne": False}}]

        if payload.topics:
            topic_clauses = []
            for t in payload.topics:
                t_pat = f"^{re.escape(t.strip())}$"
                topic_clauses.append({"topic": {"$regex": t_pat, "$options": "i"}})
                topic_clauses.append({"technology": {"$regex": t_pat, "$options": "i"}})
            query_clauses.append({"$or": topic_clauses})

        if payload.subtopics:
            sub_clauses = []
            for s in payload.subtopics:
                s_pat = f"^{re.escape(s.strip())}$"
                sub_clauses.append({"subtopic": {"$regex": s_pat, "$options": "i"}})
            query_clauses.append({"$or": sub_clauses})

        eligible_cursor = db.question_bank.find({"$and": query_clauses})
        all_eligible = await eligible_cursor.to_list(length=1000)

        if len(all_eligible) < 20:
            raise HTTPException(
                status_code=400,
                detail=f"Insufficient active questions in Question Bank for selected topics/subtopics. Found {len(all_eligible)} active questions, but at least 20 are required."
            )

        chosen_docs = select_20_questions(all_eligible, None)

    # Randomize question and option order and produce frozen snapshots
    snapshots, answer_key = randomize_and_snapshot_questions(chosen_docs)

    calculated_total_marks = sum(s["marks"] for s in snapshots)
    total_marks = payload.total_marks if (payload.total_marks and payload.total_marks > 0) else calculated_total_marks

    if payload.passing_marks >= total_marks:
        raise HTTPException(
            status_code=400,
            detail=f"Passing marks ({payload.passing_marks}) must be less than total marks ({total_marks})"
        )

    now = datetime.now(timezone.utc)
    status_value = "sent" if payload.send_immediately else "draft"
    sent_at_value = now if payload.send_immediately else None

    doc = {
        "application_id": str(payload.application_id),
        "candidate_id": str(application["candidate_id"]),
        "job_id": str(application.get("job_id", "")),
        "recruiter_id": str(user["_id"]),
        "title": payload.title.strip(),
        "instructions": payload.instructions.strip(),
        "selected_topics": payload.topics,
        "selected_subtopics": payload.subtopics or [],
        "difficulty_distribution": payload.difficulty_distribution.model_dump() if payload.difficulty_distribution else {"Easy": 8, "Medium": 8, "Hard": 4},
        "duration_minutes": payload.duration_minutes,
        "deadline": payload.deadline,
        "total_questions": len(snapshots),
        "total_marks": total_marks,
        "passing_marks": payload.passing_marks,
        "question_ids": [s["id"] for s in snapshots],
        "question_snapshots": snapshots,
        "answer_key": answer_key,
        "status": status_value,
        "created_at": now,
        "updated_at": now,
        "sent_at": sent_at_value,
    }
    inserted = await db.assessments.insert_one(doc)
    doc["_id"] = inserted.inserted_id

    # If sent immediately, assign to candidate and send notification
    if payload.send_immediately:
        attempt_doc = {
            "assessment_id": str(doc["_id"]),
            "candidate_id": doc["candidate_id"],
            "status": "not_started",
            "started_at": None,
            "submitted_at": None,
            "obtained_marks": None,
            "total_marks": doc["total_marks"],
            "passing_marks": doc["passing_marks"],
            "result": "pending",
            "evaluated_at": None,
            "answers": [],
            "created_at": now,
            "updated_at": now,
        }
        await db.assessment_attempts.insert_one(attempt_doc)

        await db.applications.update_one(
            {"_id": ObjectId(payload.application_id)},
            {"$set": {"status": "shortlisted", "updated_at": now}}
        )

        await create_notification(
            db,
            doc["candidate_id"],
            "First Round Assessment Invited",
            f"You have been invited to take the '{doc['title']}' technical assessment.",
            "assessment_invited",
            str(doc["_id"]),
            "/candidate/assessments",
        )

    return AssessmentResponse.model_validate(serialize(doc))


@router.get("/assessments", response_model=List[AssessmentResponse])
async def list_assessments(
    user=Depends(require_role("recruiter")),
    db=Depends(get_database),
    status_filter: str | None = Query(default=None, alias="status"),
):
    query: dict = {"recruiter_id": str(user["_id"])}
    if status_filter:
        query["status"] = status_filter
    cursor = db.assessments.find(query).sort("created_at", -1)
    docs = await cursor.to_list(length=500)
    return [AssessmentResponse.model_validate(serialize(d)) for d in docs]


@router.get("/assessments/{assessment_id}", response_model=AssessmentDetail)
async def get_assessment(
    assessment_id: str,
    user=Depends(require_role("recruiter")),
    db=Depends(get_database),
):
    if not ObjectId.is_valid(assessment_id):
        raise HTTPException(status_code=400, detail="Invalid assessment ID")
    doc = await db.assessments.find_one({"_id": ObjectId(assessment_id), "recruiter_id": str(user["_id"])})
    if not doc:
        raise HTTPException(status_code=404, detail="Assessment not found")
    result = AssessmentDetail.model_validate(serialize(doc))
    questions = []
    if doc.get("question_snapshots"):
        for s in doc["question_snapshots"]:
            clean = dict(s)
            clean.pop("correct_answer", None)
            clean.pop("explanation", None)
            clean.pop("expected_answer", None)
            questions.append(clean)
    else:
        for qid in doc.get("question_ids", []):
            q = await db.question_bank.find_one({"_id": ObjectId(qid)}) if ObjectId.is_valid(qid) else None
            if q:
                questions.append(hide_answer_key(serialize(q)))
    result.questions = questions
    return result


@router.put("/assessments/{assessment_id}", response_model=AssessmentResponse)
async def update_assessment(
    assessment_id: str,
    payload: AssessmentUpdate,
    user=Depends(require_role("recruiter")),
    db=Depends(get_database),
):
    if not ObjectId.is_valid(assessment_id):
        raise HTTPException(status_code=400, detail="Invalid assessment ID")
    existing = await db.assessments.find_one({"_id": ObjectId(assessment_id), "recruiter_id": str(user["_id"])})
    if not existing:
        raise HTTPException(status_code=404, detail="Assessment not found")
    if existing.get("status") != "draft":
        raise HTTPException(status_code=409, detail="Only draft assessments can be edited")

    update_data = {k: v for k, v in payload.model_dump(exclude_unset=True).items() if v is not None}
    if not update_data:
        raise HTTPException(status_code=400, detail="No fields to update")

    if "question_ids" in update_data:
        valid_q_ids = []
        selected_docs = []
        for qid in update_data["question_ids"]:
            if not ObjectId.is_valid(qid):
                raise HTTPException(status_code=400, detail=f"Invalid question ID: {qid}")
            q = await db.question_bank.find_one({"_id": ObjectId(qid), "is_active": {"$ne": False}})
            if not q:
                q = await db.recruiter_questions.find_one({"_id": ObjectId(qid), "recruiter_id": str(user["_id"]), "is_active": {"$ne": False}})
            if not q:
                raise HTTPException(status_code=404, detail=f"Question not found or not owned by you: {qid}")
            valid_q_ids.append(qid)
            selected_docs.append(q)
        update_data["question_ids"] = valid_q_ids
        snapshots, answer_key = randomize_and_snapshot_questions(selected_docs)
        update_data["question_snapshots"] = snapshots
        update_data["answer_key"] = answer_key
        update_data["total_questions"] = len(snapshots)
        update_data["total_marks"] = sum(float(q.get("marks", 1)) for q in snapshots)
        if update_data.get("passing_marks", existing["passing_marks"]) >= update_data["total_marks"]:
            raise HTTPException(status_code=400, detail="Passing marks must be less than the selected questions' total marks")

    if "total_marks" in update_data or "passing_marks" in update_data:
        total = update_data.get("total_marks", existing["total_marks"])
        passing = update_data.get("passing_marks", existing["passing_marks"])
        if passing >= total:
            raise HTTPException(status_code=400, detail="Passing marks must be less than total marks")

    update_data["updated_at"] = datetime.now(timezone.utc)
    await db.assessments.update_one({"_id": ObjectId(assessment_id)}, {"$set": update_data})
    doc = await db.assessments.find_one({"_id": ObjectId(assessment_id)})
    return AssessmentResponse.model_validate(serialize(doc))


@router.delete("/assessments/{assessment_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_assessment(
    assessment_id: str,
    user=Depends(require_role("recruiter")),
    db=Depends(get_database),
):
    if not ObjectId.is_valid(assessment_id):
        raise HTTPException(status_code=400, detail="Invalid assessment ID")
    existing = await db.assessments.find_one({"_id": ObjectId(assessment_id), "recruiter_id": str(user["_id"])})
    if not existing:
        raise HTTPException(status_code=404, detail="Assessment not found")
    if existing.get("status") != "draft":
        raise HTTPException(status_code=409, detail="Only draft assessments can be deleted")
    await db.assessments.delete_one({"_id": ObjectId(assessment_id)})
    return None


@router.post("/assessments/{assessment_id}/send", response_model=AssessmentResponse)
async def send_assessment(
    assessment_id: str,
    user=Depends(require_role("recruiter")),
    db=Depends(get_database),
):
    if not ObjectId.is_valid(assessment_id):
        raise HTTPException(status_code=400, detail="Invalid assessment ID")
    assessment = await db.assessments.find_one({"_id": ObjectId(assessment_id), "recruiter_id": str(user["_id"])})
    if not assessment:
        raise HTTPException(status_code=404, detail="Assessment not found")
    if assessment.get("status") != "draft":
        raise HTTPException(status_code=409, detail="Only draft assessments can be sent")
    if not assessment.get("question_snapshots") and not assessment.get("question_ids"):
        raise HTTPException(status_code=400, detail="Assessment must have questions")

    now = datetime.now(timezone.utc)
    await db.assessments.update_one(
        {"_id": ObjectId(assessment_id)},
        {"$set": {"status": "sent", "sent_at": now, "updated_at": now}},
    )

    # Check if attempt already exists to prevent duplicate attempts
    existing_attempt = await db.assessment_attempts.find_one({"assessment_id": str(assessment["_id"])})
    if not existing_attempt:
        attempt_doc = {
            "assessment_id": str(assessment["_id"]),
            "candidate_id": assessment["candidate_id"],
            "status": "not_started",
            "started_at": None,
            "submitted_at": None,
            "obtained_marks": None,
            "total_marks": assessment["total_marks"],
            "passing_marks": assessment["passing_marks"],
            "result": "pending",
            "evaluated_at": None,
            "answers": [],
            "created_at": now,
            "updated_at": now,
        }
        await db.assessment_attempts.insert_one(attempt_doc)

    await db.applications.update_one(
        {"_id": ObjectId(assessment["application_id"])},
        {"$set": {"status": "shortlisted", "updated_at": now}},
    )

    await create_notification(
        db,
        assessment["candidate_id"],
        "First Round Assessment Invited",
        f"You have been invited to take the '{assessment['title']}' technical assessment.",
        "assessment_invited",
        str(assessment["_id"]),
        "/candidate/assessments",
    )

    doc = await db.assessments.find_one({"_id": ObjectId(assessment_id)})
    return AssessmentResponse.model_validate(serialize(doc))


# -----------------------------------------------------------
# Candidate Assessment Routes
# -----------------------------------------------------------

@router.get(
    "/candidate/assessments",
    response_model=List[AssessmentCandidateView],
)
async def candidate_list_assessments(
    user=Depends(require_role("candidate")),
    db=Depends(get_database),
):
    cursor = db.assessments.find({
        "candidate_id": str(user["_id"]),
        "status": {"$ne": "draft"},
    }).sort("created_at", -1)

    assessments = await cursor.to_list(length=500)
    results = []

    for assessment in assessments:
        attempt = await db.assessment_attempts.find_one({
            "assessment_id": str(assessment["_id"]),
            "candidate_id": str(user["_id"]),
        })

        assessment["attempt_status"] = (
            attempt.get("status", "not_started")
            if attempt else "not_started"
        )
        assessment["attempt_id"] = (
            str(attempt["_id"]) if attempt else None
        )
        assessment["started_at"] = (
            attempt.get("started_at") if attempt else None
        )
        assessment["submitted_at"] = (
            attempt.get("submitted_at") if attempt else None
        )
        assessment["obtained_marks"] = (
            attempt.get("obtained_marks") if attempt else None
        )
        assessment["result"] = (
            attempt.get("result", "pending") if attempt else "pending"
        )

        results.append(
            AssessmentCandidateView.model_validate(serialize(assessment))
        )

    return results


@router.get("/candidate/assessments/{assessment_id}", response_model=AssessmentCandidateView)
async def candidate_get_assessment(
    assessment_id: str,
    user=Depends(require_role("candidate")),
    db=Depends(get_database),
):
    if not ObjectId.is_valid(assessment_id):
        raise HTTPException(status_code=400, detail="Invalid assessment ID")
    assessment = await db.assessments.find_one({
        "_id": ObjectId(assessment_id),
        "candidate_id": str(user["_id"]),
        "status": {"$ne": "draft"},
    })
    if not assessment:
        raise HTTPException(status_code=404, detail="Assessment not found")
    return AssessmentCandidateView.model_validate(serialize(assessment))


@router.get("/candidate/assessments/{assessment_id}/questions")
async def candidate_get_questions(
    assessment_id: str,
    user=Depends(require_role("candidate")),
    db=Depends(get_database),
):
    if not ObjectId.is_valid(assessment_id):
        raise HTTPException(status_code=400, detail="Invalid assessment ID")
    assessment = await db.assessments.find_one({"_id": ObjectId(assessment_id), "candidate_id": str(user["_id"])})
    if not assessment:
        raise HTTPException(status_code=404, detail="Assessment not found")
    attempt = await db.assessment_attempts.find_one({"assessment_id": str(assessment["_id"]), "candidate_id": str(user["_id"])})
    if not attempt:
        raise HTTPException(status_code=404, detail="Assessment attempt not found")
    if not attempt.get("started_at") or not await db.proctoring_sessions.find_one({"assessment_id": str(assessment["_id"]), "candidate_id": str(user["_id"]), "consented_at": {"$exists": True}}):
        raise HTTPException(status_code=409, detail="Complete camera permission and recording consent before accessing assessment questions.")
    if attempt.get("status") == "submitted":
        raise HTTPException(status_code=409, detail="Assessment already submitted")
    if attempt.get("status") == "time_expired":
        raise HTTPException(status_code=409, detail="Assessment time has expired")

    questions = []
    if assessment.get("question_snapshots"):
        for s in assessment["question_snapshots"]:
            clean = dict(s)
            clean.pop("correct_answer", None)
            clean.pop("explanation", None)
            clean.pop("expected_answer", None)
            clean.pop("difficulty", None)
            questions.append(clean)
    else:
        for qid in assessment.get("question_ids", []):
            q = await db.question_bank.find_one({"_id": ObjectId(qid)}) if ObjectId.is_valid(qid) else None
            if q:
                questions.append(candidate_safe_question(serialize(q)))
    return {
        "questions": questions,
        "total_marks": assessment["total_marks"],
        "duration_minutes": assessment["duration_minutes"],
        "total_questions": len(questions),
    }


@router.get("/candidate/assessments/{assessment_id}/session", response_model=CandidateAssessmentSession)
async def candidate_get_assessment_session(
    assessment_id: str,
    user=Depends(require_role("candidate")),
    db=Depends(get_database),
):
    if not ObjectId.is_valid(assessment_id):
        raise HTTPException(status_code=400, detail="Invalid assessment ID")
    assessment = await db.assessments.find_one({"_id": ObjectId(assessment_id), "candidate_id": str(user["_id"])})
    if not assessment:
        raise HTTPException(status_code=404, detail="Assessment not found")
    if assessment.get("status") != "sent":
        raise HTTPException(status_code=400, detail="Assessment is not currently active")

    attempt = await db.assessment_attempts.find_one({"assessment_id": str(assessment["_id"]), "candidate_id": str(user["_id"])})
    if not attempt:
        raise HTTPException(status_code=404, detail="Assessment attempt not found")
    if attempt.get("status") in {"submitted", "time_expired"}:
        raise HTTPException(status_code=409, detail=f"Assessment attempt already {attempt['status']}")
    proctoring = await db.proctoring_sessions.find_one({"assessment_id": str(assessment["_id"]), "candidate_id": str(user["_id"]), "consented_at": {"$exists": True}})
    if not proctoring:
        raise HTTPException(status_code=409, detail="Complete camera permission and recording consent before starting the assessment.")

    now = datetime.now(timezone.utc)
    started_at = attempt.get("started_at")
    if not started_at:
        # Auto-start if not started
        started_at = now
        await db.assessment_attempts.update_one(
            {"_id": attempt["_id"]},
            {"$set": {"status": "in_progress", "started_at": started_at, "updated_at": now}}
        )
    elif started_at.tzinfo is None:
        started_at = started_at.replace(tzinfo=timezone.utc)

    duration_seconds = int(assessment.get("duration_minutes", 30)) * 60
    elapsed_seconds = int((now - started_at).total_seconds())
    remaining_seconds = max(0, duration_seconds - elapsed_seconds)

    # Check deadline constraint
    deadline = assessment.get("deadline")
    if deadline and deadline.tzinfo is None:
        deadline = deadline.replace(tzinfo=timezone.utc)
    if deadline:
        deadline_remaining = max(0, int((deadline - now).total_seconds()))
        remaining_seconds = min(remaining_seconds, deadline_remaining)

    # Clean question snapshots without leaking answers or explanations
    questions = []
    if assessment.get("question_snapshots"):
        for s in assessment["question_snapshots"]:
            clean = dict(s)
            clean.pop("correct_answer", None)
            clean.pop("explanation", None)
            clean.pop("expected_answer", None)
            clean.pop("difficulty", None)
            questions.append(clean)
    else:
        for qid in assessment.get("question_ids", []):
            q = await db.question_bank.find_one({"_id": ObjectId(qid)}) if ObjectId.is_valid(qid) else None
            if q:
                questions.append(candidate_safe_question(serialize(q)))

    answers_map = {}
    for ans in attempt.get("answers", []):
        if ans.get("question_id"):
            answers_map[ans["question_id"]] = ans.get("selected_option") or ans.get("answer_text", "")

    return CandidateAssessmentSession(
        assessment_id=str(assessment["_id"]),
        attempt_id=str(attempt["_id"]),
        status=attempt.get("status", "in_progress"),
        started_at=started_at,
        duration_minutes=int(assessment.get("duration_minutes", 30)),
        remaining_seconds=remaining_seconds,
        deadline=assessment["deadline"],
        total_marks=float(assessment["total_marks"]),
        passing_marks=float(assessment["passing_marks"]),
        total_questions=len(questions),
        questions=questions,
        answers=answers_map,
        server_time=now,
    )


@router.post("/candidate/assessments/{assessment_id}/answer")
async def candidate_save_answer(
    assessment_id: str,
    payload: CandidateSaveAnswer,
    user=Depends(require_role("candidate")),
    db=Depends(get_database),
):
    if not ObjectId.is_valid(assessment_id):
        raise HTTPException(status_code=400, detail="Invalid assessment ID")
    assessment = await db.assessments.find_one({"_id": ObjectId(assessment_id), "candidate_id": str(user["_id"])})
    if not assessment:
        raise HTTPException(status_code=404, detail="Assessment not found")
    if payload.question_id not in {str(qid) for qid in assessment.get("question_ids", [])}:
        raise HTTPException(status_code=422, detail="Question is not part of this assessment")
    question = next((q for q in assessment.get("question_snapshots", []) if q.get("id") == payload.question_id), {})
    is_subjective = question.get("question_type") == "subjective"
    if is_subjective != (payload.answer_text is not None):
        raise HTTPException(status_code=422, detail="Answer format does not match the question type")

    attempt = await db.assessment_attempts.find_one({"assessment_id": str(assessment["_id"]), "candidate_id": str(user["_id"])})
    if not attempt:
        raise HTTPException(status_code=404, detail="Assessment attempt not found")
    if not await db.proctoring_sessions.find_one({"assessment_id": str(assessment["_id"]), "candidate_id": str(user["_id"]), "consented_at": {"$exists": True}}):
        raise HTTPException(status_code=409, detail="Camera consent is required before saving answers.")
    if not attempt.get("started_at"):
        raise HTTPException(status_code=409, detail="Start the assessment before saving answers")
    if attempt.get("status") in {"submitted", "time_expired"}:
        raise HTTPException(status_code=409, detail="Assessment has already ended. Answers cannot be modified.")

    now = datetime.now(timezone.utc)
    started_at = attempt.get("started_at")
    if started_at:
        if started_at.tzinfo is None:
            started_at = started_at.replace(tzinfo=timezone.utc)
        duration_seconds = int(assessment.get("duration_minutes", 30)) * 60
        if (now - started_at).total_seconds() >= duration_seconds:
            raise HTTPException(status_code=409, detail="Assessment time has expired.")

    deadline = assessment.get("deadline")
    if deadline:
        if deadline.tzinfo is None:
            deadline = deadline.replace(tzinfo=timezone.utc)
        if now > deadline:
            raise HTTPException(status_code=409, detail="Assessment deadline has passed.")

    # Update or insert candidate's saved answer in attempt
    existing_answers = attempt.get("answers", [])
    updated_answers = []
    found = False
    for a in existing_answers:
        if a.get("question_id") == payload.question_id:
            updated_answers.append({"question_id": payload.question_id, "selected_option": payload.selected_option, "saved_at": now})
            found = True
        else:
            updated_answers.append(a)
    if not found:
        updated_answers.append({"question_id": payload.question_id, "selected_option": payload.selected_option, "answer_text": payload.answer_text, "saved_at": now})
    else:
        updated_answers = [
            ({"question_id": a["question_id"], "selected_option": payload.selected_option, "answer_text": payload.answer_text, "saved_at": now} if a.get("question_id") == payload.question_id else a)
            for a in updated_answers
        ]

    await db.assessment_attempts.update_one(
        {"_id": attempt["_id"]},
        {"$set": {"answers": updated_answers, "updated_at": now}}
    )
    return {"message": "Answer saved", "question_id": payload.question_id, "selected_option": payload.selected_option}


@router.post("/candidate/assessments/{assessment_id}/submit")
async def candidate_submit_assessment(
    assessment_id: str,
    payload: AssessmentSubmit,
    user=Depends(require_role("candidate")),
    db=Depends(get_database),
):
    if not ObjectId.is_valid(assessment_id):
        raise HTTPException(status_code=400, detail="Invalid assessment ID")
    assessment = await db.assessments.find_one({"_id": ObjectId(assessment_id), "candidate_id": str(user["_id"])})
    if not assessment:
        raise HTTPException(status_code=404, detail="Assessment not found")
    question_map = {q.get("id"): q for q in assessment.get("question_snapshots", [])}
    if not question_map:
        for question_id in assessment.get("question_ids", []):
            question_doc = await db.question_bank.find_one({"_id": ObjectId(question_id)}) if ObjectId.is_valid(question_id) else None
            if question_doc:
                question_map[str(question_doc["_id"])] = {**question_doc, "id": str(question_doc["_id"]), "question_type": "objective"}
    for answer in payload.answers:
        question = question_map.get(answer.question_id)
        if not question:
            raise HTTPException(status_code=422, detail="Answer contains a question outside this assessment")
        if (question.get("question_type") == "subjective") != (answer.answer_text is not None):
            raise HTTPException(status_code=422, detail="Answer format does not match the question type")

    attempt = await db.assessment_attempts.find_one({"assessment_id": str(assessment["_id"]), "candidate_id": str(user["_id"])})
    if not attempt:
        raise HTTPException(status_code=404, detail="Assessment attempt not found")
    if not await db.proctoring_sessions.find_one({"assessment_id": str(assessment["_id"]), "candidate_id": str(user["_id"]), "consented_at": {"$exists": True}}):
        raise HTTPException(status_code=409, detail="Camera consent is required before submitting an assessment.")
    if not attempt.get("started_at"):
        raise HTTPException(status_code=409, detail="Start the assessment before submitting")
    if attempt.get("status") == "submitted":
        raise HTTPException(status_code=409, detail="Assessment already submitted")
    if attempt.get("status") == "time_expired":
        raise HTTPException(status_code=409, detail="Assessment time has expired")

    now = datetime.now(timezone.utc)

    deadline = assessment.get("deadline")
    if deadline and deadline.tzinfo is None:
        deadline = deadline.replace(tzinfo=timezone.utc)

    started_at = attempt.get("started_at")
    if started_at and started_at.tzinfo is None:
        started_at = started_at.replace(tzinfo=timezone.utc)
    duration_elapsed = bool(
        started_at
        and (now - started_at).total_seconds()
        >= int(assessment.get("duration_minutes", 30)) * 60
    )
    if duration_elapsed or (deadline and now > deadline):
        await _evaluate_attempt(
            db, attempt, assessment, now, payload, time_expired=True
        )

        attempt_updated = await db.assessment_attempts.find_one(
            {"_id": attempt["_id"]}
        )

        if attempt_updated.get("result") == "pending":
            await create_notification(db, assessment["recruiter_id"], "Manual assessment review required", f"Subjective responses for '{assessment['title']}' need your review.", "assessment_manual_review", str(assessment["_id"]), "/recruiter/assessment-results")
            return {"status": "time_expired", "obtained_marks": attempt_updated.get("obtained_marks"), "total_marks": attempt_updated.get("total_marks"), "result": "pending", "message": "Submitted. Subjective responses are awaiting recruiter review."}

        new_app_status = (
            "round_1_cleared"
            if attempt_updated.get("result") == "cleared"
            else "round_1_not_cleared"
        )

        await record_application_assessment_result(db, assessment["application_id"], new_app_status, now)

        if attempt_updated.get("result") == "cleared":
            title = "Congratulations! Round 1 Cleared"
            message = "You have successfully cleared Round 1 and qualified for the next round."
            notification_type = "assessment_cleared"
        else:
            title = "Round 1 Not Cleared"
            message = "You have not qualified for the next round."
            notification_type = "assessment_result"

        await create_notification(
            db,
            assessment["candidate_id"],
            title,
            message,
            notification_type,
            str(assessment["_id"]),
            "/candidate/assessments",
        )

        await create_notification(
            db,
            assessment["recruiter_id"],
            "Candidate Assessment Time Expired",
            f"The assessment '{assessment['title']}' was automatically submitted after time expired.",
            "assessment_expired",
            str(assessment["_id"]),
            "/recruiter/assessment-results",
        )

        return {
            "status": "time_expired",
            "obtained_marks": attempt_updated.get("obtained_marks"),
            "total_marks": attempt_updated.get("total_marks"),
            "result": attempt_updated.get("result"),
            "message": "Time expired. Assessment auto-submitted and evaluated.",
        }

    await _evaluate_attempt(db, attempt, assessment, now, payload, time_expired=False)

    attempt_updated = await db.assessment_attempts.find_one({"_id": attempt["_id"]})
    if attempt_updated.get("result") == "pending":
        await create_notification(db, assessment["recruiter_id"], "Manual assessment review required", f"Subjective responses for '{assessment['title']}' need your review.", "assessment_manual_review", str(assessment["_id"]), "/recruiter/assessment-results")
        return {"status": "submitted", "obtained_marks": attempt_updated.get("obtained_marks"), "total_marks": attempt_updated.get("total_marks"), "result": "pending", "message": "Submitted. Subjective responses are awaiting recruiter review."}
    new_app_status = "round_1_cleared" if attempt_updated.get("result") == "cleared" else "round_1_not_cleared"
    await record_application_assessment_result(db, assessment["application_id"], new_app_status, now)

    if attempt_updated.get("result") == "cleared":
        await create_notification(
            db, assessment["candidate_id"],
            "Congratulations! Round 1 Cleared",
            "Congratulations! You have been selected for the next round. You have successfully cleared Round 1 – Technical Assessment.",
            "assessment_cleared", str(assessment["_id"]), "/candidate/assessments",
        )
    else:
        await create_notification(
            db, assessment["candidate_id"],
            "Round 1 Not Cleared",
            "Thank you for participating. Unfortunately, you have not qualified for the next round.",
            "assessment_result", str(assessment["_id"]), "/candidate/assessments",
        )

    await create_notification(
        db, assessment["recruiter_id"],
        "Assessment Submitted",
        f"A candidate has submitted the '{assessment['title']}' assessment.",
        "assessment_submitted", str(assessment["_id"]), "/recruiter/assessment-results",
    )

    return {
        "status": "submitted",
        "obtained_marks": attempt_updated.get("obtained_marks"),
        "total_marks": attempt_updated.get("total_marks"),
        "result": attempt_updated.get("result"),
    }


async def _evaluate_attempt(db, attempt, assessment, now: datetime, payload, time_expired: bool = False):
    """Evaluate candidate answers against correct answers (backend only).

    Idempotent: if the attempt has already been evaluated (status submitted/time_expired
    with evaluated_at set), this function returns immediately without re-evaluating.
    """
    # Guard against duplicate evaluation
    if attempt.get("evaluated_at") is not None:
        return

    answer_key: dict[str, str] = {}
    marks_by_qid: dict[str, float] = {}
    question_by_id: dict[str, dict] = {}
    total_q_count = 0

    if assessment.get("question_snapshots"):
        total_q_count = len(assessment["question_snapshots"])
        for s in assessment["question_snapshots"]:
            qid = s["id"]
            question_by_id[qid] = s
            if s.get("question_type", "objective") != "subjective" and qid not in answer_key:
                answer_key[qid] = s.get("correct_answer")
            marks_by_qid[qid] = float(s.get("marks", 1.0))
    else:
        question_ids = assessment.get("question_ids", [])
        total_q_count = len(question_ids)
        for qid in question_ids:
            q = await db.question_bank.find_one({"_id": ObjectId(qid)}) if ObjectId.is_valid(qid) else None
            if q:
                question_by_id[str(q["_id"])] = q
                answer_key[str(q["_id"])] = q.get("correct_answer")
                marks_by_qid[str(q["_id"])] = float(q.get("marks", 1.0))

    # Merge answers from payload or from attempt
    answers_to_evaluate = []
    if payload and payload.answers:
        answers_to_evaluate = [answer.model_dump(exclude_none=True) for answer in payload.answers]
    elif attempt.get("answers"):
        answers_to_evaluate = attempt["answers"]
    ans_map = {str(answer.get("question_id")): answer for answer in answers_to_evaluate if answer.get("question_id") in question_by_id}

    obtained = 0.0
    correct_count = 0
    incorrect_count = 0
    submitted_answers = []

    for qid, question in question_by_id.items():
        answer = ans_map.get(qid)
        if question.get("question_type") == "subjective":
            if answer and answer.get("answer_text", "").strip():
                submitted_answers.append({"question_id": qid, "answer_text": answer["answer_text"].strip(), "question_type": "subjective", "max_marks": marks_by_qid.get(qid, 1.0), "marks": 0.0, "manually_graded": False})
            continue
        correct_raw = answer_key.get(qid)
        if correct_raw is None:
            continue
        correct = str(correct_raw).strip().upper()
        selected = str(answer.get("selected_option", "")).strip().upper() if answer else ""
        marks = marks_by_qid.get(qid, 1.0)
        is_correct = bool(selected and selected == correct)

        if is_correct:
            obtained += marks
            correct_count += 1
        elif selected:
            incorrect_count += 1

        if answer:
            submitted_answers.append({
                "question_id": qid,
                "selected_option": selected,
                "question_type": "objective",
                "correct_answer": correct,
                "is_correct": is_correct,
                "marks": marks if is_correct else 0,
            })

    attempted_count = len(ans_map)
    unanswered_count = max(0, total_q_count - attempted_count)
    total_marks = float(assessment.get("total_marks", sum(marks_by_qid.values()) or 1.0))
    passing_marks = float(assessment.get("passing_marks", 0))
    subjective_pending = any(q.get("question_type") == "subjective" and not next((a.get("manually_graded") for a in submitted_answers if a.get("question_id") == qid), False) for qid, q in question_by_id.items())
    percentage = round((obtained / total_marks * 100), 2) if total_marks > 0 else 0.0
    result = "pending" if subjective_pending else "cleared" if obtained >= passing_marks else "not_cleared"

    await db.assessment_attempts.update_one(
        {"_id": attempt["_id"]},
        {
            "$set": {
                "status": "time_expired" if time_expired else "submitted",
                "submitted_at": now,
                "obtained_marks": obtained,
                "total_marks": total_marks,
                "passing_marks": passing_marks,
                "percentage": percentage,
                "total_questions": total_q_count,
                "attempted_count": attempted_count,
                "unanswered_count": unanswered_count,
                "correct_count": correct_count,
                "incorrect_count": incorrect_count,
                "manual_review_pending": subjective_pending,
                "result": result,
                "evaluated_at": now,
                "answers": submitted_answers,
                "updated_at": now,
            }
        },
    )


# -----------------------------------------------------------
# Recruiter Results Dashboard
# -----------------------------------------------------------

@router.get("/recruiter/results", response_model=List[AssessmentResultSummary])
async def recruiter_assessment_results(
    user=Depends(require_role("recruiter")),
    db=Depends(get_database),
):
    assessments = await db.assessments.find({"recruiter_id": str(user["_id"])}).sort("created_at", -1).to_list(length=500)
    results = []
    for a in assessments:
        attempt = await db.assessment_attempts.find_one({"assessment_id": str(a["_id"])})
        app = await db.applications.find_one({"_id": ObjectId(a["application_id"])}) if ObjectId.is_valid(a.get("application_id", "")) else None
        job = None
        candidate_user = None
        if app and ObjectId.is_valid(app.get("job_id", "")):
            job = await db.jobs.find_one({"_id": ObjectId(app["job_id"])})
        if app and ObjectId.is_valid(app.get("candidate_id", "")):
            candidate_user = await db.users.find_one({"_id": ObjectId(app["candidate_id"])})
        results.append(AssessmentResultSummary.model_validate(serialize({
            "id": str(a["_id"]),
            "application_id": a["application_id"],
            "candidate_id": a["candidate_id"],
            "candidate_name": candidate_user.get("full_name", "Unknown") if candidate_user else "Unknown",
            "job_title": job.get("title", "Unknown") if job else "Unknown",
            "company_name": job.get("company_name", "Unknown") if job else "Unknown",
            "assessment_title": a["title"],
            "status": a.get("status", "draft"),
            "attempt_status": attempt.get("status", "not_started") if attempt else "not_started",
            "obtained_marks": attempt.get("obtained_marks") if attempt else None,
            "percentage": attempt.get("percentage") if attempt else None,
            "total_marks": attempt.get("total_marks", a.get("total_marks", 0)) if attempt else a.get("total_marks", 0),
            "passing_marks": attempt.get("passing_marks", a.get("passing_marks", 0)) if attempt else a.get("passing_marks", 0),
            "started_at": attempt.get("started_at") if attempt else None,
            "result": attempt.get("result", "pending") if attempt else "pending",
            "correct_count": attempt.get("correct_count") if attempt else None,
            "incorrect_count": attempt.get("incorrect_count") if attempt else None,
            "unanswered_count": attempt.get("unanswered_count") if attempt else None,
            "submitted_at": attempt.get("submitted_at") if attempt else None,
            "evaluated_at": attempt.get("evaluated_at") if attempt else None,
        })))
    return results


@router.get("/recruiter/results/{assessment_id}", response_model=AttemptDetail)
async def recruiter_get_assessment_result(
    assessment_id: str,
    user=Depends(require_role("recruiter")),
    db=Depends(get_database),
):
    if not ObjectId.is_valid(assessment_id):
        raise HTTPException(status_code=400, detail="Invalid assessment ID")
    assessment = await db.assessments.find_one({"_id": ObjectId(assessment_id), "recruiter_id": str(user["_id"])})
    if not assessment:
        raise HTTPException(status_code=404, detail="Assessment not found")

    attempt = await db.assessment_attempts.find_one({"assessment_id": str(assessment["_id"])})
    if not attempt:
        application_id = str(assessment.get("application_id", ""))
        application = await db.applications.find_one({"_id": ObjectId(application_id)}) if ObjectId.is_valid(application_id) else None
        candidate_id = str(assessment.get("candidate_id") or (application or {}).get("candidate_id") or "")
        if not candidate_id:
            raise HTTPException(status_code=404, detail="Assessment candidate not found")
        snapshots = [serialize(question) for question in assessment.get("question_snapshots", [])]
        if not snapshots:
            for question_id in assessment.get("question_ids", []):
                question = await db.question_bank.find_one({"_id": ObjectId(question_id)}) if ObjectId.is_valid(str(question_id)) else None
                if question:
                    snapshots.append(serialize(question))
        return AttemptDetail.model_validate(serialize({
            "id": str(assessment["_id"]),
            "assessment_id": str(assessment["_id"]),
            "candidate_id": candidate_id,
            "status": "not_started",
            "started_at": None,
            "submitted_at": None,
            "obtained_marks": None,
            "total_marks": assessment.get("total_marks", 0),
            "passing_marks": assessment.get("passing_marks", 0),
            "result": "pending",
            "assessment_title": assessment.get("title", "Assessment"),
            "candidate_answers": [],
            "question_details": snapshots,
        }))

    candidate_user = await db.users.find_one({"_id": ObjectId(attempt["candidate_id"])}) if ObjectId.is_valid(attempt.get("candidate_id", "")) else None

    question_details = []
    if assessment.get("question_snapshots"):
        for s in assessment["question_snapshots"]:
            question_details.append(serialize(s))
    else:
        for qid in assessment.get("question_ids", []):
            q = await db.question_bank.find_one({"_id": ObjectId(qid)}) if ObjectId.is_valid(qid) else None
            if q:
                question_details.append(serialize(q))

    return AttemptDetail.model_validate(serialize({
        **attempt,
        "id": str(attempt["_id"]),
        "assessment_id": str(attempt["assessment_id"]),
        "assessment_title": assessment.get("title", "Assessment"),
        "candidate_id": str(attempt["candidate_id"]),
        "candidate_name": candidate_user.get("full_name", "Unknown") if candidate_user else "Unknown",
        "candidate_answers": [hide_answer_key(answer) for answer in attempt.get("answers", [])],
        "question_details": question_details,
    }))


@router.post("/recruiter/results/{assessment_id}/grade")
async def recruiter_grade_subjective_answers(assessment_id: str, payload: dict, user=Depends(require_role("recruiter")), db=Depends(get_database)):
    if not ObjectId.is_valid(assessment_id):
        raise HTTPException(status_code=400, detail="Invalid assessment ID")
    assessment = await db.assessments.find_one({"_id": ObjectId(assessment_id), "recruiter_id": str(user["_id"])})
    if not assessment:
        raise HTTPException(status_code=404, detail="Assessment not found")
    attempt = await db.assessment_attempts.find_one({"assessment_id": assessment_id})
    if not attempt or attempt.get("status") not in {"submitted", "time_expired"}:
        raise HTTPException(status_code=409, detail="Candidate must submit the assessment before grading")
    grades = payload.get("grades")
    if not isinstance(grades, list) or not grades:
        raise HTTPException(status_code=422, detail="Provide at least one subjective question score")
    snapshots = {q["id"]: q for q in assessment.get("question_snapshots", [])}
    answers = [dict(answer) for answer in attempt.get("answers", [])]
    seen_questions = set()
    for grade in grades:
        qid = str(grade.get("question_id", ""))
        if qid in seen_questions:
            raise HTTPException(status_code=422, detail="A question can only be graded once per request")
        seen_questions.add(qid)
        question = snapshots.get(qid)
        if not question or question.get("question_type") != "subjective":
            raise HTTPException(status_code=422, detail=f"Question {qid} is not a subjective question in this assessment")
        score = float(grade.get("score", -1))
        max_marks = float(question.get("marks", 1))
        if score < 0 or score > max_marks:
            raise HTTPException(status_code=422, detail=f"Score for question {qid} must be between 0 and {max_marks}")
        answer = next((item for item in answers if item.get("question_id") == qid), None)
        if answer is None:
            answer = {"question_id": qid, "question_type": "subjective", "answer_text": ""}
            answers.append(answer)
        answer.update({"question_type": "subjective", "marks": score, "max_marks": max_marks, "feedback": str(grade.get("feedback", ""))[:2000], "manually_graded": True, "graded_by": str(user["_id"]), "graded_at": datetime.now(timezone.utc)})
    subjective_ids = [qid for qid, question in snapshots.items() if question.get("question_type") == "subjective"]
    all_graded = all(any(answer.get("question_id") == qid and answer.get("manually_graded") for answer in answers) for qid in subjective_ids)
    objective_score = sum(float(answer.get("marks", 0)) for answer in answers if answer.get("question_type") != "subjective" and answer.get("is_correct"))
    manual_score = sum(float(answer.get("marks", 0)) for answer in answers if answer.get("question_type") == "subjective" and answer.get("manually_graded"))
    obtained = objective_score + manual_score
    total_marks = float(assessment.get("total_marks", 0))
    passing_marks = float(assessment.get("passing_marks", 0))
    result = ("cleared" if obtained >= passing_marks else "not_cleared") if all_graded else "pending"
    now = datetime.now(timezone.utc)
    await db.assessment_attempts.update_one({"_id": attempt["_id"]}, {"$set": {"answers": answers, "obtained_marks": obtained, "total_marks": total_marks, "passing_marks": passing_marks, "percentage": round(obtained / total_marks * 100, 2) if total_marks else 0, "result": result, "manual_review_pending": not all_graded, "evaluated_at": now if all_graded else attempt.get("evaluated_at"), "updated_at": now}})
    if all_graded:
        await record_application_assessment_result(db, assessment["application_id"], "round_1_cleared" if result == "cleared" else "round_1_not_cleared", now)
        title = "Round 1 Cleared" if result == "cleared" else "Round 1 Not Cleared"
        await create_notification(db, assessment["candidate_id"], title, f"Your assessment '{assessment['title']}' has been manually reviewed.", "assessment_result", assessment_id, "/candidate/assessment-results")
    return {"result": result, "obtained_marks": obtained, "total_marks": total_marks, "percentage": round(obtained / total_marks * 100, 2) if total_marks else 0, "manual_review_pending": not all_graded}


# -----------------------------------------------------------
# Candidate Results (secure, no answer key exposed)
# -----------------------------------------------------------

@router.get("/candidate/results/{assessment_id}", response_model=AttemptDetail)
async def candidate_get_assessment_result(
    assessment_id: str,
    user=Depends(require_role("candidate")),
    db=Depends(get_database),
):
    """Returns the candidate's own evaluated result.

    Correct answers and explanations are NEVER exposed to candidates.
    Only the recruiter's detail endpoint returns the full answer key.
    """
    if not ObjectId.is_valid(assessment_id):
        raise HTTPException(status_code=400, detail="Invalid assessment ID")
    assessment = await db.assessments.find_one({
        "_id": ObjectId(assessment_id),
        "candidate_id": str(user["_id"]),
    })
    if not assessment:
        raise HTTPException(status_code=404, detail="Assessment not found")

    attempt = await db.assessment_attempts.find_one({
        "assessment_id": str(assessment["_id"]),
        "candidate_id": str(user["_id"]),
    })
    if not attempt:
        raise HTTPException(status_code=404, detail="Assessment attempt not found")
    if attempt.get("status") not in {"submitted", "time_expired"}:
        raise HTTPException(status_code=400, detail="Assessment not yet evaluated")

    candidate_user = await db.users.find_one({"_id": ObjectId(attempt["candidate_id"])}) if ObjectId.is_valid(attempt.get("candidate_id", "")) else None

    question_details = []
    if assessment.get("question_snapshots"):
        for s in assessment["question_snapshots"]:
            question_details.append(candidate_safe_question(serialize(s)))
    else:
        for qid in assessment.get("question_ids", []):
            q = await db.question_bank.find_one({"_id": ObjectId(qid)}) if ObjectId.is_valid(qid) else None
            if q:
                question_details.append(candidate_safe_question(serialize(q)))

    # Candidate view: strip correct_answer and explanation from their own answers too
    safe_answers = []
    for answer in attempt.get("answers", []):
        safe = hide_answer_key(dict(answer))
        safe.pop("graded_by", None)
        safe.pop("graded_at", None)
        safe.pop("is_correct", None)
        safe_answers.append(safe)

    return AttemptDetail.model_validate(serialize({
        **attempt,
        "id": str(attempt["_id"]),
        "assessment_id": str(attempt["assessment_id"]),
        "assessment_title": assessment.get("title", "Assessment"),
        "candidate_id": str(attempt["candidate_id"]),
        "candidate_name": candidate_user.get("full_name", "Unknown") if candidate_user else "Unknown",
        "candidate_answers": safe_answers,
        "question_details": question_details,
    }))


# -----------------------------------------------------------
# Candidate proctoring sessions (private media files + Mongo metadata)
# -----------------------------------------------------------

PROCTORING_EVENTS = {
    "face_missing", "multiple_faces", "looking_away", "camera_disabled",
    "microphone_disabled", "tab_hidden", "camera_error", "recording_error",
    "recording_completed", "detector_unavailable",
}
MAX_PROCTORING_CHUNK_BYTES = 8 * 1024 * 1024


def _proctoring_file(storage_key: str) -> Path:
    base = Path(settings.proctoring_storage_directory).resolve()
    if not storage_key or Path(storage_key).name != storage_key or "/" in storage_key or "\\" in storage_key:
        raise HTTPException(status_code=404, detail="Recording not found")
    target = (base / storage_key).resolve()
    if base not in target.parents:
        raise HTTPException(status_code=404, detail="Recording not found")
    return target


@router.post("/candidate/assessments/{assessment_id}/proctoring/session")
async def start_proctoring_session(assessment_id: str, payload: dict, user=Depends(require_role("candidate")), db=Depends(get_database)):
    if payload.get("consent") is not True:
        raise HTTPException(status_code=422, detail="Explicit consent is required before proctoring or recording can begin.")
    if payload.get("camera_enabled") is not True:
        raise HTTPException(status_code=422, detail="Enable camera access before starting the assessment.")
    if not ObjectId.is_valid(assessment_id):
        raise HTTPException(status_code=400, detail="Invalid assessment ID")
    candidate_id = str(user["_id"])
    assessment = await db.assessments.find_one({"_id": ObjectId(assessment_id), "candidate_id": candidate_id, "status": "sent"})
    if not assessment:
        raise HTTPException(status_code=404, detail="Active assessment not found")
    attempt = await db.assessment_attempts.find_one({"assessment_id": assessment_id, "candidate_id": candidate_id})
    if not attempt or attempt.get("status") in {"submitted", "time_expired"}:
        raise HTTPException(status_code=409, detail="This assessment attempt cannot be started.")

    now = datetime.now(timezone.utc)
    deadline = assessment.get("deadline")
    if deadline and deadline.tzinfo is None:
        deadline = deadline.replace(tzinfo=timezone.utc)
    if deadline and now > deadline:
        raise HTTPException(status_code=409, detail="Assessment deadline has passed.")

    proctoring = await db.proctoring_sessions.find_one({"assessment_id": assessment_id, "candidate_id": candidate_id})
    recording_key = (proctoring or {}).get("recording_key") or f"{uuid.uuid4().hex}.webm"
    values = {
        "assessment_id": assessment_id,
        "attempt_id": str(attempt["_id"]),
        "candidate_id": candidate_id,
        "recruiter_id": str(assessment.get("recruiter_id", "")),
        "recording_key": recording_key,
        "recording_status": (proctoring or {}).get("recording_status", "starting"),
        "recording_content_type": "video/webm",
        "consented_at": now,
        "camera_enabled": True,
        "microphone_enabled": bool(payload.get("microphone_enabled")),
        "started_at": (proctoring or {}).get("started_at") or now,
        "updated_at": now,
        "review_required": bool((proctoring or {}).get("review_required", False)),
        "review_status": (proctoring or {}).get("review_status", "clear"),
    }
    if proctoring:
        await db.proctoring_sessions.update_one({"_id": proctoring["_id"]}, {"$set": values})
        session_id = str(proctoring["_id"])
    else:
        values.update({"events": [], "recording_bytes": 0, "created_at": now})
        inserted = await db.proctoring_sessions.insert_one(values)
        session_id = str(inserted.inserted_id)

    attempt_start = attempt.get("started_at") or now
    await db.assessment_attempts.update_one(
        {"_id": attempt["_id"]},
        {"$set": {"status": "in_progress", "started_at": attempt_start, "proctoring_session_id": session_id, "updated_at": now}},
    )
    Path(settings.proctoring_storage_directory).mkdir(parents=True, exist_ok=True)
    recording_path = _proctoring_file(recording_key)
    recording_path.touch(exist_ok=True)
    return {"session_id": session_id, "assessment_id": assessment_id, "consented_at": now, "events": (proctoring or {}).get("events", []), "recording_status": values["recording_status"]}


@router.post("/candidate/assessments/{assessment_id}/proctoring/events")
async def add_proctoring_event(assessment_id: str, payload: dict, user=Depends(require_role("candidate")), db=Depends(get_database)):
    event_type = str(payload.get("event_type", ""))[:40]
    if event_type not in PROCTORING_EVENTS:
        raise HTTPException(status_code=422, detail="Unsupported proctoring event")
    session = await db.proctoring_sessions.find_one({"assessment_id": assessment_id, "candidate_id": str(user["_id"])} )
    if not session:
        raise HTTPException(status_code=404, detail="Proctoring session not found")
    now = datetime.now(timezone.utc)
    event = {"event_type": event_type, "occurred_at": now, "client_timestamp": str(payload.get("client_timestamp", ""))[:60], "details": str(payload.get("details", ""))[:300]}
    review_required = event_type not in {"recording_completed", "detector_unavailable"}
    await db.proctoring_sessions.update_one(
        {"_id": session["_id"]},
        {"$push": {"events": {"$each": [event], "$slice": -500}}, "$set": {"updated_at": now, **({"review_required": True, "review_status": "pending_human_review"} if review_required else {})}},
    )
    if event_type == "recording_completed":
        await db.proctoring_sessions.update_one({"_id": session["_id"]}, {"$set": {"recording_status": "completed", "recording_completed_at": now}})
    return {"event": event, "review_required": bool(session.get("review_required")) or review_required, "review_status": "pending_human_review" if review_required else session.get("review_status", "clear")}


@router.post("/candidate/assessments/{assessment_id}/proctoring/recording")
async def append_proctoring_recording(assessment_id: str, chunk: UploadFile = File(...), user=Depends(require_role("candidate")), db=Depends(get_database)):
    session = await db.proctoring_sessions.find_one({"assessment_id": assessment_id, "candidate_id": str(user["_id"]), "recording_status": {"$in": ["starting", "recording"]}})
    if not session:
        raise HTTPException(status_code=404, detail="Active recording session not found")
    attempt = await db.assessment_attempts.find_one({"assessment_id": assessment_id, "candidate_id": str(user["_id"])})
    if not attempt or attempt.get("status") in {"submitted", "time_expired"}:
        raise HTTPException(status_code=409, detail="This assessment recording has ended.")
    if not (chunk.content_type or "").startswith(("video/webm", "video/mp4", "application/octet-stream")):
        raise HTTPException(status_code=415, detail="Unsupported recording format")
    data = await chunk.read(MAX_PROCTORING_CHUNK_BYTES + 1)
    if len(data) > MAX_PROCTORING_CHUNK_BYTES:
        raise HTTPException(status_code=413, detail="Recording segment is too large")
    max_bytes = max(1, settings.proctoring_max_recording_mb) * 1024 * 1024
    if int(session.get("recording_bytes", 0)) + len(data) > max_bytes:
        await db.proctoring_sessions.update_one({"_id": session["_id"]}, {"$set": {"recording_status": "size_limit_reached", "updated_at": datetime.now(timezone.utc)}})
        raise HTTPException(status_code=413, detail=f"Recording limit of {settings.proctoring_max_recording_mb} MB reached")
    path = _proctoring_file(session["recording_key"])
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("ab") as output:
        output.write(data)
    now = datetime.now(timezone.utc)
    normalized_type = "video/mp4" if (chunk.content_type or "").startswith("video/mp4") else "video/webm"
    await db.proctoring_sessions.update_one({"_id": session["_id"]}, {"$inc": {"recording_bytes": len(data)}, "$set": {"recording_status": "recording", "recording_content_type": normalized_type, "updated_at": now}})
    return {"bytes_received": len(data), "recording_bytes": int(session.get("recording_bytes", 0)) + len(data)}


async def _authorized_proctoring_session(assessment_id: str, user: dict, db, *, recruiter_only: bool = False):
    if not ObjectId.is_valid(assessment_id):
        raise HTTPException(status_code=400, detail="Invalid assessment ID")
    assessment_query = {"_id": ObjectId(assessment_id)}
    if user.get("role") == "recruiter":
        assessment_query["recruiter_id"] = str(user["_id"])
    elif user.get("role") not in {"admin", "candidate"}:
        raise HTTPException(status_code=403, detail="Insufficient permissions")
    if recruiter_only and user.get("role") not in {"admin", "recruiter"}:
        raise HTTPException(status_code=403, detail="Insufficient permissions")
    assessment = await db.assessments.find_one(assessment_query)
    if not assessment:
        raise HTTPException(status_code=404, detail="Assessment not found")
    query = {"assessment_id": assessment_id}
    if user.get("role") == "candidate":
        query["candidate_id"] = str(user["_id"])
    session = await db.proctoring_sessions.find_one(query)
    if not session:
        raise HTTPException(status_code=404, detail="Proctoring report not found")
    return assessment, session


@router.get("/candidate/assessments/{assessment_id}/proctoring/report")
async def candidate_proctoring_report(assessment_id: str, user=Depends(require_role("candidate")), db=Depends(get_database)):
    _, session = await _authorized_proctoring_session(assessment_id, user, db)
    return {key: session.get(key) for key in ("assessment_id", "started_at", "consented_at", "events", "recording_status", "recording_bytes", "review_required", "review_status")}


@router.get("/recruiter/results/{assessment_id}/proctoring")
async def recruiter_proctoring_report(assessment_id: str, user=Depends(require_role("recruiter", "admin")), db=Depends(get_database)):
    _, session = await _authorized_proctoring_session(assessment_id, user, db, recruiter_only=True)
    return {key: session.get(key) for key in ("assessment_id", "candidate_id", "started_at", "consented_at", "events", "recording_status", "recording_bytes", "review_required", "review_status", "reviewed_by", "reviewed_at", "review_notes")}


@router.get("/admin/proctoring")
async def admin_proctoring_reports(user=Depends(require_role("admin")), db=Depends(get_database)):
    sessions = await db.proctoring_sessions.find({}).sort("updated_at", -1).to_list(length=200)
    results = []
    for session in sessions:
        assessment_id = session.get("assessment_id", "")
        assessment = await db.assessments.find_one({"_id": ObjectId(assessment_id)}) if ObjectId.is_valid(assessment_id) else None
        candidate_id = session.get("candidate_id", "")
        candidate = await db.users.find_one({"_id": ObjectId(candidate_id)}, {"full_name": 1}) if ObjectId.is_valid(candidate_id) else None
        results.append({
            "assessment_id": assessment_id,
            "assessment_title": (assessment or {}).get("title", "Assessment"),
            "candidate_id": candidate_id,
            "candidate_name": (candidate or {}).get("full_name", "Candidate"),
            "started_at": session.get("started_at"),
            "consented_at": session.get("consented_at"),
            "events": session.get("events", []),
            "recording_status": session.get("recording_status"),
            "recording_bytes": session.get("recording_bytes", 0),
            "review_required": session.get("review_required", False),
            "review_status": session.get("review_status", "clear"),
        })
    return results


@router.get("/recruiter/results/{assessment_id}/proctoring/recording")
async def recruiter_proctoring_recording(assessment_id: str, user=Depends(require_role("recruiter", "admin")), db=Depends(get_database)):
    _, session = await _authorized_proctoring_session(assessment_id, user, db, recruiter_only=True)
    path = _proctoring_file(session.get("recording_key", ""))
    if not path.is_file() or path.stat().st_size == 0:
        raise HTTPException(status_code=404, detail="No recording is available")
    return FileResponse(path, media_type=session.get("recording_content_type", "video/webm"), filename=f"assessment-{assessment_id}-recording.webm", headers={"Cache-Control": "no-store", "X-Content-Type-Options": "nosniff"})


@router.patch("/recruiter/results/{assessment_id}/proctoring/review")
async def review_proctoring_report(assessment_id: str, payload: dict, user=Depends(require_role("recruiter")), db=Depends(get_database)):
    _, session = await _authorized_proctoring_session(assessment_id, user, db, recruiter_only=True)
    status_value = payload.get("review_status")
    if status_value not in {"reviewed_no_issue", "confirmed_issue", "needs_follow_up"}:
        raise HTTPException(status_code=422, detail="Choose a valid human review outcome")
    now = datetime.now(timezone.utc)
    notes = str(payload.get("review_notes", ""))[:2000]
    await db.proctoring_sessions.update_one({"_id": session["_id"]}, {"$set": {"review_status": status_value, "reviewed_by": str(user["_id"]), "reviewed_at": now, "review_notes": notes, "updated_at": now}})
    return {"review_status": status_value, "reviewed_at": now}
