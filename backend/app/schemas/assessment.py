
from datetime import datetime, timezone
from typing import Annotated, List, Optional, Literal

from pydantic import (
    BaseModel,
    ConfigDict,
    Field,
    BeforeValidator,
    field_validator,
    model_validator,
)


# -----------------------------------------------------------
# Common Helpers
# -----------------------------------------------------------

def _ensure_utc(value):
    """
    Convert datetime values to timezone-aware UTC.

    MongoDB may return naive UTC datetimes.
    API datetimes may already contain timezone information.
    """
    if isinstance(value, str):
        try:
            value = datetime.fromisoformat(value.replace("Z", "+00:00"))
        except ValueError:
            return value

    if isinstance(value, datetime):
        if value.tzinfo is None:
            return value.replace(tzinfo=timezone.utc)

        return value.astimezone(timezone.utc)

    return value


UTCDateTime = Annotated[datetime, BeforeValidator(_ensure_utc)]
OptionalUTCDateTime = Annotated[
    Optional[datetime],
    BeforeValidator(_ensure_utc),
]


def canonical_difficulty(value: str) -> str:
    mapped = {
        "easy": "Easy",
        "medium": "Medium",
        "hard": "Hard",
    }

    canonical = mapped.get(str(value).strip().lower())

    if canonical not in ("Easy", "Medium", "Hard"):
        raise ValueError("Difficulty must be Easy, Medium, or Hard")

    return canonical


def _validate_option_set(options: list) -> None:
    labels = [opt.label for opt in options]

    if set(labels) != {"A", "B", "C", "D"} or len(labels) != 4:
        raise ValueError(
            "Options must have labels A, B, C, and D exactly once"
        )


def _mongo_id(data):
    """Safely convert MongoDB _id or an existing id to string."""
    if not isinstance(data, dict):
        return data

    data = dict(data)

    if "_id" in data:
        data["id"] = str(data.pop("_id"))
    elif "id" in data:
        data["id"] = str(data["id"])

    return data


# -----------------------------------------------------------
# Question Bank Schemas
# -----------------------------------------------------------

DIFFICULTIES = ("Easy", "Medium", "Hard")


class QuestionOption(BaseModel):
    model_config = ConfigDict(extra="forbid")

    label: Literal["A", "B", "C", "D"]
    text: str = Field(min_length=1, max_length=1000)


class QuestionCreate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    topic: str = Field(min_length=2, max_length=100)
    subtopic: str = Field(min_length=2, max_length=100)
    difficulty: Literal["Easy", "Medium", "Hard"] = "Medium"
    question_text: str = Field(min_length=5, max_length=2000)
    options: List[QuestionOption] = Field(min_length=4, max_length=4)
    correct_answer: Literal["A", "B", "C", "D"]
    marks: float = Field(gt=0, le=100)
    explanation: str = Field(default="", max_length=2000)
    is_active: bool = True

    @field_validator(
        "topic",
        "subtopic",
        "question_text",
        "explanation",
        mode="before",
    )
    @classmethod
    def strip_text(cls, value):
        if isinstance(value, str):
            return value.strip()
        return value

    @field_validator("difficulty", mode="before")
    @classmethod
    def normalize_difficulty(cls, value):
        if isinstance(value, str):
            return canonical_difficulty(value)
        return value

    @model_validator(mode="after")
    def validate_options(self):
        _validate_option_set(self.options)
        return self


class QuestionUpdate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    topic: str | None = Field(default=None, min_length=2, max_length=100)
    subtopic: str | None = Field(default=None, min_length=2, max_length=100)
    difficulty: Literal["Easy", "Medium", "Hard"] | None = None
    question_text: str | None = Field(default=None, min_length=5, max_length=2000)
    options: List[QuestionOption] | None = Field(
        default=None,
        min_length=4,
        max_length=4,
    )
    correct_answer: Literal["A", "B", "C", "D"] | None = None
    marks: float | None = Field(default=None, gt=0, le=100)
    explanation: str | None = Field(default=None, min_length=1, max_length=2000)
    is_active: bool | None = None

    @field_validator(
        "topic",
        "subtopic",
        "question_text",
        "explanation",
        mode="before",
    )
    @classmethod
    def strip_text(cls, value):
        if isinstance(value, str):
            return value.strip()
        return value

    @field_validator("difficulty", mode="before")
    @classmethod
    def normalize_difficulty(cls, value):
        if isinstance(value, str):
            return canonical_difficulty(value)
        return value

    @model_validator(mode="after")
    def validate_options(self):
        if self.options is not None:
            _validate_option_set(self.options)
        return self


