"""Battery Passport / SoH admin endpoints (#222).

Mirrors /admin/ai/ shape. All routes require superuser.

Endpoints:
  GET    /battery/tier-configs                        — list free/plus/pro
  PUT    /battery/tier-configs/{tier}                 — edit tier defaults
  GET    /battery/users                               — users (one row per vehicle) with effective tier, override, SoH, eligibility
  PUT    /battery/users/{user_id}                     — set per-user override (a field sent as null clears that field)
  DELETE /battery/users/{user_id}/override            — remove the override row (back to tier defaults)
  GET    /battery/vehicles/{vehicle_id}/eligibility   — why this vehicle does / does not get the monthly report
  GET    /battery/reports                             — report history ('pdf_sent' events, test sends marked)
  POST   /battery/vehicles/{vehicle_id}/test-report   — same eligibility as the job; emails the PDF to the admin
  GET    /battery/usage                               — usage log (estimates, PDFs, alerts)
  GET    /battery/usage/summary                       — fleet-wide aggregates
  GET    /battery/health                              — fleet ops monitoring (stale/anomalous)
  POST   /battery/vehicles/{vehicle_id}/recompute     — force re-estimate

Eligibility is decided by app.services.battery_passport.evaluate_passport_eligibility, the same
function the monthly scheduler job uses. Nothing here bypasses it.
"""
import json
import uuid
from datetime import datetime, timedelta, timezone
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel, Field
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from app.database import get_db
from app.models.user import User
from app.api.v1.dependencies import get_current_superuser
from app.services.battery_passport import (
    ELIGIBILITY_COLUMNS_SQL,
    ELIGIBILITY_JOINS_SQL,
    SOH_SOURCE,
    deliver_passport,
    eligibility_from_row,
    load_passport_eligibility,
    smtp_is_configured,
)


router = APIRouter()


# ─── Schemas ────────────────────────────────────────────────────────────────

class BatteryTierConfigUpdate(BaseModel):
    pdf_enabled: bool | None = None
    alerts_enabled: bool | None = None
    resale_calc_enabled: bool | None = None
    estimate_frequency: Literal["daily", "weekly", "monthly"] | None = None
    min_confidence_required: Literal["low", "medium", "high"] | None = None
    monthly_price_eur: float | None = Field(None, ge=0)
    description: str | None = None


class BatteryUserOverrideUpdate(BaseModel):
    """A field left out keeps its stored value; a field sent as null clears it (back to the tier default)."""
    tier_override: Literal["free", "plus", "pro"] | None = None
    pdf_enabled_override: bool | None = None
    alerts_enabled_override: bool | None = None
    note: str | None = None


class RecomputeRequest(BaseModel):
    lookback_days: int = Field(365, ge=30, le=730)


# ─── Tier configs ───────────────────────────────────────────────────────────

@router.get("/battery/tier-configs")
async def list_tier_configs(
    db: AsyncSession = Depends(get_db),
    admin: User = Depends(get_current_superuser),
):
    rows = (await db.execute(
        text("""
            SELECT tier, pdf_enabled, alerts_enabled, resale_calc_enabled,
                   estimate_frequency, min_confidence_required, monthly_price_eur,
                   description, updated_at
            FROM battery_tier_configs
            ORDER BY CASE tier WHEN 'free' THEN 1 WHEN 'plus' THEN 2 WHEN 'pro' THEN 3 END
        """)
    )).mappings().all()
    return [dict(r) for r in rows]


