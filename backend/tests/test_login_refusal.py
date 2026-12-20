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


def _exchange_answers(monkeypatch, status, body="Access Denied", headers=None):
    """The real _exchange_code against a Škoda that answers `status` (as in the issue: 403 text/plain)."""
    sent = []

    async def post(self, url, **kw):
        sent.append(url)
        return httpx.Response(status, text=body, headers=headers or {"content-type": "text/plain"},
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



# ── #246: one refused attempt carries a sanitized summary of the 403 ────────────────────────
_EDGE_PAGE = (
    "<HTML><HEAD><TITLE>Access Denied</TITLE></HEAD><BODY><H1>Access Denied</H1>"
    "You don't have permission to access \"http&#58;&#47;&#47;mysmob.api.connect.skoda-auto.cz&#47;api\" on this server.<P>"
    "Reference&#32;#18.6f3c1002.1734612345.2a9b3c4d<P>https&#58;&#47;&#47;errors.edgesuite.net</BODY></HTML>"
)


@pytest.mark.asyncio
async def test_an_edge_403_keeps_its_reference_and_a_masked_body(monkeypatch):
    _exchange_answers(monkeypatch, 403, body=_EDGE_PAGE,   # raw, entity-encoded as edge pages send it
                      headers={"content-type": "text/html", "server": "AkamaiGHost", "x-request-id": "abc-123"})
    client = SkodaAuthClient()
    try:
        with pytest.raises(g.LoginRefusedError) as e:
            await client._exchange_code("code", "v" * 64)
    finally:
        await client.close()
    d = e.value.diagnostics
    assert d["status"] == 403 and d["server"] == "AkamaiGHost" and d["content_type"] == "text/html"
    assert e.value.reference == "18.6f3c1002.1734612345.2a9b3c4d"
    assert "Škoda reference 18.6f3c1002.1734612345.2a9b3c4d" in str(e.value)
    assert d["header_ids"] == {"x-request-id": "abc-123"}
    assert "<" not in d["body"] and len(d["body"]) <= 160


@pytest.mark.asyncio
async def test_a_plain_403_has_no_reference_and_never_leaks_an_email_or_token(monkeypatch):
    body = "Access Denied for felho@example.com token " + "A" * 40
    _exchange_answers(monkeypatch, 403, body=body)
    client = SkodaAuthClient()
    try:
        with pytest.raises(g.LoginRefusedError) as e:
            await client._exchange_code("code", "v" * 64)
    finally:
        await client.close()
    d = e.value.diagnostics
    assert e.value.reference is None and "reference" not in str(e.value).lower()
    assert "felho@example.com" not in d["body"] and "[email]" in d["body"]
    assert "A" * 40 not in d["body"]



@pytest.mark.asyncio
async def test_entity_encoded_addresses_and_base64_codes_are_masked(monkeypatch):
    """Review of #279: an entity-encoded e-mail and a base64 code with + / = are masked too."""
    body = "Access Denied felho&#64;example.com code=ab+cd/EF12gh34IJ56kl78mn== end"
    _exchange_answers(monkeypatch, 403, body=body)
    client = SkodaAuthClient()
    try:
        with pytest.raises(g.LoginRefusedError) as e:
            await client._exchange_code("code", "v" * 64)
    finally:
        await client.close()
    d = e.value.diagnostics["body"]
    assert "example.com" not in d and "[email]" in d
    assert "ab+cd/EF12gh34IJ56kl78mn==" not in d and "[…]" in d



@pytest.mark.asyncio
async def test_vins_numeric_ids_and_header_values_are_masked(monkeypatch):
    """Review of #279: a VIN or a numeric account id in the body, and token-like header values, never
    reach the log line or the stored event. The edge reference is still parsed."""
    body = "Access Denied for TMBZZZ1Z2A3B4C5D6 account 123456789 Reference #18.6f3c1002.1734612345.2a9b3c4d"
    _exchange_answers(monkeypatch, 403, body=body,
                      headers={"content-type": "text/plain", "x-correlation-id": "user felho@example.com 987654321",
                               "x-request-id": "abc-123"})
    client = SkodaAuthClient()
    try:
        with pytest.raises(g.LoginRefusedError) as e:
            await client._exchange_code("code", "v" * 64)
    finally:
        await client.close()
    d = e.value.diagnostics
    assert "TMBZZZ1Z2A3B4C5D6" not in d["body"] and "123456789" not in d["body"]
    assert e.value.reference == "18.6f3c1002.1734612345.2a9b3c4d"
    assert d["header_ids"]["x-correlation-id"] == "user [email] […]"
    assert d["header_ids"]["x-request-id"] == "abc-123"



@pytest.mark.asyncio
async def test_an_identifier_after_reference_is_not_a_reference_and_long_headers_mask_before_the_cut(monkeypatch):
    """Review of #279: "Reference: TMBZZZ1Z2A3B4C5D6" is not the edge id shape and is not captured;
    a header longer than 120 characters is masked before it is cut, so no token fragment survives."""
    header = "x" * 110 + " " + "Q" * 5 + "abcdefghijklmnopqrstuvwxyz0123"   # a token straddling the 120 cut
    _exchange_answers(monkeypatch, 403, body="Access Denied. Reference: TMBZZZ1Z2A3B4C5D6",
                      headers={"content-type": "text/plain", "x-correlation-id": header})
    client = SkodaAuthClient()
    try:
        with pytest.raises(g.LoginRefusedError) as e:
            await client._exchange_code("code", "v" * 64)
    finally:
        await client.close()
    assert e.value.reference is None and "TMBZZZ1Z2A3B4C5D6" not in str(e.value)
    stored = e.value.diagnostics["header_ids"]["x-correlation-id"]
    assert "abcdefghij" not in stored and len(stored) <= 120



@pytest.mark.asyncio
async def test_percent_double_encoded_and_tag_split_identifiers_are_masked(monkeypatch):
    """Review of #279: an address the edge page echoes percent-encoded or double-encoded, and an address
    or token split by inline tags, are masked like plain ones, in the body and in header values."""
    body = ("<p>Access Denied</p><p>login_hint=felho%40example.com a=felho&amp;#64;example.com "
            "b=felho%2540example.com c=felho<b>@</b>example.com d=abcdefghij<i>klmnopqrstuv</i>wx</p>"
            "<p>Reference&#32;#18.6f3c1002.1734612345.2a9b3c4d</p>")
    _exchange_answers(monkeypatch, 403, body=body,
                      headers={"content-type": "text/html", "x-correlation-id": "felho%40example.com"})
    client = SkodaAuthClient()
    try:
        with pytest.raises(g.LoginRefusedError) as e:
            await client._exchange_code("code", "v" * 64)
    finally:
        await client.close()
    d = e.value.diagnostics
    for leaked in ("felho", "example", "%40", "&#64;", "klmnopqrstuv"):
        assert leaked not in d["body"], leaked
    assert d["body"].count("[email]") == 4
    assert d["header_ids"]["x-correlation-id"] == "[email]"
    assert e.value.reference == "18.6f3c1002.1734612345.2a9b3c4d"
