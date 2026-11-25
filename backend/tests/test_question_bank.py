import pytest
from pydantic import ValidationError

from app.schemas.assessment import QuestionCreate, QuestionPublic, QuestionResponse, QuestionUpdate


def sample_question(**overrides):
    payload = {
        "topic": "Python",
        "subtopic": "Functions",
        "difficulty": "easy",
        "question_text": "What does len() return?",
        "options": [
            {"label": "A", "text": "Length"},
            {"label": "B", "text": "Type"},
            {"label": "C", "text": "Identity"},
            {"label": "D", "text": "Hash"},
        ],
        "correct_answer": "A",
        "marks": 1,
        "explanation": "len returns the number of items.",
        "is_active": True,
    }
    payload.update(overrides)
    return payload


def test_question_create_normalizes_difficulty_and_text():
    question = QuestionCreate(**sample_question(topic="  Python  ", difficulty="hard"))
    assert question.topic == "Python"
    assert question.difficulty == "Hard"
    assert question.explanation == "len returns the number of items."


def test_question_create_assigns_internal_default_when_recruiter_omits_difficulty():
    payload = sample_question()
    payload.pop("difficulty")

    question = QuestionCreate(**payload)

    assert question.difficulty == "Medium"


@pytest.mark.parametrize("payload", [
    {"difficulty": "Expert"},
    {"options": [{"label": "A", "text": "Only one"}]},
    {"question_text": "No"},
    {"correct_answer": "E"},
    {"recruiter_id": "private-bank"},
])
def test_question_create_rejects_invalid_or_extra_fields(payload):
    with pytest.raises(ValidationError):
        QuestionCreate(**sample_question(**payload))


def test_question_update_accepts_status_only():
    update = QuestionUpdate(is_active=False)
    assert update.model_dump(exclude_unset=True) == {"is_active": False}


def test_recruiter_view_drops_the_answer_key():
    stored = {
        "_id": "64b6f0c2e1a2b3c4d5e6f701",
        "topic": "SQL",
        "subtopic": "Joins",
        "difficulty": "medium",
        "question_text": "Which join keeps only matching rows?",
        "options": [
            {"label": "A", "text": "Inner"},
            {"label": "B", "text": "Left"},
            {"label": "C", "text": "Right"},
            {"label": "D", "text": "Cross"},
        ],
        "correct_answer": "A",
        "explanation": "An inner join drops unmatched rows.",
        "marks": 1,
        "is_active": True,
        "created_at": "2026-11-12T00:00:00Z",
        "updated_at": "2026-11-12T00:00:00Z",
        "question_text_key": "which join keeps only matching rows?",
    }
    public = QuestionPublic.model_validate(stored).model_dump()
    admin = QuestionResponse.model_validate(stored).model_dump()
    assert "correct_answer" not in public
    assert "explanation" not in public
    assert public["difficulty"] == "Medium"
    assert admin["correct_answer"] == "A"
    assert admin["explanation"] == "An inner join drops unmatched rows."
