import asyncio
from collections import OrderedDict
from datetime import datetime, date, timedelta, timezone
from uuid import UUID
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError
from typing import Annotated, Any

from fastapi import APIRouter, Depends, HTTPException, Query
from sqlalchemy import func, select, text, desc
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.v1.dependencies import get_current_active_user
from app.constants.calibration import effective_vehicle_calibration as _calibration
from app.database import get_db
from app.models.telemetry import Trip, ChargingSession, VehiclePosition, ChargingState, ConnectionState, BatteryHealth, PowerUsage, ChargingCurve, ChargingPower, ClimatizationState, BatteryTemperature, WeconnectError, BatteryHealthAnalytics
from app.models.user import User
from app.models.vehicle import UserVehicle
from app.schemas.telemetry import ChargingSessionCreate, PulseResponse
from app.services.battery_health_v2 import cache_is_fresh, compute_full_analytics, persist_analytics
from app.services import time_budget
from app.services.cache import invalidate_vehicle_cache
from app.services.vampire_drain import vampire_drain_for_vehicle
from app.services import kpi_overview

from pydantic import BaseModel, Field

from app.models.charging_plan import UserChargingPlan
from app.schemas.charging_plan import SuggestCostResponse
from app.services.charging_providers import (
    ProviderSession,
    clean_provider_name,
    normalise_provider_name,
    period_unit_for,
    provider_periods,
    provider_totals,
)
from app.services.charging_places import (
    COST_BASIS_NONE,
    COST_BASIS_PLACE,
    COST_BASIS_PLAN,
    COST_BASIS_RECEIPT,
    load_user_geofences_by_id,
    place_fields,
    assign_place_on_close,
)
from app.services.paid_rate import (
    electricity_rate_for_window,
    is_paid_basis,
    resolve_session_paid,
    weighted_paid_rate,
)
from app.services.charging_plans import (
    count_overlapping_periods,
    current_subscription_usage,
    included_allotment_kwh,
    load_user_plans,
    overage_rate_eur,
    plan_costs_for_sessions,
    suggest_cost_for_session,
    window_for_fees,
)

router = APIRouter()


class ChargingSessionUpdate(BaseModel):
    actual_cost_eur: float | None = None
    energy_kwh: float | None = None
    provider_name: str | None = None
    charging_plan_id: UUID | None = None
    session_start: datetime | None = None
    session_end: datetime | None = None
    start_level: float | None = Field(default=None, ge=0, le=100)
    end_level: float | None = Field(default=None, ge=0, le=100)

async def get_user_vehicle(user_id: UUID, vehicle_id: UUID, db: AsyncSession) -> UserVehicle:
    stmt = select(UserVehicle).where(UserVehicle.id == vehicle_id, UserVehicle.user_id == user_id)
    result = await db.execute(stmt)
    vehicle = result.scalar_one_or_none()
    if not vehicle:
        raise HTTPException(status_code=404, detail="Vehicle not found")
    return vehicle


@router.get("/{vehicle_id}/analytics/efficiency")
async def get_efficiency_curve(
    vehicle_id: UUID,
    db: AsyncSession = Depends(get_db),
    user: User = Depends(get_current_active_user),
):
    """Returns average consumption mapped by temperature to visualize the 'Winter Penalty'."""
    await get_user_vehicle(user.id, vehicle_id, db)
    
    from sqlalchemy import table, column
    v_stats = table("v_winter_penalty_stats",
        column("user_vehicle_id"),
        column("temperature"),
        column("avg_consumption"),
        column("data_points")
    )
    
    stmt = (
        select(
            v_stats.c.temperature.label("temp"),
            v_stats.c.avg_consumption.label("avg_consumption_kwh_100km"),
            v_stats.c.data_points.label("trip_count")
        )
        .where(
            v_stats.c.user_vehicle_id == vehicle_id,
            v_stats.c.data_points >= 3,  # require minimum sample size to avoid skewed averages
        )
        .order_by(v_stats.c.temperature)
    )
    
    result = await db.execute(stmt)
    data = result.all()
    
    return [
        {
            "temperature_celsius": int(row.temp) if row.temp is not None else 0,
            "consumption_kwh_100km": round(float(row.avg_consumption_kwh_100km), 2) if row.avg_consumption_kwh_100km else 0,
            "trips_recorded": row.trip_count
        }
        for row in data
    ]

@router.get("/{vehicle_id}/analytics/charging-sessions")
async def get_charging_sessions(
    vehicle_id: UUID,
    db: AsyncSession = Depends(get_db),
    user: User = Depends(get_current_active_user),
    limit: int = Query(default=20, ge=1, le=10000)
):
    """List recent charging sessions for the UI."""
    await get_user_vehicle(user.id, vehicle_id, db)
    
    stmt = (
        select(ChargingSession)
        .where(ChargingSession.user_vehicle_id == vehicle_id)
        .order_by(ChargingSession.session_start.desc())
        .limit(limit)
    )
    result = await db.execute(stmt)
    sessions = result.scalars().all()
    plan_costs = await plan_costs_for_sessions(db, user.id, list(sessions))
    places = await load_user_geofences_by_id(db, user.id)

    return [
        {
            **place_fields(s, places),      # geofence_id, place_name, place_manual, cost_basis, estimated_cost_eur
            "id": s.id,
            "session_start": s.session_start.isoformat() if s.session_start else None,
            "session_end": s.session_end.isoformat() if s.session_end else None,
            "start_level": s.start_level,
            "end_level": s.end_level,
            "energy_kwh": round(s.energy_kwh, 2) if s.energy_kwh is not None else None,
            "base_cost_eur": round(s.base_cost_eur, 2) if s.base_cost_eur is not None else None,
            "actual_cost_eur": round(s.actual_cost_eur, 2) if s.actual_cost_eur is not None else None,
            "provider_name": s.provider_name,
            "avg_temp_celsius": round(s.avg_temp_celsius, 1) if s.avg_temp_celsius is not None else None,
            "latitude": s.latitude,
            "longitude": s.longitude,
            "charging_plan_id": str(s.charging_plan_id) if s.charging_plan_id else None,
            "plan_name": (plan_costs.get(s.id) or {}).get("plan_name"),
            "plan_cost_eur": (plan_costs.get(s.id) or {}).get("plan_cost_eur"),
            "cost_label": (plan_costs.get(s.id) or {}).get("cost_label"),
        }
        for s in sessions
    ]

@router.post("/{vehicle_id}/analytics/charging-sessions")
async def create_charging_session(
    vehicle_id: UUID,
    payload: ChargingSessionCreate,
    db: AsyncSession = Depends(get_db),
    user: User = Depends(get_current_active_user),
):
    """Manually record a charge that was not captured automatically (missed or forgotten session)."""
    await get_user_vehicle(user.id, vehicle_id, db)

    def _naive_utc(dt: datetime) -> datetime:
        if dt.tzinfo is not None:
            return dt.astimezone(timezone.utc).replace(tzinfo=None)
        return dt

    start = _naive_utc(payload.session_start)
    end = _naive_utc(payload.session_end) if payload.session_end is not None else None
    if end is not None and end < start:
        raise HTTPException(status_code=400, detail="End time must be after the start time")
    row = ChargingSession(
        user_vehicle_id=vehicle_id,
        session_start=start,
        session_end=end,
        start_level=payload.start_level,
        end_level=payload.end_level,
        energy_kwh=payload.energy_kwh,
        actual_cost_eur=payload.actual_cost_eur,
        provider_name=await normalise_provider_name(db, user.id, payload.provider_name),
        charging_type=payload.charging_type,
    )
    db.add(row)
    try:
        await db.flush()
        await assign_place_on_close(db, row, user.id)   # a hand-entered charge is matched like a collected one
        await db.commit()
    except IntegrityError:
        await db.rollback()
        raise HTTPException(status_code=400, detail="A charging session already starts at that time")
    await invalidate_vehicle_cache(str(vehicle_id))
    return {"status": "success", "id": row.id, "message": "Charging session saved"}


@router.delete("/{vehicle_id}/analytics/charging-sessions/{session_id}")
async def delete_charging_session(
    vehicle_id: UUID,
    session_id: int,
    db: AsyncSession = Depends(get_db),
    user: User = Depends(get_current_active_user),
):
    """Remove a charging session (glitch rows, duplicate starts, manual cleanup)."""
    await get_user_vehicle(user.id, vehicle_id, db)
    stmt = select(ChargingSession).where(
        ChargingSession.id == session_id,
        ChargingSession.user_vehicle_id == vehicle_id,
    )
    result = await db.execute(stmt)
    session_obj = result.scalar_one_or_none()
    if not session_obj:
        raise HTTPException(status_code=404, detail="Charging session not found")
    await db.delete(session_obj)
    await db.commit()
    await invalidate_vehicle_cache(str(vehicle_id))
    return {"status": "success", "message": "Charging session deleted"}


@router.patch("/{vehicle_id}/analytics/charging-sessions/{session_id}")
async def update_charging_session(
    vehicle_id: UUID,
    session_id: int,
    payload: ChargingSessionUpdate,
    db: AsyncSession = Depends(get_db),
    user: User = Depends(get_current_active_user),
):
    """Allow users to manually override the automated charging session deltas with exact receipt data."""
    await get_user_vehicle(user.id, vehicle_id, db)
    
    stmt = select(ChargingSession).where(
        ChargingSession.id == session_id,
        ChargingSession.user_vehicle_id == vehicle_id
    )
    result = await db.execute(stmt)
    session_obj = result.scalar_one_or_none()
    
    if not session_obj:
        raise HTTPException(status_code=404, detail="Charging session not found")
        
    if "actual_cost_eur" in payload.model_fields_set:
        session_obj.actual_cost_eur = payload.actual_cost_eur
    if payload.energy_kwh is not None:
        session_obj.energy_kwh = payload.energy_kwh
    if payload.provider_name is not None:
        if clean_provider_name(payload.provider_name) == clean_provider_name(session_obj.provider_name):
            # Unchanged (the form sends it on every save): keep this session's own spelling; only a
            # Merge renames a spelling the user did not retype (review of #291).
            session_obj.provider_name = clean_provider_name(session_obj.provider_name)
        else:
            # Trimmed, "" -> NULL (clears it), and snapped to the user's own spelling of the same provider.
            session_obj.provider_name = await normalise_provider_name(
                db, user.id, payload.provider_name, exclude_session_id=session_obj.id
            )
    if "charging_plan_id" in payload.model_fields_set:
        if payload.charging_plan_id is not None:
            plan_res = await db.execute(
                select(UserChargingPlan).where(
                    UserChargingPlan.id == payload.charging_plan_id,
                    UserChargingPlan.user_id == user.id,
                )
            )
            if plan_res.scalar_one_or_none() is None:
                raise HTTPException(status_code=404, detail="Charging plan not found")
        session_obj.charging_plan_id = payload.charging_plan_id
    if "session_start" in payload.model_fields_set:
        session_obj.session_start = payload.session_start
    if "session_end" in payload.model_fields_set:
        session_obj.session_end = payload.session_end
    if "start_level" in payload.model_fields_set:
        session_obj.start_level = payload.start_level
    if "end_level" in payload.model_fields_set:
        session_obj.end_level = payload.end_level
        
    await db.commit()
    # Bust the server-side Valkey cache so the edit is reflected immediately.
    # Without this, CacheMiddleware keeps serving the stale pre-edit response
    # (X-Cache: HIT) for up to its 60s TTL.
    await invalidate_vehicle_cache(str(vehicle_id))
    return {"status": "success", "message": "Charging session updated"}


@router.get(
    "/{vehicle_id}/analytics/charging-sessions/{session_id}/suggest-cost",
    response_model=SuggestCostResponse,
)
async def suggest_charging_session_cost(
    vehicle_id: UUID,
    session_id: int,
    plan_id: UUID | None = Query(default=None),
    energy_kwh: float | None = Query(default=None),
    db: AsyncSession = Depends(get_db),
    user: User = Depends(get_current_active_user),
):
    """Suggest a session cost from a charging plan (explicit picker or GPS geofence match)."""
    await get_user_vehicle(user.id, vehicle_id, db)
    stmt = select(ChargingSession).where(
        ChargingSession.id == session_id,
        ChargingSession.user_vehicle_id == vehicle_id,
    )
    result = await db.execute(stmt)
    session_obj = result.scalar_one_or_none()
    if not session_obj:
        raise HTTPException(status_code=404, detail="Charging session not found")
    suggestion = await suggest_cost_for_session(
        db, user.id, session_obj, plan_id=plan_id, energy_kwh=energy_kwh
    )
    if suggestion["reason"] == "plan_not_found":
        raise HTTPException(status_code=404, detail="Charging plan not found")
    return suggestion


class SubscriptionUsage(BaseModel):
    plan_id: str
    plan_name: str
    plan_type: str
    period_start: str | None = None
    period_end: str | None = None
    periodicity: str | None = None
    allotment_kwh: float | None = None
    used_kwh: float
    remaining_kwh: float | None = None
    used_pct: float | None = None
    period_fee_eur: float | None = None
    allocated_eur: float
    remaining_fee_eur: float | None = None
    included_rate_eur: float | None = None
    overage_rate_eur: float | None = None
    overage_kwh: float
    overage_eur: float
    sessions_count: int
    walk_up_eur: float | None = None
    saved_vs_public_eur: float | None = None


class ChargingPlanUsageResponse(BaseModel):
    plans: list[SubscriptionUsage]


@router.get(
    "/{vehicle_id}/analytics/charging-plan-usage",
    response_model=ChargingPlanUsageResponse,
)
async def get_charging_plan_usage(
    vehicle_id: UUID,
    db: AsyncSession = Depends(get_db),
    user: User = Depends(get_current_active_user),
    as_of: date | None = None,
):
    """Current-period subscription usage (user-wide allotment, hidden when no subscriptions)."""
    await get_user_vehicle(user.id, vehicle_id, db)
    plans = await current_subscription_usage(db, user.id, as_of=as_of)
    return ChargingPlanUsageResponse(plans=[SubscriptionUsage(**row) for row in plans])


@router.get("/{vehicle_id}/analytics/pulse", response_model=PulseResponse)
async def get_live_pulse(
    vehicle_id: UUID,
    db: AsyncSession = Depends(get_db),
    user: User = Depends(get_current_active_user),
):
    """Returns the live state of the car, combining charging, position, and weather."""
    await get_user_vehicle(user.id, vehicle_id, db)
    
    pos_res = await db.execute(
        select(VehiclePosition)
        .where(VehiclePosition.user_vehicle_id == vehicle_id)
        .order_by(VehiclePosition.captured_at.desc()).limit(1)
    )
    pos = pos_res.scalar_one_or_none()
    
    charge_res = await db.execute(
        select(ChargingState)
        .where(ChargingState.user_vehicle_id == vehicle_id)
        .order_by(ChargingState.first_date.desc()).limit(1)
    )
    charge = charge_res.scalar_one_or_none()
    
    conn_res = await db.execute(
        select(ConnectionState)
        .where(ConnectionState.user_vehicle_id == vehicle_id)
        .order_by(ConnectionState.captured_at.desc()).limit(1)
    )
    conn = conn_res.scalar_one_or_none()

    pulse = {
        "status": "PARKED",
        "battery_pct": 0,
        "remaining_range_km": 0,
        "temperature_celsius": None,
        "weather_code": None,
        "is_online": False,
        "charging_power_kw": 0,
        "remaining_charge_time_min": 0,
    }

    if conn:
        pulse["is_online"] = bool(conn.is_online)
        if conn.in_motion:
            pulse["status"] = "DRIVING"

    if charge:
        pulse["battery_pct"] = charge.battery_pct or 0
        pulse["remaining_range_km"] = int((charge.remaining_range_m or 0) / 1000)
        
        if charge.state in ("CHARGING", "READY_FOR_CHARGING"):
            pulse["status"] = "CHARGING"
            pulse["charging_power_kw"] = charge.charge_power_kw or 0
            pulse["remaining_charge_time_min"] = charge.remaining_time_min or 0

    if pos:
        pulse["temperature_celsius"] = pos.outside_temp_celsius
        pulse["weather_code"] = pos.weather_condition
        
    return pulse


