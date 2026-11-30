import asyncio
import logging
from contextlib import asynccontextmanager

from fastapi import FastAPI, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse

from app.config import settings
from app.database import DatabaseUnavailableError, close_database, connect_to_database
from app.database.indexes import create_indexes
from app.routers import (
    admin,
    applications,
    candidate_assistant,
    assessment,
    auth,
    candidates,
    companies,
    health,
    interviews,
    jobs,
    matching,
    messages,
    notifications,
    realtime,
    recruiter,
    resumes,
    resume_search,
)

logger = logging.getLogger("skillsphere.startup")


async def initialize_database_with_retries() -> None:
    """Connect MongoDB with retries; index problems must not discard a good connection."""
    retry_delay = 2

    while True:
        try:
            await connect_to_database()
        except asyncio.CancelledError:
            raise
        except Exception as exc:
            try:
                await close_database()
            except Exception:
                logger.warning("MongoDB cleanup failed after startup error.")

            detail = str(exc) if isinstance(exc, RuntimeError) else type(exc).__name__
            logger.warning(
                "MongoDB initialization failed (%s). Retrying in %s seconds.",
                detail,
                retry_delay,
            )
            await asyncio.sleep(retry_delay)
            retry_delay = min(retry_delay * 2, 30)
            continue

        # A duplicate or incompatible legacy index should be diagnosed, but it
        # must not close an otherwise healthy Mongo connection and take every
        # API route offline. Index setup is retried on the next process start.
        try:
            await create_indexes()
            logger.info("MongoDB connection and index setup completed.")
        except asyncio.CancelledError:
            raise
        except Exception:
            logger.exception("MongoDB is connected, but index setup was incomplete.")
        return


@asynccontextmanager
async def lifespan(_: FastAPI):
    database_task = asyncio.create_task(initialize_database_with_retries())
    try:
        yield
    finally:
        database_task.cancel()
        try:
            await database_task
        except asyncio.CancelledError:
            pass
        await close_database()


app = FastAPI(
    title="SkillSphere API",
    description="Career and job portal API backed by MongoDB.",
    version="0.1.0",
    lifespan=lifespan,
)


@app.exception_handler(DatabaseUnavailableError)
async def database_unavailable_handler(
    _: Request, exc: DatabaseUnavailableError
) -> JSONResponse:
    return JSONResponse(status_code=503, content={"detail": str(exc)})


@app.get("/", tags=["Health"])
async def root() -> dict[str, str]:
    return {"message": "SkillSphere API is running successfully"}

# Allow all configured frontend origins (comma-separated in .env FRONTEND_URL).
# Always includes both localhost and 127.0.0.1 variants so CORS works
# regardless of which address the browser uses.
_allowed_origins = list(
    dict.fromkeys(
        settings.frontend_origins
        + [
            "http://localhost:5173",
            "https://skillsphere-frontend-0ui6.onrender.com",
            "http://127.0.0.1:5173",
            "http://localhost:5174",
            "http://127.0.0.1:5174",
        ]
    )
)

app.include_router(health.router)
app.include_router(auth.router)
app.include_router(candidates.router)
app.include_router(jobs.router)
app.include_router(resumes.router)
app.include_router(matching.router)
app.include_router(matching.job_match_router)
app.include_router(matching.resume_analysis_router)
app.include_router(recruiter.router)
app.include_router(assessment.router)
app.include_router(assessment.admin_question_router)
app.include_router(resume_search.router)
app.include_router(companies.router)
app.include_router(admin.router)
app.include_router(applications.router)
app.include_router(candidate_assistant.router)
app.include_router(notifications.router)
app.include_router(messages.router)
app.include_router(realtime.router)
app.include_router(interviews.router)
app.include_router(interviews.ws_router)

# Wrap the complete ASGI app so CORS headers are also attached to unhandled
# 500 responses created by Starlette's outer server-error middleware. Without
# this, browsers misreport those backend failures as CORS/network errors.
_fastapi_app = app
app = CORSMiddleware(
    app=_fastapi_app,
    allow_origins=_allowed_origins,
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)
# Keep FastAPI's schema accessor available to existing tests and tooling.
app.openapi = _fastapi_app.openapi
