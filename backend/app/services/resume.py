import os
import re
import shutil
import unicodedata
from pathlib import Path

SKILL_ALIASES = {
    "js": "javascript", "javascript": "javascript", "react": "react.js",
    "reactjs": "react.js", "react.js": "react.js", "react js": "react.js", "py": "python",
    "python programming": "python", "node": "node.js", "nodejs": "node.js", "node js": "node.js",
    "postgres": "postgresql", "postgresql": "postgresql", "postgres sql": "postgresql", "mongo": "mongodb", "mongo db": "mongodb",
}
SKILL_MATCH_VARIANTS = {
    "javascript": ("java script", "js"), "react.js": ("reactjs", "react js", "react"),
    "node.js": ("nodejs", "node js", "node"), "postgresql": ("postgres", "postgres sql"),
    "mongodb": ("mongo", "mongo db"), "python": ("py",),
}

SECTION_HEADERS = {
    "technical_skills": ("technical skills", "technical expertise", "technical proficiencies", "technical skills and tools", "technical skills & tools", "technology stack", "technical stack", "tools and technologies", "programming skills", "computer skills", "technologies", "tech stack", "tools/technologies"),
    "soft_skills": ("soft skills", "soft skills and strengths", "soft skills & strengths", "interpersonal skills", "personal skills", "professional strengths", "people skills", "behavioral skills", "core strengths", "key competencies"),
    "skills": ("skills", "core skills", "key skills", "skills and expertise", "skills & expertise", "areas of expertise", "competencies", "core competencies"),
    "education": ("education", "academic background", "academic qualification", "academic qualifications", "educational background", "education and qualifications", "education and training", "education & training", "qualification", "qualifications", "academics", "academic history", "educational details"),
    "certifications": ("certifications", "certificate", "certificates", "licenses", "licences", "professional certifications", "training and certifications", "certifications and licenses", "certifications & licenses", "certifications / licenses", "certifications & licences", "licenses and certifications", "courses and certifications", "courses & certifications"),
    "experience": ("experience", "work experience", "employment", "employment history", "work history", "professional experience", "career history", "professional background", "professional work experience", "work history and experience"),
    "internships": ("internships", "internship", "internship experience", "internship and training", "industrial training", "apprenticeships", "apprenticeship", "trainee experience", "training experience"),
    "projects": ("projects", "project", "selected projects", "academic projects", "personal projects", "academic and personal projects", "project experience", "key projects", "project work", "projects and achievements", "project portfolio", "project highlights"),
}
OTHER_SECTION_HEADERS = (
    "contact", "contact information", "personal details", "profile", "summary", "professional summary",
    "career summary", "objective", "career objective", "professional objective", "achievements", "awards",
    "honors", "interests", "hobbies", "languages", "references", "declaration", "publications",
    "volunteer experience", "volunteering", "leadership", "extracurricular activities", "activities",
)


def normalize_resume_text(value: str) -> str:
    """Normalize PDF/OCR text for comparison while retaining source casing."""
    text = unicodedata.normalize("NFKC", str(value or ""))
    text = text.replace("\u00ad", "").replace("\u200b", "").replace("\ufeff", "")
    text = text.replace("\r\n", "\n").replace("\r", "\n").replace("\f", "\n")
    # Pre-split inline section transitions that appear after delimiters like comma, pipe, semicolon
    inline_headers = (
        "certifications", "certificate", "certificates", "soft skills", "technical skills",
        "education", "academic background", "experience", "work experience",
        "projects", "internships", "skills"
    )
    for header in inline_headers:
        pattern = rf"(?<=[,;|•▪◦‣])\s*({re.escape(header)})\s*([,:|–—-]\s*|$)"
        text = re.sub(pattern, r"\n\1\2", text, flags=re.IGNORECASE)
    # Join words split at a line ending while leaving ordinary item boundaries intact.
    return re.sub(r"(?<=\w)-[ \t]*\n[ \t]*(?=\w)", "", text)


def _comparison_key(value: str) -> str:
    normalized = unicodedata.normalize("NFKC", str(value or "")).casefold()
    normalized = normalized.replace("&", " and ")
    return re.sub(r"[^\w+#.]+", " ", normalized, flags=re.UNICODE).strip()


