import base64
import io
import sqlite3
import time
from typing import Any

import httpx

from app.config import settings

# Judge0 CE language IDs
JUDGE0_LANGUAGE_IDS: dict[str, int] = {
    "python": 71,      # Python (3.8.1)
    "c": 50,           # C (GCC 9.2.0)
    "cpp": 54,         # C++ (GCC 9.2.0)
    "java": 62,        # Java (OpenJDK 13.0.1)
    "javascript": 63,  # JavaScript (Node.js 12.14.0)
    "nodejs": 63,      # Node.js
    "typescript": 74,  # TypeScript (3.7.4)
    "sql": 82,         # SQL (SQLite 3.27.2)
    "php": 68,         # PHP (7.4.1)
}

# Piston API fallback runtimes
PISTON_RUNTIMES: dict[str, tuple[str, str]] = {
    "python": ("python", "3.10.0"),
    "c": ("c", "10.2.0"),
    "cpp": ("c++", "10.2.0"),
    "java": ("java", "15.0.2"),
    "javascript": ("javascript", "18.15.0"),
    "nodejs": ("javascript", "18.15.0"),
    "typescript": ("typescript", "5.0.3"),
    "php": ("php", "8.2.3"),
}

CLIENT_PREVIEW_LANGUAGES = {"html", "css", "react"}


def _b64_encode(text: str) -> str:
    return base64.b64encode(text.encode("utf-8")).decode("ascii")


def _b64_decode(text: str | None) -> str:
    if not text:
        return ""
    try:
        return base64.b64decode(text).decode("utf-8", errors="replace")
    except Exception:
        return text


def _run_sqlite_isolated(code: str, stdin: str = "") -> dict[str, Any]:
    """Execute SQL safely in an ephemeral in-memory SQLite database."""
    start = time.perf_counter()
    conn = sqlite3.connect(":memory:")
    output_lines: list[str] = []
    try:
        cur = conn.cursor()
        # Allow optional seed/setup statements from stdin
        if stdin.strip():
            cur.executescript(stdin)
        statements = [s.strip() for s in code.split(";") if s.strip()]
        for stmt in statements:
            cur.execute(stmt)
            if cur.description:
                cols = [d[0] for d in cur.description]
                rows = cur.fetchall()
                output_lines.append(" | ".join(cols))
                output_lines.append("-" * max(len(" | ".join(cols)), 3))
                for row in rows:
                    output_lines.append(" | ".join(str(v) for v in row))
        conn.commit()
        elapsed = round(time.perf_counter() - start, 4)
        return {
            "status": "Accepted",
            "stdout": "\n".join(output_lines) if output_lines else "Query executed successfully (0 rows).",
            "stderr": "",
            "compile_output": "",
            "time": elapsed,
            "memory": 1024,
            "runtime": "sqlite-memory",
        }
    except Exception as exc:
        elapsed = round(time.perf_counter() - start, 4)
        return {
            "status": "Runtime Error",
            "stdout": "",
            "stderr": str(exc),
            "compile_output": "",
            "time": elapsed,
            "memory": 1024,
            "runtime": "sqlite-memory",
        }
    finally:
        conn.close()


async def _execute_via_judge0(language: str, code: str, stdin: str) -> dict[str, Any] | None:
    lang_id = JUDGE0_LANGUAGE_IDS.get(language)
    if not lang_id:
        return None
    headers = {"Content-Type": "application/json"}
    if settings.judge0_api_key:
        headers["X-RapidAPI-Key"] = settings.judge0_api_key
    payload = {
        "source_code": _b64_encode(code),
        "language_id": lang_id,
        "stdin": _b64_encode(stdin),
        "cpu_time_limit": 5,
        "wall_time_limit": 10,
        "memory_limit": 128000,
    }
    url = f"{settings.judge0_url}/submissions?base64_encoded=true&wait=true"
    try:
        async with httpx.AsyncClient(timeout=20.0) as client:
            resp = await client.post(url, json=payload, headers=headers)
            if resp.status_code >= 400:
                return None
            data = resp.json()
            status_desc = (data.get("status") or {}).get("description", "Completed")
            return {
                "status": status_desc,
                "stdout": _b64_decode(data.get("stdout")),
                "stderr": _b64_decode(data.get("stderr")),
                "compile_output": _b64_decode(data.get("compile_output")),
                "time": float(data.get("time") or 0),
                "memory": int(data.get("memory") or 0),
                "runtime": "judge0",
            }
    except Exception:
        return None