@router.get("/{vehicle_id}/analytics/battery-health")
async def get_battery_health(
    vehicle_id: UUID,
    db: AsyncSession = Depends(get_db),
    user: User = Depends(get_current_active_user),
    from_date: datetime | None = None,
    to_date: datetime | None = None,
    limit: int = Query(default=100, ge=1, le=10000),
):
    """Return battery health metrics. Cache-first via battery_health_analytics
    (v2 cache); live-compute via v2 service on miss. Response shape preserved for
    backward compat with the legacy UI (skoda_soh_pct / derived_soh_pct / curve).

    Per the Sep 5/6 rebuild (commit history on feature/soh-soc-rebuild).
    """
    await get_user_vehicle(user.id, vehicle_id, db)

    # Fetch latest Skoda BMS reading (raw, for reference — we don't trust this)
    stmt_bh = (
        select(BatteryHealth)
        .where(BatteryHealth.user_vehicle_id == vehicle_id)
        .order_by(BatteryHealth.captured_at.desc())
        .limit(1)
    )
    bh_result = await db.execute(stmt_bh)
    latest_bh = bh_result.scalar_one_or_none()

    # Fetch factory battery capacity for this vehicle
    vehicle_stmt = select(UserVehicle.battery_capacity_kwh).where(UserVehicle.id == vehicle_id)
    vehicle_result = await db.execute(vehicle_stmt)
    factory_kwh = vehicle_result.scalar_one_or_none()

    async def _build_curve_rows(vehicle_uuid: str) -> list[dict]:
        rows = (await db.execute(text("""
            SELECT
              TO_CHAR(DATE_TRUNC('month', computed_at), 'YYYY-MM') AS month,
              ROUND(AVG(soh_pct)::numeric, 2) AS soh_pct,
              ROUND(AVG(estimated_kwh)::numeric, 2) AS estimated_kwh,
              COUNT(*)::int AS sample_count
            FROM battery_health_analytics
            WHERE user_vehicle_id = :vehicle_id
              AND method = 'combined'
              AND computed_at >= NOW() - INTERVAL '12 months'
            GROUP BY 1
            ORDER BY 1
        """), {"vehicle_id": vehicle_uuid})).fetchall()
        return [
            {
                "month": r.month,
                "soh_pct": float(r.soh_pct),
                "estimated_kwh": float(r.estimated_kwh) if r.estimated_kwh else None,
                "sample_count": r.sample_count,
            }
            for r in rows
            if r.soh_pct is not None      # a month whose every result was "no result" has no point to plot
        ]

    # Cache-first: latest 'combined' row from battery_health_analytics (v2 cache), reused under the
    # same rule as the Battery SoH page (24 h, same 365-day window; #218 - this endpoint kept a
    # week-old result and crashed on a stored "no result" once soh_pct became nullable).
    cached = (await db.execute(
        select(BatteryHealthAnalytics)
        .where(BatteryHealthAnalytics.user_vehicle_id == vehicle_id)
        .where(BatteryHealthAnalytics.method == "combined")
        .order_by(desc(BatteryHealthAnalytics.computed_at))
        .limit(1)
    )).scalar_one_or_none()

    if cached is not None and cache_is_fresh(cached, 365):
        curve_data = await _build_curve_rows(str(vehicle_id))
        return {
            "skoda_soh_pct": latest_bh.hv_battery_soh if latest_bh else None,
            "skoda_degradation_pct": latest_bh.hv_battery_degradation_pct if latest_bh else None,
            "factory_capacity_kwh": factory_kwh,
            "derived_soh_pct": float(cached.soh_pct) if cached.soh_pct is not None else None,
            "derived_capacity_kwh": float(cached.estimated_kwh) if cached.estimated_kwh else None,
            "derived_confidence": cached.confidence,
            "derived_estimated_at": cached.computed_at.isoformat(),
            "derived_sample_count": cached.sample_count,
            "derived_source": "battery_health_analytics",
            "total_soh_estimates": cached.sample_count,
            "curve": curve_data,
        }

    # ---- Live-compute fallback via v2 service ---------------------------
    # Cache empty or stale. Run all 6 methods + persist, then build legacy response.
    analytics = await compute_full_analytics(db, vehicle_id, 365)
    await persist_analytics(db, analytics)

    curve_data = await _build_curve_rows(str(vehicle_id))
    return {
        "skoda_soh_pct": latest_bh.hv_battery_soh if latest_bh else None,
        "skoda_degradation_pct": latest_bh.hv_battery_degradation_pct if latest_bh else None,
        "factory_capacity_kwh": factory_kwh,
        "derived_soh_pct": analytics.soh_pct,
        "derived_capacity_kwh": analytics.estimated_kwh,
        "derived_confidence": analytics.confidence,
        "derived_estimated_at": analytics.computed_at.isoformat(),
        "derived_sample_count": sum(m.sample_count for m in analytics.methods),
        "derived_source": "v2_live_compute",
        "total_soh_estimates": sum(m.sample_count for m in analytics.methods),
        "curve": curve_data,
    }

@router.get("/{vehicle_id}/analytics/power-usage")
async def get_power_usage(
    vehicle_id: UUID,
    db: AsyncSession = Depends(get_db),
    user: User = Depends(get_current_active_user),
    limit: int = Query(default=100, ge=1, le=10000)
):
    """Return detailed power consumption breakdown over time."""
    await get_user_vehicle(user.id, vehicle_id, db)
    
    stmt = (
        select(PowerUsage)
        .where(PowerUsage.user_vehicle_id == vehicle_id)
        .order_by(PowerUsage.captured_at.desc())
        .limit(limit)
    )
    result = await db.execute(stmt)
    records = result.scalars().all()
    
    return [
        {
            "captured_at": r.captured_at.isoformat(),
            "total_power_kw": r.total_power_kw,
            "motor_power_kw": r.motor_power_kw,
            "hvac_power_kw": r.hvac_power_kw,
            "auxiliary_power_kw": r.auxiliary_power_kw,
            "battery_heater_power_kw": r.battery_heater_power_kw,
        }
        for r in records
    ]

@router.get("/{vehicle_id}/analytics/charging-curves")
async def get_charging_curves(
    vehicle_id: UUID,
    db: AsyncSession = Depends(get_db),
    user: User = Depends(get_current_active_user),
    limit: int = Query(default=100, ge=1, le=10000)
):
    """Return charging curve points (power/voltage vs SoC)."""
    await get_user_vehicle(user.id, vehicle_id, db)
    
    stmt = (
        select(ChargingCurve)
        .where(ChargingCurve.user_vehicle_id == vehicle_id)
        .order_by(ChargingCurve.captured_at.desc())
        .limit(limit)
    )
    result = await db.execute(stmt)
    records = result.scalars().all()
    
    return [
        {
            "captured_at": r.captured_at.isoformat(),
            "soc_pct": r.soc_pct,
            "power_kw": r.power_kw,
            "voltage_v": r.voltage_v,
            "current_a": r.current_a,
            "battery_temp_celsius": r.battery_temp_celsius,
            "charger_temp_celsius": r.charger_temp_celsius,
        }
        for r in records
    ]


@router.get("/{vehicle_id}/analytics/legacy/charging-power-curve")
async def get_legacy_charging_power_curve(
    vehicle_id: UUID,
    db: AsyncSession = Depends(get_db),
    user: User = Depends(get_current_active_user),
    limit: int = Query(default=500, ge=1, le=10000)
):
    """Query 41 & 51: Real-time charging power curve."""
    await get_user_vehicle(user.id, vehicle_id, db)
    
    stmt = (
        select(ChargingPower)
        .where(ChargingPower.user_vehicle_id == vehicle_id)
        .order_by(ChargingPower.first_date.desc())
        .limit(limit)
    )
    result = await db.execute(stmt)
    records = result.scalars().all()
    
    return [
        {
            "time": r.first_date.isoformat(),
            "power": r.power
        }
        for r in records
    ]

@router.get("/{vehicle_id}/analytics/legacy/power-vs-battery-temp")
async def get_legacy_power_vs_battery_temp(
    vehicle_id: UUID,
    db: AsyncSession = Depends(get_db),
    user: User = Depends(get_current_active_user),
):
    """Query 29: Charging power Min/Avg/Max grouped by Battery Temperature."""
    await get_user_vehicle(user.id, vehicle_id, db)
    
    # We'll map it natively through a raw query-like aggregation
    stmt = (
        select(
            func.round(BatteryTemperature.battery_temperature).label("temp"),
            func.min(ChargingPower.power).label("min_p"),
            func.avg(ChargingPower.power).label("avg_p"),
            func.max(ChargingPower.power).label("max_p")
        )
        .join(ChargingPower, ChargingPower.user_vehicle_id == BatteryTemperature.user_vehicle_id)
        .where(BatteryTemperature.user_vehicle_id == vehicle_id)
        .where(BatteryTemperature.first_date == ChargingPower.first_date) # Approximation for overlapping time
        .group_by("temp")
        .order_by("temp")
    )
    
    result = await db.execute(stmt)
    rows = result.all()
    
    return [
        {
            "battery_temperature": int(row.temp) if row.temp is not None else 0,
            "min_power": round(float(row.min_p), 2) if row.min_p else 0,
            "avg_power": round(float(row.avg_p), 2) if row.avg_p else 0,
            "max_power": round(float(row.max_p), 2) if row.max_p else 0,
        }
        for row in rows
    ]

@router.get("/{vehicle_id}/analytics/legacy/errors")
async def get_legacy_weconnect_errors(
    vehicle_id: UUID,
    db: AsyncSession = Depends(get_db),
    user: User = Depends(get_current_active_user),
):
    """Query 48: Connection Errors over time."""
    await get_user_vehicle(user.id, vehicle_id, db)
    
    stmt = (
        select(WeconnectError)
        .where(WeconnectError.user_vehicle_id == vehicle_id)
        .order_by(WeconnectError.datetime.desc())
        .limit(100)
    )
    result = await db.execute(stmt)
    records = result.scalars().all()
    
    return [
        {
            "datetime": r.datetime.isoformat(),
            "error_text": r.error_text
        }
        for r in records
    ]
    
@router.get("/{vehicle_id}/analytics/legacy/climatization")
async def get_legacy_climatization(
    vehicle_id: UUID,
    db: AsyncSession = Depends(get_db),
    user: User = Depends(get_current_active_user),
):
    """Query 58: Climatization states over time."""
    await get_user_vehicle(user.id, vehicle_id, db)
    
    stmt = (
        select(ClimatizationState)
        .where(ClimatizationState.user_vehicle_id == vehicle_id)
        .order_by(ClimatizationState.first_date.desc())
        .limit(100)
    )
    result = await db.execute(stmt)
    records = result.scalars().all()
    
    return [
        {
            "time": r.first_date.isoformat(),
            "state": r.state
        }
        for r in records
    ]


@router.get("/{vehicle_id}/analytics/movement-stats")
async def get_movement_stats(
    vehicle_id: UUID,
    from_date: datetime | None = Query(default=None),
    to_date: datetime | None = Query(default=None),
    db: AsyncSession = Depends(get_db),
    user: User = Depends(get_current_active_user),
):
    """Time budget for [from_date, to_date], computed poll by poll from connection_states
    and charging_states (see app.services.time_budget).

    Not from vehicle_states: those duration bands are closed after one parked poll, so their
    sums covered 50 h of a 720 h month. Only observed activity is reported (driving, charging,
    ignition, offline); parked time and silences longer than the cap are not budgeted.
    `total_seconds` is the sum of the four buckets, `window_seconds` the period length.
    A missing bound defaults to the first poll / now.
    """
    vehicle = await get_user_vehicle(user.id, vehicle_id, db)
    first = await time_budget.first_poll_at(db, vehicle_id) if from_date is None else None
    window_from, window_to = time_budget.window_or_default(from_date, to_date, first)
    budget = await time_budget.load_time_budget(db, vehicle, window_from, window_to)
    return budget.as_dict()


@router.get("/{vehicle_id}/analytics/time-budget")
async def get_time_budget(
    vehicle_id: UUID,
    db: AsyncSession = Depends(get_db),
    user: User = Depends(get_current_active_user),
):
    """All-time time budget: the movement-stats computation over first poll -> now."""
    vehicle = await get_user_vehicle(user.id, vehicle_id, db)
    first = await time_budget.first_poll_at(db, vehicle_id)
    window_from, window_to = time_budget.window_or_default(None, None, first)
    budget = await time_budget.load_time_budget(db, vehicle, window_from, window_to)
    return budget.as_dict()

