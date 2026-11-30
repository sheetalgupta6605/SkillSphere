import asyncio
from types import SimpleNamespace

import pytest
from bson import ObjectId

from app.config import settings
from app.routers import assessment
from app.services import recruiter_ai


def question_payload():
    return {
        "technology": "Python",
        "topic": "Python",
        "subtopic": "Data structures",
        "difficulty": "Medium",
        "question_text": "Which collection preserves insertion order and allows duplicate values?",
        "options": [
            {"label": "A", "text": "List"},
            {"label": "B", "text": "Set"},
            {"label": "C", "text": "Dictionary keys"},
            {"label": "D", "text": "Frozen set"},
        ],
        "correct_answer": "A",
        "marks": 1,
        "explanation": "Lists preserve insertion order and may contain duplicates.",
    }


def test_json_parser_handles_fences_preamble_and_trailing_commas_without_changing_text():
    raw = '''Gemini response:\n```json\n{"questions":[{"question_text":"The literal ,} stays","options":[],},],}\n```'''
    parsed = recruiter_ai._parse_json_document(raw)
    assert parsed["questions"][0]["question_text"] == "The literal ,} stays"
    assert parsed["questions"][0]["options"] == []


def test_gemini_json_mode_retries_malformed_json_then_returns_repaired_response(monkeypatch):
    responses = [
        SimpleNamespace(text='{"questions":[{question_text: "invalid"}]}'),
        SimpleNamespace(text='Here is the corrected object:\n```json\n{"questions": [],}\n```'),
    ]
    calls = []

    class FakeModels:
        def generate_content(self, **kwargs):
            calls.append(kwargs)
            return responses.pop(0)

    monkeypatch.setattr(recruiter_ai, "_get_client", lambda: SimpleNamespace(models=FakeModels()))
    monkeypatch.setattr(settings, "gemini_model", "test-model")

    parsed = recruiter_ai._generate_gemini_response("Generate assessment questions.")

    assert parsed == {"questions": []}
    assert len(calls) == 2
    assert all(call["config"]["response_mime_type"] == "application/json" for call in calls)
    assert "Previous response" in calls[1]["contents"]


def test_generated_mcq_validation_requires_four_distinct_options_and_one_answer():
    cleaned = assessment.validate_generated_assessment_questions([question_payload()], 1)
    assert len(cleaned[0]["options"]) == 4
    assert cleaned[0]["correct_answer"] == "A"

    invalid = question_payload()
    invalid["correct_answer"] = "A, B"
    with pytest.raises(ValueError, match="exactly one correct answer"):
        assessment.validate_generated_assessment_questions([invalid], 1)

    invalid = question_payload()
    invalid["options"][3]["text"] = invalid["options"][2]["text"]
    with pytest.raises(ValueError, match="four distinct options"):
        assessment.validate_generated_assessment_questions([invalid], 1)


def test_assessment_generation_endpoint_returns_validated_gemini_questions(monkeypatch):
    recruiter_id = ObjectId()
    job_id = ObjectId()

    class Jobs:
        async def find_one(self, query):
            assert query == {"_id": job_id, "recruiter_id": str(recruiter_id)}
            return {
                "_id": job_id,
                "title": "Python Backend Developer",
                "description": "Build REST APIs using Python and MongoDB.",
                "required_skills": ["Python", "FastAPI", "MongoDB"],
            }

    monkeypatch.setattr(settings, "gemini_api_key", "test-key")
    monkeypatch.setattr(assessment, "_generate_gemini_response", lambda prompt: {"questions": [question_payload()]})

    result = asyncio.run(
        assessment.generate_assessment_questions(
            {"job_id": str(job_id), "count": 1},
            user={"_id": recruiter_id},
            db=SimpleNamespace(jobs=Jobs()),
        )
    )

    assert result["source"] == "gemini"
    assert result["job_id"] == str(job_id)
    assert result["questions"][0]["question_text"] == question_payload()["question_text"]
    assert result["questions"][0]["options"][0]["label"] == "A"