async def _execute_via_piston(language: str, code: str, stdin: str) -> dict[str, Any] | None:
    runtime = PISTON_RUNTIMES.get(language)
    if not runtime:
        return None
    piston_lang, version = runtime
    filename = "Main.java" if language == "java" else f"main.{language}"
    payload = {
        "language": piston_lang,
        "version": version,
        "files": [{"name": filename, "content": code}],
        "stdin": stdin,
        "run_timeout": 5000,
        "compile_timeout": 10000,
    }
    try:
        start = time.perf_counter()
        async with httpx.AsyncClient(timeout=20.0) as client:
            resp = await client.post("https://emkc.org/api/v2/piston/execute", json=payload)
            if resp.status_code >= 400:
                return None
            data = resp.json()
            elapsed = round(time.perf_counter() - start, 4)
            compile_info = data.get("compile") or {}
            run_info = data.get("run") or {}
            compile_err = compile_info.get("stderr") or compile_info.get("output") or ""
            if compile_info.get("code", 0) != 0:
                return {
                    "status": "Compilation Error",
                    "stdout": "",
                    "stderr": "",
                    "compile_output": compile_err,
                    "time": elapsed,
                    "memory": 0,
                    "runtime": "piston",
                }
            stderr = run_info.get("stderr") or ""
            exit_code = run_info.get("code", 0)
            return {
                "status": "Accepted" if exit_code == 0 else "Runtime Error",
                "stdout": run_info.get("stdout") or "",
                "stderr": stderr,
                "compile_output": "",
                "time": elapsed,
                "memory": 0,
                "runtime": "piston",
            }
    except Exception:
        return None


async def execute_code(language: str, code: str, stdin: str = "") -> dict[str, Any]:
    lang = language.strip().lower()
    if lang in CLIENT_PREVIEW_LANGUAGES:
        return {
            "status": "Client Preview",
            "stdout": "Rendered in the Live Preview panel.",
            "stderr": "",
            "compile_output": "",
            "time": 0.0,
            "memory": 0,
            "runtime": "browser-sandbox",
            "is_preview": True,
        }

    if lang == "sql":
        # Prefer isolated Judge0 SQLite, fallback to in-memory SQLite
        res = await _execute_via_judge0(lang, code, stdin)
        return res or _run_sqlite_isolated(code, stdin)

    res = await _execute_via_judge0(lang, code, stdin)
    if res is not None:
        return res

    res = await _execute_via_piston(lang, code, stdin)
    if res is not None:
        return res

    return {
        "status": "Execution Unavailable",
        "stdout": "",
        "stderr": "Isolated code execution service (Judge0/Piston) is currently unreachable. Check network or configure JUDGE0_URL.",
        "compile_output": "",
        "time": 0.0,
        "memory": 0,
        "runtime": "unavailable",
    }


async def run_test_cases(
    language: str,
    code: str,
    test_cases: list[dict[str, Any]],
    include_hidden_details: bool = False,
) -> dict[str, Any]:
    results = []
    passed_count = 0
    total_time = 0.0
    max_memory = 0

    for idx, tc in enumerate(test_cases):
        tc_input = str(tc.get("input", ""))
        expected = str(tc.get("expected_output", "")).strip()
        is_hidden = bool(tc.get("is_hidden", False))

        exec_res = await execute_code(language, code, tc_input)
        actual = str(exec_res.get("stdout", "")).strip()
        has_error = bool(exec_res.get("compile_output") or exec_res.get("stderr")) or exec_res.get("status") not in {"Accepted", "Client Preview"}
        passed = (not has_error) and (actual == expected)
        if passed:
            passed_count += 1
        total_time += float(exec_res.get("time") or 0)
        max_memory = max(max_memory, int(exec_res.get("memory") or 0))

        item: dict[str, Any] = {
            "index": idx + 1,
            "is_hidden": is_hidden,
            "passed": passed,
            "status": exec_res.get("status", "Completed"),
            "time": exec_res.get("time", 0),
            "memory": exec_res.get("memory", 0),
        }
        if not is_hidden or include_hidden_details:
            item["input"] = tc_input
            item["expected_output"] = expected
            item["actual_output"] = actual
            item["stderr"] = exec_res.get("stderr", "")
            item["compile_output"] = exec_res.get("compile_output", "")
        results.append(item)

    return {
        "total": len(test_cases),
        "passed": passed_count,
        "failed": len(test_cases) - passed_count,
        "total_time": round(total_time, 4),
        "max_memory": max_memory,
        "results": results,
    }
