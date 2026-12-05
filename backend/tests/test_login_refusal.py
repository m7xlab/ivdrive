"""#246: Škoda's token exchange answers 403 "Access Denied". That is not a wrong password, and it must
not be repeated by every vehicle and every Save press."""
from datetime import UTC, datetime, timedelta
from types import SimpleNamespace

import httpx
import pytest

from app.services import login_guard as g
from app.services import skoda_lifecycle as lc
from app.services.collector import use_login_source
from app.services.skoda_auth import SkodaAuthClient


@pytest.fixture(autouse=True)
def _memory_state(monkeypatch):
    g._mem.clear()
    clock = SimpleNamespace(t=1_000_000.0)
    monkeypatch.setattr(g, "_kv", lambda: None)
    monkeypatch.setattr(g, "_now", lambda: clock.t)

    async def fake_sleep(s):
        clock.t += s
    monkeypatch.setattr(g.asyncio, "sleep", fake_sleep)
    return clock


def _exchange_answers(monkeypatch, status, body="Access Denied"):
    """The real _exchange_code against a Škoda that answers `status` (as in the issue: 403 text/plain)."""
    sent = []

    async def post(self, url, **kw):
        sent.append(url)
        return httpx.Response(status, text=body, headers={"content-type": "text/plain"},
                              request=httpx.Request("POST", url))
    monkeypatch.setattr(httpx.AsyncClient, "post", post)
    return sent


def _login_reaches_exchange(monkeypatch, status):
    """Full SkodaAuthClient.login (guard included) with the redirect chain skipped."""
    sent = _exchange_answers(monkeypatch, status)

    async def fake_login(self, username, password):
        return await self._exchange_code("code", "v" * 64)
    monkeypatch.setattr(SkodaAuthClient, "_login", fake_login)
    return sent


@pytest.mark.asyncio
async def test_a_403_at_the_exchange_is_a_refusal_not_a_http_error(monkeypatch):
    _exchange_answers(monkeypatch, 403)
    client = SkodaAuthClient()
    try:
        with pytest.raises(g.LoginRefusedError) as e:
            await client._exchange_code("code", "v" * 64)
    finally:
        await client.close()
    assert not isinstance(e.value, g.LoginInvalidCredentialsError)     # never "wrong password"
    assert "403" in str(e.value)


@pytest.mark.asyncio
async def test_other_exchange_errors_still_surface_as_http_errors(monkeypatch):
    _exchange_answers(monkeypatch, 500, body="boom")
    client = SkodaAuthClient()
    try:
        with pytest.raises(httpx.HTTPStatusError):
            await client._exchange_code("code", "v" * 64)
    finally:
        await client.close()


@pytest.mark.asyncio
async def test_the_second_refusal_stops_every_login_and_nothing_more_reaches_skoda(monkeypatch, _memory_state):
    sent = _login_reaches_exchange(monkeypatch, 403)
    with pytest.raises(g.LoginRefusedError):
        await SkodaAuthClient().login("a@x", "pw")
    assert await g.frozen_for() == 0                                    # one refusal alone does not freeze
    _memory_state.t += 120
    with pytest.raises(g.LoginRefusedError):
        await SkodaAuthClient().login("b@x", "pw")
    assert await g.frozen_for() > 0 and len(sent) == 2
    for _ in range(6):                                                  # vehicles, trip sync, Save presses
        _memory_state.t += 60
        with pytest.raises(g.LoginThrottledError):
            await SkodaAuthClient().login("c@x", "pw")
    assert len(sent) == 2                                               # never repeated


@pytest.mark.asyncio
async def test_refusals_far_apart_do_not_add_up(monkeypatch, _memory_state):
    _login_reaches_exchange(monkeypatch, 403)
    with pytest.raises(g.LoginRefusedError):
        await SkodaAuthClient().login("a@x", "pw")
    _memory_state.t += g.STRIKE_WINDOW_S + 60
    with pytest.raises(g.LoginRefusedError):
        await SkodaAuthClient().login("a@x", "pw")
    assert await g.frozen_for() == 0


