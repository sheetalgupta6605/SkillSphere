"""Notification email tests with mocked SMTP; no external mail is sent."""

import asyncio
from datetime import datetime, timezone
from unittest.mock import patch

from bson import ObjectId

from app.services import application_email
from app.services.notifications import create_notification


class _Result:
    inserted_id = ObjectId()


class _Collection:
    def __init__(self, docs=()):
        self.docs = list(docs)

    async def find_one(self, query, projection=None):
        for doc in self.docs:
            if all(doc.get(key) == value for key, value in query.items()):
                return dict(doc)
        return None

    async def insert_one(self, doc):
        if doc.get("event_key") and any(row.get("event_key") == doc.get("event_key") for row in self.docs):
            from pymongo.errors import DuplicateKeyError
            raise DuplicateKeyError("duplicate event key")
        self.docs.append(dict(doc))
        return _Result()

    async def update_one(self, query, update):
        for doc in self.docs:
            if all(doc.get(key) == value for key, value in query.items()):
                doc.update(update.get("$set", {}))
                return

    async def find_one_and_update(self, query, update, return_document=None):
        for doc in self.docs:
            if all(doc.get(key) == value for key, value in query.items()):
                doc.update(update.get("$set", {}))
                for key, value in update.get("$inc", {}).items():
                    doc[key] = doc.get(key, 0) + value
                return dict(doc)
        return None


class _DB:
    def __init__(self):
        user_id = ObjectId()
        self.user_id = str(user_id)
        self.users = _Collection([{"_id": user_id, "email": "candidate@example.test", "full_name": "Test Candidate"}])
        self.user_preferences = _Collection()
        self.notifications = _Collection()
        self.email_deliveries = _Collection()
        self.applications = _Collection()


def test_welcome_email_sent_and_deduplicated():
    db = _DB()
    sent = []
    with patch.object(application_email, "_send_smtp_sync", side_effect=lambda payload: sent.append(payload)):
        for role in ("candidate", "recruiter"):
            user = {"_id": ObjectId(), "email": f"{role}@example.test", "full_name": "New Member", "role": role}
            first = asyncio.run(application_email.send_welcome_email(db, user))
            second = asyncio.run(application_email.send_welcome_email(db, user))
            assert first["status"] == "sent"
            assert second.get("duplicate") is True
    assert len(sent) == 2
    assert {mail["recipient"] for mail in sent} == {"candidate@example.test", "recruiter@example.test"}


def test_event_emails_cover_application_interview_and_assessment_details():
    db = _DB()
    sent = []
    now = datetime(2026, 11, 27, 12, 0, tzinfo=timezone.utc)
    event_cases = [
        ("application_update", "Application status updated", "Application status changed", {"status": "shortlisted", "job_title": "Backend Developer", "event_key": "application-status:app:shortlisted:1", "application_id": str(ObjectId())}),
        ("application_update", "Application status updated", "Application status changed", {"status": "rejected", "job_title": "Backend Developer", "event_key": "application-status:app:rejected:2", "application_id": str(ObjectId())}),
        ("interview_scheduled", "Interview scheduled", "Interview has been scheduled", {"action": "scheduled", "job_title": "Backend Developer", "event_key": "interview:scheduled:1", "details": [{"label": "Scheduled for", "value": now}]}),
        ("interview_scheduled", "Interview rescheduled", "Interview has been rescheduled", {"action": "rescheduled", "job_title": "Backend Developer", "event_key": "interview:rescheduled:2", "details": [{"label": "New time", "value": now}]}),
        ("interview_cancelled", "Interview cancelled", "Interview has been cancelled", {"job_title": "Backend Developer", "event_key": "interview:cancelled:3"}),
        ("assessment_invited", "Assessment assigned", "Assessment is ready", {"assessment_title": "Technical Round", "job_title": "Backend Developer", "deadline": now, "duration_minutes": 30, "event_key": "assessment:assigned:1"}),
    ]
    with patch.object(application_email, "_send_smtp_sync", side_effect=lambda payload: sent.append(payload)):
        for kind, title, message, context in event_cases:
            asyncio.run(create_notification(db, db.user_id, title, message, kind, email_context=context))
    assert len(db.notifications.docs) == len(event_cases)
    assert len(sent) == len(event_cases)
    assert all(mail["recipient"] == "candidate@example.test" for mail in sent)
    assessment_mail = next(mail for mail in sent if "assessment:assigned" in mail["recipient_id"] or mail["subject"].startswith("Assessment assigned"))
    assert any(row["label"] == "Deadline" for row in assessment_mail["details"])
    assert any("rescheduled" in mail["headline"].lower() for mail in sent)


def test_failed_email_is_recorded_and_retry_sends_once():
    db = _DB()
    attempts = {"count": 0}

    def flaky_send(_payload):
        attempts["count"] += 1
        if attempts["count"] == 1:
            raise RuntimeError("SMTP unavailable")

    with patch.object(application_email, "_send_smtp_sync", side_effect=flaky_send):
        failed = asyncio.run(application_email.send_email_event(
            db, event_key="application-status:retry", recipient="candidate@example.test",
            recipient_name="Test Candidate", subject="Status update", headline="Application update",
            intro="Your status changed.",
        ))
        retried = asyncio.run(application_email.retry_failed_email(db, "application-status:retry"))
    assert failed["status"] == "failed"
    assert "SMTP unavailable" in failed["error"]
    assert retried["status"] == "sent"
    assert retried["attempts"] == 2
    assert attempts["count"] == 2