class QuestionStatusUpdate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    is_active: bool


class QuestionResponse(BaseModel):
    """Admin view. Includes the answer key."""

    model_config = ConfigDict(extra="ignore")

    id: str
    topic: str
    subtopic: str
    difficulty: str
    question_text: str
    options: List[QuestionOption]
    correct_answer: str
    marks: float
    explanation: str | None = None
    is_active: bool = True
    created_at: UTCDateTime
    updated_at: UTCDateTime

    @model_validator(mode="before")
    @classmethod
    def from_mongo(cls, data):
        if not isinstance(data, dict):
            return data

        data = _mongo_id(data)

        data["topic"] = data.get("topic") or data.get("technology") or "General"
        data["subtopic"] = data.get("subtopic") or "General"
        data["is_active"] = bool(data.get("is_active", True))

        if isinstance(data.get("difficulty"), str):
            try:
                data["difficulty"] = canonical_difficulty(data["difficulty"])
            except ValueError:
                pass

        now = datetime.now(timezone.utc)

        if not data.get("created_at"):
            data["created_at"] = now

        if not data.get("updated_at"):
            data["updated_at"] = now

        return data


class QuestionPublic(BaseModel):
    """Recruiter view. Answer key and explanation are omitted."""

    model_config = ConfigDict(extra="ignore")

    id: str
    topic: str
    subtopic: str
    difficulty: str
    question_text: str
    options: List[QuestionOption]
    marks: float
    is_active: bool = True
    created_at: UTCDateTime
    updated_at: UTCDateTime

    @model_validator(mode="before")
    @classmethod
    def from_mongo(cls, data):
        return QuestionResponse.from_mongo(data)


class SubtopicCount(BaseModel):
    subtopic: str
    count: int


class TopicCount(BaseModel):
    topic: str
    count: int
    subtopics: List[SubtopicCount]


class QuestionTopicSummary(BaseModel):
    total: int
    topics: List[TopicCount]


# -----------------------------------------------------------
# Assessment Schemas
# -----------------------------------------------------------

class DifficultyDistribution(BaseModel):
    model_config = ConfigDict(extra="ignore")

    easy: int = Field(default=8, ge=0, le=20)
    medium: int = Field(default=8, ge=0, le=20)
    hard: int = Field(default=4, ge=0, le=20)

    @model_validator(mode="after")
    def validate_sum(self):
        total = self.easy + self.medium + self.hard

        if total != 20:
            raise ValueError(
                "Difficulty distribution must sum to exactly 20 questions "
                f"(current sum: {total})"
            )

        return self


class AssessmentCreate(BaseModel):
    model_config = ConfigDict(extra="ignore")

    application_id: str
    title: str = Field(min_length=3, max_length=200)
    instructions: str = Field(default="", max_length=5000)
    total_marks: float | None = Field(default=None, gt=0, le=10000)
    passing_marks: float = Field(ge=0, le=10000)
    duration_minutes: int = Field(default=30, gt=0, le=480)
    deadline: UTCDateTime

    topics: List[str] = Field(default_factory=list)
    subtopics: List[str] = Field(default_factory=list)
    difficulty_distribution: DifficultyDistribution | None = None
    question_ids: List[str] | None = None
    question_data: List[dict] | None = Field(default=None, min_length=1, max_length=100)
    send_immediately: bool = True

    @model_validator(mode="after")
    def validate_marks(self):
        if (
            self.total_marks is not None
            and self.passing_marks >= self.total_marks
        ):
            raise ValueError("Passing marks must be less than total marks")

        return self


