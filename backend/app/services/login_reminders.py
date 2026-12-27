"""Dead MyŠkoda-login reminder subsystem (admin monitoring).

A user whose MyŠkoda Login is "dead" (any of their cars needs re-auth or was
suspended) gets a reminder email every 14 days. After 3 reminders they are
flagged for an administrator to remove with one click — they are **never**
auto-deleted. If the login recovers, the reminder state is reset.

Mirrors the "dead login" rule used by the admin Activeness column
(`app.api.v1.admin._login_status_by_user` / `_LOGIN_DEAD_STATUSES`).
"""

import asyncio
import logging
import uuid
from datetime import UTC, datetime, timedelta

from sqlalchemy import or_, select

from app.models.user import User
from app.services.email import send_login_reminder_email
from app.services.login_status import dead_login_user_ids, public_api_active

logger = logging.getLogger(__name__)

# Remind a dead-login user this often; stop sending and flag after this many reminders.
REMINDER_INTERVAL = timedelta(days=14)
MAX_REMINDERS = 3


async def process_login_reminders(db) -> dict:
    """One pass over all users: remind dead-login users, flag after 3, reset on recovery.

    Returns a small summary like ``{"reminded": n, "flagged": n, "reset": n}``.

    Email sends are guarded so one failure doesn't abort the batch; the reminder
    counter/timestamp only advance when the send returns truthy. Commits once at the end.
    """
    now = datetime.now(UTC)
    # We commit per successful send (for crash-safety), but still iterate the loaded user list.
    # Without this, a commit would expire the remaining ORM users, and the next loop's attribute
    # access would trigger implicit async IO (MissingGreenlet). The collector gives us a fresh
    # per-run session, so scoping this off is safe.
    sync = getattr(db, "sync_session", None)
    if sync is not None:
        sync.expire_on_commit = False

    dead_ids = await dead_login_user_ids(db)
    # Only the users who can change state this run: those with a dead login (to remind/flag) and
    # those carrying reminder state that must be reset on recovery. Healthy, never-reminded users
    # are skipped entirely rather than scanned.
    dead_uuids = [uuid.UUID(x) for x in dead_ids]
    users = (await db.execute(
        select(User).where(or_(
            User.id.in_(dead_uuids) if dead_uuids else False,
            User.login_reminder_count > 0,
            User.login_removal_flagged.is_(True),
        ))
    )).scalars().all()

    reminded = 0
    flagged = 0
    reset = 0

    for user in users:
        # A dead MyŠkoda login that is STILL collecting via the Public-API key is not "stopped":
        # don't remind or escalate it. It falls through to the reset branch so any prior reminder
        # state is cleared while the Public-API path keeps working (#246).
        is_dead = str(user.id) in dead_ids and not public_api_active(user)

        if is_dead:
            # Already flagged for admin removal → stop reminding; wait for the admin.
            if user.login_removal_flagged:
                continue
            last = user.login_reminder_last_at
            due = last is None or (now - last) >= REMINDER_INTERVAL
            if user.login_reminder_count < MAX_REMINDERS and due:
                try:
                    # send is blocking smtplib; offload so the collector's event loop isn't stalled.
                    sent = await asyncio.to_thread(
                        send_login_reminder_email,
                        user.email, user.display_name, user.login_reminder_count + 1,
                    )
                except Exception:
                    logger.exception(
                        "Login reminder email raised for user %s; counter not advanced", user.id
                    )
                    continue
                if not sent:
                    logger.warning(
                        "Login reminder email not sent for user %s; counter not advanced", user.id
                    )
                    continue
                user.login_reminder_count += 1
                user.login_reminder_last_at = now
                reminded += 1
                if user.login_reminder_count >= MAX_REMINDERS:
                    user.login_removal_flagged = True
                    flagged += 1
                # Commit immediately after a successful send so a crash later in the batch cannot
                # replay this email next run (the email already went out). Bounds any duplicate to
                # a single crash between this send and this commit.
                await db.commit()
        else:
            # Login recovered, or still dead but collecting via the Public-API path → reset the
            # escalation, but KEEP login_reminder_last_at as the
            # cadence watermark, so a login that flaps dead→ok→dead can't be re-reminded before the
            # 14-day interval elapses.
            if user.login_reminder_count > 0 or user.login_removal_flagged:
                user.login_reminder_count = 0
                user.login_removal_flagged = False
                reset += 1

    await db.commit()
    return {"reminded": reminded, "flagged": flagged, "reset": reset}
