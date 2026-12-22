"""Battery Passport — generates and emails the monthly SoH report.

Produces two artifacts, both rendered by app.services.battery_passport_report from one view model:
  1. HTML email (table layout, inline styles, CSS animation as an enhancement, animated SoH ring GIF inline)
  2. Two-page A4 PDF (fpdf2 vector drawing, bundled Noto Sans) — attached, printable, archivable

PDF delivery uses the existing async StorageProvider (S3 by default, GCS
available). The email contains a download link (7-day presigned URL) and
the PDF is attached inline.

SoH source (#222): the report and its eligibility read the v2 combined result
(battery_health_analytics, method 'combined', written by battery_health_v2 /
the daily recompute), the same figure the Battery SoH page shows. The older
battery_soh_estimates 'aggregate' row is the ops model and is not used here.

API:
  evaluate_passport_eligibility(...)        -> PassportEligibility (pure; the scheduler and admin use it)
  load_passport_eligibility(db, vehicle_id) -> PassportEligibility | None
  deliver_passport(db, vehicle_id, ...)     -> dict           (generate, upload, email, log)
  generate_passport_email(vehicle_id)       -> (subject, html_body, inline_images)
  generate_passport_html(vehicle_id)        -> (subject, html_body)   (no inline images)
  generate_passport_pdf(vehicle_id)         -> bytes          (PDF binary)
  upload_passport_pdf(vehicle_id, pdf_bytes) -> str            (storage key)
  generate_passport_download_url(key, days) -> str            (presigned URL)
  send_passport_email(vehicle_id, subject, html, pdf_bytes=None) -> bool
"""
from __future__ import annotations

import html
import json
import logging
import os
import smtplib
import uuid
from dataclasses import dataclass
from datetime import datetime, timezone
from email.mime.application import MIMEApplication
from email.mime.image import MIMEImage
from email.mime.multipart import MIMEMultipart
from email.mime.text import MIMEText
from typing import Any, Mapping

from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from app.config import settings
from app.database import async_session
from app.services.battery_passport_report import (
    SOH_RING_CID,
    build_passport_view,
    render_passport_email,
    render_passport_pdf,
    render_soh_ring_gif,
)
from app.services.storage import StorageProvider


log = logging.getLogger("app.battery_passport")


def _logsafe(value: object) -> str:
    """Neutralize CR/LF so request-derived values (e.g. vehicle_id) cannot forge log lines."""
    return str(value).replace("\r", "\\r").replace("\n", "\\n")


# ─── Eligibility (single source of truth for the scheduler and the admin page) ──

REASON_PDF_DISABLED = "pdf_disabled"
REASON_CONFIDENCE_BELOW_MINIMUM = "confidence_below_minimum"
REASON_NO_ESTIMATE = "no_estimate"
REASON_SMTP_NOT_CONFIGURED = "smtp_not_configured"
REASON_ALREADY_SENT_THIS_MONTH = "already_sent_this_month"

REASON_MESSAGES: dict[str, str] = {
    REASON_PDF_DISABLED: "PDF reports are off for this user: {detail}.",
    REASON_CONFIDENCE_BELOW_MINIMUM: "The SoH confidence is {actual}; the {tier} tier requires at least {required}.",
    REASON_NO_ESTIMATE: "{detail}",
    REASON_SMTP_NOT_CONFIGURED: "No SMTP server is configured (SMTP_HOST, SMTP_USER and SMTP_PASS must all be set), so no email can be sent.",
    REASON_ALREADY_SENT_THIS_MONTH: "A report was already sent this month ({sent_at}); the next one goes out on the 1st of next month.",
}

CONFIDENCE_RANK = {"low": 0, "medium": 1, "high": 2}
SOH_SOURCE = "battery_health_analytics (method 'combined', computed by battery_health_v2)"


@dataclass(frozen=True)
class PassportEligibility:
    eligible: bool
    reasons: tuple[str, ...]
    messages: tuple[str, ...]
    tier: str
    tier_source: str              # 'override' | 'default'
    pdf_enabled: bool
    pdf_enabled_source: str       # 'override' | 'tier'
    min_confidence_required: str
    soh_pct: float | None
    confidence: str | None
    estimated_at: datetime | None
    smtp_configured: bool
    last_sent_at: datetime | None
    soh_source: str = SOH_SOURCE

    def to_dict(self) -> dict[str, Any]:
        return {
            "eligible": self.eligible,
            "reasons": list(self.reasons),
            "messages": list(self.messages),
            "tier": self.tier,
            "tier_source": self.tier_source,
            "pdf_enabled": self.pdf_enabled,
            "pdf_enabled_source": self.pdf_enabled_source,
            "min_confidence_required": self.min_confidence_required,
            "soh_pct": self.soh_pct,
            "confidence": self.confidence,
            "estimated_at": self.estimated_at.isoformat() if self.estimated_at else None,
            "smtp_configured": self.smtp_configured,
            "last_sent_at": self.last_sent_at.isoformat() if self.last_sent_at else None,
            "soh_source": self.soh_source,
        }