@router.put("/battery/tier-configs/{tier}")
async def update_tier_config(
    tier: Literal["free", "plus", "pro"],
    body: BatteryTierConfigUpdate,
    db: AsyncSession = Depends(get_db),
    admin: User = Depends(get_current_superuser),
):
    sets = []
    params: dict = {"tier": tier}
    changed: dict = {}
    for field_name in (
        "pdf_enabled", "alerts_enabled", "resale_calc_enabled",
        "estimate_frequency", "min_confidence_required",
        "monthly_price_eur", "description",
    ):
        v = getattr(body, field_name)
        if v is not None:
            sets.append(f"{field_name} = :{field_name}")
            params[field_name] = v
            changed[field_name] = v
    if not sets:
        raise HTTPException(status_code=400, detail="No fields to update")
    sets.append("updated_at = NOW()")

    result = await db.execute(
        text(f"UPDATE battery_tier_configs SET {', '.join(sets)} WHERE tier = :tier"),
        params,
    )
    if result.rowcount == 0:
        raise HTTPException(status_code=404, detail=f"Unknown tier: {tier}")
    await db.execute(text("""
        INSERT INTO battery_soh_usage_log (user_id, event_type, metadata_json)
        VALUES (NULL, 'tier_change', CAST(:meta AS JSONB))
    """), {"meta": json.dumps({"tier": tier, "changed": changed, "by_admin": str(admin.id)})})
    await db.commit()
    return {"tier": tier, "updated": True}


# ─── Users (per-user overrides, effective tier, eligibility) ────────────────

@router.get("/battery/users")
async def list_user_battery_access(
    db: AsyncSession = Depends(get_db),
    admin: User = Depends(get_current_superuser),
    limit: int = Query(200, ge=1, le=1000),
):
    """One row per vehicle (users without a vehicle appear once with no vehicle), with the user's
    override, the effective tier, the latest v2 combined SoH and the eligibility verdict the monthly
    job would reach right now."""
    rows = (await db.execute(text(f"""
        SELECT
          u.id::text AS user_id,
          u.email,
          u.display_name,
          u.is_superuser,
          uv.id::text AS user_vehicle_id,
          uv.display_name AS vehicle_name,
          uv.battery_capacity_kwh,
          o.alerts_enabled_override,
          o.note,
          o.updated_at AS override_updated_at,
          COALESCE(t.alerts_enabled, false) AS tier_alerts_enabled,
          {ELIGIBILITY_COLUMNS_SQL},
          alerts.open_alerts
        FROM users u
        LEFT JOIN user_vehicles uv ON uv.user_id = u.id
        {ELIGIBILITY_JOINS_SQL.replace("o.user_id = uv.user_id", "o.user_id = u.id")}
        LEFT JOIN LATERAL (
          SELECT COUNT(*)::int AS open_alerts
          FROM battery_soh_alerts
          WHERE user_vehicle_id = uv.id AND acknowledged_at IS NULL
        ) alerts ON true
        ORDER BY u.created_at ASC, uv.created_at ASC
        LIMIT :limit
    """), {"limit": limit})).mappings().all()

    now = datetime.now(timezone.utc)
    smtp = smtp_is_configured()
    out = []
    for r in rows:
        d = dict(r)
        d["effective_pdf_enabled"] = r["pdf_enabled_override"] if r["pdf_enabled_override"] is not None else bool(r["tier_pdf_enabled"])
        d["effective_alerts_enabled"] = r["alerts_enabled_override"] if r["alerts_enabled_override"] is not None else bool(r["tier_alerts_enabled"])
        d["has_override"] = any(r[k] is not None for k in ("tier_override", "pdf_enabled_override", "alerts_enabled_override", "note"))
        d["eligibility"] = eligibility_from_row(r, now=now, smtp_configured=smtp).to_dict() if r["user_vehicle_id"] else None
        out.append(d)
    return out


