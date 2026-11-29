import asyncio
import secrets
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any, Literal

from bson import ObjectId
from fastapi import APIRouter, Depends, File, HTTPException, Query, UploadFile, WebSocket, WebSocketDisconnect, status
from fastapi.responses import FileResponse
from pydantic import BaseModel, Field

from app.config import settings
from app.database import get_database
from app.dependencies import current_user, require_role, validate_user_session
from app.services.code_evaluator import evaluate_code_submission, evaluate_interview_solution
from app.services.code_executor import execute_code, run_test_cases
from app.services.notifications import create_notification
from app.utils.auth import decode_access_token


router = APIRouter(prefix="/api/interviews", tags=["Interviews"])
ws_router = APIRouter(tags=["Interview Signaling"])

ELIGIBLE_APPLICATION_STATUSES = {
    "accepted",
    "shortlisted",
    "round_1_cleared",
    "interview_scheduled",
    "selected",
}


class InterviewCreate(BaseModel):
    application_id: str = Field(..., min_length=12, max_length=64)
    scheduled_at: datetime
    duration_minutes: int = Field(default=30, ge=10, le=240)
    interview_type: Literal["Technical", "HR", "General"] = "Technical"
    instructions: str = Field(default="", max_length=3000)


class InterviewReschedule(BaseModel):
    scheduled_at: datetime
    duration_minutes: int = Field(default=30, ge=10, le=240)
    interview_type: Literal["Technical", "HR", "General"] | None = None
    instructions: str | None = Field(default=None, max_length=3000)


class InterviewCancel(BaseModel):
    reason: str = Field(default="", max_length=1000)


class InterviewComplete(BaseModel):
    private_feedback: str = Field(default="", max_length=5000)
    rating: int | None = Field(default=None, ge=1, le=5)
    recruiter_notes: str = Field(default="", max_length=5000)
    application_status: Literal["interview_scheduled", "selected", "rejected"] | None = None


class InterviewFeedbackUpdate(BaseModel):
    private_feedback: str = Field(default="", max_length=5000)
    rating: int | None = Field(default=None, ge=1, le=5)
    recruiter_notes: str = Field(default="", max_length=5000)


class CodeRunRequest(BaseModel):
    language: str = Field(..., min_length=1, max_length=32)
    code: str = Field(default="", max_length=50000)
    stdin: str = Field(default="", max_length=10000)
    sample_test_cases: list[dict[str, Any]] = Field(default_factory=list)


class CodingQuestionCreate(BaseModel):
    title: str = Field(default="Coding Question", max_length=200)
    description: str = Field(..., min_length=1, max_length=20000)


class CodeSubmitRequest(BaseModel):
    language: str = Field(..., min_length=1, max_length=32)
    code: str = Field(default="", max_length=50000)
    problem_title: str = Field(default="Live Coding Problem", max_length=200)
    problem_description: str = Field(default="", max_length=10000)
    sample_test_cases: list[dict[str, Any]] = Field(default_factory=list)
    hidden_test_cases: list[dict[str, Any]] = Field(default_factory=list)


class CodeSnapshotRequest(BaseModel):
    language: str = Field(..., min_length=1, max_length=32)
    code: str = Field(default="", max_length=50000)
    label: str = Field(default="Snapshot", max_length=120)


class InterviewEndRequest(BaseModel):
    latest_shared_code: str = Field(default="", max_length=50000)
    language: str = Field(default="python", min_length=1, max_length=32)


def _sanitize_problem_for_role(problem: dict | None, is_recruiter: bool) -> dict | None:
    if not problem:
        return None
    if is_recruiter:
        return problem
    cleaned = dict(problem)
    hidden = cleaned.get("hidden_test_cases") or []
    cleaned["hidden_test_cases_count"] = len(hidden)
    cleaned.pop("hidden_test_cases", None)
    return cleaned


def _utc(dt: datetime) -> datetime:
    if dt.tzinfo is None:
        return dt.replace(tzinfo=timezone.utc)
    return dt.astimezone(timezone.utc)


def _serialize_interview(doc: dict, include_private: bool = False) -> dict:
    now = datetime.now(timezone.utc)
    scheduled_at = doc.get("scheduled_at")
    expires_at = doc.get("expires_at")
    scheduled_in_future = bool(scheduled_at and _utc(scheduled_at) > now)
    link_expired = bool(expires_at and _utc(expires_at) <= now)
    can_reschedule = (
        doc.get("status") in {"scheduled", "rescheduled"}
        and scheduled_in_future
        and not link_expired
    )
    item = {
        "id": str(doc["_id"]),
        "room_code": doc.get("room_code", ""),
        "room_path": f"/interview/{doc.get('room_code', '')}",
        "application_id": str(doc.get("application_id", "")),
        "job_id": str(doc.get("job_id", "")),
        "job_title": doc.get("job_title", "Role"),
        "company_name": doc.get("company_name", ""),
        "recruiter_id": str(doc.get("recruiter_id", "")),
        "recruiter_name": doc.get("recruiter_name", "Recruiter"),
        "candidate_id": str(doc.get("candidate_id", "")),
        "candidate_name": doc.get("candidate_name", "Candidate"),
        "candidate_email": doc.get("candidate_email", ""),
        "interview_type": doc.get("interview_type", "Technical"),
        "scheduled_at": doc.get("scheduled_at"),
        "duration_minutes": doc.get("duration_minutes", 30),
        "expires_at": doc.get("expires_at"),
        "link_expired": link_expired,
        "can_reschedule": can_reschedule,
        "instructions": doc.get("instructions", ""),
        "status": doc.get("status", "scheduled"),
        "history": doc.get("history", []),
        "proctoring_logs": doc.get("proctoring_logs", []),
        "proctoring_warning_count": doc.get("proctoring_warning_count", 0),
        "code_submissions": doc.get("code_submissions", []),
        "code_snapshots": doc.get("code_snapshots", []),
        "ai_evaluations": doc.get("ai_evaluations", []),
        "final_coding_record": doc.get("final_coding_record"),
        "shared_problem": _sanitize_problem_for_role(doc.get("shared_problem"), include_private),
        "shared_questions": [
            _sanitize_problem_for_role(question, include_private)
            for question in (doc.get("shared_questions") or ([doc["shared_problem"]] if doc.get("shared_problem") else []))
        ],
        "created_at": doc.get("created_at"),
        "updated_at": doc.get("updated_at"),
        "completed_at": doc.get("completed_at"),
        "cancelled_at": doc.get("cancelled_at"),
    }
    if include_private:
        item["private_feedback"] = doc.get("private_feedback", "")
        item["rating"] = doc.get("rating")
        item["recruiter_notes"] = doc.get("recruiter_notes", "")
        item["recordings"] = doc.get("recordings", [])
    return item


