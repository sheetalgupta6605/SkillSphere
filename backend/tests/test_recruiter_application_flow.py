import pytest
from pydantic import ValidationError

from app.routers.recruiter import ApplicationStatusUpdate, can_transition_application


@pytest.mark.parametrize("status", ["submitted", "applied", "under_review"])
def test_first_recruiter_decision_must_accept_or_decline(status):
    assert can_transition_application(status, "accepted")
    assert can_transition_application(status, "rejected")
    assert not can_transition_application(status, "shortlisted")
    assert not can_transition_application(status, "interview_scheduled")


def test_accepted_candidates_can_be_shortlisted_or_scheduled():
    assert can_transition_application("accepted", "shortlisted")
    assert can_transition_application("accepted", "interview_scheduled")
    assert can_transition_application("shortlisted", "interview_scheduled")
    assert not can_transition_application("rejected", "shortlisted")
    assert not can_transition_application("rejected", "interview_scheduled")


def test_recruiter_status_api_only_accepts_decision_and_follow_up_actions():
    assert ApplicationStatusUpdate(status="accepted").status == "accepted"
    assert ApplicationStatusUpdate(status="rejected").status == "rejected"
    with pytest.raises(ValidationError):
        ApplicationStatusUpdate(status="under_review")