@router.put("/battery/users/{user_id}")
async def update_user_battery_override(
    user_id: uuid.UUID,
    body: BatteryUserOverrideUpdate,
    db: AsyncSession = Depends(get_db),
    admin: User = Depends(get_current_superuser),
):
    """Upsert the user's override. Fields present in the request are written as sent (null clears
    the field); fields left out keep their stored value."""
    u = (await db.execute(
        text("SELECT id FROM users WHERE id = :uid"),
        {"uid": str(user_id)},
    )).fetchone()
    if not u:
        raise HTTPException(status_code=404, detail="User not found")

    sent = body.model_fields_set
    if not sent:
        raise HTTPException(status_code=400, detail="No fields to update")
    columns = ("tier_override", "pdf_enabled_override", "alerts_enabled_override", "note")
    updates = ", ".join(
        f"{c} = EXCLUDED.{c}" if c in sent else f"{c} = battery_user_overrides.{c}" for c in columns
    )
    await db.execute(text(f"""
        INSERT INTO battery_user_overrides (
          user_id, tier_override, pdf_enabled_override, alerts_enabled_override,
          note, updated_by_user_id, updated_at
        ) VALUES (
          :uid, :tier, :pdf, :alerts, :note, :admin_id, NOW()
        )
        ON CONFLICT (user_id) DO UPDATE SET
          {updates},
          updated_by_user_id = EXCLUDED.updated_by_user_id,
          updated_at = NOW()
    """), {
        "uid": str(user_id),
        "tier": body.tier_override,
        "pdf": body.pdf_enabled_override,
        "alerts": body.alerts_enabled_override,
        "note": body.note,
        "admin_id": str(admin.id),
    })

    await db.execute(text("""
        INSERT INTO battery_soh_usage_log (user_id, event_type, metadata_json)
        VALUES (:uid, 'admin_override', CAST(:meta AS JSONB))
    """), {
        "uid": str(user_id),
        "meta": json.dumps({
            "changed": {k: getattr(body, k) for k in sent},
            "by_admin": str(admin.id),
        }),
    })
    await db.commit()
    return {"user_id": str(user_id), "updated": True}


@router.delete("/battery/users/{user_id}/override")
async def clear_user_battery_override(
    user_id: uuid.UUID,
    db: AsyncSession = Depends(get_db),
    admin: User = Depends(get_current_superuser),
):
    """Remove the user's override row; the tier defaults apply again."""
    result = await db.execute(
        text("DELETE FROM battery_user_overrides WHERE user_id = :uid"), {"uid": str(user_id)},
    )
    await db.execute(text("""
        INSERT INTO battery_soh_usage_log (user_id, event_type, metadata_json)
        SELECT id, 'admin_override', CAST(:meta AS JSONB) FROM users WHERE id = :uid
    """), {"uid": str(user_id), "meta": json.dumps({"cleared": True, "by_admin": str(admin.id)})})
    await db.commit()
    return {"user_id": str(user_id), "cleared": result.rowcount > 0}


# ─── Eligibility, report history, test report ──────────────────────────────

@router.get("/battery/vehicles/{vehicle_id}/eligibility")
async def vehicle_passport_eligibility(
    vehicle_id: uuid.UUID,
    db: AsyncSession = Depends(get_db),
    admin: User = Depends(get_current_superuser),
):
    e = await load_passport_eligibility(db, str(vehicle_id))
    if e is None:
        raise HTTPException(status_code=404, detail="Vehicle not found")
    return e.to_dict()


@router.get("/battery/reports")
async def list_passport_reports(
    db: AsyncSession = Depends(get_db),
    admin: User = Depends(get_current_superuser),
    user_id: uuid.UUID | None = None,
    include_tests: bool = Query(True),
    limit: int = Query(100, ge=1, le=1000),
):
    """What was sent, when, to whom (owner or an admin's test send)."""
    sql = """
        SELECT
          l.id::text, l.user_id::text, l.user_vehicle_id::text, l.event_at,
          u.email, uv.display_name AS vehicle_name,
          COALESCE(l.metadata_json->>'test', 'false') = 'true' AS is_test,
          l.metadata_json->>'tier' AS tier,
          COALESCE(l.metadata_json->>'recipient_kind', 'owner') AS recipient_kind,
          tb.email AS triggered_by_email,
          (l.metadata_json->>'pdf_size_bytes')::int AS pdf_size_bytes,
          COALESCE((l.metadata_json->>'download_url_provided')::boolean, false) AS download_url_provided,
          l.metadata_json
        FROM battery_soh_usage_log l
        LEFT JOIN users u ON u.id = l.user_id
        LEFT JOIN user_vehicles uv ON uv.id = l.user_vehicle_id
        LEFT JOIN users tb ON tb.id::text = l.metadata_json->>'triggered_by'
        WHERE l.event_type = 'pdf_sent'
    """
    params: dict = {"limit": limit}
    if user_id:
        sql += " AND l.user_id = :uid"
        params["uid"] = str(user_id)
    if not include_tests:
        sql += " AND COALESCE(l.metadata_json->>'test', 'false') <> 'true'"
    sql += " ORDER BY l.event_at DESC LIMIT :limit"
    rows = (await db.execute(text(sql), params)).mappings().all()
    return [dict(r) for r in rows]


