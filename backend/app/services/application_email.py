"""SkillSphere-branded SMTP delivery with durable idempotency and retry records."""

import asyncio
import html
import smtplib
import ssl
from datetime import datetime, timezone
from email.message import EmailMessage
from email.utils import formataddr
from urllib.parse import urljoin

from pymongo import ReturnDocument
from pymongo.errors import DuplicateKeyError

from app.config import settings


def _utc_text(value) -> str:
    if isinstance(value, datetime):
        current = value if value.tzinfo else value.replace(tzinfo=timezone.utc)
        return current.astimezone(timezone.utc).strftime("%b %d, %Y at %H:%M UTC")
    return str(value or "")


def _build_message(payload: dict) -> EmailMessage:
    recipient_name = str(payload.get("recipient_name") or "there")
    subject = str(payload.get("subject") or "A SkillSphere update")
    headline = str(payload.get("headline") or "A quick update from SkillSphere")
    intro = str(payload.get("intro") or "There is a new update in your SkillSphere account.")
    details = payload.get("details") or []
    rows_text = "\n".join(f"{item['label']}: {_utc_text(item.get('value'))}" for item in details)
    cta_url = str(payload.get("action_url") or "")
    cta_label = str(payload.get("action_label") or "Open SkillSphere")
    text = f"Hi {recipient_name},\n\n{headline}\n\n{intro}"
    if rows_text:
        text += f"\n\n{rows_text}"
    if cta_url:
        text += f"\n\n{cta_label}: {cta_url}"
    text += "\n\nRegards,\nSkillSphere"

    detail_rows = "".join(
        "<tr>"
        f"<td style=\"padding:10px 12px;color:#53616d;border-bottom:1px solid #e5edf3;\">{html.escape(str(item['label']))}</td>"
        f"<td style=\"padding:10px 12px;color:#172033;font-weight:600;border-bottom:1px solid #e5edf3;\">{html.escape(_utc_text(item.get('value')))}</td>"
        "</tr>"
        for item in details
    )
    button = (
        f'<p style="margin:24px 0 8px"><a href="{html.escape(cta_url, quote=True)}" '
        'style="display:inline-block;background:#17445f;color:#fff;text-decoration:none;'
        'font-weight:700;padding:12px 18px;border-radius:8px">'
        f"{html.escape(cta_label)}</a></p>"
        if cta_url else ""
    )
    html_body = f"""<!doctype html><html><body style="margin:0;background:#f0f5fa;font-family:Arial,Helvetica,sans-serif;color:#172033">
<div style="max-width:620px;margin:28px auto;padding:0 16px"><div style="overflow:hidden;background:#fff;border:1px solid #d5e2ef;border-radius:14px">
<div style="background:#17445f;padding:22px 28px;color:#fff;font-weight:700;font-size:20px">SkillSphere</div>
<div style="padding:28px"><p style="margin:0 0 8px;color:#28658b;font-size:12px;letter-spacing:1.4px;font-weight:700;text-transform:uppercase">Career updates, made clearer</p>
<h1 style="margin:0 0 14px;font-size:24px;line-height:1.3">{html.escape(headline)}</h1>
<p style="margin:0 0 18px;color:#475569;line-height:1.65">Hi {html.escape(recipient_name)}, {html.escape(intro)}</p>
{f'<table role="presentation" style="width:100%;border-collapse:collapse;background:#f8fbfd;border:1px solid #e5edf3;border-radius:8px">{detail_rows}</table>' if detail_rows else ''}
{button}<p style="margin:24px 0 0;color:#64748b;font-size:13px;line-height:1.6">You received this email because an event occurred in your SkillSphere account. If you have questions, sign in to review your account.</p>
</div><div style="border-top:1px solid #e5edf3;padding:15px 28px;color:#64748b;font-size:12px">SkillSphere · Your next opportunity starts here.</div></div></div></body></html>"""
    message = EmailMessage()
    message["Subject"] = subject
    message["From"] = formataddr(("SkillSphere", settings.smtp_from_email or ""))
    message["To"] = str(payload["recipient"])
    message.set_content(text)
    message.add_alternative(html_body, subtype="html")
    return message


def _send_smtp_sync(payload: dict) -> None:
    if not settings.smtp_host or not settings.smtp_from_email:
        raise RuntimeError("SMTP is not configured. Set SMTP_HOST and SMTP_FROM_EMAIL in backend/.env.")
    message = _build_message(payload)
    timeout = 20
    if settings.smtp_use_tls and settings.smtp_port == 465:
        with smtplib.SMTP_SSL(settings.smtp_host, settings.smtp_port, timeout=timeout, context=ssl.create_default_context()) as client:
            if settings.smtp_username:
                client.login(settings.smtp_username, settings.smtp_password or "")
            refused = client.send_message(message)
    else:
        with smtplib.SMTP(settings.smtp_host, settings.smtp_port, timeout=timeout) as client:
            client.ehlo()
            if settings.smtp_use_tls:
                client.starttls(context=ssl.create_default_context())
                client.ehlo()
            if settings.smtp_username:
                client.login(settings.smtp_username, settings.smtp_password or "")
            refused = client.send_message(message)
    if refused:
        raise RuntimeError(f"SMTP refused recipient: {', '.join(refused.keys())}")


