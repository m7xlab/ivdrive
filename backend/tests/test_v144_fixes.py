"""v1.4.4: findings of the production audit of 2026-12-15."""
from datetime import UTC, datetime, timedelta
from types import SimpleNamespace

import httpx
import pytest

from app.services import login_guard as g
from app.services import skoda_lifecycle as lc
from app.services.battery_health_v2 import MethodResult, _extract_kwh
from app.services.collector import backoff_after_unknown_auth_error
from app.services.skoda_auth import SkodaAuthClient, _ScriptDataParser


# ── "this email has no account" is a definitive answer, not an unknown error ──────────────
@pytest.mark.asyncio
async def test_a_registration_page_means_no_account_and_names_no_email(monkeypatch):
    """Škoda answers the email step with the registration form. That used to be a RuntimeError
    carrying the email, retried every poll because nothing classified it."""
    page = ("<html><script>\n  templateModel: {\"registerCredentialsPath\": \"register\"},\n"
            "  csrf_token: 'c'\n</script></html>")

    email_form = '<html><form id="emailPasswordForm" action="/signin"><input name="x" value="1"></form></html>'

    class _Resp:
        status_code = 200
        headers = {}
        def __init__(self, text): self.text = text
        def raise_for_status(self): pass

    async def fake_get(self, url, **kw): return _Resp(email_form)       # step 1: the email form
    async def fake_post(self, url, **kw): return _Resp(page)            # step 2: "register instead"
    monkeypatch.setattr(httpx.AsyncClient, "get", fake_get)
    monkeypatch.setattr(httpx.AsyncClient, "post", fake_post)
    parser = _ScriptDataParser(); parser.feed(page)
    assert parser.template_model.get("registerCredentialsPath") == "register"   # the page is read
    client = SkodaAuthClient()
    try:
        with pytest.raises(g.LoginAccountNotFoundError) as e:
            await client._login("someone@example.com", "pw")
    finally:
        await client.close()
    assert "someone@example.com" not in str(e.value)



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


def _refresh_403_then(monkeypatch, outcome):
    monkeypatch.setattr(lc, "decrypt_field", lambda v: v)

    class Fake:
        async def refresh(self, token):
            req = httpx.Request("POST", "https://x")
            raise httpx.HTTPStatusError("403", request=req, response=httpx.Response(403, request=req))
        async def login(self, u, p): raise outcome
        async def close(self): pass
    monkeypatch.setattr(lc, "SkodaAuthClient", Fake)


@pytest.mark.asyncio
async def test_a_missing_account_stops_the_vehicle_on_the_first_strike(monkeypatch):
    _refresh_403_then(monkeypatch, g.LoginAccountNotFoundError("This email has no MyŠkoda account"))
    cs = _cs()
    with pytest.raises(lc.AuthRequiredError):
        await lc.SkodaTokenLifecycle(_Session()).ensure_valid_token(cs, "u", "p")
    assert cs.status == "auth_failed" and "no account" in cs.needs_user_reauth_reason
    assert "incorrect" not in cs.needs_user_reauth_reason      # the password was not judged


@pytest.mark.asyncio
async def test_a_skoda_login_error_is_a_login_error_with_strikes(monkeypatch):
    """`tm['error']` used to be a RuntimeError as well; as a LoginError it gets the 3-strike rule."""
    _refresh_403_then(monkeypatch, g.LoginError("Login error from Skoda: terms"))
    cs = _cs()
    for n in (1, 2):
        with pytest.raises(lc.LoginDeferred):
            await lc.SkodaTokenLifecycle(_Session()).ensure_valid_token(cs, "u", "p")
        assert cs.consecutive_auth_failures == n and cs.status == "active"
    with pytest.raises(lc.AuthRequiredError):
        await lc.SkodaTokenLifecycle(_Session()).ensure_valid_token(cs, "u", "p")
    assert cs.status == "auth_failed"


# ── whatever else goes wrong, the next cycle waits ────────────────────────────────────────
def test_unknown_auth_errors_back_off_and_double():
    cs = SimpleNamespace(consecutive_auth_failures=0, backoff_until=None)
    now = datetime(2026, 12, 15, 12, 0, tzinfo=UTC)
    waits = [backoff_after_unknown_auth_error(cs, now) for _ in range(7)]
    assert waits == [1800, 3600, 7200, 14400, 21600, 21600, 21600]
    assert cs.consecutive_auth_failures == 7 and cs.backoff_until == now + timedelta(hours=6)


@pytest.mark.asyncio
async def test_a_vehicle_in_backoff_sends_nothing(monkeypatch):
    cs = _cs(backoff_until=datetime.now(UTC) + timedelta(minutes=20))
    monkeypatch.setattr(lc, "SkodaAuthClient", lambda: (_ for _ in ()).throw(AssertionError("sent a request")))
    with pytest.raises(lc.LoginDeferred):
        await lc.SkodaTokenLifecycle(_Session()).ensure_valid_token(cs, "u", "p")


# ── the kWh column holds kWh only ─────────────────────────────────────────────────────────
@pytest.mark.parametrize("method,extra,expected", [
    ("tesla_capacity", {"median_kwh": 50.3}, 50.3),
    ("range_drift_over_time", {"retention_pct": 106.3}, None),   # read as "106 kWh" on a 58 kWh car
    ("cell_imbalance", {"median_imbalance_mv": 15.2}, None),
    ("throughput", {"cycles": 38.5}, None),
])
def test_only_capacity_methods_store_a_kwh_figure(method, extra, expected):
    m = MethodResult(method=method, soh_pct=98.0, sample_count=10, confidence="high", inputs={}, extra=extra)
    assert _extract_kwh(m) == expected