@router.post("/battery/vehicles/{vehicle_id}/test-report")
async def send_test_report(
    vehicle_id: uuid.UUID,
    db: AsyncSession = Depends(get_db),
    admin: User = Depends(get_current_superuser),
):
    """Run the monthly job's eligibility check for this vehicle and, if it passes, email the PDF to the
    admin's own address (not the owner's). If it does not pass, nothing is sent and the reasons are
    returned. The rules are never bypassed; a test send does not count as the owner's monthly report."""
    e = await load_passport_eligibility(db, str(vehicle_id))
    if e is None:
        raise HTTPException(status_code=404, detail="Vehicle not found")
    if not e.eligible:
        return {"sent": False, "recipient": admin.email, "eligibility": e.to_dict(), "delivery": None}
    out = await deliver_passport(
        db, str(vehicle_id), tier=e.tier, to_email=admin.email, test=True, triggered_by=str(admin.id),
    )
    return {"sent": bool(out.get("sent")), "recipient": admin.email, "eligibility": e.to_dict(), "delivery": out}


# ─── Usage log + summary ────────────────────────────────────────────────────

@router.get("/battery/usage")
async def list_usage(
    db: AsyncSession = Depends(get_db),
    admin: User = Depends(get_current_superuser),
    event_type: Literal["estimate_generated", "pdf_sent", "alert_fired", "admin_override", "tier_change"] | None = None,
    user_id: uuid.UUID | None = None,
    days: int = Query(30, ge=1, le=365),
    limit: int = Query(100, ge=1, le=1000),
):
    cutoff = datetime.now(timezone.utc) - timedelta(days=days)
    sql = """
        SELECT
          l.id::text, l.user_id::text, l.user_vehicle_id::text,
          l.event_type, l.event_at, l.soh_pct, l.confidence, l.metadata_json,
          u.email, uv.display_name AS vehicle_name
        FROM battery_soh_usage_log l
        LEFT JOIN users u ON u.id = l.user_id
        LEFT JOIN user_vehicles uv ON uv.id = l.user_vehicle_id
        WHERE l.event_at >= :cutoff
    """
    params: dict = {"cutoff": cutoff, "limit": limit}
    if event_type:
        sql += " AND l.event_type = :event_type"
        params["event_type"] = event_type
    if user_id:
        sql += " AND l.user_id = :uid"
        params["uid"] = str(user_id)
    sql += " ORDER BY l.event_at DESC LIMIT :limit"

    rows = (await db.execute(text(sql), params)).mappings().all()
    return [dict(r) for r in rows]


@router.get("/battery/usage/summary")
async def usage_summary(
    db: AsyncSession = Depends(get_db),
    admin: User = Depends(get_current_superuser),
    days: int = Query(30, ge=1, le=365),
):
    cutoff = datetime.now(timezone.utc) - timedelta(days=days)
    rows = (await db.execute(text("""
        SELECT
          event_type,
          COUNT(*)::int AS n,
          COUNT(DISTINCT user_id)::int AS unique_users,
          COUNT(DISTINCT user_vehicle_id)::int AS unique_vehicles
        FROM battery_soh_usage_log
        WHERE event_at >= :cutoff
        GROUP BY event_type
        ORDER BY n DESC
    """), {"cutoff": cutoff})).mappings().all()
    # Exact fleet figures for the summary cards: the users and reports lists are capped (200 / 100 rows),
    # so counting them in the browser would understate a larger installation (review of PR #256).
    totals = (await db.execute(text("""
        SELECT
          (SELECT COUNT(*)::int FROM user_vehicles) AS vehicles_total,
          (SELECT COUNT(*)::int FROM battery_soh_usage_log
            WHERE event_type = 'pdf_sent'
              AND COALESCE(metadata_json->>'test', 'false') <> 'true'
              AND event_at >= date_trunc('month', NOW() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC') AS sent_this_month,
          (SELECT COUNT(*)::int FROM battery_soh_usage_log WHERE event_type = 'pdf_sent') AS reports_total
    """))).mappings().one()
    return {"days": days, "smtp_configured": smtp_is_configured(), "soh_source": SOH_SOURCE,
            "events": [dict(r) for r in rows], **dict(totals)}


