"""Unit tests for the dead MyŠkoda-login reminder subsystem.

Covers the cadence/flag/reset logic of
``app.services.login_reminders.process_login_reminders`` with a fake async
session and a monkeypatched e-mail sender, so no real SMTP is ever touched.

Rules under test (owner's decisions):
- Dead login → remind every 14 days.
- After 3 reminders → ``login_removal_flagged = True``; no more reminders while flagged.
- Recovered login (with prior state) → reset the three fields.
- The counter/timestamp only advance when the e-mail send returns truthy.

Run:
    cd backend && pytest tests/test_login_reminders.py -q
"""

import asyncio
import pytest

from datetime import UTC, datetime, timedelta
from types import SimpleNamespace


from app.services import login_reminders
from app.services.login_reminders import process_login_reminders


class _FakeResult:
    def __init__(self, users):
        self._users = users

    def scalars(self):
        return SimpleNamespace(all=lambda: self._users)


class _FakeSession:
    """Only ``execute(select(User))`` and ``commit()`` are exercised.

    ``dead_login_user_ids`` is monkeypatched in every test, so its own
    ``execute`` call never reaches this stub.
    """

    def __init__(self, users):
        self._users = users
        self.commits = 0

    async def execute(self, *_args, **_kwargs):
        return _FakeResult(self._users)

    async def commit(self):
        self.commits += 1


def _make_user(
    uid="11111111-1111-1111-1111-111111111111",
    email="user@example.com",
    *,
    count=0,
    last_at=None,
    flagged=False,
    public_api_key=None,
    public_last_error=None,
):
    return SimpleNamespace(
        id=uid,
        email=email,
        display_name=None,
        login_reminder_count=count,
        login_reminder_last_at=last_at,
        login_removal_flagged=flagged,
        skoda_public_api_key_encrypted=public_api_key,
        skoda_public_last_error=public_last_error,
    )


def _patch(monkeypatch, dead_ids, *, send_result=True, now=None):
    """Same monkeypatching as _run, for tests that drive process_login_reminders directly."""
    send_calls = []
    def fake_send(email, name, n):
        send_calls.append((email, name, n)); return send_result
    monkeypatch.setattr(login_reminders, "send_login_reminder_email", fake_send)
    async def fake_dead(_db):
        return set(dead_ids)
    monkeypatch.setattr(login_reminders, "dead_login_user_ids", fake_dead)
    if now is not None:
        class _FixedDatetime(datetime):
            @classmethod
            def now(cls, tz=None):
                return now
        monkeypatch.setattr(login_reminders, "datetime", _FixedDatetime)
    return send_calls


def _run(users, dead_ids, monkeypatch, *, send_result=True, now=None):
    """Drive process_login_reminders with a fake session + patched helpers.

    Returns (summary, send_calls) where send_calls is the list of
    (email, display_name, reminder_number) tuples passed to the e-mail sender.
    """
    send_calls = []

    def fake_send(to_email, display_name, reminder_number):
        send_calls.append((to_email, display_name, reminder_number))
        return send_result

    async def fake_dead(_db):
        return set(dead_ids)

    monkeypatch.setattr(login_reminders, "send_login_reminder_email", fake_send)
    monkeypatch.setattr(login_reminders, "dead_login_user_ids", fake_dead)
    if now is not None:
        class _FixedDatetime(datetime):
            @classmethod
            def now(cls, tz=None):
                return now
        monkeypatch.setattr(login_reminders, "datetime", _FixedDatetime)

    session = _FakeSession(users)
    summary = asyncio.run(process_login_reminders(session))
    assert session.commits >= 1  # at least the final commit (plus one per successful send)
    return summary, send_calls


def test_dead_user_no_prior_reminder_gets_first_email(monkeypatch):
    u = _make_user()
    now = datetime(2026, 1, 1, tzinfo=UTC)
    summary, calls = _run([u], {u.id}, monkeypatch, now=now)

    assert summary == {"reminded": 1, "flagged": 0, "reset": 0}
    assert u.login_reminder_count == 1
    assert u.login_reminder_last_at == now
    assert u.login_removal_flagged is False
    assert calls == [("user@example.com", None, 1)]


def test_not_resent_before_14_days(monkeypatch):
    last = datetime(2026, 1, 1, tzinfo=UTC)
    u = _make_user(count=1, last_at=last)
    now = last + timedelta(days=13, hours=23)  # just under 14 days
    summary, calls = _run([u], {u.id}, monkeypatch, now=now)

    assert summary == {"reminded": 0, "flagged": 0, "reset": 0}
    assert u.login_reminder_count == 1
    assert u.login_reminder_last_at == last  # unchanged
    assert calls == []


def test_resent_after_14_days(monkeypatch):
    last = datetime(2026, 1, 1, tzinfo=UTC)
    u = _make_user(count=1, last_at=last)
    now = last + timedelta(days=14)
    summary, calls = _run([u], {u.id}, monkeypatch, now=now)

    assert summary == {"reminded": 1, "flagged": 0, "reset": 0}
    assert u.login_reminder_count == 2
    assert u.login_reminder_last_at == now
    assert calls == [("user@example.com", None, 2)]


def test_third_reminder_flags_for_removal(monkeypatch):
    last = datetime(2026, 1, 1, tzinfo=UTC)
    u = _make_user(count=2, last_at=last)
    now = last + timedelta(days=20)
    summary, calls = _run([u], {u.id}, monkeypatch, now=now)

    assert summary == {"reminded": 1, "flagged": 1, "reset": 0}
    assert u.login_reminder_count == 3
    assert u.login_removal_flagged is True
    assert calls == [("user@example.com", None, 3)]