def normalize_skill(value: str) -> str:
    compact = re.sub(r"\s+", " ", unicodedata.normalize("NFKC", value).strip().casefold())
    return SKILL_ALIASES.get(compact, compact)


def skill_matches_text(text: str, skill: str) -> bool:
    canonical = normalize_skill(skill)
    terms = (skill, canonical, *SKILL_MATCH_VARIANTS.get(canonical, ()))
    return any(term and _contains_term(text, term) for term in dict.fromkeys(terms))


def _contains_term(text: str, term: str) -> bool:
    escaped = re.sub(r"\\\s+", r"\\s+", re.escape(term.strip()))
    return bool(re.search(r"(?<![\w.+#-])" + escaped + r"(?![\w.+#-])", text, re.IGNORECASE))


def extract_skills(text: str, known_skills: list[str]) -> list[str]:
    found = {}
    for skill in known_skills:
        label = re.sub(r"\s+", " ", str(skill or "")).strip()
        canonical = normalize_skill(label) if label else ""
        if canonical and skill_matches_text(text, label):
            found.setdefault(canonical, label)
    return sorted(found.values(), key=str.casefold)


_HEADER_ALIASES = sorted(((alias, section) for section, aliases in SECTION_HEADERS.items() for alias in aliases), key=lambda pair: len(pair[0]), reverse=True)


def _section_heading(line: str) -> tuple[str | None, str]:
    cleaned = re.sub(r"^[\s•▪◦‣*#\-–—]+", "", line).strip().strip("*_").strip()
    cleaned = re.sub(r"^\d+(?:\.\d+)*[.)\s]+", "", cleaned)
    for alias, section in _HEADER_ALIASES:
        alias_pattern = r"[\W_]+".join(re.escape(part) for part in alias.split())
        match = re.match(r"^\s*" + alias_pattern + r"(?=$|[\s,:|–—-])", cleaned, re.IGNORECASE)
        if match:
            tail = cleaned[match.end():]
            if not tail.strip(" \t,:|–—-"):
                return section, ""
            # "Technologies: ..." is usually a project detail label, not a
            # section boundary. Only a standalone "Technologies" line starts
            # a section, so project stack/responsibility details stay together.
            if alias == "technologies":
                continue
            # The singular word “project” is also common in narrative lines
            # (“Managed the project using VS Code…”). Only treat a singular
            # Project heading as a section transition when it stands alone or
            # uses an explicit separator such as “Project:”.
            if alias == "project" and tail and tail[0].isspace():
                continue
            # Headings followed by same-line content are accepted when a clear
            # separator is present, avoiding accidental matches in prose.
            if tail and tail[0] in ",:|–—-":
                return section, tail[1:].strip(" \t,:|–—-")
            if tail and tail[0].isspace():
                return section, tail.strip()
    for alias in OTHER_SECTION_HEADERS:
        alias_pattern = r"[\W_]+".join(re.escape(part) for part in alias.split())
        match = re.match(r"^\s*" + alias_pattern + r"(?=$|[\s,:|–—-])", cleaned, re.IGNORECASE)
        if match:
            return "__ignore__", ""
    return None, ""


def _extract_sections(lines: list[str]) -> dict[str, list[str]]:
    sections: dict[str, list[str]] = {key: [] for key in SECTION_HEADERS}
    current = None
    for line in lines:
        section, remainder = _section_heading(line)
        if section:
            current = section if section in sections else None
            if remainder:
                sections[current].append(remainder[:1000])
            continue
        if current:
            had_bullet = bool(re.match(r"^[\s•▪◦‣*]+", line))
            content = re.sub(r"^[\s•▪◦‣*]+", "", line).strip()
            content = re.sub(r"\s+", " ", content)
            if content:
                sections[current].append(("• " if current == "projects" and had_bullet else "") + content[:1000])
    return {key: _unique_lines(values) for key, values in sections.items()}


def _unique_lines(values: list[str]) -> list[str]:
    seen, output = set(), []
    for value in values:
        item = re.sub(r"\s+", " ", str(value or "")).strip(" \t•▪◦‣*-–—|;")
        key = _comparison_key(item)
        if item and key not in seen:
            seen.add(key)
            output.append(item[:1000])
    return output