# ─── Fleet health (ops monitoring) ──────────────────────────────────────────

@router.get("/battery/health")
async def fleet_health(
    db: AsyncSession = Depends(get_db),
    admin: User = Depends(get_current_superuser),
):
    """Fleet-wide battery ops dashboard for superusers.

    Returns:
      - total_vehicles: count of all user_vehicles
      - vehicles_with_estimate: count with at least 1 aggregate estimate
      - stale_vehicles: count whose latest estimate is >30 days old
      - vehicles_with_alerts: count with open alerts
      - fleet_avg_soh: weighted average across all vehicles' latest aggregate
      - tier_distribution: how many vehicles on each tier (no tier table for users; derived from overrides)
    """
    rows = (await db.execute(text("""
        WITH latest AS (
          SELECT DISTINCT ON (user_vehicle_id)
            user_vehicle_id, soh_pct, confidence, estimated_at
          FROM battery_soh_estimates
          WHERE method = 'aggregate'
          ORDER BY user_vehicle_id, estimated_at DESC
        ),
        alert_counts AS (
          SELECT user_vehicle_id, COUNT(*)::int AS n
          FROM battery_soh_alerts WHERE acknowledged_at IS NULL
          GROUP BY user_vehicle_id
        )
        SELECT
          (SELECT COUNT(*)::int FROM user_vehicles) AS total_vehicles,
          (SELECT COUNT(DISTINCT user_vehicle_id)::int FROM latest) AS vehicles_with_estimate,
          (SELECT COUNT(*)::int FROM latest WHERE estimated_at < NOW() - INTERVAL '30 days') AS stale_vehicles,
          (SELECT COUNT(*)::int FROM alert_counts) AS vehicles_with_alerts,
          (SELECT ROUND(AVG(soh_pct)::numeric, 2) FROM latest) AS fleet_avg_soh,
          (SELECT MIN(soh_pct) FROM latest) AS fleet_min_soh,
          (SELECT MAX(soh_pct) FROM latest) AS fleet_max_soh
    """))).mappings().first()
    return dict(rows) if rows else {}


# ─── Manual recompute ───────────────────────────────────────────────────────

@router.post("/battery/vehicles/{vehicle_id}/recompute")
async def recompute_estimate(
    vehicle_id: uuid.UUID,
    body: RecomputeRequest,
    db: AsyncSession = Depends(get_db),
    admin: User = Depends(get_current_superuser),
):
    """Force a fresh SoH estimate for one vehicle. Useful for QA + manual fixes."""
    v = (await db.execute(
        text("SELECT id, battery_capacity_kwh FROM user_vehicles WHERE id = :vid"),
        {"vid": str(vehicle_id)},
    )).fetchone()
    if not v:
        raise HTTPException(status_code=404, detail="Vehicle not found")
    if not v.battery_capacity_kwh:
        raise HTTPException(status_code=400, detail="Vehicle has no factory battery_capacity_kwh")

    from app.services.battery_soh import compute_and_store_estimate
    result = await compute_and_store_estimate(db, vehicle_id, float(v.battery_capacity_kwh), body.lookback_days)

    # Audit
    await db.execute(text("""
        INSERT INTO battery_soh_usage_log (user_id, user_vehicle_id, event_type, soh_pct, confidence, metadata_json)
        SELECT user_id, :vid, 'estimate_generated', :soh, :conf, CAST(:meta AS JSONB)
        FROM user_vehicles WHERE id = :vid
    """), {
        "vid": str(vehicle_id),
        "soh": result.soh_pct if result else None,
        "conf": result.confidence if result else None,
        "meta": json.dumps({
            "trigger": "manual",
            "by_admin": str(admin.id),
            "lookback_days": body.lookback_days,
        }),
    })
    await db.commit()

    if not result:
        raise HTTPException(status_code=422, detail="No valid data to compute estimate")
    return {
        "vehicle_id": str(vehicle_id),
        "soh_pct": result.soh_pct,
        "estimated_kwh": result.estimated_kwh,
        "confidence": result.confidence,
        "sample_count": result.sample_count,
    }


__all__ = ["router"]