def test_no_further_reminders_while_flagged(monkeypatch):
    last = datetime(2026, 1, 1, tzinfo=UTC)
    u = _make_user(count=3, last_at=last, flagged=True)
    now = last + timedelta(days=90)
    summary, calls = _run([u], {u.id}, monkeypatch, now=now)

    assert summary == {"reminded": 0, "flagged": 0, "reset": 0}
    assert u.login_reminder_count == 3
    assert u.login_removal_flagged is True
    assert calls == []


def test_recovered_user_is_reset(monkeypatch):
    last = datetime(2026, 1, 1, tzinfo=UTC)
    u = _make_user(count=3, last_at=last, flagged=True)
    now = last + timedelta(days=5)
    # Not in the dead set anymore → recovered.
    summary, calls = _run([u], set(), monkeypatch, now=now)

    assert summary == {"reminded": 0, "flagged": 0, "reset": 1}
    assert u.login_reminder_count == 0
    assert u.login_reminder_last_at == last  # watermark kept so a flapping login can't re-remind early
    assert u.login_removal_flagged is False
    assert calls == []


def test_flap_recovered_then_dead_again_respects_cadence(monkeypatch):
    # Reminded once, then recovered (count reset, watermark kept), then dead again 2 days later:
    # must NOT re-remind before 14 days from the last email.
    last = datetime(2026, 1, 1, tzinfo=UTC)
    u = _make_user(count=1, last_at=last)
    _run([u], set(), monkeypatch, now=last + timedelta(days=1))          # recovered
    assert u.login_reminder_count == 0 and u.login_reminder_last_at == last
    summary, calls = _run([u], {u.id}, monkeypatch, now=last + timedelta(days=2))  # dead again, day 2
    assert summary["reminded"] == 0 and calls == []                       # cadence respected


def test_recovered_user_without_state_is_noop(monkeypatch):
    u = _make_user(count=0, last_at=None, flagged=False)
    summary, calls = _run([u], set(), monkeypatch, now=datetime(2026, 1, 1, tzinfo=UTC))

    assert summary == {"reminded": 0, "flagged": 0, "reset": 0}
    assert calls == []


def test_dead_login_but_public_api_active_is_not_reminded(monkeypatch):
    # The #246 case: MyŠkoda login is dead, but the Public-API key is set and healthy,
    # so data still flows. No "stopped collecting" email, counter unchanged, not flagged.
    u = _make_user(public_api_key="enc-key", public_last_error=None)
    now = datetime(2026, 1, 1, tzinfo=UTC)
    summary, calls = _run([u], {u.id}, monkeypatch, now=now)

    assert summary == {"reminded": 0, "flagged": 0, "reset": 0}
    assert u.login_reminder_count == 0
    assert u.login_reminder_last_at is None
    assert u.login_removal_flagged is False
    assert calls == []


def test_dead_login_public_api_errored_is_still_reminded(monkeypatch):
    # A Public-API key that is set but whose last call errored is NOT active collection, so a
    # dead-login user with a broken key is genuinely stopped and must still be reminded.
    u = _make_user(public_api_key="enc-key", public_last_error="401 Unauthorized")
    now = datetime(2026, 1, 1, tzinfo=UTC)
    summary, calls = _run([u], {u.id}, monkeypatch, now=now)

    assert summary == {"reminded": 1, "flagged": 0, "reset": 0}
    assert u.login_reminder_count == 1
    assert calls == [("user@example.com", None, 1)]


def test_flagged_user_that_starts_public_api_is_reset(monkeypatch):
    # A user already escalated for removal who begins collecting via a healthy Public-API key is
    # taken off the removal track (reset), while the cadence watermark is kept.
    last = datetime(2026, 1, 1, tzinfo=UTC)
    u = _make_user(count=3, last_at=last, flagged=True, public_api_key="enc-key")
    now = last + timedelta(days=5)
    summary, calls = _run([u], {u.id}, monkeypatch, now=now)

    assert summary == {"reminded": 0, "flagged": 0, "reset": 1}
    assert u.login_reminder_count == 0
    assert u.login_removal_flagged is False
    assert u.login_reminder_last_at == last  # watermark kept
    assert calls == []


def test_counter_only_advances_when_send_returns_true(monkeypatch):
    u = _make_user()
    now = datetime(2026, 1, 1, tzinfo=UTC)
    # Email send fails (returns False) → counter/timestamp must NOT advance.
    summary, calls = _run([u], {u.id}, monkeypatch, send_result=False, now=now)

    assert summary == {"reminded": 0, "flagged": 0, "reset": 0}
    assert u.login_reminder_count == 0
    assert u.login_reminder_last_at is None
    assert u.login_removal_flagged is False
    assert calls == [("user@example.com", None, 1)]  # it was attempted once


@pytest.mark.asyncio
async def test_reminder_email_returns_false_when_smtp_unconfigured(monkeypatch):
    """SMTP not configured → no email, so the function returns False and the counter must not
    advance / nobody is flagged (regression for the #300 flag-without-email bug)."""
    from app.services import email as email_mod
    monkeypatch.setattr(email_mod.settings, "smtp_host", None, raising=False)
    assert email_mod.send_login_reminder_email("user@example.com", "User", 1) is False


def test_each_successful_send_is_committed_before_the_final_commit(monkeypatch):
    # Crash-safety: a sent reminder is committed immediately, so a crash later in the batch can't
    # replay it. One reminded user => one per-send commit + the final commit = 2.
    now = datetime(2026, 1, 1, tzinfo=UTC)
    u = _make_user()
    session = _FakeSession([u])
    _patch(monkeypatch, {u.id}, now=now)
    import asyncio as _asyncio
    summary = _asyncio.run(process_login_reminders(session))
    assert summary["reminded"] == 1
    assert session.commits == 2  # per-send commit happened before the end-of-batch commit
