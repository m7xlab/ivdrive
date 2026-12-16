"""Battery SoH scheduler — runs the ops model continuously.

Three job types:
  - recompute_vehicle   (per-vehicle, daily cadence)
  - detect_anomalies    (fleet-wide, every 6h)
  - monthly_passport    (1st of month, per eligible vehicle)

All jobs are idempotent and write to battery_soh_usage_log for audit.

Uses AsyncIOScheduler, same pattern as services/collector.py.
"""
from __future__ import annotations

import asyncio
import logging
from datetime import datetime, timezone
from typing import Any, Callable
from uuid import UUID

from apscheduler.schedulers.asyncio import AsyncIOScheduler
from apscheduler.triggers.cron import CronTrigger
from sqlalchemy import text

from app.database import async_session
from app.services.battery_health_v2 import compute_full_analytics, persist_analytics
from app.services.battery_soh import (
    compute_and_store_estimate,
    detect_sudden_drop,
)
from app.services.fx import job_refresh_fx_rates


log = logging.getLogger("app.battery_scheduler")


# ─── Job: recompute single vehicle ──────────────────────────────────────────

async def job_recompute_vehicle(
    vehicle_id: str, lookback_days: int = 365, session_factory: Callable[..., Any] | None = None,
) -> dict[str, Any]:
    """Recompute one vehicle: the six-method analytics the Battery SoH page reads
    (battery_health_analytics), then the ops model (battery_soh_estimates: admin page, Passport,
    alerts). #218: the job only refreshed the ops model, so the page could still show a result
    months old until someone opened it."""
    session_factory = session_factory or async_session
    async with session_factory() as db:
        v = (await db.execute(
            text("SELECT battery_capacity_kwh FROM user_vehicles WHERE id = :vid"),
            {"vid": vehicle_id},
        )).fetchone()
        if not v or not v.battery_capacity_kwh:
            return {"vehicle_id": vehicle_id, "skipped": "no_capacity"}

        analytics = await compute_full_analytics(db, UUID(str(vehicle_id)), lookback_days)
        await persist_analytics(db, analytics)

        result = await compute_and_store_estimate(db, vehicle_id, float(v.battery_capacity_kwh), lookback_days)
        if not result:
            return {"vehicle_id": vehicle_id, "skipped": "no_data", "dashboard_soh_pct": analytics.soh_pct}

        await db.execute(text("""
            INSERT INTO battery_soh_usage_log (user_id, user_vehicle_id, event_type, soh_pct, confidence)
            SELECT user_id, :vid, 'estimate_generated', :soh, :conf
            FROM user_vehicles WHERE id = :vid
        """), {"vid": vehicle_id, "soh": result.soh_pct, "conf": result.confidence})
        await db.commit()

        return {
            "vehicle_id": vehicle_id,
            "soh_pct": result.soh_pct,
            "estimated_kwh": result.estimated_kwh,
            "confidence": result.confidence,
            "dashboard_soh_pct": analytics.soh_pct,
        }


# ─── Job: detect anomalies ──────────────────────────────────────────────────

async def job_detect_anomalies() -> dict[str, Any]:
    """Scan all vehicles for sudden drops and write alerts."""
    alerts_fired = 0

    async with async_session() as db:
        vehicles = (await db.execute(
            text("SELECT id::text FROM user_vehicles WHERE collection_enabled = true")
        )).fetchall()

        for row in vehicles:
            vid = row[0]
            try:
                alert = await detect_sudden_drop(db, vid, window_days=30)
            except Exception as e:
                log.warning(f"anomaly detect failed for {vid}: {e}")
                continue

            if alert:
                # Check if an unacknowledged alert of the same type already exists
                existing = (await db.execute(text("""
                    SELECT id FROM battery_soh_alerts
                    WHERE user_vehicle_id = :vid
                      AND alert_type = :atype
                      AND acknowledged_at IS NULL
                    LIMIT 1
                """), {"vid": vid, "atype": alert["alert_type"]})).fetchone()

                if not existing:
                    await db.execute(text("""
                        INSERT INTO battery_soh_alerts (
                            user_vehicle_id, alert_type, severity,
                            soh_before, soh_after, delta_pct, message
                        ) VALUES (
                            :vid, :atype, :sev, :before, :after, :delta, :msg
                        )
                    """), {
                        "vid": vid,
                        "atype": alert["alert_type"],
                        "sev": alert["severity"],
                        "before": alert["soh_before"],
                        "after": alert["soh_after"],
                        "delta": alert["delta_pct"],
                        "msg": alert["message"],
                    })
                    await db.execute(text("""
                        INSERT INTO battery_soh_usage_log (user_id, user_vehicle_id, event_type, soh_pct, metadata_json)
                        SELECT user_id, :vid, 'alert_fired', :soh, CAST(:meta AS JSONB)
                        FROM user_vehicles WHERE id = :vid
                    """), {
                        "vid": vid,
                        "soh": alert["soh_after"],
                        "meta": f'{{"alert_type": "{alert["alert_type"]}", "severity": "{alert["severity"]}"}}',
                    })
                    alerts_fired += 1
        await db.commit()

    return {"vehicles_scanned": len(vehicles), "alerts_fired": alerts_fired}


# ─── Job: daily recompute ─────────────────────────────────────────────────────

