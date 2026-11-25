import io
import os
import re
import shutil
from typing import Any, List, Optional
from uuid import uuid4

from pymongo.database import Database

# Canonical difficulties
VALID_DIFFICULTIES = ("Easy", "Medium", "Hard")


def normalize_key(text: str) -> str:
    return " ".join(text.casefold().split())


def _preprocess_image(image):
    from PIL import ImageEnhance, ImageFilter, ImageOps

    image = image.convert("L")
    image = ImageOps.autocontrast(image)
    image = image.filter(ImageFilter.MedianFilter(size=3))
    image = ImageEnhance.Contrast(image).enhance(1.6)
    return image.point(lambda pixel: 255 if pixel > 165 else 0)


def _ocr_image(image) -> str:
    try:
        import pytesseract

        tesseract_path = os.getenv("TESSERACT_CMD")
        if tesseract_path:
            pytesseract.pytesseract.tesseract_cmd = tesseract_path
        elif not shutil.which("tesseract"):
            return ""
        return pytesseract.image_to_string(_preprocess_image(image), config="--oem 3 --psm 6")
    except Exception:
        return ""


def extract_text_from_pdf_bytes(pdf_bytes: bytes, max_pages: int = 50) -> str:
    """Extracts text from PDF bytes using PyMuPDF (fitz), with OCR fallback for scanned pages."""
    import pymupdf as fitz
    from PIL import Image

    if not pdf_bytes:
        raise ValueError("The uploaded file is empty.")

    try:
        doc = fitz.open(stream=pdf_bytes, filetype="pdf")
    except Exception as exc:
        raise ValueError("The uploaded file is not a valid PDF or is corrupted.") from exc

    try:
        if doc.needs_pass:
            raise ValueError("Password-protected PDFs cannot be processed.")
        if doc.page_count == 0:
            raise ValueError("The PDF contains no pages.")
        if doc.page_count > max_pages:
            raise ValueError(f"The PDF exceeds the maximum limit of {max_pages} pages.")

        page_texts: List[str] = []
        needs_ocr = False

        for page in doc:
            text = page.get_text("text") or ""
            page_texts.append(text)

        total_extracted_chars = sum(len(t.strip()) for t in page_texts)
        if total_extracted_chars < 50:
            needs_ocr = True

        if needs_ocr:
            for idx, page in enumerate(doc):
                longest_edge = max(page.rect.width, page.rect.height, 1)
                scale = min(2.0, 1800 / longest_edge)
                pix = page.get_pixmap(matrix=fitz.Matrix(scale, scale), alpha=False)
                img = Image.open(io.BytesIO(pix.tobytes("png")))
                ocr_text = _ocr_image(img)
                if ocr_text.strip():
                    page_texts[idx] = ocr_text

        full_text = "\n\n".join(page_texts).strip()
        if not full_text or len(full_text) < 30:
            raise ValueError("No readable text could be extracted from this PDF. Please ensure the document is not an unreadable scan.")

        return full_text
    finally:
        doc.close()


def split_into_question_blocks(raw_text: str) -> List[str]:
    """Splits raw extracted text into individual MCQ question blocks."""
    normalized = raw_text.replace("\r\n", "\n").replace("\r", "\n")
    # Clean up page header/footer markers if any
    cleaned_lines = []
    for line in normalized.split("\n"):
        stripped = line.strip()
        # Skip common page numbers like "Page 1 of 5" or "--- 1 ---"
        if re.match(r"^Page\s+\d+(\s+of\s+\d+)?$", stripped, re.IGNORECASE):
            continue
        if re.match(r"^[-—_]{3,}\s*\d*\s*[-—_]{3,}$", stripped):
            continue
        cleaned_lines.append(line)
    text = "\n".join(cleaned_lines)

    # Regex detecting question starts:
    # 1. or 1) or Q1. or Question 1: or Q.1 or (1)
    q_start_pattern = re.compile(
        r"(?:\n|^)\s*(?:Q(?:uestion)?\.?\s*\d+[:.)-]?|Q\d+[:.)-]?|\d+[:.)-]|\(\d+\))\s+",
        re.IGNORECASE,
    )

    matches = list(q_start_pattern.finditer(text))
    if not matches:
        # Fallback: try splitting by double line breaks or "Answer:" occurrences
        blocks = re.split(r"\n\s*\n\s*(?=[A-Z0-9])", text)
        return [b.strip() for b in blocks if len(b.strip()) > 30]

    blocks = []
    for i in range(len(matches)):
        start = matches[i].start()
        end = matches[i + 1].start() if i + 1 < len(matches) else len(text)
        block = text[start:end].strip()
        if len(block) > 20:
            blocks.append(block)

    return blocks


