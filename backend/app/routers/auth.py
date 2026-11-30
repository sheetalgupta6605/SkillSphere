from datetime import datetime, timedelta, timezone
import hashlib
import logging
from pathlib import Path
import secrets
from uuid import uuid4

from bson import ObjectId
from fastapi import APIRouter, Depends, File, HTTPException, UploadFile, status
from fastapi.responses import FileResponse
from fastapi.security import OAuth2PasswordRequestForm
from pymongo.errors import DuplicateKeyError, PyMongoError

from app.database import get_database
from app.dependencies import current_user
from app.config import settings
from app.services.application_email import send_email_event, send_welcome_email
from app.schemas.auth import (
    AccountUpdate,
    CandidateRegisterRequest,
    ForgotPasswordRequest,
    LoginRequest,
    PasswordChangeRequest,
    RegisterRequest,
    RecruiterRegisterRequest,
    ResetPasswordRequest,
    TokenResponse,
    UserResponse,
)
from app.utils.auth import create_access_token, hash_password, verify_password


router = APIRouter(prefix="/api/auth", tags=["Authentication"])
logger = logging.getLogger("skillsphere.auth")
PROFILE_PICTURE_DIR = Path(settings.upload_directory).resolve().parent / "profile_pictures"
PROFILE_PICTURE_TYPES = {
    "image/png": (".png", lambda data: data.startswith(b"\x89PNG\r\n\x1a\n")),
    "image/jpeg": (".jpg", lambda data: data.startswith(b"\xff\xd8\xff")),
    "image/webp": (".webp", lambda data: len(data) >= 12 and data[:4] == b"RIFF" and data[8:12] == b"WEBP"),
}
MAX_PROFILE_PICTURE_BYTES = 2 * 1024 * 1024


def user_response(user: dict) -> UserResponse:
    account_status = user.get("account_status", "active")
    is_active = bool(user.get("is_active", True)) and account_status == "active"
    return UserResponse(
        id=str(user["_id"]),
        email=user["email"],
        full_name=user["full_name"],
        role=user["role"],
        is_active=is_active,
        account_status=account_status,
    )


async def _create_user(payload, role: str, db, company_data: dict | None = None) -> UserResponse:
    email = str(payload.email).strip().lower()
    if await db.users.find_one({"email": email}):
        raise HTTPException(status_code=409, detail="Email is already registered")

    now = datetime.now(timezone.utc)
    user_id = ObjectId()
    user = {
        "_id": user_id,
        "email": email,
        "password_hash": hash_password(payload.password),
        "full_name": payload.full_name.strip(),
        "role": role,
        "is_active": True,
        "account_status": "active",
        "auth_version": 0,
        "created_at": now,
        "updated_at": now,
    }
    inserted_user = inserted_profile = inserted_legacy = inserted_company = False
    profile_id = ObjectId()
    legacy_id = ObjectId()
    company_id = ObjectId() if company_data else None

    try:
        await db.users.insert_one(user)
        inserted_user = True
        if role == "candidate":
            profile = {
                "_id": profile_id,
                "candidate_id": str(profile_id),
                "user_id": str(user_id),
                "email": email,
                "full_name": user["full_name"],
                "contact_number": payload.contact_number,
                "contact_details": {"phone": payload.contact_number} if payload.contact_number else {},
                "education": [],
                "experience": [],
                "projects": [],
                "certifications": [],
                "skills": [],
                "created_at": now,
                "updated_at": now,
            }
            await db.candidates.insert_one(profile)
            inserted_profile = True
            # Keep the existing frontend's profile collection in sync during migration.
            await db.candidate_profiles.insert_one({
                "_id": legacy_id,
                "user_id": str(user_id),
                "email": email,
                "full_name": user["full_name"],
                "contact_number": payload.contact_number,
                "skills": [],
                "created_at": now,
                "updated_at": now,
            })
            inserted_legacy = True
        else:
            company = {
                "_id": company_id,
                "company_id": str(company_id),
                "recruiter_id": str(user_id),
                "company_name": company_data["company_name"].strip(),
                "status": "active",
                "website": str(company_data["company_website"]) if company_data.get("company_website") else None,
                "location": company_data["company_location"].strip(),
                "description": "",
                "contact_information": {"email": email, "phone": payload.contact_number},
                "created_at": now,
                "updated_at": now,
            }
            await db.companies.insert_one(company)
            inserted_company = True
            recruiter_id = ObjectId()
            await db.recruiters.insert_one({
                "_id": recruiter_id,
                "recruiter_id": str(recruiter_id),
                "user_id": str(user_id),
                "company_id": str(company_id),
                "designation": "",
                "contact_number": payload.contact_number,
                "recruiter_details": {},
                "created_at": now,
                "updated_at": now,
            })
            inserted_profile = True
            await db.recruiter_profiles.insert_one({
                "_id": legacy_id,
                "user_id": str(user_id),
                "email": email,
                "full_name": user["full_name"],
                "company_id": str(company_id),
                "created_at": now,
                "updated_at": now,
            })
            inserted_legacy = True
    except DuplicateKeyError as exc:
        if inserted_legacy:
            await (db.candidate_profiles if role == "candidate" else db.recruiter_profiles).delete_one({"_id": legacy_id})
        if inserted_profile:
            await (db.candidates if role == "candidate" else db.recruiters).delete_one({"_id": profile_id if role == "candidate" else recruiter_id})
        if inserted_company:
            await db.companies.delete_one({"_id": company_id})
        if inserted_user:
            await db.users.delete_one({"_id": user_id})
        raise HTTPException(status_code=409, detail="Email is already registered") from exc
    except Exception as exc:
        try:
            if inserted_legacy:
                await (db.candidate_profiles if role == "candidate" else db.recruiter_profiles).delete_one({"_id": legacy_id})
            if inserted_profile:
                await (db.candidates if role == "candidate" else db.recruiters).delete_one({"_id": profile_id if role == "candidate" else recruiter_id})
            if inserted_company:
                await db.companies.delete_one({"_id": company_id})
            if inserted_user:
                await db.users.delete_one({"_id": user_id})
        except PyMongoError:
            raise HTTPException(status_code=503, detail="Registration could not be completed; contact support to verify account setup") from exc
        raise
    try:
        await send_welcome_email(db, user)
    except Exception:
        # Account creation must not fail because a mail provider is unavailable.
        pass
    return user_response(user)


