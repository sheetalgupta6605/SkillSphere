from datetime import datetime, timezone
from types import SimpleNamespace

import pytest
from pydantic import ValidationError

from app.routers.assessment import _evaluate_attempt, normalize_assessment_question, recruiter_grade_subjective_answers
from app.schemas.assessment import AssessmentSubmit, CandidateAnswer


def objective_question():
    return {
        "topic": "Python", "subtopic": "Functions", "difficulty": "Easy",
        "question_text": "What does len return?", "options": [
            {"label": "A", "text": "Count"}, {"label": "B", "text": "Type"},
            {"label": "C", "text": "Hash"}, {"label": "D", "text": "Identity"},
        ], "correct_answer": "A", "marks": 2,
    }


def test_assessment_question_validation_accepts_objective_and_subjective():
    objective = normalize_assessment_question(objective_question(), 1)
    assert objective["question_type"] == "objective"
    assert objective["correct_answer"] == "A"

    subjective = normalize_assessment_question({
        "question_type": "subjective", "topic": "Python", "subtopic": "Design",
        "difficulty": "medium", "question_text": "Explain a safe migration strategy.",
        "marks": 5, "expected_answer": "Back up, migrate, validate.",
    }, 2)
    assert subjective["question_type"] == "subjective"
    assert subjective["difficulty"] == "Medium"
    assert subjective["options"] == []
    assert "correct_answer" not in subjective or subjective["correct_answer"] is None


def test_candidate_answer_schema_requires_one_answer_kind():
    assert CandidateAnswer(question_id="q1", selected_option="A").selected_option == "A"
    assert CandidateAnswer(question_id="q2", answer_text="An explanation").answer_text == "An explanation"
    with pytest.raises(ValidationError):
        CandidateAnswer(question_id="q3")
    with pytest.raises(ValidationError):
        CandidateAnswer(question_id="q4", selected_option="A", answer_text="Both")


class Attempts:
    def __init__(self):
        self.updated = None

    async def update_one(self, query, update):
        self.updated = update["$set"]


def test_mixed_submission_scores_mcq_and_waits_for_subjective_review():
    attempts = Attempts()
    db = SimpleNamespace(assessment_attempts=attempts)
    attempt = {"_id": "attempt1", "answers": []}
    assessment = {
        "question_snapshots": [
            {"id": "mcq1", "question_type": "objective", "correct_answer": "A", "marks": 2, "topic": "Python", "difficulty": "Easy"},
            {"id": "text1", "question_type": "subjective", "marks": 5, "topic": "Design", "difficulty": "Medium"},
        ],
        "total_marks": 7, "passing_marks": 4,
    }
    payload = AssessmentSubmit(answers=[
        {"question_id": "mcq1", "selected_option": "A"},
        {"question_id": "text1", "answer_text": "I would back up, migrate, then validate."},
    ])
    coroutine = _evaluate_attempt(db, attempt, assessment, datetime.now(timezone.utc), payload)
    try:
        coroutine.send(None)
    except StopIteration:
        pass
    else:
        pytest.fail("The mocked assessment evaluation unexpectedly requires an event loop")
    saved = attempts.updated
    assert saved["obtained_marks"] == 2
    assert saved["percentage"] == pytest.approx(28.57)
    assert saved["result"] == "pending"
    assert saved["manual_review_pending"] is True
    subjective = next(answer for answer in saved["answers"] if answer["question_id"] == "text1")
    assert subjective["answer_text"]
    assert subjective["manually_graded"] is False


class FindOneCollection:
    def __init__(self, document):
        self.document = document

    async def find_one(self, query):
        return self.document


class UpdateCollection(FindOneCollection):
    async def update_one(self, query, update):
        self.document.update(update["$set"])
        return SimpleNamespace(modified_count=1)


def test_recruiter_manual_grade_finalizes_score_and_application_status():
    from bson import ObjectId

    assessment_id = ObjectId()
    application_id = ObjectId()
    recruiter_id = ObjectId()
    candidate_id = ObjectId()
    assessment = {
        "_id": assessment_id, "application_id": str(application_id),
        "candidate_id": str(candidate_id), "title": "Design Assessment",
        "total_marks": 5, "passing_marks": 3,
        "question_snapshots": [{"id": "text1", "question_type": "subjective", "marks": 5}],
    }
    attempt = {
        "_id": ObjectId(), "assessment_id": str(assessment_id),
        "status": "submitted", "obtained_marks": 0, "total_marks": 5,
        "passing_marks": 3, "answers": [{"question_id": "text1", "question_type": "subjective", "answer_text": "A considered answer", "marks": 0, "manually_graded": False}],
    }
    attempts = UpdateCollection(attempt)
    applications = UpdateCollection({})
    db = SimpleNamespace(
        assessments=FindOneCollection(assessment),
        assessment_attempts=attempts,
        applications=applications,
    )
    coroutine = recruiter_grade_subjective_answers(
        str(assessment_id),
        {"grades": [{"question_id": "text1", "score": 4, "feedback": "Good reasoning"}]},
        user={"_id": recruiter_id}, db=db,
    )
    try:
        result = coroutine.send(None)
    except StopIteration as completed:
        result = completed.value
    else:
        pytest.fail("The mocked grading flow unexpectedly requires an event loop")
    assert result["result"] == "cleared"
    assert result["obtained_marks"] == 4
    assert attempts.document["answers"][0]["manually_graded"] is True
    assert applications.document["status"] == "round_1_cleared"
