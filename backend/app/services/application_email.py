from email.message import EmailMessage
import smtplib
import ssl

from app.config import settings


def _deliver_status_email(recipient: str, candidate_name: str, job_title: str, status: str) -> None:
    if not settings.smtp_host or not settings.smtp_from_email:
        raise RuntimeError("Email is not configured. Set SMTP_HOST and SMTP_FROM_EMAIL in backend/.env.")

    label = {
        "accepted": "accepted",
        "rejected": "declined",
        "shortlisted": "shortlisted for the next stage",
        "interview_scheduled": "scheduled for an interview",
        "round_1_cleared": "successful in the first-round assessment",
        "round_1_not_cleared": "not successful in the first-round assessment",
    }.get(status, status.replace("_", " "))
    message = EmailMessage()
    message["Subject"] = f"Application update: {job_title}"
    message["From"] = settings.smtp_from_email
    message["To"] = recipient
    message.set_content(
        f"Hello {candidate_name or 'Candidate'},\n\n"
        f"Your application for {job_title} has been {label}. "
        "Sign in to SkillSphere to view the latest status.\n\n"
        "Regards,\nSkillSphere"
    )

    context = ssl.create_default_context()
    with smtplib.SMTP(settings.smtp_host, settings.smtp_port, timeout=15) as client:
        client.ehlo()
        if settings.smtp_use_tls:
            client.starttls(context=context)
            client.ehlo()
        if settings.smtp_username:
            client.login(settings.smtp_username, settings.smtp_password or "")
        client.send_message(message)


async def send_application_status_email(
    recipient: str | None,
    candidate_name: str,
    job_title: str,
    status: str,
    attempts: int = 1,
) -> dict:
    from asyncio import to_thread
    from datetime import datetime, timezone

    delivered_at = datetime.now(timezone.utc)
    result = {
        "status": "failed",
        "application_status": status,
        "attempts": attempts,
        "updated_at": delivered_at,
        "sent_at": None,
        "error": None,
    }
    try:
        if not recipient:
            raise RuntimeError("Candidate email address is unavailable.")
        await to_thread(_deliver_status_email, recipient, candidate_name, job_title, status)
        result.update({"status": "sent", "sent_at": delivered_at})
    except Exception as exc:
        result["error"] = str(exc)[:500]
    return result
