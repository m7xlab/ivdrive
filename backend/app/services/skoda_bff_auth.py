"""MyŠkoda Login authentication (sign-in → access token)."""

from __future__ import annotations

import base64
import hashlib
import re
import secrets
import uuid
from urllib.parse import parse_qs, urljoin, urlparse

import httpx

from app.config import settings

MYSMOB_BASE = settings.skoda_base_url
IDENTITY = settings.skoda_identity_base_url
TOKEN_TYPE = settings.skoda_auth_token_type
CLIENT_ID = settings.skoda_auth_client_id
X_CLIENT_ID = settings.skoda_auth_x_client_id
SCOPE = settings.skoda_auth_scope
REDIRECT_URI = settings.skoda_auth_redirect_uri
UA = settings.skoda_client_user_agent


class BFFAuthError(Exception):
    """Base auth failure."""


class BFFAuthInvalidCredentials(BFFAuthError):
    """Wrong password / account rejected."""


class BFFAuthExpired(BFFAuthError):
    """Refresh token invalid or expired."""


def _pkce() -> tuple[str, str]:
    """RFC 7636 PKCE verifier + S256 challenge."""
    verifier = secrets.token_urlsafe(48)
    challenge = base64.urlsafe_b64encode(hashlib.sha256(verifier.encode()).digest()).decode().rstrip("=")
    return verifier, challenge


def _nonce() -> str:
    digest = hashlib.sha256(str(uuid.uuid4()).encode()).digest()
    return base64.b64encode(digest).decode().rstrip("=")


def _hidden(html: str) -> dict[str, str]:
    out: dict[str, str] = {}
    for m in re.finditer(
        r"<input (?=[^>]* name=[\"']([^\"']*)|)(?=[^>]* value=[\"']([^\"']*)|)", html
    ):
        if m.group(1):
            out[m.group(1)] = m.group(2) or ""
    return out


def bearer_headers(access_token: str) -> dict[str, str]:
    return {
        "accept": "application/json",
        "user-agent": UA,
        "accept-language": "en",
        "authorization": f"Bearer {access_token}",
        "x-client-id": X_CLIENT_ID,
        "x-demo-mode": "false",
    }


def _exchange_headers() -> dict[str, str]:
    """App-identity headers for the token exchange / refresh.

    Škoda's edge returns 403 "Access Denied" without these — chiefly ``x-client-id`` (#246).
    """
    return {
        "accept": "application/json",
        "content-type": "application/json",
        "user-agent": UA,
        "x-client-id": X_CLIENT_ID,
        "X-APP-PLATFORM": settings.skoda_app_platform,
        "X-APP-VERSION-NAME": settings.skoda_app_version_name,
        "X-APP-VERSION-CODE": settings.skoda_app_version_code,
        "X-Brand": settings.skoda_app_brand,
    }


async def exchange_tokens(*, code: str, verifier: str) -> dict:
    async with httpx.AsyncClient(timeout=60.0) as client:
        resp = await client.post(
            f"{MYSMOB_BASE}/api/v1/authentication/exchange-authorization-code",
            params={"tokenType": TOKEN_TYPE},
            json={"code": code, "redirectUri": REDIRECT_URI, "verifier": verifier},
            headers=_exchange_headers(),
        )
    if resp.status_code >= 400:
        raise BFFAuthError(f"token exchange failed: HTTP {resp.status_code}")
    data = resp.json()
    if not data.get("accessToken"):
        raise BFFAuthError("token exchange returned no accessToken")
    return data


async def refresh_tokens(refresh_token: str) -> dict:
    async with httpx.AsyncClient(timeout=60.0) as client:
        resp = await client.post(
            f"{MYSMOB_BASE}/api/v1/authentication/refresh-token",
            params={"tokenType": TOKEN_TYPE},
            json={"token": refresh_token},
            headers=_exchange_headers(),
        )
    if resp.status_code >= 400:
        raise BFFAuthExpired(f"refresh failed: HTTP {resp.status_code}")
    data = resp.json()
    if not data.get("accessToken"):
        raise BFFAuthExpired("refresh returned no accessToken")
    return data


