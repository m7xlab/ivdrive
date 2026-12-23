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
