import asyncio
import re
from datetime import datetime, timezone
from uuid import uuid4

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field

from app.config import settings
from app.database import get_database
from app.database.profiles import find_candidate_profile
from app.dependencies import require_role


router = APIRouter(prefix="/api/candidate-assistant", tags=["Candidate Assistant"])


class ChatRequest(BaseModel):
    message: str = Field(min_length=1, max_length=2000)
    conversation_id: str | None = Field(default=None, max_length=80)


def _clean_message(value: str) -> str:
    return re.sub(r"\s+", " ", value or "").strip()[:2000]


async def _candidate_context(db, candidate_id: str) -> dict:
    applications = await db.applications.find({"candidate_id": candidate_id}).sort("created_at", -1).to_list(length=30)
    job_ids = list({item.get("job_id") for item in applications if item.get("job_id")})
    jobs = {}
    if job_ids:
        from bson import ObjectId

        object_ids = [ObjectId(value) for value in job_ids if ObjectId.is_valid(value)]
        jobs = {str(item["_id"]): item for item in await db.jobs.find({"_id": {"$in": object_ids}}).to_list(length=30)}

    application_rows = []
    app_ids = []
    for item in applications:
        app_id = str(item.get("_id", ""))
        app_ids.append(app_id)
        job = jobs.get(str(item.get("job_id")), {})
        application_rows.append({
            "job_title": job.get("title") or (item.get("job_snapshot") or {}).get("title") or "Job",
            "company": job.get("company_name") or (item.get("job_snapshot") or {}).get("company_name"),
            "application_status": item.get("status", "unknown"),
            "applied_at": item.get("created_at"),
        })

    assessments = await db.assessments.find({"candidate_id": candidate_id, "application_id": {"$in": app_ids}}).to_list(length=30) if app_ids else []
    assessment_rows = []
    for assessment in assessments:
        attempt = await db.assessment_attempts.find_one({"assessment_id": str(assessment["_id"]), "candidate_id": candidate_id})
        assessment_rows.append({
            "title": assessment.get("title", "Assessment"),
            "status": (attempt or {}).get("status", "not_started"),
            "result": (attempt or {}).get("result", "pending"),
            "percentage": (attempt or {}).get("percentage"),
        })

    profile = await find_candidate_profile(db, candidate_id) or {}
    # Only professional details useful for coaching are sent to the configured
    # AI provider. Contact details and resume files/raw text are never included.
    professional_profile = {
        "headline": profile.get("headline"),
        "skills": profile.get("technical_skills") or profile.get("skills") or [],
        "soft_skills": profile.get("soft_skills") or [],
        "education": profile.get("education") or [],
        "experience": profile.get("experience") or [],
        "projects": profile.get("projects") or [],
    }
    return {"applications": application_rows, "assessments": assessment_rows, "profile": professional_profile}


@router.get("/conversations")
async def list_conversations(user=Depends(require_role("candidate")), db=Depends(get_database)):
    candidate_id = str(user["_id"])
    cursor = db.candidate_ai_chats.find(
        {"candidate_id": candidate_id},
        {"_id": 0, "conversation_id": 1, "messages": 1, "updated_at": 1, "created_at": 1}
    ).sort("updated_at", -1)
    docs = await cursor.to_list(length=100)
    results = []
    for doc in docs:
        messages = doc.get("messages", [])
        if not messages:
            continue
        first_user = next((m.get("content", "") for m in messages if m.get("role") == "user"), "")
        title = first_user[:60] if first_user else "Conversation"
        results.append({
            "conversation_id": doc["conversation_id"],
            "title": title,
            "updated_at": doc.get("updated_at") or doc.get("created_at"),
            "message_count": len(messages),
            "last_message": messages[-1].get("content", "")[:80] if messages else "",
        })
    return results