def _skill_items(values: list[str]) -> list[str]:
    parts = []
    for value in values:
        parts.extend(re.split(r"[,;|•▪◦‣]+", value))
    return _unique_lines(parts)


def _project_records(lines: list[str]) -> list[dict]:
    """Turn a project section into editable records instead of opaque text lines."""
    records: list[dict] = []
    current: dict | None = None

    def finish():
        nonlocal current
        if not current:
            return
        current["name"] = str(current.get("name") or "").strip()
        current["role"] = str(current.get("role") or "").strip()
        current["description"] = str(current.get("description") or "").strip()
        current["technologies"] = _skill_items(current.get("technologies", []))
        current["responsibilities"] = _unique_lines(current.get("responsibilities", []))
        # Collapse PDF line wraps before extracting stack names from prose, so
        # lists split across lines (e.g. “tkinter, and / json to…”) stay intact.
        project_body = re.sub(r"\s+", " ", " ".join([current["description"], *current["responsibilities"]]))
        phrases = re.findall(
            r"\b(?:libraries\s+such\s+as|tools\s+such\s+as)\s+(.+?)(?=\bto\b|[.!?;]|$)",
            project_body,
            re.IGNORECASE,
        )
        phrases.extend(re.findall(
            r"\busing\s+(.+?)(?=\bto\b|[,;.!?]|$)",
            project_body,
            re.IGNORECASE,
        ))
        phrases.extend(re.findall(
            r"(?:^|[.!?]\s+)used\s+(.+?)\s+to\b",
            project_body,
            re.IGNORECASE,
        ))
        for phrase in phrases:
            phrase = re.sub(r"\s+and\s+", ",", phrase, flags=re.IGNORECASE).strip(" ,")
            phrase = re.sub(r"\band$", "", phrase, flags=re.IGNORECASE).strip(" ,")
            current["technologies"].extend(re.split(r"[,;|]+", phrase))
        current["technologies"] = _skill_items(current["technologies"])
        if current["name"] or current["description"] or current["responsibilities"]:
            records.append(current)
        current = None

    def start(name: str):
        nonlocal current
        finish()
        current = {"name": name.strip(" :—-–"), "role": "", "description": "", "technologies": [], "responsibilities": []}

    for raw in lines:
        line = re.sub(r"^[\s•▪◦‣*#\-–—]+", "", str(raw or "")).strip()
        if not line:
            continue
        explicit = re.match(r"^(?:project(?:\s+name)?|title)\s*[:—-]\s*(.+)$", line, re.IGNORECASE)
        if explicit:
            start(explicit.group(1))
            continue

        label = re.match(r"^(role|position|responsibilities|key responsibilities|description|overview|technologies|technology stack|tech stack|tools)\s*[:—-]\s*(.*)$", line, re.IGNORECASE)
        if label:
            if current is None:
                start("")
            key, value = label.group(1).casefold(), label.group(2).strip()
            if key in {"role", "position"}:
                current["role"] = value
            elif key in {"technologies", "technology stack", "tech stack", "tools"}:
                current["technologies"].extend(re.split(r"[,;|]+", value))
            elif key in {"responsibilities", "key responsibilities"}:
                if value:
                    current["responsibilities"].append(value)
            elif value:
                current["description"] = " ".join(filter(None, [current["description"], value]))
            continue

        # A concise project heading often includes its stack after an em dash,
        # pipe, or parenthetical. Treat that as a new project title.
        title_stack = re.match(r"^(.{2,120}?)\s+(?:[—–|])\s+(.{2,100})$", line)
        if current is None:
            if title_stack:
                start(title_stack.group(1))
                current["technologies"].extend(re.split(r"[,;/|]+", title_stack.group(2)))
            else:
                start(line[:140])
            continue
        if title_stack and len(line) <= 160 and not re.search(r"[.!?]$", line):
            start(title_stack.group(1))
            current["technologies"].extend(re.split(r"[,;/|]+", title_stack.group(2)))
            continue
        tech = re.match(r"^(?:built\s+with|stack|tech(?:nologies)?|tools)\s*[:—-]\s*(.+)$", line, re.IGNORECASE)
        if tech:
            current["technologies"].extend(re.split(r"[,;|]+", tech.group(1)))
        elif re.match(r"^(?:[-*•▪◦‣]|responsible for|responsibilities include|implemented|developed|designed|built|created|led|contributed)\b", raw.strip(), re.IGNORECASE):
            current["responsibilities"].append(re.sub(r"^[\s•▪◦‣*\-–—]+", "", line))
        elif not current["description"]:
            current["description"] = line
        else:
            current["description"] = f"{current['description']} {line}".strip()

        # Resume writers often describe a project's stack in prose rather than
        # under a dedicated Technologies label. Capture those lists as project
        # metadata too (for example, “libraries such as zxcvbn, re, tkinter,
        # and json” and “using VS Code and GitHub”).
        if current:
            prose = line
    finish()

    # Drop empty records and duplicate project titles while preserving the first
    # complete source record and its original capitalization.
    unique: dict[str, dict] = {}
    for record in records:
        key = _comparison_key(record.get("name", ""))
        if not key:
            continue
        if key not in unique:
            unique[key] = record
        else:
            existing = unique[key]
            for field in ("role", "description"):
                if not existing.get(field) and record.get(field):
                    existing[field] = record[field]
            existing["technologies"] = _unique_lines(existing.get("technologies", []) + record.get("technologies", []))
            existing["responsibilities"] = _unique_lines(existing.get("responsibilities", []) + record.get("responsibilities", []))
    return list(unique.values())


