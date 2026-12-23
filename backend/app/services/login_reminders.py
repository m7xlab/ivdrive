"""Dead MyŠkoda-login reminder subsystem (admin monitoring).

A user whose MyŠkoda Login is "dead" (any of their cars needs re-auth or was
suspended) gets a reminder email every 14 days. After 3 reminders they are
flagged for an administrator to remove with one click — they are **never**
auto-deleted. If the login recovers, the reminder state is reset.

Mirrors the "dead login" rule used by the admin Activeness column
(`app.api.v1.admin._login_status_by_user` / `_LOGIN_DEAD_STATUSES`).
"""

import logging
from datetime import UTC, datetime, timedelta

from sqlalchemy import select

from app.models.user import User
from app.models.vehicle import ConnectorSession, UserVehicle
from app.services.email import send_login_reminder_email

logger = logging.getLogger(__name__)

# Remind a dead-login user this often; stop sending and flag after this many reminders.
REMINDER_INTERVAL = timedelta(days=14)
MAX_REMINDERS = 3

# MyŠkoda login is "dead" for a user when any of their cars needs re-auth or was suspended.
_LOGIN_DEAD_STATUSES = {"auth_failed", "suspended"}


async def _dead_login_user_ids(db) -> set[str]:
    """User ids whose MyŠkoda Login is dead — same rule as the admin Activeness column.

    A user is dead-login if at least one of their cars' connector sessions is in a
    dead status or has `needs_user_reauth_reason` set.
    """
    rows = (await db.execute(
        select(
            UserVehicle.user_id,
            ConnectorSession.status,
            ConnectorSession.needs_user_reauth_reason,
        ).join(ConnectorSession, ConnectorSession.user_vehicle_id == UserVehicle.id)
    )).all()
    dead: set[str] = set()
    for uid, status_, needs_reauth in rows:
        if status_ in _LOGIN_DEAD_STATUSES or bool(needs_reauth):
            dead.add(str(uid))
    return dead


async def process_login_reminders(db) -> dict:
    """One pass over all users: remind dead-login users, flag after 3, reset on recovery.

    Returns a small summary like ``{"reminded": n, "flagged": n, "reset": n}``.

    Email sends are guarded so one failure doesn't abort the batch; the reminder
    counter/timestamp only advance when the send returns truthy. Commits once at the end.
    """
    now = datetime.now(UTC)
    dead_ids = await _dead_login_user_ids(db)
    users = (await db.execute(select(User))).scalars().all()

    reminded = 0
    flagged = 0
    reset = 0

    for user in users:
        is_dead = str(user.id) in dead_ids

        if is_dead:
            # Already flagged for admin removal → stop reminding; wait for the admin.
            if user.login_removal_flagged:
                continue
            last = user.login_reminder_last_at
            due = last is None or (now - last) >= REMINDER_INTERVAL
            if user.login_reminder_count < MAX_REMINDERS and due:
                try:
                    sent = send_login_reminder_email(
                        user.email, user.display_name, user.login_reminder_count + 1
                    )
                except Exception:
                    logger.exception(
                        "Login reminder email raised for %s; counter not advanced", user.email
                    )
                    continue
                if not sent:
                    logger.warning(
                        "Login reminder email not sent to %s; counter not advanced", user.email
                    )
                    continue
                user.login_reminder_count += 1
                user.login_reminder_last_at = now
                reminded += 1
                if user.login_reminder_count >= MAX_REMINDERS:
                    user.login_removal_flagged = True
                    flagged += 1
        else:
            # Login recovered → clear any reminder state.
            if user.login_reminder_count > 0 or user.login_removal_flagged:
                user.login_reminder_count = 0
                user.login_reminder_last_at = None
                user.login_removal_flagged = False
                reset += 1

    await db.commit()
    return {"reminded": reminded, "flagged": flagged, "reset": reset}
