from datetime import datetime, timezone

from fastapi import APIRouter, Depends, HTTPException

from app.database import get_database
from app.database.profiles import find_candidate_profile, profile_completion, serialize_candidate_profile, update_candidate_profile
from app.dependencies import require_role
from app.schemas.candidate import CandidateProfileUpdate
from app.services.resume import decontaminate_education, education_has_any_leak, education_has_project_leak
from app.routers.resumes import reprocess_stored_resume


router = APIRouter(prefix="/api/candidates", tags=["Candidates"])


@router.get("/me")
@router.get("/profile")
async def get_profile(user=Depends(require_role("candidate")), db=Depends(get_database)):
    candidate_id = str(user["_id"])
    profile = await find_candidate_profile(db, candidate_id)
    if profile and education_has_any_leak(profile.get("education"), profile.get("projects")):
        saved_resumes = await db.resumes.find({"candidate_id": candidate_id, "content_type": "application/pdf"}).sort("created_at", -1).to_list(length=50)
        for resume in saved_resumes:
            if await reprocess_stored_resume(db, resume, candidate_id):
                profile = await find_candidate_profile(db, candidate_id)
                break
    if profile:
        clean_edu, leaked_certs, leaked_soft = decontaminate_education(profile.get("education", []))
        if leaked_certs or leaked_soft or clean_edu != profile.get("education", []):
            profile["education"] = clean_edu
            if leaked_certs:
                profile["certifications"] = list(dict.fromkeys(profile.get("certifications", []) + leaked_certs))
            if leaked_soft:
                profile["soft_skills"] = list(dict.fromkeys(profile.get("soft_skills", []) + leaked_soft))
            await update_candidate_profile(db, candidate_id, {
                "education": clean_edu,
                "certifications": profile.get("certifications", []),
                "soft_skills": profile.get("soft_skills", []),
            })
    return serialize_candidate_profile(profile) or {"user_id": str(user["_id"]), "email": user["email"], "full_name": user["full_name"], "skills": [], "education": [], "experience": [], "projects": [], "completion": profile_completion({"full_name": user["full_name"]})}


@router.put("/me")
@router.put("/profile")
async def update_profile(payload: CandidateProfileUpdate, user=Depends(require_role("candidate")), db=Depends(get_database)):
    profile = payload.model_dump(mode="json", exclude_unset=True)
    profile.pop("email", None)
    if "full_name" in profile:
        profile["full_name"] = profile["full_name"].strip()
        await db.users.update_one({"_id": user["_id"]}, {"$set": {"full_name": profile["full_name"], "updated_at": datetime.now(timezone.utc)}})
    return serialize_candidate_profile(await update_candidate_profile(db, str(user["_id"]), profile))