def parse_single_mcq_block(
    block: str,
    default_topic: str = "",
    default_subtopic: str = "",
    default_difficulty: str = "Medium",
) -> dict:
    """Parses a single question text block into structured MCQ fields."""
    # 1. Check for explicit Topic, Subtopic, Difficulty, Marks in the block
    topic_match = re.search(r"(?:Topic|Subject)\s*[:=-]\s*([^\n]+)", block, re.IGNORECASE)
    subtopic_match = re.search(r"(?:Subtopic|Category|Tag)\s*[:=-]\s*([^\n]+)", block, re.IGNORECASE)
    diff_match = re.search(r"(?:Difficulty|Level)\s*[:=-]\s*([^\n]+)", block, re.IGNORECASE)
    marks_match = re.search(r"(?:Marks?|Score|Points?)\s*[:=-]\s*([0-9.]+)", block, re.IGNORECASE)

    topic = topic_match.group(1).strip() if topic_match else (default_topic.strip() or "General")
    subtopic = subtopic_match.group(1).strip() if subtopic_match else (default_subtopic.strip() or "General")

    diff_raw = diff_match.group(1).strip().capitalize() if diff_match else default_difficulty.capitalize()
    difficulty = diff_raw if diff_raw in VALID_DIFFICULTIES else "Medium"

    default_marks = 1.0 if difficulty == "Easy" else 2.0 if difficulty == "Medium" else 3.0
    marks = float(marks_match.group(1)) if marks_match else default_marks

    # 2. Extract Answer
    ans_match = re.search(
        r"(?:Correct\s+Answer|Correct\s+Option|Answer|Ans)\s*[:=-]\s*(?:Option\s*)?\(?([A-Da-d])\)?",
        block,
        re.IGNORECASE,
    )
    correct_answer = ans_match.group(1).upper() if ans_match else ""

    # 3. Extract Explanation
    expl_match = re.search(
        r"(?:Explanation|Explain|Rationale|Solution|Reason)\s*[:=-]\s*([\s\S]+?)(?=\n\s*(?:Topic|Subtopic|Difficulty|Marks?)|$)",
        block,
        re.IGNORECASE,
    )
    explanation = expl_match.group(1).strip() if expl_match else ""

    # Clean off Answer, Explanation, and Metadata lines from block to focus on Question Text + Options
    clean_text = block
    clean_text = re.sub(r"(?:Correct\s+Answer|Correct\s+Option|Answer|Ans)\s*[:=-]\s*.*", "", clean_text, flags=re.IGNORECASE)
    clean_text = re.sub(r"(?:Explanation|Explain|Rationale|Solution|Reason)\s*[:=-]\s*[\s\S]*", "", clean_text, flags=re.IGNORECASE)
    clean_text = re.sub(r"(?:Topic|Subject|Subtopic|Category|Tag|Difficulty|Level|Marks?|Score)\s*[:=-]\s*.*", "", clean_text, flags=re.IGNORECASE)
    clean_text = clean_text.strip()

    # 4. Extract Options A, B, C, D
    # Pattern to locate option starts like A. or (A) or A) or [A]
    opt_pattern = re.compile(
        r"(?:\n|^|\s{2,})(?:\(?([A-Da-d])\)?[:.)-]|\[([A-Da-d])\])\s+",
    )

    opt_matches = list(opt_pattern.finditer(clean_text))
    options_dict = {"A": "", "B": "", "C": "", "D": ""}
    question_text = ""

    if len(opt_matches) >= 4:
        # First match starts where the question text ends
        first_opt_start = opt_matches[0].start()
        q_raw = clean_text[:first_opt_start].strip()
        # Remove leading question label like "1. ", "Q1: ", etc.
        question_text = re.sub(r"^(?:Q(?:uestion)?\.?\s*\d+[:.)-]?|\d+[:.)-]|\(\d+\))\s*", "", q_raw, flags=re.IGNORECASE).strip()

        # Collect each option text
        for i, m in enumerate(opt_matches[:4]):
            label = (m.group(1) or m.group(2)).upper()
            start_pos = m.end()
            end_pos = opt_matches[i + 1].start() if i + 1 < len(opt_matches) else len(clean_text)
            opt_text = clean_text[start_pos:end_pos].strip()
            # Clean trailing whitespace/newlines
            opt_text = " ".join(opt_text.split())
            if label in options_dict:
                options_dict[label] = opt_text
    else:
        # Fallback inline or line-by-line option scanning
        lines = [line.strip() for line in clean_text.splitlines() if line.strip()]
        q_lines = []
        current_opt = None

        for line in lines:
            m = re.match(r"^(?:\(?([A-Da-d])\)?[:.)-]|\[([A-Da-d])\])\s+(.*)$", line)
            if m:
                current_opt = (m.group(1) or m.group(2)).upper()
                options_dict[current_opt] = m.group(3).strip()
            elif current_opt and current_opt in options_dict:
                options_dict[current_opt] = (options_dict[current_opt] + " " + line).strip()
            else:
                q_lines.append(line)

        raw_q = " ".join(q_lines)
        question_text = re.sub(r"^(?:Q(?:uestion)?\.?\s*\d+[:.)-]?|\d+[:.)-]|\(\d+\))\s*", "", raw_q, flags=re.IGNORECASE).strip()

    # Format options list
    options = [
        {"label": "A", "text": options_dict["A"]},
        {"label": "B", "text": options_dict["B"]},
        {"label": "C", "text": options_dict["C"]},
        {"label": "D", "text": options_dict["D"]},
    ]

    # Validation checks
    validation_errors = []
    if len(question_text) < 5:
        validation_errors.append("Question text is too short or missing.")
    for opt in options:
        if not opt["text"].strip():
            validation_errors.append(f"Option {opt['label']} is empty.")
    if not correct_answer:
        validation_errors.append("Correct answer (A, B, C, or D) was not identified.")
    elif correct_answer not in ("A", "B", "C", "D"):
        validation_errors.append(f"Invalid correct answer '{correct_answer}'. Must be A, B, C, or D.")

    if not explanation.strip():
        # Explanation is optional in initial PDF extraction, but if missing we provide default note
        explanation = f"Correct answer is Option {correct_answer}."

    is_valid = len(validation_errors) == 0

    return {
        "temp_id": f"q-{uuid4().hex[:8]}",
        "topic": topic or "General",
        "subtopic": subtopic or "General",
        "difficulty": difficulty,
        "question_text": question_text,
        "options": options,
        "correct_answer": correct_answer or "A",
        "marks": marks,
        "explanation": explanation,
        "is_valid": is_valid,
        "validation_errors": validation_errors,
        "is_duplicate_in_file": False,
        "is_duplicate_in_db": False,
        "existing_question_id": None,
        "selected": is_valid,
    }