async def _get_owned_application(application_id: str, recruiter_id: str, db):
    if not ObjectId.is_valid(application_id):
        raise HTTPException(status_code=400, detail="Invalid application ID")
    application = await db.applications.find_one({"_id": ObjectId(application_id)})
    if not application:
        raise HTTPException(status_code=404, detail="Application not found")
    job_id = str(application.get("job_id", ""))
    job = await db.jobs.find_one({"_id": ObjectId(job_id), "recruiter_id": recruiter_id}) if ObjectId.is_valid(job_id) else None
    if not job:
        raise HTTPException(status_code=403, detail="You do not have permission to manage this application")
    return application, job


@router.get("/eligible-candidates")
async def list_eligible_candidates(user=Depends(require_role("recruiter")), db=Depends(get_database)):
    recruiter_id = str(user["_id"])
    jobs = await db.jobs.find({"recruiter_id": recruiter_id}, {"_id": 1, "title": 1, "company_name": 1}).to_list(length=500)
    job_map = {str(j["_id"]): j for j in jobs}
    if not job_map:
        return []
    apps = await db.applications.find(
        {"job_id": {"$in": list(job_map.keys())}, "status": {"$in": list(ELIGIBLE_APPLICATION_STATUSES)}}
    ).sort("updated_at", -1).to_list(length=500)
    results = []
    for app in apps:
        cand_id = str(app.get("candidate_id", ""))
        cand_user = await db.users.find_one({"_id": ObjectId(cand_id)}, {"full_name": 1, "email": 1}) if ObjectId.is_valid(cand_id) else None
        job = job_map.get(str(app.get("job_id", "")), {})
        results.append({
            "application_id": str(app["_id"]),
            "job_id": str(app.get("job_id", "")),
            "job_title": job.get("title", "Role"),
            "company_name": job.get("company_name", ""),
            "candidate_id": cand_id,
            "candidate_name": (cand_user or {}).get("full_name") or "Candidate",
            "candidate_email": (cand_user or {}).get("email") or "",
            "application_status": app.get("status", ""),
        })
    return results


@router.post("", status_code=status.HTTP_201_CREATED)
async def schedule_in_app_interview(payload: InterviewCreate, user=Depends(require_role("recruiter")), db=Depends(get_database)):
    recruiter_id = str(user["_id"])
    application, job = await _get_owned_application(payload.application_id, recruiter_id, db)
    current_status = application.get("status", "submitted")
    if current_status not in ELIGIBLE_APPLICATION_STATUSES:
        raise HTTPException(
            status_code=400,
            detail=f"Interviews can only be scheduled for accepted or shortlisted candidates (current status: {current_status.replace('_', ' ')}).",
        )

    now = datetime.now(timezone.utc)
    scheduled_at = _utc(payload.scheduled_at)
    expires_at = scheduled_at + timedelta(minutes=payload.duration_minutes + 120)
    room_code = secrets.token_urlsafe(16)
    room_path = f"/interview/{room_code}"

    candidate_id = str(application.get("candidate_id", ""))
    candidate_user = await db.users.find_one({"_id": ObjectId(candidate_id)}, {"full_name": 1, "email": 1}) if ObjectId.is_valid(candidate_id) else None
    candidate_name = (candidate_user or {}).get("full_name") or "Candidate"
    candidate_email = (candidate_user or {}).get("email") or ""

    doc = {
        "room_code": room_code,
        "application_id": str(application["_id"]),
        "job_id": str(job["_id"]),
        "job_title": job.get("title", "Role"),
        "company_name": job.get("company_name", ""),
        "recruiter_id": recruiter_id,
        "recruiter_name": user.get("full_name", "Recruiter"),
        "candidate_id": candidate_id,
        "candidate_name": candidate_name,
        "candidate_email": candidate_email,
        "interview_type": payload.interview_type,
        "scheduled_at": scheduled_at,
        "duration_minutes": payload.duration_minutes,
        "expires_at": expires_at,
        "instructions": payload.instructions.strip(),
        "status": "scheduled",
        "private_feedback": "",
        "rating": None,
        "recruiter_notes": "",
        "history": [
            {
                "action": "scheduled",
                "at": now.isoformat(),
                "actor_id": recruiter_id,
                "actor_name": user.get("full_name", "Recruiter"),
                "details": f"{payload.interview_type} interview scheduled for {scheduled_at.strftime('%Y-%m-%d %H:%M UTC')}",
            }
        ],
        "created_at": now,
        "updated_at": now,
    }
    inserted = await db.interviews.insert_one(doc)
    doc["_id"] = inserted.inserted_id

    # Keep application.interview in sync without breaking existing application views
    app_interview = {
        "interview_id": str(doc["_id"]),
        "room_code": room_code,
        "room_path": room_path,
        "scheduled_at": scheduled_at.isoformat(),
        "duration_minutes": payload.duration_minutes,
        "interview_type": "online",
        "category": payload.interview_type,
        "instructions": payload.instructions.strip(),
        "status": "scheduled",
        "scheduled_by": recruiter_id,
        "updated_at": now.isoformat(),
    }
    app_updates = {"interview": app_interview, "updated_at": now}
    update_op = {"$set": app_updates}
    if current_status != "interview_scheduled":
        app_updates["status"] = "interview_scheduled"
        update_op["$push"] = {
            "status_history": {
                "previous_status": current_status,
                "new_status": "interview_scheduled",
                "status": "interview_scheduled",
                "at": now,
                "actor_id": recruiter_id,
                "actor_role": "recruiter",
                "actor_name": user.get("full_name", "Recruiter"),
            }
        }
    await db.applications.update_one({"_id": application["_id"]}, update_op)

    await create_notification(
        db,
        candidate_id,
        f"{payload.interview_type} Interview Scheduled",
        f"You have been invited to an in-app {payload.interview_type} interview for {job.get('title', 'a role')}. Join directly inside SkillSphere.",
        "interview_scheduled",
        str(doc["_id"]),
        room_path,
        email_context={
            "event_key": f"interview-scheduled:{doc['_id']}:{now.isoformat()}",
            "application_id": str(application["_id"]), "job_title": job.get("title", "Role"),
            "scheduled_at": scheduled_at, "duration_minutes": payload.duration_minutes,
            "interview_type": payload.interview_type,
            "details": [
                {"label": "Role", "value": job.get("title", "Role")},
                {"label": "Company", "value": job.get("company_name", "SkillSphere")},
                {"label": "Interview type", "value": payload.interview_type},
                {"label": "Scheduled for", "value": scheduled_at},
                {"label": "Duration", "value": f"{payload.duration_minutes} minutes"},
            ],
            "action_path": room_path, "action_label": "Open interview room",
        },
    )

    return _serialize_interview(doc, include_private=True)


