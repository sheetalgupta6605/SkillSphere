import pytest

from app.services.resume import _pdf_page_text, education_has_project_leak, extract_pages_from_file, normalize_skill, parse_resume_text, remove_project_leaks_from_education
from app.routers.resumes import _matches_previous_extraction, _merge_profile_entries


def test_skill_aliases_are_normalized():
    assert normalize_skill("JS") == "javascript"
    assert normalize_skill("React") == "react.js"


def test_resume_parser_extracts_real_values_without_inventing_data():
    result = parse_resume_text("Asha Rao\nasha@example.com\nPython and React", ["Python", "React", "Docker"])
    assert result["name"] == "Asha Rao"
    assert result["email"] == "asha@example.com"
    assert result["skills"] == ["Python", "React"]
    assert "Docker" not in result["skills"]


def test_resume_parser_handles_case_spacing_heading_variants_and_preserves_display_case():
    text = """RUPALI GUPTA
TECHNICAL-SKILLS:   pYtHoN  | REACT JS
Soft Skills
Teamwork, COMMUNICATION
EDUCATION & TRAINING: B.Tech CSE (2023–2027)
CERTIFICATIONS / LICENSES
AWS Solutions Architect (2025)
Employment History
Backend Engineer — Acme
Personal Projects
Resume Parser API — Python, FastAPI
Achievements
Best project award
"""

    result = parse_resume_text(text, ["Python", "React", "Java"])

    assert result["name"] == "RUPALI GUPTA"
    assert result["technical_skills"] == ["pYtHoN", "REACT JS"]
    assert result["soft_skills"] == ["Teamwork", "COMMUNICATION"]
    assert result["education"] == ["B.Tech CSE (2023–2027)"]
    assert result["certifications"] == ["AWS Solutions Architect (2025)"]
    assert result["experience"] == ["Backend Engineer — Acme"]
    assert result["projects"] == [{"name": "Resume Parser API", "role": "", "description": "", "technologies": ["Python", "FastAPI"], "responsibilities": []}]
    assert "Best project award" not in result["projects"]


def test_resume_sections_and_project_details_are_mapped_separately():
    text = """TECHNICAL SKILLS
Python, FastAPI, MongoDB
SOFT SKILLS
Communication, Teamwork
EDUCATION
B.Tech Computer Science — Rayat Bahra University (2023–2027)
CERTIFICATIONS
AWS Cloud Practitioner (2025)
INTERNSHIP EXPERIENCE
Backend Intern — Example Labs (2025)
Built internal APIs and wrote integration tests.
PROJECT EXPERIENCE
Campus Hiring Portal
Role: Backend Developer
Description: A portal for managing job applications and interview scheduling.
Technologies: Python, FastAPI, MongoDB
Responsibilities:
- Designed REST endpoints for applications.
- Implemented role-based access control.
WORK EXPERIENCE
Software Engineer — Sample Company (2024–2025)
Improved API response times.
"""
    result = parse_resume_text(text, ["Python", "FastAPI", "MongoDB"])

    assert result["technical_skills"] == ["Python", "FastAPI", "MongoDB"]
    assert result["soft_skills"] == ["Communication", "Teamwork"]
    assert result["education"] == ["B.Tech Computer Science — Rayat Bahra University (2023–2027)"]
    assert result["certifications"] == ["AWS Cloud Practitioner (2025)"]
    assert result["internships"] == ["Backend Intern — Example Labs (2025)", "Built internal APIs and wrote integration tests."]
    assert result["experience"] == ["Software Engineer — Sample Company (2024–2025)", "Improved API response times."]
    assert result["projects"] == [{
        "name": "Campus Hiring Portal",
        "role": "Backend Developer",
        "description": "A portal for managing job applications and interview scheduling.",
        "technologies": ["Python", "FastAPI", "MongoDB"],
        "responsibilities": ["Designed REST endpoints for applications.", "Implemented role-based access control."],
    }]


def test_profile_merge_preserves_manual_values_and_can_upgrade_old_project_strings():
    old_projects = ["Campus Hiring Portal"]
    extracted_projects = [{"name": "Campus Hiring Portal", "role": "Backend Developer", "description": "Application portal", "technologies": ["Python"], "responsibilities": []}]
    assert _matches_previous_extraction(old_projects, old_projects)
    assert _merge_profile_entries(old_projects, extracted_projects, projects=True) == extracted_projects
    assert _merge_profile_entries(["Candidate-entered item"], ["New parsed item"]) == ["Candidate-entered item", "New parsed item"]
    assert _merge_profile_entries(["Existing project"], []) == ["Existing project"]