async def parse_and_validate_pdf_mcqs(
    pdf_bytes: bytes,
    db: Database,
    default_topic: str = "",
    default_subtopic: str = "",
    default_difficulty: str = "Medium",
    max_pages: int = 50,
) -> dict:
    """Complete workflow: extracts text from PDF, splits into blocks, parses MCQs,
    and checks for duplicates against the database and within the batch.
    """
    raw_text = extract_text_from_pdf_bytes(pdf_bytes, max_pages=max_pages)
    blocks = split_into_question_blocks(raw_text)

    if not blocks:
        raise ValueError("Could not detect any MCQ questions in the uploaded PDF. Please verify that the PDF contains questions with options (A, B, C, D).")

    parsed_questions: List[dict] = []
    seen_keys: set[str] = set()

    for block in blocks:
        item = parse_single_mcq_block(
            block,
            default_topic=default_topic,
            default_subtopic=default_subtopic,
            default_difficulty=default_difficulty,
        )
        if not item["question_text"]:
            continue

        q_key = normalize_key(item["question_text"])

        # Check duplicate within file
        if q_key in seen_keys:
            item["is_duplicate_in_file"] = True
            item["validation_errors"].append("Duplicate question within the uploaded PDF.")
            item["selected"] = False
        else:
            seen_keys.add(q_key)

        parsed_questions.append(item)

    if not parsed_questions:
        raise ValueError("Failed to extract any valid question structures from the PDF.")

    # Check duplicates against MongoDB question_bank
    db_dup_count = 0
    file_dup_count = 0
    for q in parsed_questions:
        if q["is_duplicate_in_file"]:
            file_dup_count += 1

        key = normalize_key(q["question_text"])
        text_pattern = r"^\s*" + r"\s+".join(re.escape(part) for part in q["question_text"].split()) + r"\s*$"

        existing = await db.question_bank.find_one({
            "$or": [
                {"question_text_key": key},
                {"question_text": {"$regex": text_pattern, "$options": "i"}},
            ]
        }, {"_id": 1})

        if existing:
            q["is_duplicate_in_db"] = True
            q["existing_question_id"] = str(existing["_id"])
            q["validation_errors"].append("A question with matching text already exists in the Question Bank.")
            q["selected"] = False
            db_dup_count += 1

    valid_count = sum(1 for q in parsed_questions if q["is_valid"] and not q["is_duplicate_in_db"] and not q["is_duplicate_in_file"])
    invalid_count = len(parsed_questions) - valid_count

    return {
        "total_extracted": len(parsed_questions),
        "valid_count": valid_count,
        "invalid_count": invalid_count,
        "db_duplicate_count": db_dup_count,
        "file_duplicate_count": file_dup_count,
        "questions": parsed_questions,
    }