def education_has_project_leak(education, projects) -> bool:
    """Return true when saved Education entries contain project-section data."""
    if not education or not projects:
        return False
    values = education if isinstance(education, list) else [education]
    markers = []
    for project in projects:
        if isinstance(project, dict):
            markers.extend([project.get("name"), project.get("role")])
        elif project:
            markers.append(project)
    markers = [_comparison_key(value) for value in markers if value and len(_comparison_key(value)) >= 5]
    for value in values:
        text = value if isinstance(value, str) else " ".join(str(item) for item in value.values()) if isinstance(value, dict) else str(value)
        key = _comparison_key(text)
        if re.search(r"\bprojects?\b", key) or any(marker in key for marker in markers):
            return True
    return False


def education_has_any_leak(education, projects=None) -> bool:
    """Return true if education entries contain certifications, soft skills, or projects."""
    if not education:
        return False
    values = education if isinstance(education, list) else [education]
    for value in values:
        text = value if isinstance(value, str) else " ".join(str(item) for item in value.values()) if isinstance(value, dict) else str(value or "")
        if re.search(r"\b(?:certifications?|licenses?|licences?|soft\s+skills?)\b", text, re.IGNORECASE):
            return True
    return education_has_project_leak(education, projects)


def decontaminate_education(education) -> tuple[list[str], list[str], list[str]]:
    """Clean education entries by extracting any leaked certifications, soft skills, or projects.

    Returns:
        (clean_education, extracted_certifications, extracted_soft_skills)
    """
    values = education if isinstance(education, list) else ([education] if education else [])
    clean_edu = []
    extracted_certs = []
    extracted_soft = []

    for raw in values:
        text = raw if isinstance(raw, str) else " ".join(str(v) for v in raw.values()) if isinstance(raw, dict) else str(raw or "")
        text = text.strip()
        if not text:
            continue

        has_certs = bool(re.search(r"\b(?:certifications?|licenses?|licences?)\b", text, re.IGNORECASE))
        has_soft = bool(re.search(r"\b(?:soft\s+skills?)\b", text, re.IGNORECASE))
        has_proj = bool(re.search(r"\b(?:projects?)\b", text, re.IGNORECASE))

        if not (has_certs or has_soft or has_proj):
            parts = re.split(r",\s*(?=[A-Z0-9][^,|]{2,80}\s*\|)", text)
            clean_edu.extend([p.strip() for p in parts if p.strip()])
            continue

        marker_pattern = r"(?:^|[,;|•▪◦‣\n])\s*(CERTIFICATIONS?|LICENSES?|SOFT\s+SKILLS?|PROJECTS?)\s*([,:|–—-]\s*|$)"
        splits = re.split(marker_pattern, text, flags=re.IGNORECASE)

        edu_part = splits[0].strip(" \t,;|–—-")
        if edu_part:
            parts = re.split(r",\s*(?=[A-Z0-9][^,|]{2,80}\s*\|)", edu_part)
            clean_edu.extend([p.strip() for p in parts if p.strip()])

        idx = 1
        while idx < len(splits):
            header = splits[idx].strip().upper()
            content = splits[idx + 2].strip(" \t,;|–—-") if idx + 2 < len(splits) else ""
            if "CERTIF" in header or "LICEN" in header:
                cert_items = re.split(r",\s*(?=[A-Z0-9][^,–—|-]{2,80}\s*[–—|])|\n+", content)
                for c in cert_items:
                    c_clean = c.strip(" \t,;|–—-")
                    if c_clean:
                        if " | " in c_clean and "–" not in c_clean.split(" | ")[0]:
                            for sub in c_clean.split(" | "):
                                if sub.strip():
                                    extracted_certs.append(sub.strip())
                        else:
                            extracted_certs.append(c_clean)
            elif "SOFT" in header:
                skills_parts = re.split(r"[,;|•▪◦‣\n]+", content)
                for s in skills_parts:
                    s_clean = s.strip()
                    if s_clean and len(s_clean) > 1:
                        extracted_soft.append(s_clean)
            idx += 3

    return _unique_lines(clean_edu), _unique_lines(extracted_certs), _unique_lines(extracted_soft)


