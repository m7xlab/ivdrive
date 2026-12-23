"""#admin-monitoring: the shared dead-login classifier, exercised against a real DB."""
import pytest
from sqlalchemy import select

from app.models.vehicle import ConnectorSession, UserVehicle
from app.services.login_status import dead_login_user_ids


async def _owner_id(sm, vehicle_id):
    async with sm() as s:
        uid = (await s.execute(
            select(UserVehicle.user_id).where(UserVehicle.id == vehicle_id)
        )).scalar_one()
        return str(uid)


@pytest.mark.asyncio
async def test_dead_login_user_ids_flags_failed_and_reauth_but_not_active(replay_sessionmaker, vehicle_id):
    uid = await _owner_id(replay_sessionmaker, vehicle_id)

    # active session → not dead
    async with replay_sessionmaker() as s:
        s.add(ConnectorSession(user_vehicle_id=vehicle_id, status="active"))
        await s.commit()
    assert uid not in await _run(replay_sessionmaker)

    # auth_failed → dead
    async with replay_sessionmaker() as s:
        cs = (await s.execute(select(ConnectorSession).where(ConnectorSession.user_vehicle_id == vehicle_id))).scalar_one()
        cs.status = "auth_failed"
        await s.commit()
    assert uid in await _run(replay_sessionmaker)

    # recovered but needs_user_reauth_reason set → still dead
    async with replay_sessionmaker() as s:
        cs = (await s.execute(select(ConnectorSession).where(ConnectorSession.user_vehicle_id == vehicle_id))).scalar_one()
        cs.status = "active"
        cs.needs_user_reauth_reason = "Reconnect required"
        await s.commit()
    assert uid in await _run(replay_sessionmaker)


async def _run(sm):
    async with sm() as s:
        return await dead_login_user_ids(s)


@pytest.mark.asyncio
async def test_process_login_reminders_commits_per_send_without_expiring(replay_sessionmaker, vehicle_id, monkeypatch):
    """Real-DB: with per-send commit, the sweep must not expire the loaded ORM users mid-loop
    (that would raise MissingGreenlet on the next attribute access). One dead user → reminded,
    committed, no exception. Exercises the expire_on_commit=False guard with a real AsyncSession."""
    from app.services import login_reminders

    # make the owner's car a dead login
    async with replay_sessionmaker() as s:
        s.add(ConnectorSession(user_vehicle_id=vehicle_id, status="auth_failed"))
        await s.commit()

    sent = []
    monkeypatch.setattr(login_reminders, "send_login_reminder_email",
                        lambda email, name, n: sent.append(n) or True)

    async with replay_sessionmaker() as s:
        summary = await login_reminders.process_login_reminders(s)   # must not raise
    assert summary["reminded"] == 1 and sent == [1]