@router.get("/{vehicle_id}/analytics/charging-curve-integrals")
async def get_charging_curve_integrals(
    vehicle_id: UUID,
    from_date: datetime | None = Query(None),
    to_date: datetime | None = Query(None),
    db: AsyncSession = Depends(get_db),
    user: User = Depends(get_current_active_user),
):
    """
    Plot Charging Power (kW) over SoC (%) and calculate the "wasted time"
    (time spent charging from 80% to 100%).
    """
    vehicle = await get_user_vehicle(user.id, vehicle_id, db)
    cal = _calibration(vehicle)
    min_power_filter = cal["charger_power_kw"] * 0.5  # Exclude AC charging (half of vehicle max)

    # 1. Curve data: Average Power kW per SoC %
    # Using ChargingState for a more consistent representation across all sessions
    stmt_curve = (
        select(
            ChargingState.battery_pct.label("soc"),
            func.avg(ChargingState.charge_power_kw).label("avg_power"),
            func.max(ChargingState.charge_power_kw).label("max_power"),
            func.count(ChargingState.id).label("samples")
        )
        .where(
            ChargingState.user_vehicle_id == vehicle_id,
            ChargingState.state == "CHARGING",
            ChargingState.charge_power_kw > min_power_filter,  # Exclude slow AC charging (HC-015)
            ChargingState.battery_pct.is_not(None)
        )
    )
    if from_date:
        stmt_curve = stmt_curve.where(ChargingState.first_date >= from_date)
    if to_date:
        stmt_curve = stmt_curve.where(ChargingState.first_date <= to_date)
        
    stmt_curve = (
        stmt_curve
        .group_by(ChargingState.battery_pct)
        .order_by(ChargingState.battery_pct)
    )
    result_curve = await db.execute(stmt_curve)
    curve_data = result_curve.all()
    
    curve = [
        {
            "soc_pct": row.soc,
            "avg_power_kw": round(float(row.avg_power), 2),
            "max_power_kw": round(float(row.max_power), 2),
            "samples": row.samples
        }
        for row in curve_data
    ]

    # 2. Time wasted calculation: duration of charging >= 80%
    from sqlalchemy import case
    
    # We want average time per charging session.
    # We'll calculate the sum of duration for each category, and also count the number of distinct charging days/sessions.
    # To simplify, we sum the time, then divide by the approximate number of sessions.
    
    stmt_metrics = (
        select(
            case(
                (ChargingState.battery_pct >= 80, "wasted"),
                else_="fast"
            ).label("category"),
            func.sum(
                func.least(
                    func.greatest(0, func.extract("epoch", ChargingState.last_date - ChargingState.first_date)),
                    1800
                )
            ).label("total_seconds")
        )
        .where(
            ChargingState.user_vehicle_id == vehicle_id,
            ChargingState.state == "CHARGING"
        )
    )
    if from_date:
        stmt_metrics = stmt_metrics.where(ChargingState.first_date >= from_date)
    if to_date:
        stmt_metrics = stmt_metrics.where(ChargingState.first_date <= to_date)
        
    stmt_metrics = stmt_metrics.group_by("category")
    
    res = await db.execute(stmt_metrics)
    metrics_map = {row.category: row.total_seconds for row in res.all()}
    
    # Let's count approximate distinct charging sessions in this period
    # Grouping by date of first_date is a simple proxy for distinct sessions
    stmt_sessions = (
        select(func.count(func.distinct(func.date(ChargingState.first_date))))
        .where(
            ChargingState.user_vehicle_id == vehicle_id,
            ChargingState.state == "CHARGING"
        )
    )
    if from_date:
        stmt_sessions = stmt_sessions.where(ChargingState.first_date >= from_date)
    if to_date:
        stmt_sessions = stmt_sessions.where(ChargingState.first_date <= to_date)
        
    res_sessions = await db.execute(stmt_sessions)
    session_count = res_sessions.scalar() or 1
    if session_count < 1:
        session_count = 1
    
    wasted_seconds = metrics_map.get("wasted", 0.0) or 0.0
    fast_charge_seconds = metrics_map.get("fast", 0.0) or 0.0

    wasted_minutes = round((wasted_seconds / session_count) / 60)
    fast_charge_minutes = round((fast_charge_seconds / session_count) / 60)

    return {
        "curve": curve,
        "metrics": {
            "wasted_minutes_80_100": wasted_minutes,
            "fast_charge_minutes_0_80": fast_charge_minutes,
            "total_charging_minutes": wasted_minutes + fast_charge_minutes,
            "session_count": session_count
        }
    }

@router.get("/{vehicle_id}/analytics/advanced-overview")
async def get_advanced_analytics_overview(
    vehicle_id: UUID,
    from_date: datetime | None = Query(None, description="Window start (default: 30 days before to_date)"),
    to_date: datetime | None = Query(None, description="Window end, exclusive (default: now)"),
    db: AsyncSession = Depends(get_db),
    user: User = Depends(get_current_active_user),
):
    """
    Period KPI panel for the vehicle page ("Advanced Analytics, last 30 days").

    Every figure is computed for [from_date, to_date) only. A figure that cannot be computed is
    null and the `notes` list says why; there are no fallback constants (no default efficiency,
    electricity or petrol price). Reference prices come from country_economics / fuel_prices only
    when a row exists. The legacy keys (efficiency, trip_types, phantom_drain, energy_prices) are
    kept, now nullable; the new `kpis` block carries the per-window figures with their sample
    counts and the cost basis.
    """
    vehicle = await get_user_vehicle(user.id, vehicle_id, db)

    now = datetime.now(timezone.utc)
    to_dt = to_date or now
    if to_dt.tzinfo is None:
        to_dt = to_dt.replace(tzinfo=timezone.utc)
    from_dt = from_date or (to_dt - timedelta(days=30))
    if from_dt.tzinfo is None:
        from_dt = from_dt.replace(tzinfo=timezone.utc)
    if from_dt >= to_dt:
        raise HTTPException(status_code=400, detail="from_date must be before to_date")
    window = {"vid": str(vehicle_id), "from_dt": from_dt, "to_dt": to_dt}
    notes: list[str] = []

    # 1. Trips in the window.
    # The consumption columns are DISTANCE-WEIGHTED, i.e. SUM(kwh_consumed) / SUM(distance_km) * 100
    # over the window's trips — NOT an average of per-trip ratios. This is the physically correct
    # "average kWh/100 km"; the naive AVG(kwh/dist*100) over-weights short low-SoC-delta trips and
    # inflates the figure (~29 vs the correct ~24 on real data). Same maths and the same row filter
    # (distance_km > 0 AND kwh_consumed > 0) as v_advanced_trip_stats from migration 93b2a201b1a4
    # (fix_advanced_trip_stats_math), plus the date filter the view cannot take. Do not "simplify"
    # this back to AVG().
    # A trip without distance (the car woke or sat with the ignition on, never moved) is not a trip
    # here: it is neither counted nor timed (owner's decision; the rows stay for the ignition state).
    trip_sql = text("""
        SELECT
            COUNT(*)        FILTER (WHERE distance_km > 0)                      AS trips,
            SUM(distance_km) FILTER (WHERE distance_km > 0)                     AS distance_km,
            COUNT(*)        FILTER (WHERE distance_km > 0 AND end_date IS NOT NULL) AS trips_with_time,
            SUM(EXTRACT(EPOCH FROM (end_date - start_date)))
                            FILTER (WHERE distance_km > 0 AND end_date IS NOT NULL) AS driving_seconds,
            COUNT(*)         FILTER (WHERE distance_km > 0 AND kwh_consumed > 0) AS eff_trips,
            SUM(distance_km) FILTER (WHERE distance_km > 0 AND kwh_consumed > 0) AS eff_km,
            SUM(kwh_consumed) FILTER (WHERE distance_km > 0 AND kwh_consumed > 0) AS eff_kwh,
            COUNT(*)         FILTER (WHERE distance_km > 0 AND kwh_consumed > 0 AND avg_temp_celsius < :cold_max) AS cold_trips,
            SUM(distance_km) FILTER (WHERE distance_km > 0 AND kwh_consumed > 0 AND avg_temp_celsius < :cold_max) AS cold_km,
            SUM(kwh_consumed) FILTER (WHERE distance_km > 0 AND kwh_consumed > 0 AND avg_temp_celsius < :cold_max) AS cold_kwh,
            COUNT(*)         FILTER (WHERE distance_km > 0 AND kwh_consumed > 0 AND avg_temp_celsius > :warm_min) AS warm_trips,
            SUM(distance_km) FILTER (WHERE distance_km > 0 AND kwh_consumed > 0 AND avg_temp_celsius > :warm_min) AS warm_km,
            SUM(kwh_consumed) FILTER (WHERE distance_km > 0 AND kwh_consumed > 0 AND avg_temp_celsius > :warm_min) AS warm_kwh,
            COUNT(*) FILTER (WHERE distance_km > 0 AND kwh_consumed > 0 AND distance_km < 15)                      AS short_trips,
            COUNT(*) FILTER (WHERE distance_km > 0 AND kwh_consumed > 0 AND distance_km >= 15 AND distance_km < 80) AS medium_trips,
            COUNT(*) FILTER (WHERE distance_km > 0 AND kwh_consumed > 0 AND distance_km >= 80)                     AS long_trips
        FROM trips
        WHERE user_vehicle_id = :vid AND start_date >= :from_dt AND start_date < :to_dt
    """)
    t = (await db.execute(trip_sql, {
        **window,
        "cold_max": kpi_overview.COLD_MAX_CELSIUS,
        "warm_min": kpi_overview.WARM_MIN_CELSIUS,
    })).mappings().one()

    def _f(v) -> float | None:
        return float(v) if v is not None else None

    trips_n = int(t["trips"] or 0)
    distance_km = _f(t["distance_km"])
    driving_hours = _f(t["driving_seconds"])
    driving_hours = driving_hours / 3600.0 if driving_hours is not None else None
    eff_trips = int(t["eff_trips"] or 0)
    energy_used_kwh = _f(t["eff_kwh"]) if eff_trips > 0 else None
    avg_eff = kpi_overview.weighted_consumption(_f(t["eff_kwh"]), _f(t["eff_km"]))
    cold_eff = kpi_overview.weighted_consumption(_f(t["cold_kwh"]), _f(t["cold_km"]))
    warm_eff = kpi_overview.weighted_consumption(_f(t["warm_kwh"]), _f(t["warm_km"]))
    cold_penalty = kpi_overview.cold_penalty_pct(cold_eff, warm_eff)

    if trips_n == 0:
        notes.append("no trips in the period")
    else:
        if eff_trips == 0:
            notes.append("no trips with an energy figure: consumption and energy used are unknown")
        elif eff_trips < trips_n:
            notes.append(f"consumption is based on {eff_trips} of {trips_n} trips (energy unknown for the rest)")
        if cold_eff is None:
            notes.append(f"no trips with temperature below {kpi_overview.COLD_MAX_CELSIUS:g} °C")
        if warm_eff is None:
            notes.append(f"no trips with temperature above {kpi_overview.WARM_MIN_CELSIUS:g} °C")

    # 2. Charging sessions in the window, and the user's own €/kWh from every session they priced.
    # A session still in progress has no energy figure yet: it is not counted (it made the cost
    # cards flip to "no data" while the car was charging), only mentioned in the notes.
    sess_rows = (await db.execute(text("""
        SELECT energy_kwh, actual_cost_eur, (session_end IS NULL) AS in_progress
        FROM charging_sessions
        WHERE user_vehicle_id = :vid AND session_start >= :from_dt AND session_start < :to_dt
    """), window)).all()
    sessions_in_progress = sum(1 for r in sess_rows if r[2])
    sessions = [kpi_overview.SessionCost(energy_kwh=_f(r[0]), actual_cost_eur=_f(r[1])) for r in sess_rows if not r[2]]
    sessions_n = len(sessions)
    if sessions_in_progress:
        notes.append(f"{sessions_in_progress} charging session{'s' if sessions_in_progress > 1 else ''} still in progress, not included")
    sessions_with_energy = [s.energy_kwh for s in sessions if s.energy_kwh is not None and s.energy_kwh > 0]
    energy_charged_kwh = sum(sessions_with_energy) if sessions_with_energy else None

    priced = (await db.execute(text("""
        SELECT SUM(actual_cost_eur), SUM(energy_kwh), COUNT(*)
        FROM charging_sessions
        WHERE user_vehicle_id = :vid AND actual_cost_eur IS NOT NULL AND energy_kwh > 0
    """), {"vid": str(vehicle_id)})).one()
    user_avg_price = kpi_overview.user_average_price(_f(priced[0]), _f(priced[1]))
    user_priced_sessions = int(priced[2] or 0)

    # 3. Reference prices: only when a row exists for the vehicle's country.
    from app.models.fuel_price import CountryEconomics, FuelPrice

    # No country on the vehicle means no reference prices: another country's rates would be an
    # invented value (review of PR #259), so every figure derived from them stays null.
    country_code = vehicle.country_code or None
    elec_price = petrol_price = None
    if country_code is None:
        notes.append("no country set for the vehicle: no reference prices")
    else:
        eco = (await db.execute(
            select(CountryEconomics)
            .where(CountryEconomics.country_code == country_code)
            .order_by(CountryEconomics.date.desc())
            .limit(1)
        )).scalar_one_or_none()
        elec_price = _f(eco.electricity_price_kwh_eur) if eco is not None else None
        fuel = (await db.execute(
            select(FuelPrice)
            .where(FuelPrice.country_code == country_code)
            .where(FuelPrice.fuel_type == "Euro95")
            .order_by(FuelPrice.week_date.desc())
            .limit(1)
        )).scalar_one_or_none()
        petrol_price = _f(fuel.price_eur_liter) if fuel is not None else None
        if elec_price is None:
            notes.append(f"no electricity reference price on file for {country_code}")
        if petrol_price is None:
            notes.append(f"no petrol (Euro95) reference price on file for {country_code}")

    # 4. Charging cost for the window and cost per 100 km: the sum over the sessions that could be
    # priced, with the ones left out named (the card says "11 of 12 sessions").
    cost = kpi_overview.estimate_charging_cost(sessions, user_avg_price, elec_price)
    if sessions_n == 0 and not sessions_in_progress:
        notes.append("no charging sessions in the period")
    else:
        if cost.sessions_without_energy:
            notes.append(f"{cost.sessions_without_energy} of {sessions_n} charging sessions have no energy figure and are not in the cost")
        if cost.unpriced_sessions:
            notes.append(
                f"{cost.unpriced_sessions} charging session(s) ({cost.unpriced_kwh:.1f} kWh) cannot be priced: "
                "no priced sessions and no electricity reference price"
            )
    cost_100 = kpi_overview.cost_per_100km(cost.total_eur, distance_km)

    # 5. Phantom drain from the window's parked gaps (has_data respected, never a number without it).
    drain = await vampire_drain_for_vehicle(db, vehicle_id, from_date=from_dt, to_date=to_dt)
    if not drain.has_data:
        notes.append("phantom drain needs still parks of 1-72 h with SoC at both trip ends; none in the period")

    # 6. ICE equivalent: the comparison car from the vehicle's calibration, or the app default
    # (8.0 L/100 km, app/constants/calibration.py) when none is stored, the same resolution the
    # ICE TCO page uses; the payload says which one it was.
    from app.constants.calibration import effective_vehicle_calibration
    ice_l = _f(effective_vehicle_calibration(vehicle)["ice_l_per_100km"])
    ice_source = "vehicle" if vehicle.ice_l_per_100km is not None else "app_default"
    ice_cost = kpi_overview.ice_equivalent_cost(distance_km, ice_l, petrol_price)

    # 7. Battery SoC range seen in the window (trip ends, session ends, charging polls).
    soc = (await db.execute(text("""
        SELECT MIN(v), MAX(v), COUNT(v) FROM (
            SELECT start_soc AS v FROM trips WHERE user_vehicle_id = :vid AND start_date >= :from_dt AND start_date < :to_dt
            UNION ALL
            SELECT end_soc FROM trips WHERE user_vehicle_id = :vid AND start_date >= :from_dt AND start_date < :to_dt
            UNION ALL
            SELECT start_level FROM charging_sessions WHERE user_vehicle_id = :vid AND session_start >= :from_dt AND session_start < :to_dt
            UNION ALL
            SELECT end_level FROM charging_sessions WHERE user_vehicle_id = :vid AND session_start >= :from_dt AND session_start < :to_dt
            UNION ALL
            SELECT battery_pct FROM charging_states WHERE user_vehicle_id = :vid AND first_date >= :from_dt AND first_date < :to_dt
        ) s WHERE v IS NOT NULL
    """), window)).one()
    soc_samples = int(soc[2] or 0)
    if soc_samples == 0:
        notes.append("no state-of-charge readings in the period")

    # 8. Data coverage: share of the window with polls, a gap over 1 h is not covered.
    polls = [r[0] for r in (await db.execute(text("""
        SELECT captured_at FROM connection_states
        WHERE user_vehicle_id = :vid AND captured_at >= :from_dt AND captured_at <= :to_dt
        ORDER BY captured_at
    """), window)).all()]
    coverage = kpi_overview.data_coverage_pct(polls, from_dt, to_dt, max_gap_hours=1.0)
    if coverage is None:
        notes.append("no polls in the period: data coverage unknown")

    def _r(v: float | None, places: int = 1) -> float | None:
        return round(v, places) if v is not None else None

    eff_total = eff_trips
    return {
        "period": {
            "from": from_dt.isoformat(),
            "to": to_dt.isoformat(),
            "days": round((to_dt - from_dt).total_seconds() / 86400.0, 1),
        },
        "notes": notes,
        "kpis": {
            "distance_km": {"value": _r(distance_km), "trips": trips_n},
            "trips": {"value": trips_n},
            "driving_hours": {"value": _r(driving_hours), "trips": int(t["trips_with_time"] or 0)},
            "energy_used_kwh": {"value": _r(energy_used_kwh), "trips": eff_trips},
            "consumption_kwh_100km": {"value": _r(avg_eff), "trips": eff_trips, "distance_km": _r(_f(t["eff_km"]))},
            "charging_sessions": {"value": sessions_n, "in_progress": sessions_in_progress},
            "energy_charged_kwh": {"value": _r(energy_charged_kwh), "sessions": len(sessions_with_energy)},
            "charging_cost_eur": {
                "value": _r(cost.total_eur, 2),
                "cost_basis": {
                    "priced_sessions": cost.priced_sessions,
                    "priced_kwh": _r(cost.priced_kwh),
                    "priced_eur": _r(cost.priced_eur, 2),
                    "estimated_sessions": cost.estimated_sessions,
                    "estimated_kwh": _r(cost.estimated_kwh),
                    "estimated_eur": _r(cost.estimated_eur, 2),
                    "estimate_basis": cost.estimate_basis,
                    "estimate_rate_eur_kwh": _r(cost.estimate_rate_eur_kwh, 4),
                    "unpriced_sessions": cost.unpriced_sessions,
                    "unpriced_kwh": _r(cost.unpriced_kwh),
                    "sessions_without_energy": cost.sessions_without_energy,
                },
            },
            "cost_per_100km_eur": {"value": _r(cost_100, 2), "distance_km": _r(distance_km)},
            "phantom_drain_pct_per_day": {
                "value": _r(drain.avg_drain_pct_per_day, 2) if drain.has_data else None,
                "samples": drain.sample_count,
                "parked_hours": drain.parked_hours if drain.has_data else None,
            },
            "ice_equivalent_cost_eur": {
                "value": _r(ice_cost, 2),
                "ice_l_per_100km": ice_l,
                "ice_source": ice_source,
                "petrol_eur_l": _r(petrol_price, 3),
                "distance_km": _r(distance_km),
            },
            "soc_range_pct": {
                "min": _f(soc[0]) if soc_samples else None,
                "max": _f(soc[1]) if soc_samples else None,
                "samples": soc_samples,
            },
            "data_coverage_pct": {"value": _r(coverage), "polls": len(polls), "max_gap_hours": 1.0},
        },
        # Legacy keys (nullable now; nothing is invented).
        "efficiency": {
            # Distance-weighted consumption (total kWh / total km * 100); see trip_sql note above.
            "avg_kwh_100km": _r(avg_eff),
            "cold_penalty_pct": _r(cold_penalty),
            "cold_eff_kwh_100km": _r(cold_eff),
            "warm_eff_kwh_100km": _r(warm_eff),
            "cold_trips": int(t["cold_trips"] or 0),
            "warm_trips": int(t["warm_trips"] or 0),
        },
        "trip_types": {
            "short_pct": _r(kpi_overview.share_pct(int(t["short_trips"] or 0), eff_total)),
            "medium_pct": _r(kpi_overview.share_pct(int(t["medium_trips"] or 0), eff_total)),
            "long_pct": _r(kpi_overview.share_pct(int(t["long_trips"] or 0), eff_total)),
            "trips": eff_total,
        },
        "phantom_drain": {
            "pct_per_day": _r(drain.avg_drain_pct_per_day, 2) if drain.has_data else None,
            "sample_count": drain.sample_count,
            "has_data": drain.has_data,
        },
        "energy_prices": {
            "country_code": country_code,
            "electricity_eur_kwh": elec_price,
            "petrol_eur_l": petrol_price,
            "user_avg_electricity_eur_kwh": _r(user_avg_price, 4),
            "user_priced_sessions": user_priced_sessions,
        },
    }


