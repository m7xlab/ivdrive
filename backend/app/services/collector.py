from app.config import settings
import os
import json
from sqlalchemy.orm import selectinload
from apscheduler.schedulers.asyncio import AsyncIOScheduler
from uuid import UUID
import logging
import asyncio
from datetime import UTC, datetime, timedelta
import httpx
from sqlalchemy import select, update
from app.database import async_session
from app.models.telemetry import (
    BatteryLevel, ChargingSession, VehiclePosition, ChargingState, ConnectionState,
    VehicleState, AirConditioningState, MaintenanceReport, OdometerReading,
    DriveLevel, DriveRange, Drive, PowerUsage, ChargingCurve,
    ChargingPower, DriveRangeEstimatedFull, DriveConsumption, ClimatizationState,
    OutsideTemperature, BatteryTemperature, CollectorRawResponse
)

from app.models.vehicle import ConnectorSession, UserVehicle
from app.services.abrp_sync import AbrpSnapshot, flush_outbox, push_vehicle_tlm
from app.services.crypto import decrypt_field, encrypt_field
from app.services.skoda_normalize import NormalizedSnapshot
from app.services.skoda_public_api import SkodaPublicAPIClient, parse_expires_at
from app.services.events import CHANNEL_VEHICLE_EVENTS, get_valkey_pubsub_client, get_valkey_client
from app.services.analytics import is_actively_charging, process_completed_trips_and_charges
from app.services.external_apis import fetch_weather_and_elevation
from app.services.skoda_api import SkodaAPIClient

logger = logging.getLogger(__name__)


def _extract_render_url(data: dict, preferred_view: str) -> str | None:
    """Extract the best render URL from garage or renders API response.

    Both endpoints return compositeRenders with nested layers.
    We prefer the given viewPoint, falling back to the first available.
    """
    composites = data.get("compositeRenders") or []
    preferred_view_lower = preferred_view.lower()
    fallback_url: str | None = None

    for composite in composites:
        layers = composite.get("layers") or []
        for layer in layers:
            url = layer.get("url")
            if not url:
                continue
            vp = (layer.get("viewPoint") or "").lower()
            if preferred_view_lower in vp:
                return url
            if fallback_url is None:
                fallback_url = url

    return fallback_url


MANUAL_REFRESH_QUEUE = "ivdrive:manual_refresh"




def backoff_after_unknown_auth_error(cs, now: datetime | None = None) -> int:
    """A refresh/login failure nobody classified: count a strike and hold this vehicle's logins
    for 30 min, doubling to 6 h, so an answer Škoda keeps giving is not asked for every cycle.
    Returns the wait in seconds."""
    now = now or datetime.now(UTC)
    cs.consecutive_auth_failures = (cs.consecutive_auth_failures or 0) + 1
    wait_s = min(30 * 60 * 2 ** (cs.consecutive_auth_failures - 1), 6 * 3600)
    cs.backoff_until = now + timedelta(seconds=wait_s)
    return wait_s


#: MyŠkoda Login session states that only the owner can fix (Reconnect in Settings).
LOGIN_DEAD_STATUSES = ("token_error", "auth_failed")


def use_login_source(pref: str, has_login: bool, login_status: str | None, has_public_key: bool) -> bool:
    """MyŠkoda Login wins in "auto" when connected, unless Škoda has stopped accepting that session and a
    Public API key exists: a dead Login session must not shadow a working key."""
    if pref == "login":
        return True
    return pref == "auto" and has_login and not (login_status in LOGIN_DEAD_STATUSES and has_public_key)


def vehicle_has_public_key(vehicle) -> bool:
    """An official Public API key is saved for this car (connector_config.api_key) or its owner's account.
    `vehicle.user` must be loaded."""
    if vehicle.connector_config_encrypted:
        try:
            if json.loads(decrypt_field(vehicle.connector_config_encrypted)).get("api_key"):
                return True
        except Exception:
            pass
    user = getattr(vehicle, "user", None)
    return bool(user and getattr(user, "skoda_public_api_key_encrypted", None))


def login_suspended(vehicle, cs) -> bool:
    """The MyŠkoda Login is dead and nothing else can sync this car: no job, no wake-up, no Škoda call,
    across restarts, until the owner reconnects (owner's decision: no automatic retries of any kind).

    Not suspended while a Public API key takes over, i.e. a key exists and the source choice would use it
    (auto/public). A key behind an explicit "login" choice is never used, so that car is suspended too."""
    if cs is None or cs.status not in LOGIN_DEAD_STATUSES:
        return False
    if not vehicle_has_public_key(vehicle):
        return True
    pref = (vehicle.telemetry_source or "auto").lower()
    if pref == "legacy":
        pref = "login"
    return use_login_source(pref, True, cs.status, True)