class QuestionAvailabilityRequest(BaseModel):
    model_config = ConfigDict(extra="ignore")

    topics: List[str] = Field(default_factory=list)
    subtopics: List[str] = Field(default_factory=list)
    difficulty_distribution: DifficultyDistribution | None = None


class QuestionAvailabilityResponse(BaseModel):
    model_config = ConfigDict(extra="ignore")

    total_eligible: int
    by_difficulty: dict[str, int]
    meets_minimum: bool
    minimum_required: int = 20
    topics_found: List[str]
    subtopics_found: List[str]


class AssessmentUpdate(BaseModel):
    model_config = ConfigDict(extra="ignore")

    title: str | None = Field(default=None, min_length=3, max_length=200)
    instructions: str | None = Field(default=None, max_length=5000)
    total_marks: float | None = Field(default=None, gt=0, le=10000)
    passing_marks: float | None = Field(default=None, ge=0, le=10000)
    duration_minutes: int | None = Field(default=None, gt=0, le=480)
    deadline: OptionalUTCDateTime = None
    question_ids: List[str] | None = Field(
        default=None,
        min_length=1,
        max_length=100,
    )


class AssessmentResponse(BaseModel):
    model_config = ConfigDict(extra="ignore")

    id: str
    application_id: str
    candidate_id: str
    recruiter_id: str
    job_id: str | None = None
    title: str
    instructions: str
    total_questions: int = 20
    total_marks: float
    passing_marks: float
    duration_minutes: int
    deadline: UTCDateTime
    status: str
    selected_topics: List[str] = Field(default_factory=list)
    selected_subtopics: List[str] = Field(default_factory=list)
    created_at: UTCDateTime
    updated_at: UTCDateTime
    sent_at: OptionalUTCDateTime = None

    @model_validator(mode="before")
    @classmethod
    def from_mongo(cls, data):
        if not isinstance(data, dict):
            return data

        data = _mongo_id(data)

        if not data.get("total_questions"):
            data["total_questions"] = len(
                data.get("question_snapshots")
                or data.get("question_ids")
                or []
            )

        return data


# -----------------------------------------------------------
# Answer Submission Schemas
# -----------------------------------------------------------

class CandidateAnswer(BaseModel):
    model_config = ConfigDict(extra="forbid")

    question_id: str
    selected_option: Literal["A", "B", "C", "D"] | None = None
    answer_text: str | None = Field(default=None, max_length=10000)

    @model_validator(mode="after")
    def validate_answer_kind(self):
        if (self.selected_option is None) == (self.answer_text is None):
            raise ValueError("Provide exactly one option or a text answer")
        return self


class CandidateSaveAnswer(BaseModel):
    model_config = ConfigDict(extra="forbid")

    question_id: str
    selected_option: Literal["A", "B", "C", "D"] | None = None
    answer_text: str | None = Field(default=None, max_length=10000)

    @model_validator(mode="after")
    def validate_answer_kind(self):
        if (self.selected_option is None) == (self.answer_text is None):
            raise ValueError("Provide exactly one option or a text answer")
        return self


class AssessmentSubmit(BaseModel):
    model_config = ConfigDict(extra="forbid")

    answers: List[CandidateAnswer] = Field(default_factory=list)


class CandidateAssessmentSession(BaseModel):
    model_config = ConfigDict(extra="ignore")

    assessment_id: str
    attempt_id: str
    status: str
    started_at: UTCDateTime
    duration_minutes: int
    remaining_seconds: int
    deadline: UTCDateTime
    total_marks: float
    passing_marks: float
    total_questions: int
    questions: List[dict]
    answers: dict[str, str] = Field(default_factory=dict)
    server_time: UTCDateTime


# -----------------------------------------------------------
# Assessment Attempt / Result Schemas
# -----------------------------------------------------------