def smtp_is_configured() -> bool:
    return all([settings.smtp_host, settings.smtp_user, settings.smtp_pass])


def _utc(dt: datetime | None) -> datetime | None:
    if dt is None:
        return None
    if dt.tzinfo is None:
        return dt.replace(tzinfo=timezone.utc)
    return dt.astimezone(timezone.utc)


def evaluate_passport_eligibility(
    *,
    tier: str,
    tier_pdf_enabled: bool,
    pdf_enabled_override: bool | None,
    min_confidence_required: str,
    soh_pct: float | None,
    confidence: str | None,
    estimated_at: datetime | None,
    smtp_configured: bool,
    last_sent_at: datetime | None,
    now: datetime,
    tier_is_override: bool = False,
) -> PassportEligibility:
    """Decide whether one vehicle gets the monthly Passport, and collect every reason it does not.

    Pure: no I/O. The 1st-of-month job and the admin "Battery Passport" page both call this, so
    what the admin sees is exactly what the job will do. Reasons, in order:
      pdf_disabled              the effective tier (or a user override) has PDF reports off
      no_estimate               no v2 combined SoH result, or the latest one has no value
      confidence_below_minimum  the combined result's confidence is under the tier minimum
      smtp_not_configured       SMTP_HOST/USER/PASS not all set, so nothing can be sent
      already_sent_this_month   a non-test 'pdf_sent' event exists in this UTC calendar month
    """
    reasons: list[str] = []
    messages: list[str] = []

    if pdf_enabled_override is not None:
        pdf_enabled, pdf_source = pdf_enabled_override, "override"
    else:
        pdf_enabled, pdf_source = bool(tier_pdf_enabled), "tier"
    if not pdf_enabled:
        detail = ("the user override turns them off" if pdf_source == "override"
                  else f"the {tier} tier has pdf_enabled = false")
        reasons.append(REASON_PDF_DISABLED)
        messages.append(REASON_MESSAGES[REASON_PDF_DISABLED].format(detail=detail))

    estimated_at_utc = _utc(estimated_at)
    if soh_pct is None:
        if estimated_at_utc is None:
            detail = ("No combined SoH result is stored yet (battery_health_analytics, method 'combined'); "
                      "open the vehicle's Battery SoH page or run a recompute.")
        else:
            detail = (f"The latest combined SoH result ({estimated_at_utc.date().isoformat()}) has no value: "
                      "no method produced a measurement; check the Battery SoH page for each method's reason, then recompute.")
        reasons.append(REASON_NO_ESTIMATE)
        messages.append(REASON_MESSAGES[REASON_NO_ESTIMATE].format(detail=detail))
    else:
        actual = confidence or "low"
        required = min_confidence_required or "medium"
        if CONFIDENCE_RANK.get(actual, 0) < CONFIDENCE_RANK.get(required, 1):
            reasons.append(REASON_CONFIDENCE_BELOW_MINIMUM)
            messages.append(REASON_MESSAGES[REASON_CONFIDENCE_BELOW_MINIMUM].format(actual=actual, tier=tier, required=required))

    if not smtp_configured:
        reasons.append(REASON_SMTP_NOT_CONFIGURED)
        messages.append(REASON_MESSAGES[REASON_SMTP_NOT_CONFIGURED])

    last_sent_utc = _utc(last_sent_at)
    now_utc = _utc(now)
    if last_sent_utc is not None and (last_sent_utc.year, last_sent_utc.month) == (now_utc.year, now_utc.month):
        reasons.append(REASON_ALREADY_SENT_THIS_MONTH)
        messages.append(REASON_MESSAGES[REASON_ALREADY_SENT_THIS_MONTH].format(sent_at=last_sent_utc.strftime("%Y-%m-%d %H:%M UTC")))

    return PassportEligibility(
        eligible=not reasons,
        reasons=tuple(reasons),
        messages=tuple(messages),
        tier=tier,
        tier_source="override" if tier_is_override else "default",
        pdf_enabled=pdf_enabled,
        pdf_enabled_source=pdf_source,
        min_confidence_required=min_confidence_required or "medium",
        soh_pct=float(soh_pct) if soh_pct is not None else None,
        confidence=confidence,
        estimated_at=estimated_at_utc,
        smtp_configured=smtp_configured,
        last_sent_at=last_sent_utc,
    )


