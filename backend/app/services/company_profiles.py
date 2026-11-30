from bson import ObjectId
from fastapi import HTTPException


async def resolve_recruiter_company(
    db,
    recruiter_id: str,
    company_id: str | None = None,
    *,
    allow_paused_id: str | None = None,
) -> dict:
    """Resolve an owned company for a job, requiring an explicit choice when ambiguous."""
    if company_id:
        if not ObjectId.is_valid(company_id):
            raise HTTPException(status_code=400, detail="Invalid company profile ID")
        company = await db.companies.find_one({"_id": ObjectId(company_id), "recruiter_id": recruiter_id})
        if not company:
            raise HTTPException(status_code=404, detail="Company profile not found")
        if company.get("status", "active") == "paused" and company_id != allow_paused_id:
            raise HTTPException(status_code=409, detail="This company profile is paused and cannot be selected for a new job.")
        if not company.get("company_name"):
            raise HTTPException(status_code=409, detail="Complete this company profile before posting a job.")
        return company

    active_companies = await db.companies.find(
        {"recruiter_id": recruiter_id, "status": {"$ne": "paused"}}
    ).sort("created_at", 1).to_list(length=500)
    if not active_companies:
        raise HTTPException(status_code=409, detail="Create or activate a company profile before posting a job.")
    if len(active_companies) > 1:
        raise HTTPException(status_code=422, detail="Select an active company profile for this job.")
    company = active_companies[0]
    if not company.get("company_name"):
        raise HTTPException(status_code=409, detail="Complete this company profile before posting a job.")
    return company