@router.delete("/conversations/{conversation_id}")
async def delete_conversation(conversation_id: str, user=Depends(require_role("candidate")), db=Depends(get_database)):
    if not conversation_id or len(conversation_id) > 80:
        raise HTTPException(status_code=422, detail="Invalid conversation ID")
    result = await db.candidate_ai_chats.delete_one({"candidate_id": str(user["_id"]), "conversation_id": conversation_id})
    return {"message": "Conversation deleted", "conversation_id": conversation_id, "deleted": bool(result.deleted_count)}


@router.get("/history")
async def chat_history(conversation_id: str, user=Depends(require_role("candidate")), db=Depends(get_database)):
    if not conversation_id or len(conversation_id) > 80:
        raise HTTPException(status_code=422, detail="Invalid conversation ID")
    conversation = await db.candidate_ai_chats.find_one({"candidate_id": str(user["_id"]), "conversation_id": conversation_id})
    return {"conversation_id": conversation_id, "messages": (conversation or {}).get("messages", [])}


@router.delete("/history")
async def delete_chat_history(conversation_id: str, user=Depends(require_role("candidate")), db=Depends(get_database)):
    if not conversation_id or len(conversation_id) > 80:
        raise HTTPException(status_code=422, detail="Invalid conversation ID")
    result = await db.candidate_ai_chats.delete_one({"candidate_id": str(user["_id"]), "conversation_id": conversation_id})
    return {"message": "Chat history deleted", "conversation_id": conversation_id, "deleted": bool(result.deleted_count)}


@router.post("/chat")
async def send_chat(payload: ChatRequest, user=Depends(require_role("candidate")), db=Depends(get_database)):
    if not settings.gemini_api_key:
        raise HTTPException(status_code=503, detail="AI chat is not configured. Add GEMINI_API_KEY to the backend environment.")
    message = _clean_message(payload.message)
    if not message:
        raise HTTPException(status_code=422, detail="Enter a message to continue.")

    candidate_id = str(user["_id"])
    conversation_id = payload.conversation_id or str(uuid4())
    query = {"candidate_id": candidate_id, "conversation_id": conversation_id}
    record = await db.candidate_ai_chats.find_one(query)
    history = (record or {}).get("messages", [])[-12:]
    context = await _candidate_context(db, candidate_id)

    prompt = f"""You are SkillSphere's helpful career and platform assistant for a signed-in candidate.
Answer questions about SkillSphere, profile and resume management, job search, applications, and assessments.
Use the candidate's private context only to answer questions about that same candidate. Never claim an action was performed.
If a status or fact is not in the provided context, say you cannot see it. Do not invent application or assessment records.
Keep advice practical, clear, and respectful. Do not make hiring guarantees.

CURRENT CANDIDATE CONTEXT (only this authenticated candidate):
{context}

RECENT CONVERSATION:
{chr(10).join(f'{item.get("role", "user")}: {item.get("content", "")}' for item in history)}

CANDIDATE MESSAGE:
{message}
"""

    try:
        def generate():
            from google import genai

            client = genai.Client(api_key=settings.gemini_api_key)
            return client.models.generate_content(model=settings.gemini_model, contents=prompt)

        response = await asyncio.to_thread(generate)
        answer = (response.text or "").strip()
        if not answer:
            raise ValueError("AI provider returned an empty response")
    except Exception as exc:
        raise HTTPException(status_code=502, detail="The AI assistant could not respond right now. Please try again shortly.") from exc

    now = datetime.now(timezone.utc)
    messages = [*history, {"role": "user", "content": message, "created_at": now}, {"role": "assistant", "content": answer[:8000], "created_at": now}][-40:]
    await db.candidate_ai_chats.update_one(
        query,
        {"$set": {"messages": messages, "updated_at": now}, "$setOnInsert": {"candidate_id": candidate_id, "conversation_id": conversation_id, "created_at": now}},
        upsert=True,
    )
    return {"conversation_id": conversation_id, "answer": answer[:8000], "created_at": now}