# One SQL fragment shared by the per-vehicle loader and the admin users list, so both feed the same
# columns into evaluate_passport_eligibility. The 'latest' row is the v2 combined result; 'sent' ignores
# test sends (an admin's test report must not use up the owner's monthly report).
ELIGIBILITY_COLUMNS_SQL = """
      o.tier_override,
      o.pdf_enabled_override,
      COALESCE(o.tier_override, 'free') AS effective_tier,
      COALESCE(t.pdf_enabled, false) AS tier_pdf_enabled,
      COALESCE(t.min_confidence_required, 'medium') AS min_confidence_required,
      latest.soh_pct AS latest_soh_pct,
      latest.confidence AS latest_confidence,
      latest.computed_at AS latest_computed_at,
      sent.last_sent_at
"""

ELIGIBILITY_JOINS_SQL = """
    LEFT JOIN battery_user_overrides o ON o.user_id = uv.user_id
    LEFT JOIN battery_tier_configs t ON t.tier = COALESCE(o.tier_override, 'free')
    LEFT JOIN LATERAL (
      SELECT soh_pct, confidence, computed_at
      FROM battery_health_analytics
      WHERE user_vehicle_id = uv.id AND method = 'combined'
      ORDER BY computed_at DESC LIMIT 1
    ) latest ON true
    LEFT JOIN LATERAL (
      SELECT MAX(event_at) AS last_sent_at
      FROM battery_soh_usage_log
      WHERE user_vehicle_id = uv.id AND event_type = 'pdf_sent'
        AND COALESCE(metadata_json->>'test', 'false') <> 'true'
    ) sent ON true
"""


def eligibility_from_row(row: Mapping[str, Any], *, now: datetime | None = None, smtp_configured: bool | None = None) -> PassportEligibility:
    """Map a row selected with ELIGIBILITY_COLUMNS_SQL onto the pure function."""
    return evaluate_passport_eligibility(
        tier=row["effective_tier"],
        tier_is_override=row["tier_override"] is not None,
        tier_pdf_enabled=bool(row["tier_pdf_enabled"]),
        pdf_enabled_override=row["pdf_enabled_override"],
        min_confidence_required=row["min_confidence_required"],
        soh_pct=row["latest_soh_pct"],
        confidence=row["latest_confidence"],
        estimated_at=row["latest_computed_at"],
        smtp_configured=smtp_is_configured() if smtp_configured is None else smtp_configured,
        last_sent_at=row["last_sent_at"],
        now=now or datetime.now(timezone.utc),
    )


async def load_passport_eligibility(
    db: AsyncSession, vehicle_id: str, *, now: datetime | None = None, smtp_configured: bool | None = None,
) -> PassportEligibility | None:
    """Eligibility for one vehicle from the database. None when the vehicle does not exist."""
    row = (await db.execute(text(f"""
        SELECT uv.id::text AS vehicle_id, {ELIGIBILITY_COLUMNS_SQL}
        FROM user_vehicles uv
        {ELIGIBILITY_JOINS_SQL}
        WHERE uv.id = CAST(:vid AS uuid)
    """), {"vid": str(vehicle_id)})).mappings().first()
    if row is None:
        return None
    return eligibility_from_row(row, now=now, smtp_configured=smtp_configured)


# ─── Data loading ──────────────────────────────────────────────────────────

async def _load_passport_data(vehicle_id: str, db: AsyncSession | None = None) -> dict | None:
    """Single source of truth for Passport data. Shared by HTML and PDF generators
    so we don't run duplicate queries. Returns None if vehicle not found.

    `db`: use this session (the admin test report and the tests pass theirs); otherwise open one.
    """
    if db is not None:
        return await _load_passport_data_with(db, vehicle_id)
    async with async_session() as session:
        return await _load_passport_data_with(session, vehicle_id)