@router.get("/{vehicle_id}/analytics/hvac-isolation")
async def get_hvac_isolation(
    vehicle_id: UUID,
    from_date: datetime | None = Query(None),
    to_date: datetime | None = Query(None),
    db: AsyncSession = Depends(get_db),
    user: User = Depends(get_current_active_user),
):
    """
    Analyzes trips with similar speeds to isolate the kWh cost of heating/cooling.
    Uses per-vehicle speed and temperature thresholds from calibration.
    """
    vehicle = await get_user_vehicle(user.id, vehicle_id, db)
    cal = _calibration(vehicle)
    city_thresh = cal["speed_city_threshold_kmh"]
    hw_thresh = cal["speed_highway_threshold_kmh"]
    cold_max = cal["temp_cold_max_celsius"]
    opt_min = cal["temp_optimal_min_celsius"]
    opt_max = cal["temp_optimal_max_celsius"]
    
    stmt = select(
        Trip.distance_km,
        Trip.kwh_consumed,
        Trip.avg_temp_celsius,
        Trip.start_date,
        Trip.end_date
    ).where(
        Trip.user_vehicle_id == vehicle_id,
        Trip.distance_km > 2,
        Trip.kwh_consumed.is_not(None),
        Trip.kwh_consumed > 0,
        Trip.avg_temp_celsius.is_not(None),
        Trip.end_date.is_not(None)
    )

    if from_date:
        stmt = stmt.where(Trip.start_date >= from_date)
    if to_date:
        stmt = stmt.where(Trip.start_date <= to_date)
        
    res = await db.execute(stmt)
    rows = res.fetchall()
    
    buckets = {
        "city": {"cold": [], "optimal": []},
        "mixed": {"cold": [], "optimal": []},
        "highway": {"cold": [], "optimal": []}
    }
    
    for r in rows:
        dist = r.distance_km
        kwh = r.kwh_consumed
        temp = r.avg_temp_celsius
        duration_h = (r.end_date - r.start_date).total_seconds() / 3600.0
        
        if duration_h < 0.001 or dist <= 0:
            continue
            
        speed = dist / duration_h
        eff = (kwh / dist) * 100.0
        
        s_cat = "mixed"
        if speed < city_thresh:
            s_cat = "city"
        elif speed > hw_thresh:
            s_cat = "highway"

        t_cat = None
        if temp <= cold_max:
            t_cat = "cold"
        elif opt_min <= temp <= opt_max:
            t_cat = "optimal"
            
        if t_cat:
            buckets[s_cat][t_cat].append(eff)
            
    results = []
    for s_cat, t_data in buckets.items():
        cold_list = t_data["cold"]
        opt_list = t_data["optimal"]
        
        if len(cold_list) > 0 and len(opt_list) > 0:
            avg_cold = sum(cold_list) / len(cold_list)
            avg_opt = sum(opt_list) / len(opt_list)
            
            diff = max(0, avg_cold - avg_opt)
            
            results.append({
                "speed_profile": s_cat,
                "avg_speed_desc": f"0-{city_thresh:.0f} km/h" if s_cat == "city" else f"{city_thresh:.0f}-{hw_thresh:.0f} km/h" if s_cat == "mixed" else "90+ km/h",
                "cold_trips": len(cold_list),
                "optimal_trips": len(opt_list),
                "optimal_kwh_100km": round(avg_opt, 1),
                "cold_kwh_100km": round(avg_cold, 1),
                "hvac_cost_kwh_100km": round(diff, 1) if diff > 0 else 0,
                "message": f"Heating costs ~{round(diff, 1) if diff > 0 else 0} kWh/100km at ≤5°C for {s_cat} driving."
            })
            
    # Build a diagnostic summary explaining why no metrics were calculable
    total_cold = sum(len(t_data["cold"]) for t_data in buckets.values())
    total_opt = sum(len(t_data["optimal"]) for t_data in buckets.values())

    if results:
        summary = f"Compared cold (≤{cold_max}°C) vs optimal ({opt_min}-{opt_max}°C) trips across {len(results)} speed profiles."
    elif total_cold == 0 and total_opt == 0:
        summary = f"No qualifying trips in the selected period. Need both cold (≤{cold_max}°C) and optimal ({opt_min}-{opt_max}°C) trips at similar speeds."
    elif total_cold == 0:
        summary = f"Found {total_opt} optimal trips but no cold trips (≤{cold_max}°C) in the selected period."
    elif total_opt == 0:
        summary = f"Found {total_cold} cold trips but no optimal trips ({opt_min}-{opt_max}°C) in the selected period."
    else:
        summary = f"No speed profile had enough cold and optimal samples together. Cold: {total_cold}, Optimal: {total_opt}."

    return {
        "metrics": results,
        "summary": summary
    }


# =============================================================================
# TASK 2: HVAC / Auxiliary Power Isolation (temperature band group)
# =============================================================================
@router.get("/{vehicle_id}/analytics/hvac-cost")
async def get_hvac_cost(
    vehicle_id: UUID,
    db: AsyncSession = Depends(get_db),
    user: User = Depends(get_current_active_user),
    limit: int = Query(default=100, ge=1, le=10000),
    offset: int = Query(default=0, ge=0),
):
    """
    Groups trips into temperature bands and compares cold vs warm trips at similar
    avg speeds to isolate HVAC/auxiliary power cost.
    Bands: < -10°C, -10 to 0°C, 0-10°C, 10-20°C, > 20°C.
    Output: "Heating costs you ~X.X kWh/100km at -5°C"
    """
    vehicle = await get_user_vehicle(user.id, vehicle_id, db)
    cal = _calibration(vehicle)
    city_thresh = cal["speed_city_threshold_kmh"]
    hw_thresh = cal["speed_highway_threshold_kmh"]

    # Temperature band edges
    TEMP_BANDS = [
        ("<-10°C",       -999,  -10),
        ("-10-0°C",      -10,    0),
        ("0-10°C",         0,   10),
        ("10-20°C",      10,   20),
        (">20°C",         20,  999),
    ]

    stmt = select(
        Trip.distance_km,
        Trip.kwh_consumed,
        Trip.avg_temp_celsius,
        Trip.start_date,
        Trip.end_date,
    ).where(
        Trip.user_vehicle_id == vehicle_id,
        Trip.distance_km > 2,
        Trip.kwh_consumed.is_not(None),
        Trip.kwh_consumed > 0,
        Trip.avg_temp_celsius.is_not(None),
        Trip.end_date.is_not(None),
    ).order_by(Trip.start_date.desc()).limit(limit).offset(offset)
    res = await db.execute(stmt)
    rows = res.fetchall()

    # bucket[band_label][speed_cat] = list of efficiencies
    bucket: dict[str, dict[str, list[float]]] = {
        b[0]: {"city": [], "mixed": [], "highway": []}
        for b in TEMP_BANDS
    }

    for r in rows:
        dist = r.distance_km or 0
        kwh = r.kwh_consumed or 0
        temp = r.avg_temp_celsius or 0
        duration_h = (r.end_date - r.start_date).total_seconds() / 3600.0
        if duration_h < 0.001 or dist <= 0:
            continue

        speed = dist / duration_h
        eff = (kwh / dist) * 100.0

        s_cat = "mixed"
        if speed < city_thresh:
            s_cat = "city"
        elif speed > hw_thresh:
            s_cat = "highway"


        for band_label, lo, hi in TEMP_BANDS:
            if lo < temp <= hi or (lo == -999 and temp <= hi) or (hi == 999 and temp > lo):
                bucket[band_label][s_cat].append(eff)
                break

    # Pick reference band = 10-20°C or 0-10°C as "no HVAC needed"
    # Track which band(s) actually contributed data
    reference_bands = ["10-20°C", "0-10°C"]
    reference_effs: list[float] = []
    active_reference_band: str | None = None
    for rb in reference_bands:
        for sc in ["city", "mixed", "highway"]:
            effs = bucket[rb][sc]
            if effs:
                reference_effs.extend(effs)
                if active_reference_band is None:
                    active_reference_band = rb
    ref_avg = (sum(reference_effs) / len(reference_effs)) if reference_effs else None
    reference_band_label = f"{active_reference_band} (no HVAC needed baseline)" if active_reference_band else "10-20°C (no HVAC needed baseline)"


    results: list[dict] = []
    cold_ref_temp = -5.0  # representative cold temperature

    for band_label, lo, hi in TEMP_BANDS:
        band_data = bucket[band_label]
        # Use city+mixed combined as representative
        all_effs: list[float] = band_data["city"] + band_data["mixed"]
        if not all_effs:
            continue

        band_avg = sum(all_effs) / len(all_effs)
        count = len(all_effs)
        diff = 0.0
        if ref_avg is not None:
            diff = max(0, band_avg - ref_avg)


        results.append({
            "band": band_label,
            # <10°C: use midpoint. >20°C: open-ended, use practical cabin temp (25°C)
            "representative_temp_celsius": cold_ref_temp if lo < 0 else (25 if hi == 999 else (lo + hi) / 2),
            "avg_kwh_100km": round(band_avg, 1),
            "reference_kwh_100km": round(ref_avg, 1) if ref_avg else None,
            "hvac_cost_kwh_100km": round(diff, 1) if diff > 0 else 0,
            "trip_count": count,
            "message": f"Heating costs you ~{round(diff, 1) if diff > 0 else 0} kWh/100km at {band_label.lower()}",
        })


    return {
        "metrics": results,
        "reference_band": reference_band_label,
        "reference_kwh_100km": round(ref_avg, 1) if ref_avg else None,
        "summary": f"HVAC cost: ~{round(results[0]['hvac_cost_kwh_100km'], 1) if results else 0} kWh/100km at {results[0]['band']}" if results else "Not enough data to compute HVAC cost.",
    }