def remove_project_leaks_from_education(education, projects):
    """Remove only Education records that contain a project heading/title/role."""
    values = education if isinstance(education, list) else ([education] if education else [])
    markers = []
    for project in projects or []:
        if isinstance(project, dict):
            markers.extend([project.get("name"), project.get("role")])
        elif project:
            markers.append(project)
    markers = [_comparison_key(value) for value in markers if value and len(_comparison_key(value)) >= 5]
    cleaned = []
    for value in values:
        text = value if isinstance(value, str) else " ".join(str(item) for item in value.values()) if isinstance(value, dict) else str(value)
        key = _comparison_key(text)
        if re.search(r"\bprojects?\b", key) or any(marker in key for marker in markers):
            continue
        cleaned.append(value)
    return cleaned


def parse_resume_text(text: str, known_skills: list[str]) -> dict:
    text = normalize_resume_text(text)
    lines = [line.strip() for line in text.splitlines() if line.strip()]
    sections = _extract_sections(lines)
    email_match = re.search(r"[\w.+-]+@[\w-]+\.[\w.-]+", text)
    phone_match = re.search(r"(?<!\w)(?:\+?\d[\d ()-]{7,}\d)(?!\w)", text)
    name = None
    for line in lines[:8]:
        if "@" in line or re.search(r"\d", line) or "://" in line:
            continue
        words = re.findall(r"[A-Za-z][A-Za-z.'-]*", line)
        if 2 <= len(words) <= 4 and len(words) == len(line.split()):
            name = line[:120]
            break
    technical_skills = _skill_items(sections["technical_skills"] or sections["skills"])
    soft_skills = _skill_items(sections["soft_skills"])
    # Legacy keyword matching remains a conservative fallback for older resumes
    # with no labeled skill section. It only returns terms verified in source text.
    if not technical_skills and not soft_skills:
        technical_skills = extract_skills(text, known_skills)
    skills = _unique_lines(technical_skills)
    edu_clean, certs_extra, soft_extra = decontaminate_education(sections["education"])
    sections["education"] = edu_clean
    sections["certifications"] = _unique_lines(sections["certifications"] + certs_extra)
    sections["soft_skills"] = _unique_lines(sections["soft_skills"] + soft_extra)

    return {
        "name": name,
        "email": email_match.group(0) if email_match else None,
        "phone": phone_match.group(0).strip() if phone_match else None,
        "technical_skills": technical_skills,
        "soft_skills": sections["soft_skills"],
        "skills": skills,
        "education": sections["education"],
        "certifications": sections["certifications"],
        "experience": sections["experience"],
        "internships": sections["internships"],
        "projects": _project_records(sections["projects"]),
        "raw_text": text[:30000],
    }


def _preprocess_image(image):
    from PIL import ImageEnhance, ImageFilter, ImageOps

    image = image.convert("L")
    image = ImageOps.autocontrast(image)
    image = image.filter(ImageFilter.MedianFilter(size=3))
    image = ImageEnhance.Contrast(image).enhance(1.6)
    return image.point(lambda pixel: 255 if pixel > 165 else 0)


