"""Admin user-announcement endpoints: audience selection, strike counting, and flag-at-3.

The strike never advances on a failed send, the custom template never counts a strike, and nobody
is ever auto-deleted — three strikes only flag the user/invite for one-click admin removal.
"""
import uuid

import pytest

import app.api.v1.admin as admin
from app.api.v1.admin import announcement_audience, send_user_announcements
from app.models.invite import InviteRequest
from app.models.user import User
from app.models.vehicle import ConnectorSession, UserVehicle
from app.schemas.announcement import UserAnnouncementSend


async def _user(sm, email, *, superuser=False, pub_key=None, pub_err=None) -> User:
    async with sm() as s:
        u = User(id=uuid.uuid4(), email=email, password_hash="x", display_name="T",
                 is_active=True, is_superuser=superuser,
                 skoda_public_api_key_encrypted=pub_key, skoda_public_last_error=pub_err)
        s.add(u)
        await s.commit()
        return u


async def _vehicle(sm, user_id, *, dead=False) -> UserVehicle:
    async with sm() as s:
        v = UserVehicle(id=uuid.uuid4(), user_id=user_id,
                        vin_hash=uuid.uuid4().hex, vin_encrypted="enc")
        s.add(v)
        await s.flush()
        if dead:
            s.add(ConnectorSession(user_vehicle_id=v.id, status="auth_failed"))
        await s.commit()
        return v


async def _invite(sm, email, status) -> InviteRequest:
    async with sm() as s:
        inv = InviteRequest(id=uuid.uuid4(), email=email, status=status)
        s.add(inv)
        await s.commit()
        return inv


def _send(template, ids, body=""):
    return UserAnnouncementSend(template=template, recipient_ids=ids, body_text=body)


@pytest.mark.asyncio
async def test_audience_credentials_picks_broken_not_healthy(replay_sessionmaker):
    sm = replay_sessionmaker
    a = await _user(sm, "dead-nokey@example.com")                       # dead login, no key -> in
    await _vehicle(sm, a.id, dead=True)
    b = await _user(sm, "dead-goodkey@example.com", pub_key="k")        # dead login, healthy key -> out
    await _vehicle(sm, b.id, dead=True)
    c = await _user(sm, "brokenkey@example.com", pub_key="k", pub_err="401")  # key errors -> in
    admin_user = await _user(sm, "admin@example.com", superuser=True)
    async with sm() as s:
        got = {i.email for i in await announcement_audience("credentials", s, admin_user)}
    assert "dead-nokey@example.com" in got
    assert "brokenkey@example.com" in got
    assert "dead-goodkey@example.com" not in got


@pytest.mark.asyncio
async def test_audience_no_vehicle_and_finalize(replay_sessionmaker):
    sm = replay_sessionmaker
    noveh = await _user(sm, "novehicle@example.com")                    # no vehicle -> in
    withveh = await _user(sm, "hasvehicle@example.com")
    await _vehicle(sm, withveh.id)
    await _user(sm, "admin2@example.com", superuser=True)               # superuser -> out
    await _invite(sm, "approved@example.com", "approved")               # -> in finalize
    await _invite(sm, "used@example.com", "used")                       # -> out
    admin_user = await _user(sm, "admin3@example.com", superuser=True)
    async with sm() as s:
        nov = {i.email for i in await announcement_audience("no_vehicle", s, admin_user)}
        fin = {i.email for i in await announcement_audience("finalize_login", s, admin_user)}
    assert "novehicle@example.com" in nov
    assert "hasvehicle@example.com" not in nov and "admin2@example.com" not in nov
    assert fin == {"approved@example.com"} or "approved@example.com" in fin
    assert "used@example.com" not in fin


@pytest.mark.asyncio
async def test_send_credentials_strikes_then_flags_never_deletes(replay_sessionmaker, monkeypatch):
    sm = replay_sessionmaker
    monkeypatch.setattr(admin, "send_user_announcement_email", lambda *a, **k: True)
    u = await _user(sm, "strike@example.com")
    admin_user = await _user(sm, "adm@example.com", superuser=True)
    for n in (1, 2, 3):
        async with sm() as s:
            res = await send_user_announcements(_send("credentials", [u.id]), s, admin_user)
        assert res.sent == 1 and res.results[0].strikes == n
    async with sm() as s:
        row = await s.get(User, u.id)
        assert row is not None                              # never auto-deleted
        assert row.cred_strikes == 3 and row.login_removal_flagged is True
        assert row.removal_reason == "credentials"
        assert row.login_reminder_count == 0                # separate from the automatic reminder


@pytest.mark.asyncio
async def test_custom_sends_without_a_strike(replay_sessionmaker, monkeypatch):
    sm = replay_sessionmaker
    monkeypatch.setattr(admin, "send_user_announcement_email", lambda *a, **k: True)
    u = await _user(sm, "custom@example.com")
    admin_user = await _user(sm, "adm4@example.com", superuser=True)
    async with sm() as s:
        res = await send_user_announcements(_send("custom", [u.id], body="Hello"), s, admin_user)
    assert res.sent == 1 and res.results[0].strikes == 0
    async with sm() as s:
        assert (await s.get(User, u.id)).cred_strikes == 0