async def _load_passport_data_with(db: AsyncSession, vehicle_id: str) -> dict | None:
    meta = (await db.execute(text("""
        SELECT
          uv.id::text AS vehicle_id,
          uv.display_name AS vehicle_name,
          uv.manufacturer,
          uv.model,
          uv.model_year,
          uv.battery_capacity_kwh,
          uv.wltp_range_km,
          u.id::text AS user_id,
          u.email,
          u.display_name AS user_name
        FROM user_vehicles uv
        JOIN users u ON u.id = uv.user_id
        WHERE uv.id = :vid
    """), {"vid": vehicle_id})).mappings().first()

    if not meta:
        return None

    # #222: the v2 combined result (what the Battery SoH page shows), the same row the eligibility
    # check reads. A NULL soh_pct means no method had a result; that is "no data", not 0 %.
    latest = (await db.execute(text("""
        SELECT soh_pct, estimated_kwh, confidence, computed_at AS estimated_at, sample_count, extra_json
        FROM battery_health_analytics
        WHERE user_vehicle_id = :vid AND method = 'combined'
        ORDER BY computed_at DESC LIMIT 1
    """), {"vid": vehicle_id})).mappings().first()
    if latest is not None and latest["soh_pct"] is None:
        latest = None

    trend_rows = (await db.execute(text("""
        SELECT
          TO_CHAR(DATE_TRUNC('month', computed_at), 'YYYY-MM') AS month,
          ROUND(AVG(soh_pct)::numeric, 2) AS soh_pct,
          COUNT(*)::int AS sample_count
        FROM battery_health_analytics
        WHERE user_vehicle_id = :vid
          AND method = 'combined'
          AND soh_pct IS NOT NULL
          AND computed_at >= NOW() - INTERVAL '12 months'
        GROUP BY 1
        ORDER BY 1
    """), {"vid": vehicle_id})).fetchall()
    trend = [
        {"month": r.month, "soh_pct": float(r.soh_pct), "sample_count": r.sample_count}
        for r in trend_rows
    ]

    habit = (await db.execute(text("""
        SELECT
          charging_type,
          COUNT(*)::int AS n,
          SUM(energy_kwh)::numeric(10,2) AS total_kwh
        FROM charging_sessions
        WHERE user_vehicle_id = :vid
          AND session_start >= NOW() - INTERVAL '30 days'
          AND charging_type IS NOT NULL
        GROUP BY charging_type
    """), {"vid": vehicle_id})).fetchall()
    habit_rows = [
        {"charging_type": r.charging_type, "n": r.n, "total_kwh": float(r.total_kwh or 0)}
        for r in habit
    ]

    odo = (await db.execute(text("""
        SELECT mileage_in_km FROM odometer_readings
        WHERE user_vehicle_id = :vid
        ORDER BY captured_at DESC LIMIT 1
    """), {"vid": vehicle_id})).fetchone()
    odo_km = float(odo.mileage_in_km) if odo and odo.mileage_in_km else None

    alerts = (await db.execute(text("""
        SELECT alert_type, severity, message
        FROM battery_soh_alerts
        WHERE user_vehicle_id = :vid AND acknowledged_at IS NULL
        ORDER BY detected_at DESC
    """), {"vid": vehicle_id})).fetchall()
    alert_rows = [
        {"alert_type": a.alert_type, "severity": a.severity, "message": a.message}
        for a in alerts
    ]

    # The per-method rows of the same run as the combined result (the Battery SoH page's scorecard).
    methods: list[dict[str, Any]] = []
    anomalies: list[str] = []
    if latest is not None:
        method_rows = (await db.execute(text("""
            SELECT method, soh_pct, confidence, sample_count, inputs_json, extra_json
            FROM battery_health_analytics
            WHERE user_vehicle_id = :vid AND method <> 'combined' AND computed_at = :at
        """), {"vid": vehicle_id, "at": latest["estimated_at"]})).mappings().all()
        methods = [
            {"method": m["method"], "soh_pct": m["soh_pct"], "confidence": m["confidence"],
             "sample_count": m["sample_count"], "inputs": m["inputs_json"] or {}, "extra": m["extra_json"] or {}}
            for m in method_rows
        ]
        extra = latest.get("extra_json") if isinstance(latest.get("extra_json"), dict) else {}
        anomalies = [str(a) for a in (extra.get("anomalies") or []) if a]

    bms = (await db.execute(text("""
        SELECT hv_battery_soh FROM battery_health
        WHERE user_vehicle_id = :vid AND hv_battery_soh IS NOT NULL
        ORDER BY captured_at DESC LIMIT 1
    """), {"vid": vehicle_id})).fetchone()

    sessions = (await db.execute(text("""
        SELECT charging_type, energy_kwh, start_level, end_level,
               EXTRACT(EPOCH FROM (session_end - session_start)) / 3600.0 AS hours
        FROM charging_sessions
        WHERE user_vehicle_id = :vid
          AND session_start >= NOW() - INTERVAL '30 days'
          AND charging_type IS NOT NULL
    """), {"vid": vehicle_id})).mappings().all()

    usage = (await db.execute(text("""
        SELECT
          -- one reading in the window says nothing about the distance: NULL, not 0 km
          (SELECT CASE WHEN COUNT(*) > 1 THEN MAX(mileage_in_km) - MIN(mileage_in_km) END FROM odometer_readings
            WHERE user_vehicle_id = :vid AND captured_at >= NOW() - INTERVAL '30 days') AS km_last_30d,
          (SELECT SUM(kwh_consumed) / NULLIF(SUM(distance_km), 0) * 100 FROM trips
            WHERE user_vehicle_id = :vid AND start_date >= NOW() - INTERVAL '30 days'
              AND kwh_consumed > 0 AND distance_km > 0) AS consumption_kwh_100km
    """), {"vid": vehicle_id})).mappings().first()

    return {
        "meta": dict(meta),
        "latest": dict(latest) if latest else None,
        "trend": trend,
        "habit": habit_rows,
        "odo_km": odo_km,
        "alerts": alert_rows,
        "methods": methods,
        "anomalies": anomalies,
        "bms_soh_pct": float(bms.hv_battery_soh) if bms else None,
        "charging_sessions": [
            {"charging_type": r["charging_type"], "energy_kwh": r["energy_kwh"], "start_level": r["start_level"],
             "end_level": r["end_level"], "hours": float(r["hours"]) if r["hours"] is not None else None}
            for r in sessions
        ],
        "usage": {
            "km_last_30d": float(usage["km_last_30d"]) if usage and usage["km_last_30d"] is not None else None,
            "consumption_kwh_100km": (float(usage["consumption_kwh_100km"])
                                      if usage and usage["consumption_kwh_100km"] is not None else None),
        },
    }