@pytest.mark.asyncio
async def test_a_success_forgets_earlier_refusals(monkeypatch, _memory_state):
    sent = _login_reaches_exchange(monkeypatch, 403)
    with pytest.raises(g.LoginRefusedError):
        await SkodaAuthClient().login("a@x", "pw")
    monkeypatch.setattr(SkodaAuthClient, "_login", lambda self, u, p: _ok())
    _memory_state.t += 60
    await SkodaAuthClient().login("a@x", "pw")
    monkeypatch.setattr(SkodaAuthClient, "_login", lambda self, u, p: _refused())
    _memory_state.t += 60
    with pytest.raises(g.LoginRefusedError):
        await SkodaAuthClient().login("a@x", "pw")
    assert await g.frozen_for() == 0 and len(sent) == 1


async def _ok():
    return {"accessToken": "a", "refreshToken": "r"}


async def _refused():
    raise g.LoginRefusedError("refused")


# ── per-vehicle behaviour ─────────────────────────────────────────────────────────────────
class _Session:
    def __init__(self): self.added = []
    def add(self, o): self.added.append(o)


def _cs(**kw):
    base = dict(id="cs-1", status="active", secure_mode=True, backoff_until=None, consecutive_auth_failures=0,
                access_token_encrypted="x", refresh_token_encrypted="y",
                token_expires_at=datetime.now(UTC) - timedelta(hours=1), needs_user_reauth_reason=None,
                last_auth_error=None, last_auth_at=None, last_auth_method=None)
    base.update(kw)
    return SimpleNamespace(**base)


def _refresh_403_then_login_refused(monkeypatch):
    """The production sequence on Dec 1-2: refresh answers 403, then the silent login is refused."""
    monkeypatch.setattr(lc, "decrypt_field", lambda v: v)

    class Fake:
        async def refresh(self, token):
            req = httpx.Request("POST", "https://x")
            raise httpx.HTTPStatusError("403", request=req, response=httpx.Response(403, request=req))

        async def login(self, u, p):
            raise g.LoginRefusedError("refused")

        async def close(self): pass
    monkeypatch.setattr(lc, "SkodaAuthClient", Fake)


@pytest.mark.asyncio
async def test_a_refused_login_never_tells_the_user_the_password_is_wrong(monkeypatch):
    _refresh_403_then_login_refused(monkeypatch)
    cs = _cs()
    with pytest.raises(lc.LoginDeferred):                                # first refusal: wait, do not blame
        await lc.SkodaTokenLifecycle(_Session()).ensure_valid_token(cs, "u", "p")
    assert cs.status == "active" and cs.needs_user_reauth_reason is None and cs.consecutive_auth_failures == 1
    with pytest.raises(lc.AuthRequiredError) as e:                       # second: stop for good, honestly
        await lc.SkodaTokenLifecycle(_Session()).ensure_valid_token(cs, "u", "p")
    assert cs.status == "auth_failed"
    text = f"{cs.needs_user_reauth_reason} {e.value}".lower()
    assert "incorrect" not in text and "rejected the saved" not in text
    assert "not rejected" in cs.needs_user_reauth_reason and "api key" in cs.needs_user_reauth_reason.lower()


@pytest.mark.asyncio
async def test_a_refused_vehicle_makes_no_further_request_while_it_waits(monkeypatch):
    _refresh_403_then_login_refused(monkeypatch)
    cs = _cs()
    with pytest.raises(lc.LoginDeferred):
        await lc.SkodaTokenLifecycle(_Session()).ensure_valid_token(cs, "u", "p")
    cs.backoff_until = datetime.now(UTC) + timedelta(minutes=30)
    monkeypatch.setattr(lc, "SkodaAuthClient", lambda: (_ for _ in ()).throw(AssertionError("sent a request")))
    with pytest.raises(lc.LoginDeferred):
        await lc.SkodaTokenLifecycle(_Session()).ensure_valid_token(cs, "u", "p")


# ── source choice: a dead Login session must not shadow a Public API key ──────────────────
@pytest.mark.parametrize("pref,has_login,status,has_key,expected", [
    ("auto", True, "active", True, True),          # Login wins while it works
    ("auto", True, "auth_failed", True, False),    # the reported case: key must take over
    ("auto", True, "auth_failed", False, True),    # no key: nothing else to use, keep the old behaviour
    ("auto", False, None, True, False),
    ("login", True, "auth_failed", True, True),    # an explicit choice is respected
    ("public", True, "active", True, False),
])
def test_source_choice(pref, has_login, status, has_key, expected):
    assert use_login_source(pref, has_login, status, has_key) is expected