class DataCollector:
    def __init__(self) -> None:
        self._scheduler = AsyncIOScheduler()
        self._background_tasks: set = set()
        self._stale_active_counters: dict[UUID, int] = {}  # Tracks extra polls after car stops being "active"
        # Smart Polling v2.5: last known online/offline per vehicle so deep-sleep
        # ticks can skip DB writes when nothing changed.
        self._last_connection_state: dict[UUID, bool | None] = {}
        # "active" | "sleep" — deep sleep is the default until something wakes us.
        self._poll_mode: dict[UUID, str] = {}
        self._last_odometer_km: dict[UUID, float] = {}
        self._last_position: dict[UUID, tuple[float, float]] = {}
        # Vehicles paused after credential failure — job stays registered but
        # runs at a long interval until the user fixes login in Settings.
        self._auth_paused: set[UUID] = set()
        # How many parked ticks since we entered deep sleep (for the wake window).
        self._sleep_ticks: dict[UUID, int] = {}
        # Climate was recently on — keep probing AC briefly after it stops.
        self._ac_probe_hold: dict[UUID, int] = {}
        # Strong reference to the pub/sub listener task so it cannot be GC'd.
        self._listen_task: asyncio.Task | None = None
        # Suspended vehicles already logged once by this process (the DB sync runs every 90 s).
        self._suspended_logged: set[UUID] = set()

    async def start(self) -> None:
        registered = 0
        # v1.1.3 fix/collector-startup-retry: wrap the initial DB query in a retry loop.
        # Previously, if Postgres was briefly unavailable (e.g. just restarted itself),
        # asyncpg raised ConnectionRefusedError at startup and the entire process exited
        # with code 1 — leaving the container Up but with 0 processes. We'd then
        # need a manual restart to recover. Retry up to 12 times × 5s = 60s before
        # giving up (docker compose restart policy then takes over for the next attempt).
        vehicles: list = []
        last_exc: Exception | None = None
        for attempt in range(1, 13):
            try:
                async with async_session() as session:
                    stmt = (
                        select(UserVehicle)
                        .where(UserVehicle.collection_enabled.is_(True))
                        .options(
                            selectinload(UserVehicle.connector_session),
                            selectinload(UserVehicle.user),
                        )
                    )
                    result = await session.execute(stmt)
                    vehicles = result.scalars().all()
                if attempt > 1:
                    logger.info(
                        "DataCollector: Postgres reachable after %d attempts", attempt,
                    )
                break
            except Exception as exc:
                last_exc = exc
                logger.warning(
                    "DataCollector: startup DB query failed (attempt %d/12): %s — retrying in 5s",
                    attempt, exc,
                )
                await asyncio.sleep(5)
        else:
            # Exhausted retries — re-raise so the process exits with a clear traceback
            # and docker compose restart policy can pick up the next attempt.
            logger.error(
                "DataCollector: Postgres unreachable after 12 attempts; exiting for restart policy."
            )
            if last_exc:
                raise last_exc

        for vehicle in vehicles:
            if login_suspended(vehicle, vehicle.connector_session):
                self.suspend_vehicle(vehicle.id, vehicle.connector_session)
                continue
            if vehicle.connector_session and vehicle.connector_session.access_token_encrypted:
                self.register_vehicle(vehicle.id, vehicle.parked_interval_seconds)
                registered += 1

        self._scheduler.start()
        logger.info(
            "DataCollector started: %d vehicles loaded from DB, %d with active tokens",
            len(vehicles), registered,
        )

        SYNC_INTERVAL_SECONDS = 90
        self._scheduler.add_job(
            self._sync_vehicles_from_db,
            "interval",
            seconds=SYNC_INTERVAL_SECONDS,
            id="sync_vehicles_from_db",
            replace_existing=True,
        )  # SYNC_INTERVAL_SECONDS=90: DB refresh rate for vehicle/token sync — part of smart polling engine, not user-facing

        self._listen_task = asyncio.ensure_future(self._listen_events())

        # Watchdog: restarts the pub/sub listener if it ever dies unexpectedly.
        self._scheduler.add_job(
            self._watchdog_listen_task,
            "interval",
            seconds=30,
            id="watchdog_listen_task",
            replace_existing=True,
        )

        # Manual refresh queue: drains ivdrive:manual_refresh every 5 seconds.
        # Independent of pub/sub — survives _listen_events crashes.
        self._scheduler.add_job(
            self._process_manual_refresh_queue,
            "interval",
            seconds=5,
            id="manual_refresh_queue",
            replace_existing=True,
            max_instances=1,
            coalesce=True,
        )

        from app.tasks.extraction import cleanup_expired_extractions
        self._scheduler.add_job(
            cleanup_expired_extractions,
            "interval",
            hours=1,
            id="cleanup_expired_extractions",
            replace_existing=True,
        )



        from app.scripts.fetch_fuel_prices import fetch_and_store_fuel_prices
        # MyŠkoda server-side trip history: fills trips that polling missed. Own schedule
        # (one GET per Login vehicle per run); does not touch the smart-poll intervals.
        from app.services.trip_sync import run_trip_sync
        self._scheduler.add_job(
            run_trip_sync,
            "interval",
            hours=6,
            id="skoda_trip_sync",
            replace_existing=True,
            max_instances=1,
            coalesce=True,
            next_run_time=datetime.now(UTC) + timedelta(minutes=10),
        )

        self._scheduler.add_job(
            fetch_and_store_fuel_prices,
            "cron",
            hour=16,
            minute=0,
            id="fetch_fuel_prices",
            replace_existing=True,
        )

        # AI embedding worker — drains ai_embeddings_queue incrementally.
        # Skipped entirely when embedding_worker_enabled is False.
        from app.services.embedding_worker import run_embedding_worker_tick
        self._scheduler.add_job(
            run_embedding_worker_tick,
            "interval",
            seconds=settings.embedding_worker_poll_interval_seconds,
            id="embedding_worker",
            replace_existing=True,
            max_instances=1,           # never run two ticks in parallel
            coalesce=True,             # if missed, run once not catch-up
        )
        logger.info(
            "Embedding worker scheduled: every %ds, batch=%d, max_attempts=%d, enabled=%s",
            settings.embedding_worker_poll_interval_seconds,
            settings.embedding_worker_batch_size,
            settings.embedding_worker_max_attempts,
            settings.embedding_worker_enabled,
        )

        # ABRP telemetry flusher — drains ivdrive:abrp_outbox and pushes to
        # /tlm/send (1 sample) or /tlm/bulk (≥2 vehicles of the same user).
        # No-op unless a user has an API key + enabled vehicle tokens.
        self._scheduler.add_job(
            self._flush_abrp_outbox,
            "interval",
            seconds=10,
            id="abrp_outbox_flush",
            replace_existing=True,
            max_instances=1,
            coalesce=True,
        )
        logger.info("ABRP flusher scheduled: every 10s")

        # Dead MyŠkoda-login reminder sweep — emails users whose login is dead every
        # 14 days, flags them for admin removal after 3 (never auto-deletes), and resets
        # the state when a login recovers. Daily is plenty for a 14-day cadence.
        # Cron (not interval): fires at a fixed daily time, so frequent restarts can't keep
        # resetting a 24h interval timer and starve the sweep. The 14-day gate prevents duplicate
        # emails even though it runs daily.
        self._scheduler.add_job(
            self._run_login_reminders,
            "cron",
            hour=9,
            minute=0,
            timezone="UTC",
            id="login_reminders",
            replace_existing=True,
            max_instances=1,
            coalesce=True,
        )
        logger.info("Dead-login reminder sweep scheduled: daily at 09:00 UTC")

        # Also run it once on startup if the table is empty
        asyncio.create_task(self._initial_energy_prices_check())

    async def _run_login_reminders(self) -> None:
        from app.services.login_reminders import process_login_reminders
        try:
            async with async_session() as session:
                summary = await process_login_reminders(session)
            logger.info("Dead-login reminder sweep: %s", summary)
        except Exception:
            logger.warning("Dead-login reminder sweep failed", exc_info=True)

    async def _initial_energy_prices_check(self) -> None:
        from app.scripts.fetch_fuel_prices import fetch_and_store_fuel_prices
        from app.models.fuel_price import FuelPrice
        from sqlalchemy import select
        async with async_session() as session:
            result = await session.execute(select(FuelPrice).limit(1))
            if not result.scalar_one_or_none():
                logger.info("Fuel prices table is empty, fetching initial data...")
                await fetch_and_store_fuel_prices()

    async def _watchdog_listen_task(self) -> None:
        """Restart the pub/sub listener task if it has died unexpectedly."""
        if self._listen_task is None or self._listen_task.done():
            if self._listen_task and self._listen_task.done():
                exc = self._listen_task.exception() if not self._listen_task.cancelled() else None
                if exc:
                    logger.exception("Watchdog: _listen_events task failed with error — restarting.", exc_info=exc)
                else:
                    logger.warning("Watchdog: _listen_events task ended (cancelled or clean exit) — restarting.")
            else:
                logger.warning("Watchdog: _listen_events task was never started — starting now.")
            self._listen_task = asyncio.ensure_future(self._listen_events())

    async def _process_manual_refresh_queue(self) -> None:
        """Drain the manual refresh Valkey queue one vehicle at a time.

        Uses a persistent Valkey List (RPUSH/LPOP) instead of pub/sub so that
        refresh requests survive pub/sub listener crashes and collector reconnects.
        Each collect is awaited before the next LPOP — Škoda cannot handle
        concurrent refreshes after outages (rate limits / token races).
        Max start latency: 5 seconds (the scheduler interval).
        """
        client = await get_valkey_client()
        try:
            while True:
                vehicle_id_str = await client.lpop(MANUAL_REFRESH_QUEUE)
                if not vehicle_id_str:
                    break
                try:
                    vehicle_id = UUID(vehicle_id_str)
                    logger.info(
                        "Manual refresh queue: sequential collect for vehicle %s",
                        vehicle_id,
                    )
                    await self.collect_vehicle(vehicle_id, force=True)
                except Exception:
                    logger.exception(
                        "Manual refresh queue: failed to process vehicle %s",
                        vehicle_id_str,
                    )
        finally:
            await client.aclose()

    def _get_job_interval_seconds(self, job_id: str) -> int | None:
        """Return the interval in seconds of an existing interval job, or None."""
        job = self._scheduler.get_job(job_id)
        if not job or not getattr(job.trigger, "interval", None):
            return None
        return int(job.trigger.interval.total_seconds())

    #: Poll interval while credentials are rejected (almost stop the poller).
    AUTH_FAILED_INTERVAL_SECONDS = 3600

    def pause_for_reauth(self, user_vehicle_id: UUID, reason: str) -> None:
        """Stop normal polling until the user fixes MyŠkoda login."""
        self._auth_paused.add(user_vehicle_id)
        self._poll_mode[user_vehicle_id] = "sleep"
        job_id = f"collect_{user_vehicle_id}"
        try:
            self._scheduler.reschedule_job(
                job_id, trigger="interval", seconds=self.AUTH_FAILED_INTERVAL_SECONDS
            )
        except Exception:
            logger.warning("Could not pause job %s", job_id, exc_info=True)
        logger.warning(
            "Smart poll: PAUSED vehicle %s — %s (next attempt in %ss)",
            user_vehicle_id,
            reason,
            self.AUTH_FAILED_INTERVAL_SECONDS,
        )

    def suspend_vehicle(self, user_vehicle_id: UUID, cs) -> None:
        """Drop the vehicle's job for good: its MyŠkoda Login is dead and no Public API key takes over.
        Only a successful Reconnect (vehicle_linked) or a usable key (next DB sync) registers it again."""
        already_logged = user_vehicle_id in self._suspended_logged
        self.unregister_vehicle(user_vehicle_id)  # also clears the log-once entry: put it back
        self._suspended_logged.add(user_vehicle_id)
        if not already_logged:
            logger.info(
                "SUSPENDED vehicle %s: MyŠkoda login %s, no usable public API key; "
                "no sync until the owner reconnects",
                user_vehicle_id,
                getattr(cs, "status", None),
            )

    def resume_after_reauth(self, user_vehicle_id: UUID, parked_interval: int) -> None:
        """Restore normal polling after successful credential update."""
        self._auth_paused.discard(user_vehicle_id)
        self._poll_mode.pop(user_vehicle_id, None)
        self._sleep_ticks.pop(user_vehicle_id, None)
        self._stale_active_counters.pop(user_vehicle_id, None)
        job_id = f"collect_{user_vehicle_id}"
        try:
            self._scheduler.reschedule_job(job_id, trigger="interval", seconds=int(parked_interval))
        except Exception:
            logger.warning("Could not resume job %s", job_id, exc_info=True)
        logger.info(
            "Smart poll: RESUMED vehicle %s after re-auth (parked interval %ss)",
            user_vehicle_id,
            parked_interval,
        )

    def _note_vehicle_activity(
        self,
        user_vehicle_id: UUID,
        vehicle: UserVehicle,
        *,
        active: bool,
        reason: str = "",
    ) -> bool:
        """Switch poll mode + job interval between active and parked rates.

        Returns True when the car should be treated as Active this cycle
        (includes short stabilization after activity ends).
        """
        STABILIZATION_CYCLES = 3
        if active:
            self._poll_mode[user_vehicle_id] = "active"
            self._sleep_ticks[user_vehicle_id] = 0
            self._stale_active_counters[user_vehicle_id] = STABILIZATION_CYCLES
            car_active = True
        else:
            count = self._stale_active_counters.get(user_vehicle_id, 0)
            if count > 0:
                self._stale_active_counters[user_vehicle_id] = count - 1
                self._poll_mode[user_vehicle_id] = "active"
                car_active = True
            else:
                self._poll_mode[user_vehicle_id] = "sleep"
                car_active = False

        desired = (
            vehicle.active_interval_seconds if car_active else vehicle.parked_interval_seconds
        )
        job_id = f"collect_{user_vehicle_id}"
        current = self._get_job_interval_seconds(job_id)
        if current != desired:
            try:
                self._scheduler.reschedule_job(job_id, trigger="interval", seconds=desired)
                logger.info(
                    "Smart poll: rescheduled vehicle %s %s → %ss (active=%s%s)",
                    user_vehicle_id,
                    current,
                    desired,
                    car_active,
                    f", {reason}" if reason else "",
                )
            except Exception:
                logger.warning(
                    "Smart poll: failed to reschedule %s to %ss", job_id, desired, exc_info=True
                )
        return car_active

    async def _sync_vehicles_from_db(self) -> None:
        """Re-load enabled vehicles from DB and re-register scheduler jobs with current intervals.
        Called periodically and on pub/sub connect/reconnect so interval changes in user_vehicles
        are applied even if the vehicle_updated event was missed.
        Only re-registers when the DB interval differs from the job's interval, so we don't
        reset next_run_time every 90s (which would cause collection to run every ~90s).
        """
        async with async_session() as session:
            stmt = (
                select(UserVehicle)
                .where(UserVehicle.collection_enabled.is_(True))
                .options(
                    selectinload(UserVehicle.connector_session),
                    selectinload(UserVehicle.user),
                )
            )
            result = await session.execute(stmt)
            vehicles = result.scalars().all()
        updated = 0
        for vehicle in vehicles:
            job_id = f"collect_{vehicle.id}"
            if login_suspended(vehicle, vehicle.connector_session):
                self.suspend_vehicle(vehicle.id, vehicle.connector_session)
                continue
            current = self._get_job_interval_seconds(job_id)
            # v2.3.2: If the job already exists with a valid interval (either parked or active),
            # leave it alone. Re-registering with parked_interval_seconds here would reset
            # any active polling back to parked every 90 seconds.
            if current is not None:
                continue
            # Register cars that have any Škoda connection (login and/or API key).
            has_login = bool(
                vehicle.connector_session and vehicle.connector_session.access_token_encrypted
            )
            has_public = vehicle_has_public_key(vehicle)
            if not has_login and not has_public:
                continue
            self.register_vehicle(vehicle.id, vehicle.parked_interval_seconds)
            updated += 1
        if updated:
            logger.info("Synced %d vehicles from DB (intervals re-applied)", updated)

    async def _listen_events(self) -> None:
        """Subscribe to Valkey pub/sub and handle vehicle lifecycle events."""
        while True:
            try:
                client = await get_valkey_pubsub_client()
                pubsub = client.pubsub()
                await pubsub.subscribe(CHANNEL_VEHICLE_EVENTS)
                logger.info("Subscribed to %s", CHANNEL_VEHICLE_EVENTS)
                await self._sync_vehicles_from_db()

                async for message in pubsub.listen():
                    if message["type"] != "message":
                        continue
                    try:
                        data = json.loads(message["data"])
                        await self._handle_event(data)
                    except Exception:
                        logger.exception("Error handling event: %s", message.get("data"))

            except asyncio.CancelledError:
                raise
            except Exception:
                logger.exception("Pub/sub connection lost, reconnecting in 5s")
                await asyncio.sleep(5)

    async def _handle_event(self, data: dict) -> None:
        event_type = data.get("type")
        vehicle_id_str = data.get("vehicle_id")
        if not vehicle_id_str:
            return

        vehicle_id = UUID(vehicle_id_str)

        if event_type == "vehicle_linked":
            # Also the way back for a suspended vehicle (Reconnect): it has no job after a restart.
            interval = data.get("interval", settings.default_parked_interval_seconds)
            refresh_queued = bool(data.get("refresh_queued"))
            if refresh_queued and self._scheduler.get_job(f"collect_{vehicle_id}"):
                # Reconnect on a car that still has its job: leave the live schedule alone (an Active
                # interval must not be replaced by a parked one), but an hourly paused job gets its
                # parked interval back now.
                if vehicle_id in self._auth_paused:
                    self.resume_after_reauth(vehicle_id, interval)
                logger.info("Event: vehicle %s reconnected; its job is kept", vehicle_id)
                return
            self.register_vehicle(vehicle_id, interval, run_now=not refresh_queued)
            logger.info("Event: registered vehicle %s (interval=%ds)", vehicle_id, interval)
            if not refresh_queued:
                # The queued manual refresh backfills missing metadata itself.
                asyncio.ensure_future(self._fetch_vehicle_metadata(vehicle_id))

        elif event_type == "vehicle_updated":
            enabled = data.get("enabled", True)
            active_interval = data.get("active_interval", settings.default_active_interval_seconds)
            parked_interval = data.get("interval", settings.default_parked_interval_seconds)
            if enabled:
                self.update_vehicle_intervals(
                    vehicle_id,
                    active_interval=int(active_interval),
                    parked_interval=int(parked_interval),
                )
                logger.info("Event: updated vehicle %s intervals (active=%ss parked=%ss)", vehicle_id, active_interval, parked_interval)
            else:
                self.unregister_vehicle(vehicle_id)
                logger.info("Event: disabled collection for vehicle %s", vehicle_id)

        elif event_type == "vehicle_deleted":
            self.unregister_vehicle(vehicle_id)
            logger.info("Event: removed vehicle %s", vehicle_id)

        # vehicle_refresh is no longer handled via pub/sub.
        # Manual refresh requests are now queued in Valkey List (ivdrive:manual_refresh)
        # and processed by _process_manual_refresh_queue every 5 seconds.

    async def _fetch_vehicle_metadata(self, user_vehicle_id: UUID) -> None:
        """One-time fetch of garage data and renders to populate vehicle metadata."""
        async with async_session() as session:
            stmt = (
                select(UserVehicle)
                .where(UserVehicle.id == user_vehicle_id)
                .options(selectinload(UserVehicle.connector_session))
            )
            result = await session.execute(stmt)
            vehicle = result.scalar_one_or_none()
            if not vehicle or not vehicle.connector_session:
                return

            cs = vehicle.connector_session
            if not cs.access_token_encrypted or cs.status in LOGIN_DEAD_STATUSES:
                return  # a dead Login is never asked anything; the owner must reconnect

            access_token = decrypt_field(cs.access_token_encrypted)
            vin = decrypt_field(vehicle.vin_encrypted)
            api = SkodaAPIClient(access_token)

            try:
                garage_data = await _safe(api.get_garage_vehicle(vin), "garage_vehicle", user_vehicle_id)
                
                spec = dict(vehicle.specifications) if vehicle.specifications else {}
                if garage_data:
                    garage_spec = garage_data.get("specification", {}) or {}
                    spec.update(garage_spec)
                    
                    vehicle.manufacturer = vehicle.manufacturer or "Škoda"
                    vehicle.model = vehicle.model or spec.get("title") or spec.get("model")
                    vehicle.model_year = vehicle.model_year or spec.get("modelYear")
                    vehicle.body_type = spec.get("body")
                    vehicle.trim_level = spec.get("trimLevel")
                    vehicle.exterior_colour = spec.get("exteriorColour")
                    vehicle.software_version = garage_data.get("softwareVersion")

                    battery_spec = spec.get("battery", {}) or {}
                    if battery_spec.get("capacityInKWh"):
                        vehicle.battery_capacity_kwh = float(battery_spec["capacityInKWh"])
                    engine_spec = spec.get("engine", {}) or {}
                    if engine_spec.get("powerInKW"):
                        vehicle.engine_power_kw = float(engine_spec["powerInKW"])
                    if spec.get("maxChargingPowerInKW"):
                        vehicle.max_charging_power_kw = float(spec["maxChargingPowerInKW"])

                    caps = garage_data.get("capabilities", {}).get("capabilities", [])
                    if caps:
                        vehicle.capabilities = caps

                    lp = garage_data.get("licensePlate")
                    if lp and not vehicle.license_plate_encrypted:
                        vehicle.license_plate_encrypted = encrypt_field(lp)

                    vehicle.image_url = _extract_render_url(garage_data, "exterior_front") or _extract_render_url(garage_data, "exterior_side")

                renders_data = await _safe(api.get_vehicle_renders(vin), "renders", user_vehicle_id)
                if renders_data:
                    if not vehicle.image_url:
                        vehicle.image_url = _extract_render_url(renders_data, "EXTERIOR_FRONT") or _extract_render_url(renders_data, "EXTERIOR_SIDE")
                    
                    # Store all renders in specifications
                    all_renders = []
                    composites = renders_data.get("compositeRenders") or []
                    for comp in composites:
                        view_type = comp.get("viewType", "")
                        for layer in comp.get("layers", []):
                            if layer.get("url"):
                                all_renders.append({
                                    "viewType": view_type,
                                    "url": layer.get("url")
                                })
                    
                    if all_renders:
                        spec["renders"] = all_renders

                if spec:
                    vehicle.specifications = spec

                await session.commit()
                logger.info("Metadata fetched for vehicle %s", user_vehicle_id)
            except Exception:
                logger.warning("Failed to fetch metadata for vehicle %s", user_vehicle_id, exc_info=True)
                await session.rollback()
            finally:
                await api.close()

    async def collect_vehicle(self, user_vehicle_id: UUID, force: bool = False) -> None:
        async with async_session() as session:
            stmt = (
                select(UserVehicle)
                .where(UserVehicle.id == user_vehicle_id)
                .options(
                    selectinload(UserVehicle.connector_session),
                    selectinload(UserVehicle.user),
                )
            )
            result = await session.execute(stmt)
            vehicle = result.scalar_one_or_none()

            if not vehicle:
                logger.warning("Vehicle %s not found", user_vehicle_id)
                return

            # ── Source policy (v1.3.1): MyŠkoda Login wins when connected ──
            # Official Public API is the default/official path when there is no Login.
            pref = (vehicle.telemetry_source or "auto").lower()
            if pref == "legacy":
                pref = "login"
                vehicle.telemetry_source = "login"

            # A dead Login with nothing else to sync through: no Škoda call of any kind (metadata
            # backfill included), no job; a manual refresh is skipped too. The owner must reconnect.
            if login_suspended(vehicle, vehicle.connector_session):
                if force:
                    logger.info(
                        "Manual refresh skipped for vehicle %s: MyŠkoda login is suspended (%s); "
                        "the owner must reconnect",
                        user_vehicle_id,
                        vehicle.connector_session.status,
                    )
                self.suspend_vehicle(user_vehicle_id, vehicle.connector_session)
                return

            has_login = vehicle.connector_session is not None
            has_public = vehicle_has_public_key(vehicle)
            use_login = use_login_source(
                pref, has_login, vehicle.connector_session.status if has_login else None, has_public
            )

            if not use_login:
                public_done = await self._try_collect_public(session, vehicle, force=force)
                if public_done:
                    return
                if not has_public:
                    logger.warning(
                        "Vehicle %s has no MyŠkoda Login and no Public API key",
                        user_vehicle_id,
                    )
                    return

            if not vehicle.connector_session:
                logger.warning("Vehicle %s not found or no session", user_vehicle_id)
                return

            if not vehicle.image_url or not vehicle.model or not vehicle.specifications or not vehicle.specifications.get("renders"):
                try:
                    logger.info("Triggering metadata backfill because specs=%s, image_url=%s", vehicle.specifications, vehicle.image_url)
                    await self._fetch_vehicle_metadata(user_vehicle_id)
                except Exception:
                    logger.warning("Metadata backfill failed for %s", user_vehicle_id, exc_info=True)

            cs: ConnectorSession = vehicle.connector_session

            # Credentials were fixed in Settings → restore a normal poll rate.
            if user_vehicle_id in self._auth_paused and cs.status not in (
                "token_error",
                "auth_failed",
            ):
                self.resume_after_reauth(user_vehicle_id, vehicle.parked_interval_seconds)

            if cs.status in ("token_error", "auth_failed") and not force:
                # Keep the poller almost stopped so a wrong password does not
                # hammer the API every few minutes.
                if user_vehicle_id not in self._auth_paused:
                    self.pause_for_reauth(
                        user_vehicle_id,
                        cs.needs_user_reauth_reason or f"status={cs.status}",
                    )
                logger.debug("Skipping scheduled fetch for vehicle %s (status: %s)", user_vehicle_id, cs.status)
                return

            # Extract credentials
            username, password = None, None
            if vehicle.connector_config_encrypted:
                try:
                    config = json.loads(decrypt_field(vehicle.connector_config_encrypted))
                    username = config.get("username")
                    password = config.get("password")
                except Exception as exc:  # noqa: BLE001
                    logger.warning("vehicle %s: connector config unreadable (%s); polling continues without login credentials", vehicle.id, exc.__class__.__name__)

            from app.services.skoda_lifecycle import SkodaTokenLifecycle, AuthRequiredError, LoginDeferred
            lifecycle = SkodaTokenLifecycle(session)
            
            try:
                # If we had a 403 last cycle, we force a login now.
                force_login = getattr(cs, "force_login_next", False)
                access_token = await lifecycle.ensure_valid_token(
                    cs, username, password, force_refresh=force, force_login=force_login
                )
                cs.force_login_next = False
                await session.flush()
            except AuthRequiredError as e:
                # Credentials rejected or missing — surface to the user and stop polling.
                if cs.status not in ("auth_failed", "token_error"):
                    cs.status = "auth_failed"
                if not cs.needs_user_reauth_reason:
                    cs.needs_user_reauth_reason = (
                        "Could not log in to MyŠkoda with the saved email and password. "
                        "Update your login in Settings → Vehicles → Login."
                    )
                cs.last_error_text = str(e)[:255]
                if login_suspended(vehicle, cs):
                    self.suspend_vehicle(user_vehicle_id, cs)
                else:
                    self.pause_for_reauth(user_vehicle_id, str(e))
                logger.warning("Auth failed for vehicle %s: %s", user_vehicle_id, e)
                await session.commit()
                return
            except LoginDeferred as e:
                # Škoda is limiting logins or this vehicle is cooling down: no request was sent,
                # status unchanged, nothing for the user to do. The next cycle asks again.
                await session.commit()
                logger.info("Login deferred for vehicle %s: %s", user_vehicle_id, e)
                return
            except Exception:
                # Whatever this was, the next cycle must not simply try again: without a strike one
                # unexpected answer was retried every 10 minutes for a week (audit 2026-12-15).
                wait_s = backoff_after_unknown_auth_error(cs)
                logger.exception("Unknown token refresh error for vehicle %s (next try in %d min)", user_vehicle_id, wait_s // 60)
                await session.commit()
                return

            vin = decrypt_field(vehicle.vin_encrypted)
            api = SkodaAPIClient(access_token)
            now = datetime.now(UTC)
            cycle_errors: list = []  # collected by _safe; drives connection-health bookkeeping

            try:
                # ══════════════════════════════════════════════════════════════
                # ══════════════════════════════════════════════════════════════
                # SMART POLLING — Deep-sleep / wake  (v2.5)
                #
                # DEEP_SLEEP (parked, cable @ 0 kW, idle):
                #   every parked_interval: 1× get_connection_status, NO DB writes
                #   every Nth tick (wake window): + get_charging + get_ac as
                #   sensors only (still no persist unless we enter ACTIVE)
                # ACTIVE: full live fetch when moving OR really charging OR AC.
                # STABILIZATION: 3 full-fetch cycles after activity stops.
                # Manual refresh (force): full fetch immediately.
                #
                # Goal: do not hammer the Škoda API or rewrite identical rows
                # while the car sleeps (ban risk + DB noise).
                # ══════════════════════════════════════════════════════════════

                # ── Step 1: Connection status (always, 1 API call) ──────────
                conn_resp = await _safe(api.get_connection_status(vin), "connection_status", user_vehicle_id, cycle_errors)

                is_online = conn_resp and not conn_resp.unreachable
                is_moving = bool(conn_resp and (conn_resp.in_motion or conn_resp.ignition_on))
                # If the readiness ping fails while we were Active, do not instantly
                # drop to parked — let stabilization keep the Active interval.
                if (
                    conn_resp is None
                    and self._poll_mode.get(user_vehicle_id) == "active"
                    and self._stale_active_counters.get(user_vehicle_id, 0) > 0
                ):
                    is_moving = True

                logger.info(
                    "Smart poll: vehicle %s status check [online=%s, moving=%s, mode=%s, sleep_tick=%s, stale_count=%d]",
                    user_vehicle_id, is_online, is_moving,
                    self._poll_mode.get(user_vehicle_id, "sleep"),
                    self._sleep_ticks.get(user_vehicle_id, 0),
                    self._stale_active_counters.get(user_vehicle_id, 0),
                )

                is_charging = False
                is_ac_on = False
                charging = None
                ac_resp = None

                # Manual refresh always does a full collection cycle.
                if force:
                    self._poll_mode[user_vehicle_id] = "active"
                    self._sleep_ticks[user_vehicle_id] = 0
                    # Stay on Live Sync for a few cycles (stabilization) so a
                    # short drive right after Refresh / remote heat is not
                    # missed by the next parked tick.
                    self._stale_active_counters[user_vehicle_id] = 3

                mode = self._poll_mode.get(user_vehicle_id, "sleep")
                wake_n = max(getattr(settings, "sleep_wake_probe_every_n", 4), 1)
                sleep_tick = 0
                wake_window = False

                if is_moving:
                    # Motion alone is enough for ACTIVE — skip other probes.
                    car_active = True
                    self._poll_mode[user_vehicle_id] = "active"
                    self._sleep_ticks[user_vehicle_id] = 0
                else:
                    # Parked OR readiness unknown/unreachable.
                    # Always probe charging (and AC) — not only on the wake
                    # window. v1.1.14 detected "car started doing something"
                    # within one parked interval; deep-sleep was skipping these
                    # probes and a failed status ping suppressed them entirely.
                    if mode == "sleep" and not force:
                        sleep_tick = self._sleep_ticks.get(user_vehicle_id, 0) + 1
                        self._sleep_ticks[user_vehicle_id] = sleep_tick
                        wake_window = (sleep_tick % wake_n == 0)
                    else:
                        wake_window = True  # active/stabilize always probe fully

                    charging = await _safe(api.get_charging(vin), "charging", user_vehicle_id, cycle_errors)
                    charge_state = charging.status.state if charging and charging.status else None
                    charge_power = charging.status.charge_power_in_kw if charging and charging.status else None
                    is_charging = is_actively_charging(charge_state, charge_power)

                    ac_hold = self._ac_probe_hold.get(user_vehicle_id, 0)
                    # AC probe every parked tick (v1.1.14). Do not skip it just
                    # because readiness said offline — the ping can fail while
                    # the car is preconditioning or charging.
                    if not is_charging and (wake_window or ac_hold > 0 or force or not is_moving):
                        ac_resp = await _safe(api.get_air_conditioning(vin), "air_conditioning", user_vehicle_id, cycle_errors)
                        is_ac_on = (
                            ac_resp is not None
                            and ac_resp.state is not None
                            and ac_resp.state.upper() in ("ON", "HEATING", "COOLING", "VENTILATION")
                        )
                    if is_ac_on:
                        self._ac_probe_hold[user_vehicle_id] = 3
                    elif ac_hold > 0:
                        self._ac_probe_hold[user_vehicle_id] = ac_hold - 1

                    car_active = bool(is_moving or is_charging or is_ac_on)
                    if not car_active and mode == "sleep" and not force:
                        # Sensors saw nothing interesting — still deep sleep.
                        logger.info(
                            "Smart poll: vehicle %s DEEP_SLEEP sensors tick=%d/%d (no activity, online=%s)",
                            user_vehicle_id, sleep_tick, wake_n, is_online,
                        )
                        last_known = self._last_connection_state.get(user_vehicle_id)
                        state_changed = (last_known is None) or (last_known != is_online)
                        if state_changed and conn_resp is not None:
                            session.add(ConnectionState(
                                user_vehicle_id=user_vehicle_id,
                                captured_at=now,
                                is_online=is_online,
                                in_motion=False,
                                ignition_on=conn_resp.ignition_on if conn_resp else None,
                            ))
                            self._last_connection_state[user_vehicle_id] = is_online
                        _record_battery_level(session, user_vehicle_id, now, _login_soc(charging, None), "login")
                        _apply_health(cs, conn_resp is not None, cycle_errors, now)
                        await session.commit()
                        return

                if car_active:
                    self._poll_mode[user_vehicle_id] = "active"
                    self._sleep_ticks[user_vehicle_id] = 0

                # ── Stabilization + interval (shared helper) ───────────────
                # `car_active` already includes motion/charge/AC; pass that as
                # "active" so the helper also runs the 3-cycle tail.
                car_active = self._note_vehicle_activity(
                    user_vehicle_id,
                    vehicle,
                    active=car_active,
                    reason="login-poll",
                )

                # ── Parked/inactive: persist only on change, then bail ─────
                if not car_active and not force:
                    last_known = self._last_connection_state.get(user_vehicle_id)
                    state_changed = (last_known is None) or (last_known != is_online)

                    if state_changed and conn_resp is not None:
                        session.add(ConnectionState(
                            user_vehicle_id=user_vehicle_id,
                            captured_at=now,
                            is_online=is_online,
                            in_motion=False,
                            ignition_on=conn_resp.ignition_on if conn_resp else None,
                        ))
                        self._last_connection_state[user_vehicle_id] = is_online
                        logger.info(
                            "Smart poll: vehicle %s PARKED — state changed (was=%s → now online=%s).",
                            user_vehicle_id, last_known, is_online,
                        )
                    else:
                        logger.debug(
                            "Smart poll: vehicle %s PARKED (online=%s, unchanged).",
                            user_vehicle_id, is_online,
                        )

                    _record_battery_level(session, user_vehicle_id, now, _login_soc(charging, None), "login")
                    _apply_health(cs, conn_resp is not None, cycle_errors, now)
                    await session.commit()
                    return

                # ══════════════════════════════════════════════════════════════
                # Step 5: ACTIVE — Full fetch of all endpoints
                # ══════════════════════════════════════════════════════════════
                logger.info(
                    "Smart poll: vehicle %s is ACTIVE (moving=%s, charging=%s, ac=%s). Full fetch.",
                    user_vehicle_id, is_moving, is_charging, is_ac_on,
                )

                # Fetch charging if we didn't already (car was detected moving in step 2)
                if charging is None:
                    charging = await _safe(api.get_charging(vin), "charging", user_vehicle_id, cycle_errors)

                driving = await _safe(api.get_driving_range(vin), "driving_range", user_vehicle_id, cycle_errors)

                position = None
                if not vehicle.incognito_mode:
                    position = await _safe(api.get_position(vin), "position", user_vehicle_id, cycle_errors)

                status_resp = await _safe(api.get_vehicle_status(vin), "vehicle_status", user_vehicle_id, cycle_errors)
                if not ac_resp:
                    ac_resp = await _safe(api.get_air_conditioning(vin), "air_conditioning", user_vehicle_id, cycle_errors)
                maint_resp = await _safe(api.get_maintenance(vin), "maintenance", user_vehicle_id, cycle_errors)
                warning_lights_resp = await _safe(api.get_warning_lights(vin), "warning_lights", user_vehicle_id, cycle_errors)

                # Garage / renders are static metadata — backfilled separately when
                # missing (see _fetch_vehicle_metadata). Not fetched every Active cycle.

                # Weather & elevation for position enrichment
                temp_c = None
                weather_code = None
                elevation_m = None
                if not vehicle.incognito_mode and position and position.positions:
                    for pos in position.positions:
                        if pos.type == "VEHICLE" and pos.gps_coordinates:
                            lat = pos.gps_coordinates.latitude
                            lon = pos.gps_coordinates.longitude
                            if lat and lon:
                                temp_c, weather_code, elevation_m = await fetch_weather_and_elevation(lat, lon)
                            break

                if os.environ.get("COLLECTOR_DEBUG", "false").lower() == "true":
                    summary = _debug_summary(charging, driving, conn_resp)
                    logger.debug(
                        "Collector API summary vehicle_id=%s: %s",
                        user_vehicle_id,
                        json.dumps(summary, default=str),
                    )

                # ── Persist all telemetry ───────────────────────────────────

                # max_gap_s: shared dedup threshold — used by all duration-state helpers below
                max_gap_s = max(vehicle.active_interval_seconds * 3, 300)

                # --- Connection status ---
                # Always written during an ACTIVE cycle (we want the full picture in the DB).
                # Also update the in-memory cache so the parked-state dedup logic stays
                # accurate across Active → Parked transitions.
                if conn_resp:
                    session.add(ConnectionState(
                        user_vehicle_id=user_vehicle_id,
                        captured_at=now,
                        is_online=not conn_resp.unreachable if conn_resp.unreachable is not None else None,
                        in_motion=conn_resp.in_motion,
                        ignition_on=conn_resp.ignition_on,
                    ))
                    self._last_connection_state[user_vehicle_id] = is_online

                # --- Charging state ---
                if charging and charging.status:
                    cs_data = {
                        "state": charging.status.state,
                        "charge_type": charging.status.charge_type,
                        "charge_power_kw": charging.status.charge_power_in_kw,
                        "charge_rate_km_per_hour": charging.status.charge_rate_in_kilometers_per_hour,
                        "remaining_time_min": charging.status.remaining_time_to_fully_charged_in_minutes,
                    }
                    if charging.settings:
                        cs_data["target_soc_pct"] = charging.settings.target_state_of_charge_in_percent
                        cs_data["max_charge_current_ac"] = charging.settings.max_charge_current_ac
                        cs_data["auto_unlock_plug_when_charged"] = charging.settings.auto_unlock_plug_when_charged
                    if charging.status.battery:
                        cs_data["battery_pct"] = charging.status.battery.state_of_charge_in_percent
                        cs_data["remaining_range_m"] = charging.status.battery.remaining_cruising_range_in_meters
                    await _update_or_insert_duration_state(
                        session, ChargingState, user_vehicle_id,
                        match_keys={"state": charging.status.state},
                        volatile_keys=[
                            "charge_power_kw", "charge_rate_km_per_hour",
                            "remaining_time_min", "target_soc_pct",
                            "battery_pct", "remaining_range_m",
                        ],
                        now=now,
                        max_gap_s=max_gap_s,
                        **cs_data,
                    )

                # --- Immutable SoC point for this poll (#247) ---
                _record_battery_level(session, user_vehicle_id, now, _login_soc(charging, driving), "login")

                # --- Warning lights ---
                if warning_lights_resp and "warningLights" in warning_lights_resp:
                    vehicle.warning_lights = warning_lights_resp.get("warningLights", [])

                # --- Driving range ---
                # One sample Drive per vehicle (not a new "trip" per poll) — DriveLevel /
                # DriveRange are chart points under a stable container.
                drive_obj = None
                if driving and driving.primary_engine_range:
                    eng = driving.primary_engine_range
                    drive_obj = await _get_or_create_sample_drive(
                        session,
                        user_vehicle_id,
                        drive_id="poll",
                        type=eng.engine_type or driving.car_type,
                    )

                    if eng.current_so_c_in_percent is not None:
                        await _append_drive_level(
                            session,
                            drive_obj,
                            level=float(eng.current_so_c_in_percent),
                            ts=now,
                            max_gap_s=max_gap_s,
                        )

                    range_km = eng.remaining_range_in_km
                    if range_km is None and driving.total_range_in_km is not None:
                        range_km = driving.total_range_in_km
                    if range_km is not None:
                        await _append_drive_range(
                            session,
                            drive_obj,
                            range_km=float(range_km),
                            ts=now,
                            max_gap_s=max_gap_s,
                        )

                # --- Vehicle status ---
                if status_resp:
                    overall = status_resp.overall
                    # Derive the movement state from conn_resp (not overall.locked which
                    # returns the door lock status "YES"/"NO" — unrelated to driving state).
                    if conn_resp and conn_resp.unreachable:
                        _vs_state = "OFFLINE"
                    elif conn_resp and conn_resp.in_motion:
                        _vs_state = "DRIVING"
                    elif conn_resp and conn_resp.ignition_on:
                        _vs_state = "IGNITION_ON"
                    else:
                        _vs_state = "PARKED"
                    vs_data: dict = {
                        "user_vehicle_id": user_vehicle_id,
                        "first_date": now,
                        "last_date": now,
                        "state": _vs_state,
                    }
                    if overall:
                        vs_data["doors_locked"] = overall.doors_locked or overall.locked
                        if isinstance(overall.doors, list):
                            open_doors = [d.name for d in overall.doors if d.status and "open" in str(d.status).lower()]
                            vs_data["doors_open"] = ",".join(open_doors) if open_doors else None
                        elif isinstance(overall.doors, str):
                            vs_data["doors_open"] = overall.doors
                        if isinstance(overall.windows, list):
                            open_wins = [w.name for w in overall.windows if w.status and "open" in str(w.status).lower()]
                            vs_data["windows_open"] = ",".join(open_wins) if open_wins else None
                        elif isinstance(overall.windows, str):
                            vs_data["windows_open"] = overall.windows
                        if isinstance(overall.lights, list):
                            on_lights = [lt.name for lt in overall.lights if lt.status and lt.status.lower() != "off"]
                            vs_data["lights_on"] = ",".join(on_lights) if on_lights else None
                        elif isinstance(overall.lights, str):
                            vs_data["lights_on"] = overall.lights
                    # Extend the previous row's last_date if the state is unchanged
                    # (avoids thousands of zero-duration rows; keeps durations accurate).
                    # Only extend if the previous row is recent (within max_gap_s seconds).
                    prev_vs = await session.execute(
                        select(VehicleState)
                        .where(VehicleState.user_vehicle_id == user_vehicle_id)
                        .order_by(VehicleState.first_date.desc())
                        .limit(1)
                    )
                    prev_vs_row = prev_vs.scalar_one_or_none()
                    if (
                        prev_vs_row is not None
                        and prev_vs_row.state == _vs_state
                        and (now - prev_vs_row.last_date).total_seconds() <= max_gap_s
                    ):
                        await session.execute(
                            update(VehicleState)
                            .where(VehicleState.id == prev_vs_row.id)
                            .values(
                                last_date=now,
                                doors_locked=vs_data.get("doors_locked"),
                                doors_open=vs_data.get("doors_open"),
                                windows_open=vs_data.get("windows_open"),
                                lights_on=vs_data.get("lights_on"),
                            )
                        )
                    else:
                        session.add(VehicleState(**vs_data))

                # --- Position ---
                if not vehicle.incognito_mode and position and position.positions:
                    for pos in position.positions:
                        if pos.gps_coordinates:
                            session.add(VehiclePosition(
                                user_vehicle_id=user_vehicle_id,
                                captured_at=now,
                                latitude=pos.gps_coordinates.latitude,
                                longitude=pos.gps_coordinates.longitude,
                                elevation_m=elevation_m,
                                outside_temp_celsius=temp_c,
                                weather_condition=weather_code,
                            ))
                            break

                # --- Air conditioning ---
                if ac_resp:
                    ac_data: dict = {
                        "user_vehicle_id": user_vehicle_id,
                        "captured_at": now,
                        "state": ac_resp.state,
                        "window_heating_enabled": ac_resp.window_heating_enabled,
                        "steering_wheel_position": ac_resp.steering_wheel_position,
                    }
                    if ac_resp.target_temperature:
                        ac_data["target_temp_celsius"] = ac_resp.target_temperature.celsius
                    if ac_resp.outside_temperature:
                        ac_data["outside_temp_celsius"] = ac_resp.outside_temperature.celsius
                    if ac_resp.seat_heating_activated:
                        ac_data["seat_heating_front_left"] = ac_resp.seat_heating_activated.front_left
                        ac_data["seat_heating_front_right"] = ac_resp.seat_heating_activated.front_right
                    session.add(AirConditioningState(**ac_data))

                # --- Maintenance ---
                if maint_resp:
                    session.add(MaintenanceReport(
                        user_vehicle_id=user_vehicle_id,
                        captured_at=now,
                        mileage_in_km=maint_resp.mileage_in_km,
                        inspection_due_in_days=maint_resp.inspection_due_in_days,
                        inspection_due_in_km=maint_resp.inspection_due_in_km,
                        oil_service_due_in_days=maint_resp.oil_service_due_in_days,
                        oil_service_due_in_km=maint_resp.oil_service_due_in_km,
                    ))
                    if maint_resp.mileage_in_km is not None:
                        session.add(OdometerReading(
                            user_vehicle_id=user_vehicle_id,
                            captured_at=now,
                            mileage_in_km=maint_resp.mileage_in_km,
                        ))

                # --- BatteryHealth: source from driving-range, not vehicle-status. ---
                #
                # Background: this block previously read `status_resp.overall.battery`
                # (the Skoda vehicle-status endpoint). That field was removed in
                # newer myskoda releases — the 2026-05-07 fix wrapped the lookup in
                # getattr() so the collector stopped crashing, but it then silently
                # skipped the BatteryHealth write for every poll on every vehicle.
                # As a result, no battery_health rows have been written since
                # 2026-05-05 (2 months of data lost).
                #
                # Fix: source SOC from `driving.primary_engine_range.current_so_c_in_percent`
                # (driving-range endpoint, loaded earlier in this poll). When the
                # upstream myskoda library or Skoda API exposes richer battery data
                # (cell voltages, temps, soh), wire it here too.
                #
                # Other fields (cell voltages, cell temps, imbalance) are not exposed
                # by Skoda's current API. Twelve-volt and degradation fields are also
                # not exposed — left NULL with a comment so future schema audits see
                # the intent.
                _driving_soc: int | None = None
                if driving and driving.primary_engine_range:
                    _driving_soc = driving.primary_engine_range.current_so_c_in_percent
                _charging_soc: int | None = None
                if charging and getattr(charging, "battery", None) is not None:
                    _charging_soc = charging.battery.state_of_charge_in_percent
                _soc: int | None = _driving_soc if _driving_soc is not None else _charging_soc
                # Škoda's API exposes none of the battery_health columns (SoH, cell voltages, 12 V,
                # temperatures); the SoC seen above is stored by the charging/driving-range rows.
                # Until a source exists, no row is written: an all-NULL row per poll (100,560 of
                # them on production by 2026-12-15) is noise for every reader of this table.
                if _soc is None:
                    logger.debug("No SOC in driving-range or charging for %s this poll", user_vehicle_id)

                # --- PowerUsage: only write when charging (Skoda provides charge_power_kw) ---
                if is_charging and charging and charging.status:
                    session.add(PowerUsage(
                        user_vehicle_id=user_vehicle_id,
                        captured_at=now,
                        total_power_kw=charging.status.charge_power_in_kw,
                        # Motor / HVAC / auxiliary — not exposed by Skoda API
                        motor_power_kw=None,
                        hvac_power_kw=None,
                        auxiliary_power_kw=None,
                        battery_heater_power_kw=None,
                    ))

                # --- ChargingCurve: only write when charging with real power data ---
                if is_charging and charging and charging.status and charging.status.battery:
                    soc_pct = charging.status.battery.state_of_charge_in_percent
                    if soc_pct is not None and charging.status.charge_power_in_kw is not None:
                        # Going-forward population of charging_curves.session_id
                        # (data dependency for the per-session analytics rewrite).
                        #
                        # The parent ChargingSession is created/closed asynchronously
                        # by process_completed_trips_and_charges() AFTER each poll
                        # commits. By the time charging is ongoing, the open session
                        # (session_end IS NULL) created by a prior poll already exists,
                        # so we can stamp session_id directly at insert time. Wrapped
                        # so a lookup failure never breaks collection.
                        #
                        # The very first curve(s) of a session may land before its
                        # session row exists; those are caught by the backfill UPDATE
                        # below once the session has been created.
                        curve_session_id = None
                        try:
                            open_sess_res = await session.execute(
                                select(ChargingSession.id)
                                .where(
                                    ChargingSession.user_vehicle_id == user_vehicle_id,
                                    ChargingSession.session_end.is_(None),
                                )
                                .order_by(ChargingSession.session_start.desc())
                                .limit(1)
                            )
                            curve_session_id = open_sess_res.scalar_one_or_none()
                        except Exception as e:
                            logger.warning("Could not resolve open ChargingSession for curve link (%s): %s", user_vehicle_id, e)

                        session.add(ChargingCurve(
                            user_vehicle_id=user_vehicle_id,
                            captured_at=now,
                            session_id=curve_session_id,
                            soc_pct=soc_pct,
                            power_kw=charging.status.charge_power_in_kw,
                            # Voltage / current / temps — not exposed by Skoda API
                            voltage_v=None,
                            current_a=None,
                            battery_temp_celsius=getattr(charging.status.battery, "temperature", None),
                            charger_temp_celsius=None,
                        ))

                        # Backfill: link any still-unlinked curves for this vehicle
                        # that fall within the open session's window. Catches the
                        # first curve(s) inserted before the session row existed.
                        if curve_session_id is not None:
                            try:
                                open_bounds_res = await session.execute(
                                    select(ChargingSession.session_start)
                                    .where(ChargingSession.id == curve_session_id)
                                )
                                sess_start = open_bounds_res.scalar_one_or_none()
                                if sess_start is not None:
                                    await session.execute(
                                        update(ChargingCurve)
                                        .where(
                                            ChargingCurve.session_id.is_(None),
                                            ChargingCurve.user_vehicle_id == user_vehicle_id,
                                            ChargingCurve.captured_at >= sess_start,
                                            ChargingCurve.captured_at <= now,
                                        )
                                        .values(session_id=curve_session_id)
                                    )
                            except Exception as e:
                                logger.warning("Curve session_id backfill failed for %s: %s", user_vehicle_id, e)

                # --- Legacy Grafana metrics ---
                if is_charging and charging and charging.status and charging.status.charge_power_in_kw is not None:
                    await _update_or_insert_duration_state(
                        session, ChargingPower, user_vehicle_id,
                        match_keys={"power": charging.status.charge_power_in_kw},
                        volatile_keys=[],
                        now=now,
                        max_gap_s=max_gap_s,
                        power=charging.status.charge_power_in_kw,
                    )

                if driving and driving.primary_engine_range and driving.total_range_in_km is not None:
                    soc = float(driving.primary_engine_range.current_so_c_in_percent or 100)
                    if soc > 0 and drive_obj:
                        est_full = float(driving.total_range_in_km) / (soc / 100.0)
                        
                        # Calculate accurate consumption (kWh/100km) from estimated full range and battery capacity
                        capacity_kwh = vehicle.battery_capacity_kwh if vehicle.battery_capacity_kwh else 77.0
                        consumption_val = None
                        if est_full > 0 and capacity_kwh > 0:
                            consumption_val = (capacity_kwh / est_full) * 100
                        
                        # DriveRangeEstimatedFull: scoped by drive_id (no user_vehicle_id column)
                        await _update_or_insert_duration_state(
                            session=session,
                            model_cls=DriveRangeEstimatedFull,
                            user_vehicle_id=user_vehicle_id,
                            match_keys={"range_estimated_full": est_full},
                            volatile_keys=[],
                            now=now,
                            max_gap_s=max_gap_s,
                            extra_filter=(DriveRangeEstimatedFull.drive_id == drive_obj.id),
                            drive_id=drive_obj.id,
                            range_estimated_full=est_full,
                        )
                        # DriveConsumption: scoped by drive_id (no user_vehicle_id column)
                        await _update_or_insert_duration_state(
                            session=session,
                            model_cls=DriveConsumption,
                            user_vehicle_id=user_vehicle_id,
                            match_keys={},
                            volatile_keys=["temperature_celsius", "consumption"],
                            now=now,
                            max_gap_s=max_gap_s,
                            extra_filter=(DriveConsumption.drive_id == drive_obj.id),
                            drive_id=drive_obj.id,
                            consumption=consumption_val,
                            temperature_celsius=temp_c,
                        )

                if ac_resp and ac_resp.state:
                    await _update_or_insert_duration_state(
                        session, ClimatizationState, user_vehicle_id,
                        match_keys={"state": ac_resp.state},
                        volatile_keys=[],
                        now=now,
                        max_gap_s=max_gap_s,
                        state=ac_resp.state,
                    )

                if temp_c is not None:
                    await _update_or_insert_duration_state(
                        session, OutsideTemperature, user_vehicle_id,
                        match_keys={"outside_temperature": temp_c},
                        volatile_keys=[],
                        now=now,
                        max_gap_s=max_gap_s,
                        outside_temperature=temp_c,
                    )

                # Extract battery temperature from status endpoint
                battery_temp = None
                _overall_batt2 = getattr(status_resp.overall, 'battery', None) if status_resp and status_resp.overall else None
                if _overall_batt2 is not None:
                    battery_temp = getattr(_overall_batt2, "temperature", None)

                if battery_temp is not None:
                    await _update_or_insert_duration_state(
                        session, BatteryTemperature, user_vehicle_id,
                        match_keys={"battery_temperature": battery_temp},
                        volatile_keys=[],
                        now=now,
                        max_gap_s=max_gap_s,
                        battery_temperature=battery_temp,
                    )

                # ── Raw API payload archive ─────────────────────────────────
                # Serialize every response (pydantic → dict) and store as JSONB.
                # NULL columns = endpoint was not called or returned an error.
                def _to_raw(obj) -> dict | None:
                    if obj is None:
                        return None
                    if isinstance(obj, dict):
                        return obj
                    try:
                        return obj.model_dump(mode="json")
                    except Exception:
                        try:
                            return obj.__dict__
                        except Exception:
                            return None

                if settings.collect_raw_data:
                    session.add(CollectorRawResponse(
                        user_vehicle_id=user_vehicle_id,
                        captured_at=now,
                        raw_connection_status=_to_raw(conn_resp),
                        raw_vehicle_status=_to_raw(status_resp),
                        raw_charging=_to_raw(charging),
                        raw_driving_range=_to_raw(driving),
                        raw_position=_to_raw(position),
                        raw_air_conditioning=_to_raw(ac_resp),
                        raw_maintenance=_to_raw(maint_resp),
                        raw_warning_lights=_to_raw(warning_lights_resp),
                        raw_garage_vehicle=None,
                        raw_vehicle_renders=None,
                    ))

                # ── Commit & update timestamp ───────────────────────────────
                cs.last_fetch_at = now
                # Connection-health: in the ACTIVE path we reached Škoda (the step-1
                # connection probe returned), so this records success / clears any prior
                # failure — unless a data call returned 401/403, which flags auth_failed.
                _apply_health(cs, conn_resp is not None, cycle_errors, now)
                await session.commit()
                logger.info("Collection complete for vehicle %s (ACTIVE full fetch)", user_vehicle_id)

                # Async analytics in background
                task = asyncio.create_task(process_completed_trips_and_charges(user_vehicle_id))
                self._background_tasks.add(task)
                task.add_done_callback(self._handle_task_result)

                # ── Re-queue RAG embeddings for this vehicle ────────────────
                # Fresh telemetry just landed, so the registered content builders
                # now have new source data. Enqueue each registered content_type
                # for re-embedding. The worker drains the queue and upserts into
                # ai_embeddings (idempotent on content_type+content_id+chunk_index).
                # Guarded so a queueing failure NEVER breaks the collection poll.
                if settings.embedding_worker_enabled:
                    try:
                        from app.services.ai_embeddings import queue_content
                        from app.services.embedding_builders import CONTENT_TYPES
                        # v1.1.3 fix/embedding-producer-guard: enqueue unconditionally.
                        # The 'no source data' check is now done by the embedding worker
                        # (see app/services/embedding_worker.py:process_one), which runs
                        # the same builder anyway when processing the queue. Doing the
                        # check here too doubled the DB load on every poll without
                        # any benefit — PR Agent #167 perf concern.
                        # The worker treats 'no source data' as a PERMANENT failure
                        # and deletes the queue row immediately, so the queue stays
                        # clean without an infinite enqueue→fail→re-enqueue loop.
                        for ct, (prefix, _builder) in CONTENT_TYPES.items():
                            # _builder intentionally unused — worker runs it. See comment above.
                            del _builder
                            await queue_content(
                                session,
                                user_id=vehicle.user_id,
                                content_type=ct,
                                content_id=f"{prefix}:{user_vehicle_id}",
                                vehicle_id=user_vehicle_id,
                            )
                        await session.commit()
                    except Exception:
                        logger.warning(
                            "Failed to enqueue embeddings for vehicle %s",
                            user_vehicle_id, exc_info=True,
                        )

                # ABRP: push an active snapshot built from this cycle's fetches.
                # Guarded so ABRP never breaks collection.
                try:
                    active_snap = self._build_active_abrp_snapshot(
                        now=now,
                        vehicle=vehicle,
                        charging=charging,
                        driving=driving,
                        position=position,
                        ac_resp=ac_resp,
                        maint_resp=maint_resp,
                        conn_resp=conn_resp,
                        is_charging=bool(is_charging),
                        car_active=bool(car_active),
                        temp_c=temp_c,
                        elevation_m=elevation_m,
                        battery_temp=battery_temp,
                    )
                    await self._maybe_push_abrp(session, vehicle, active_snap)
                except Exception:
                    logger.warning("ABRP active snapshot failed for %s", user_vehicle_id, exc_info=True)

            except Exception:
                logger.exception("Collection failed for vehicle %s", user_vehicle_id)
                await session.rollback()
            finally:
                await api.close()

    def _handle_task_result(self, task: asyncio.Task) -> None:
        self._background_tasks.discard(task)
        if not task.cancelled() and task.exception():
            logger.error("Background task failed with exception: %s", task.exception(), exc_info=task.exception())

    # ── ABRP outbound telemetry ────────────────────────────────────────────

    # ── Official MyŠkoda Public API (v1.3.0) ─────────────────────────────────

    async def _try_collect_public(
        self, session, vehicle: UserVehicle, force: bool = False
    ) -> bool:
        """One official GET snapshot. Returns True if handled (success or clean fail)."""
        user = vehicle.user
        # Prefer per-car API key (connector_config.api_key), then account-level key.
        vehicle_api_key = None
        if vehicle.connector_config_encrypted:
            try:
                cfg = json.loads(decrypt_field(vehicle.connector_config_encrypted))
                vehicle_api_key = cfg.get("api_key")
            except Exception:
                vehicle_api_key = None
        account_key = getattr(user, "skoda_public_api_key_encrypted", None) if user else None
        if not vehicle_api_key and not account_key:
            return False
        pref = (vehicle.telemetry_source or "auto").lower()
        if pref == "legacy":
            pref = "login"
        # Public is used when selected, or auto without Login (Login wins in auto).
        if pref == "login" and not force:
            return False
        if pref not in ("public", "auto") and not force:
            return False

        vin = decrypt_field(vehicle.vin_encrypted)
        api_key = vehicle_api_key or decrypt_field(account_key)
        client = SkodaPublicAPIClient(api_key)
        try:
            resp, meta = await client.get_vehicle_snapshot(vin)
        except Exception as exc:
            user_msg = getattr(exc, "user_message", None) or str(exc)
            logger.warning(
                "Public Škoda API failed for %s: %s", vehicle.id, user_msg,
            )
            user.skoda_public_last_error = user_msg[:512]
            try:
                await session.commit()
            except Exception:
                await session.rollback()
            return pref == "public"
        finally:
            await client.close()

        now = datetime.now(UTC)
        from app.services.skoda_normalize import snapshot_from_public

        snap = snapshot_from_public(resp, now=now, vin=vin)
        try:
            await self._persist_public_snapshot(session, vehicle, snap)
            # Keep Settings' "Last fetch" current for Public-API-only cars. The Login full-fetch
            # path stamps last_fetch_at; without this the label stays stale (showing the last
            # MyŠkoda-Login fetch) while Public snapshots keep arriving (#246).
            cs_for_fetch = getattr(vehicle, "connector_session", None)
            if cs_for_fetch is not None:
                cs_for_fetch.last_fetch_at = now
            expires = parse_expires_at(meta)
            if expires and user.skoda_public_key_expires_at != expires:
                user.skoda_public_key_expires_at = expires
            if user.skoda_public_last_error:
                user.skoda_public_last_error = None
            await session.commit()
            logger.info(
                "Public Škoda snapshot ok vehicle=%s soc=%s moving=%s rate_left=%s",
                vehicle.id, snap.soc, snap.is_moving, meta.rate_limit_remaining,
            )
            # Same as the Login path: derive trips / charging sessions from the data just
            # stored. Without this a Public-API-only vehicle never gets trips (#204).
            task = asyncio.create_task(process_completed_trips_and_charges(vehicle.id))
            self._background_tasks.add(task)
            task.add_done_callback(self._handle_task_result)
            return True
        except Exception:
            logger.warning("Public snapshot persist failed for %s", vehicle.id, exc_info=True)
            await session.rollback()
            return pref == "public"

    async def _persist_public_snapshot(
        self, session, vehicle: UserVehicle, snap: NormalizedSnapshot
    ) -> None:
        """Write a normalized official snapshot into the usual telemetry tables."""
        vid = vehicle.id
        now = snap.captured_at
        max_gap_s = max(vehicle.active_interval_seconds * 3, 300)

        if snap.is_online is not None:
            session.add(ConnectionState(
                user_vehicle_id=vid,
                captured_at=now,
                is_online=snap.is_online,
                # Škoda omits blocks it has no data for: that is unknown (NULL), not parked.
                in_motion=snap.is_moving,
                ignition_on=snap.is_moving,
            ))
            self._last_connection_state[vid] = snap.is_online

        if snap.charge_state:
            await _update_or_insert_duration_state(
                session, ChargingState, vid,
                match_keys={"state": snap.charge_state},
                volatile_keys=["charge_power_kw", "battery_pct", "remaining_range_m", "target_soc_pct"],
                now=now,
                max_gap_s=max_gap_s,
                state=snap.charge_state,
                charge_type=snap.charge_type,
                charge_power_kw=snap.charge_power_kw,
                battery_pct=int(snap.soc) if snap.soc is not None else None,
                remaining_range_m=int(snap.remaining_range_m) if snap.remaining_range_m is not None else None,
                target_soc_pct=int(snap.target_soc) if snap.target_soc is not None else None,
            )

        # DriveLevel/DriveRange are chart points under one sample Drive — never a
        # trip per poll. Only record while the car is Active-like (moving or really
        # charging); parked SoC lives in ChargingState.battery_pct.
        if snap.soc is not None and (
            snap.is_moving
            or is_actively_charging(snap.charge_state, snap.charge_power_kw)
        ):
            drive_obj = await _get_or_create_sample_drive(
                session, vid, drive_id="official", type="electric"
            )
            await _append_drive_level(
                session,
                drive_obj,
                level=float(snap.soc),
                ts=now,
                max_gap_s=max_gap_s,
            )
            if snap.remaining_range_m is not None:
                await _append_drive_range(
                    session,
                    drive_obj,
                    range_km=float(snap.remaining_range_m) / 1000.0,
                    ts=now,
                    max_gap_s=max_gap_s,
                )

        if snap.odometer_km is not None:
            session.add(OdometerReading(
                user_vehicle_id=vid,
                captured_at=now,
                mileage_in_km=snap.odometer_km,
            ))

        # Every SoC the Public API reports is kept as its own immutable point (#247).
        _record_battery_level(session, vid, now, snap.soc, "public")

        if not vehicle.incognito_mode and snap.lat is not None and snap.lon is not None:
            session.add(VehiclePosition(
                user_vehicle_id=vid,
                captured_at=now,
                latitude=snap.lat,
                longitude=snap.lon,
                outside_temp_celsius=snap.outside_temp_c,
            ))

        if snap.hvac_state or snap.hvac_setpoint_c is not None:
            session.add(AirConditioningState(
                user_vehicle_id=vid,
                captured_at=now,
                state=snap.hvac_state,
                target_temp_celsius=snap.hvac_setpoint_c,
                outside_temp_celsius=snap.outside_temp_c,
            ))

        # ── Smart-poll activity from official snapshot ─────────────────────
        # IN_MOTION is not the only signal: charging, HVAC, and odometer
        # movement must also flip the job to the Active interval (e.g. 3 min).
        charge_power = snap.charge_power_kw or 0.0
        charging_now = bool(
            snap.is_moving
            or charge_power > 0
            or (snap.charge_state or "").upper() in ("CHARGING", "CHARGE")
            or (snap.hvac_state or "").upper() in ("ON", "HEATING", "COOLING", "VENTILATION")
        )
        last_odo = self._last_odometer_km.get(vid)
        odo_moved = (
            snap.odometer_km is not None
            and last_odo is not None
            and snap.odometer_km > last_odo + 0.2
        )
        if snap.odometer_km is not None:
            self._last_odometer_km[vid] = snap.odometer_km

        # Position change is a strong motion signal when state is missing/stale.
        last_pos = self._last_position.get(vid)
        pos_moved = False
        if snap.lat is not None and snap.lon is not None:
            if last_pos is not None:
                dlat = abs(snap.lat - last_pos[0])
                dlon = abs(snap.lon - last_pos[1])
                pos_moved = dlat > 0.0003 or dlon > 0.0003  # ~30 m+
            self._last_position[vid] = (snap.lat, snap.lon)

        active = charging_now or odo_moved or pos_moved or bool(snap.is_moving)
        self._note_vehicle_activity(
            vid,
            vehicle,
            active=active,
            reason=(
                f"public snap moving={snap.is_moving} chg={charging_now} "
                f"odo_moved={odo_moved} pos_moved={pos_moved}"
            ),
        )

    async def _flush_abrp_outbox(self) -> None:
        try:
            async with async_session() as session:
                await flush_outbox(session)
        except Exception:
            logger.warning("ABRP outbox flush failed", exc_info=True)

    async def _maybe_push_abrp(self, session, vehicle: UserVehicle, snapshot: AbrpSnapshot) -> None:
        """Enqueue one ABRP datapoint. Never raises — collection must not break."""
        try:
            await push_vehicle_tlm(session, vehicle, snapshot)
        except Exception:
            logger.warning("ABRP push failed for vehicle %s", vehicle.id, exc_info=True)

    @staticmethod
    def _build_active_abrp_snapshot(
        *,
        now: datetime,
        vehicle: UserVehicle,
        charging,
        driving,
        position,
        ac_resp,
        maint_resp,
        conn_resp,
        is_charging: bool,
        car_active: bool,
        temp_c,
        elevation_m,
        battery_temp=None,
    ) -> AbrpSnapshot:
        snap = AbrpSnapshot(now=now, capacity_kwh=vehicle.battery_capacity_kwh)
        snap.is_charging = bool(is_charging)
        snap.is_parked = not car_active

        if charging and charging.status:
            st = charging.status
            snap.charge_power_kw = st.charge_power_in_kw
            snap.charge_type = st.charge_type
            if st.battery is not None:
                if st.battery.state_of_charge_in_percent is not None:
                    snap.soc = float(st.battery.state_of_charge_in_percent)
                if st.battery.remaining_cruising_range_in_meters is not None:
                    snap.remaining_range_m = float(st.battery.remaining_cruising_range_in_meters)
                batt_t = getattr(st.battery, "temperature", None)
                if batt_t is not None:
                    snap.batt_temp_c = float(batt_t)

        if snap.soc is None and driving and driving.primary_engine_range:
            pr = driving.primary_engine_range
            if pr.current_so_c_in_percent is not None:
                snap.soc = float(pr.current_so_c_in_percent)
            if pr.remaining_range_in_km is not None:
                snap.range_km = float(pr.remaining_range_in_km)
            elif driving.total_range_in_km is not None:
                snap.range_km = float(driving.total_range_in_km)

        if position and position.positions:
            for pos in position.positions:
                if pos.type == "VEHICLE" and pos.gps_coordinates:
                    snap.lat = pos.gps_coordinates.latitude
                    snap.lon = pos.gps_coordinates.longitude
                    break

        snap.elevation_m = elevation_m
        snap.ext_temp_c = temp_c
        if snap.ext_temp_c is None and ac_resp and ac_resp.outside_temperature:
            snap.ext_temp_c = ac_resp.outside_temperature.celsius
        if ac_resp and ac_resp.target_temperature:
            snap.hvac_setpoint_c = ac_resp.target_temperature.celsius
        if maint_resp and maint_resp.mileage_in_km is not None:
            snap.odometer_km = float(maint_resp.mileage_in_km)
        if battery_temp is not None and snap.batt_temp_c is None:
            snap.batt_temp_c = float(battery_temp)
        return snap

    @staticmethod
    async def _build_parked_abrp_snapshot(session, *, now: datetime, vehicle: UserVehicle, conn_resp) -> AbrpSnapshot:
        """Reduced snapshot for parked cycles: last-known SOC/odometer + is_parked=1."""
        from app.models.telemetry import ChargingState, DriveLevel, OdometerReading

        snap = AbrpSnapshot(now=now, capacity_kwh=vehicle.battery_capacity_kwh)
        snap.is_parked = True
        snap.is_charging = False

        # Latest SOC: prefer ChargingState, fall back to DriveLevel
        row = await session.execute(
            select(ChargingState.battery_pct, ChargingState.remaining_range_m, ChargingState.charge_power_kw, ChargingState.state)
            .where(ChargingState.user_vehicle_id == vehicle.id)
            .order_by(ChargingState.last_date.desc())
            .limit(1)
        )
        cs_row = row.first()
        if cs_row is not None:
            if cs_row[0] is not None:
                snap.soc = float(cs_row[0])
            if cs_row[1] is not None:
                snap.remaining_range_m = float(cs_row[1])
            state = (cs_row[3] or "").upper()
            if state == "CHARGING":
                snap.is_charging = True
                snap.is_parked = False
                snap.charge_power_kw = cs_row[2]

        if snap.soc is None:
            row = await session.execute(
                select(DriveLevel.level)
                .where(DriveLevel.user_vehicle_id == vehicle.id)
                .order_by(DriveLevel.last_date.desc())
                .limit(1)
            )
            level = row.scalar_one_or_none()
            if level is not None:
                snap.soc = float(level)

        row = await session.execute(
            select(OdometerReading.mileage_in_km)
            .where(OdometerReading.user_vehicle_id == vehicle.id)
            .order_by(OdometerReading.captured_at.desc())
            .limit(1)
        )
        odo = row.scalar_one_or_none()
        if odo is not None:
            snap.odometer_km = float(odo)

        return snap

    def register_vehicle(self, user_vehicle_id: UUID, interval: int, run_now: bool = True) -> None:
        job_id = f"collect_{user_vehicle_id}"
        self._suspended_logged.discard(user_vehicle_id)
        if self._scheduler.get_job(job_id):
            self._scheduler.remove_job(job_id)
        first_run = datetime.now(UTC) + (timedelta(0) if run_now else timedelta(seconds=interval))
        self._scheduler.add_job(
            self.collect_vehicle,
            "interval",
            seconds=interval,
            args=[user_vehicle_id],
            id=job_id,
            replace_existing=True,
            max_instances=1,
            misfire_grace_time=60,
            next_run_time=first_run,
        )
        logger.info(
            "Registered collection job %s every %ds (first run %s)",
            job_id, interval, "NOW" if run_now else f"in {interval}s",
        )

    def update_vehicle_intervals(
        self,
        user_vehicle_id: UUID,
        active_interval: int,
        parked_interval: int,
    ) -> None:
        """Apply DB interval settings without clobbering an Active job.

        vehicle_updated used to re-register at parked_interval_seconds, which
        knocked live Active polling back to the parked rate (full fetches at the
        wrong cadence).
        """
        job_id = f"collect_{user_vehicle_id}"
        job = self._scheduler.get_job(job_id)
        if job is None:
            self.register_vehicle(user_vehicle_id, parked_interval)
            return
        current = self._get_job_interval_seconds(job_id) or parked_interval
        desired = active_interval if self._poll_mode.get(user_vehicle_id) == "active" else parked_interval
        if current != desired:
            self._scheduler.reschedule_job(job_id, trigger="interval", seconds=desired)
            logger.info(
                "Updated job %s interval %ds → %ds (mode=%s)",
                job_id, current, desired, self._poll_mode.get(user_vehicle_id, "sleep"),
            )

    def unregister_vehicle(self, user_vehicle_id: UUID) -> None:
        job_id = f"collect_{user_vehicle_id}"
        if self._scheduler.get_job(job_id):
            self._scheduler.remove_job(job_id)
            logger.info("Unregistered collection job %s", job_id)
        self._auth_paused.discard(user_vehicle_id)
        self._suspended_logged.discard(user_vehicle_id)
        # Drop per-vehicle tracking so removed cars cannot leak memory.
        self._poll_mode.pop(user_vehicle_id, None)
        self._sleep_ticks.pop(user_vehicle_id, None)
        self._ac_probe_hold.pop(user_vehicle_id, None)
        self._last_connection_state.pop(user_vehicle_id, None)
        self._stale_active_counters.pop(user_vehicle_id, None)
        self._last_odometer_km.pop(user_vehicle_id, None)
        self._last_position.pop(user_vehicle_id, None)


async def _get_or_create_sample_drive(
    session,
    user_vehicle_id: UUID,
    *,
    drive_id: str,
    type: str | None = None,
) -> Drive:
    """Stable sample container for DriveLevel/DriveRange — not a trip per poll."""
    result = await session.execute(
        select(Drive).where(
            Drive.user_vehicle_id == user_vehicle_id,
            Drive.drive_id == drive_id,
        )
    )
    drive = result.scalar_one_or_none()
    if drive is None:
        drive = Drive(user_vehicle_id=user_vehicle_id, drive_id=drive_id, type=type)
        session.add(drive)
        await session.flush()
    return drive


async def _append_drive_level(
    session,
    drive: Drive,
    *,
    level: float,
    ts: datetime,
    max_gap_s: int,
) -> None:
    """Append a SoC point; merge into the last sample when unchanged within max_gap."""
    result = await session.execute(
        select(DriveLevel)
        .where(DriveLevel.drive_id == drive.id)
        .order_by(DriveLevel.first_date.desc())
        .limit(1)
    )
    last = result.scalar_one_or_none()
    if (
        last is not None
        and last.level == level
        and last.first_date is not None
        and (ts - last.first_date).total_seconds() <= max_gap_s
    ):
        last.last_date = max(last.last_date or ts, ts)
        return
    session.add(DriveLevel(drive_id=drive.id, first_date=ts, last_date=ts, level=level))


async def _append_drive_range(
    session,
    drive: Drive,
    *,
    range_km: float,
    ts: datetime,
    max_gap_s: int,
) -> None:
    """Append a range point; merge into the last sample when unchanged within max_gap."""
    result = await session.execute(
        select(DriveRange)
        .where(DriveRange.drive_id == drive.id)
        .order_by(DriveRange.first_date.desc())
        .limit(1)
    )
    last = result.scalar_one_or_none()
    if (
        last is not None
        and last.range_km == range_km
        and last.first_date is not None
        and (ts - last.first_date).total_seconds() <= max_gap_s
    ):
        last.last_date = max(last.last_date or ts, ts)
        return
    session.add(DriveRange(drive_id=drive.id, first_date=ts, last_date=ts, range_km=range_km))


async def _update_or_insert_duration_state(
    session,
    model_cls,
    user_vehicle_id: UUID,
    match_keys: dict,
    volatile_keys: list[str],
    now: datetime,
    max_gap_s: int,
    extra_filter=None,
    **kwargs,
) -> None:
    """Upsert helper for duration-state tables (first_date / last_date pattern).

    If the most recent row for `user_vehicle_id` matches all `match_keys` and its
    `last_date` is within `max_gap_s` seconds of `now`, we UPDATE its `last_date`
    and any `volatile_keys` fields (e.g. charge_power_kw, battery_pct).
    Otherwise, we INSERT a new row with first_date=now, last_date=now, plus all
    kwargs as column values.

    Args:
        session:         SQLAlchemy async session.
        model_cls:       ORM model class (e.g. ChargingState).
        user_vehicle_id: FK for the owner vehicle.
        match_keys:      Dict of column_name → value that must match to consider
                         the row "the same state" (e.g. {"state": "READY_FOR_CHARGING"}).
        volatile_keys:   List of column names to refresh on UPDATE (e.g. battery_pct).
        now:             Current UTC timestamp.
        max_gap_s:       Max age of last_date (seconds) before we start a new row.
        extra_filter:    Optional additional SQLAlchemy WHERE clause (e.g. for
                         drive_id-scoped tables that lack user_vehicle_id).
        **kwargs:        Full set of column values for a new INSERT row.
    """
    # Build the query for the most recent row
    pk_col = getattr(model_cls, "user_vehicle_id", None)
    query = select(model_cls)
    if pk_col is not None:
        query = query.where(model_cls.user_vehicle_id == user_vehicle_id)
    if extra_filter is not None:
        query = query.where(extra_filter)
    query = query.order_by(model_cls.first_date.desc()).limit(1)

    result = await session.execute(query)
    prev = result.scalar_one_or_none()

    # Check if we can extend the existing row
    if prev is not None:
        gap = (now - prev.last_date).total_seconds()
        
        # Float-safe comparison
        keys_match = True
        for k, v in match_keys.items():
            prev_val = getattr(prev, k, object())
            if isinstance(prev_val, float) and isinstance(v, (float, int)):
                if abs(prev_val - v) >= 1e-5:
                    keys_match = False
                    break
            elif prev_val != v:
                keys_match = False
                break

        if keys_match and gap <= max_gap_s:
            update_vals: dict = {"last_date": now}
            for vk in volatile_keys:
                if vk in kwargs:
                    update_vals[vk] = kwargs[vk]
            await session.execute(
                update(model_cls)
                .where(model_cls.id == prev.id)
                .values(**update_vals)
            )
            return

    # No matching row or gap too large — insert fresh
    insert_data = {
        "first_date": now,
        "last_date": now,
        **kwargs,
    }
    if pk_col is not None:
        insert_data["user_vehicle_id"] = user_vehicle_id
        
    session.add(model_cls(**insert_data))


def _login_soc(charging, driving) -> float | None:
    """The SoC a MyŠkoda Login poll reported: the charging block first, the driving-range block as fallback."""
    status = getattr(charging, "status", None)
    battery = getattr(status, "battery", None) if status is not None else None
    soc = getattr(battery, "state_of_charge_in_percent", None) if battery is not None else None
    if soc is None:
        eng = getattr(driving, "primary_engine_range", None) if driving is not None else None
        soc = getattr(eng, "current_so_c_in_percent", None) if eng is not None else None
    return soc


def _record_battery_level(session, user_vehicle_id: UUID, now: datetime, soc, source: str) -> None:
    """Insert one immutable battery_levels row for this poll (#247). Never updates an earlier row:
    the charging-state band keeps being refreshed, this table keeps what the car said at `now`."""
    if soc is None:
        return
    session.add(BatteryLevel(user_vehicle_id=user_vehicle_id, captured_at=now, soc_pct=int(round(float(soc))), source=source))


async def _safe(coro, label: str, vehicle_id: UUID, errors: list | None = None):
    try:
        return await coro
    except Exception as e:
        status_code = e.response.status_code if isinstance(e, httpx.HTTPStatusError) else None
        logger.warning("Failed to fetch %s for vehicle %s", label, vehicle_id, exc_info=True)
        if errors is not None:
            errors.append({"label": label, "status": status_code})
        return None


def _apply_health(cs: ConnectorSession, reached: bool, cycle_errors: list, now: datetime) -> None:
    """Update ConnectorSession health bookkeeping after a collection cycle.

    `reached` = we successfully contacted Škoda this cycle (the connection_status probe returned).
    Auth rejections (401, 403) trigger consecutive_auth_failures and expire the token so the next
    cycle forces a refresh or silent login via SkodaTokenLifecycle.
    Anything else that prevented contact is a transient/server issue surfaced via
    consecutive_failures + last_error_text without forcing reauth.
    """
    auth_rejected_count = sum(1 for e in cycle_errors if e.get("status") in (401, 403, 400))
    has_401 = any(e.get("status") == 401 for e in cycle_errors)

    if auth_rejected_count > 0:
        # 401 means the token/password is wrong — stop immediately and tell the user.
        if has_401 or auth_rejected_count >= 2:
            cs.consecutive_auth_failures = (cs.consecutive_auth_failures or 0) + 1
            cs.status = "auth_failed"
            cs.needs_user_reauth_reason = (
                "Could not log in to MyŠkoda with the saved email and password. "
                "Update your login in Settings → Vehicles → Login."
            )
            cs.last_error_text = "MyŠkoda rejected the saved credentials (HTTP 401/403)."
        else:
            cs.last_error_text = (
                "Single endpoint auth rejection (HTTP 403). Forcing token refresh next cycle."
            )
            cs.token_expires_at = now - timedelta(minutes=5)
            cs.force_login_next = True
        return

    if reached:
        cs.last_success_at = now
        cs.consecutive_failures = 0
        cs.consecutive_auth_failures = 0
        cs.status = "active"
        cs.last_error_text = None
    else:
        cs.consecutive_failures = (cs.consecutive_failures or 0) + 1
        first = next((e for e in cycle_errors if e.get("status")), None)
        if first:
            cs.last_error_text = f"Couldn't reach Škoda ({first['label']}: HTTP {first['status']})"[:255]
        elif cycle_errors:
            cs.last_error_text = f"Couldn't reach Škoda ({cycle_errors[0]['label']})"[:255]
        else:
            cs.last_error_text = "Couldn't reach the Škoda service."
        # Leave cs.status untouched — don't claim "active" when we never made contact.


def _debug_summary(charging, driving, conn_resp) -> dict:
    """Build a small summary of API responses for debug logging."""
    out = {}
    if charging and charging.status:
        st = charging.status
        out["charging"] = {
            "state": getattr(st, "state", None),
            "charge_power_kw": getattr(st, "charge_power_in_kw", None),
            "charge_rate_km_h": getattr(st, "charge_rate_in_kilometers_per_hour", None),
            "remaining_time_min": getattr(st, "remaining_time_to_fully_charged_in_minutes", None),
            "battery_pct": st.battery.state_of_charge_in_percent if getattr(st, "battery", None) else None,
        }
    if driving:
        prim = getattr(driving, "primary_engine_range", None)
        out["driving_range"] = {
            "car_type": getattr(driving, "car_type", None),
            "total_km": getattr(driving, "total_range_in_km", None),
            "primary_soc": prim.current_so_c_in_percent if prim else None,
            "primary_range_km": prim.remaining_range_in_km if prim else None,
        }
    if conn_resp is not None:
        out["connection"] = {
            "unreachable": getattr(conn_resp, "unreachable", None),
            "in_motion": getattr(conn_resp, "in_motion", None),
            "ignition_on": getattr(conn_resp, "ignition_on", None),
        }
    return out