# =============================================================================
# Climate Penalty Breakdown — separates heating and cooling penalties
# =============================================================================
@router.get("/{vehicle_id}/analytics/climate-penalty")
async def get_climate_penalty(
    vehicle_id: UUID,
    from_date: datetime | None = Query(None),
    to_date: datetime | None = Query(None),
    db: AsyncSession = Depends(get_db),
    user: User = Depends(get_current_active_user),
):
    """
    Per-vehicle heating and cooling penalty (kWh/100km above the OFF baseline).

    Uses v_climate_penalty_breakdown: each trip is attributed to its dominant
    HVAC state (HEATING / COOLING / OFF) during the trip, then bucketed by
    outside temperature.

    Returns:
        heating_penalty_kwh_100km, cooling_penalty_kwh_100km
        baseline (OFF) avg kWh/100km
        per-temperature breakdown for chart rendering
        sample counts per state
    """
    await get_user_vehicle(user.id, vehicle_id, db)

    # Same maths as v_climate_penalty_breakdown (migration b2c3d4e5f6a8), inlined so the period
    # filter applies: the view has no date column and the page passed from/to that were ignored
    # (the Dec 9-16 page analysed all 590 trips). Trips are filtered by start_date; the end is
    # inclusive because the Statistics shell sends endOfDay() (23:59:59.999) for the last day.
    window_sql = ""
    params: dict = {"vid": str(vehicle_id)}
    if from_date is not None:
        window_sql += " AND t.start_date >= :from_dt"
        params["from_dt"] = from_date
    if to_date is not None:
        window_sql += " AND t.start_date <= :to_dt"
        params["to_dt"] = to_date
    breakdown_rows = (await db.execute(text(f"""
        WITH trip_state_count AS (
            SELECT t.id AS trip_id, t.kwh_consumed, t.distance_km, t.avg_temp_celsius, acs.state, count(*) AS samples
              FROM trips t
              JOIN air_conditioning_states acs
                ON acs.user_vehicle_id = t.user_vehicle_id
               AND acs.captured_at >= t.start_date
               AND acs.captured_at <= COALESCE(t.end_date, t.start_date + interval '4 hours')
               AND acs.state IN ('HEATING', 'COOLING', 'OFF')
             WHERE t.user_vehicle_id = :vid
               AND t.distance_km > 2 AND t.kwh_consumed > 0 AND t.avg_temp_celsius IS NOT NULL{window_sql}
             GROUP BY t.id, t.kwh_consumed, t.distance_km, t.avg_temp_celsius, acs.state
        ), dominant_state AS (
            SELECT DISTINCT ON (trip_id) trip_id, kwh_consumed, distance_km, avg_temp_celsius, state AS hvac_state
              FROM trip_state_count
             ORDER BY trip_id, samples DESC, state
        )
        SELECT round(avg_temp_celsius::numeric) AS temperature, hvac_state, count(*) AS trip_count,
               round(avg(kwh_consumed / NULLIF(distance_km, 0) * 100.0)::numeric, 2) AS avg_consumption_kwh_100km
          FROM dominant_state
         GROUP BY 1, 2
         ORDER BY 1, 2
    """), params)).fetchall()

    # Per-state averages across all temperatures (weighted by trip count)
    state_totals: dict[str, dict] = {
        "HEATING": {"sum_consumption": 0.0, "trips": 0},
        "COOLING": {"sum_consumption": 0.0, "trips": 0},
        "OFF":     {"sum_consumption": 0.0, "trips": 0},
    }
    for r in breakdown_rows:
        s = r.hvac_state
        if s in state_totals:
            state_totals[s]["sum_consumption"] += float(r.avg_consumption_kwh_100km or 0) * (r.trip_count or 0)
            state_totals[s]["trips"] += r.trip_count or 0

    def avg_kwh(state: str) -> float | None:
        d = state_totals[state]
        return round(d["sum_consumption"] / d["trips"], 2) if d["trips"] > 0 else None

    baseline = avg_kwh("OFF")
    heating_avg = avg_kwh("HEATING")
    cooling_avg = avg_kwh("COOLING")

    heating_penalty = round(heating_avg - baseline, 2) if (heating_avg is not None and baseline is not None) else None
    cooling_penalty = round(cooling_avg - baseline, 2) if (cooling_avg is not None and baseline is not None) else None

    # Min sample threshold: a state with too few trips is unreliable
    MIN_TRIPS = 3
    heating_reliable = state_totals["HEATING"]["trips"] >= MIN_TRIPS
    cooling_reliable = state_totals["COOLING"]["trips"] >= MIN_TRIPS

    # Per-temperature shape for chart
    by_temp: dict[int, dict] = {}
    for r in breakdown_rows:
        t = int(r.temperature)
        if t not in by_temp:
            by_temp[t] = {"temperature": t, "states": {}}
        by_temp[t]["states"][r.hvac_state] = {
            "avg_kwh_100km": float(r.avg_consumption_kwh_100km) if r.avg_consumption_kwh_100km is not None else None,
            "trip_count": int(r.trip_count),
        }

    # Build summary message
    parts = []
    if heating_reliable and heating_penalty and heating_penalty > 0:
        parts.append(f"Heating costs you ~{heating_penalty:.1f} kWh/100km")
    if cooling_reliable and cooling_penalty and cooling_penalty > 0:
        parts.append(f"Cooling costs you ~{cooling_penalty:.1f} kWh/100km")
    if parts:
        summary = ". ".join(parts) + "."
    elif not heating_reliable and not cooling_reliable:
        summary = f"Not enough HVAC-active trips yet (need ≥{MIN_TRIPS} per state). More data needed as climate control is used."
    else:
        summary = "No measurable climate penalty detected for this vehicle in the selected period."

    return {
        "vehicle_id": str(vehicle_id),
        "baseline_kwh_100km": baseline,
        "heating_avg_kwh_100km": heating_avg,
        "cooling_avg_kwh_100km": cooling_avg,
        "heating_penalty_kwh_100km": heating_penalty if heating_reliable else None,
        "cooling_penalty_kwh_100km": cooling_penalty if cooling_reliable else None,
        "trips_heating": state_totals["HEATING"]["trips"],
        "trips_cooling": state_totals["COOLING"]["trips"],
        "trips_off": state_totals["OFF"]["trips"],
        "min_trips_threshold": MIN_TRIPS,
        "by_temperature": sorted(by_temp.values(), key=lambda x: x["temperature"]),
        "summary": summary,
    }


