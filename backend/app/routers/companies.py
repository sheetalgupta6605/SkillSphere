from datetime import datetime, timezone
from pathlib import Path
from uuid import uuid4

from bson import ObjectId
from fastapi import APIRouter, Depends, File, Form, HTTPException, UploadFile
from fastapi.responses import FileResponse

from app.config import settings
from app.database import get_database
from app.dependencies import require_role
from app.schemas.recruiter import CompanyProfileUpdate

router = APIRouter(prefix="/api/companies", tags=["Companies"])
LOGO_DIR = Path(settings.upload_directory).parent / "company_logos"
MAX_LOGO_BYTES = 2 * 1024 * 1024
IMAGE_TYPES = {
    "image/png": (".png", lambda data: data.startswith(b"\x89PNG\r\n\x1a\n")),
    "image/jpeg": (".jpg", lambda data: data.startswith(b"\xff\xd8\xff")),
    "image/webp": (".webp", lambda data: len(data) >= 12 and data[:4] == b"RIFF" and data[8:12] == b"WEBP"),
}


def serialize(company: dict | None, user: dict) -> dict | None:
    if not company:
        return None
    result = dict(company)
    result.pop("publicly_visible", None)
    result["id"] = str(result.pop("_id", result.get("company_id", "")))
    contact = result.get("contact_information") or {}
    result.setdefault("company_email", contact.get("email") or user.get("email"))
    result.setdefault("contact_number", contact.get("phone") or user.get("contact_number", ""))
    result.setdefault("social_links", {})
    result.setdefault("status", "active")
    return result


def _updates(payload: CompanyProfileUpdate, recruiter_id: str) -> dict:
    updates = payload.model_dump(exclude_unset=True)
    if "company_name" in updates and not updates["company_name"]:
        raise HTTPException(status_code=422, detail="Company name is required.")
    updates.pop("publicly_visible", None)
    updates.update({"recruiter_id": recruiter_id, "updated_at": datetime.now(timezone.utc)})
    return updates


async def _save_company(db, company: dict, updates: dict) -> dict:
    recruiter_id = company["recruiter_id"]
    contact = dict(company.get("contact_information") or {})
    if "company_email" in updates:
        contact["email"] = updates.pop("company_email")
    if "contact_number" in updates:
        contact["phone"] = updates.pop("contact_number")
    if contact:
        updates["contact_information"] = contact
    updates.pop("company_id", None)
    updates.pop("status", None)
    updates.pop("publicly_visible", None)
    updates.setdefault("recruiter_id", recruiter_id)
    await db.companies.update_one(
        {"_id": company["_id"], "recruiter_id": recruiter_id},
        {"$set": updates, "$unset": {"publicly_visible": ""}},
    )
    return await db.companies.find_one({"_id": company["_id"], "recruiter_id": recruiter_id})


@router.get("")
async def list_my_companies(user=Depends(require_role("recruiter")), db=Depends(get_database)):
    recruiter_id = str(user["_id"])
    companies = await db.companies.find({"recruiter_id": recruiter_id}).sort("created_at", -1).to_list(length=500)
    return [serialize(company, user) for company in companies]


@router.post("", status_code=201)
async def create_company(payload: CompanyProfileUpdate, user=Depends(require_role("recruiter")), db=Depends(get_database)):
    recruiter_id = str(user["_id"])
    updates = _updates(payload, recruiter_id)
    if not updates.get("company_name"):
        raise HTTPException(status_code=422, detail="Company name is required.")
    company_id = ObjectId()
    now = datetime.now(timezone.utc)
    company = {
        "_id": company_id,
        "company_id": str(company_id),
        **updates,
        "status": "active",
        "created_at": now,
    }
    contact = {}
    if "company_email" in company:
        contact["email"] = company.pop("company_email")
    if "contact_number" in company:
        contact["phone"] = company.pop("contact_number")
    if contact:
        company["contact_information"] = contact
    company.pop("publicly_visible", None)
    await db.companies.insert_one(company)
    return serialize(company, user)


@router.get("/me")
async def get_my_company(user=Depends(require_role("recruiter")), db=Depends(get_database)):
    company = await db.companies.find_one({"recruiter_id": str(user["_id"])}, sort=[("created_at", 1)])
    return serialize(company, user)


@router.put("/me")
async def update_my_company(payload: CompanyProfileUpdate, user=Depends(require_role("recruiter")), db=Depends(get_database)):
    company = await db.companies.find_one({"recruiter_id": str(user["_id"])}, sort=[("created_at", 1)])
    if not company:
        return await create_company(payload, user, db)
    saved = await _save_company(db, company, _updates(payload, str(user["_id"])))
    return serialize(saved, user)


