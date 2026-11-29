"""Mongo-flow tests for idempotent interview completion and recruiter records."""

import asyncio
from copy import deepcopy
from datetime import datetime, timezone

from bson import ObjectId

from app.routers import interviews


class _UpdateResult:
    def __init__(self, modified_count):
        self.modified_count = modified_count


class _Cursor:
    def __init__(self, docs):
        self.docs = docs

    def sort(self, *_args):
        return self

    async def to_list(self, length=300):
        return self.docs[:length]


class _Collection:
    def __init__(self, docs=()):
        self.docs = [deepcopy(doc) for doc in docs]

    def _matches(self, doc, query):
        for key, expected in query.items():
            actual = doc.get(key)
            if isinstance(expected, dict) and "$nin" in expected:
                if actual in expected["$nin"]:
                    return False
            elif actual != expected:
                return False
        return True

    async def find_one(self, query, *_args):
        return deepcopy(next((doc for doc in self.docs if self._matches(doc, query)), None))

    def find(self, query):
        return _Cursor([deepcopy(doc) for doc in self.docs if self._matches(doc, query)])

    async def update_one(self, query, update):
        doc = next((row for row in self.docs if self._matches(row, query)), None)
        if not doc:
            return _UpdateResult(0)
        for key, value in update.get("$set", {}).items():
            cursor = doc
            parts = key.split(".")
            for part in parts[:-1]:
                cursor = cursor.setdefault(part, {})
            cursor[parts[-1]] = value
        for key, value in update.get("$push", {}).items():
            doc.setdefault(key, []).append(value)
        return _UpdateResult(1)


class _DB:
    def __init__(self):
        recruiter_id = ObjectId()
        application_id = ObjectId()
        interview_id = ObjectId()
        self.recruiter = {"_id": recruiter_id, "role": "recruiter", "full_name": "Test Recruiter"}
        self.interview = {
            "_id": interview_id, "room_code": "room-test-123", "recruiter_id": str(recruiter_id),
            "candidate_id": str(ObjectId()), "application_id": str(application_id),
            "job_id": str(ObjectId()), "job_title": "Backend Developer", "company_name": "SkillSphere",
            "scheduled_at": datetime.now(timezone.utc), "duration_minutes": 30, "status": "in_progress",
            "recordings": [{"id": "video-1", "filename": "room-test-123.webm", "size_bytes": 9}],
            "proctoring_logs": [{"id": "event-1", "event_type": "multiple_faces", "label": "Additional person detected", "timestamp": datetime.now(timezone.utc).isoformat()}],
            "code_submissions": [], "ai_evaluations": [], "history": [], "shared_problem": {},
        }
        self.interviews = _Collection([self.interview])
        self.applications = _Collection([{"_id": application_id, "interview": {"interview_id": str(interview_id), "status": "interview_scheduled"}}])


def test_end_interview_persists_and_is_idempotent_and_visible_in_records(monkeypatch):
    db = _DB()

    async def no_broadcast(*_args, **_kwargs):
        return None

    monkeypatch.setattr(interviews.room_manager, "broadcast_room_event", no_broadcast)
    first = asyncio.run(interviews.end_room_interview(
        "room-test-123", interviews.InterviewEndRequest(), db.recruiter, db
    ))
    second = asyncio.run(interviews.end_room_interview(
        "room-test-123", interviews.InterviewEndRequest(), db.recruiter, db
    ))
    records = asyncio.run(interviews.list_interview_records(user=db.recruiter, db=db))

    saved = db.interviews.docs[0]
    linked_application = db.applications.docs[0]
    assert first["status"] == second["status"] == "completed"
    assert second["already_completed"] is True
    assert saved["status"] == "completed"
    assert len(saved["history"]) == 1
    assert len(saved["recordings"]) == 1
    assert saved["proctoring_logs"][0]["label"] == "Additional person detected"
    assert linked_application["interview"]["status"] == "completed"
    assert linked_application["interview"]["room_code"] == "room-test-123"
    assert len(records) == 1
    assert records[0]["status"] == "completed"
    assert len(records[0]["recordings"]) == 1