async def login_with_password(email: str, password: str) -> dict:
    """Full MyŠkoda login. Raises BFFAuthInvalidCredentials on bad password."""
    verifier, challenge = _pkce()
    params = {
        "client_id": CLIENT_ID,
        "scope": SCOPE,
        "response_type": "code",
        "redirect_uri": REDIRECT_URI,
        "nonce": _nonce(),
        "state": str(uuid.uuid4()),
        "code_challenge": challenge,
        "code_challenge_method": "S256",
    }
    headers = {
        "User-Agent": UA,
        "Accept": "text/html,application/xhtml+xml",
        "x-requested-with": "cz.skodaauto.connect",
        "x-app-name": "cz.skodaauto.connect",
        "x-app-version": "8.0.0",
        "x-brand": "skoda",
        "x-client-id": X_CLIENT_ID,
    }
    async with httpx.AsyncClient(follow_redirects=False, timeout=60.0, headers=headers) as client:
        resp = await client.get(f"{IDENTITY}/oidc/v1/authorize", params=params)
        loc = resp.headers.get("location")
        if not loc:
            raise BFFAuthError("authorize did not redirect")
        cur = loc if loc.startswith("http") else urljoin(str(resp.url), loc)
        body = ""
        for _ in range(12):
            r = await client.get(cur)
            if r.status_code in (301, 302, 303, 307, 308) and r.headers.get("location"):
                nxt = r.headers["location"]
                cur = nxt if nxt.startswith("http") else urljoin(str(r.url), nxt)
                continue
            body = r.text
            break
        if "emailPasswordForm" not in body:
            raise BFFAuthError("login form not found")
        form = _hidden(body)
        form["email"] = email
        action_m = re.search(r'<form[^>]+action=["\']([^"\']+)', body)
        ident_url = (
            urljoin(cur, action_m.group(1))
            if action_m
            else f"{IDENTITY}/signin-service/v1/{CLIENT_ID}/login/identifier"
        )
        r = await client.post(
            ident_url,
            data=form,
            headers={"Content-Type": "application/x-www-form-urlencoded"},
        )
        # Škoda now answers the email step with a 303 to /login/authenticate; the password
        # page is behind that redirect (older flow returned it directly).
        for _ in range(5):
            nxt = r.headers.get("location")
            if r.status_code not in (301, 302, 303, 307, 308) or not nxt:
                break
            if "code=" in nxt:  # already authorised (no password step needed)
                break
            cur = nxt if nxt.startswith("http") else urljoin(str(r.url), nxt)
            r = await client.get(cur)
        body2 = r.text
        hidden = _hidden(body2)
        csrf = re.search(r"csrf_token: '([^']+)'", body2)
        hmac_m = re.search(r'"hmac":"([^"]+)"', body2)
        relay_m = re.search(r'"relayState":"([^"]+)"', body2)
        form2 = {
            "_csrf": (csrf.group(1) if csrf else hidden.get("_csrf", "")),
            "email": email,
            "password": password,
            "hmac": (hmac_m.group(1) if hmac_m else hidden.get("hmac", "")),
            "relayState": (relay_m.group(1) if relay_m else hidden.get("relayState", "")),
        }
        if not form2["_csrf"] and not form2["hmac"]:
            raise BFFAuthError("could not parse password form")
        action2 = re.search(r'<form[^>]+action=["\']([^"\']+)', body2)
        auth_url = (
            urljoin(cur, action2.group(1))
            if action2
            else f"{IDENTITY}/signin-service/v1/{CLIENT_ID}/login/authenticate"
        )
        r2 = await client.post(
            auth_url,
            data=form2,
            headers={"Content-Type": "application/x-www-form-urlencoded"},
        )
        loc2 = r2.headers.get("location")
        if r2.status_code in (401, 403) or (
            loc2 and "error" in loc2.lower() and "code=" not in loc2
        ):
            raise BFFAuthInvalidCredentials("MyŠkoda rejected email or password")
        if not loc2:
            if r2.status_code >= 400:
                raise BFFAuthInvalidCredentials("MyŠkoda rejected email or password")
            raise BFFAuthError("authenticate did not redirect")
        next_url = loc2 if loc2.startswith("http") else urljoin(str(r2.url), loc2)
        code = None
        for _ in range(12):
            if "code=" in next_url or next_url.startswith("myskoda:"):
                parsed = urlparse(next_url)
                code = (
                    parse_qs(parsed.query).get("code")
                    or parse_qs(parsed.fragment).get("code")
                    or [None]
                )[0]
                if code:
                    break
            rr = await client.get(next_url)
            if rr.status_code in (301, 302, 303, 307, 308) and rr.headers.get("location"):
                nxt = rr.headers["location"]
                next_url = nxt if nxt.startswith("http") else urljoin(str(rr.url), nxt)
                continue
            m = re.search(r"[?&#]code=([A-Za-z0-9._%-]+)", rr.text or "")
            code = m.group(1) if m else None
            break
        if not code:
            raise BFFAuthError("authorization code not captured")
    return await exchange_tokens(code=code, verifier=verifier)
