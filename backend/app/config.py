import json
import warnings
from typing import Annotated

from pydantic import field_validator, model_validator
from pydantic_settings import BaseSettings, NoDecode


_PLACEHOLDER_SECRETS = {"changeme", "change_me", "secret", "password", "jwt_secret", "dev", "test"}


def _is_placeholder_secret(value: str) -> bool:
    """A value copied from .env.example or an obvious stand-in: refuse to start with it."""
    v = value.strip()
    return v.upper().startswith("CHANGE_ME") or v.lower() in _PLACEHOLDER_SECRETS


def _is_short_secret(value: str) -> bool:
    """Under 32 characters. Not refused: an install that already runs on a short key (ENCRYPTION_KEY
    decrypts stored data and cannot simply be replaced) must still start after an upgrade; it gets a
    warning instead."""
    return len(value.strip()) < 32


class Settings(BaseSettings):
    # Required — must be provided via environment or .env file
    database_url: str | None = None
    valkey_url: str | None = None
    jwt_secret_key: str
    encryption_key: str

    # Optional: if database_url/valkey_url unset, built from these (same as docker-compose)
    postgres_user: str | None = None
    postgres_password: str | None = None
    postgres_db: str | None = None
    postgres_host: str = "localhost"
    valkey_password: str | None = None
    valkey_host: str = "localhost"

    # JWT — non-credential, safe to have defaults
    jwt_algorithm: str = "HS256"
    access_token_expire_minutes: int = 15
    refresh_token_expire_days: int = 7

    # CORS — Compose interpolation often strips JSON quotes from CORS_ORIGINS.
    # NoDecode skips the env JSON parser; we accept JSON or [http://a,http://b].
    cors_origins: Annotated[list[str], NoDecode] = ["http://localhost:3000"]

    @field_validator("cors_origins", mode="before")
    @classmethod
    def parse_cors_origins(cls, value: object) -> list[str]:
        if isinstance(value, list):
            return [str(item).strip().strip("\"'") for item in value if str(item).strip()]
        if not isinstance(value, str):
            return ["http://localhost:3000"]
        text = value.strip()
        if not text:
            return ["http://localhost:3000"]
        try:
            parsed = json.loads(text)
            if isinstance(parsed, list):
                return [str(item).strip() for item in parsed if str(item).strip()]
        except json.JSONDecodeError:
            pass
        if text.startswith("[") and text.endswith("]"):
            text = text[1:-1]
        return [part.strip().strip("\"'") for part in text.split(",") if part.strip()]

    # Cookies — Secure flag on auth cookies. Set False only for local HTTP dev.
    cookie_secure: bool = True

    log_level: str = "info"

    # When true, log each statistics/overview API request (route, params, result count) to container stdout
    statistics_query_debug: bool = False

    # Skoda OAuth — overridable via env; defaults allow collector to work without explicit .env config
    skoda_base_url: str = "https://mysmob.api.connect.skoda-auto.cz"
    skoda_auth_client_id: str = "7f045eee-7003-4379-9968-9355ed2adb06@apps_vw-dilab_com"
    skoda_auth_x_client_id: str = "afb0473b-6d82-42b8-bfea-cead338c46ef"
    skoda_client_user_agent: str = "MySkoda/Android/8.19.0/261106003"
    # Škoda's edge now rejects the token exchange unless the request carries the app's own
    # identifying headers (x-client-id + these), returning 403 "Access Denied" (#246). Kept in
    # sync with skoda_client_user_agent above.
    skoda_app_platform: str = "Android"
    skoda_app_version_name: str = "8.19.0"
    skoda_app_version_code: str = "261106003"
    skoda_app_brand: str = "SKODA"
    skoda_auth_redirect_uri: str = "myskoda://redirect/login/"
    skoda_auth_token_type: str = "CONNECT"
    skoda_identity_base_url: str = "https://identity.vwgroup.io"
    skoda_auth_scope: str = (
        "address badge birthdate cars driversLicense dealers email "
        "mileage mbb nationalIdentifier openid phone profession profile vin"
    )

    # Polling — non-credential, safe to have defaults; override per-vehicle via API
    default_parked_interval_seconds: int = 1800
    default_active_interval_seconds: int = 300
    # Deep-sleep wake window: every Nth parked tick also probes charging/AC
    # (sensors only). Other parked ticks are connection_status only, no DB writes.
    sleep_wake_probe_every_n: int = 4
    collector_debug: bool = False
    collect_raw_data: bool = False

    # Embedding worker — drains ai_embeddings_queue and stores into ai_embeddings.
    # Runs inside the collector container. Incremental: only processes pending items.
    embedding_worker_enabled: bool = True
    embedding_worker_poll_interval_seconds: int = 300   # 5 min default
    embedding_worker_batch_size: int = 50
    embedding_worker_max_attempts: int = 3              # mark 'failed' after this many tries

    # Registration mode — non-credential, safe to have default
    service_registration: str = "invite_only"  # open / invite_only
    # v1.4.0: /docs, /redoc and /openapi.json are off unless explicitly enabled (self-hosters debugging).
    api_docs_enabled: bool = False
    # v1.4.0: tokens are set as HttpOnly cookies only. A non-browser client that reads them from
    # the login JSON body can switch this on; the browser never needs it.
    auth_tokens_in_body: bool = False

    # SMTP — overridable via env
    smtp_host: str | None = None
    smtp_port: int | None = None
    smtp_user: str | None = None
    smtp_pass: str | None = None
    smtp_from: str | None = None

    # App — overridable via env
    app_base_url: str | None = None

    # Try parent dir so pytest/uvicorn run from backend/ still find iVDrive/.env
    model_config = {"env_file": (".env", "../.env"), "env_file_encoding": "utf-8", "extra": "ignore"}

    @model_validator(mode="after")
    def build_urls_from_components(self) -> "Settings":
        if not self.database_url and all((self.postgres_user, self.postgres_password, self.postgres_db)):
            self.database_url = (
                f"postgresql+asyncpg://{self.postgres_user}:{self.postgres_password}"
                f"@{self.postgres_host}:5432/{self.postgres_db}"
            )
        if not self.valkey_url and self.valkey_password:
            self.valkey_url = f"valkey://:{self.valkey_password}@{self.valkey_host}:6379/0"
        return self

    @model_validator(mode="after")
    def validate_required(self) -> "Settings":
        """Validate all required configuration on startup. Fail fast with clear messages."""
        missing: list[str] = []

        # Core secrets: present, not the .env.example placeholders, and long enough to be secrets.
        if not self.jwt_secret_key:
            missing.append("JWT_SECRET_KEY")
        elif _is_placeholder_secret(self.jwt_secret_key):
            missing.append("JWT_SECRET_KEY (still a placeholder; "
                           "generate one with: python -c \"import secrets; print(secrets.token_urlsafe(48))\")")
        if not self.encryption_key:
            missing.append("ENCRYPTION_KEY")
        elif _is_placeholder_secret(self.encryption_key):
            missing.append("ENCRYPTION_KEY (still a placeholder; "
                           "generate one with: python -c \"import secrets; print(secrets.token_urlsafe(48))\")")
        for name, value in (("JWT_SECRET_KEY", self.jwt_secret_key), ("ENCRYPTION_KEY", self.encryption_key)):
            if value and not _is_placeholder_secret(value) and _is_short_secret(value):
                warnings.warn(f"{name} is shorter than 32 characters. It still works, but a longer random value is "
                              "stronger; replacing JWT_SECRET_KEY logs everyone out, and ENCRYPTION_KEY cannot be "
                              "replaced without re-encrypting stored data.")

        # Database & cache
        if not self.database_url:
            missing.append("DATABASE_URL (or POSTGRES_USER + POSTGRES_PASSWORD + POSTGRES_DB)")
        if not self.valkey_url:
            missing.append("VALKEY_URL (or VALKEY_PASSWORD)")

        # Skoda OAuth: credentials always present as class defaults (no blocking validation needed)
        # Collector will fail at runtime if COLLECTOR_ENABLED=true but credentials are somehow missing.
        # Users can override via SKODA_AUTH_CLIENT_ID / SKODA_AUTH_REDIRECT_URI env vars if needed.

        # SMTP — optional; warn if partially configured
        smtp_fields = {
            "SMTP_HOST": self.smtp_host,
            "SMTP_PORT": self.smtp_port,
            "SMTP_USER": self.smtp_user,
            "SMTP_PASS": self.smtp_pass,
            "SMTP_FROM": self.smtp_from,
        }
        smtp_provided = [k for k, v in smtp_fields.items() if v is not None and v != ""]
        if smtp_provided and len(smtp_provided) < len(smtp_fields):
            smtp_missing = [k for k, v in smtp_fields.items() if v is None or v == ""]
            # SMTP is optional — only warn, don't block startup
            import warnings
            warnings.warn(f"SMTP partially configured — missing: {', '.join(smtp_missing)}. Email notifications will be disabled.")

        if missing:
            lines = [
                "",
                "=" * 60,
                "iVDrive startup error — missing required configuration:",
                "",
                *[f"  • {m}" for m in missing],
                "",
                "Set these as environment variables or in your .env file.",
                "=" * 60,
                "",
            ]
            raise ValueError("\n".join(lines))

        return self


settings = Settings()
