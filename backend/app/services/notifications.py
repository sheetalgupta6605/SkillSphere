from datetime import datetime, timezone

from bson import ObjectId

from app.services.application_email import send_email_event


EMAIL_NOTIFICATION_TYPES = {
    "application_update", "interview_scheduled", "interview_cancelled", "assessment_invited",
    "assessment_cleared", "assessment_result",
}


def _application_id(notification_type: str, related_id: str | None, email_context: dict) -> str | None:
    explicit = email_context.get("application_id")
    if explicit:
        return str(explicit)
    if notification_type == "application_update" and related_id:
        return str(related_id)
    return None


def _email_content(notification_type: str, title: str, message: str, email_context: dict, related_id: str | None, user_id: str):
    subject = str(email_context.get("subject") or title)
    headline = str(email_context.get("headline") or title)
    intro = str(email_context.get("intro") or message)
    details = list(email_context.get("details") or [])
    status = str(email_context.get("status") or "")
    job_title = str(email_context.get("job_title") or "")
    if notification_type == "application_update":
        status_label = status.replace("_", " ").title()
        headline = email_context.get("headline") or {
            "shortlisted": "You have been shortlisted",
            "rejected": "An update on your application",
            "accepted": "Your application has been accepted",
        }.get(status, "Your application status changed")
        subject = email_context.get("subject") or f"Application update · {job_title or 'SkillSphere'}"
        details = details or [{"label": "Role", "value": job_title}, {"label": "Status", "value": status_label or message}]
    elif notification_type == "interview_scheduled":
        action = str(email_context.get("action") or "scheduled").capitalize()
        subject = email_context.get("subject") or f"Interview {action.lower()} · {job_title or 'SkillSphere'}"
        headline = email_context.get("headline") or f"Your interview has been {action.lower()}"
    elif notification_type == "interview_cancelled":
        subject = email_context.get("subject") or f"Interview cancelled · {job_title or 'SkillSphere'}"
        headline = email_context.get("headline") or "Your interview has been cancelled"
    elif notification_type == "assessment_invited":
        assessment_title = str(email_context.get("assessment_title") or "Assessment")
        subject = email_context.get("subject") or f"Assessment assigned · {assessment_title}"
        headline = email_context.get("headline") or "A first-round assessment is ready"
        if not details:
            details = [{"label": "Assessment", "value": assessment_title}]
            if email_context.get("deadline"):
                details.append({"label": "Deadline", "value": email_context["deadline"]})
            if email_context.get("duration_minutes"):
                details.append({"label": "Time limit", "value": f"{email_context['duration_minutes']} minutes"})
            if job_title:
                details.append({"label": "Role", "value": job_title})
    elif notification_type in {"assessment_cleared", "assessment_result"}:
        subject = email_context.get("subject") or title
        headline = email_context.get("headline") or title
    event_key = str(email_context.get("event_key") or f"{notification_type}:{related_id or user_id}")
    action_path = str(email_context.get("action_path") or email_context.get("href") or "")
    action_label = str(email_context.get("action_label") or "Open SkillSphere")
    return event_key, subject, headline, intro, details, action_path, action_label


async def create_notification(
    db,
    user_id: str,
    title: str,
    message: str,
    notification_type: str = "general",
    related_id: str | None = None,
    href: str = "",
    email_context: dict | None = None,
):
    """Persist/publish portal notifications and independently attempt any configured event email."""
    if not user_id:
        return None
    context = dict(email_context or {})
    preference_key = (
        "interview_reminders" if notification_type in {"interview_scheduled", "interview_cancelled"} else
        "application_updates" if notification_type in {"application_update", "assessment_invited", "assessment_cleared", "assessment_result"} else
        "messages" if notification_type == "recruiter_message" else
        "platform_updates"
    )
    create_portal_notification = True
    try:
        preferences = await db.user_preferences.find_one({"user_id": str(user_id)})
        create_portal_notification = not (preferences and preferences.get(preference_key) is False)
    except Exception:
        pass

    now = datetime.now(timezone.utc)
    value = {
        "user_id": str(user_id), "title": str(title)[:160], "message": str(message)[:1000],
        "notification_type": str(notification_type)[:40], "type": str(notification_type)[:40],
        "related_id": str(related_id) if related_id else None, "href": str(href)[:500],
        "is_read": False, "created_at": now,
    }
    if create_portal_notification:
        try:
            result = await db.notifications.insert_one(value)
            value["_id"] = result.inserted_id
            try:
                from app.routers.realtime import publish_notification_event
                await publish_notification_event(str(user_id), value)
            except Exception:
                pass
        except Exception:
            # Parent workflow and the email channel remain independent of portal delivery.
            value = None
    else:
        value = None

    email_delivery = None
    event_key = None
    if notification_type in EMAIL_NOTIFICATION_TYPES:
        try:
            user_query: dict
            if ObjectId.is_valid(str(user_id)):
                user_query = {"_id": ObjectId(str(user_id))}
            else:
                user_query = {"_id": str(user_id)}
            recipient = await db.users.find_one(user_query, {"email": 1, "full_name": 1}) or {}
            event_key, subject, headline, intro, details, action_path, action_label = _email_content(
                notification_type, title, message, context, related_id, str(user_id)
            )
            email_delivery = await send_email_event(
                db,
                event_key=event_key,
                recipient=recipient.get("email"),
                recipient_id=str(user_id),
                recipient_name=recipient.get("full_name") or "there",
                subject=subject,
                headline=headline,
                intro=intro,
                details=details,
                action_url=action_path or href,
                action_label=action_label,
            )
            app_id = _application_id(notification_type, related_id, context)
            if app_id and ObjectId.is_valid(app_id):
                await db.applications.update_one(
                    {"_id": ObjectId(app_id)},
                    {"$set": {"email_event_key": event_key, "email_delivery": {
                        "event_key": email_delivery.get("event_key"), "status": email_delivery.get("status"),
                        "attempts": email_delivery.get("attempts", 0), "sent_at": email_delivery.get("sent_at"),
                        "error": email_delivery.get("error"),
                    }}},
                )
        except Exception as exc:
            email_delivery = {"status": "failed", "attempts": 0, "sent_at": None, "error": str(exc)[:500]}

    if value is None and email_delivery is None:
        return None
    result_value = value or {}
    if email_delivery is not None:
        result_value = {**result_value, "email_delivery": email_delivery, "email_event_key": event_key}
    return result_value
