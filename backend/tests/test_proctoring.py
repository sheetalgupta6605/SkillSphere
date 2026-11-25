from types import SimpleNamespace

import pytest
from bson import ObjectId
from fastapi import HTTPException

from app.config import settings
from app.routers.assessment import (
    _authorized_proctoring_session,
    _proctoring_file,
    add_proctoring_event,
    start_proctoring_session,
)


class FakeCollection:
    def __init__(self, value=None):
        self.value = value
        self.updates = []

    async def find_one(self, query, projection=None):
        if self.value is None:
            return None
        for key in ("_id", "candidate_id", "assessment_id", "recruiter_id"):
            if key in query and str(self.value.get(key)) != str(query[key]):
                return None
        return self.value

    async def insert_one(self, value):
        value["_id"] = ObjectId()
        self.value = value
        return SimpleNamespace(inserted_id=value["_id"])

    async def update_one(self, query, update):
        self.updates.append((query, update))
        if not self.value:
            return
        if "$set" in update:
            self.value.update(update["$set"])
        if "$push" in update:
            push = update["$push"].get("events")
            if push:
                self.value.setdefault("events", []).extend(push.get("$each", []))


def test_proctoring_storage_key_rejects_path_traversal(tmp_path, monkeypatch):
    monkeypatch.setattr(settings, "proctoring_storage_directory", str(tmp_path))
    with pytest.raises(HTTPException) as error:
        _proctoring_file("..\\outside.webm")
    assert error.value.status_code == 404


def test_proctoring_requires_explicit_consent_and_camera(tmp_path, monkeypatch):
    monkeypatch.setattr(settings, "proctoring_storage_directory", str(tmp_path))
    candidate_id = ObjectId()
    assessment_id = ObjectId()
    assessment = {"_id": assessment_id, "candidate_id": str(candidate_id), "recruiter_id": str(ObjectId()), "status": "sent", "deadline": None}
    attempt = {"_id": ObjectId(), "assessment_id": str(assessment_id), "candidate_id": str(candidate_id), "status": "not_started"}
    db = SimpleNamespace(assessments=FakeCollection(assessment), assessment_attempts=FakeCollection(attempt), proctoring_sessions=FakeCollection())
    user = {"_id": candidate_id}

    with pytest.raises(HTTPException) as missing_consent:
        start_proctoring_session(str(assessment_id), {"consent": False, "camera_enabled": True}, user, db).send(None)
    assert missing_consent.value.status_code == 422

    with pytest.raises(HTTPException) as missing_camera:
        start_proctoring_session(str(assessment_id), {"consent": True, "camera_enabled": False}, user, db).send(None)
    assert missing_camera.value.status_code == 422

    coroutine = start_proctoring_session(str(assessment_id), {"consent": True, "camera_enabled": True, "microphone_enabled": True}, user, db)
    with pytest.raises(StopIteration) as started:
        coroutine.send(None)
    assert started.value.value["assessment_id"] == str(assessment_id)
    assert db.assessment_attempts.value["status"] == "in_progress"
    assert db.proctoring_sessions.value["consented_at"] is not None
    assert _proctoring_file(db.proctoring_sessions.value["recording_key"]).is_file()


def test_recruiter_proctoring_scope_and_event_review_flag():
    candidate_id, assessment_id, recruiter_id = ObjectId(), ObjectId(), ObjectId()
    assessment = {"_id": assessment_id, "candidate_id": str(candidate_id), "recruiter_id": str(recruiter_id)}
    session = {"_id": ObjectId(), "assessment_id": str(assessment_id), "candidate_id": str(candidate_id), "recruiter_id": str(recruiter_id), "events": [], "review_required": False}
    db = SimpleNamespace(assessments=FakeCollection(assessment), proctoring_sessions=FakeCollection(session))

    with pytest.raises(HTTPException) as denied:
        _authorized_proctoring_session(str(assessment_id), {"_id": ObjectId(), "role": "recruiter"}, db, recruiter_only=True).send(None)
    assert denied.value.status_code == 404

    coroutine = add_proctoring_event(str(assessment_id), {"event_type": "tab_hidden", "details": "tab hidden"}, {"_id": candidate_id}, db)
    with pytest.raises(StopIteration) as result:
        coroutine.send(None)
    response = result.value.value
    assert response["review_required"] is True
    assert response["review_status"] == "pending_human_review"
    assert session["events"][-1]["event_type"] == "tab_hidden"