# =============================================================================
# TASK 1: Charging Curve Integrals (v2 using charging_curves table)
# =============================================================================
@router.get("/{vehicle_id}/analytics/charging-curve-integrals-v2")
async def get_charging_curve_integrals_v2(
    vehicle_id: UUID,
    session_id: int | None = Query(None, description="Filter by specific charging session ID"),
    from_date: datetime | None = Query(None),
    to_date: datetime | None = Query(None),
    db: AsyncSession = Depends(get_db),
    user: User = Depends(get_current_active_user),
):
    """
    Plot Charging Power (kW) over SoC (%) and calculate the 'wasted time'
    (time spent charging from 80% to 100%). Uses charging_curves table.
    Optionally filter by specific charging session via session_id.
    """
    await get_user_vehicle(user.id, vehicle_id, db)

    # Build base filter conditions
    base_where = [
        ChargingCurve.user_vehicle_id == vehicle_id,
        ChargingCurve.power_kw.is_not(None),
        ChargingCurve.soc_pct.is_not(None),
    ]
    if session_id is not None:
        base_where.append(ChargingCurve.session_id == session_id)

    # Curve data: Average Power kW per SoC %
    stmt_curve = (
        select(
            ChargingCurve.soc_pct.label("soc"),
            func.avg(ChargingCurve.power_kw).label("avg_power"),
            func.max(ChargingCurve.power_kw).label("max_power"),
            func.count(ChargingCurve.id).label("samples")
        )
        .where(*base_where)
        .group_by(ChargingCurve.soc_pct)
        .order_by(ChargingCurve.soc_pct)
    )
    if from_date:
        stmt_curve = stmt_curve.where(ChargingCurve.captured_at >= from_date)
    if to_date:
        stmt_curve = stmt_curve.where(ChargingCurve.captured_at <= to_date)

    result_curve = await db.execute(stmt_curve)
    curve_data = result_curve.all()

    curve = [
        {
            "soc_pct": round(float(row.soc), 1) if row.soc else 0,
            "avg_power_kw": round(float(row.avg_power), 2) if row.avg_power else 0,
            "max_power_kw": round(float(row.max_power), 2) if row.max_power else 0,
            "samples": row.samples
        }
        for row in curve_data
    ]

    # -------------------------------------------------------------------------
    # PER-SESSION integration (BUG H2 fix)
    #
    # Previously this endpoint grouped ALL curves by SoC bracket with no
    # per-session grouping, so total_minutes / wasted_pct spanned the entire
    # ~102-day curve history (~146k minutes) and were meaningless, energy was
    # estimated as avg_p * count / 12 (assumes contiguous 5-min samples), and
    # the bracket→label mapping was off-by-one.
    #
    # Fix: pull ordered samples PER charging_session (session_id), integrate
    # energy and time with ACTUAL inter-sample deltas (trapezoidal), then
    # aggregate across sessions. Curves with NULL session_id have no parent
    # session and are excluded from the per-session metrics.
    #
    # Bracket mapping is by floor(soc/20): 0→0-20, 1→20-40, 2→40-60, 3→60-80,
    # 4→80-100. The "wasted" region is SoC >= 80 (bracket 4).
    # -------------------------------------------------------------------------
    stmt_samples = (
        select(
            ChargingCurve.session_id.label("session_id"),
            ChargingCurve.captured_at.label("captured_at"),
            ChargingCurve.soc_pct.label("soc"),
            ChargingCurve.power_kw.label("power"),
        )
        .where(*base_where, ChargingCurve.session_id.is_not(None))
        .order_by(ChargingCurve.session_id, ChargingCurve.captured_at)
    )
    if from_date:
        stmt_samples = stmt_samples.where(ChargingCurve.captured_at >= from_date)
    if to_date:
        stmt_samples = stmt_samples.where(ChargingCurve.captured_at <= to_date)

    res_samples = await db.execute(stmt_samples)
    sample_rows = res_samples.all()

    # Group ordered samples by session.
    sessions: dict[int, list] = {}
    for r in sample_rows:
        sessions.setdefault(r.session_id, []).append(r)

    # Bracket definitions keyed by floor(soc/20). Labels now match the actual
    # SoC range covered by each bracket.
    bracket_defs = [
        {"label": "0-20%", "key": 0.0, "energy_kwh": 0.0, "minutes": 0, "samples": 0},
        {"label": "20-40%", "key": 1.0, "energy_kwh": 0.0, "minutes": 0, "samples": 0},
        {"label": "40-60%", "key": 2.0, "energy_kwh": 0.0, "minutes": 0, "samples": 0},
        {"label": "60-80%", "key": 3.0, "energy_kwh": 0.0, "minutes": 0, "samples": 0},
        {"label": "80-100%", "key": 4.0, "energy_kwh": 0.0, "minutes": 0, "samples": 0},
    ]
    bracket_by_key = {bd["key"]: bd for bd in bracket_defs}

    def _bracket_key(soc: float) -> float:
        # floor(soc/20), clamped to 0..4 (SoC of exactly 100 → bracket 5 → 4).
        return float(min(4, max(0, int(soc // 20))))

    def _norm(ts):
        # captured_at is timestamptz; keep tz-aware for safe subtraction.
        return ts

    # Per-session accumulators for aggregation across sessions.
    session_total_minutes: list[float] = []
    session_wasted_minutes: list[float] = []
    session_wasted_pct: list[float] = []
    total_energy_kwh = 0.0

    for sid, rows in sessions.items():
        if not rows:
            continue
        # Count samples per bracket (independent of contiguity).
        for r in rows:
            bd = bracket_by_key.get(_bracket_key(float(r.soc)))
            if bd is not None:
                bd["samples"] += 1

        sess_total_min = 0.0
        sess_wasted_min = 0.0
        # Trapezoidal integration over ACTUAL consecutive-sample time deltas.
        for i in range(len(rows) - 1):
            a = rows[i]
            b = rows[i + 1]
            dt_h = (_norm(b.captured_at) - _norm(a.captured_at)).total_seconds() / 3600.0
            if dt_h <= 0:
                continue
            pa = float(a.power) if a.power is not None else 0.0
            pb = float(b.power) if b.power is not None else 0.0
            avg_p = (pa + pb) / 2.0
            seg_energy = avg_p * dt_h            # kWh for this segment
            seg_minutes = dt_h * 60.0
            total_energy_kwh += seg_energy
            sess_total_min += seg_minutes

            # Attribute segment energy/time to the bracket of its starting SoC.
            bd = bracket_by_key.get(_bracket_key(float(a.soc)))
            if bd is not None:
                bd["energy_kwh"] += seg_energy
                bd["minutes"] += seg_minutes

            # Wasted = time spent at SoC >= 80 within the session.
            if float(a.soc) >= 80:
                sess_wasted_min += seg_minutes

        session_total_minutes.append(sess_total_min)
        session_wasted_minutes.append(sess_wasted_min)
        if sess_total_min > 0:
            session_wasted_pct.append(sess_wasted_min / sess_total_min * 100.0)

    # Round bracket accumulators for the response.
    for bd in bracket_defs:
        bd["energy_kwh"] = round(bd["energy_kwh"], 2)
        bd["minutes"] = round(bd["minutes"])

    total_energy = round(total_energy_kwh, 2)

    # Aggregate across sessions:
    #   total_minutes      = SUM of per-session durations (total charging time)
    #   wasted_minutes     = SUM of per-session SoC>=80 time
    #   wasted_pct         = AVERAGE of per-session wasted_pct (each session
    #                        weighted equally, so one long session does not
    #                        dominate the "how much time do I typically waste
    #                        at the top" question)
    total_minutes = round(sum(session_total_minutes))
    wasted_minutes = round(sum(session_wasted_minutes))
    if session_wasted_pct:
        wasted_pct = round(sum(session_wasted_pct) / len(session_wasted_pct), 1)
    elif total_minutes > 0:
        wasted_pct = round(wasted_minutes / total_minutes * 100, 1)
    else:
        wasted_pct = 0

    if total_minutes == 0:
        return {
            "curve": curve,
            "brackets": bracket_defs,
            "wasted_minutes_80_100": 0,
            "total_energy_kwh": 0,
            "total_minutes": 0,
            "wasted_pct": 0,
            "sessions": len(sessions),
            "message": "No charging data available for this period." if not sessions
                       else "No multi-sample charging sessions available for this period."
        }

    return {
        "curve": curve,
        "brackets": bracket_defs,
        "wasted_minutes_80_100": wasted_minutes,
        "total_energy_kwh": total_energy,
        "total_minutes": total_minutes,
        "wasted_pct": min(100, wasted_pct),
        "sessions": len(sessions),
    }


# =============================================================================
# TASK 3: Elevation Penalty & Regen Efficiency
# =============================================================================
_elevation_cache: OrderedDict[str, float] = OrderedDict()


async def _get_nearest_elevation(lat: float, lon: float, vehicle_id: UUID, db: AsyncSession) -> float | None:
    """Get elevation from vehicle_positions nearest to given lat/lon."""
    if lat is None or lon is None:
        return None
    cache_key = f"{lat:.4f},{lon:.4f}"
    if cache_key in _elevation_cache:
        _elevation_cache.move_to_end(cache_key)
        return _elevation_cache[cache_key]
    try:
        stmt = text(
            "SELECT elevation_m FROM vehicle_positions "
            "WHERE user_vehicle_id = :vid "
            "  AND elevation_m IS NOT NULL "
            "  AND latitude IS NOT NULL "
            "  AND longitude IS NOT NULL "
            "ORDER BY ("
            "    (latitude - :lat)^2 + (longitude - :lon)^2"
            ") ASC "
            "LIMIT 1"
        )
        res = await db.execute(stmt, {"vid": str(vehicle_id), "lat": lat, "lon": lon})
        row = res.first()
        elevation = float(row[0]) if row else None
        if elevation is not None:
            _elevation_cache[cache_key] = elevation
            if len(_elevation_cache) > 500:
                _elevation_cache.popitem(last=False)
        return elevation
    except Exception:
        return None


@router.get("/{vehicle_id}/analytics/elevation-penalty")
async def get_elevation_penalty(
    vehicle_id: UUID,
    db: AsyncSession = Depends(get_db),
    user: User = Depends(get_current_active_user),
    from_date: datetime | None = None,
    to_date: datetime | None = None,
):
    """
    For each trip, calculate elevation gain/loss using OpenTopoData API.
    Uses asyncio.gather for concurrent fetching, with vehicle centroid fallback
    and background-job-style caching for repeated lookups.
    Uses per-vehicle calibration (uphill/downhill coefficients) with fallback defaults.
    """
    vehicle = await get_user_vehicle(user.id, vehicle_id, db)
    cal = _calibration(vehicle)

    # Fetch all trips in one query
    stmt = select(Trip).where(
        Trip.user_vehicle_id == vehicle_id,
        Trip.start_lat.is_not(None),
        Trip.start_lon.is_not(None),
        Trip.end_lat.is_not(None),
        Trip.end_lon.is_not(None),
        Trip.distance_km.is_not(None),
        Trip.distance_km > 5
    )
    if from_date:
        stmt = stmt.where(Trip.start_date >= from_date)
    if to_date:
        stmt = stmt.where(Trip.start_date <= to_date)
    
    stmt = stmt.order_by(Trip.start_date.desc()).limit(5000)

    res = await db.execute(stmt)
    trips = res.scalars().all()

    if not trips:
        return {
            "trips": [],
            "summary": {"total_trips": 0, "total_uphill_kwh": 0, "total_downhill_kwh": 0, "net_energy_kwh": 0},
            "message": "No trips with GPS data available for elevation analysis."
        }

    # Batch-fetch all elevations concurrently (single round-trip per trip via cache)
    elev_futures = [
        _get_nearest_elevation(trip.start_lat, trip.start_lon, vehicle_id, db)
        for trip in trips
    ] + [
        _get_nearest_elevation(trip.end_lat, trip.end_lon, vehicle_id, db)
        for trip in trips
    ]
    elev_results = await asyncio.gather(*elev_futures)
    n = len(trips)
    start_elevs = elev_results[:n]
    end_elevs   = elev_results[n:]

    results = []
    for i, trip in enumerate(trips):
        start_elev = start_elevs[i]
        end_elev   = end_elevs[i]

        if start_elev is None and end_elev is None:
            # No elevation data at all for this trip — skip it
            continue

        # Use 0 as fallback for missing end if start exists (and vice versa)
        start_elev = start_elev if start_elev is not None else (end_elev or 0)
        end_elev   = end_elev   if end_elev   is not None else (start_elev or 0)

        elev_change = end_elev - start_elev
        distance     = trip.distance_km or 1

        if elev_change >= 0:
            uphill_kwh    = round(elev_change * cal["uphill_kwh_per_100km_per_100m"] / 100 * distance, 3)
            downhill_kwh = 0.0
        else:
            uphill_kwh    = 0.0
            downhill_kwh = round(abs(elev_change) * cal["downhill_kwh_per_100km_per_100m"] / 100 * distance, 3)

        net_kwh = round(uphill_kwh - downhill_kwh, 3)

        results.append({
            "trip_id":           trip.id,
            "start_date":        trip.start_date.isoformat() if trip.start_date else None,
            "distance_km":       round(distance, 1),
            "start_elevation_m": start_elev,
            "end_elevation_m":   end_elev,
            "elevation_change_m": round(elev_change, 1),
            "uphill_kwh_per_100km": uphill_kwh,
            "downhill_kwh_per_100km": downhill_kwh,
            "net_energy_kwh": net_kwh,
        })

    uphill_sum   = sum(r["uphill_kwh_per_100km"]    for r in results)
    downhill_sum = sum(r["downhill_kwh_per_100km"] for r in results)

    return {
        "trips": results,
        "summary": {
            "total_trips":       len(results),
            "total_uphill_kwh":  round(uphill_sum, 2),
            "total_downhill_kwh": round(downhill_sum, 2),
            "net_energy_kwh":    round(uphill_sum - downhill_sum, 2),
        },
        "method": "vehicle_positions.elevation_m via nearest-point SQL",
    }


# =============================================================================
# TASK 4: Ideal Cruising Speed Matrix
# =============================================================================
@router.get("/{vehicle_id}/analytics/speed-temp-matrix")
async def get_speed_temp_matrix(
    vehicle_id: UUID,
    from_date: datetime | None = Query(None),
    to_date: datetime | None = Query(None),
    db: AsyncSession = Depends(get_db),
    user: User = Depends(get_current_active_user),
):
    """Speed × Temperature → avg kWh/100km matrix.

    Uses per-vehicle speed and temperature thresholds from calibration.
    """
    vehicle = await get_user_vehicle(user.id, vehicle_id, db)
    cal = _calibration(vehicle)
    city_thresh = cal["speed_city_threshold_kmh"]
    hw_thresh = cal["speed_highway_threshold_kmh"]
    cold_max = cal["temp_cold_max_celsius"]
    opt_min = cal["temp_optimal_min_celsius"]
    opt_max = cal["temp_optimal_max_celsius"]

    stmt = select(Trip).where(
        Trip.user_vehicle_id == vehicle_id,
        Trip.distance_km.is_not(None),
        Trip.distance_km > 2,
        Trip.kwh_consumed.is_not(None),
        Trip.kwh_consumed > 0,
        Trip.avg_temp_celsius.is_not(None),
        Trip.end_date.is_not(None)
    )
    if from_date:
        stmt = stmt.where(Trip.start_date >= from_date)
    if to_date:
        stmt = stmt.where(Trip.end_date <= to_date)

    res = await db.execute(stmt)
    trips = res.scalars().all()

    matrix: dict[str, dict[str, list[float]]] = {
        "city": {"cold": [], "mild": [], "optimal": [], "hot": []},
        "mixed": {"cold": [], "mild": [], "optimal": [], "hot": []},
        "highway": {"cold": [], "mild": [], "optimal": [], "hot": []},
    }

    for trip in trips:
        duration_h = (trip.end_date - trip.start_date).total_seconds() / 3600.0
        if duration_h < 0.01:
            continue
        speed = trip.distance_km / duration_h
        temp = trip.avg_temp_celsius
        eff = (trip.kwh_consumed / trip.distance_km) * 100.0

        s_cat = "mixed"
        if speed < city_thresh:
            s_cat = "city"
        elif speed > hw_thresh:
            s_cat = "highway"

        t_cat = "mild"
        if temp <= cold_max:
            t_cat = "cold"
        elif opt_min <= temp <= opt_max:
            t_cat = "optimal"
        elif temp > opt_max:
            t_cat = "hot"

        matrix[s_cat][t_cat].append(eff)

    speed_cats = ["city", "mixed", "highway"]
    temp_cats = ["cold", "mild", "optimal", "hot"]
    temp_labels = {
        "cold": f"≤{cold_max:.0f}°C",
        "mild": f"{cold_max:.0f}-{opt_min:.0f}°C",
        "optimal": f"{opt_min:.0f}-{opt_max:.0f}°C",
        "hot": f">{opt_max:.0f}°C",
    }
    speed_labels = {
        "city": f"<{city_thresh:.0f} km/h",
        "mixed": f"{city_thresh:.0f}-{hw_thresh:.0f} km/h",
        "highway": f">{hw_thresh:.0f} km/h",
    }

    grid = []
    for sc in speed_cats:
        for tc in temp_cats:
            vals = matrix[sc][tc]
            avg_val = round(sum(vals) / len(vals), 1) if vals else None
            grid.append({
                "speed_category": sc,
                "speed_label": speed_labels[sc],
                "temp_category": tc,
                "temp_label": temp_labels[tc],
                "avg_kwh_100km": avg_val,
                "trip_count": len(vals)
            })

    matrix_data = [[None for _ in temp_cats] for _ in speed_cats]
    count_data = [[0 for _ in temp_cats] for _ in speed_cats]
    for item in grid:
        si = speed_cats.index(item["speed_category"])
        ti = temp_cats.index(item["temp_category"])
        matrix_data[si][ti] = item["avg_kwh_100km"]
        count_data[si][ti] = item["trip_count"]

    return {
        "grid": grid,
        "speed_categories": [speed_labels[sc] for sc in speed_cats],
        "temp_categories": [temp_labels[tc] for tc in temp_cats],
        "matrix_values": matrix_data,
        "trip_counts": count_data,
    }


# =============================================================================
# TASK 6: Vampire Drain Cost Analysis
# =============================================================================
@router.get("/{vehicle_id}/analytics/vampire-drain")
async def get_vampire_drain(
    vehicle_id: UUID,
    db: AsyncSession = Depends(get_db),
    user: User = Depends(get_current_active_user),
):
    """Hour-weighted SoC loss between trips while parked, as kWh and EUR.

    Uses trip end_soc → next trip start_soc. Excludes odometer movement and
    overlapping charging sessions. Includes 0% integer-SoC nights.
    """
    vehicle = await get_user_vehicle(user.id, vehicle_id, db)
    battery_kwh = 50.0
    if vehicle.battery_capacity_kwh and vehicle.battery_capacity_kwh > 0:
        battery_kwh = float(vehicle.battery_capacity_kwh)
    country_code = str(vehicle.country_code) if vehicle.country_code else "LT"

    from app.models.fuel_price import CountryEconomics
    elec_price = 0.0
    eco_res = await db.execute(
        select(CountryEconomics)
        .where(CountryEconomics.country_code == country_code)
        .order_by(CountryEconomics.date.desc())
        .limit(1)
    )
    eco = eco_res.scalar_one_or_none()
    if eco and eco.electricity_price_kwh_eur:
        elec_price = float(eco.electricity_price_kwh_eur)

    stats = await vampire_drain_for_vehicle(db, vehicle_id)
    drain_kwh_per_day = battery_kwh * stats.avg_drain_pct_per_day / 100.0 if stats.has_data else 0.0
    drain_kwh_per_week = drain_kwh_per_day * 7
    drain_kwh_per_month = drain_kwh_per_day * 30

    return {
        "has_data": stats.has_data,
        "sample_count": stats.sample_count,
        "zero_drop_count": stats.zero_drop_count,
        "parked_hours": stats.parked_hours,
        "method": "trip_gaps",
        "avg_drain_pct_per_hour": round(stats.avg_drain_pct_per_hour, 4),
        "avg_drain_pct_per_day": round(stats.avg_drain_pct_per_day, 2),
        "drain_kwh_per_day": round(drain_kwh_per_day, 3),
        "drain_kwh_per_week": round(drain_kwh_per_week, 3),
        "drain_kwh_per_month": round(drain_kwh_per_month, 3),
        "electricity_price_eur_kwh": round(elec_price, 4),
        "cost_per_day_eur": round(drain_kwh_per_day * elec_price, 4),
        "cost_per_week_eur": round(drain_kwh_per_week * elec_price, 3),
        "cost_per_month_eur": round(drain_kwh_per_month * elec_price, 2),
        "battery_capacity_kwh": battery_kwh,
    }


# =============================================================================
# TASK 6b: Charging Economics — Base Grid Cost vs DC Provider Markup
# =============================================================================
class ChargingEconomicsSession(BaseModel):
    session_id: int
    session_start: str | None
    charging_type: str | None
    energy_kwh: float | None
    base_grid_cost_eur: float | None   # energy_kwh × electricity_price (home equivalent)
    paid_eur: float | None              # what user actually paid
    markup_eur: float | None            # DC provider extra charge
    provider_name: str | None
    charging_plan_id: str | None = None
    plan_type: str | None = None
    plan_name: str | None = None
    plan_cost_eur: float | None = None
    geofence_id: str | None = None
    place_name: str | None = None
    cost_basis: str = "none"     # receipt | place_tariff | plan | none (how paid_eur was obtained)


class ChargingEconomicsPlaceTotals(BaseModel):
    """Totals per charging place (#188); geofence_id None = Unknown."""
    geofence_id: str | None = None
    place_name: str
    sessions_count: int
    total_kwh: float
    billing_kwh: float
    total_cost: float
    priced_sessions: int           # sessions with a receipt or a place tariff


class ChargingEconomicsKwhSplit(BaseModel):
    priced_kwh: float              # receipt or plan allocation
    estimated_kwh: float           # place tariff
    unpriced_kwh: float            # nothing better than the grid-average fallback


class ChargingEconomicsTypeTotals(BaseModel):
    sessions_count: int
    total_kwh: float
    total_paid: float


class ChargingEconomicsPlanTotals(BaseModel):
    plan_id: str | None = None
    plan_name: str
    plan_type: str
    sessions_count: int
    total_kwh: float
    total_paid: float


class ChargingEconomicsProviderTotals(BaseModel):
    """Spend and prices per charging provider; provider_key groups spelling variants of one name.

    Money and €/kWh come only from sessions with a real paid figure (receipt or plan):
    priced_sessions / priced_kwh say how much of the provider they cover. A session with 0 kWh
    counts in the spend but never in a €/kWh. provider_key "__unspecified__" = no provider typed.
    """
    provider_key: str
    provider_name: str
    sessions_count: int
    total_kwh: float
    total_paid: float
    priced_sessions: int
    # Priced sessions with energy: the sessions a €/kWh is computed from. Guards on a rate use this,
    # not priced_sessions, which also counts 0 kWh sessions (review of #288).
    rated_sessions: int = 0
    priced_kwh: float
    avg_eur_per_kwh: float | None = None
    min_eur_per_kwh: float | None = None
    max_eur_per_kwh: float | None = None
    ac_kwh: float
    dc_kwh: float
    unknown_type_kwh: float
    dc_priced_kwh: float
    dc_paid: float
    dc_priced_sessions: int
    first_seen: str | None = None
    last_seen: str | None = None


class ChargingEconomicsProviderPeriod(BaseModel):
    period: str                    # first day of the bucket (local date, ISO)
    provider_key: str
    total_paid: float
    total_kwh: float


class ChargingEconomicsResponse(BaseModel):
    sessions: list[ChargingEconomicsSession]
    total_energy_kwh: float
    total_base_grid_cost_eur: float
    total_paid_eur: float
    total_markup_eur: float
    electricity_price_eur_kwh: float
    country_code: str
    by_type: dict[str, ChargingEconomicsTypeTotals]
    by_plan: list[ChargingEconomicsPlanTotals] = []
    by_place: list[ChargingEconomicsPlaceTotals] = []
    kwh_split: ChargingEconomicsKwhSplit = ChargingEconomicsKwhSplit(priced_kwh=0.0, estimated_kwh=0.0, unpriced_kwh=0.0)
    subscription_usage: list[SubscriptionUsage] = []
    subscription_fees_eur: float
    subscription_savings_eur: float
    total_cost_with_fees_eur: float
    by_provider: list[ChargingEconomicsProviderTotals] = []
    provider_periods: list[ChargingEconomicsProviderPeriod] = []
    provider_period_unit: str = "month"
    # The overall paid €/kWh, weighted by kWh: rated_paid_eur / rated_kwh over the sessions with a
    # receipt or plan cost and kWh > 0 (rated_sessions of len(sessions)). None with no such session.
    # The same figure EV vs ICE prices driving at for the same window (services/paid_rate.py).
    avg_paid_eur_per_kwh: float | None = None
    rated_sessions: int = 0
    rated_kwh: float = 0.0
    rated_paid_eur: float = 0.0
    # The user has a charging plan of type "subscription" (the page hides subscription savings otherwise).
    has_subscription_plan: bool = False


@router.get("/{vehicle_id}/analytics/charging-economics", response_model=ChargingEconomicsResponse)
async def get_charging_economics(
    vehicle_id: UUID,
    db: AsyncSession = Depends(get_db),
    user: User = Depends(get_current_active_user),
    from_date: date | None = None,
    to_date: date | None = None,
    period: Annotated[str | None, Query(pattern="^(day|week|month|year)$")] = None,
):
    """
    Break down each charging session into:
    - Base grid cost  : energy_kwh × country electricity price  (what it would cost at home)
    - Paid            : actual_cost_eur or base_cost_eur         (what was actually charged)
    - Markup          : paid − base grid cost                    (DC provider's extra fee)

    Uses CountryEconomics.electricity_price_kwh_eur as the home-equivalent price.

    Included-kWh subscriptions allocate period_fee / allotment onto each session.
    subscription_fees_eur is only the period fee for discounted-rate subscriptions
    (no allotment), so the fee is not double-counted.
    subscription_savings_eur = (kWh × public walk-up/overage rate) − allocated plan cost.
    """
    vehicle = await get_user_vehicle(user.id, vehicle_id, db)
    country_code = str(vehicle.country_code) if vehicle.country_code else "LT"

    from app.models.fuel_price import CountryEconomics

    # Fetch electricity price for the vehicle's country
    elec_price = 0.25  # sensible EUR/kWh default
    eco_res = await db.execute(
        select(CountryEconomics)
        .where(CountryEconomics.country_code == country_code)
        .order_by(CountryEconomics.date.desc())
        .limit(1)
    )
    eco = eco_res.scalar_one_or_none()
    if eco and eco.electricity_price_kwh_eur:
        elec_price = float(eco.electricity_price_kwh_eur)

    # Fetch charging sessions
    stmt = (
        select(ChargingSession)
        .where(ChargingSession.user_vehicle_id == vehicle_id)
        .where(ChargingSession.energy_kwh.is_not(None))
    )
    if from_date:
        stmt = stmt.where(ChargingSession.session_start >= from_date)
    if to_date:
        stmt = stmt.where(ChargingSession.session_start < to_date + timedelta(days=1))

    stmt = stmt.order_by(ChargingSession.session_start.desc())
    res = await db.execute(stmt)
    sessions = res.scalars().all()

    plans = await load_user_plans(db, user.id)
    plans_by_id = {p.id: p for p in plans}
    plan_costs = await plan_costs_for_sessions(db, user.id, list(sessions), plans=plans)
    places = await load_user_geofences_by_id(db, user.id)

    rows: list[ChargingEconomicsSession] = []
    total_energy = 0.0
    total_base = 0.0
    total_paid = 0.0
    type_buckets: dict[str, dict[str, float]] = {
        key: {"sessions_count": 0, "total_kwh": 0.0, "total_paid": 0.0}
        for key in ("subscription", "home", "public", "unknown")
    }
    plan_buckets: dict[str, dict[str, Any]] = {}
    place_buckets: dict[str, dict[str, Any]] = {}
    kwh_split = {"priced_kwh": 0.0, "estimated_kwh": 0.0, "unpriced_kwh": 0.0}
    sub_allocated = 0.0
    sub_counterfactual = 0.0
    provider_rows: list[ProviderSession] = []

    for s in sessions:
        energy = s.energy_kwh or 0.0
        alloc = plan_costs.get(s.id) or {}
        plan = plans_by_id.get(s.charging_plan_id) if s.charging_plan_id else None
        place = places.get(s.geofence_id) if s.geofence_id else None
        # Precedence: plan allocation > receipt > place tariff (#188) > grid-average fallback.
        # The same rule prices the EV vs ICE rate (services/paid_rate.py), so the two agree.
        paid, cost_basis = resolve_session_paid(s, alloc, place)
        if cost_basis in (COST_BASIS_PLAN, COST_BASIS_RECEIPT):
            kwh_split["priced_kwh"] += energy
        elif cost_basis == COST_BASIS_PLACE:
            kwh_split["estimated_kwh"] += energy
        else:
            kwh_split["unpriced_kwh"] += energy
        place_key = str(s.geofence_id) if place else "unknown"
        pbucket = place_buckets.setdefault(place_key, {
            "geofence_id": str(place.id) if place else None,
            "place_name": place.name if place else "Unknown",
            "sessions_count": 0, "total_kwh": 0.0, "billing_kwh": 0.0, "total_cost": 0.0, "priced_sessions": 0,
        })
        pbucket["sessions_count"] += 1
        pbucket["total_kwh"] += energy
        # The loss applies only while the geofence is a charging place, like the tariff (review of #257).
        pbucket["billing_kwh"] += (energy * (1.0 + float(place.charging_loss_pct or 0) / 100.0)
                                   if place is not None and place.is_charging_place else energy)
        pbucket["total_cost"] += paid
        if cost_basis != COST_BASIS_NONE:
            pbucket["priced_sessions"] += 1
        base_cost = energy * elec_price
        markup = paid - base_cost
        plan_type = plan.plan_type if plan else "unknown"
        if plan_type not in type_buckets:
            plan_type = "unknown"
        plan_name = alloc.get("plan_name") or (plan.name if plan else "Untagged")
        plan_key = str(s.charging_plan_id) if s.charging_plan_id else "untagged"

        rows.append(ChargingEconomicsSession(
            session_id=s.id,
            session_start=s.session_start.isoformat() if s.session_start else None,
            charging_type=s.charging_type,
            energy_kwh=round(energy, 2),
            base_grid_cost_eur=round(base_cost, 3),
            paid_eur=round(paid, 2),
            markup_eur=round(markup, 2),
            provider_name=s.provider_name,
            charging_plan_id=str(s.charging_plan_id) if s.charging_plan_id else None,
            plan_type=plan_type if plan else None,
            plan_name=plan_name if plan else None,
            plan_cost_eur=alloc.get("plan_cost_eur"),
            geofence_id=str(place.id) if place else None,
            place_name=place.name if place else None,
            cost_basis=cost_basis,
        ))
        provider_rows.append(ProviderSession(
            provider_name=s.provider_name,
            energy_kwh=energy,
            paid_eur=paid if is_paid_basis(cost_basis) else None,
            charging_type=s.charging_type,
            session_start=s.session_start,
        ))
        total_energy += energy
        total_base += base_cost
        total_paid += paid
        type_buckets[plan_type]["sessions_count"] += 1
        type_buckets[plan_type]["total_kwh"] += energy
        type_buckets[plan_type]["total_paid"] += paid
        bucket = plan_buckets.setdefault(
            plan_key,
            {
                "plan_id": str(s.charging_plan_id) if s.charging_plan_id else None,
                "plan_name": plan_name,
                "plan_type": plan_type,
                "sessions_count": 0,
                "total_kwh": 0.0,
                "total_paid": 0.0,
            },
        )
        bucket["sessions_count"] += 1
        bucket["total_kwh"] += energy
        bucket["total_paid"] += paid

        if plan and plan.plan_type == "subscription" and included_allotment_kwh(plan) is not None:
            sub_allocated += paid
            rate = overage_rate_eur(plan)
            if rate is not None:
                sub_counterfactual += energy * rate

    fee_start, fee_end = window_for_fees(from_date, to_date)
    used_plan_ids = {s.charging_plan_id for s in sessions if s.charging_plan_id}
    subscription_fees = 0.0
    for plan in plans:
        if plan.id not in used_plan_ids:
            continue
        if plan.plan_type != "subscription" or plan.monthly_fee_eur is None or plan.subscription_start_date is None:
            continue
        if included_allotment_kwh(plan) is not None:
            continue
        periods = count_overlapping_periods(
            plan.subscription_start_date,
            plan.periodicity,
            fee_start,
            fee_end,
        )
        subscription_fees += float(plan.monthly_fee_eur) * periods

    savings = max(0.0, sub_counterfactual - sub_allocated)
    by_type = {
        key: ChargingEconomicsTypeTotals(
            sessions_count=int(vals["sessions_count"]),
            total_kwh=round(vals["total_kwh"], 2),
            total_paid=round(vals["total_paid"], 2),
        )
        for key, vals in type_buckets.items()
    }
    by_plan = [
        ChargingEconomicsPlanTotals(
            plan_id=vals["plan_id"],
            plan_name=vals["plan_name"],
            plan_type=vals["plan_type"],
            sessions_count=int(vals["sessions_count"]),
            total_kwh=round(vals["total_kwh"], 2),
            total_paid=round(vals["total_paid"], 2),
        )
        for vals in plan_buckets.values()
    ]
    by_place = [
        ChargingEconomicsPlaceTotals(
            geofence_id=vals["geofence_id"],
            place_name=vals["place_name"],
            sessions_count=int(vals["sessions_count"]),
            total_kwh=round(vals["total_kwh"], 2),
            billing_kwh=round(vals["billing_kwh"], 2),
            total_cost=round(vals["total_cost"], 2),
            priced_sessions=int(vals["priced_sessions"]),
        )
        for vals in sorted(place_buckets.values(), key=lambda v: (v["geofence_id"] is None, -v["total_kwh"]))
    ]
    usage_rows = await current_subscription_usage(db, user.id)
    # The overall paid €/kWh, weighted by kWh: what EV vs ICE uses for the same window.
    paid_rate = weighted_paid_rate((r.energy_kwh, r.paid_eur) for r in provider_rows)
    period_unit = period or period_unit_for(from_date, to_date, (r.session_start for r in provider_rows if r.session_start))
    try:
        local_tz = ZoneInfo(str(vehicle.home_tz or "Europe/Vilnius"))
    except (ZoneInfoNotFoundError, ValueError):
        local_tz = ZoneInfo("Europe/Vilnius")

    return ChargingEconomicsResponse(
        sessions=rows,
        total_energy_kwh=round(total_energy, 2),
        total_base_grid_cost_eur=round(total_base, 2),
        total_paid_eur=round(total_paid, 2),
        total_markup_eur=round(total_paid - total_base, 2),
        electricity_price_eur_kwh=round(elec_price, 4),
        country_code=country_code,
        by_type=by_type,
        by_plan=by_plan,
        by_place=by_place,
        kwh_split=ChargingEconomicsKwhSplit(**{k: round(v, 2) for k, v in kwh_split.items()}),
        subscription_usage=[SubscriptionUsage(**row) for row in usage_rows],
        subscription_fees_eur=round(subscription_fees, 2),
        subscription_savings_eur=round(savings, 2),
        total_cost_with_fees_eur=round(total_paid + subscription_fees, 2),
        by_provider=[ChargingEconomicsProviderTotals(**row) for row in provider_totals(provider_rows)],
        provider_periods=[
            ChargingEconomicsProviderPeriod(**row) for row in provider_periods(provider_rows, period_unit, local_tz)
        ],
        provider_period_unit=period_unit,
        avg_paid_eur_per_kwh=round(paid_rate.eur_per_kwh, 4) if paid_rate.eur_per_kwh is not None else None,
        rated_sessions=paid_rate.rated_sessions,
        rated_kwh=round(paid_rate.priced_kwh, 2),
        rated_paid_eur=round(paid_rate.paid_eur, 2),
        has_subscription_plan=any(p.plan_type == "subscription" for p in plans),
    )


# =============================================================================
# TASK 7: Dynamic ICE-Equivalent TCO
# =============================================================================
@router.get("/{vehicle_id}/analytics/ice-tco")
async def get_ice_tco(
    vehicle_id: UUID,
    db: AsyncSession = Depends(get_db),
    user: User = Depends(get_current_active_user),
    from_date: datetime | None = None,
    to_date: datetime | None = None,
):
    """Compare per-trip EV cost vs ICE fuel cost using per-vehicle ice_l_per_100km calibration.

    Each trip's kwh_consumed is priced at one electricity rate, chosen by services/paid_rate.py:
    - paid_in_period: the kWh-weighted average the user paid (receipt or plan cost, kWh > 0) over
      the charging sessions in the same from/to window, when there are at least 2 such sessions
      and they cover at least half of the window's charged kWh;
    - paid_last_90_days: otherwise the same average over the 90 days before to_date (or now);
    - country_average: otherwise the national household price (CountryEconomics), as before;
    - unavailable: no paid rate and no country price; the EV cost and savings are then None
      (unknown, never 0), the ICE side is still computed.

    summary.electricity_price_source says which; priced_sessions / priced_kwh are the sessions the
    rate came from (0 for the country average); charged_energy_kwh / paid_eur are the window's own
    charged energy and paid total (paid sessions with kWh > 0).

    Simplification: trip kwh_consumed is energy drawn from the battery, while a charging session's
    kWh (what the paid rate is per) is energy put in, so charging losses are not added on top. The
    EV cost is "the energy you drove at the price you pay per charged kWh", a slight undercount
    of the full wall-to-wheel cost. The place charging-loss % is not applied: most sessions are not
    at a place with a loss set, and the rate already comes from what the receipts say per kWh.
    """
    vehicle = await get_user_vehicle(user.id, vehicle_id, db)
    cal = _calibration(vehicle)
    ice_l_per_100km = cal["ice_l_per_100km"]

    country_code = vehicle.country_code or "LT"

    from app.models.fuel_price import FuelPrice, CountryEconomics

    # None when the country has no economics row yet: unknown, never 0 €/kWh (review of #290).
    country_price: float | None = None
    eco_res = await db.execute(
        select(CountryEconomics)
        .where(CountryEconomics.country_code == country_code)
        .order_by(CountryEconomics.date.desc())
        .limit(1)
    )
    eco = eco_res.scalar_one_or_none()
    if eco and eco.electricity_price_kwh_eur:
        country_price = float(eco.electricity_price_kwh_eur)

    rate, in_period = await electricity_rate_for_window(
        db, user.id, vehicle_id, from_date, to_date, country_price
    )
    elec_price = rate.eur_per_kwh

    petrol_price = 1.65
    fuel_res = await db.execute(
        select(FuelPrice)
        .where(FuelPrice.country_code == country_code)
        .where(FuelPrice.fuel_type == "Euro95")
        .order_by(FuelPrice.week_date.desc())
        .limit(1)
    )
    fuel = fuel_res.scalar_one_or_none()
    if fuel and fuel.price_eur_liter:
        petrol_price = float(fuel.price_eur_liter)

    stmt = select(Trip).where(
        Trip.user_vehicle_id == vehicle_id,
        Trip.distance_km.is_not(None),
        Trip.distance_km > 1,
        Trip.kwh_consumed.is_not(None),
        # A trip with distance but 0 kWh has unknown energy, not a free drive: it is left out of
        # both sides, so it never shows its whole ICE cost as saved (review of #290).
        Trip.kwh_consumed > 0,
        Trip.start_date.is_not(None)
    )
    if from_date:
        stmt = stmt.where(Trip.start_date >= from_date)
    if to_date:
        stmt = stmt.where(Trip.start_date <= to_date)
    stmt = stmt.order_by(Trip.start_date)

    res = await db.execute(stmt)
    trips = res.scalars().all()

    def _r(v: float | None, places: int) -> float | None:
        return round(v, places) if v is not None else None

    results = []
    cum_ev = 0.0
    cum_ice = 0.0

    for trip in trips:
        distance = trip.distance_km or 0
        kwh = trip.kwh_consumed or 0

        # No paid rate and no country price: the EV cost is unknown, never 0 (review of #290).
        ev_cost = kwh * elec_price if elec_price is not None else None
        ice_cost = (distance * ice_l_per_100km / 100) * petrol_price
        savings = ice_cost - ev_cost if ev_cost is not None else None

        if ev_cost is not None:
            cum_ev += ev_cost
        cum_ice += ice_cost

        results.append({
            "trip_id": trip.id,
            "start_date": trip.start_date.isoformat() if trip.start_date else None,
            "distance_km": round(distance, 1),
            "kwh_consumed": round(kwh, 2),
            "ev_cost_eur": _r(ev_cost, 3),
            "ice_cost_eur": round(ice_cost, 3),
            "savings_eur": _r(savings, 3),
            "cumulative_ev_cost_eur": round(cum_ev, 2) if elec_price is not None else None,
            "cumulative_ice_cost_eur": round(cum_ice, 2),
        })

    return {
        "trips": results,
        "summary": {
            "total_trips": len(results),
            "total_distance_km": round(sum(t.distance_km or 0 for t in trips), 1),
            "total_ev_cost_eur": round(cum_ev, 2) if elec_price is not None else None,
            "total_ice_cost_eur": round(cum_ice, 2),
            "total_savings_eur": round(cum_ice - cum_ev, 2) if elec_price is not None else None,
            "electricity_price_eur_kwh": _r(elec_price, 4),
            "petrol_price_eur_l": round(petrol_price, 3),
            "ice_l_per_100km": round(ice_l_per_100km, 1),
            # Where the electricity rate comes from: paid_in_period | paid_last_90_days | country_average,
            # or unavailable (no paid rate, no country price): then every EV cost and saving is None.
            "electricity_price_source": rate.source,
            "country_electricity_price_eur_kwh": _r(country_price, 4),
            # The sessions the rate is made of (0 / 0.0 for the country average).
            "priced_sessions": rate.basis.rated_sessions if rate.basis else 0,
            "priced_kwh": round(rate.basis.priced_kwh, 2) if rate.basis else 0.0,
            # The window's own charging: energy charged and what was paid (sessions with kWh > 0).
            "charged_energy_kwh": round(in_period.charged_kwh, 2),
            "paid_eur": round(in_period.paid_eur, 2),
            "charging_sessions": in_period.sessions_count,
            # The window's own priced sessions with energy, even when too few to set the rate: the
            # page tells "no prices" apart from "prices too thin to use" (review of #290).
            "period_priced_sessions": in_period.rated_sessions,
        }
    }


# =============================================================================
# TASK 8: Route-Specific Efficiency Profiling
# =============================================================================

def _geohash(lat: float, lon: float, precision: int = 4) -> str:
    """Simple geohash: rounded lat/lon."""
    return f"{round(lat, precision)}_{round(lon, precision)}"


@router.get("/{vehicle_id}/analytics/route-efficiency")
async def get_route_efficiency(
    vehicle_id: UUID,
    db: AsyncSession = Depends(get_db),
    user: User = Depends(get_current_active_user),
    from_date: datetime | None = None,
    to_date: datetime | None = None,
):
    """Cluster trips by start/end geohash; compute historical efficiency per route."""
    await get_user_vehicle(user.id, vehicle_id, db)

    stmt = select(Trip).where(
        Trip.user_vehicle_id == vehicle_id,
        Trip.start_lat.is_not(None),
        Trip.start_lon.is_not(None),
        Trip.end_lat.is_not(None),
        Trip.end_lon.is_not(None),
        Trip.distance_km.is_not(None),
        Trip.distance_km > 2,
        Trip.kwh_consumed.is_not(None),
        Trip.kwh_consumed > 0
    )
    if from_date:
        stmt = stmt.where(Trip.start_date >= from_date)
    if to_date:
        stmt = stmt.where(Trip.start_date <= to_date)
    stmt = stmt.order_by(Trip.start_date.desc()).limit(5000)

    res = await db.execute(stmt)
    trips = res.scalars().all()

    # Pre-geocode all unique start/end coordinates in one DB round-trip
    from decimal import Decimal as DDec
    unique_coords = list({
        (DDec(str(round(trip.start_lat, 5))).quantize(DDec("1.00000")),
         DDec(str(round(trip.start_lon, 5))).quantize(DDec("1.00000")))
        for trip in trips
    } | {
        (DDec(str(round(trip.end_lat, 5))).quantize(DDec("1.00000")),
         DDec(str(round(trip.end_lon, 5))).quantize(DDec("1.00000")))
        for trip in trips
    })
    coord_to_name: dict[tuple[float, float], str] = {}
    if unique_coords:
        # Find nearest geocoded location for each trip coordinate (within ~100m / 0.001°)
        for lat, lon in unique_coords:
            nearest = await db.execute(text(
                """SELECT display_name FROM geocoded_locations
                   WHERE ABS(latitude - :lat) < 0.002 AND ABS(longitude - :lon) < 0.002
                   ORDER BY (ABS(latitude - :lat) + ABS(longitude - :lon)) ASC LIMIT 1"""
            ), {"lat": float(lat), "lon": float(lon)})
            row = nearest.fetchone()
            coord_to_name[(round(float(lat), 5), round(float(lon), 5))] = (
                row[0] if row and row[0] else f"{float(lat):.5f}, {float(lon):.5f}"
            )

    route_groups: dict[str, dict] = {}

    for trip in trips:
        start_gh = _geohash(trip.start_lat, trip.start_lon)
        end_gh = _geohash(trip.end_lat, trip.end_lon)
        route_key = f"{start_gh}->{end_gh}"
        start_key = (round(trip.start_lat, 5), round(trip.start_lon, 5))
        end_key = (round(trip.end_lat, 5), round(trip.end_lon, 5))
        start_name = coord_to_name.get(start_key, f"{trip.start_lat:.5f}, {trip.start_lon:.5f}")
        end_name = coord_to_name.get(end_key, f"{trip.end_lat:.5f}, {trip.end_lon:.5f}")

        if route_key not in route_groups:
            route_groups[route_key] = {
                "start_name": start_name,
                "end_name": end_name,
                "efficiencies": [],
                "temps": [],
                "distances": [],
            }

        eff = (trip.kwh_consumed / trip.distance_km) * 100.0
        route_groups[route_key]["efficiencies"].append(eff)
        if trip.avg_temp_celsius:
            route_groups[route_key]["temps"].append(trip.avg_temp_celsius)
        route_groups[route_key]["distances"].append(trip.distance_km)

    results = []
    for route_key, data in route_groups.items():
        effs = data["efficiencies"]
        avg_eff = round(sum(effs) / len(effs), 1) if effs else 0
        avg_temp = round(sum(data["temps"]) / len(data["temps"]), 1) if data["temps"] else None
        total_dist = sum(data["distances"])
        # v1.1.3 fix/statistics-period-limit-from-daterange (RouteEfficiency):
        # previous formula `max(0, 100 - (avg_eff - 12) * 10)` clipped to 0 at any
        # avg_eff >= 22 kWh/100km. For a Skoda Enyaq, normal driving is 15-22 and
        # winter/motorway is 25-35 — so 56% of routes on this vehicle were scoring
        # 0 (no differentiation between 'slightly inefficient' and 'terrible').
        #
        # New formula: 100 at <=12 kWh/100km (great), linear to 0 at >=35 kWh/100km
        # (genuinely bad). Anything in between gets a meaningful score.
        if avg_eff <= 0:
            score = 50  # no data — neutral
        elif avg_eff <= 12:
            score = 100
        elif avg_eff >= 35:
            score = 0
        else:
            score = round(100 * (35 - avg_eff) / 23, 1)

        results.append({
            "route_key": f"{data['start_name']} → {data['end_name']}",
            "start_location": data["start_name"],
            "end_location": data["end_name"],
            "trip_count": len(effs),
            "avg_kwh_100km": avg_eff,
            "min_kwh_100km": round(min(effs), 1) if effs else 0,
            "max_kwh_100km": round(max(effs), 1) if effs else 0,
            "avg_temp_celsius": avg_temp,
            "total_distance_km": round(total_dist, 1),
            "efficiency_score": round(score, 1),
        })

    results.sort(key=lambda x: x["trip_count"], reverse=True)

    return {
        "routes": results[:50],
        "total_routes": len(results),
    }


# =============================================================================
# TASK 9: Predictive Arrival SoC
# =============================================================================
@router.get("/{vehicle_id}/analytics/predictive-soc")
async def get_predictive_soc(
    vehicle_id: UUID,
    db: AsyncSession = Depends(get_db),
    user: User = Depends(get_current_active_user),
    from_date: datetime | None = None,
    to_date: datetime | None = None,
):
    """Predict arrival SoC using historical consumption data and current conditions."""
    await get_user_vehicle(user.id, vehicle_id, db)

    from app.models.vehicle import UserVehicle
    v_res = await db.execute(select(UserVehicle).where(UserVehicle.id == vehicle_id))
    veh = v_res.scalar_one_or_none()
    battery_kwh = 50.0  # Safe default for EVs if vehicle has no stored capacity
    charge_res = await db.execute(
        select(ChargingState)
        .where(ChargingState.user_vehicle_id == vehicle_id)
        .order_by(ChargingState.first_date.desc())
        .limit(1)
    )
    charge = charge_res.scalar_one_or_none()
    current_soc = float(charge.battery_pct) if charge and charge.battery_pct else 50.0
    if veh:
        cap = getattr(veh, "battery_capacity_kwh", None)
        if cap and cap > 0:
            battery_kwh = float(cap)

    vehicle = await get_user_vehicle(user.id, vehicle_id, db)
    cal = _calibration(vehicle)
    cold_max = cal["temp_cold_max_celsius"]
    opt_min = cal["temp_optimal_min_celsius"]
    opt_max = cal["temp_optimal_max_celsius"]

    pos_res = await db.execute(
        select(VehiclePosition)
        .where(VehiclePosition.user_vehicle_id == vehicle_id)
        .order_by(VehiclePosition.captured_at.desc())
        .limit(1)
    )
    pos = pos_res.scalar_one_or_none()
    current_temp = float(pos.outside_temp_celsius) if pos and pos.outside_temp_celsius else 10.0

    # Fetch trips early — needed for HC-028 range fallback calculation
    trips_stmt = select(Trip).where(
        Trip.user_vehicle_id == vehicle_id,
        Trip.distance_km.is_not(None),
        Trip.distance_km > 5,
        Trip.kwh_consumed.is_not(None),
        Trip.kwh_consumed > 0,
        Trip.avg_temp_celsius.is_not(None)
    )
    if from_date:
        trips_stmt = trips_stmt.where(Trip.start_date >= from_date)
    if to_date:
        trips_stmt = trips_stmt.where(Trip.start_date <= to_date)
    
    trips_stmt = trips_stmt.order_by(Trip.start_date.desc()).limit(5000)
    trips_res = await db.execute(trips_stmt)
    trips = trips_res.scalars().all()

    remaining_range_km = 0.0
    if charge and charge.remaining_range_m:
        remaining_range_km = charge.remaining_range_m / 1000.0
    else:
        # HC-028: derive fallback range from battery_kwh × avg trip efficiency (km/kWh)
        if trips and len(trips) > 0:
            all_effs_km_per_kwh = [100.0 / max((t.kwh_consumed / t.distance_km), 0.1) for t in trips if t.distance_km and t.distance_km > 0]
            avg_efficiency = sum(all_effs_km_per_kwh) / len(all_effs_km_per_kwh) if all_effs_km_per_kwh else 8.0
        else:
            avg_efficiency = 8.0  # default km/kWh fallback
        remaining_range_km = (current_soc / 100) * battery_kwh * avg_efficiency

    # HC-029 FIX: target_distance_km should be the *planned* trip distance, not remaining_range_km.
    # remaining_range_km = how far the car can still drive (not how far the planned trip is).
    # Using remaining_range_km as target_distance causes arrival SOC to be calculated for
    # driving the full remaining range rather than the actual planned trip, producing
    # wrong (often very low) arrival SOC for short trips.
    # Use the average of recent trip distances as a realistic estimate of planned trip length.
    if trips and len(trips) > 0:
        recent_distances = [t.distance_km for t in trips[:10] if t.distance_km and t.distance_km > 0]
        avg_trip_distance = sum(recent_distances) / len(recent_distances) if recent_distances else (cal["charger_power_kw"] * 9.09)
    else:
        avg_trip_distance = cal["charger_power_kw"] * 9.09
    target_distance_km = avg_trip_distance

    if not trips:
        return {
            "current_soc_pct": round(current_soc, 1),
            "estimated_range_km": round(remaining_range_km, 1),
            "predicted_arrival_soc_pct": round(current_soc, 1),
            "confidence_pct": 30,
            "message": "Not enough trip data for prediction.",
            "consumption_by_temp": {},
            "consumption_data": []
        }

    temps_bucket = {"cold": [], "mild": [], "optimal": [], "hot": []}
    for trip in trips:
        temp = trip.avg_temp_celsius
        eff = (trip.kwh_consumed / trip.distance_km) * 100.0 if trip.distance_km else 0
        if temp < cold_max:
            temps_bucket["cold"].append(eff)
        elif cold_max <= temp < opt_min:
            temps_bucket["mild"].append(eff)
        elif opt_min <= temp <= opt_max:
            temps_bucket["optimal"].append(eff)
        else:
            temps_bucket["hot"].append(eff)

    if current_temp < cold_max:
        temp_cat = "cold"
    elif cold_max <= current_temp < opt_min:
        temp_cat = "mild"
    elif opt_min <= current_temp <= opt_max:
        temp_cat = "optimal"
    else:
        temp_cat = "hot"

    cat_effs = temps_bucket[temp_cat]
    if not cat_effs:
        all_effs = [e for bucket in temps_bucket.values() for e in bucket]
        baseline_consumption = sum(all_effs) / len(all_effs) if all_effs else 18.0
    else:
        baseline_consumption = sum(cat_effs) / len(cat_effs)

    energy_needed_kwh = (baseline_consumption / 100) * target_distance_km
    current_energy_kwh = (current_soc / 100) * battery_kwh
    remaining_energy_kwh = current_energy_kwh - energy_needed_kwh
    arrival_soc = (remaining_energy_kwh / battery_kwh) * 100.0

    cat_trips = len(cat_effs)
    confidence = min(95, 30 + cat_trips * 5)
    arrival_soc = max(0.0, arrival_soc)  # Clamp floor only; upper bound enforced by caller

    return {
        "current_soc_pct": round(current_soc, 1),
        "current_temp_celsius": round(current_temp, 1),
        "target_distance_km": round(target_distance_km, 1),
        "estimated_range_km": round(remaining_range_km, 1),
        "predicted_arrival_soc_pct": round(arrival_soc, 1),
        "confidence_pct": round(confidence, 1),
        "baseline_consumption_kwh_100km": round(baseline_consumption, 1),
        "energy_needed_kwh": round(energy_needed_kwh, 2),
        "message": f"At {current_temp}°C with {baseline_consumption:.1f} kWh/100km, you'll arrive with ~{round(arrival_soc)}% battery.",
        "consumption_by_temp": {
            cat: round(sum(v) / len(v), 1) if v else None
            for cat, v in temps_bucket.items()
        }
    }