@router.post("/register/candidate", response_model=UserResponse, status_code=status.HTTP_201_CREATED)
async def register_candidate(payload: CandidateRegisterRequest, db=Depends(get_database)):
    return await _create_user(payload, "candidate", db)


@router.post("/register/recruiter", response_model=UserResponse, status_code=status.HTTP_201_CREATED)
async def register_recruiter(payload: RecruiterRegisterRequest, db=Depends(get_database)):
    company = {
        "company_name": payload.company_name,
        "company_website": payload.company_website,
        "company_location": payload.company_location,
    }
    result = await _create_user(payload, "recruiter", db, company)
    return result


@router.post("/register", response_model=UserResponse, status_code=status.HTTP_201_CREATED, deprecated=True)
async def register_legacy(payload: RegisterRequest, db=Depends(get_database)):
    if payload.role == "candidate":
        return await _create_user(payload, "candidate", db)
    if not payload.company_name or not payload.company_location:
        raise HTTPException(status_code=422, detail="Recruiter registration requires company name and location")
    company = {
        "company_name": payload.company_name,
        "company_website": payload.company_website,
        "company_location": payload.company_location,
    }
    result = await _create_user(payload, "recruiter", db, company)
    return result


async def _authenticate(email: str, password: str, db) -> TokenResponse:
    user = await db.users.find_one({"email": email.strip().lower()})
    if not user or not user.get("password_hash") or not verify_password(password, user["password_hash"]):
        raise HTTPException(status_code=401, detail="Invalid email or password")
    if not user.get("is_active", True) or user.get("account_status", "active") != "active":
        reason = "blocked" if user.get("account_status") == "blocked" else "deactivated"
        raise HTTPException(status_code=403, detail=f"Account is {reason}")
    return TokenResponse(
        access_token=create_access_token(str(user["_id"]), user["role"], user.get("auth_version", 0)),
        user=user_response(user),
    )


@router.post("/login", response_model=TokenResponse)
async def login(payload: LoginRequest, db=Depends(get_database)):
    return await _authenticate(str(payload.email), payload.password, db)


@router.post("/token", response_model=TokenResponse, include_in_schema=False)
async def token(form_data: OAuth2PasswordRequestForm = Depends(), db=Depends(get_database)):
    """OAuth2 form endpoint used by Swagger's Authorize dialog."""
    return await _authenticate(form_data.username, form_data.password, db)


