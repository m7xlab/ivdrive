from contextlib import asynccontextmanager
import logging
import sys

import secrets
from fastapi import FastAPI, Request, Response
from fastapi.responses import JSONResponse
from fastapi.encoders import jsonable_encoder
from fastapi.exceptions import RequestValidationError
from starlette.exceptions import HTTPException as StarletteHTTPException
from fastapi.middleware.cors import CORSMiddleware
from starlette.middleware.base import BaseHTTPMiddleware

from app.api.v1 import auth, commands, admin, admin_ai, notifications, geo, chat, integrations
from app.api.v1 import settings as settings_router
from app.api.v1 import vehicles
from app.api.v1 import analytics
from app.api.v1 import battery_health
from app.config import settings
from app.services.cache import cache_get, cache_set, init_cache, close_cache


from app.security import decode_token

class CacheMiddleware(BaseHTTPMiddleware):
    async def dispatch(self, request: Request, call_next):
        if request.method == "GET" and "/api/v1/vehicles/" in request.url.path:
            # We cache expensive analytical routes
            path = request.url.path
            if "overview" in path or "analytics" in path or "statistics" in path or "history" in path or "trips" in path or "charging" in path:
                # Exclude live status
                if "/status" not in path and "/pulse" not in path and "suggest-cost" not in path:
                    
                    # Extract user_id from cookie to scope cache keys securely
                    user_id = "anonymous"
                    token = request.cookies.get("access_token")
                    # If there's no token, we do not cache user endpoints to prevent unauthenticated cache poisoning
                    if not token:
                        return await call_next(request)
                    try:
                        # decode_token securely validates signature via python-jose
                        payload = decode_token(token)
                        if payload.get("type") == "access":
                            user_id = payload.get("sub")
                            token_version = payload.get("tv")
                            # A token without a version is a pre-v1.4.0 session that the auth dependency
                            # will refuse; it must not be served from the cache either.
                            if not user_id or token_version is None:
                                return await call_next(request)
                        else:
                            return await call_next(request)
                    except Exception:
                        return await call_next(request)
                            
                    accept_header = request.headers.get("accept", "application/json")
                    # The token version is part of the key: a session started after a password change
                    # never reads what an older session cached, and revocation purges the old entries.
                    cache_key = f"ivdrive:api:cache:{user_id}:v{token_version}:{path}:{accept_header}"
                    if request.url.query:
                        cache_key += f"?{request.url.query}"

                        
                    cached_data = await cache_get(cache_key)
                    if cached_data:
                        # Cache HIT: rebuild the response from the stored
                        # body/content-type/status and flag it as a HIT.
                        return Response(
                            content=cached_data.get("body", ""),
                            status_code=cached_data.get("status", 200),
                            media_type=cached_data.get("media_type", "application/json"),
                            headers={"X-Cache": "HIT"},
                        )

                    # Cache MISS: run the route. call_next() returns a
                    # _StreamingResponse, so we must drain its body_iterator,
                    # then rebuild a fresh Response from the collected bytes
                    # (consuming the iterator without re-sending it would
                    # leave the client with an empty body).
                    response = await call_next(request)

                    content_type = response.headers.get("content-type", "")
                    body_bytes = b""
                    async for chunk in response.body_iterator:
                        if isinstance(chunk, str):
                            chunk = chunk.encode(response.charset or "utf-8")
                        body_bytes += chunk

                    # Only cache successful JSON responses. Anything else
                    # (errors, non-JSON, streaming media) is passed through
                    # untouched aside from being re-materialized.
                    if response.status_code == 200 and content_type.startswith("application/json"):
                        try:
                            await cache_set(
                                cache_key,
                                {
                                    "body": body_bytes.decode(response.charset or "utf-8"),
                                    "status": response.status_code,
                                    "media_type": content_type,
                                },
                                expire_seconds=60,
                            )
                        except Exception as e:
                            logging.error(f"Cache middleware serialization error: {e}")

                    new_response = Response(
                        content=body_bytes,
                        status_code=response.status_code,
                        media_type=content_type or None,
                    )
                    # Preserve original headers (e.g. set-cookie), then mark MISS.
                    for k, v in response.headers.items():
                        if k.lower() not in ("content-length", "x-cache"):
                            new_response.headers[k] = v
                    new_response.headers["X-Cache"] = "MISS"
                    return new_response
        
        return await call_next(request)