async def job_daily_recompute(session_factory: Callable[..., Any] | None = None) -> dict[str, Any]:
    """Recompute SoH for every vehicle that charged or drove in the last two days, so the
    dashboard never shows a months-old result (#218). One vehicle failing does not stop the rest."""
    session_factory = session_factory or async_session
    done, failed = 0, 0
    async with session_factory() as db:
        ids = [str(r[0]) for r in (await db.execute(text("""
            SELECT DISTINCT v.id FROM user_vehicles v
            WHERE v.collection_enabled
              AND (EXISTS (SELECT 1 FROM charging_sessions s WHERE s.user_vehicle_id = v.id AND s.session_start > now() - interval '2 days')
                OR EXISTS (SELECT 1 FROM trips t WHERE t.user_vehicle_id = v.id AND t.start_date > now() - interval '2 days'))
        """))).all()]
    for vid in ids:
        try:
            await job_recompute_vehicle(vid, session_factory=session_factory)
            done += 1
        except Exception:  # noqa: BLE001
            failed += 1
            log.warning("daily SoH recompute failed for %s", vid, exc_info=True)
    log.info("daily SoH recompute: %d vehicles, %d failed", done, failed)
    return {"recomputed": done, "failed": failed}


# ─── Job: monthly Passport ─────────────────────────────────────────────────

async def job_monthly_passport(session_factory: Callable[..., Any] | None = None) -> dict[str, Any]:
    """Email the monthly Passport PDF to every eligible vehicle's owner.

    #222: eligibility is decided by battery_passport.load_passport_eligibility, the same function the
    admin "Battery Passport" page shows, so an admin can see in advance who gets a report and why
    someone does not. The SoH in the report is the v2 combined result (battery_health_analytics).
    Vehicles that are skipped are counted per reason in the result.
    """
    from app.services.battery_passport import deliver_passport, load_passport_eligibility

    session_factory = session_factory or async_session
    eligible: list[tuple[str, str]] = []           # (vehicle_id, tier)
    skipped: dict[str, int] = {}

    async with session_factory() as db:
        ids = [r[0] for r in (await db.execute(text("SELECT id::text FROM user_vehicles ORDER BY created_at"))).all()]
        for vid in ids:
            e = await load_passport_eligibility(db, vid)
            if e is None:
                continue
            if e.eligible:
                eligible.append((vid, e.tier))
            else:
                for reason in e.reasons:
                    skipped[reason] = skipped.get(reason, 0) + 1

    sent = 0
    for vehicle_id, tier in eligible:
        try:
            async with session_factory() as db:
                out = await deliver_passport(db, vehicle_id, tier=tier)
            if out.get("sent"):
                sent += 1
            else:
                log.warning("passport email send failed for %s: %s", vehicle_id, out.get("error", "smtp"))
        except Exception:  # noqa: BLE001
            log.exception("passport generation failed for %s", vehicle_id)

    log.info("monthly passport: %d eligible, %d sent, skipped %s", len(eligible), sent, skipped)
    return {"eligible": len(eligible), "pdfs_sent": sent, "skipped": skipped}


# ─── Scheduler lifecycle ────────────────────────────────────────────────────

class BatteryScheduler:
    """Owns the AsyncIOScheduler instance + registers all battery jobs."""

    def __init__(self) -> None:
        self._scheduler: AsyncIOScheduler | None = None

    async def start(self) -> None:
        self._scheduler = AsyncIOScheduler(timezone="UTC")
        # Detect anomalies every 6 hours
        self._scheduler.add_job(
            job_detect_anomalies,
            CronTrigger(hour="*/6", minute=15),
            id="battery_anomaly_detect",
            name="Battery anomaly detection (every 6h)",
            replace_existing=True,
            max_instances=1,
            coalesce=True,
        )
        # Monthly Passport on the 1st of each month at 09:00 UTC
        self._scheduler.add_job(
            job_monthly_passport,
            CronTrigger(day=1, hour=9, minute=0),
            id="battery_monthly_passport",
            name="Battery monthly Passport PDFs (1st @ 09:00 UTC)",
            replace_existing=True,
            max_instances=1,
            coalesce=True,
        )
        # ECB publishes around 16:00 CET; 16:30 UTC picks up the day's file.
        self._scheduler.add_job(
            job_refresh_fx_rates,
            CronTrigger(hour=16, minute=30),
            id="fx_ecb_refresh",
            name="ECB currency rates (daily 16:30 UTC)",
            replace_existing=True,
            max_instances=1,
            coalesce=True,
        )
        self._scheduler.add_job(
            job_daily_recompute,
            CronTrigger(hour=3, minute=30),
            id="battery_daily_recompute",
            name="Battery SoH daily recompute for recently active vehicles (03:30 UTC)",
            replace_existing=True,
            max_instances=1,
            coalesce=True,
        )
        self._scheduler.start()
        log.info("battery_scheduler started: 4 jobs registered")
        asyncio.create_task(job_refresh_fx_rates())

    async def stop(self) -> None:
        if self._scheduler and self._scheduler.running:
            self._scheduler.shutdown(wait=False)
            log.info("battery_scheduler stopped")

    def schedule_vehicle_recompute(self, vehicle_id: str, delay_seconds: int = 0) -> None:
        """Schedule a one-off recompute for a vehicle (used by collector post-charge)."""
        if not self._scheduler:
            return
        self._scheduler.add_job(
            job_recompute_vehicle,
            "date",
            run_date=datetime.now(timezone.utc).timestamp() + delay_seconds,
            args=[vehicle_id],
            id=f"battery_recompute_{vehicle_id}",
            replace_existing=True,
            max_instances=1,
            coalesce=True,
        )


# Module-level singleton (mirrors DataCollector pattern)
scheduler = BatteryScheduler()


__all__ = ["scheduler", "job_recompute_vehicle", "job_detect_anomalies", "job_monthly_passport", "job_daily_recompute"]