@router.post("/logout")
async def logout(user: dict = Depends(current_user), db=Depends(get_database)):
    await db.users.update_one(
        {"_id": user["_id"]},
        {"$inc": {"auth_version": 1}, "$set": {"updated_at": datetime.now(timezone.utc)}},
    )
    return {"message": "Logged out successfully"}


@router.get("/me", response_model=UserResponse)
async def me(user: dict = Depends(current_user)):
    return user_response(user)


def account_response(user: dict) -> dict:
    picture = user.get("profile_picture")
    return {"id": str(user["_id"]), "full_name": user.get("full_name", ""), "email": user.get("email", ""), "phone": user.get("contact_number", ""), "role": user.get("role"), "profile_picture": picture, "is_active": bool(user.get("is_active", True))}


@router.get("/account")
async def get_account(user: dict = Depends(current_user)):
    return account_response(user)


@router.put("/account")
async def update_account(payload: AccountUpdate, user: dict = Depends(current_user), db=Depends(get_database)):
    if user.get("role") not in {"candidate", "recruiter"}:
        raise HTTPException(status_code=403, detail="Admin account details are read-only")
    email = str(payload.email).strip().lower()
    collision = await db.users.find_one({"email": email, "_id": {"$ne": user["_id"]}}, {"_id": 1})
    if collision:
        raise HTTPException(status_code=409, detail="Email is already in use")
    now = datetime.now(timezone.utc)
    values = {"full_name": payload.full_name, "email": email, "contact_number": payload.phone, "updated_at": now}
    try:
        await db.users.update_one({"_id": user["_id"]}, {"$set": values})
    except DuplicateKeyError as exc:
        raise HTTPException(status_code=409, detail="Email is already in use") from exc
    user_id = str(user["_id"])
    if user.get("role") == "candidate":
        profile_values = {"full_name": payload.full_name, "email": email, "phone": payload.phone, "contact_number": payload.phone, "updated_at": now}
        await db.candidates.update_one({"user_id": user_id}, {"$set": profile_values})
        await db.candidate_profiles.update_one({"user_id": user_id}, {"$set": profile_values})
    else:
        profile_values = {"full_name": payload.full_name, "email": email, "contact_number": payload.phone, "updated_at": now}
        await db.recruiters.update_one({"user_id": user_id}, {"$set": profile_values})
        await db.recruiter_profiles.update_one({"user_id": user_id}, {"$set": profile_values})
    return account_response({**user, **values})


@router.post("/profile-picture")
async def upload_profile_picture(file: UploadFile = File(...), user: dict = Depends(current_user), db=Depends(get_database)):
    if user.get("role") not in {"candidate", "recruiter"}:
        raise HTTPException(status_code=403, detail="Admin account details are read-only")
    content_type = (file.content_type or "").lower()
    metadata = PROFILE_PICTURE_TYPES.get(content_type)
    if not metadata:
        raise HTTPException(status_code=415, detail="Upload a PNG, JPEG, or WebP profile picture")
    data = await file.read(MAX_PROFILE_PICTURE_BYTES + 1)
    extension, signature_check = metadata
    if not data or len(data) > MAX_PROFILE_PICTURE_BYTES:
        raise HTTPException(status_code=413, detail="Profile picture must be 2 MB or smaller")
    if not signature_check(data):
        raise HTTPException(status_code=415, detail="The uploaded file does not match its image type")
    PROFILE_PICTURE_DIR.mkdir(parents=True, exist_ok=True)
    filename = f"{uuid4().hex}{extension}"
    (PROFILE_PICTURE_DIR / filename).write_bytes(data)
    picture_url = f"/api/auth/profile-pictures/{filename}"
    now = datetime.now(timezone.utc)
    user_id = str(user["_id"])
    await db.users.update_one({"_id": user["_id"]}, {"$set": {"profile_picture": picture_url, "updated_at": now}})
    profile_update = {"profile_picture": picture_url, "profile_photo": picture_url, "updated_at": now}
    if user.get("role") == "candidate":
        await db.candidates.update_one({"user_id": user_id}, {"$set": profile_update})
        await db.candidate_profiles.update_one({"user_id": user_id}, {"$set": profile_update})
    else:
        await db.recruiters.update_one({"user_id": user_id}, {"$set": profile_update})
        await db.recruiter_profiles.update_one({"user_id": user_id}, {"$set": profile_update})
    return {"profile_picture": picture_url}


