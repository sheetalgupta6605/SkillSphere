from datetime import datetime, timedelta, timezone

import jwt
import pytest
from bson import ObjectId
from fastapi import HTTPException

from app.config import settings
from app.dependencies import require_role, validate_user_session
from app.main import app


@pytest.mark.parametrize(
    ("actual_role", "required_role", "allowed"),
    [
        ("candidate", "candidate", True),
        ("candidate", "recruiter", False),
        ("candidate", "admin", False),
        ("recruiter", "candidate", False),
        ("recruiter", "recruiter", True),
        ("recruiter", "admin", False),
        ("admin", "candidate", False),
        ("admin", "recruiter", False),
        ("admin", "admin", True),
    ],
)
def test_role_guard_matrix(actual_role, required_role, allowed):
    dependency = require_role(required_role)
    user = {"role": actual_role}
    if allowed:
        assert dependency(user=user) == user
    else:
        with pytest.raises(HTTPException) as error:
            dependency(user=user)
        assert error.value.status_code == 403


def test_every_api_operation_is_authenticated_except_known_public_routes():
    public = {
        ("GET", "/health"),
        ("POST", "/api/auth/register/candidate"),
        ("POST", "/api/auth/register/recruiter"),
        ("POST", "/api/auth/register"),
        ("POST", "/api/auth/login"),
        ("GET", "/api/auth/profile-pictures/{filename}"),
        ("POST", "/api/auth/forgot-password"),
        ("POST", "/api/auth/reset-password"),
        ("GET", "/api/jobs"),
        ("GET", "/api/jobs/{job_id}"),
        ("GET", "/api/companies/logos/{filename}"),
    }
    spec = app.openapi()
    unprotected = {
        (method.upper(), path)
        for path, operations in spec["paths"].items()
        for method, operation in operations.items()
        if not operation.get("security")
    }
    assert unprotected == public


def test_jwt_role_claim_does_not_override_database_role(monkeypatch):
    secret = "test-only-secret-that-is-at-least-32-bytes-long"
    monkeypatch.setattr(settings, "jwt_secret_key", secret)
    user_id = ObjectId()
    token = jwt.encode(
        {
            "sub": str(user_id),
            "role": "admin",
            "ver": 4,
            "exp": datetime.now(timezone.utc) + timedelta(minutes=2),
        },
        secret,
        algorithm=settings.jwt_algorithm,
    )

    payload = jwt.decode(token, secret, algorithms=[settings.jwt_algorithm])
    database_user = {"_id": user_id, "role": "candidate", "auth_version": 4, "is_active": True, "account_status": "active"}
    resolved = validate_user_session(database_user, payload)
    assert resolved["role"] == "candidate"
