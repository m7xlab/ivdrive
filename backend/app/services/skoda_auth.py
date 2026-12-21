from __future__ import annotations

import hashlib
import html
import json
import logging
import os
import re
from base64 import urlsafe_b64encode
from html.parser import HTMLParser
from urllib.parse import parse_qs, unquote, urljoin, urlparse

import httpx

from app.config import settings

logger = logging.getLogger(__name__)

# Only the edge shape ("Reference #18.6f3c1002.1734…"): digits, a dot, then the rest. An identifier
# printed after the word "Reference" (a VIN, an account id) is not captured (review of #279).
_REF_RE = re.compile(r"Reference\s*#?\s*(\d{1,3}\.[0-9A-Za-z.\-]{5,80})", re.IGNORECASE)
_EMAIL_RE = re.compile(r"[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}")
# Token-like values, base64 included (+ / =), from 20 characters; 17-character VINs; numeric ids of
# 6+ digits (account or vehicle ids) — reviews of #279.
_LONG_TOKEN_RE = re.compile(r"[A-Za-z0-9_\-+/=]{20,}|\b[A-HJ-NPR-Z0-9]{17}\b|\b\d{6,}\b")


def _mask(text: str) -> str:
    return _LONG_TOKEN_RE.sub("[…]", _EMAIL_RE.sub("[email]", text))
_TAG_RE = re.compile(r"<[^>]+>")
# Block tags separate words; any other tag (inline <b>, <span>, unknown) is dropped without a space, so
# an identifier split by inline markup ("felho<b>@</b>…") stays whole for the mask (review of #279).
_BLOCK_TAG_RE = re.compile(
    r"</?(?:p|br|div|h[1-6]|li|ul|ol|tr|td|th|table|title|head|body|html|hr|section|header|footer|pre|blockquote)\b[^>]*>",
    re.IGNORECASE,
)


def _decode(text: str) -> str:
    """Undo percent-encoding and HTML entities, nested ones included ("felho&amp;#64;…",
    "felho%2540…"), until nothing changes, so an encoded address or code reaches the mask as plain
    text (review of #279). Bounded: an edge page never nests more than a couple of levels."""
    for _ in range(4):
        decoded = html.unescape(unquote(text))
        if decoded == text:
            break
        text = decoded
    return text


def refusal_diagnostics(resp: httpx.Response) -> dict:
    """A sanitized summary of a refused token exchange (#246), safe to log and to show the user.

    Keeps the content type, the Server header, request/reference ids from the headers, the edge
    reference from the body ("Reference #18.xxxx", as Akamai-style edge pages print it) and the first
    160 characters of the body as text, with e-mail addresses and long token-like strings masked.
    """
    headers = {k.lower(): v for k, v in resp.headers.items()}
    # Edge pages print entities ("Reference&#32;#18…", "a&#64;b.com") and quote URLs percent-encoded:
    # decode before parsing and masking, or the reference is missed and an encoded address is kept.
    body = _decode(resp.text or "")
    text = " ".join(_TAG_RE.sub("", _BLOCK_TAG_RE.sub(" ", body)).split())
    ref_match = _REF_RE.search(text)
    snippet = _mask(text)[:160]
    # Header values are masked too: an edge may echo request data there (review of #279).
    ids = {k: _mask(_decode(v))[:120] for k, v in headers.items()   # mask first, then cut (review of #279)
           if ("request-id" in k or "reference" in k or "correlation" in k or k.startswith("x-akamai")) and v}
    return {
        "status": resp.status_code,
        "content_type": headers.get("content-type", "")[:80],
        "server": headers.get("server", "")[:80],
        "reference": ref_match.group(1) if ref_match else None,
        "header_ids": ids,
        "body": snippet,
    }


_IDENT_BASE = "https://identity.vwgroup.io"
_AUTHORIZE_URL = f"{_IDENT_BASE}/oidc/v1/authorize"

_BROWSER_HEADERS = {
    "User-Agent": (
        "Mozilla/5.0 (Linux; Android 10) AppleWebKit/537.36 "
        "(KHTML, like Gecko) Version/4.0 Chrome/74.0.3729.185 "
        "Mobile Safari/537.36"
    ),
    "Accept": (
        "text/html,application/xhtml+xml,application/xml;q=0.9,"
        "image/webp,image/apng,*/*;q=0.8,application/signed-exchange;v=b3"
    ),
    "Accept-Language": "en-US,en;q=0.9",
    "Accept-Encoding": "gzip, deflate",
    "Upgrade-Insecure-Requests": "1",
    "X-Requested-With": "cz.skodaauto.connect",
}