@router.get("/records")
async def list_interview_records(user=Depends(require_role("recruiter")), db=Depends(get_database)):
    recruiter_id = str(user["_id"])
    # Query all of this recruiter's interviews and let the UI display each
    # available record type. This keeps legacy/partial records discoverable.
    docs = await db.interviews.find({"recruiter_id": recruiter_id}).sort("scheduled_at", -1).to_list(length=300)
    return [_serialize_interview(doc, include_private=True) for doc in docs]


@router.get("")
async def list_interviews(
    status_filter: str | None = Query(default=None, alias="status"),
    user=Depends(current_user),
    db=Depends(get_database),
):
    role = user.get("role")
    user_id = str(user["_id"])
    if role == "recruiter":
        query: dict = {"recruiter_id": user_id}
        include_private = True
    elif role == "candidate":
        query = {"candidate_id": user_id}
        include_private = False
    else:
        raise HTTPException(status_code=403, detail="Insufficient permissions")

    if status_filter and status_filter != "all":
        if status_filter == "upcoming":
            query["status"] = {"$in": ["scheduled", "rescheduled", "in_progress"]}
        else:
            query["status"] = status_filter

    docs = await db.interviews.find(query).sort("scheduled_at", -1).to_list(length=300)
    return [_serialize_interview(doc, include_private=include_private) for doc in docs]


@router.get("/room/{room_code}")
async def get_interview_room(room_code: str, user=Depends(current_user), db=Depends(get_database)):
    doc = await db.interviews.find_one({"room_code": room_code})
    if not doc:
        raise HTTPException(status_code=404, detail="Interview room not found")
    user_id = str(user["_id"])
    is_recruiter = str(doc.get("recruiter_id")) == user_id and user.get("role") == "recruiter"
    is_candidate = str(doc.get("candidate_id")) == user_id and user.get("role") == "candidate"
    if not (is_recruiter or is_candidate):
        raise HTTPException(status_code=403, detail="You do not have permission to join this interview room")
    if doc.get("status") == "cancelled":
        raise HTTPException(status_code=410, detail="This interview has been cancelled")
    if doc.get("status") == "completed":
        raise HTTPException(status_code=410, detail="This interview has already been completed")
    if doc.get("status") == "rejected":
        raise HTTPException(status_code=410, detail="This interview has been closed")

    now = datetime.now(timezone.utc)
    expires_at = doc.get("expires_at")
    if expires_at and now > _utc(expires_at):
        raise HTTPException(status_code=410, detail="This interview room link has expired")

    data = _serialize_interview(doc, include_private=is_recruiter)
    data["viewer_role"] = "recruiter" if is_recruiter else "candidate"
    return data


@router.patch("/{interview_id}/reschedule")
async def reschedule_interview(interview_id: str, payload: InterviewReschedule, user=Depends(require_role("recruiter")), db=Depends(get_database)):
    if not ObjectId.is_valid(interview_id):
        raise HTTPException(status_code=400, detail="Invalid interview ID")
    recruiter_id = str(user["_id"])
    doc = await db.interviews.find_one({"_id": ObjectId(interview_id), "recruiter_id": recruiter_id})
    if not doc:
        raise HTTPException(status_code=404, detail="Interview not found")
    now = datetime.now(timezone.utc)
    status_value = doc.get("status", "scheduled")
    current_scheduled_at = doc.get("scheduled_at")
    current_expires_at = doc.get("expires_at")
    if status_value not in {"scheduled", "rescheduled"}:
        raise HTTPException(status_code=409, detail="Only an upcoming interview can be rescheduled")
    if not current_scheduled_at or _utc(current_scheduled_at) <= now:
        raise HTTPException(status_code=409, detail="This interview is no longer upcoming and cannot be rescheduled")
    if current_expires_at and _utc(current_expires_at) <= now:
        raise HTTPException(status_code=409, detail="This interview link has expired and cannot be rescheduled")
    scheduled_at = _utc(payload.scheduled_at)
    if scheduled_at <= now:
        raise HTTPException(status_code=422, detail="Choose a future date and time for the rescheduled interview")
    expires_at = scheduled_at + timedelta(minutes=payload.duration_minutes + 120)
    interview_type = payload.interview_type or doc.get("interview_type", "Technical")
    instructions = payload.instructions.strip() if payload.instructions is not None else doc.get("instructions", "")

    history_entry = {
        "action": "rescheduled",
        "at": now.isoformat(),
        "actor_id": recruiter_id,
        "actor_name": user.get("full_name", "Recruiter"),
        "details": f"Rescheduled to {scheduled_at.strftime('%Y-%m-%d %H:%M UTC')} ({payload.duration_minutes} min)",
    }

    await db.interviews.update_one(
        {"_id": doc["_id"]},
        {
            "$set": {
                "scheduled_at": scheduled_at,
                "duration_minutes": payload.duration_minutes,
                "expires_at": expires_at,
                "interview_type": interview_type,
                "instructions": instructions,
                "status": "rescheduled",
                "updated_at": now,
            },
            "$push": {"history": history_entry},
        },
    )

    if ObjectId.is_valid(doc.get("application_id", "")):
        await db.applications.update_one(
            {"_id": ObjectId(doc["application_id"])},
            {
                "$set": {
                    "interview.scheduled_at": scheduled_at.isoformat(),
                    "interview.duration_minutes": payload.duration_minutes,
                    "interview.instructions": instructions,
                    "interview.status": "rescheduled",
                    "interview.updated_at": now.isoformat(),
                    "updated_at": now,
                }
            },
        )

    await create_notification(
        db,
        doc["candidate_id"],
        "Interview Rescheduled",
        f"Your {interview_type} interview for {doc.get('job_title', 'a role')} has been rescheduled.",
        "interview_scheduled",
        str(doc["_id"]),
        f"/interview/{doc['room_code']}",
        email_context={
            "event_key": f"interview-rescheduled:{doc['_id']}:{now.isoformat()}",
            "action": "rescheduled", "application_id": doc.get("application_id"),
            "job_title": doc.get("job_title", "Role"), "scheduled_at": scheduled_at,
            "duration_minutes": payload.duration_minutes, "interview_type": interview_type,
            "details": [
                {"label": "Role", "value": doc.get("job_title", "Role")},
                {"label": "Company", "value": doc.get("company_name", "SkillSphere")},
                {"label": "Interview type", "value": interview_type},
                {"label": "New time", "value": scheduled_at},
                {"label": "Duration", "value": f"{payload.duration_minutes} minutes"},
            ],
            "action_path": f"/interview/{doc['room_code']}", "action_label": "Open interview room",
        },
    )

    updated = await db.interviews.find_one({"_id": doc["_id"]})
    return _serialize_interview(updated, include_private=True)


