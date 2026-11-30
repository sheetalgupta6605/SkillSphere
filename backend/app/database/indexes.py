from app.database import get_database
from app.database.seed_questions import seed_question_bank


# These are the collections required by the project database plan. The older
# candidate_profiles and recruiter_profiles collections are kept for the
# existing API routes and are indexed below as compatibility collections.
REQUIRED_COLLECTIONS = (
    "users",
    "candidates",
    "recruiters",
    "companies",
    "resumes",
    "skills",
    "jobs",
    "applications",
    "resume_analyses",
    "notifications",
    "email_deliveries",
    "saved_jobs",
    "job_views",
    "saved_candidates",
    "saved_searches",
    "user_preferences",
    "question_bank",
    "assessments",
    "assessment_templates",
    "assessment_attempts",
    "proctoring_sessions",
    "candidate_ai_chats",
    "interviews",
)


async def create_indexes() -> None:
    db = get_database()

    # Create empty collections explicitly so the complete database structure
    # is visible in Atlas before each feature has inserted its first record.
    existing_collections = set(await db.list_collection_names())
    for collection_name in REQUIRED_COLLECTIONS:
        if collection_name not in existing_collections:
            await db.create_collection(collection_name)

    # Retire legacy administrator job approval states. Recruiters own job
    # publication, so old submissions return to their editable draft state.
    await db.jobs.update_many(
        {"status": {"$in": ["pending", "pending_approval", "rejected"]}},
        {
            "$set": {"status": "draft", "is_active": False},
            "$unset": {
                "admin_approval_status": "", "approved_by": "", "approved_at": "",
                "rejected_by": "", "rejected_at": "",
            },
        },
    )

    # Authentication and one-profile-per-user constraints.
    await db.users.create_index("email", unique=True)
    await db.candidates.create_index("user_id", unique=True)
    await db.candidates.create_index([("recruiter_discoverable", 1), ("updated_at", -1)])
    await db.recruiters.create_index("user_id", unique=True)
    await db.candidate_profiles.create_index("user_id", unique=True)
    await db.candidate_profiles.create_index([("recruiter_discoverable", 1), ("updated_at", -1)])
    await db.recruiter_profiles.create_index("user_id", unique=True)

    # Recruiters may own multiple companies. Retire the legacy one-company
    # unique index and index profiles by owner and creation time instead.
    company_indexes = await db.companies.list_indexes().to_list(length=None)
    for company_index in company_indexes:
        if company_index.get("unique") and list(company_index.get("key", {}).items()) == [("recruiter_id", 1)]:
            await db.companies.drop_index(company_index["name"])
    await db.companies.update_many({"status": {"$exists": False}}, {"$set": {"status": "active"}})
    await db.companies.update_many({}, {"$unset": {"publicly_visible": ""}})
    await db.companies.create_index([("recruiter_id", 1), ("created_at", 1)])
    await db.companies.create_index([("recruiter_id", 1), ("status", 1)])
    await db.skills.create_index("normalized_name", unique=True)

    # Job search and ordering.
    await db.jobs.create_index([("status", 1), ("created_at", -1)])
    await db.jobs.create_index([("status", 1), ("location", 1), ("created_at", -1)])
    await db.jobs.create_index([("status", 1), ("job_type", 1), ("created_at", -1)])
    await db.jobs.create_index([("status", 1), ("recruiter_id", 1), ("created_at", -1)])
    await db.jobs.create_index([("status", 1), ("work_mode", 1), ("created_at", -1)])
    await db.jobs.create_index("required_skills")
    await db.jobs.create_index(
        [("title", "text"), ("description", "text"), ("required_skills", "text")]
    )

    # Application uniqueness and candidate/recruiter query patterns.
    await db.applications.create_index(
        [("candidate_id", 1), ("job_id", 1)], unique=True
    )
    await db.applications.create_index([("job_id", 1), ("status", 1)])
    await db.applications.create_index([("candidate_id", 1), ("created_at", -1)])
    await db.applications.create_index("status")

    # Resume ownership and matching history.
    await db.resumes.create_index([("candidate_id", 1), ("created_at", -1)])
    await db.resume_analyses.create_index([("candidate_id", 1), ("created_at", -1)])
    await db.resume_analyses.create_index([("job_id", 1), ("created_at", -1)])

    # Private notifications and saved/recent jobs.
    await db.notifications.create_index([("user_id", 1), ("created_at", -1)])
    await db.notifications.create_index([("user_id", 1), ("is_read", 1), ("created_at", -1)])
    await db.email_deliveries.create_index("event_key", unique=True)
    await db.email_deliveries.create_index([("status", 1), ("updated_at", -1)])
    await db.user_preferences.create_index("user_id", unique=True)
    await db.saved_jobs.create_index(
        [("candidate_id", 1), ("job_id", 1)], unique=True
    )
    await db.job_views.create_index(
        [("candidate_id", 1), ("job_id", 1)], unique=True
    )
    await db.job_views.create_index([("candidate_id", 1), ("viewed_at", -1)])
    await db.saved_candidates.create_index([("recruiter_id", 1), ("candidate_id", 1)], unique=True)
    await db.saved_candidates.create_index([("recruiter_id", 1), ("created_at", -1)])
    await db.saved_searches.create_index([("recruiter_id", 1), ("name", 1)], unique=True)
    await db.saved_searches.create_index([("recruiter_id", 1), ("updated_at", -1)])

    # Existing messaging features.
    await db.messages.create_index([("recipient_id", 1), ("is_read", 1), ("created_at", -1)])
    await db.messages.create_index([("sender_id", 1), ("recipient_id", 1), ("created_at", 1)])

    # Central question bank. One collection shared by every job and recruiter.
    await db.question_bank.create_index([("topic", 1), ("subtopic", 1), ("difficulty", 1), ("is_active", 1)])
    await db.question_bank.create_index([("topic", 1), ("is_active", 1), ("created_at", -1)])
    await db.question_bank.create_index([("is_active", 1), ("created_at", -1)])
    await db.question_bank.create_index([("created_at", -1)])
    await db.question_bank.create_index(
        "question_text_key",
        unique=True,
        name="unique_question_text_key",
        partialFilterExpression={"question_text_key": {"$type": "string"}},
    )
    await db.assessments.create_index([("recruiter_id", 1), ("created_at", -1)])
    await db.assessments.create_index([("candidate_id", 1), ("created_at", -1)])
    await db.assessments.create_index([("application_id", 1)], unique=True)
    await db.assessment_templates.create_index([("recruiter_id", 1), ("updated_at", -1)])
    await db.assessment_templates.create_index([("job_id", 1), ("status", 1)])
    await db.assessment_attempts.create_index([("assessment_id", 1), ("candidate_id", 1)], unique=True)
    await db.assessment_attempts.create_index([("candidate_id", 1), ("created_at", -1)])
    await db.proctoring_sessions.create_index([("assessment_id", 1), ("candidate_id", 1)], unique=True)
    await db.proctoring_sessions.create_index([("recruiter_id", 1), ("updated_at", -1)])
    await db.candidate_ai_chats.create_index([("candidate_id", 1), ("updated_at", -1)])
    await db.candidate_ai_chats.create_index([("candidate_id", 1), ("conversation_id", 1)], unique=True)
    await db.interviews.create_index("room_code", unique=True)
    await db.interviews.create_index([("recruiter_id", 1), ("scheduled_at", -1)])
    await db.interviews.create_index([("candidate_id", 1), ("scheduled_at", -1)])
    await db.interviews.create_index([("application_id", 1), ("created_at", -1)])

    # Seed central question bank with default technical MCQs if not already populated
    try:
        await seed_question_bank(db)
    except Exception as exc:
        print(f"Notice: Question bank seeding deferred or failed: {exc}")

    print(f"MongoDB collections and indexes initialized ({len(REQUIRED_COLLECTIONS)} required collections).")