@router.get("/profile-pictures/{filename}")
async def get_profile_picture(filename: str):
    if not filename or "/" in filename or "\\" in filename or not filename.endswith((".png", ".jpg", ".webp")):
        raise HTTPException(status_code=404, detail="Profile picture not found")
    path = PROFILE_PICTURE_DIR / filename
    if not path.is_file():
        raise HTTPException(status_code=404, detail="Profile picture not found")
    return FileResponse(path)


@router.put("/change-password")
async def change_password(payload: PasswordChangeRequest, user: dict = Depends(current_user), db=Depends(get_database)):
    if user.get("role") not in {"candidate", "recruiter"}:
        raise HTTPException(status_code=403, detail="Admin account details are read-only")
    if not verify_password(payload.current_password, user.get("password_hash", "")):
        raise HTTPException(status_code=400, detail="Current password is incorrect")
    await db.users.update_one(
        {"_id": user["_id"]},
        {"$set": {"password_hash": hash_password(payload.password), "updated_at": datetime.now(timezone.utc)}, "$inc": {"auth_version": 1}},
    )
    return {"message": "Password changed. Please sign in again."}


@router.post("/forgot-password")
async def forgot_password(payload: ForgotPasswordRequest, db=Depends(get_database)):
    # Always return the same response so this endpoint cannot be used to
    # discover which email addresses have SkillSphere accounts.
    generic_response = {"message": "If an account exists for that email, a password reset link has been sent."}
    # Fail consistently before checking account existence if the deployment
    # has no mail transport configured; never claim a link was sent in that case.
    if not settings.smtp_host or not settings.smtp_from_email:
        logger.error("Password reset email is unavailable because SMTP_HOST or SMTP_FROM_EMAIL is not configured.")
        raise HTTPException(
            status_code=503,
            detail="Password reset email is temporarily unavailable. Please contact support or try again later.",
        )
    email = str(payload.email).strip().lower()
    user = await db.users.find_one({"email": email})
    if not user or not user.get("is_active", True) or user.get("account_status", "active") != "active":
        return generic_response

    raw_token = secrets.token_urlsafe(32)
    token_hash = hashlib.sha256(raw_token.encode("utf-8")).hexdigest()
    now = datetime.now(timezone.utc)
    expires_at = now + timedelta(minutes=30)
    await db.users.update_one(
        {"_id": user["_id"]},
        {"$set": {
            "password_reset_token_hash": token_hash,
            "password_reset_expires_at": expires_at,
            "password_reset_requested_at": now,
        }},
    )

    delivery = await send_email_event(
        db,
        event_key=f"password-reset:{user['_id']}:{token_hash[:24]}",
        recipient=user.get("email"),
        recipient_id=str(user["_id"]),
        recipient_name=user.get("full_name") or "there",
        subject="Reset your SkillSphere password",
        headline="Reset your password",
        intro="We received a request to reset your SkillSphere password. This link expires in 30 minutes and can only be used once.",
        details=[{"label": "Link expires", "value": "30 minutes after this email was requested"}],
        action_url=f"/reset-password?token={raw_token}",
        action_label="Reset password",
    )
    if delivery.get("status") != "sent":
        logger.error(
            "Password reset email delivery failed (user_id=%s, event_key=%s, attempts=%s).",
            str(user["_id"]),
            delivery.get("event_key"),
            delivery.get("attempts", 0),
        )
        # Do not leave a usable token behind when no email was delivered.
        await db.users.update_one(
            {"_id": user["_id"], "password_reset_token_hash": token_hash},
            {"$unset": {"password_reset_token_hash": "", "password_reset_expires_at": "", "password_reset_requested_at": ""}},
        )
    return generic_response


@router.post("/reset-password")
async def reset_password(payload: ResetPasswordRequest, db=Depends(get_database)):
    token_hash = hashlib.sha256(payload.token.encode("utf-8")).hexdigest()
    now = datetime.now(timezone.utc)
    result = await db.users.update_one(
        {
            "password_reset_token_hash": token_hash,
            "password_reset_expires_at": {"$gt": now},
            "is_active": {"$ne": False},
            "account_status": {"$ne": "blocked"},
        },
        {
            "$set": {"password_hash": hash_password(payload.password), "updated_at": now},
            "$unset": {"password_reset_token_hash": "", "password_reset_expires_at": "", "password_reset_requested_at": ""},
            "$inc": {"auth_version": 1},
        },
    )
    if result.modified_count != 1:
        raise HTTPException(status_code=400, detail="This password reset link is invalid or has expired. Request a new one.")
    return {"message": "Your password has been reset. You can now sign in with your new password."}