def _ocr_image(image) -> str:
    import pytesseract

    tesseract_path = os.getenv("TESSERACT_CMD")
    if tesseract_path:
        pytesseract.pytesseract.tesseract_cmd = tesseract_path
    elif not shutil.which("tesseract"):
        raise RuntimeError("Tesseract OCR is not installed. Install Tesseract or set TESSERACT_CMD.")
    return pytesseract.image_to_string(_preprocess_image(image), config="--oem 3 --psm 6")


def _pdf_page_text(page) -> str:
    """Extract text in a useful reading order, including common two-column CVs."""
    blocks = [
        (float(block[0]), float(block[1]), float(block[2]), float(block[3]), str(block[4]).strip())
        for block in page.get_text("blocks")
        if len(block) > 4 and str(block[4]).strip()
    ]
    page_width = float(page.rect.width)
    narrow = [block for block in blocks if block[2] - block[0] < page_width * 0.68 and block[0] > 12 and block[2] < page_width - 12]
    starts = sorted({round(block[0], 1) for block in narrow})
    gaps = [(right - left, left, right) for left, right in zip(starts, starts[1:])]
    split = max(gaps, default=(0, 0, 0))
    if split[0] >= page_width * 0.18:
        boundary = (split[1] + split[2]) / 2
        left = [block for block in narrow if block[0] < boundary]
        right = [block for block in narrow if block[0] >= boundary]
        if len(left) >= 2 and len(right) >= 2:
            narrow_ids = {id(block) for block in narrow}
            wide = [block for block in blocks if id(block) not in narrow_ids]
            first_column_y = min(block[1] for block in narrow)
            last_column_y = max(block[3] for block in narrow)
            before = sorted((block for block in wide if block[3] <= first_column_y), key=lambda block: (block[1], block[0]))
            middle = sorted((block for block in wide if block[3] > first_column_y and block[1] < last_column_y), key=lambda block: (block[1], block[0]))
            after = sorted((block for block in wide if block[1] >= last_column_y), key=lambda block: (block[1], block[0]))
            ordered = before + sorted(left, key=lambda block: (block[1], block[0])) + middle + sorted(right, key=lambda block: (block[1], block[0])) + after
            return "\n".join(block[4] for block in ordered)
    return page.get_text("text", sort=True) or ""


def extract_pages_from_file(path: Path, content_type: str) -> list[str]:
    if content_type == "application/pdf":
        import pymupdf as fitz
        from PIL import Image
        import io

        try:
            document = fitz.open(str(path))
        except Exception as exc:
            raise ValueError("The PDF is damaged or cannot be opened.") from exc
        try:
            if document.needs_pass:
                raise ValueError("Password-protected PDFs are not supported.")
            if not document.page_count:
                raise ValueError("The PDF contains no pages.")
            if document.page_count > 20:
                raise ValueError("PDFs are limited to 20 pages.")
            pages = [_pdf_page_text(page) for page in document]
            readable_page = any(len(value.strip()) >= 30 for value in pages)
            for index, page in enumerate(document):
                # Text PDFs can contain scanned pages alongside selectable text.
                # OCR sparse pages individually instead of skipping them when a
                # different page has readable text.
                if len(pages[index].strip()) < 30 and (page.get_images() or not readable_page):
                    longest_edge = max(page.rect.width, page.rect.height, 1)
                    scale = min(2.0, 1800 / longest_edge)
                    pixmap = page.get_pixmap(matrix=fitz.Matrix(scale, scale), alpha=False)
                    image = Image.open(io.BytesIO(pixmap.tobytes("png")))
                    ocr_text = _ocr_image(image)
                    if len(ocr_text.strip()) > len(pages[index].strip()):
                        pages[index] = ocr_text
            if not any(page.strip() for page in pages):
                raise ValueError("No readable text was found in this PDF.")
            return pages
        finally:
            document.close()

    raise ValueError("Unsupported resume file type")


def extract_text_from_file(path: Path, content_type: str) -> str:
    return "\n\n".join(extract_pages_from_file(path, content_type))