@router.get("/{company_id}")
async def get_company(company_id: str, user=Depends(require_role("recruiter")), db=Depends(get_database)):
    if not ObjectId.is_valid(company_id):
        raise HTTPException(status_code=400, detail="Invalid company profile ID")
    company = await db.companies.find_one({"_id": ObjectId(company_id), "recruiter_id": str(user["_id"])})
    if not company:
        raise HTTPException(status_code=404, detail="Company profile not found")
    return serialize(company, user)


@router.put("/{company_id}")
async def update_company(company_id: str, payload: CompanyProfileUpdate, user=Depends(require_role("recruiter")), db=Depends(get_database)):
    if not ObjectId.is_valid(company_id):
        raise HTTPException(status_code=400, detail="Invalid company profile ID")
    query = {"_id": ObjectId(company_id), "recruiter_id": str(user["_id"])}
    company = await db.companies.find_one(query)
    if not company:
        raise HTTPException(status_code=404, detail="Company profile not found")
    return serialize(await _save_company(db, company, _updates(payload, str(user["_id"]))), user)


@router.patch("/{company_id}/status")
async def set_company_status(company_id: str, payload: dict, user=Depends(require_role("recruiter")), db=Depends(get_database)):
    if not ObjectId.is_valid(company_id):
        raise HTTPException(status_code=400, detail="Invalid company profile ID")
    new_status = payload.get("status")
    if new_status not in {"active", "paused"}:
        raise HTTPException(status_code=422, detail="Status must be active or paused.")
    query = {"_id": ObjectId(company_id), "recruiter_id": str(user["_id"])}
    result = await db.companies.update_one(query, {"$set": {"status": new_status, "updated_at": datetime.now(timezone.utc)}, "$unset": {"publicly_visible": ""}})
    if not result.matched_count:
        raise HTTPException(status_code=404, detail="Company profile not found")
    return {"id": company_id, "status": new_status}


async def _upload_logo(file: UploadFile, company: dict, db) -> dict:
    content_type = (file.content_type or "").lower()
    metadata = IMAGE_TYPES.get(content_type)
    if not metadata:
        raise HTTPException(status_code=415, detail="Upload a PNG, JPEG, or WebP company logo.")
    data = await file.read(MAX_LOGO_BYTES + 1)
    if not data or len(data) > MAX_LOGO_BYTES:
        raise HTTPException(status_code=413, detail="Company logo must be 2 MB or smaller.")
    extension, signature_check = metadata
    if not signature_check(data):
        raise HTTPException(status_code=415, detail="The uploaded file does not match its image type.")
    LOGO_DIR.mkdir(parents=True, exist_ok=True)
    filename = f"{uuid4().hex}{extension}"
    (LOGO_DIR / filename).write_bytes(data)
    logo_url = f"/api/companies/logos/{filename}"
    now = datetime.now(timezone.utc)
    await db.companies.update_one({"_id": company["_id"], "recruiter_id": company["recruiter_id"]}, {"$set": {"logo_url": logo_url, "updated_at": now}})
    return {"logo_url": logo_url}


@router.post("/logo")
async def upload_company_logo(file: UploadFile = File(...), company_id: str | None = Form(default=None), user=Depends(require_role("recruiter")), db=Depends(get_database)):
    recruiter_id = str(user["_id"])
    if company_id:
        if not ObjectId.is_valid(company_id):
            raise HTTPException(status_code=400, detail="Invalid company profile ID")
        company = await db.companies.find_one({"_id": ObjectId(company_id), "recruiter_id": recruiter_id})
    else:
        company = await db.companies.find_one({"recruiter_id": recruiter_id}, sort=[("created_at", 1)])
    if not company:
        raise HTTPException(status_code=404, detail="Save the company profile before uploading its logo.")
    return await _upload_logo(file, company, db)


@router.post("/{company_id}/logo")
async def upload_logo_for_company(company_id: str, file: UploadFile = File(...), user=Depends(require_role("recruiter")), db=Depends(get_database)):
    if not ObjectId.is_valid(company_id):
        raise HTTPException(status_code=400, detail="Invalid company profile ID")
    company = await db.companies.find_one({"_id": ObjectId(company_id), "recruiter_id": str(user["_id"])})
    if not company:
        raise HTTPException(status_code=404, detail="Company profile not found")
    return await _upload_logo(file, company, db)


@router.get("/logos/{filename}")
async def get_company_logo(filename: str):
    if "/" in filename or "\\" in filename or not filename.endswith((".png", ".jpg", ".webp")):
        raise HTTPException(status_code=404, detail="Logo not found")
    path = LOGO_DIR / filename
    if not path.is_file():
        raise HTTPException(status_code=404, detail="Logo not found")
    return FileResponse(path)