@pytest.mark.asyncio
async def test_failed_send_does_not_advance_strike(replay_sessionmaker, monkeypatch):
    sm = replay_sessionmaker
    monkeypatch.setattr(admin, "send_user_announcement_email", lambda *a, **k: False)
    u = await _user(sm, "fail@example.com")
    admin_user = await _user(sm, "adm5@example.com", superuser=True)
    async with sm() as s:
        res = await send_user_announcements(_send("credentials", [u.id]), s, admin_user)
    assert res.sent == 0 and res.failed == 1
    async with sm() as s:
        row = await s.get(User, u.id)
        assert row.cred_strikes == 0 and row.login_removal_flagged is False


@pytest.mark.asyncio
async def test_duplicate_recipient_ids_strike_once(replay_sessionmaker, monkeypatch):
    sm = replay_sessionmaker
    calls = []
    monkeypatch.setattr(admin, "send_user_announcement_email", lambda *a, **k: calls.append(a) or True)
    u = await _user(sm, "dup@example.com")
    admin_user = await _user(sm, "adm7@example.com", superuser=True)
    async with sm() as s:
        res = await send_user_announcements(_send("credentials", [u.id, u.id, u.id]), s, admin_user)
    assert res.sent == 1 and len(calls) == 1              # one email despite three ids
    async with sm() as s:
        assert (await s.get(User, u.id)).cred_strikes == 1


@pytest.mark.asyncio
async def test_finalize_skips_an_invite_that_was_used(replay_sessionmaker, monkeypatch):
    sm = replay_sessionmaker
    monkeypatch.setattr(admin, "send_user_announcement_email", lambda *a, **k: True)
    used = await _invite(sm, "signedup@example.com", "used")   # completed after audience load
    admin_user = await _user(sm, "adm8@example.com", superuser=True)
    async with sm() as s:
        res = await send_user_announcements(_send("finalize_login", [used.id]), s, admin_user)
    assert res.sent == 0 and res.failed == 1                   # not re-struck
    async with sm() as s:
        assert (await s.get(InviteRequest, used.id)).finalize_strikes == 0


@pytest.mark.asyncio
async def test_credentials_audience_excludes_inactive_and_superusers(replay_sessionmaker):
    sm = replay_sessionmaker
    # A deactivated user with a broken key, and a superuser with a broken key — neither may appear.
    inactive = await _user(sm, "inactive@example.com", pub_key="k", pub_err="401")
    async with sm() as s:
        row = await s.get(User, inactive.id)
        row.is_active = False
        await s.commit()
    await _user(sm, "superbroken@example.com", superuser=True, pub_key="k", pub_err="401")
    ok = await _user(sm, "activebroken@example.com", pub_key="k", pub_err="401")
    admin_user = await _user(sm, "adm9@example.com", superuser=True)
    async with sm() as s:
        emails = {i.email for i in await announcement_audience("credentials", s, admin_user)}
    assert "activebroken@example.com" in emails
    assert "inactive@example.com" not in emails
    assert "superbroken@example.com" not in emails


@pytest.mark.asyncio
async def test_send_skips_deactivated_or_superuser_recipients(replay_sessionmaker, monkeypatch):
    # Defense in depth: even if a crafted/stale id reaches the send endpoint, a deactivated or
    # superuser account is never emailed or struck.
    sm = replay_sessionmaker
    monkeypatch.setattr(admin, "send_user_announcement_email", lambda *a, **k: True)
    deactivated = await _user(sm, "gone@example.com")
    async with sm() as s:
        row = await s.get(User, deactivated.id)
        row.is_active = False
        await s.commit()
    boss = await _user(sm, "boss@example.com", superuser=True)
    admin_user = await _user(sm, "adm10@example.com", superuser=True)
    async with sm() as s:
        res = await send_user_announcements(_send("credentials", [deactivated.id, boss.id]), s, admin_user)
    assert res.sent == 0 and res.failed == 2
    async with sm() as s:
        assert (await s.get(User, deactivated.id)).cred_strikes == 0
        assert (await s.get(User, boss.id)).cred_strikes == 0


@pytest.mark.asyncio
async def test_finalize_login_strikes_the_invite(replay_sessionmaker, monkeypatch):
    sm = replay_sessionmaker
    monkeypatch.setattr(admin, "send_user_announcement_email", lambda *a, **k: True)
    inv = await _invite(sm, "wait@example.com", "approved")
    admin_user = await _user(sm, "adm6@example.com", superuser=True)
    for n in (1, 2, 3):
        async with sm() as s:
            res = await send_user_announcements(_send("finalize_login", [inv.id]), s, admin_user)
        assert res.sent == 1 and res.results[0].strikes == n
    async with sm() as s:
        row = await s.get(InviteRequest, inv.id)
        assert row.finalize_strikes == 3 and row.finalize_removal_flagged is True