class AttemptResponse(BaseModel):
    model_config = ConfigDict(extra="ignore")

    id: str
    assessment_id: str
    candidate_id: str
    status: Literal[
        "not_started",
        "in_progress",
        "submitted",
        "time_expired",
    ]
    started_at: OptionalUTCDateTime = None
    submitted_at: OptionalUTCDateTime = None
    obtained_marks: float | None = None
    total_marks: float
    passing_marks: float
    result: Literal["cleared", "not_cleared", "pending"] = "pending"
    evaluated_at: OptionalUTCDateTime = None

    @model_validator(mode="before")
    @classmethod
    def from_mongo(cls, data):
        return _mongo_id(data)


class AttemptDetail(AttemptResponse):
    assessment_title: str | None = None
    candidate_answers: List[dict] = Field(default_factory=list)
    question_details: List[dict] = Field(default_factory=list)

    # Assessment result statistics
    correct_count: int | None = None
    incorrect_count: int | None = None
    unanswered_count: int | None = None
    percentage: float | None = None


class AssessmentResultSummary(BaseModel):
    model_config = ConfigDict(extra="ignore")

    id: str
    application_id: str
    candidate_id: str
    candidate_name: str
    job_title: str
    company_name: str
    assessment_title: str
    status: str
    attempt_status: str
    obtained_marks: float | None = None
    percentage: float | None = None
    total_marks: float
    passing_marks: float
    started_at: OptionalUTCDateTime = None
    result: Literal["cleared", "not_cleared", "pending"] = "pending"
    correct_count: int | None = None
    incorrect_count: int | None = None
    unanswered_count: int | None = None
    submitted_at: OptionalUTCDateTime = None
    evaluated_at: OptionalUTCDateTime = None

    @model_validator(mode="before")
    @classmethod
    def from_mongo(cls, data):
        return _mongo_id(data)


class AssessmentDetail(AssessmentResponse):
    questions: List[dict] = Field(default_factory=list)



class AssessmentCandidateView(BaseModel):
    model_config = ConfigDict(extra="ignore")

    id: str
    application_id: str
    title: str
    instructions: str
    total_questions: int = 20
    total_marks: float
    passing_marks: float
    duration_minutes: int
    deadline: UTCDateTime

    # Assessment status: sent / draft
    status: str

    # Candidate's individual attempt status
    attempt_status: Literal[
        "not_started",
        "in_progress",
        "submitted",
        "time_expired",
    ] = "not_started"

    attempt_id: str | None = None
    started_at: OptionalUTCDateTime = None
    submitted_at: OptionalUTCDateTime = None
    obtained_marks: float | None = None
    result: Literal["cleared", "not_cleared", "pending"] = "pending"

    created_at: UTCDateTime

    @model_validator(mode="before")
    @classmethod
    def from_mongo(cls, data):
        if not isinstance(data, dict):
            return data

        data = _mongo_id(data)

        if not data.get("total_questions"):
            data["total_questions"] = len(
                data.get("question_snapshots")
                or data.get("question_ids")
                or []
            )

        return data


# -----------------------------------------------------------
# PDF Question Import Schemas
# -----------------------------------------------------------

class PDFQuestionItem(BaseModel):
    temp_id: str
    topic: str
    subtopic: str
    difficulty: str
    question_text: str
    options: List[QuestionOption]
    correct_answer: str
    marks: float
    explanation: str
    is_valid: bool = True
    validation_errors: List[str] = Field(default_factory=list)
    is_duplicate_in_file: bool = False
    is_duplicate_in_db: bool = False
    existing_question_id: Optional[str] = None
    selected: bool = True


class PDFParseResponse(BaseModel):
    filename: str
    total_extracted: int
    valid_count: int
    invalid_count: int
    db_duplicate_count: int
    file_duplicate_count: int
    questions: List[PDFQuestionItem]


class PDFImportRequest(BaseModel):
    questions: List[QuestionCreate]


class PDFImportResponse(BaseModel):
    total_submitted: int
    total_imported: int
    total_skipped_duplicate: int
    total_failed: int
    imported_ids: List[str] = Field(default_factory=list)
    errors: List[str] = Field(default_factory=list)