def _app_api_headers() -> dict[str, str]:
    """Headers that identify the request as the MyŠkoda app.

    Škoda's edge gateway refuses the token exchange / refresh with HTTP 403 "Access Denied"
    (empty server header, text/plain body) unless the caller presents the app's own identity —
    chiefly ``x-client-id`` plus the MyŠkoda User-Agent and X-APP-* / X-Brand. The browser
    headers used for the identity.vwgroup.io login pages are not enough here (#246). Verified
    against the live token endpoint: with these headers the exchange returns 200 and real tokens.
    """
    return {
        "User-Agent": settings.skoda_client_user_agent,
        "Accept": "application/json",
        "Content-Type": "application/json",
        "x-client-id": settings.skoda_auth_x_client_id,
        "X-APP-PLATFORM": settings.skoda_app_platform,
        "X-APP-VERSION-NAME": settings.skoda_app_version_name,
        "X-APP-VERSION-CODE": settings.skoda_app_version_code,
        "X-Brand": settings.skoda_app_brand,
    }


def _generate_pkce() -> tuple[str, str]:
    verifier = urlsafe_b64encode(os.urandom(96)).decode("ascii")[:128]
    digest = hashlib.sha256(verifier.encode("ascii")).digest()
    challenge = urlsafe_b64encode(digest).decode("ascii").rstrip("=")
    return verifier, challenge


class _EmailFormParser(HTMLParser):
    """Parse the emailPasswordForm to get action URL and hidden fields."""

    def __init__(self) -> None:
        super().__init__()
        self.action: str | None = None
        self.fields: dict[str, str] = {}
        self._in_form = False

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        d = dict(attrs)
        if tag == "form" and d.get("id") == "emailPasswordForm":
            self._in_form = True
            self.action = d.get("action")
        elif tag == "input" and self._in_form:
            name = d.get("name")
            if name:
                self.fields[name] = d.get("value", "") or ""


class _ScriptDataParser(HTMLParser):
    """Extract templateModel and csrf_token from <script> blocks."""

    def __init__(self) -> None:
        super().__init__()
        self._in_script = False
        self.csrf: str | None = None
        self.template_model: dict = {}

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        if tag == "script":
            self._in_script = True

    def handle_endtag(self, tag: str) -> None:
        if tag == "script":
            self._in_script = False

    def handle_data(self, data: str) -> None:
        if not self._in_script:
            return

        tm_match = re.search(r"templateModel:\s*({.*?})\s*,?\s*\n", data, re.DOTALL)
        if tm_match:
            try:
                self.template_model = json.loads(tm_match.group(1))
            except json.JSONDecodeError:
                pass

        csrf_match = re.search(r"csrf_token:\s*'([^']+)'", data)
        if csrf_match:
            self.csrf = csrf_match.group(1)