@router.patch("/{interview_id}/cancel")
async def cancel_interview(interview_id: str, payload: InterviewCancel, user=Depends(require_role("recruiter")), db=Depends(get_database)):
    if not ObjectId.is_valid(interview_id):
        raise HTTPException(status_code=400, detail="Invalid interview ID")
    recruiter_id = str(user["_id"])
    doc = await db.interviews.find_one({"_id": ObjectId(interview_id), "recruiter_id": recruiter_id})
    if not doc:
        raise HTTPException(status_code=404, detail="Interview not found")
    if doc.get("status") in {"completed", "cancelled"}:
        raise HTTPException(status_code=409, detail=f"Interview is already {doc.get('status')}")

    now = datetime.now(timezone.utc)
    reason = payload.reason.strip()
    history_entry = {
        "action": "cancelled",
        "at": now.isoformat(),
        "actor_id": recruiter_id,
        "actor_name": user.get("full_name", "Recruiter"),
        "details": reason or "Interview cancelled by recruiter",
    }
    await db.interviews.update_one(
        {"_id": doc["_id"]},
        {
            "$set": {"status": "cancelled", "cancelled_at": now, "updated_at": now},
            "$push": {"history": history_entry},
        },
    )
    if ObjectId.is_valid(doc.get("application_id", "")):
        await db.applications.update_one(
            {"_id": ObjectId(doc["application_id"])},
            {"$set": {"interview.status": "cancelled", "interview.updated_at": now.isoformat(), "updated_at": now}},
        )

    await create_notification(
        db,
        doc["candidate_id"],
        "Interview Cancelled",
        f"Your {doc.get('interview_type', '')} interview for {doc.get('job_title', 'a role')} has been cancelled.",
        "interview_cancelled",
        str(doc["_id"]),
        "/candidate/interviews",
        email_context={
            "event_key": f"interview-cancelled:{doc['_id']}:{now.isoformat()}",
            "application_id": doc.get("application_id"), "job_title": doc.get("job_title", "Role"),
            "details": [
                {"label": "Role", "value": doc.get("job_title", "Role")},
                {"label": "Company", "value": doc.get("company_name", "SkillSphere")},
                {"label": "Previous time", "value": doc.get("scheduled_at")},
                {"label": "Reason", "value": reason or "Cancelled by recruiter"},
            ],
            "action_path": "/candidate/interviews", "action_label": "View my interviews",
        },
    )

    updated = await db.interviews.find_one({"_id": doc["_id"]})
    return _serialize_interview(updated, include_private=True)


@router.patch("/{interview_id}/complete")
async def complete_interview(interview_id: str, payload: InterviewComplete, user=Depends(require_role("recruiter")), db=Depends(get_database)):
    # Keep the route for older clients, but prevent manual status changes.
    # The live room end endpoint is the single source of interview completion.
    raise HTTPException(
        status_code=409,
        detail="Interview completion is recorded automatically when the live interview ends.",
    )


@router.patch("/{interview_id}/feedback")
async def update_interview_feedback(interview_id: str, payload: InterviewFeedbackUpdate, user=Depends(require_role("recruiter")), db=Depends(get_database)):
    if not ObjectId.is_valid(interview_id):
        raise HTTPException(status_code=400, detail="Invalid interview ID")
    recruiter_id = str(user["_id"])
    doc = await db.interviews.find_one({"_id": ObjectId(interview_id), "recruiter_id": recruiter_id})
    if not doc:
        raise HTTPException(status_code=404, detail="Interview not found")

    now = datetime.now(timezone.utc)
    await db.interviews.update_one(
        {"_id": doc["_id"]},
        {
            "$set": {
                "private_feedback": payload.private_feedback.strip(),
                "rating": payload.rating,
                "recruiter_notes": payload.recruiter_notes.strip(),
                "updated_at": now,
            }
        },
    )
    updated = await db.interviews.find_one({"_id": doc["_id"]})
    return _serialize_interview(updated, include_private=True)


async def _authorize_room_participant(room_code: str, user: dict, db):
    doc = await db.interviews.find_one({"room_code": room_code})
    if not doc:
        raise HTTPException(status_code=404, detail="Interview room not found")
    user_id = str(user["_id"])
    is_recruiter = str(doc.get("recruiter_id")) == user_id and user.get("role") == "recruiter"
    is_candidate = str(doc.get("candidate_id")) == user_id and user.get("role") == "candidate"
    if not (is_recruiter or is_candidate):
        raise HTTPException(status_code=403, detail="Unauthorized for this interview room")
    if doc.get("status") in {"cancelled", "completed", "rejected"}:
        raise HTTPException(status_code=410, detail="This interview room is closed")
    return doc, is_recruiter


@router.post("/room/{room_code}/code/run")
async def run_room_code(room_code: str, payload: CodeRunRequest, user=Depends(current_user), db=Depends(get_database)):
    await _authorize_room_participant(room_code, user, db)
    if payload.sample_test_cases:
        test_summary = await run_test_cases(
            payload.language,
            payload.code,
            payload.sample_test_cases,
            include_hidden_details=True,
        )
        res = {"mode": "sample_tests", "test_summary": test_summary}
    else:
        exec_result = await execute_code(payload.language, payload.code, payload.stdin)
        res = {"mode": "custom_input", "execution": exec_result}
    await room_manager.broadcast_room_event(room_code, {
        "type": "execution_output",
        "result": res,
        "language": payload.language,
        "run_by": user.get("full_name", "Participant"),
    })
    return res


@router.post("/room/{room_code}/questions")
async def add_room_coding_question(room_code: str, payload: CodingQuestionCreate, user=Depends(require_role("recruiter")), db=Depends(get_database)):
    doc, is_recruiter = await _authorize_room_participant(room_code, user, db)
    if not is_recruiter:
        raise HTTPException(status_code=403, detail="Only the recruiter can share coding questions")
    if not payload.description.strip():
        raise HTTPException(status_code=422, detail="Enter a coding question before sharing it")
    question = {
        "id": secrets.token_hex(8),
        "title": payload.title.strip() or "Coding Question",
        "description": payload.description.strip(),
        "sample_test_cases": [],
        "hidden_test_cases": [],
        "created_at": datetime.now(timezone.utc).isoformat(),
        "created_by": user.get("full_name", "Recruiter"),
    }
    saved_questions = doc.get("shared_questions") or ([doc["shared_problem"]] if doc.get("shared_problem") else [])
    if len(saved_questions) >= 50:
        raise HTTPException(status_code=409, detail="An interview can have at most 50 shared coding questions")
    question_title = payload.title.strip()
    if not question_title or question_title.lower() == "coding question":
        question_title = f"Question {len(saved_questions) + 1}"
    question["title"] = question_title
    saved_questions = [*saved_questions, question]
    await room_manager.update_questions(room_code, saved_questions, db)
    return {"question": question, "questions": saved_questions}