def test_skill_alias_matching_is_case_and_whitespace_insensitive():
    result = parse_resume_text("JAVA SCRIPT,   NODE JS, Mongo DB", ["JavaScript", "Node.js", "MongoDB"])

    assert result["skills"] == ["JavaScript", "MongoDB", "Node.js"]


def test_two_column_pdf_keeps_section_content_with_its_heading(tmp_path):
    fitz = pytest.importorskip("pymupdf")
    path = tmp_path / "two-column-resume.pdf"
    document = fitz.open()
    page = document.new_page(width=595, height=842)
    page.insert_text((40, 50), "RUPALI GUPTA")
    page.insert_text((40, 100), "Technical Skills")
    page.insert_text((40, 125), "PYTHON, React JS")
    page.insert_text((40, 170), "Work Experience")
    page.insert_text((40, 195), "Backend Engineer at Acme")
    page.insert_text((320, 100), "Education")
    page.insert_text((320, 125), "B.Tech Computer Science 2024")
    page.insert_text((320, 170), "Certifications")
    page.insert_text((320, 195), "AWS Certified Developer")
    document.save(path)
    document.close()

    text = "\n".join(extract_pages_from_file(path, "application/pdf"))
    result = parse_resume_text(text, ["Python", "React"])

    assert result["name"] == "RUPALI GUPTA"
    assert result["technical_skills"] == ["PYTHON", "React JS"]
    assert result["education"] == ["B.Tech Computer Science 2024"]
    assert result["experience"] == ["Backend Engineer at Acme"]
    assert result["certifications"] == ["AWS Certified Developer"]


def test_two_column_layout_text_is_read_in_column_order():
    class Page:
        rect = type("Rect", (), {"width": 595})()
        blocks = [
            (40, 30, 130, 45, "RUPALI GUPTA", 0, 0),
            (40, 100, 150, 115, "Technical Skills", 0, 0),
            (40, 125, 180, 140, "PYTHON, React JS", 0, 0),
            (40, 170, 160, 185, "Work Experience", 0, 0),
            (40, 195, 200, 210, "Backend Engineer at Acme", 0, 0),
            (320, 100, 400, 115, "Education", 0, 0),
            (320, 125, 490, 140, "B.Tech Computer Science 2024", 0, 0),
            (320, 170, 410, 185, "Certifications", 0, 0),
            (320, 195, 495, 210, "AWS Certified Developer", 0, 0),
        ]

        def get_text(self, kind, **kwargs):
            return self.blocks if kind == "blocks" else "\n".join(block[4] for block in self.blocks)

    text = _pdf_page_text(Page())
    result = parse_resume_text(text, ["Python", "React"])

    assert result["technical_skills"] == ["PYTHON", "React JS"]
    assert result["education"] == ["B.Tech Computer Science 2024"]
    assert result["experience"] == ["Backend Engineer at Acme"]
    assert result["certifications"] == ["AWS Certified Developer"]


def test_education_stops_at_projects_and_project_stack_stays_under_projects():
    text = """EDUCATION:
Rayat Bahra University | B.Tech CSE (2023-2027)
D.A.V. Public Senior Secondary School | Class XII (2022-2023)
PROJECTS:
PASSWORD STRENGTH CHECKER
ROLE: MODEL BUILDER
Developed a password analysis tool using Python to evaluate user-entered passwords and
provide feedback on their strength. Implemented libraries such as zxcvbn, re, tkinter, and
json to detect weak or commonly used passwords. Built and managed the project using VS Code
and GitHub to promote secure coding and version control practices.
CERTIFICATIONS:
Data Science Methodology — IBM (2025)
"""

    parsed = parse_resume_text(text, ["Python"])
    project = parsed["projects"][0]

    assert parsed["education"] == [
        "Rayat Bahra University | B.Tech CSE (2023-2027)",
        "D.A.V. Public Senior Secondary School | Class XII (2022-2023)",
    ]
    assert project["name"] == "PASSWORD STRENGTH CHECKER"
    assert project["role"] == "MODEL BUILDER"
    assert "password analysis tool" in (project["description"] + " " + " ".join(project["responsibilities"])).lower()
    assert {"Python", "zxcvbn", "re", "tkinter", "json", "VS Code", "GitHub"}.issubset(set(project["technologies"]))
    assert parsed["certifications"] == ["Data Science Methodology — IBM (2025)"]


def test_legacy_education_project_leak_is_detected_and_removed_without_dropping_academics():
    projects = [{"name": "PASSWORD STRENGTH CHECKER", "role": "MODEL BUILDER"}]
    old_education = [
        "Rayat Bahra University | B.Tech CSE (2023-2027)",
        "PROJECTS PASSWORD STRENGTH CHECKER ROLE MODEL BUILDER description...",
    ]
    assert education_has_project_leak(old_education, projects)
    assert remove_project_leaks_from_education(old_education, projects) == [old_education[0]]
