import asyncio
import json
from typing import Any

from app.config import settings


def _heuristic_evaluation(
    language: str,
    code: str,
    problem_title: str,
    test_summary: dict[str, Any],
) -> dict[str, Any]:
    total = int(test_summary.get("total", 0))
    passed = int(test_summary.get("passed", 0))
    pass_rate = (passed / total) if total > 0 else 0.75

    lines = [ln for ln in code.splitlines() if ln.strip()]
    line_count = len(lines)
    has_comments = any(ln.strip().startswith(("#", "//", "/*", "--")) for ln in lines)

    correctness = round(pass_rate * 100) if total > 0 else 75
    logic = max(40, min(95, correctness + (5 if line_count >= 5 else -10)))
    efficiency = max(45, min(92, correctness))
    code_quality = 82 if has_comments and line_count >= 5 else (74 if line_count >= 3 else 55)
    problem_solving = round((correctness + logic + efficiency) / 3)
    overall = round((correctness * 0.35) + (logic * 0.25) + (efficiency * 0.15) + (code_quality * 0.1) + (problem_solving * 0.15))

    return {
        "overall_score": overall,
        "scores": {
            "correctness": correctness,
            "logic": logic,
            "efficiency": efficiency,
            "code_quality": code_quality,
            "problem_solving": problem_solving,
        },
        "time_complexity": "Automated estimate unavailable (heuristic mode)",
        "space_complexity": "Automated estimate unavailable (heuristic mode)",
        "strengths": [
            f"Passed {passed}/{total} automated test cases." if total > 0 else f"Submitted valid {language} solution for {problem_title}.",
            "Structured solution submitted within the live interview environment.",
        ],
        "improvements": [
            "Review failing or edge-case test inputs." if passed < total else "Consider adding concise inline comments and edge-case guards.",
        ],
        "detailed_feedback": (
            f"Automated evaluation of {language} submission for '{problem_title}': "
            f"{passed}/{total} test cases passed. Overall score: {overall}/100."
            if total > 0
            else f"Submitted {language} code ({line_count} non-empty lines) for '{problem_title}'. Overall score: {overall}/100."
        ),
        "source": "heuristic",
    }


def _gemini_eval_sync(
    language: str,
    code: str,
    problem_title: str,
    problem_description: str,
    test_summary: dict[str, Any],
) -> dict[str, Any]:
    from google import genai

    client = genai.Client(api_key=settings.gemini_api_key)
    prompt = f"""You are a senior technical interviewer evaluating a candidate's live coding submission.
Problem: {problem_title}
Description: {problem_description}
Language: {language}
Test Results: {test_summary.get('passed', 0)}/{test_summary.get('total', 0)} passed (total_time={test_summary.get('total_time', 0)}s)

Candidate Code:
```{language}
{code[:8000]}
```

Return ONLY a valid JSON object with this exact schema:
{{
  "overall_score": <int 0-100>,
  "scores": {{
    "correctness": <int 0-100>,
    "logic": <int 0-100>,
    "efficiency": <int 0-100>,
    "code_quality": <int 0-100>,
    "problem_solving": <int 0-100>
  }},
  "time_complexity": "<e.g. O(n)>",
  "space_complexity": "<e.g. O(1)>",
  "strengths": ["<point 1>", "<point 2>"],
  "improvements": ["<point 1>", "<point 2>"],
  "detailed_feedback": "<concise 2-4 sentence technical evaluation>"
}}"""
    response = client.models.generate_content(
        model=settings.gemini_model,
        contents=prompt,
        config={"response_mime_type": "application/json"},
    )
    raw = (response.text or "").strip()
    data = json.loads(raw)
    data["source"] = "gemini"
    return data


async def evaluate_code_submission(
    language: str,
    code: str,
    problem_title: str,
    problem_description: str,
    test_summary: dict[str, Any],
) -> dict[str, Any]:
    if settings.gemini_api_key:
        try:
            return await asyncio.to_thread(
                _gemini_eval_sync,
                language,
                code,
                problem_title,
                problem_description,
                test_summary,
            )
        except Exception:
            pass
    return _heuristic_evaluation(language, code, problem_title, test_summary)


def _heuristic_interview_evaluation(code: str, test_summary: dict[str, Any]) -> dict[str, Any]:
    total = int(test_summary.get("total", 0))
    passed = int(test_summary.get("passed", 0))
    correctness = round(passed * 100 / total) if total else 0
    lines = [line for line in code.splitlines() if line.strip()]
    logic = min(95, max(40, correctness + (5 if len(lines) >= 5 else -10))) if total else (50 if lines else 0)
    return {
        "overall_score": round((correctness + logic) / 2),
        "scores": {"correctness": correctness, "logic": logic},
        "feedback": f"Correctness: {correctness}/100. Logic: {logic}/100. " + (f"Automated tests passed {passed}/{total}." if total else "No automated test cases were configured; correctness needs human review."),
        "source": "test_and_heuristic",
    }


def _gemini_interview_eval_sync(language: str, code: str, problem_title: str, problem_description: str, test_summary: dict[str, Any]) -> dict[str, Any]:
    from google import genai

    client = genai.Client(api_key=settings.gemini_api_key)
    prompt = f"""Evaluate a candidate's final live-interview coding solution using only these two criteria: Correctness and Logic.
Problem: {problem_title}\nDescription: {problem_description}\nLanguage: {language}
Automated tests: {test_summary.get('passed', 0)}/{test_summary.get('total', 0)} passed.
Code:\n```{language}\n{code[:8000]}\n```
Return only JSON with this schema: {{"correctness": integer 0-100, "logic": integer 0-100, "feedback": "brief explanation"}}.
Do not score efficiency, style, complexity, communication, or any other dimension."""
    response = client.models.generate_content(model=settings.gemini_model, contents=prompt, config={"response_mime_type": "application/json"})
    data = json.loads((response.text or "{}").strip())
    correctness = max(0, min(100, int(data.get("correctness", 0))))
    logic = max(0, min(100, int(data.get("logic", 0))))
    return {
        "overall_score": round((correctness + logic) / 2),
        "scores": {"correctness": correctness, "logic": logic},
        "feedback": str(data.get("feedback") or "")[:2000],
        "source": "gemini",
    }


async def evaluate_interview_solution(language: str, code: str, problem_title: str, problem_description: str, test_summary: dict[str, Any]) -> dict[str, Any]:
    if settings.gemini_api_key and code.strip():
        try:
            return await asyncio.to_thread(_gemini_interview_eval_sync, language, code, problem_title, problem_description, test_summary)
        except Exception:
            pass
    return _heuristic_interview_evaluation(code, test_summary)