@router.post("/room/{room_code}/code/submit")
async def submit_room_code(room_code: str, payload: CodeSubmitRequest, user=Depends(require_role("recruiter")), db=Depends(get_database)):
    doc, is_recruiter = await _authorize_room_participant(room_code, user, db)
    if not is_recruiter:
        raise HTTPException(status_code=403, detail="Only the recruiter can perform final code evaluation")
    now = datetime.now(timezone.utc)

    # Combine sample + hidden test cases from shared problem if present, or payload
    shared = doc.get("shared_problem") or {}
    sample_cases = payload.sample_test_cases or shared.get("sample_test_cases") or []
    hidden_cases = shared.get("hidden_test_cases") or payload.hidden_test_cases or []
    all_cases = [
        {**tc, "is_hidden": False} for tc in sample_cases
    ] + [
        {**tc, "is_hidden": True} for tc in hidden_cases
    ]

    test_summary = (
        await run_test_cases(payload.language, payload.code, all_cases, include_hidden_details=is_recruiter)
        if all_cases
        else {"total": 0, "passed": 0, "failed": 0, "total_time": 0.0, "max_memory": 0, "results": []}
    )

    ai_eval = await evaluate_code_submission(
        payload.language,
        payload.code,
        payload.problem_title or shared.get("title") or "Live Coding Problem",
        payload.problem_description or shared.get("description") or "",
        test_summary,
    )

    submission_id = secrets.token_hex(6)
    submission_entry = {
        "id": submission_id,
        "submitted_at": now.isoformat(),
        "submitted_by": user.get("full_name", "Candidate"),
        "role": "recruiter" if is_recruiter else "candidate",
        "language": payload.language,
        "code": payload.code,
        "problem_title": payload.problem_title or shared.get("title") or "Live Coding Problem",
        "test_summary": test_summary,
        "evaluation": ai_eval,
    }
    eval_entry = {
        "id": secrets.token_hex(6),
        "submission_id": submission_id,
        "evaluated_at": now.isoformat(),
        "language": payload.language,
        "problem_title": submission_entry["problem_title"],
        **ai_eval,
    }

    final_record = {
        "problem_title": submission_entry["problem_title"],
        "language": payload.language,
        "code": payload.code,
        "test_summary": test_summary,
        "evaluation": ai_eval,
        "evaluated_at": now.isoformat(),
        "evaluated_by": user.get("full_name", "Recruiter"),
    }

    await db.interviews.update_one(
        {"_id": doc["_id"]},
        {
            "$set": {"updated_at": now, "final_coding_record": final_record},
            "$push": {
                "code_submissions": submission_entry,
                "ai_evaluations": eval_entry,
            },
        },
    )

    await room_manager.broadcast_room_event(room_code, {
        "type": "submission_update",
        "submission": submission_entry,
        "evaluation": eval_entry,
    })

    return {"submission": submission_entry, "evaluation": eval_entry, "final_coding_record": final_record}


@router.post("/room/{room_code}/end")
async def end_room_interview(room_code: str, payload: InterviewEndRequest = InterviewEndRequest(), user=Depends(require_role("recruiter")), db=Depends(get_database)):
    doc = await db.interviews.find_one({"room_code": room_code})
    if not doc:
        raise HTTPException(status_code=404, detail="Interview room not found")
    if str(doc.get("recruiter_id")) != str(user.get("_id")) or user.get("role") != "recruiter":
        raise HTTPException(status_code=403, detail="Only the recruiter can end the interview")
    if doc.get("status") == "completed":
        await _sync_completed_application(db, doc)
        return {
            "status": "completed", "interview_id": str(doc["_id"]), "room_code": room_code,
            "final_coding_record": doc.get("final_coding_record"),
            "recordings": doc.get("recordings", []), "completed_at": doc.get("completed_at"),
            "already_completed": True,
        }
    if doc.get("status") in {"cancelled", "rejected", "completing"}:
        raise HTTPException(status_code=409, detail=f"Interview cannot be ended while {doc.get('status')}")

    now = datetime.now(timezone.utc)
    # Atomically claim completion so duplicate clicks/retries cannot append
    # duplicate completion events or coding evaluations.
    claim = await db.interviews.update_one(
        {"_id": doc["_id"], "status": {"$nin": ["completed", "cancelled", "rejected", "completing"]}},
        {"$set": {"status": "completing", "completion_started_at": now, "updated_at": now}},
    )
    if not claim.modified_count:
        latest = await db.interviews.find_one({"_id": doc["_id"]}) or doc
        if latest.get("status") == "completed":
            await _sync_completed_application(db, latest)
            return {
                "status": "completed", "interview_id": str(latest["_id"]), "room_code": room_code,
                "final_coding_record": latest.get("final_coding_record"),
                "recordings": latest.get("recordings", []), "completed_at": latest.get("completed_at"),
                "already_completed": True,
            }
        raise HTTPException(status_code=409, detail="Interview completion is already being processed")

    doc = await db.interviews.find_one({"_id": doc["_id"]}) or doc
    shared = doc.get("shared_problem") or {}
    live_room = room_manager.rooms.get(room_code) or {}
    live_code = live_room.get("code", "") if live_room.get("last_code_role") == "candidate" else payload.latest_shared_code
    live_language = live_room.get("language") if live_room.get("last_code_role") == "candidate" else payload.language
    latest_candidate_submission = next((item for item in reversed(doc.get("code_submissions", [])) if item.get("role") == "candidate" and item.get("code")), None)
    solution_code = live_code or (latest_candidate_submission or {}).get("code", "")
    solution_language = live_language if live_code else (latest_candidate_submission or {}).get("language", "python")
    final_record = None
    eval_entry = None
    evaluation_completed = False
    if solution_code.strip():
        cases = [
            {**case, "is_hidden": is_hidden}
            for is_hidden, group in ((False, shared.get("sample_test_cases") or []), (True, shared.get("hidden_test_cases") or []))
            for case in group
        ]
        base_record = {
            "interview_id": str(doc["_id"]),
            "room_code": room_code,
            "candidate_id": str(doc.get("candidate_id", "")),
            "application_id": str(doc.get("application_id", "")),
            "job_id": str(doc.get("job_id", "")),
            "problem_title": shared.get("title") or "Live Coding Interview",
            "language": solution_language,
            "code": solution_code,
            "evaluated_at": now.isoformat(),
            "evaluated_by": user.get("full_name", "Recruiter"),
        }
        try:
            test_summary = await run_test_cases(solution_language, solution_code, cases, include_hidden_details=False) if cases else {"total": 0, "passed": 0, "failed": 0, "total_time": 0.0, "max_memory": 0, "results": []}
            evaluation = await evaluate_interview_solution(solution_language, solution_code, shared.get("title") or "Live Coding Interview", shared.get("description") or "", test_summary)
            final_record = {**base_record, "test_summary": test_summary, "evaluation": evaluation}
            eval_entry = {"id": secrets.token_hex(6), **final_record, **evaluation}
            evaluation_completed = True
        except Exception as exc:
            # Preserve the submitted solution and complete the interview even if
            # an execution or AI evaluation provider is temporarily unavailable.
            final_record = {**base_record, "evaluation": None, "evaluation_error": str(exc)}

    update_set = {
        "status": "completed", "completed_at": now, "updated_at": now,
        "completion_started_at": None,
    }
    update_push = {"history": {
        "action": "completed", "at": now.isoformat(), "actor_id": str(user["_id"]),
        "actor_name": user.get("full_name", "Recruiter"),
        "details": "Interview ended from live interview room" + ("; final coding solution evaluated" if evaluation_completed else "; coding solution saved without a completed evaluation" if final_record else "; no candidate coding solution was available"),
    }}
    if final_record:
        update_set["final_coding_record"] = final_record
        update_push["ai_evaluations"] = eval_entry
    completed = await db.interviews.update_one(
        {"_id": doc["_id"], "status": "completing"},
        {"$set": update_set, "$push": update_push},
    )
    if not completed.modified_count:
        raise HTTPException(status_code=409, detail="Interview completion could not be saved")
    saved = await db.interviews.find_one({"_id": doc["_id"]}) or {}
    await _sync_completed_application(db, saved)
    await room_manager.broadcast_room_event(room_code, {
        "type": "interview_ended", "message": "The recruiter has ended the interview.",
    })
    return {
        "status": "completed", "interview_id": str(doc["_id"]), "room_code": room_code,
        "final_coding_record": saved.get("final_coding_record"),
        "recordings": saved.get("recordings", []), "completed_at": saved.get("completed_at"),
    }


