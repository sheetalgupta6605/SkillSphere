from fastapi import APIRouter, Depends, HTTPException
from pymongo.errors import PyMongoError

from app.database import get_database


router = APIRouter(tags=["Health"])


@router.get("/health")
async def health_check() -> dict:
    return {
        "status": "success",
        "message": "SkillSphere backend is running",
    }


@router.get("/ready", include_in_schema=False)
async def readiness_check(db=Depends(get_database)) -> dict:
    """Report ready only when MongoDB can answer a real ping."""
    try:
        await db.command("ping")
    except PyMongoError as exc:
        raise HTTPException(status_code=503, detail="MongoDB is not ready") from exc
    return {"status": "ready", "database": "connected"}