async def generate_passport_email(
    vehicle_id: str, db: AsyncSession | None = None, *, with_ring_gif: bool = True, now: datetime | None = None,
) -> tuple[str, str, dict[str, bytes]]:
    """(subject, html_body, inline_images) for the monthly Passport email.

    inline_images maps a Content-ID to image bytes; the HTML references them as `cid:<id>`. With
    `with_ring_gif`, the hero is an animated GIF of the SoH ring (Pillow), attached inline.
    The body keeps the {{DOWNLOAD_BLOCK}} placeholder that send_passport_email fills or strips.
    """
    data = await _load_passport_data(vehicle_id, db)
    if data is None:
        raise ValueError(f"vehicle {vehicle_id} not found")
    meta = data["meta"]
    if not data["latest"] or data["latest"].get("soh_pct") is None:
        name = meta["vehicle_name"] or "your vehicle"
        return (
            f"Battery report: {name}",
            f"<p>No battery health data available yet for {html.escape(name)}.</p>",
            {},
        )
    view = build_passport_view(data, now=now, app_base_url=settings.app_base_url)
    subject, body = render_passport_email(view, with_ring_gif=with_ring_gif)
    images = {SOH_RING_CID: render_soh_ring_gif(view.soh_pct)} if with_ring_gif else {}
    return subject, body, images


async def generate_passport_html(vehicle_id: str, download_url: str | None = None, db: AsyncSession | None = None) -> tuple[str, str]:
    """Returns (subject, html_body) for the monthly Passport, without inline images.

    The hero ring is drawn in HTML here; `deliver_passport` uses generate_passport_email, which adds
    the animated ring GIF as an inline attachment. `download_url` is kept for callers of the old
    signature; send_passport_email places the download button.
    """
    subject, body, _ = await generate_passport_email(vehicle_id, db, with_ring_gif=False)
    return subject, body.replace("{{DOWNLOAD_BLOCK}}", "")


# ─── Email send ────────────────────────────────────────────────────────────