async def _sync_completed_application(db, interview: dict) -> None:
    """Keep the parent application linked to the persisted interview record."""
    application_id = str(interview.get("application_id", ""))
    if not ObjectId.is_valid(application_id):
        return
    completed_at = interview.get("completed_at") or datetime.now(timezone.utc)
    application_set = {
        "interview.interview_id": str(interview.get("_id", "")),
        "interview.room_code": interview.get("room_code"),
        "interview.status": "completed",
        "interview.updated_at": completed_at.isoformat() if isinstance(completed_at, datetime) else str(completed_at),
        "updated_at": completed_at,
    }
    final_record = interview.get("final_coding_record")
    if final_record:
        application_set["interview.coding_evaluation"] = final_record.get("evaluation")
        application_set["interview.coding_record_id"] = str(interview.get("_id", ""))
    await db.applications.update_one(
        {"_id": ObjectId(application_id)}, {"$set": application_set}
    )


@router.post("/room/{room_code}/code/snapshot")
async def save_code_snapshot(room_code: str, payload: CodeSnapshotRequest, user=Depends(current_user), db=Depends(get_database)):
    doc, is_recruiter = await _authorize_room_participant(room_code, user, db)
    now = datetime.now(timezone.utc)
    snapshot = {
        "id": secrets.token_hex(6),
        "saved_at": now.isoformat(),
        "saved_by": user.get("full_name", "Participant"),
        "role": "recruiter" if is_recruiter else "candidate",
        "language": payload.language,
        "code": payload.code,
        "label": payload.label,
    }
    await db.interviews.update_one(
        {"_id": doc["_id"]},
        {"$set": {"updated_at": now}, "$push": {"code_snapshots": snapshot}},
    )
    return {"snapshot": snapshot}


@router.post("/room/{room_code}/recording")
async def upload_interview_recording(
    room_code: str,
    file: UploadFile = File(...),
    user=Depends(require_role("recruiter")),
    db=Depends(get_database),
):
    doc, is_recruiter = await _authorize_room_participant(room_code, user, db)
    if not is_recruiter:
        raise HTTPException(status_code=403, detail="Only the recruiter can record interviews")
    rec_dir = Path(settings.recording_directory)
    rec_dir.mkdir(parents=True, exist_ok=True)
    rec_id = secrets.token_hex(8)
    filename = f"{room_code}_{rec_id}.webm"
    dest = (rec_dir / filename).resolve()
    if dest.parent != rec_dir.resolve():
        raise HTTPException(status_code=400, detail="Invalid recording path")

    content = await file.read()
    max_bytes = 250 * 1024 * 1024
    if len(content) > max_bytes:
        raise HTTPException(status_code=413, detail="Recording exceeds 250MB limit")
    dest.write_bytes(content)

    now = datetime.now(timezone.utc)
    rec_entry = {
        "id": rec_id,
        "interview_id": str(doc["_id"]),
        "candidate_id": str(doc.get("candidate_id", "")),
        "application_id": str(doc.get("application_id", "")),
        "filename": filename,
        "size_bytes": len(content),
        "recorded_by": user.get("full_name", "Recruiter"),
        "created_at": now.isoformat(),
    }
    await db.interviews.update_one(
        {"_id": doc["_id"]},
        {"$set": {"updated_at": now}, "$push": {"recordings": rec_entry}},
    )
    return {"recording": rec_entry}


@router.get("/{interview_id}/recording/{recording_id}")
async def get_interview_recording(interview_id: str, recording_id: str, user=Depends(require_role("recruiter")), db=Depends(get_database)):
    if not ObjectId.is_valid(interview_id):
        raise HTTPException(status_code=400, detail="Invalid interview ID")
    doc = await db.interviews.find_one({"_id": ObjectId(interview_id)})
    if not doc:
        raise HTTPException(status_code=404, detail="Interview not found")
    user_id = str(user["_id"])
    if str(doc.get("recruiter_id")) != user_id:
        raise HTTPException(status_code=403, detail="Unauthorized to access this recording")

    rec = next((r for r in doc.get("recordings", []) if r.get("id") == recording_id), None)
    if not rec:
        raise HTTPException(status_code=404, detail="Recording not found")
    rec_dir = Path(settings.recording_directory).resolve()
    file_path = (rec_dir / rec["filename"]).resolve()
    if file_path.parent != rec_dir or not file_path.is_file():
        raise HTTPException(status_code=404, detail="Recording file unavailable")
    return FileResponse(file_path, media_type="video/webm", filename=rec["filename"])