def _summary(delivery: dict | None) -> dict | None:
    if not delivery:
        return None
    return {
        "event_key": delivery.get("event_key"),
        "status": delivery.get("status", "failed"),
        "attempts": int(delivery.get("attempts", 0)),
        "sent_at": delivery.get("sent_at"),
        "error": delivery.get("error"),
    }


async def _attempt_delivery(db, event_key: str, payload: dict, attempt: int) -> dict:
    attempted_at = datetime.now(timezone.utc)
    try:
        await asyncio.to_thread(_send_smtp_sync, payload)
        sent_at = datetime.now(timezone.utc)
        await db.email_deliveries.update_one(
            {"event_key": event_key},
            {"$set": {"status": "sent", "sent_at": sent_at, "error": None, "updated_at": sent_at}},
        )
        return {"event_key": event_key, "status": "sent", "attempts": attempt, "sent_at": sent_at, "error": None}
    except Exception as exc:
        error = str(exc)[:1000] or exc.__class__.__name__
        await db.email_deliveries.update_one(
            {"event_key": event_key},
            {"$set": {"status": "failed", "error": error, "updated_at": attempted_at}},
        )
        return {"event_key": event_key, "status": "failed", "attempts": attempt, "sent_at": None, "error": error}


async def send_email_event(db, *, event_key: str, recipient: str | None, recipient_id: str | None = None,
                           recipient_name: str = "", subject: str, headline: str, intro: str,
                           details: list[dict] | None = None, action_url: str = "", action_label: str = "Open SkillSphere") -> dict:
    """Insert an idempotent delivery record, then attempt SMTP without blocking the event loop."""
    key = str(event_key or "").strip()[:240]
    if not key:
        return {"event_key": None, "status": "failed", "attempts": 0, "sent_at": None, "error": "Email event key is missing"}
    if not recipient:
        return {"event_key": key, "status": "failed", "attempts": 0, "sent_at": None, "error": "Recipient email address is unavailable"}

    full_action_url = urljoin(settings.frontend_url.rstrip("/") + "/", str(action_url).lstrip("/")) if action_url else ""
    payload = {
        "recipient": str(recipient).strip(), "recipient_id": str(recipient_id or ""),
        "recipient_name": recipient_name, "subject": subject[:250], "headline": headline[:250],
        "intro": intro[:2000], "details": [
            {"label": str(item.get("label", ""))[:100], "value": _utc_text(item.get("value"))[:500]}
            for item in (details or []) if item.get("label")
        ], "action_url": full_action_url, "action_label": action_label[:100],
    }
    now = datetime.now(timezone.utc)
    delivery = {"event_key": key, "recipient": payload["recipient"], "recipient_id": payload["recipient_id"],
                "event_type": key.split(":", 1)[0][:80], "status": "sending", "attempts": 1,
                "payload": payload, "created_at": now, "updated_at": now}
    try:
        await db.email_deliveries.insert_one(delivery)
    except DuplicateKeyError:
        existing = await db.email_deliveries.find_one({"event_key": key})
        return {**(_summary(existing) or {"event_key": key, "status": "sending", "attempts": 1}), "duplicate": True}
    return await _attempt_delivery(db, key, payload, 1)


async def retry_failed_email(db, event_key: str) -> dict:
    delivery = await db.email_deliveries.find_one_and_update(
        {"event_key": str(event_key), "status": "failed"},
        {"$set": {"status": "sending", "updated_at": datetime.now(timezone.utc)}, "$inc": {"attempts": 1}},
        return_document=ReturnDocument.AFTER,
    )
    if not delivery:
        existing = await db.email_deliveries.find_one({"event_key": str(event_key)})
        if not existing:
            return {"event_key": event_key, "status": "missing", "attempts": 0, "sent_at": None, "error": "Email delivery record not found"}
        return {**(_summary(existing) or {}), "duplicate": True}
    return await _attempt_delivery(db, str(event_key), delivery.get("payload") or {}, int(delivery.get("attempts", 2)))


async def send_welcome_email(db, user: dict) -> dict:
    name = user.get("full_name") or "there"
    role = str(user.get("role") or "member").capitalize()
    return await send_email_event(
        db, event_key=f"welcome:{user['_id']}", recipient=user.get("email"), recipient_id=str(user["_id"]),
        recipient_name=name, subject="Welcome to SkillSphere", headline=f"Welcome, {name}.",
        intro=f"Your {role.lower()} account is ready. Sign in to complete your profile and continue your career journey.",
        details=[{"label": "Account type", "value": role}], action_url="/login", action_label="Sign in to SkillSphere",
    )


async def send_application_status_email(recipient: str | None = None, candidate_name: str = "", job_title: str = "",
                                        status: str = "", attempts: int = 1, db=None, event_key: str | None = None) -> dict:
    """Compatibility wrapper for application status messages; use an event key for deduplication."""
    if db is None:
        return {"status": "failed", "application_status": status, "attempts": 0, "sent_at": None, "error": "Database delivery store is required"}
    key = event_key or f"application-status:{recipient}:{job_title}:{status}"
    return await send_email_event(
        db, event_key=key, recipient=recipient, recipient_name=candidate_name,
        subject=f"Application update · {job_title or 'SkillSphere'}", headline="Your application status changed",
        intro=f"Your application for {job_title or 'a role'} is now {status.replace('_', ' ')}.",
        details=[{"label": "Role", "value": job_title}, {"label": "Status", "value": status.replace("_", " ").title()}],
        action_url="/candidate/applications", action_label="View my applications",
    )