async def send_passport_email_legacy(vehicle_id: str, subject: str, html_body: str) -> bool:
    """Send the Passport HTML email to the vehicle owner. Returns True on success.

    Deprecated — use the version below that supports PDF attachment + download URL.
    Kept temporarily for backward compat with tests that haven't been updated.
    """
    async with async_session() as db:
        row = (await db.execute(text("""
            SELECT u.email, uv.display_name AS vehicle_name
            FROM user_vehicles uv
            JOIN users u ON u.id = uv.user_id
            WHERE uv.id = :vid
        """), {"vid": vehicle_id})).first()

    if not row:
        log.error(f"send_passport_email_legacy: vehicle {vehicle_id} not found")
        return False

    to_email = row[0]
    vehicle_name = row[1]

    if not all([settings.smtp_host, settings.smtp_user, settings.smtp_pass]):
        # Dev fallback — log to stdout instead of failing
        log.warning(
            f"[DEV MODE] Would send Passport to {to_email} for {vehicle_name}:\n"
            f"  Subject: {subject}\n"
            f"  HTML body: {len(html_body)} chars"
        )
        return True  # non-blocking

    msg = MIMEMultipart("alternative")
    msg["Subject"] = subject
    msg["From"] = settings.smtp_from or settings.smtp_user
    msg["To"] = to_email
    msg.attach(MIMEText(html_body, "html"))

    try:
        def _send_sync():
            with smtplib.SMTP(settings.smtp_host, settings.smtp_port, timeout=15) as server:
                server.ehlo()
                if settings.smtp_port != 25:
                    server.starttls()
                    server.ehlo()
                server.login(settings.smtp_user, settings.smtp_pass)
                server.sendmail(msg["From"], [to_email], msg.as_string())
        await asyncio.to_thread(_send_sync)
        log.info(f"Passport email sent to {to_email} for {vehicle_name}")
        return True
    except Exception:
        log.exception(f"Failed to send Passport email to {to_email}")
        return False


# ─── PDF generation (fpdf2 + Pillow chart) ─────────────────────────────────

import asyncio
from fpdf import FPDF


async def generate_passport_pdf(vehicle_id: str, db: AsyncSession | None = None, now: datetime | None = None) -> bytes:
    """Generate the Passport as a two-page A4 PDF. Returns bytes."""
    data = await _load_passport_data(vehicle_id, db)
    if data is None:
        return _minimal_pdf("Vehicle not found.")
    if not data["meta"] or not data["latest"] or data["latest"].get("soh_pct") is None:
        return _minimal_pdf("No battery health data available yet.")
    view = build_passport_view(data, now=now, app_base_url=settings.app_base_url)
    return render_passport_pdf(view)


def _minimal_pdf(text: str) -> bytes:
    pdf = FPDF()
    pdf.add_page()
    pdf.set_font("Helvetica", "", 14)
    pdf.cell(0, 10, text)
    return bytes(pdf.output())


# ─── Object storage integration (async, via StorageProvider) ──────────────

_STORAGE: StorageProvider | None = None


def _get_storage() -> StorageProvider | None:
    """Lazy-init the StorageProvider (S3/GCS). Returns None if neither is configured."""
    global _STORAGE
    if _STORAGE is not None:
        return _STORAGE
    use_gcs = bool(getattr(settings, "use_gcs_storage", False))
    try:
        _STORAGE = StorageProvider(use_gcs=use_gcs)
        return _STORAGE
    except Exception as e:
        log.warning(f"[storage] init failed: {_logsafe(e)}")
        return None


async def upload_passport_pdf(vehicle_id: str, pdf_bytes: bytes) -> str | None:
    """Upload the PDF to S3/GCS. Returns the storage key (or None if no storage configured).

    Uses the dedicated BATTERY_PASSPORTS_BUCKET — same pattern as chat-sessions
    uses CONVERSATION_SESSIONS_BUCKET. Falls back to the default S3_BUCKET
    (data-extract) only if the env var is not set, which is the legacy path.
    """
    storage = _get_storage()
    if storage is None:
        return None
    ts = datetime.now(timezone.utc)
    key = f"battery-passports/{ts.strftime('%Y-%m')}/{vehicle_id}/{ts.strftime('%Y%m%dT%H%M%S')}-{uuid.uuid4().hex[:8]}.pdf"

    # Dedicated bucket mirrors chat-sessions pattern. If env var not set, fall
    # back to legacy S3_BUCKET so we don't silently mix PDFs into data-extract.
    bucket_name = os.environ.get("BATTERY_PASSPORTS_BUCKET") or os.environ.get("S3_BUCKET")
    if not os.environ.get("BATTERY_PASSPORTS_BUCKET"):
        log.warning(
            f"[storage] BATTERY_PASSPORTS_BUCKET not set — falling back to "
            f"{bucket_name} (should be a dedicated bucket, not data-extract)"
        )

    try:
        # Upload raw bytes — no latin-1 roundtrip. PDFs are 8-bit binary and
        # any text encoding (even reversible ones) risks corruption if the
        # storage layer or downstream tooling reinterprets the string.
        ok = await storage.upload_bytes(
            pdf_bytes,
            key,
            content_type="application/pdf",
            bucket_name=bucket_name,
        )
        if ok:
            log.info(
                f"[storage] uploaded Passport PDF: s3://{_logsafe(bucket_name)}/{_logsafe(key)} "
                f"({len(pdf_bytes)} bytes)"
            )
            return key
        log.warning(f"[storage] upload returned False for s3://{_logsafe(bucket_name)}/{_logsafe(key)}")
        return None
    except Exception as e:
        log.exception(f"[storage] upload failed for s3://{_logsafe(bucket_name)}/{_logsafe(key)}: {_logsafe(e)}")
        return None


