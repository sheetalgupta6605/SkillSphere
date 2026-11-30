
import asyncio
import json
import re

from google import genai

from app.config import settings


def _get_client():
    if not settings.gemini_api_key:
        raise ValueError("Gemini API key is not configured.")

    return genai.Client(api_key=settings.gemini_api_key)


def _prepare_candidates(candidates):
    prepared = []

    for candidate in candidates[:50]:
        prepared.append({
            "candidate_id": str(candidate.get("id", "")),
            "name": candidate.get("full_name", ""),
            "headline": candidate.get("headline", ""),
            "location": candidate.get("location", ""),
            "experience_years": candidate.get("experience_years"),
            "education": candidate.get("education", []),
            "skills": candidate.get("skills", []),
            "profile_completion": candidate.get("profile_completion", 0),
            "resume_available": candidate.get("resume", {}).get("available", False),
        })

    return prepared


def _remove_trailing_commas(text: str) -> str:
    """Remove trailing commas outside JSON strings without altering text values."""
    output = []
    in_string = False
    escaped = False
    index = 0

    while index < len(text):
        char = text[index]
        if in_string:
            output.append(char)
            if escaped:
                escaped = False
            elif char == "\\":
                escaped = True
            elif char == '"':
                in_string = False
            index += 1
            continue

        if char == '"':
            in_string = True
            output.append(char)
            index += 1
            continue

        if char == ",":
            lookahead = index + 1
            while lookahead < len(text) and text[lookahead].isspace():
                lookahead += 1
            if lookahead < len(text) and text[lookahead] in "]}":
                index += 1
                continue

        output.append(char)
        index += 1

    return "".join(output)


def _parse_json_document(raw: str):
    """Parse a JSON object despite fences, prose, or trailing commas."""
    text = (raw or "").strip().lstrip("\ufeff")
    if not text:
        raise ValueError("Gemini returned an empty response.")

    # Remove Markdown fences when present, then allow harmless prose before or
    # after the first JSON document.
    text = re.sub(r"^```(?:json)?\s*", "", text, flags=re.IGNORECASE)
    text = re.sub(r"\s*```$", "", text)
    text = _remove_trailing_commas(text)

    start = next((index for index, char in enumerate(text) if char in "[{"), None)
    if start is None:
        raise ValueError("Gemini response did not contain a JSON object.")

    try:
        value, _ = json.JSONDecoder().raw_decode(text[start:])
    except json.JSONDecodeError as exc:
        raise ValueError(
            f"Gemini returned malformed JSON near line {exc.lineno}, "
            f"column {exc.colno}."
        ) from exc
    if not isinstance(value, dict):
        raise ValueError("Gemini response must be a JSON object.")
    return value


def _generate_gemini_response(prompt):
    client = _get_client()
    response_mime_type = "application/json"
    contents = prompt
    parse_error = None

    # JSON mode is requested on every attempt. One initial generation plus two
    # repair attempts handles occasional malformed model output without falling
    # back to sample or rule-generated questions.
    for attempt in range(3):
        response = client.models.generate_content(
            model=settings.gemini_model,
            contents=contents,
            config={"response_mime_type": response_mime_type},
        )
        raw = (getattr(response, "text", None) or "").strip()
        try:
            return _parse_json_document(raw)
        except ValueError as exc:
            parse_error = exc
            if attempt == 2:
                break
            contents = (
                f"{prompt}\n\nYour previous response was not valid JSON: {exc}\n"
                "Repair the previous response and return exactly one valid JSON object. "
                "Do not include Markdown fences, comments, or text outside the JSON. "
                "Use double-quoted property names and string values. Previous response:\n"
                f"{raw[:20000]}"
            )

    raise ValueError(
        f"Gemini returned invalid JSON after 3 attempts: {parse_error}"
    ) from parse_error


async def rank_candidates_with_gemini(
    query: str,
    candidates: list[dict],
    job: dict | None = None,
):
    if not candidates:
        return []

    candidate_data = _prepare_candidates(candidates)

    job_data = None

    if job:
        job_data = {
            "title": job.get("title", ""),
            "description": job.get("description", ""),
            "required_skills": job.get("required_skills", []),
            "preferred_skills": job.get("preferred_skills", []),
            "requirements": job.get("requirements", ""),
            "education_requirements": job.get("education_requirements", ""),
            "experience_range": job.get("experience_range", ""),
            "location": job.get("location", ""),
            "job_type": job.get("job_type", ""),
            "work_mode": job.get("work_mode", ""),
        }

    prompt = f"""
You are an AI recruitment assistant for SkillSphere.

Analyze the candidate information and rank candidates according to
their relevance to the recruiter request.

Recruiter request:
{query}

Job details:
{json.dumps(job_data, default=str) if job_data else "No specific job provided."}

Candidates:
{json.dumps(candidate_data, default=str)}

Instructions:
1. Use only the information provided.
2. Do not invent skills, experience, education, or qualifications.
3. Give each candidate a match percentage from 0 to 100.
4. Rank candidates from highest match to lowest match.
5. Explain why each candidate matches the request.
6. Identify matching and missing skills.
7. Include only relevant candidates.
8. Return at most 20 candidates.

Return valid JSON in this exact format:

{{
    "matches": [
        {{
            "candidate_id": "candidate ID",
            "percentage": 85,
            "summary": "Short explanation of the match",
            "matched_skills": ["Python", "FastAPI"],
            "missing_skills": ["Docker"],
            "strengths": ["Relevant project experience"],
            "improvements": ["Learn Docker"]
        }}
    ]
}}
"""

    try:
        result = await asyncio.to_thread(
            _generate_gemini_response,
            prompt,
        )

        valid_ids = {
            str(candidate.get("id"))
            for candidate in candidates
        }

        matches = []

        for item in result.get("matches", []):
            candidate_id = str(item.get("candidate_id", ""))

            if candidate_id not in valid_ids:
                continue

            percentage = item.get("percentage", 0)

            if not isinstance(percentage, (int, float)):
                continue

            matches.append({
                "candidate_id": candidate_id,
                "percentage": max(0, min(100, round(percentage))),
                "summary": str(item.get("summary", "")),
                "matched_skills": item.get("matched_skills", []),
                "missing_skills": item.get("missing_skills", []),
                "strengths": item.get("strengths", []),
                "improvements": item.get("improvements", []),
            })

        return matches

    except Exception as exc:
        raise ValueError(
            f"Gemini recruiter matching failed: {exc}"
        ) from exc