@asynccontextmanager
async def lifespan(app: FastAPI):
    await init_cache()
    # Create chat tables once at startup (perf fix 3-2: avoids building a new
    # autocommit engine on every chat request). Best-effort — never block startup.
    try:
        from app.api.v1.chat import _ensure_chat_tables
        await _ensure_chat_tables()
    except Exception:
        logging.getLogger("app").warning("startup _ensure_chat_tables failed", exc_info=True)
    # v1.3.12 trip edit/delete schema: do not depend on the operator having run `alembic upgrade head`.
    try:
        from app.database import engine
        from app.services.schema_ensure import ensure_trip_edit_schema
        await ensure_trip_edit_schema(engine)
    except Exception:
        logging.getLogger("app").warning("startup ensure_trip_edit_schema failed", exc_info=True)
    # #222: an install made with init_db + `alembic stamp head` has empty battery tier rows; seed them (never overwrites).
    try:
        from app.database import engine
        from app.services.battery_seed import ensure_battery_defaults
        async with engine.begin() as conn:
            await ensure_battery_defaults(conn)
    except Exception:
        logging.getLogger("app").warning("startup ensure_battery_defaults failed", exc_info=True)
    # Start battery SoH scheduler (anomaly detection + monthly Passport)
    try:
        from app.services.battery_scheduler import scheduler as battery_scheduler
        await battery_scheduler.start()
    except Exception:
        logging.getLogger("app").warning("battery_scheduler startup failed", exc_info=True)
    # So that logger.info() from app (e.g. STATISTICS_QUERY_DEBUG) appears in docker logs
    if getattr(settings, "statistics_query_debug", False):
        app_logger = logging.getLogger("app")
        app_logger.setLevel(logging.INFO)
        if not app_logger.handlers:
            h = logging.StreamHandler(sys.stderr)
            h.setLevel(logging.INFO)
            app_logger.addHandler(h)
    yield
    # Stop battery scheduler before closing cache
    try:
        from app.services.battery_scheduler import scheduler as battery_scheduler
        await battery_scheduler.stop()
    except Exception:
        pass
    await close_cache()


app = FastAPI(
    title="iVDrive API",
    description="Electric vehicle monitoring API for Volkswagen Group EVs",
    version="0.1.0",
    lifespan=lifespan,
    # v1.4.0: the interactive docs describe every route to anyone; on by API_DOCS_ENABLED=true only.
    docs_url="/docs" if settings.api_docs_enabled else None,
    redoc_url="/redoc" if settings.api_docs_enabled else None,
    openapi_url="/openapi.json" if settings.api_docs_enabled else None,
)

@app.middleware("http")
async def csrf_middleware(request: Request, call_next):
    if request.method in ["POST", "PUT", "DELETE", "PATCH"]:
        exempt_paths = [
            "/api/v1/auth/login",
            "/api/v1/auth/refresh",
            "/api/v1/auth/login/verify-2fa",
            "/api/v1/auth/login/verify-recovery-code",
            "/api/v1/auth/register",
            "/api/v1/auth/forgot-password",
            "/api/v1/auth/reset-password",
            "/api/v1/auth/invite-request",
        ]
        # Strip trailing slash for consistent exemption matching
        normalized_path = request.url.path.rstrip("/")
        if normalized_path not in exempt_paths:
            csrf_cookie = request.cookies.get("csrf_token")
            csrf_header = request.headers.get("x-csrf-token")
            if not csrf_cookie or not csrf_header or not secrets.compare_digest(csrf_cookie, csrf_header):
                return JSONResponse(
                    status_code=403,
                    content={"detail": "CSRF token missing or incorrect"}
                )
    return await call_next(request)

app.add_middleware(CacheMiddleware)

app.add_middleware(
    CORSMiddleware,
    allow_origins=settings.cors_origins,
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

app.include_router(auth.router, prefix="/api/v1/auth", tags=["auth"])
app.include_router(vehicles.router, prefix="/api/v1/vehicles", tags=["vehicles"])
app.include_router(commands.router, prefix="/api/v1/vehicles", tags=["commands"])
app.include_router(settings_router.router, prefix="/api/v1/settings", tags=["settings"])
app.include_router(integrations.router, prefix="/api/v1/integrations", tags=["integrations"])
app.include_router(analytics.router, prefix="/api/v1/vehicles", tags=["analytics"])
app.include_router(battery_health.router, prefix="/api/v1", tags=["battery_health"])
app.include_router(admin.router, prefix="/api/v1/admin", tags=["admin"])
app.include_router(admin_ai.router, prefix="/api/v1/admin", tags=["admin"])
from app.api.v1 import admin_battery  # noqa: E402
app.include_router(admin_battery.router, prefix="/api/v1/admin", tags=["admin"])
app.include_router(notifications.router, prefix="/api/v1/notifications", tags=["notifications"])
app.include_router(geo.router, prefix="/api/v1/geo", tags=["geo"])
app.include_router(chat.router, prefix="/api/v1/chat", tags=["chat"])


@app.exception_handler(StarletteHTTPException)
async def http_exception_handler(request: Request, exc: StarletteHTTPException):
    # v1.4.0: the exception's headers travel with the envelope (Retry-After on a 429,
    # WWW-Authenticate on a 401); they were dropped before.
    return JSONResponse(
        headers=getattr(exc, "headers", None) or None,
        status_code=exc.status_code,
        content={"error": {"code": "HTTP_ERROR", "message": str(exc.detail)}}
    )

@app.exception_handler(RequestValidationError)
async def validation_exception_handler(request: Request, exc: RequestValidationError):
    return JSONResponse(
        status_code=422,
        content=jsonable_encoder({"error": {"code": "VALIDATION_ERROR", "message": "Invalid request parameters", "details": exc.errors()}})
    )

@app.exception_handler(Exception)
async def global_exception_handler(request: Request, exc: Exception):
    if isinstance(exc, StarletteHTTPException):
        return await http_exception_handler(request, exc)
    if isinstance(exc, RequestValidationError):
        return await validation_exception_handler(request, exc)
    logging.error(f"Unhandled exception: {exc}", exc_info=True)
    return JSONResponse(
        status_code=500,
        content={"error": {"code": "INTERNAL_SERVER_ERROR", "message": "An unexpected error occurred."}}
    )


@app.get("/health")
async def health():
    return {"status": "ok"}