async def generate_passport_download_url(key: str, expiration_days: int = 7) -> str | None:
    """Return a presigned download URL for a previously uploaded PDF."""
    storage = _get_storage()
    if storage is None:
        return None
    try:
        # boto3 generate_presigned_url is sync; wrap in asyncio.to_thread
        from datetime import timedelta
        url = await asyncio.to_thread(
            storage.generate_download_url,
            key,
            timedelta(days=expiration_days),
        )
        return url
    except Exception as e:
        log.exception(f"[storage] presign failed for {_logsafe(key)}: {_logsafe(e)}")
        return None


def _html_part(body: str, inline_images: Mapping[str, bytes] | None) -> MIMEText | MIMEMultipart:
    """The HTML body, wrapped with its inline images in multipart/related when there are any."""
    html_part = MIMEText(body, "html", "utf-8")
    if not inline_images:
        return html_part
    related = MIMEMultipart("related")
    related.attach(html_part)
    for cid, data in inline_images.items():
        img = MIMEImage(data)
        img.add_header("Content-ID", f"<{cid}>")
        img.add_header("Content-Disposition", "inline", filename=f"{cid.split('@')[0]}.{img.get_content_subtype()}")
        related.attach(img)
    return related


async def send_passport_email(
    vehicle_id: str,
    subject: str,
    html_body: str,
    pdf_bytes: bytes | None = None,
    download_url: str | None = None,
    to_email: str | None = None,
    db: AsyncSession | None = None,
    inline_images: Mapping[str, bytes] | None = None,
) -> bool:
    """Send the Passport HTML email. Optionally attach PDF and embed download URL.

    `to_email` overrides the recipient (the admin's test report goes to the admin, not the owner).
    `inline_images` maps Content-IDs referenced as `cid:<id>` in the HTML to image bytes.
    """
    lookup = text("""
        SELECT u.email, uv.display_name AS vehicle_name
        FROM user_vehicles uv
        JOIN users u ON u.id = uv.user_id
        WHERE uv.id = CAST(:vid AS uuid)
    """)
    if db is not None:
        row = (await db.execute(lookup, {"vid": vehicle_id})).first()
    else:
        async with async_session() as session:
            row = (await session.execute(lookup, {"vid": vehicle_id})).first()

    if not row:
        log.error(f"send_passport_email: vehicle {_logsafe(vehicle_id)} not found")
        return False

    to_email = to_email or row[0]
    vehicle_name = row[1]

    if not smtp_is_configured():
        log.warning(
            f"[DEV MODE] Would send Passport to {to_email} for {vehicle_name}: "
            f"subject={subject!r}, html={len(html_body)} chars, "
            f"pdf={len(pdf_bytes) if pdf_bytes else 0} bytes, "
            f"download_url={download_url!r}"
        )
        return True

    # Inject the download URL via the {{DOWNLOAD_BLOCK}} placeholder in the
    # template. This is robust to template refactors — we no longer string-replace
    # a hardcoded HTML row (PR Agent finding #3).
    body = html_body
    if download_url and "{{DOWNLOAD_BLOCK}}" in body:
        # The placeholder sits inside a <td>, so the block is a <div>, not a table row.
        download_block = (
            f'<div style="padding:4px 0 8px;text-align:center;">'
            f'<a href="{html.escape(download_url, quote=True)}" style="display:inline-block;padding:10px 20px;'
            f'border:1px solid #00bcd4;color:#00bcd4;font-family:Helvetica,Arial,sans-serif;'
            f'text-decoration:none;border-radius:10px;font-weight:700;font-size:13px;">'
            f'Download the PDF Passport</a>'
            f'<div style="margin-top:6px;font-size:11px;color:#8a90a0;font-family:Helvetica,Arial,sans-serif;">'
            f'Link valid for 7 days</div></div>'
        )
        body = body.replace("{{DOWNLOAD_BLOCK}}", download_block)
    elif "{{DOWNLOAD_BLOCK}}" in body:
        # Strip the placeholder row when no URL — keeps HTML valid.
        body = body.replace("{{DOWNLOAD_BLOCK}}", "")

    msg = MIMEMultipart("mixed")
    msg["Subject"] = subject
    msg["From"] = settings.smtp_from or settings.smtp_user
    msg["To"] = to_email
    msg.attach(_html_part(body, inline_images))

    if pdf_bytes:
        attachment = MIMEApplication(pdf_bytes, _subtype="pdf")
        attachment.add_header(
            "Content-Disposition", "attachment",
            filename=f"battery-passport-{vehicle_id[:8]}-{datetime.now(timezone.utc).strftime('%Y%m%d')}.pdf",
        )
        msg.attach(attachment)

    try:
        def _send_sync():
            with smtplib.SMTP(settings.smtp_host, settings.smtp_port, timeout=15) as server:
                server.ehlo()
                if settings.smtp_port != 25:
                    server.starttls()
                    server.ehlo()
                server.login(settings.smtp_user, settings.smtp_pass)
                server.sendmail(msg["From"], [to_email], msg.as_string())
        await asyncio.to_thread(_send_sync)
        log.info(
            f"Passport email sent to {to_email} for {vehicle_name} "
            f"(pdf={'attached' if pdf_bytes else 'no'}, download_link={'yes' if download_url else 'no'})"
        )
        return True
    except Exception:
        log.exception(f"Failed to send Passport email to {to_email}")
        return False


