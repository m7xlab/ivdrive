"""SkodaAuthClient token exchange/refresh must carry the MyŠkoda app identity headers.

Without them Škoda's edge returns 403 "Access Denied" on the authorization-code exchange,
which was the real cause behind the persistent reconnect failures in #246. Verified against
the live endpoint: the same request with x-client-id + app UA + X-APP-* returns 200.
"""

from __future__ import annotations

import httpx
import pytest

from app.config import settings
from app.services.skoda_auth import SkodaAuthClient


def _mock_session(handler) -> httpx.AsyncClient:
    return httpx.AsyncClient(transport=httpx.MockTransport(handler))


@pytest.mark.asyncio
async def test_exchange_code_sends_app_identity_headers():
    seen: dict = {}

    def handler(request: httpx.Request) -> httpx.Response:
        seen["headers"] = {k.lower(): v for k, v in request.headers.items()}
        seen["url"] = str(request.url)
        return httpx.Response(200, json={"accessToken": "at", "refreshToken": "rt", "idToken": "it"})

    client = SkodaAuthClient()
    client._session = _mock_session(handler)
    try:
        out = await client._exchange_code("code123", "verifier123")
    finally:
        await client.close()

    assert out["accessToken"] == "at"
    assert "exchange-authorization-code" in seen["url"]
    assert seen["headers"].get("x-client-id") == settings.skoda_auth_x_client_id
    assert "myskoda" in seen["headers"].get("user-agent", "").lower()
    assert seen["headers"].get("x-brand") == settings.skoda_app_brand
    assert seen["headers"].get("x-app-version-name") == settings.skoda_app_version_name
    # guard against UA/version drift: the UA must carry the same version the X-APP-* header claims
    assert settings.skoda_app_version_name in seen["headers"].get("user-agent", "")


@pytest.mark.asyncio
async def test_refresh_sends_app_identity_headers():
    seen: dict = {}

    def handler(request: httpx.Request) -> httpx.Response:
        seen["headers"] = {k.lower(): v for k, v in request.headers.items()}
        return httpx.Response(200, json={"accessToken": "at", "refreshToken": "rt"})

    client = SkodaAuthClient()
    client._session = _mock_session(handler)
    # refresh() calls _reset_session() first, which rebuilds _session; patch it out so our
    # mock transport survives.
    async def _noop_reset():
        pass
    client._reset_session = _noop_reset  # type: ignore[method-assign]
    try:
        out = await client.refresh("rt")
    finally:
        await client.close()

    assert out["accessToken"] == "at"
    assert seen["headers"].get("x-client-id") == settings.skoda_auth_x_client_id
