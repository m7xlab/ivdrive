"""Shared "dead MyŠkoda login" classification.

One definition used by both the admin Activeness column (`app.api.v1.admin`) and the dead-login
reminder job (`app.services.login_reminders`), so the rule can't drift between them.
"""

from sqlalchemy import select

from app.models.vehicle import ConnectorSession, UserVehicle

# A user's MyŠkoda login is "dead" when any of their cars needs re-auth or was suspended.
LOGIN_DEAD_STATUSES = {"auth_failed", "suspended"}


async def dead_login_user_ids(db) -> set[str]:
    """Return the ids of users with at least one dead-login car.

    Dead = a connector session in a dead status or with ``needs_user_reauth_reason`` set.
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
        if status_ in LOGIN_DEAD_STATUSES or bool(needs_reauth):
            dead.add(str(uid))
    return dead