# ─── Delivery (generate + upload + email + audit row), shared by the job and the admin test report ──

async def deliver_passport(
    db: AsyncSession,
    vehicle_id: str,
    *,
    tier: str | None = None,
    to_email: str | None = None,
    test: bool = False,
    triggered_by: str | None = None,
) -> dict[str, Any]:
    """Generate the Passport for one vehicle, email it and record a 'pdf_sent' event.

    Callers check `load_passport_eligibility` first; this function never re-decides eligibility, but it
    does refuse to run without SMTP so a dev-mode "would send" is never logged as a sent report.
    A test send (`test=True`) goes to `to_email` (the admin) and is marked in the event's metadata, so
    it is listed in the report history but does not count as the owner's report for the month.
    """
    if not smtp_is_configured():
        return {"sent": False, "error": REASON_SMTP_NOT_CONFIGURED}

    subject, html_body, inline_images = await generate_passport_email(vehicle_id, db=db)
    if test:
        subject = f"[TEST] {subject}"
    pdf_bytes = await generate_passport_pdf(vehicle_id, db=db)
    storage_key = await upload_passport_pdf(vehicle_id, pdf_bytes)
    download_url = await generate_passport_download_url(storage_key, expiration_days=7) if storage_key else None

    sent = await send_passport_email(
        vehicle_id, subject, html_body, pdf_bytes=pdf_bytes, download_url=download_url, to_email=to_email, db=db,
        inline_images=inline_images,
    )
    out = {
        "sent": sent,
        "test": test,
        "recipient_kind": "admin" if to_email else "owner",
        "pdf_size_bytes": len(pdf_bytes),
        "storage_key": storage_key,
        "download_url_provided": bool(download_url),
    }
    if not sent:
        return out

    await db.execute(text("""
        INSERT INTO battery_soh_usage_log (user_id, user_vehicle_id, event_type, soh_pct, confidence, metadata_json)
        SELECT user_id, CAST(:vid AS uuid), 'pdf_sent', NULL, NULL, CAST(:meta AS JSONB)
        FROM user_vehicles WHERE id = CAST(:vid AS uuid)
    """), {
        "vid": vehicle_id,
        "meta": json.dumps({
            "tier": tier,
            "test": test,
            "recipient_kind": out["recipient_kind"],
            "triggered_by": triggered_by,
            "soh_source": SOH_SOURCE,
            "html_size_chars": len(html_body),
            "pdf_size_bytes": len(pdf_bytes),
            "storage_key": storage_key or "none",
            "download_url_provided": bool(download_url),
        }),
    })
    await db.commit()
    return out


__all__ = [
    "PassportEligibility",
    "evaluate_passport_eligibility",
    "eligibility_from_row",
    "load_passport_eligibility",
    "deliver_passport",
    "smtp_is_configured",
    "generate_passport_email",
    "generate_passport_html",
    "generate_passport_pdf",
    "upload_passport_pdf",
    "generate_passport_download_url",
    "send_passport_email",
]