class SkodaAuthClient:
    def __init__(self) -> None:
        self._session = httpx.AsyncClient(
            headers=_BROWSER_HEADERS,
            follow_redirects=True,
            timeout=30.0,
        )

    async def _reset_session(self) -> None:
        """Clear httpx connection pool before sensitive operations.

        Stale connections in the pool cause 'Remote end closed connection without
        response' errors when Skoda has already closed them server-side but
        httpx still thinks they're alive. Adopted from
        tillsteinbach/CarConnectivity-connector-skoda (my_skoda_session.py).
        """
        try:
            await self._session.aclose()
        except Exception:
            pass
        self._session = httpx.AsyncClient(
            headers=_BROWSER_HEADERS,
            follow_redirects=True,
            timeout=30.0,
        )

    async def login(self, username: str, password: str) -> dict:
        """Log in to MyŠkoda. All callers pass the shared guard (see login_guard): while Škoda is limiting
        logins nothing is sent, and a throttle or rejected password is recorded for everyone."""
        from app.services import login_guard as guard

        await guard.before_login()
        try:
            tokens = await self._login(username, password)
        except guard.LoginThrottledError as e:
            await guard.record_throttled()
            raise guard.LoginThrottledError(await guard.frozen_for() or guard.FIRST_FREEZE_S) from e
        except guard.LoginInvalidCredentialsError:
            await guard.record_invalid_credentials()
            raise
        except guard.LoginRefusedError:
            await guard.record_refused()
            raise
        await guard.record_success()
        return tokens

    async def _login(self, username: str, password: str) -> dict:
        from app.services import login_guard as guard

        verifier, challenge = _generate_pkce()
        client_id = settings.skoda_auth_client_id

        await self._reset_session()

        authorize_params = {
            "response_type": "code",
            "client_id": client_id,
            "redirect_uri": settings.skoda_auth_redirect_uri,
            "scope": settings.skoda_auth_scope,
            "code_challenge": challenge,
            "code_challenge_method": "S256",
            "prompt": "login",
        }

        # Step 1: get the login page with email form
        resp = await self._session.get(_AUTHORIZE_URL, params=authorize_params)
        resp.raise_for_status()

        email_parser = _EmailFormParser()
        email_parser.feed(resp.text)

        if not email_parser.action:
            raise RuntimeError("Could not find emailPasswordForm on login page")

        email_url = urljoin(f"{_IDENT_BASE}/", email_parser.action)
        email_data = {**email_parser.fields, "email": username}
        logger.debug("Step 1: submitting email to %s", email_url)

        # Step 2: submit email, get password/credentials page
        resp = await self._session.post(email_url, data=email_data)
        resp.raise_for_status()

        script_parser = _ScriptDataParser()
        script_parser.feed(resp.text)

        tm = script_parser.template_model
        csrf = script_parser.csrf

        if not tm or not csrf:
            raise RuntimeError(
                "Could not extract templateModel/csrf from credentials page"
            )

        if tm.get("registerCredentialsPath") == "register":
            # Not a RuntimeError: that fell through to the collector's catch-all, which applied no
            # strike, so one deleted account was retried every 10 minutes for a week. No email in
            # the message: it ends up in logs.
            raise guard.LoginAccountNotFoundError("This email has no MyŠkoda account")

        if tm.get("error"):
            raise guard.LoginError(f"Login error from Skoda: {tm['error']}")

        post_action = tm.get("postAction")
        if not post_action:
            raise RuntimeError("No postAction found in templateModel")

        password_url = (
            f"{_IDENT_BASE}/signin-service/v1/{client_id}/{post_action}"
        )
        password_data = {
            "relayState": tm.get("relayState", ""),
            "hmac": tm.get("hmac", ""),
            "_csrf": csrf,
            "email": username,
            "password": password,
        }
        logger.debug("Step 2: submitting password to %s", password_url)

        # Step 3: submit password (no auto-follow -- we need to chase redirects for the code)
        pw_client = httpx.AsyncClient(
            headers=_BROWSER_HEADERS,
            follow_redirects=False,
            timeout=30.0,
            cookies=self._session.cookies,
        )

        try:
            resp = await pw_client.post(password_url, data=password_data)

            code: str | None = None
            max_redirects = 30
            for _ in range(max_redirects):
                if not resp.is_redirect:
                    break

                location = resp.headers.get("location", "")

                # Check for login errors in redirect params
                parsed = urlparse(location)
                qs = parse_qs(parsed.query)
                if "error" in qs:
                    error_code = qs["error"][0]
                    if error_code == "login.error.throttled":
                        raise guard.LoginThrottledError(guard.FIRST_FREEZE_S)
                    if error_code == "login.errors.password_invalid":
                        raise guard.LoginInvalidCredentialsError("Password is invalid")
                    raise guard.LoginError(f"Login error: {error_code}")

                if location.startswith(settings.skoda_auth_redirect_uri):
                    qs = parse_qs(parsed.query)
                    if "code" in qs:
                        code = qs["code"][0]
                    frag_qs = parse_qs(parsed.fragment)
                    if not code and "code" in frag_qs:
                        code = frag_qs["code"][0]
                    break

                if "terms-and-conditions" in location:
                    raise RuntimeError(
                        "Skoda requires accepting Terms & Conditions. "
                        "Please log in via the MySkoda app first."
                    )

                if "code" in qs:
                    code = qs["code"][0]
                    break

                if not location.startswith("http"):
                    location = urljoin(f"{_IDENT_BASE}/", location)

                resp = await pw_client.get(location)
        finally:
            await pw_client.aclose()

        if not code:
            raise RuntimeError(
                "Failed to obtain authorization code from redirect chain"
            )

        logger.info("Obtained authorization code, exchanging for tokens")

        # Step 4: exchange code for tokens
        return await self._exchange_code(code, verifier)

    async def _exchange_code(self, code: str, verifier: str) -> dict:
        exchange_url = (
            f"{settings.skoda_base_url}/api/v1/authentication/"
            "exchange-authorization-code?tokenType=CONNECT"
        )
        exchange_resp = await self._session.post(
            exchange_url,
            json={
                "code": code,
                "verifier": verifier,
                "redirectUri": settings.skoda_auth_redirect_uri,
            },
            headers=_app_api_headers(),
        )
        if exchange_resp.status_code == 403:
            # "Access Denied" (text/plain) from Škoda's token service, not a verdict on the password.
            # Keep a sanitized summary: it tells an edge/WAF block from an account refusal (#246).
            from app.services import login_guard as guard
            diag = refusal_diagnostics(exchange_resp)
            logger.warning("MyŠkoda token exchange refused: %s", json.dumps(diag, ensure_ascii=False))
            ref = f"; Škoda reference {diag['reference']}" if diag.get("reference") else ""
            raise guard.LoginRefusedError(
                f"Škoda's login service refused the sign-in (HTTP 403 Access Denied{ref})", diagnostics=diag)
        exchange_resp.raise_for_status()
        return exchange_resp.json()

    async def refresh(self, refresh_token: str) -> dict:
        refresh_url = (
            f"{settings.skoda_base_url}/api/v1/authentication/"
            "refresh-token?tokenType=CONNECT"
        )
        await self._reset_session()
        resp = await self._session.post(
            refresh_url, json={"token": refresh_token}, headers=_app_api_headers()
        )
        resp.raise_for_status()
        return resp.json()

    async def close(self) -> None:
        await self._session.aclose()