class InterviewRoomManager:
    """In-memory WebRTC signaling and waiting-room state per interview room."""

    def __init__(self):
        # room_code -> {recruiter, candidate, admitted, detection_count, proctoring_logs, code, language, problem, layout_mode}
        self.rooms: dict[str, dict] = {}

    def _ensure_room(self, room_code: str) -> dict:
        if room_code not in self.rooms:
            self.rooms[room_code] = {
                "recruiter": None,
                "candidate": None,
                "admitted": False,
                "detection_count": 0,
                "proctoring_logs": [],
                "candidate_camera_on": None,
                "camera_feed_unavailable": False,
                "proctoring_lock": asyncio.Lock(),
                "history_loaded": False,
                "code": "# Write your solution here\n",
                "language": "python",
                "last_code_role": None,
                "problem": None,
                "questions": [],
                "layout_mode": "balanced",
            }
        return self.rooms[room_code]

    async def _send(self, entry: dict | None, event: dict):
        if not entry or not entry.get("ws"):
            return
        try:
            await entry["ws"].send_json(event)
        except Exception:
            pass

    async def join(self, room_code: str, role: str, user_id: str, name: str, ws: WebSocket, db):
        room = self._ensure_room(room_code)
        if not room.get("history_loaded"):
            saved = await db.interviews.find_one({"room_code": room_code}, {"status": 1, "proctoring_logs": 1, "proctoring_warning_count": 1, "shared_problem": 1, "shared_questions": 1}) or {}
            room["proctoring_logs"] = saved.get("proctoring_logs") or []
            room["detection_count"] = max(int(saved.get("proctoring_warning_count") or 0), len(room["proctoring_logs"]))
            room["problem"] = saved.get("shared_problem")
            room["questions"] = saved.get("shared_questions") or ([saved["shared_problem"]] if saved.get("shared_problem") else [])
            # Restore the admitted state after a signaling reconnect/server restart;
            # otherwise candidate proctoring events would be silently ignored.
            room["admitted"] = room.get("admitted", False) or saved.get("status") == "in_progress"
            room["history_loaded"] = True
        old = room.get(role)
        if old and old.get("ws") and old["ws"] is not ws:
            try:
                await old["ws"].close(code=1000)
            except Exception:
                pass

        room[role] = {"ws": ws, "user_id": user_id, "name": name}

        await self._send(room[role], {
            "type": "proctoring_state",
            "detection_count": room["detection_count"],
            "logs": room["proctoring_logs"],
        })

        await self._send(room[role], {
            "type": "collab_state",
            "code": room["code"],
            "language": room["language"],
            "problem": _sanitize_problem_for_role(room["problem"], role == "recruiter"),
            "questions": [_sanitize_problem_for_role(question, role == "recruiter") for question in room["questions"]],
            "layout_mode": room["layout_mode"],
        })

        if role == "recruiter":
            await self._send(room["recruiter"], {
                "type": "room_state",
                "admitted": room["admitted"],
                "candidate_present": bool(room["candidate"]),
                "candidate_name": room["candidate"]["name"] if room["candidate"] else None,
            })
            if room["candidate"] and not room["admitted"]:
                await self._send(room["recruiter"], {
                    "type": "candidate_waiting",
                    "candidate_name": room["candidate"]["name"],
                    "candidate_id": room["candidate"]["user_id"],
                })
            elif room["candidate"] and room["admitted"]:
                await self._send(room["recruiter"], {
                    "type": "peer_joined",
                    "role": "candidate",
                    "name": room["candidate"]["name"],
                })
                await self._send(room["candidate"], {
                    "type": "peer_joined",
                    "role": "recruiter",
                    "name": name,
                })
        else:
            if room["admitted"]:
                await self._send(room["candidate"], {"type": "admitted", "recruiter_present": bool(room["recruiter"]), "recruiter_name": room["recruiter"]["name"] if room["recruiter"] else None})
                if room["recruiter"]:
                    await self._send(room["recruiter"], {"type": "peer_joined", "role": "candidate", "name": name})
            else:
                await self._send(room["candidate"], {"type": "waiting_room", "status": "waiting"})
                if room["recruiter"]:
                    await self._send(room["recruiter"], {
                        "type": "candidate_waiting",
                        "candidate_name": name,
                        "candidate_id": user_id,
                    })

    async def admit_candidate(self, room_code: str, db):
        room = self.rooms.get(room_code)
        if not room:
            return
        room["admitted"] = True
        await db.interviews.update_one(
            {"room_code": room_code, "status": {"$in": ["scheduled", "rescheduled"]}},
            {"$set": {"status": "in_progress", "updated_at": datetime.now(timezone.utc)}},
        )
        if room["candidate"]:
            await self._send(room["candidate"], {
                "type": "admitted",
                "recruiter_present": bool(room["recruiter"]),
                "recruiter_name": room["recruiter"]["name"] if room["recruiter"] else "Recruiter",
            })
        if room["recruiter"] and room["candidate"]:
            await self._send(room["recruiter"], {
                "type": "peer_joined",
                "role": "candidate",
                "name": room["candidate"]["name"],
            })

    async def reject_candidate(self, room_code: str):
        room = self.rooms.get(room_code)
        if not room:
            return
        room["admitted"] = False
        if room["candidate"]:
            await self._send(room["candidate"], {"type": "rejected"})

    async def relay(self, room_code: str, sender_role: str, message: dict):
        room = self.rooms.get(room_code)
        if not room:
            return
        target_role = "candidate" if sender_role == "recruiter" else "recruiter"
        if target_role == "candidate" and not room["admitted"]:
            return
        if sender_role == "candidate" and not room["admitted"]:
            return
        await self._send(room.get(target_role), {**message, "from_role": sender_role})

    async def leave(self, room_code: str, role: str, ws: WebSocket):
        room = self.rooms.get(room_code)
        if not room:
            return
        if room.get(role) and room[role].get("ws") is ws:
            room[role] = None
            other_role = "candidate" if role == "recruiter" else "recruiter"
            await self._send(room.get(other_role), {"type": "peer_left", "role": role})
        if not room["recruiter"] and not room["candidate"]:
            self.rooms.pop(room_code, None)

    async def record_proctoring_detection(self, room_code: str, event_type: str, label: str, confidence: float, db):
        room = self.rooms.get(room_code)
        if not room or not room["admitted"]:
            return
        async with room["proctoring_lock"]:
            now = datetime.now(timezone.utc)
            next_count = room["detection_count"] + 1
            entry = {
                "id": secrets.token_hex(6),
                "timestamp": now.isoformat(),
                "event_type": event_type,
                "label": label,
                "confidence": round(float(confidence or 0), 2),
                "detection_count": next_count,
            }
            result = await db.interviews.update_one(
                {"room_code": room_code},
                {
                    "$set": {"proctoring_warning_count": next_count, "updated_at": now},
                    "$push": {"proctoring_logs": entry},
                },
            )
            if not getattr(result, "matched_count", 1):
                return
            room["detection_count"] = next_count
            room["proctoring_logs"].append(entry)
            event = {
                "type": "proctoring_update",
                "detection_count": room["detection_count"],
                "latest_alert": entry,
                "logs": room["proctoring_logs"],
            }
            await self._send(room.get("recruiter"), event)
            await self._send(room.get("candidate"), event)

    async def update_candidate_camera_state(self, room_code: str, camera_on: bool, db):
        room = self.rooms.get(room_code)
        if not room or not room["admitted"]:
            return
        previous = room.get("candidate_camera_on")
        room["candidate_camera_on"] = camera_on
        if previous is not False and not camera_on:
            await self.record_proctoring_detection(
                room_code,
                "camera_disabled",
                "Candidate camera turned off or unavailable",
                1.0,
                db,
            )

    async def reset_candidate_camera_feed_alert(self, room_code: str):
        room = self.rooms.get(room_code)
        if room:
            room["camera_feed_unavailable"] = False

    async def record_candidate_camera_feed_unavailable(self, room_code: str, db):
        room = self.rooms.get(room_code)
        if not room or not room["admitted"] or room.get("camera_feed_unavailable"):
            return
        room["camera_feed_unavailable"] = True
        await self.record_proctoring_detection(
            room_code,
            "camera_feed_unavailable",
            "Candidate camera feed was black or unavailable for several seconds",
            1.0,
            db,
        )

    async def broadcast_room_event(self, room_code: str, event: dict):
        room = self.rooms.get(room_code)
        if not room:
            return
        await self._send(room.get("recruiter"), event)
        await self._send(room.get("candidate"), event)

    async def update_code(self, room_code: str, sender_role: str, code: str, language: str):
        room = self.rooms.get(room_code)
        if not room or not room["admitted"]:
            return
        room["code"] = code
        room["language"] = language
        room["last_code_role"] = sender_role
        target_role = "candidate" if sender_role == "recruiter" else "recruiter"
        await self._send(room.get(target_role), {
            "type": "code_change",
            "code": code,
            "language": language,
            "from_role": sender_role,
        })

    async def update_questions(self, room_code: str, questions: list[dict], db):
        latest_problem = questions[-1] if questions else None
        await db.interviews.update_one(
            {"room_code": room_code},
            {"$set": {"shared_questions": questions, "shared_problem": latest_problem, "updated_at": datetime.now(timezone.utc)}},
        )
        room = self.rooms.get(room_code)
        if not room:
            return
        room["questions"] = questions
        room["problem"] = latest_problem
        await self._send(room.get("recruiter"), {"type": "questions_change", "questions": questions, "problem": latest_problem})
        await self._send(room.get("candidate"), {
            "type": "questions_change",
            "questions": [_sanitize_problem_for_role(question, False) for question in questions],
            "problem": _sanitize_problem_for_role(latest_problem, False),
        })

    async def update_layout(self, room_code: str, layout_mode: str):
        room = self.rooms.get(room_code)
        if not room:
            return
        room["layout_mode"] = layout_mode
        await self.broadcast_room_event(room_code, {"type": "layout_change", "layout_mode": layout_mode})


room_manager = InterviewRoomManager()


@ws_router.websocket("/ws/interview/{room_code}")
async def interview_signaling_ws(websocket: WebSocket, room_code: str):
    await websocket.accept()
    db = get_database()
    try:
        auth_msg = await asyncio.wait_for(websocket.receive_json(), timeout=10)
        if auth_msg.get("type") != "auth":
            await websocket.close(code=1008)
            return
        payload = decode_access_token(str(auth_msg.get("token", "")))
        user_id = payload.get("sub")
        if not user_id or not ObjectId.is_valid(user_id):
            await websocket.close(code=1008)
            return
        user = await db.users.find_one({"_id": ObjectId(user_id)})
        validate_user_session(user, payload)

        interview = await db.interviews.find_one({"room_code": room_code})
        if not interview or interview.get("status") in {"cancelled", "completed", "rejected"}:
            await websocket.send_json({"type": "error", "message": "Interview room is unavailable or closed."})
            await websocket.close(code=1008)
            return
        expires_at = interview.get("expires_at")
        if expires_at and datetime.now(timezone.utc) > _utc(expires_at):
            await websocket.send_json({"type": "error", "message": "Interview room link has expired."})
            await websocket.close(code=1008)
            return

        is_recruiter = str(interview.get("recruiter_id")) == user_id and user.get("role") == "recruiter"
        is_candidate = str(interview.get("candidate_id")) == user_id and user.get("role") == "candidate"
        if not (is_recruiter or is_candidate):
            await websocket.send_json({"type": "error", "message": "Unauthorized for this interview room."})
            await websocket.close(code=1008)
            return
        role = "recruiter" if is_recruiter else "candidate"
        name = user.get("full_name") or ("Recruiter" if is_recruiter else "Candidate")
    except Exception:
        await websocket.close(code=1008)
        return

    await room_manager.join(room_code, role, user_id, name, websocket, db)
    try:
        while True:
            msg = await websocket.receive_json()
            msg_type = msg.get("type")
            if msg_type == "ping":
                await websocket.send_json({"type": "pong"})
            elif msg_type == "admit_candidate" and role == "recruiter":
                await room_manager.admit_candidate(room_code, db)
            elif msg_type == "reject_candidate" and role == "recruiter":
                await room_manager.reject_candidate(room_code)
            elif msg_type == "proctoring_detection" and role == "candidate":
                event_type = str(msg.get("event_type", "suspicious_activity"))
                if event_type == "camera_feed_unavailable":
                    await room_manager.record_candidate_camera_feed_unavailable(room_code, db)
                else:
                    await room_manager.record_proctoring_detection(
                        room_code,
                        event_type,
                        str(msg.get("label", "Suspicious activity detected")),
                        float(msg.get("confidence", 0)),
                        db,
                    )
            elif msg_type == "camera_feed_restored" and role == "candidate":
                await room_manager.reset_candidate_camera_feed_alert(room_code)
            elif msg_type == "media_state":
                if role == "candidate":
                    await room_manager.update_candidate_camera_state(room_code, bool(msg.get("cam", True)), db)
                await room_manager.relay(room_code, role, msg)
            elif msg_type == "code_change":
                await room_manager.update_code(
                    room_code,
                    role,
                    str(msg.get("code", "")),
                    str(msg.get("language", "python")),
                )
            elif msg_type == "problem_change" and role == "recruiter":
                current_questions = (room_manager.rooms.get(room_code) or {}).get("questions", [])
                incoming_problem = msg.get("problem") or {}
                if isinstance(incoming_problem.get("questions"), list):
                    await room_manager.update_questions(room_code, incoming_problem["questions"][:50], db)
                else:
                    await room_manager.update_questions(room_code, [*current_questions, incoming_problem], db)
            elif msg_type == "questions_change" and role == "recruiter":
                questions = msg.get("questions")
                if isinstance(questions, list):
                    await room_manager.update_questions(room_code, questions[:50], db)
            elif msg_type == "layout_change" and role == "recruiter":
                mode = str(msg.get("layout_mode", "balanced"))
                if mode in {"balanced", "video", "coding"}:
                    await room_manager.update_layout(room_code, mode)
            elif msg_type in {"offer", "answer", "ice-candidate", "cursor_change", "leave"}:
                await room_manager.relay(room_code, role, msg)
    except WebSocketDisconnect:
        await room_manager.leave(room_code, role, websocket)
    except Exception:
        await room_manager.leave(room_code, role, websocket)
