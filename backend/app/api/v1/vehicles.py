import json
import logging
import uuid
from datetime import UTC, datetime, timedelta

from fastapi import APIRouter, Depends, HTTPException, Query, status
from sqlalchemy import case, func, or_, select, text
from sqlalchemy.dialects import postgresql
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload

from app.api.v1.dependencies import get_current_active_user
from app.config import settings
from app.constants.calibration import VEHICLE_CALIBRATION_DEFAULTS
from app.database import get_db
from app.models.geofence import Geofence  # noqa: F401
from app.models.telemetry import (
    BatteryTemperature,
    ChargingPower,
    AirConditioningState,
    ChargingSession,
    ChargingState,
    ConnectionState,
    DeletedTrip,
    Drive,
    DriveLevel,
    DriveRange,
    MaintenanceReport,
    OdometerReading,
    Trip,
    VehiclePosition,
    VehicleState,
)
from app.models.user import User
from app.models.vehicle import ConnectorSession, UserVehicle
from app.schemas.telemetry import (
    VisitedLocationItem,
    AirConditioningItem,
    BatteryHistoryItem,
    ChargingProviderItem,
    ChargingProviderMerge,
    ChargingProviderMergeResult,
    ChargingSessionItem,
    ChargingSessionPlaceSet,
    ChargingStateItem,
    ConnectionStateItem,
    MaintenanceItem,
    OdometerItem,
    PositionItem,
    RangeHistoryItem,
    StateBandItem,
    StatisticsPeriod,
    TripCreate,
    TripEdit,
    TripGap,
    TripItem,
    TripAnalyticsItem,
    TripElevationStats,
    WLTPResponse,
)
from app.schemas.vehicle import (
    VehicleCreate,
    VehicleDataHealthResponse,
    VehicleResponse,
    VehicleStatusResponse,
    VehicleUpdate,
    VehicleReauth,
    TopPlaceItem,
)
from app.services.cache import invalidate_user_cache, invalidate_vehicle_cache
from app.services.charging_places import assign_place, load_charging_places, load_user_geofences_by_id, place_fields
from app.services.charging_providers import load_user_providers, merge_user_providers
from app.services.crypto import decrypt_field, encrypt_field, hash_field
from app.services.events import publish_vehicle_deleted, publish_vehicle_linked, publish_vehicle_refresh, publish_vehicle_updated
from app.services.external_apis import reverse_geocode_address
from app.services import login_guard, time_budget
from app.services.login_guard import (
    LoginInvalidCredentialsError, LoginRefusedError, LoginThrottledError,
)
from app.services.skoda_lifecycle import apply_refusal_to_stopped_session
from app.services.skoda_auth import SkodaAuthClient

logger = logging.getLogger(__name__)


def _known_energy(value: float | None) -> float | None:
    """A trip that covered distance cannot have used exactly zero energy: a 0 here is a missing value
    (state of charge did not change between two coarse readings), so it is reported as unknown."""
    return value if value is not None and value > 0 else None


def _login_limited(e: "LoginThrottledError") -> HTTPException:
    return HTTPException(status_code=429, detail=str(e), headers={"Retry-After": str(e.retry_after_s)})

router = APIRouter()

# Whitelist of valid IANA timezone strings accepted in SQL AT TIME ZONE.
# Covers all common European, US, and major world zones.
_VALID_TZ_NAMES = frozenset({
    "Africa/Abidjan", "Africa/Cairo", "Africa/Johannesburg", "Africa/Lagos",
    "America/Anchorage", "America/Bogota", "America/Buenos_Aires",
    "America/Chicago", "America/Denver", "America/Halifax", "America/Los_Angeles",
    "America/Mexico_City", "America/New_York", "America/Phoenix", "America/Santiago",
    "America/Sao_Paulo", "America/Toronto", "America/Vancouver",
    "Asia/Bangkok", "Asia/Dubai", "Asia/Hong_Kong", "Asia/Jakarta",
    "Asia/Jerusalem", "Asia/Karachi", "Asia/Kolkata", "Asia/Manila",
    "Asia/Seoul", "Asia/Shanghai", "Asia/Singapore", "Asia/Taipei", "Asia/Tokyo",
    "Atlantic/Reykjavik", "Australia/Brisbane", "Australia/Melbourne",
    "Australia/Perth", "Australia/Sydney", "Europe/Amsterdam", "Europe/Athens",
    "Europe/Belgrade", "Europe/Berlin", "Europe/Bratislava", "Europe/Brussels",
    "Europe/Budapest", "Europe/Bucharest", "Europe/Chisinau", "Europe/Copenhagen",
    "Europe/Dublin", "Europe/Helsinki", "Europe/Istanbul", "Europe/Kiev",
    "Europe/Lisbon", "Europe/London", "Europe/Luxembourg", "Europe/Madrid",
    "Europe/Malta", "Europe/Minsk", "Europe/Moscow", "Europe/Oslo", "Europe/Paris",
    "Europe/Prague", "Europe/Riga", "Europe/Rome", "Europe/Sofia", "Europe/Stockholm",
    "Europe/Tallinn", "Europe/Vienna", "Europe/Vilnius", "Europe/Warsaw",
    "Europe/Zurich", "Pacific/Auckland", "Pacific/Honolulu",
    "UTC", "Etc/UTC",
})


def _tz_for_vehicle(vehicle) -> str:
    """Return a safe, validated timezone string for a vehicle.
    
    Uses vehicle.home_tz if set and in the whitelist.
    Falls back to 'Europe/Vilnius' for any invalid or missing value,
    ensuring no unsanitised input reaches the SQL AT TIME ZONE clause.
    """
    tz = getattr(vehicle, 'home_tz', None) or 'Europe/Vilnius'
    return tz if tz in _VALID_TZ_NAMES else 'Europe/Vilnius'


def _stmt_to_sql(stmt) -> str | None:
    """Compile SQLAlchemy statement to string for debug logging. Returns None on error."""
    try:
        compiled = stmt.compile(dialect=postgresql.dialect(), compile_kwargs={"literal_binds": False})
        return str(compiled)
    except Exception:
        return None


def _log_statistics_query(
    route: str,
    vehicle_id: uuid.UUID,
    *,
    from_date: datetime | None = None,
    to_date: datetime | None = None,
    limit: int | None = None,
    result_count: int | None = None,
    extra: dict | None = None,
    sql: str | None = None,
) -> None:
    """Log query params and result count only when STATISTICS_QUERY_DEBUG=true. Optionally include compiled SQL."""
    if not getattr(settings, "statistics_query_debug", False):
        return
    payload = {
        "route": route,
        "vehicle_id": str(vehicle_id),
        "from_date": from_date.isoformat() if from_date else None,
        "to_date": to_date.isoformat() if to_date else None,
        "limit": limit,
        "result_count": result_count,
    }
    if extra:
        payload["extra"] = extra
    if sql:
        payload["sql"] = sql[:2000] + "..." if len(sql) > 2000 else sql
    logger.info("[STATISTICS_QUERY_DEBUG] %s", json.dumps(payload, default=str))


async def _get_user_vehicle(
    vehicle_id: uuid.UUID, user: User, db: AsyncSession
) -> UserVehicle:
    result = await db.execute(
        select(UserVehicle)
        .where(UserVehicle.id == vehicle_id, UserVehicle.user_id == user.id)
        .options(selectinload(UserVehicle.connector_session))
    )
    vehicle = result.scalar_one_or_none()
    if not vehicle:
        raise HTTPException(status_code=404, detail="Vehicle not found")
    return vehicle


def _vehicle_to_response(v: UserVehicle) -> VehicleResponse:
    cs = v.connector_session
    import json as _json

    cfg: dict = {}
    if v.connector_config_encrypted:
        try:
            cfg = _json.loads(decrypt_field(v.connector_config_encrypted))
        except Exception:
            cfg = {}
    has_login = bool(cfg.get("username") and cfg.get("password"))
    has_api_key = bool(cfg.get("api_key"))
    expires_at = None
    expired = False
    days_left = None
    raw_exp = cfg.get("api_key_expires_at")
    if raw_exp:
        try:
            expires_at = datetime.fromisoformat(str(raw_exp).replace("Z", "+00:00"))
            days_left = max(0, (expires_at - datetime.now(UTC)).days)
            expired = days_left <= 0
        except Exception:
            expires_at = None

    return VehicleResponse(
        id=v.id,
        display_name=v.display_name,
        manufacturer=v.manufacturer,
        model=v.model,
        model_year=v.model_year,
        collection_enabled=v.collection_enabled,
        incognito_mode=v.incognito_mode,
        active_interval_seconds=v.active_interval_seconds,
        parked_interval_seconds=v.parked_interval_seconds,
        wltp_range_km=v.wltp_range_km,
        country_code=v.country_code,
        image_url=v.image_url,
        body_type=v.body_type,
        trim_level=v.trim_level,
        exterior_colour=v.exterior_colour,
        battery_capacity_kwh=v.battery_capacity_kwh,
        max_charging_power_kw=v.max_charging_power_kw,
        engine_power_kw=v.engine_power_kw,
        software_version=v.software_version,
        capabilities=v.capabilities,
        specifications=v.specifications,
        warning_lights=v.warning_lights,
        connector_status=cs.status if cs else None,
        last_fetch_at=cs.last_fetch_at if cs else None,
        last_success_at=cs.last_success_at if cs else None,
        consecutive_failures=cs.consecutive_failures if cs else 0,
        last_error_text=cs.last_error_text if cs else None,
        last_auth_at=cs.last_auth_at if cs else None,
        last_auth_method=cs.last_auth_method if cs else None,
        last_auth_error=cs.last_auth_error if cs else None,
        needs_user_reauth_reason=cs.needs_user_reauth_reason if cs else None,
        secure_mode=cs.secure_mode if cs else True,
        consecutive_auth_failures=cs.consecutive_auth_failures if cs else 0,
        backoff_until=cs.backoff_until if cs else None,
        created_at=v.created_at,
        telemetry_source=v.telemetry_source or "auto",
        has_skoda_login=has_login,
        has_api_key=has_api_key,
        api_key_expires_at=expires_at,
        api_key_expired=expired,
        api_key_expires_in_days=days_left,
    )


@router.get("", response_model=list[VehicleResponse], include_in_schema=False)
@router.get("/", response_model=list[VehicleResponse])
async def list_vehicles(
    user: User = Depends(get_current_active_user),
    db: AsyncSession = Depends(get_db),
):
    result = await db.execute(
        select(UserVehicle)
        .where(UserVehicle.user_id == user.id)
        .options(selectinload(UserVehicle.connector_session))
    )
    return [_vehicle_to_response(v) for v in result.scalars().all()]


@router.post("", response_model=VehicleResponse, status_code=status.HTTP_201_CREATED, include_in_schema=False)
@router.post("/", response_model=VehicleResponse, status_code=status.HTTP_201_CREATED)
async def create_vehicle(
    body: VehicleCreate,
    user: User = Depends(get_current_active_user),
    db: AsyncSession = Depends(get_db),
):
    vin_hash = hash_field(body.vin)
    existing = await db.execute(
        select(UserVehicle).where(UserVehicle.vin_hash == vin_hash)
    )
    other = existing.scalar_one_or_none()
    if other is not None:
        # The same wording whether the VIN is this user's or someone else's: a 409 that only
        # fired for other people's cars would let anyone probe which VINs are on the platform.
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="This VIN cannot be added to this account. If it is your car and it is missing, contact the administrator.",
        ) if other.user_id != user.id else HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Vehicle with this VIN already registered",
        )

    use_official = bool(body.use_official_api) or not (body.skoda_username and body.skoda_password)

    if use_official:
        if not user.skoda_public_api_key_encrypted:
            raise HTTPException(
                status_code=400,
                detail=(
                    "Save your MyŠkoda API key first (Settings → Škoda official API), "
                    "or provide Škoda account login to use the classic connector."
                ),
            )
        # Verify the key can read this VIN before creating the row
        try:
            from app.services.skoda_public_api import SkodaPublicAPIClient
            from app.services.crypto import decrypt_field as _dec

            client = SkodaPublicAPIClient(_dec(user.skoda_public_api_key_encrypted))
            try:
                await client.get_vehicle(body.vin, include=["info"])
            finally:
                await client.close()
        except Exception as exc:
            msg = getattr(exc, "user_message", None) or str(exc)
            raise HTTPException(
                status_code=400,
                detail=(
                    f"Could not read this car with your MyŠkoda API key. {msg}"
                ),
            )

        vehicle = UserVehicle(
            user_id=user.id,
            vin_hash=hash_field(body.vin),
            vin_encrypted=encrypt_field(body.vin),
            display_name=body.display_name,
            connector_config_encrypted=None,
            collection_enabled=True,
            active_interval_seconds=body.active_interval_seconds,
            parked_interval_seconds=body.parked_interval_seconds,
            wltp_range_km=body.wltp_range_km,
            country_code=body.country_code,
            telemetry_source="public",
        )
        db.add(vehicle)
        await db.commit()
        await db.refresh(vehicle)
        await publish_vehicle_linked(str(vehicle.id), vehicle.parked_interval_seconds)
        logger.info("Vehicle %s added via official MyŠkoda API key", vehicle.id)
        return _vehicle_to_response(vehicle)

    connector_config = json.dumps({
        "username": body.skoda_username,
        "password": body.skoda_password,
        "spin": body.skoda_spin,
    })

    vehicle = UserVehicle(
        user_id=user.id,
        vin_hash=vin_hash,
        vin_encrypted=encrypt_field(body.vin),
        display_name=body.display_name,
        connector_config_encrypted=encrypt_field(connector_config),
        collection_enabled=True,
        active_interval_seconds=body.active_interval_seconds,
        parked_interval_seconds=body.parked_interval_seconds,
        wltp_range_km=body.wltp_range_km,
        country_code=body.country_code,
        telemetry_source="legacy" if body.use_official_api is False else "auto",
    )
    db.add(vehicle)
    await db.flush()

    auth = SkodaAuthClient()
    try:
        tokens = await auth.login(body.skoda_username, body.skoda_password)
    except LoginThrottledError as e:
        await db.rollback()
        raise _login_limited(e)
    except Exception as e:
        logger.warning("Skoda auth failed, rolling back vehicle creation", exc_info=True)
        await db.rollback()
        raise HTTPException(status_code=400, detail=str(e))
    finally:
        await auth.close()

    access_token = tokens.get("accessToken") or tokens.get("access_token", "")
    refresh_token = tokens.get("refreshToken") or tokens.get("refresh_token", "")
    expires_in = tokens.get("expiresIn") or tokens.get("expires_in", 3600)
    token_expires_at = datetime.now(UTC) + timedelta(seconds=int(expires_in))
    logger.info("Skoda auth succeeded for vehicle %s", vehicle.id)

    cs = ConnectorSession(
        user_vehicle_id=vehicle.id,
        connector_type="skoda",
        status="active",
        access_token_encrypted=encrypt_field(access_token),
        refresh_token_encrypted=encrypt_field(refresh_token),
        token_expires_at=token_expires_at,
    )
    db.add(cs)
    await db.commit()

    # Attach session to vehicle to avoid lazy-load MissingGreenlet crash
    vehicle.connector_session = cs

    await publish_vehicle_linked(
        str(vehicle.id), vehicle.parked_interval_seconds
    )

    return _vehicle_to_response(vehicle)


@router.get("/calibration-defaults")
async def get_vehicle_calibration_defaults(_user: User = Depends(get_current_active_user)):
    """Public tuning defaults used when per-vehicle calibration columns are null (efficiency analytics)."""
    return dict(VEHICLE_CALIBRATION_DEFAULTS)


@router.get("/{vehicle_id}", response_model=VehicleResponse)
async def get_vehicle(
    vehicle_id: uuid.UUID,
    user: User = Depends(get_current_active_user),
    db: AsyncSession = Depends(get_db),
):
    v = await _get_user_vehicle(vehicle_id, user, db)
    return _vehicle_to_response(v)


@router.put("/{vehicle_id}", response_model=VehicleResponse)
async def update_vehicle(
    vehicle_id: uuid.UUID,
    body: VehicleUpdate,
    user: User = Depends(get_current_active_user),
    db: AsyncSession = Depends(get_db),
):
    vehicle = await _get_user_vehicle(vehicle_id, user, db)
    update_data = body.model_dump(exclude_unset=True)
    for field, value in update_data.items():
        setattr(vehicle, field, value)

    # Reflect a sync on/off toggle on the connector status so the UI doesn't keep
    # showing "Active" after the user pauses collection. The collector unregisters
    # the polling job on disable (publish_vehicle_updated below), so nothing would
    # otherwise reset the sticky status. On re-enable we mark it "pending" until the
    # next successful poll flips it back to "active".
    cs = vehicle.connector_session
    if cs and "collection_enabled" in update_data:
        if update_data["collection_enabled"] is False:
            cs.status = "paused"
            cs.consecutive_failures = 0
            cs.last_error_text = None
        elif cs.status == "paused":
            cs.status = "pending"

    await db.commit()
    await db.refresh(vehicle)

    # Bust the server-side Valkey cache so edited vehicle details show up
    # immediately instead of after CacheMiddleware's 60s TTL.
    await invalidate_vehicle_cache(str(vehicle.id))

    await publish_vehicle_updated(
        str(vehicle.id),
        vehicle.parked_interval_seconds,
        vehicle.collection_enabled,
        active_interval=vehicle.active_interval_seconds,
    )
    return _vehicle_to_response(vehicle)


@router.delete("/{vehicle_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_vehicle(
    vehicle_id: uuid.UUID,
    user: User = Depends(get_current_active_user),
    db: AsyncSession = Depends(get_db),
):
    vehicle = await _get_user_vehicle(vehicle_id, user, db)
    vid = str(vehicle.id)
    await db.delete(vehicle)
    await db.commit()
    await invalidate_vehicle_cache(vid)
    await publish_vehicle_deleted(vid)


@router.post("/{vehicle_id}/refresh", status_code=status.HTTP_202_ACCEPTED)
async def refresh_vehicle(
    vehicle_id: uuid.UUID,
    user: User = Depends(get_current_active_user),
    db: AsyncSession = Depends(get_db),
):
    """Trigger a one-time out-of-band full telemetry fetch for the vehicle,
    regardless of the current Smart Polling state or interval."""
    await _get_user_vehicle(vehicle_id, user, db)
    await publish_vehicle_refresh(str(vehicle_id))
    return {"status": "queued", "message": "Manual refresh triggered successfully"}


@router.get("/{vehicle_id}/data-health", response_model=VehicleDataHealthResponse)
async def get_vehicle_data_health(
    vehicle_id: uuid.UUID,
    user: User = Depends(get_current_active_user),
    db: AsyncSession = Depends(get_db),
):
    """Per-vehicle data-freshness snapshot. Powers the dashboard "data health" widget
    and the AI Support Coach tool. Single source of truth for both UIs.

    Returns the last-seen timestamp for each telemetry stream (position, vehicle state,
    charging state, charging session, trip, odometer) and a coarse status roll-up
    (live / stale / down) the AI can act on without further queries.
    """
    from app.services.data_health import compute_vehicle_data_health
    vehicle = await _get_user_vehicle(vehicle_id, user, db)
    return await compute_vehicle_data_health(db, vehicle)


@router.post("/{vehicle_id}/reauthenticate", status_code=status.HTTP_200_OK)
async def reauthenticate_vehicle(
    vehicle_id: uuid.UUID,
    body: VehicleReauth,
    user: User = Depends(get_current_active_user),
    db: AsyncSession = Depends(get_db),
):
    """Update MyŠkoda login credentials and log in immediately.

    Works for any vehicle (not only when auth already failed). Blank fields
    keep the stored value; new values replace the encrypted connector config.
    """
    vehicle = await _get_user_vehicle(vehicle_id, user, db)

    config: dict = {}
    if vehicle.connector_config_encrypted:
        try:
            config = json.loads(decrypt_field(vehicle.connector_config_encrypted))
        except Exception:
            config = {}

    if body.skoda_username is not None and body.skoda_username.strip():
        config["username"] = body.skoda_username.strip()
    if body.skoda_password is not None and body.skoda_password:
        config["password"] = body.skoda_password
    if body.skoda_spin is not None:
        config["spin"] = body.skoda_spin.strip() or None

    username = config.get("username")
    password = config.get("password")
    if not username or not password:
        raise HTTPException(
            status_code=400,
            detail="MyŠkoda email and password are required to connect this vehicle.",
        )

    vehicle.connector_config_encrypted = encrypt_field(json.dumps(config))

    wait_s = await login_guard.allow_manual_attempt(vehicle.id)
    if wait_s:
        await db.commit()  # the new credentials are kept; only the attempt is held back
        raise _login_limited(LoginThrottledError(wait_s, f"One login attempt per minute per car. Try again in {wait_s} s."))

    auth = SkodaAuthClient()
    try:
        tokens = await auth.login(username, password)
    except LoginThrottledError as e:
        await db.commit()
        raise _login_limited(e)
    except Exception as e:
        logger.warning("Re-auth failed for vehicle %s", vehicle.id, exc_info=True)
        if isinstance(e, LoginInvalidCredentialsError):
            detail = "MyŠkoda rejected this email or password."
        elif isinstance(e, LoginRefusedError):
            ref = f" Škoda reference: {e.reference}." if e.reference else ""
            detail = ("MyŠkoda refused the sign-in for this account (HTTP 403; the password was not rejected)."
                      f"{ref} Check the MyŠkoda app for new terms or an account notice, then try again, "
                      "or connect this car with an official Škoda API key instead.")
            # A car already stopped for a wrong password keeps that banner otherwise: the collector skips it.
            stopped = (await db.execute(
                select(ConnectorSession).where(ConnectorSession.user_vehicle_id == vehicle.id)
            )).scalar_one_or_none()
            apply_refusal_to_stopped_session(stopped)
        else:
            detail = "Could not log in to MyŠkoda right now. Try again in a few minutes."
        # Credentials are saved even if login fails this second — user can retry.
        await db.commit()
        raise HTTPException(status_code=400, detail=detail)
    finally:
        await auth.close()

    access_token = tokens.get("accessToken") or tokens.get("access_token", "")
    refresh_token = tokens.get("refreshToken") or tokens.get("refresh_token", "")
    expires_in = tokens.get("expiresIn") or tokens.get("expires_in", 3600)
    token_expires_at = datetime.now(UTC) + timedelta(seconds=int(expires_in))

    cs_res = await db.execute(
        select(ConnectorSession).where(ConnectorSession.user_vehicle_id == vehicle.id)
    )
    cs = cs_res.scalar_one_or_none()
    if not cs:
        cs = ConnectorSession(user_vehicle_id=vehicle.id, status="active")
        db.add(cs)
    cs.access_token_encrypted = encrypt_field(access_token)
    cs.refresh_token_encrypted = encrypt_field(refresh_token)
    cs.token_expires_at = token_expires_at
    cs.status = "active"
    cs.consecutive_auth_failures = 0
    cs.consecutive_failures = 0
    cs.force_login_next = False
    cs.needs_user_reauth_reason = None
    cs.last_error_text = None
    cs.backoff_until = None

    await db.commit()
    # The collector suspends a car whose Login died (no job, even across restarts). Queue one full
    # refresh so the owner sees fresh data right away, then register the job again at its normal
    # interval (its first scheduled run waits one interval; the refresh covers now). Refresh first: if
    # the link publish fails, the refresh still collects and the 90 s DB sync registers the car.
    await publish_vehicle_refresh(str(vehicle.id))
    if vehicle.collection_enabled:
        await publish_vehicle_linked(str(vehicle.id), vehicle.parked_interval_seconds, refresh_queued=True)
    return {
        "status": "success",
        "message": "MyŠkoda login saved and re-authenticated successfully.",
    }


@router.get("/{vehicle_id}/status", response_model=VehicleStatusResponse)
async def get_vehicle_status(
    vehicle_id: uuid.UUID,
    user: User = Depends(get_current_active_user),
    db: AsyncSession = Depends(get_db),
):
    vehicle = await _get_user_vehicle(vehicle_id, user, db)

    vin_plain = decrypt_field(vehicle.vin_encrypted)
    vin_last4 = vin_plain[-4:]

    latest_level_result = await db.execute(
        select(DriveLevel)
        .join(Drive, DriveLevel.drive_id == Drive.id)
        .where(Drive.user_vehicle_id == vehicle.id)
        .order_by(DriveLevel.last_date.desc())
        .limit(1)
    )
    latest_level = latest_level_result.scalar_one_or_none()

    latest_range_result = await db.execute(
        select(DriveRange)
        .join(Drive, DriveRange.drive_id == Drive.id)
        .where(Drive.user_vehicle_id == vehicle.id)
        .order_by(DriveRange.last_date.desc())
        .limit(1)
    )
    latest_range = latest_range_result.scalar_one_or_none()

    latest_charging_result = await db.execute(
        select(ChargingState)
        .where(ChargingState.user_vehicle_id == vehicle.id)
        .order_by(ChargingState.last_date.desc())
        .limit(1)
    )
    latest_charging = latest_charging_result.scalar_one_or_none()

    latest_state_result = await db.execute(
        select(VehicleState)
        .where(VehicleState.user_vehicle_id == vehicle.id)
        .order_by(VehicleState.last_date.desc())
        .limit(1)
    )
    latest_state = latest_state_result.scalar_one_or_none()

    latest_pos_result = await db.execute(
        select(VehiclePosition)
        .where(VehiclePosition.user_vehicle_id == vehicle.id)
        .order_by(VehiclePosition.captured_at.desc())
        .limit(1)
    )
    latest_pos = latest_pos_result.scalar_one_or_none()

    latest_ac_result = await db.execute(
        select(AirConditioningState)
        .where(AirConditioningState.user_vehicle_id == vehicle.id)
        .order_by(AirConditioningState.captured_at.desc())
        .limit(1)
    )
    latest_ac = latest_ac_result.scalar_one_or_none()

    latest_maint_result = await db.execute(
        select(MaintenanceReport)
        .where(MaintenanceReport.user_vehicle_id == vehicle.id)
        .order_by(MaintenanceReport.captured_at.desc())
        .limit(1)
    )
    latest_maint = latest_maint_result.scalar_one_or_none()

    latest_conn_result = await db.execute(
        select(ConnectionState)
        .where(ConnectionState.user_vehicle_id == vehicle.id)
        .order_by(ConnectionState.captured_at.desc())
        .limit(1)
    )
    latest_conn = latest_conn_result.scalar_one_or_none()

    timestamps = [
        t
        for t in [
            latest_level.last_date if latest_level else None,
            latest_range.last_date if latest_range else None,
            latest_charging.last_date if latest_charging else None,
            latest_state.last_date if latest_state else None,
            latest_pos.captured_at if latest_pos else None,
        ]
        if t is not None
    ]

    cs = vehicle.connector_session

    return VehicleStatusResponse(
        vin_last4=vin_last4,
        display_name=vehicle.display_name,
        manufacturer=vehicle.manufacturer,
        model=vehicle.model,
        model_year=vehicle.model_year,
        image_url=vehicle.image_url,
        battery_capacity_kwh=vehicle.battery_capacity_kwh,
        latest_battery_level=latest_level.level if latest_level else None,
        latest_range_km=latest_range.range_km if latest_range else None,
        latest_charging_state=latest_charging.state if latest_charging else None,
        latest_vehicle_state=latest_state.state if latest_state else None,
        latest_position=(
            {"latitude": latest_pos.latitude, "longitude": latest_pos.longitude}
            if latest_pos
            else None
        ),
        last_updated=max(timestamps) if timestamps else None,
        charging_power_kw=latest_charging.charge_power_kw if latest_charging else None,
        remaining_charge_time_min=latest_charging.remaining_time_min if latest_charging else None,
        target_soc=latest_charging.target_soc_pct if latest_charging else None,
        charge_type=latest_charging.charge_type if latest_charging else None,
        doors_locked=latest_state.doors_locked if latest_state else None,
        doors_open=latest_state.doors_open if latest_state else None,
        windows_open=latest_state.windows_open if latest_state else None,
        lights_on=latest_state.lights_on if latest_state else None,
        trunk_open=latest_state.trunk_open if latest_state else None,
        bonnet_open=latest_state.bonnet_open if latest_state else None,
        climate_state=latest_ac.state if latest_ac else None,
        target_temp=latest_ac.target_temp_celsius if latest_ac else None,
        outside_temp=latest_ac.outside_temp_celsius if latest_ac else None,
        odometer_km=latest_maint.mileage_in_km if latest_maint else None,
        inspection_due_days=latest_maint.inspection_due_in_days if latest_maint else None,
        is_online=latest_conn.is_online if latest_conn else None,
        is_in_motion=latest_conn.in_motion if latest_conn else None,
        connector_status=cs.status if cs else None,
    )


def _apply_time_filters(stmt, date_column, from_date, to_date, limit, skip: int = 0):
    if from_date:
        stmt = stmt.where(date_column >= from_date)
    if to_date:
        stmt = stmt.where(date_column <= to_date)
    return stmt.order_by(date_column.desc()).offset(skip).limit(limit)


def _apply_time_filters_chronological(stmt, date_column, from_date, to_date, limit, skip: int = 0):
    """Same as _apply_time_filters but order asc so we get the first N segments in the range (for step charts)."""
    if from_date:
        stmt = stmt.where(date_column >= from_date)
    if to_date:
        stmt = stmt.where(date_column <= to_date)
    return stmt.order_by(date_column.asc()).offset(skip).limit(limit)


def _merge_bands(
    rows: list,
    bands: list,
    state: str,
    *,
    gap_max: timedelta,
    from_attr: str = "first_date",
    to_attr: str = "last_date",
) -> None:
    """Merge consecutive rows into single bands when gap between end of one and start of next <= gap_max."""
    for r in rows:
        t_from = getattr(r, from_attr)
        if not t_from:
            continue
        t_to = getattr(r, to_attr) or t_from
        if bands and bands[-1].state == state and bands[-1].to_date and (t_from - bands[-1].to_date) <= gap_max:
            bands[-1] = StateBandItem(from_date=bands[-1].from_date, to_date=max(bands[-1].to_date, t_to), state=state)
        else:
            bands.append(StateBandItem(from_date=t_from, to_date=t_to, state=state))


@router.get("/{vehicle_id}/battery", response_model=list[BatteryHistoryItem])
async def get_battery_history(
    vehicle_id: uuid.UUID,
    from_date: datetime | None = Query(default=None),
    to_date: datetime | None = Query(default=None),
    limit: int = Query(default=10000, ge=1, le=50000),
    skip: int = Query(default=0, ge=0),
    user: User = Depends(get_current_active_user),
    db: AsyncSession = Depends(get_db),
):
    vehicle = await _get_user_vehicle(vehicle_id, user, db)
    stmt = (
        select(DriveLevel)
        .join(Drive, DriveLevel.drive_id == Drive.id)
        .where(Drive.user_vehicle_id == vehicle.id)
    )
    stmt = _apply_time_filters(stmt, DriveLevel.last_date, from_date, to_date, limit)
    result = await db.execute(stmt)
    rows = [r for r in result.scalars().all() if r.level is not None]
    _log_statistics_query(
        "battery", vehicle_id, from_date=from_date, to_date=to_date, limit=limit, result_count=len(rows), sql=_stmt_to_sql(stmt)
    )
    return [BatteryHistoryItem(timestamp=row.last_date, level=row.level) for row in rows]


@router.get("/{vehicle_id}/range", response_model=list[RangeHistoryItem])
async def get_range_history(
    vehicle_id: uuid.UUID,
    from_date: datetime | None = Query(default=None),
    to_date: datetime | None = Query(default=None),
    limit: int = Query(default=10000, ge=1, le=50000),
    skip: int = Query(default=0, ge=0),
    user: User = Depends(get_current_active_user),
    db: AsyncSession = Depends(get_db),
):
    vehicle = await _get_user_vehicle(vehicle_id, user, db)
    stmt = (
        select(DriveRange)
        .join(Drive, DriveRange.drive_id == Drive.id)
        .where(Drive.user_vehicle_id == vehicle.id)
    )
    stmt = _apply_time_filters(stmt, DriveRange.last_date, from_date, to_date, limit)
    result = await db.execute(stmt)
    rows = [r for r in result.scalars().all() if r.range_km is not None]
    _log_statistics_query(
        "range", vehicle_id, from_date=from_date, to_date=to_date, limit=limit, result_count=len(rows), sql=_stmt_to_sql(stmt)
    )
    return [RangeHistoryItem(timestamp=row.last_date, range_km=row.range_km) for row in rows]


@router.get("/{vehicle_id}/overview/levels-step", response_model=list[BatteryHistoryItem])
async def get_levels_step(
    vehicle_id: uuid.UUID,
    from_date: datetime | None = Query(default=None),
    to_date: datetime | None = Query(default=None),
    limit: int = Query(default=10000, ge=1, le=50000),
    skip: int = Query(default=0, ge=0),
    user: User = Depends(get_current_active_user),
    db: AsyncSession = Depends(get_db),
):
    """Level (SoC %) collapsed into step segments — consecutive identical values merged."""
    vehicle = await _get_user_vehicle(vehicle_id, user, db)
    stmt = (
        select(DriveLevel.first_date, DriveLevel.last_date, DriveLevel.level)
        .join(Drive, DriveLevel.drive_id == Drive.id)
        .where(Drive.user_vehicle_id == vehicle.id, DriveLevel.level.isnot(None))
    )
    if from_date:
        stmt = stmt.where(DriveLevel.last_date >= from_date)
    if to_date:
        stmt = stmt.where(DriveLevel.last_date <= to_date)
    stmt = stmt.order_by(DriveLevel.first_date.asc()).offset(skip).limit(limit)
    rows = (await db.execute(stmt)).all()

    # Collapse consecutive identical levels into step segments
    out: list[BatteryHistoryItem] = []
    prev_level: float | None = None
    for r in rows:
        lvl = float(r.level)
        ts = r.first_date
        if lvl != prev_level:
            out.append(BatteryHistoryItem(timestamp=ts, level=lvl))
            prev_level = lvl
        last_ts = r.last_date or ts
        if len(out) >= 2 and out[-1].level == lvl and out[-2].level == lvl:
            out[-1] = BatteryHistoryItem(timestamp=last_ts, level=lvl)
        elif len(out) >= 1 and out[-1].timestamp != last_ts:
            out.append(BatteryHistoryItem(timestamp=last_ts, level=lvl))

    _log_statistics_query(
        "overview/levels-step", vehicle_id, from_date=from_date, to_date=to_date, limit=limit,
        result_count=len(out), sql=_stmt_to_sql(stmt)
    )
    return out


@router.get("/{vehicle_id}/overview/ranges-step", response_model=list[RangeHistoryItem])
async def get_ranges_step(
    vehicle_id: uuid.UUID,
    from_date: datetime | None = Query(default=None),
    to_date: datetime | None = Query(default=None),
    limit: int = Query(default=10000, ge=1, le=50000),
    skip: int = Query(default=0, ge=0),
    user: User = Depends(get_current_active_user),
    db: AsyncSession = Depends(get_db),
):
    """Range (km) collapsed into step segments — consecutive identical values merged."""
    vehicle = await _get_user_vehicle(vehicle_id, user, db)
    stmt = (
        select(DriveRange.first_date, DriveRange.last_date, DriveRange.range_km)
        .join(Drive, DriveRange.drive_id == Drive.id)
        .where(Drive.user_vehicle_id == vehicle.id, DriveRange.range_km.isnot(None))
    )
    if from_date:
        stmt = stmt.where(DriveRange.last_date >= from_date)
    if to_date:
        stmt = stmt.where(DriveRange.last_date <= to_date)
    stmt = stmt.order_by(DriveRange.first_date.asc()).offset(skip).limit(limit)
    rows = (await db.execute(stmt)).all()

    # Collapse consecutive identical ranges into step segments
    out: list[RangeHistoryItem] = []
    prev_km: float | None = None
    for r in rows:
        km = float(r.range_km)
        ts = r.first_date
        if km != prev_km:
            out.append(RangeHistoryItem(timestamp=ts, range_km=km))
            prev_km = km
        last_ts = r.last_date or ts
        if len(out) >= 2 and out[-1].range_km == km and out[-2].range_km == km:
            out[-1] = RangeHistoryItem(timestamp=last_ts, range_km=km)
        elif len(out) >= 1 and out[-1].timestamp != last_ts:
            out.append(RangeHistoryItem(timestamp=last_ts, range_km=km))

    _log_statistics_query(
        "overview/ranges-step", vehicle_id, from_date=from_date, to_date=to_date, limit=limit,
        result_count=len(out), sql=_stmt_to_sql(stmt)
    )
    return out


@router.get("/{vehicle_id}/overview/outside-temperature", response_model=list[dict])
async def get_outside_temperature(
    vehicle_id: uuid.UUID,
    from_date: datetime | None = Query(default=None),
    to_date: datetime | None = Query(default=None),
    limit: int = Query(default=10000, ge=1, le=50000),
    skip: int = Query(default=0, ge=0),
    user: User = Depends(get_current_active_user),
    db: AsyncSession = Depends(get_db),
):
    """Outside temperature from air_conditioning_states (Grafana outside_temperatures-style)."""
    vehicle = await _get_user_vehicle(vehicle_id, user, db)
    stmt = (
        select(AirConditioningState.captured_at, AirConditioningState.outside_temp_celsius)
        .where(
            AirConditioningState.user_vehicle_id == vehicle.id,
            AirConditioningState.outside_temp_celsius.isnot(None),
        )
    )
    stmt = _apply_time_filters(stmt, AirConditioningState.captured_at, from_date, to_date, limit)
    rows = (await db.execute(stmt)).all()
    out_ac = [{"time": r.captured_at.isoformat(), "outside_temp_celsius": float(r.outside_temp_celsius)} for r in rows]
    _log_statistics_query(
        "overview/outside-temperature", vehicle_id, from_date=from_date, to_date=to_date, limit=limit, result_count=len(out_ac), sql=_stmt_to_sql(stmt)
    )
    return out_ac


@router.get("/{vehicle_id}/charging", response_model=list[ChargingStateItem])
async def get_charging_history(
    vehicle_id: uuid.UUID,
    from_date: datetime | None = Query(default=None),
    to_date: datetime | None = Query(default=None),
    limit: int = Query(default=10000, ge=1, le=50000),
    skip: int = Query(default=0, ge=0),
    user: User = Depends(get_current_active_user),
    db: AsyncSession = Depends(get_db),
):
    vehicle = await _get_user_vehicle(vehicle_id, user, db)
    stmt = select(ChargingState).where(
        ChargingState.user_vehicle_id == vehicle.id
    )
    stmt = _apply_time_filters(stmt, ChargingState.last_date, from_date, to_date, limit)
    result = await db.execute(stmt)
    rows = result.scalars().all()
    _log_statistics_query(
        "charging", vehicle_id, from_date=from_date, to_date=to_date, limit=limit, result_count=len(rows), sql=_stmt_to_sql(stmt)
    )
    return rows


@router.get("/{vehicle_id}/charging/sessions", response_model=list[ChargingSessionItem])
async def get_charging_sessions(
    vehicle_id: uuid.UUID,
    from_date: datetime | None = Query(default=None),
    to_date: datetime | None = Query(default=None),
    limit: int = Query(default=10000, ge=1, le=50000),
    skip: int = Query(default=0, ge=0),
    user: User = Depends(get_current_active_user),
    db: AsyncSession = Depends(get_db),
):
    vehicle = await _get_user_vehicle(vehicle_id, user, db)
    stmt = select(ChargingSession).where(
        ChargingSession.user_vehicle_id == vehicle.id
    )
    stmt = _apply_time_filters(
        stmt, ChargingSession.session_start, from_date, to_date, limit
    )
    result = await db.execute(stmt)
    rows = result.scalars().all()
    places = await load_user_geofences_by_id(db, user.id)
    return [
        ChargingSessionItem.model_validate(s).model_copy(update=place_fields(s, places))
        for s in rows
    ]


async def _get_charging_session(vehicle_id: uuid.UUID, session_id: int, user: User, db: AsyncSession) -> ChargingSession:
    vehicle = await _get_user_vehicle(vehicle_id, user, db)
    row = (await db.execute(
        select(ChargingSession).where(ChargingSession.id == session_id, ChargingSession.user_vehicle_id == vehicle.id)
    )).scalar_one_or_none()
    if not row:
        raise HTTPException(status_code=404, detail="Charging session not found")
    return row


@router.put("/{vehicle_id}/charging/sessions/{session_id}/place", response_model=ChargingSessionItem)
async def set_charging_session_place(
    vehicle_id: uuid.UUID,
    session_id: int,
    body: ChargingSessionPlaceSet,
    user: User = Depends(get_current_active_user),
    db: AsyncSession = Depends(get_db),
):
    """Set the charging place of a session by hand (geofence_id null = Unknown). Automatic matching
    never overwrites a manual choice; DELETE the place to hand it back to matching (#188)."""
    row = await _get_charging_session(vehicle_id, session_id, user, db)
    places = await load_user_geofences_by_id(db, user.id)
    if body.geofence_id is not None and body.geofence_id not in places:
        raise HTTPException(status_code=404, detail="Geofence not found")
    if body.geofence_id is not None and not places[body.geofence_id].is_charging_place:
        raise HTTPException(status_code=400, detail="This geofence is not marked as a charging place")
    row.geofence_id = body.geofence_id
    row.place_manual = True
    await db.commit()
    await db.refresh(row)
    await invalidate_vehicle_cache(str(row.user_vehicle_id))
    return ChargingSessionItem.model_validate(row).model_copy(update=place_fields(row, places))


@router.delete("/{vehicle_id}/charging/sessions/{session_id}/place", response_model=ChargingSessionItem)
async def reset_charging_session_place(
    vehicle_id: uuid.UUID,
    session_id: int,
    user: User = Depends(get_current_active_user),
    db: AsyncSession = Depends(get_db),
):
    """Drop the manual place choice and match the session against the charging places again."""
    row = await _get_charging_session(vehicle_id, session_id, user, db)
    row.place_manual = False
    outcome = await assign_place(db, row, await load_charging_places(db, user.id))
    if outcome.no_position:
        # Nothing to match against: the old manual pick must not survive as if it were automatic.
        row.geofence_id = None
    await db.commit()
    await db.refresh(row)
    await invalidate_vehicle_cache(str(row.user_vehicle_id))
    places = await load_user_geofences_by_id(db, user.id)
    return ChargingSessionItem.model_validate(row).model_copy(update=place_fields(row, places))


@router.get("/{vehicle_id}/charging/providers", response_model=list[ChargingProviderItem])
async def get_charging_providers(
    vehicle_id: uuid.UUID,
    user: User = Depends(get_current_active_user),
    db: AsyncSession = Depends(get_db),
):
    """The charging providers this user already uses (all of their vehicles), most used first.

    Spelling variants of one provider are one row under its most used spelling; the session editor
    offers these so a provider is picked instead of typed again."""
    await _get_user_vehicle(vehicle_id, user, db)
    return [
        ChargingProviderItem(provider_key=p.key, name=p.name, sessions_count=p.sessions_count,
                             last_used=p.last_used, spellings=p.spellings)
        for p in await load_user_providers(db, user.id)
    ]


@router.patch("/{vehicle_id}/charging/providers", response_model=ChargingProviderMergeResult)
async def merge_charging_providers(
    vehicle_id: uuid.UUID,
    body: ChargingProviderMerge,
    user: User = Depends(get_current_active_user),
    db: AsyncSession = Depends(get_db),
):
    """Rename every session of provider `source` (all its spellings) to `target`, for this user only."""
    await _get_user_vehicle(vehicle_id, user, db)
    try:
        name, count = await merge_user_providers(db, user.id, body.source, body.target)
    except LookupError:
        raise HTTPException(status_code=404, detail="Provider not found")
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    await db.commit()
    await invalidate_user_cache(str(user.id))      # the sessions can sit on any of the user's vehicles
    return ChargingProviderMergeResult(name=name, sessions_updated=count)


@router.get("/{vehicle_id}/trips", response_model=list[TripItem])
async def get_trips(
    vehicle_id: uuid.UUID,
    from_date: datetime | None = Query(default=None),
    to_date: datetime | None = Query(default=None),
    limit: int = Query(default=10000, ge=1, le=50000),
    skip: int = Query(default=0, ge=0),
    include_stationary: bool = Query(default=False, description="Also return trips without distance (ignition on, never moved)"),
    user: User = Depends(get_current_active_user),
    db: AsyncSession = Depends(get_db),
):
    """Trips with distance. A row without distance is the car waking or sitting with the ignition on;
    it stays in the database for the ignition state but is not a trip anywhere it is listed or counted
    unless `include_stationary` is set."""
    vehicle = await _get_user_vehicle(vehicle_id, user, db)
    stmt = select(Trip).where(Trip.user_vehicle_id == vehicle.id)
    if not include_stationary:
        stmt = stmt.where(Trip.distance_km > 0)
    stmt = _apply_time_filters(stmt, Trip.start_date, from_date, to_date, limit)
    result = await db.execute(stmt)
    return result.scalars().all()


async def _get_closed_trip(vehicle_id: uuid.UUID, trip_id: int, user: User, db: AsyncSession) -> Trip:
    vehicle = await _get_user_vehicle(vehicle_id, user, db)
    trip = (await db.execute(
        select(Trip).where(Trip.id == trip_id, Trip.user_vehicle_id == vehicle.id)
    )).scalar_one_or_none()
    if not trip:
        raise HTTPException(status_code=404, detail="Trip not found")
    if trip.end_date is None:
        raise HTTPException(status_code=409, detail="This trip is still in progress.")
    return trip


@router.patch("/{vehicle_id}/trips/{trip_id}", response_model=TripItem)
async def edit_trip(
    vehicle_id: uuid.UUID,
    trip_id: int,
    body: TripEdit,
    user: User = Depends(get_current_active_user),
    db: AsyncSession = Depends(get_db),
):
    """Correct a trip's times, distance or energy. The collector's and the sync's earlier values are
    kept in the trip's edit history; from now on automatic syncs leave this trip alone."""
    trip = await _get_closed_trip(vehicle_id, trip_id, user, db)
    new = body.model_dump(exclude_none=True)
    start = new.get("start_date", trip.start_date)
    end = new.get("end_date", trip.end_date)
    if end < start:
        raise HTTPException(status_code=422, detail="The trip cannot end before it starts.")
    if (end - start) > timedelta(hours=48):
        raise HTTPException(status_code=422, detail="A trip cannot last more than 48 hours.")
    if "start_date" in new and new["start_date"] != trip.start_date:
        clash = (await db.execute(
            select(Trip.id).where(Trip.user_vehicle_id == trip.user_vehicle_id,
                                  Trip.start_date == new["start_date"], Trip.id != trip.id)
        )).first()
        if clash:
            raise HTTPException(status_code=409, detail="Another trip already starts at that time.")
    changes: dict = {}
    for field, value in new.items():
        old = getattr(trip, field)
        if old != value:
            changes[field] = [old.isoformat() if isinstance(old, datetime) else old,
                              value.isoformat() if isinstance(value, datetime) else value]
            setattr(trip, field, value)
    if "distance_km" in changes and trip.start_odometer is not None:
        trip.end_odometer = float(trip.start_odometer) + float(trip.distance_km)  # keep the odometer span consistent
    if changes:
        trip.manually_edited = True
        trip.data_quality = "manually_corrected"
        trip.edit_history = (trip.edit_history or []) + [{"at": datetime.now(UTC).isoformat(), "changes": changes}]
        await db.commit()
        await db.refresh(trip)
        await invalidate_vehicle_cache(str(trip.user_vehicle_id))   # statistics are cached per vehicle
    return trip


@router.delete("/{vehicle_id}/trips/{trip_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_trip(
    vehicle_id: uuid.UUID,
    trip_id: int,
    user: User = Depends(get_current_active_user),
    db: AsyncSession = Depends(get_db),
):
    """Delete a trip. Its odometer span is remembered so the Škoda sync does not recreate it."""
    trip = await _get_closed_trip(vehicle_id, trip_id, user, db)
    db.add(DeletedTrip(user_vehicle_id=trip.user_vehicle_id, start_date=trip.start_date, end_date=trip.end_date,
                       start_odometer=trip.start_odometer, end_odometer=trip.end_odometer))
    await db.delete(trip)
    await db.commit()
    await invalidate_vehicle_cache(str(trip.user_vehicle_id))


def _haversine_km(a_lat: float, a_lon: float, b_lat: float, b_lon: float) -> float:
    """Great-circle distance in km between two WGS84 points, for telling whether two trip
    endpoints are the same place or the car moved between them (#298)."""
    import math

    r = 6371.0088
    p1, p2 = math.radians(a_lat), math.radians(b_lat)
    dphi = math.radians(b_lat - a_lat)
    dlmb = math.radians(b_lon - a_lon)
    h = math.sin(dphi / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dlmb / 2) ** 2
    return 2 * r * math.asin(min(1.0, math.sqrt(h)))


@router.post("/{vehicle_id}/trips", response_model=TripItem, status_code=status.HTTP_201_CREATED)
async def create_trip(
    vehicle_id: uuid.UUID,
    body: TripCreate,
    user: User = Depends(get_current_active_user),
    db: AsyncSession = Depends(get_db),
):
    """Create a user-entered trip to fill a gap between two recorded trips (#298).

    The trip is stored with **no** position samples, so it draws as a dashed/direct line and never
    becomes a recorded route. It is marked ``data_quality="inferred"`` and ``manually_edited`` so
    automatic syncs and repair tools leave it alone. The request is rejected (409) if it would
    overlap an existing trip's time span."""
    vehicle = await _get_user_vehicle(vehicle_id, user, db)
    if body.end_date < body.start_date:
        raise HTTPException(status_code=422, detail="The trip cannot end before it starts.")
    if body.end_date == body.start_date:
        raise HTTPException(status_code=422, detail="The trip needs a start and end a moment apart.")
    if (body.end_date - body.start_date) > timedelta(hours=48):
        raise HTTPException(status_code=422, detail="A trip cannot last more than 48 hours.")
    # No two trips may occupy the same time span. An in-progress trip (no end) is treated as ongoing.
    overlap = (await db.execute(
        select(Trip.id).where(
            Trip.user_vehicle_id == vehicle.id,
            Trip.start_date < body.end_date,
            or_(Trip.end_date.is_(None), Trip.end_date > body.start_date),
        )
    )).first()
    if overlap:
        raise HTTPException(status_code=409, detail="This time range overlaps an existing trip.")
    trip = Trip(
        user_vehicle_id=vehicle.id,
        start_date=body.start_date,
        end_date=body.end_date,
        start_lat=body.start_lat,
        start_lon=body.start_lon,
        end_lat=body.end_lat,
        end_lon=body.end_lon,
        distance_km=body.distance_km,
        kwh_consumed=body.kwh_consumed,
        data_quality="inferred",
        manually_edited=True,
        edit_history=[{"at": datetime.now(UTC).isoformat(), "changes": {"created": "inferred gap fill"}}],
    )
    db.add(trip)
    await db.commit()
    await db.refresh(trip)
    await invalidate_vehicle_cache(str(vehicle.id))
    return trip


@router.get("/{vehicle_id}/trips/gaps", response_model=list[TripGap])
async def get_trip_gaps(
    vehicle_id: uuid.UUID,
    from_date: datetime | None = Query(default=None),
    to_date: datetime | None = Query(default=None),
    user: User = Depends(get_current_active_user),
    db: AsyncSession = Depends(get_db),
):
    """Gaps between consecutive recorded trips that a single trip could fill (#298).

    A gap is reported between two adjacent trips when the car clearly moved between them — the
    odometer advanced across the gap, or the previous end and next start are different places —
    there is time between them, and both endpoints are known so a suggestion can be placed on the
    map. The suggested distance is the odometer delta when both readings exist, otherwise left for
    the user. The suggestion is an estimate: two or more missing trips cannot be told apart from the
    neighbours, so the user always confirms.

    Adjacency is over **all** closed trips (not only those with distance), the same set
    ``create_trip`` checks for overlap — so a stationary/zero-distance row between two trips is a
    boundary, never spanned by a suggestion the user then cannot save (409). A gap that falls inside
    a deleted-trip span is dropped: a trip the user deleted on purpose is never resurfaced as a
    "fill me" prompt (``delete_trip`` tombstones it so the sync leaves it alone too)."""
    vehicle = await _get_user_vehicle(vehicle_id, user, db)
    stmt = (
        select(Trip)
        .where(
            Trip.user_vehicle_id == vehicle.id,
            Trip.end_date.is_not(None),
        )
        .order_by(Trip.start_date.asc())
    )
    if from_date:
        stmt = stmt.where(Trip.start_date >= from_date)
    if to_date:
        stmt = stmt.where(Trip.start_date <= to_date)
    trips = (await db.execute(stmt)).scalars().all()

    # Deleted-trip spans: a gap overlapping one is a trip the user removed on purpose — don't nudge
    # recreating it. A tombstone with no end_date is treated as the instant at its start.
    tombstones = (await db.execute(
        select(DeletedTrip.start_date, DeletedTrip.end_date).where(DeletedTrip.user_vehicle_id == vehicle.id)
    )).all()

    def _in_deleted_span(gap_start: datetime, gap_end: datetime) -> bool:
        return any(
            ts.start_date < gap_end and (ts.end_date or ts.start_date) > gap_start
            for ts in tombstones
        )

    GAP_MIN_KM = 0.5    # odometer advance below this between trips is noise, not a missing trip
    PLACE_EPS_KM = 0.1  # endpoints farther apart than this mean the car moved between the trips
    gaps: list[TripGap] = []
    for prev, nxt in zip(trips, trips[1:]):
        # Need both endpoints to place a suggestion, and real time between the two trips.
        if None in (prev.end_lat, prev.end_lon, nxt.start_lat, nxt.start_lon):
            continue
        if nxt.start_date <= prev.end_date:
            continue
        if _in_deleted_span(prev.end_date, nxt.start_date):
            continue
        odo_delta = None
        if prev.end_odometer is not None and nxt.start_odometer is not None:
            odo_delta = float(nxt.start_odometer) - float(prev.end_odometer)
        moved_place = _haversine_km(
            prev.end_lat, prev.end_lon, nxt.start_lat, nxt.start_lon
        ) >= PLACE_EPS_KM
        moved_odo = odo_delta is not None and odo_delta >= GAP_MIN_KM
        if not (moved_place or moved_odo):
            continue
        gaps.append(TripGap(
            prev_trip_id=prev.id,
            next_trip_id=nxt.id,
            start_date=prev.end_date,
            end_date=nxt.start_date,
            start_lat=prev.end_lat,
            start_lon=prev.end_lon,
            end_lat=nxt.start_lat,
            end_lon=nxt.start_lon,
            distance_km=round(odo_delta, 1) if moved_odo else None,
            distance_from_odometer=moved_odo,
        ))
    return gaps


@router.get("/{vehicle_id}/trips-analytics", response_model=list[TripAnalyticsItem])
async def get_trips_analytics(
    vehicle_id: uuid.UUID,
    from_date: datetime | None = Query(default=None),
    to_date: datetime | None = Query(default=None),
    limit: int = Query(default=1000, ge=1, le=10000),
    skip: int = Query(default=0, ge=0),
    include_stationary: bool = Query(default=False, description="Also return trips without distance (ignition on, never moved)"),
    user: User = Depends(get_current_active_user),
    db: AsyncSession = Depends(get_db),
):
    """
    Returns trip analytics data from the v_trip_analytics view. Trips without distance are left out
    unless `include_stationary` is set (see `get_trips`).
    """
    from sqlalchemy import select, text, column
    await _get_user_vehicle(vehicle_id, user, db)

    stmt = (
        select(
            column("id").label("trip_id"),
            column("start_date").label("start_time"),
            column("end_date").label("end_time"),
            column("start_lat").label("start_latitude"),
            column("start_lon").label("start_longitude"),
            column("end_lat").label("destination_latitude"),
            column("end_lon").label("destination_longitude"),
            column("distance_km").label("distance_km"),
            column("duration_minutes").label("duration_minutes"),
            column("average_speed_kmh").label("average_speed_kmh"),
            column("total_kwh_consumed").label("kwh_used"),
            column("efficiency_kwh_per_100km").label("efficiency_kwh_100km"),
        )
        .select_from(text("v_trip_analytics"))
        .where(column("user_vehicle_id") == vehicle_id)
    )
    if not include_stationary:
        stmt = stmt.where(column("distance_km") > 0)

    if from_date:
        stmt = stmt.where(column("start_date") >= from_date)
    if to_date:
        stmt = stmt.where(column("start_date") <= to_date)

    stmt = stmt.order_by(column("start_date").desc()).offset(skip).limit(limit)

    result = await db.execute(stmt)
    rows = result.fetchall()

    _log_statistics_query(
        "trips-analytics",
        vehicle_id,
        from_date=from_date,
        to_date=to_date,
        limit=limit,
        result_count=len(rows),
        sql=_stmt_to_sql(stmt),
    )

    # The view predates data_quality / manually_edited, so read them from trips for the same period.
    qstmt = select(Trip.id, Trip.data_quality, Trip.manually_edited).where(Trip.user_vehicle_id == vehicle_id)
    if from_date:
        qstmt = qstmt.where(Trip.start_date >= from_date)
    if to_date:
        qstmt = qstmt.where(Trip.start_date <= to_date)
    quality = {r.id: (r.data_quality, bool(r.manually_edited)) for r in (await db.execute(qstmt)).all()}

    return [
        TripAnalyticsItem(
            trip_id=row.trip_id,
            data_quality=quality.get(row.trip_id, (None, False))[0],
            manually_edited=quality.get(row.trip_id, (None, False))[1],
            start_time=row.start_time,
            end_time=row.end_time,
            start_latitude=row.start_latitude,
            start_longitude=row.start_longitude,
            destination_latitude=row.destination_latitude,
            destination_longitude=row.destination_longitude,
            distance_km=row.distance_km,
            duration_minutes=row.duration_minutes,
            average_speed_kmh=row.average_speed_kmh,
            kwh_used=row.kwh_used,
            efficiency_kwh_100km=_known_energy(row.efficiency_kwh_100km),
        )
        for row in rows
    ]


@router.get("/{vehicle_id}/trips/{trip_id}/elevation-stats", response_model=TripElevationStats)
async def get_trip_elevation_stats(
    vehicle_id: uuid.UUID,
    trip_id: int,
    user: User = Depends(get_current_active_user),
    db: AsyncSession = Depends(get_db),
):
    """Return elevation stats for a specific trip using vehicle_positions.elevation_m."""
    vehicle = await _get_user_vehicle(vehicle_id, user, db)

    stmt = select(Trip).where(
        Trip.user_vehicle_id == vehicle.id,
        Trip.id == trip_id,
        Trip.start_lat.is_not(None),
        Trip.start_lon.is_not(None),
        Trip.end_lat.is_not(None),
        Trip.end_lon.is_not(None),
    )
    res = await db.execute(stmt)
    trip = res.scalar_one_or_none()
    if not trip:
        raise HTTPException(status_code=404, detail="Trip not found")

    # Fetch start and end elevations concurrently
    start_elev = await _get_nearest_elevation_async(trip.start_lat, trip.start_lon, vehicle.id, db)
    end_elev = await _get_nearest_elevation_async(trip.end_lat, trip.end_lon, vehicle.id, db)

    # Fallback: use 0 if one is missing
    start_elev = start_elev if start_elev is not None else (end_elev or 0)
    end_elev = end_elev if end_elev is not None else (start_elev or 0)

    elevation_gain_m = max(0, end_elev - start_elev)
    elevation_loss_m = max(0, start_elev - end_elev)
    net_elevation_m = end_elev - start_elev

    return {
        "trip_id": trip_id,
        "start_elevation_m": round(start_elev, 1),
        "end_elevation_m": round(end_elev, 1),
        "elevation_gain_m": round(elevation_gain_m, 1),
        "elevation_loss_m": round(elevation_loss_m, 1),
        "net_elevation_m": round(net_elevation_m, 1),
    }


async def _get_nearest_elevation_async(lat: float, lon: float, vehicle_id: uuid.UUID, db: AsyncSession) -> float | None:
    """Get elevation from vehicle_positions nearest to given lat/lon (async helper)."""
    if lat is None or lon is None:
        return None
    try:
        res = await db.execute(
            text("""
                SELECT elevation_m FROM vehicle_positions
                WHERE user_vehicle_id = :vid
                  AND elevation_m IS NOT NULL
                  AND latitude IS NOT NULL
                  AND longitude IS NOT NULL
                ORDER BY (
                    POWER(latitude - :lat, 2) + POWER(longitude - :lon, 2)
                ) ASC
                LIMIT 1
            """),
            {"vid": str(vehicle_id), "lat": lat, "lon": lon}
        )
        row = res.first()
        return float(row[0]) if row else None
    except Exception:
        return None


@router.get("/{vehicle_id}/positions", response_model=list[PositionItem])
async def get_positions(
    vehicle_id: uuid.UUID,
    from_date: datetime | None = Query(default=None),
    to_date: datetime | None = Query(default=None),
    limit: int = Query(default=10000, ge=1, le=50000),
    skip: int = Query(default=0, ge=0),
    user: User = Depends(get_current_active_user),
    db: AsyncSession = Depends(get_db),
):
    vehicle = await _get_user_vehicle(vehicle_id, user, db)
    stmt = select(VehiclePosition).where(
        VehiclePosition.user_vehicle_id == vehicle.id
    )
    stmt = _apply_time_filters(
        stmt, VehiclePosition.captured_at, from_date, to_date, limit
    )
    result = await db.execute(stmt)
    return result.scalars().all()


@router.get("/{vehicle_id}/air-conditioning", response_model=list[AirConditioningItem])
async def get_air_conditioning_history(
    vehicle_id: uuid.UUID,
    from_date: datetime | None = Query(default=None),
    to_date: datetime | None = Query(default=None),
    limit: int = Query(default=10000, ge=1, le=50000),
    skip: int = Query(default=0, ge=0),
    user: User = Depends(get_current_active_user),
    db: AsyncSession = Depends(get_db),
):
    vehicle = await _get_user_vehicle(vehicle_id, user, db)
    stmt = select(AirConditioningState).where(
        AirConditioningState.user_vehicle_id == vehicle.id
    )
    stmt = _apply_time_filters(stmt, AirConditioningState.captured_at, from_date, to_date, limit)
    result = await db.execute(stmt)
    return result.scalars().all()


@router.get("/{vehicle_id}/maintenance", response_model=list[MaintenanceItem])
async def get_maintenance_history(
    vehicle_id: uuid.UUID,
    from_date: datetime | None = Query(default=None),
    to_date: datetime | None = Query(default=None),
    limit: int = Query(default=10000, ge=1, le=50000),
    skip: int = Query(default=0, ge=0),
    user: User = Depends(get_current_active_user),
    db: AsyncSession = Depends(get_db),
):
    vehicle = await _get_user_vehicle(vehicle_id, user, db)
    stmt = select(MaintenanceReport).where(
        MaintenanceReport.user_vehicle_id == vehicle.id
    )
    stmt = _apply_time_filters(stmt, MaintenanceReport.captured_at, from_date, to_date, limit)
    result = await db.execute(stmt)
    return result.scalars().all()


@router.get("/{vehicle_id}/odometer", response_model=list[OdometerItem])
async def get_odometer_history(
    vehicle_id: uuid.UUID,
    from_date: datetime | None = Query(default=None),
    to_date: datetime | None = Query(default=None),
    limit: int = Query(default=10000, ge=1, le=50000),
    skip: int = Query(default=0, ge=0),
    user: User = Depends(get_current_active_user),
    db: AsyncSession = Depends(get_db),
):
    vehicle = await _get_user_vehicle(vehicle_id, user, db)
    stmt = select(OdometerReading).where(
        OdometerReading.user_vehicle_id == vehicle.id
    )
    stmt = _apply_time_filters(stmt, OdometerReading.captured_at, from_date, to_date, limit)
    result = await db.execute(stmt)
    rows = result.scalars().all()
    _log_statistics_query(
        "odometer", vehicle_id, from_date=from_date, to_date=to_date, limit=limit, result_count=len(rows), sql=_stmt_to_sql(stmt)
    )
    return rows


@router.get("/{vehicle_id}/connection-states", response_model=list[ConnectionStateItem])
async def get_connection_states(
    vehicle_id: uuid.UUID,
    from_date: datetime | None = Query(default=None),
    to_date: datetime | None = Query(default=None),
    limit: int = Query(default=10000, ge=1, le=50000),
    skip: int = Query(default=0, ge=0),
    user: User = Depends(get_current_active_user),
    db: AsyncSession = Depends(get_db),
):
    vehicle = await _get_user_vehicle(vehicle_id, user, db)
    stmt = select(ConnectionState).where(
        ConnectionState.user_vehicle_id == vehicle.id
    )
    stmt = _apply_time_filters(stmt, ConnectionState.captured_at, from_date, to_date, limit)
    result = await db.execute(stmt)
    return result.scalars().all()


@router.get("/{vehicle_id}/overview/state-bands", response_model=list[StateBandItem])
async def get_overview_state_bands(
    vehicle_id: uuid.UUID,
    from_date: datetime | None = Query(default=None),
    to_date: datetime | None = Query(default=None),
    limit: int = Query(default=10000, ge=1, le=50000),
    skip: int = Query(default=0, ge=0),
    user: User = Depends(get_current_active_user),
    db: AsyncSession = Depends(get_db),
):
    """Return time bands for Car Overview state timeline: Online, Climatization, Charging, Driving."""
    vehicle = await _get_user_vehicle(vehicle_id, user, db)
    bands: list[StateBandItem] = []

    # Charging: from charging_states (CHARGING/CONSERVATION); merge consecutive rows within 30 min into one band
    stmt_c = (
        select(ChargingState.first_date, ChargingState.last_date)
        .where(
            ChargingState.user_vehicle_id == vehicle.id,
            ChargingState.state.in_(["CHARGING", "CONSERVATION"]),
        )
    )
    if from_date:
        stmt_c = stmt_c.where(ChargingState.last_date >= from_date)
    if to_date:
        stmt_c = stmt_c.where(ChargingState.first_date <= to_date)
    stmt_c = stmt_c.order_by(ChargingState.first_date.asc()).limit(limit * 2)
    rows_c = (await db.execute(stmt_c)).all()
    _merge_bands(rows_c, bands, "charging", gap_max=timedelta(minutes=30), from_attr="first_date", to_attr="last_date")

    # Driving: from connection_states where ignition_on=True or in_motion=True (collector never writes Trip)
    stmt_conn_drive = (
        select(ConnectionState.captured_at, ConnectionState.ignition_on, ConnectionState.in_motion)
        .where(ConnectionState.user_vehicle_id == vehicle.id)
    )
    if from_date:
        stmt_conn_drive = stmt_conn_drive.where(ConnectionState.captured_at >= from_date)
    if to_date:
        stmt_conn_drive = stmt_conn_drive.where(ConnectionState.captured_at <= to_date)
    stmt_conn_drive = stmt_conn_drive.order_by(ConnectionState.captured_at.asc()).limit(limit * 2)
    rows_drive = (await db.execute(stmt_conn_drive)).all()
    i = 0
    while i < len(rows_drive):
        r = rows_drive[i]
        if r.ignition_on is True or r.in_motion is True:
            t_from = r.captured_at
            t_to = r.captured_at
            j = i + 1
            while j < len(rows_drive) and (rows_drive[j].ignition_on is True or rows_drive[j].in_motion is True):
                t_to = rows_drive[j].captured_at
                j += 1
            bands.append(StateBandItem(from_date=t_from, to_date=t_to, state="driving"))
            i = j
        else:
            i += 1

    # Online: build intervals from connection_states (consecutive is_online=True)
    stmt_conn = (
        select(ConnectionState.captured_at, ConnectionState.is_online)
        .where(ConnectionState.user_vehicle_id == vehicle.id)
    )
    if from_date:
        stmt_conn = stmt_conn.where(ConnectionState.captured_at >= from_date)
    if to_date:
        stmt_conn = stmt_conn.where(ConnectionState.captured_at <= to_date)
    stmt_conn = stmt_conn.order_by(ConnectionState.captured_at.asc()).limit(limit * 2)
    rows_conn = (await db.execute(stmt_conn)).all()
    i = 0
    while i < len(rows_conn):
        if rows_conn[i].is_online is True:
            t_from = rows_conn[i].captured_at
            t_to = rows_conn[i].captured_at
            j = i + 1
            while j < len(rows_conn) and rows_conn[j].is_online is True:
                t_to = rows_conn[j].captured_at
                j += 1
            bands.append(StateBandItem(from_date=t_from, to_date=t_to, state="online"))
            i = j
        else:
            i += 1

    # Climatization: air_conditioning_states where state != 'OFF'; merge consecutive within 30 min
    stmt_ac = (
        select(AirConditioningState.captured_at)
        .where(
            AirConditioningState.user_vehicle_id == vehicle.id,
            AirConditioningState.state.isnot(None),
            AirConditioningState.state != "OFF",
        )
    )
    if from_date:
        stmt_ac = stmt_ac.where(AirConditioningState.captured_at >= from_date)
    if to_date:
        stmt_ac = stmt_ac.where(AirConditioningState.captured_at <= to_date)
    stmt_ac = stmt_ac.order_by(AirConditioningState.captured_at.asc()).limit(limit * 2)
    rows_ac = (await db.execute(stmt_ac)).all()
    # Build (first_date, last_date) pairs: use captured_at for both; merge if next row within 30 min
    ac_bands: list[tuple[datetime, datetime]] = []
    for r in rows_ac:
        t = r.captured_at
        if ac_bands and (t - ac_bands[-1][1]) <= timedelta(minutes=30):
            ac_bands[-1] = (ac_bands[-1][0], t)
        else:
            ac_bands.append((t, t))
    for t_from, t_to in ac_bands:
        bands.append(StateBandItem(from_date=t_from, to_date=t_to, state="climatization"))

    bands.sort(key=lambda b: b.from_date)
    result = bands[:limit]
    bands_by_state: dict[str, int] = {}
    for b in result:
        bands_by_state[b.state] = bands_by_state.get(b.state, 0) + 1
    sql_parts = [_stmt_to_sql(stmt_c), _stmt_to_sql(stmt_conn_drive), _stmt_to_sql(stmt_conn), _stmt_to_sql(stmt_ac)]
    sql_combined = " | ".join(p for p in sql_parts if p) or None
    _log_statistics_query(
        "overview/state-bands", vehicle_id, from_date=from_date, to_date=to_date, limit=limit, result_count=len(result), extra={"bands_by_state": bands_by_state}, sql=sql_combined
    )
    return result


@router.get("/{vehicle_id}/overview/wltp", response_model=WLTPResponse)
async def get_overview_wltp(
    vehicle_id: uuid.UUID,
    user: User = Depends(get_current_active_user),
    db: AsyncSession = Depends(get_db),
):
    """WLTP range in km for reference line (from user setting, drives, or specifications)."""
    vehicle = await _get_user_vehicle(vehicle_id, user, db)

    # 1. User setting (Priority)
    if vehicle.wltp_range_km:
        return WLTPResponse(wltp_range_km=vehicle.wltp_range_km)

    # 2. Latest drive entry
    stmt = (
        select(Drive.wltp_range)
        .where(Drive.user_vehicle_id == vehicle.id, Drive.wltp_range.isnot(None))
        .order_by(Drive.id.desc())
        .limit(1)
    )
    row = (await db.execute(stmt)).scalar_one_or_none()
    if row is not None:
        return WLTPResponse(wltp_range_km=float(row))
    
    # 3. Fallback to specifications
    spec = vehicle.specifications or {}
    wltp = spec.get("wltpRange") or spec.get("wltp_range")
    if wltp is not None:
        try:
            return WLTPResponse(wltp_range_km=float(wltp))
        except (TypeError, ValueError):
            pass

    return WLTPResponse(wltp_range_km=None)


def _apply_time_filters_range_drive(
    stmt, from_date: datetime | None, to_date: datetime | None, limit: int, date_col, skip: int = 0
):
    if from_date:
        stmt = stmt.where(date_col >= from_date)
    if to_date:
        stmt = stmt.where(date_col <= to_date)
    return stmt.order_by(date_col.asc()).limit(limit * 2)


@router.get("/{vehicle_id}/overview/range-at-100", response_model=list[dict])
async def get_overview_range_at_100(
    vehicle_id: uuid.UUID,
    from_date: datetime | None = Query(default=None),
    to_date: datetime | None = Query(default=None),
    limit: int = Query(default=10000, ge=1, le=50000),
    skip: int = Query(default=0, ge=0),
    user: User = Depends(get_current_active_user),
    db: AsyncSession = Depends(get_db),
):
    vehicle = await _get_user_vehicle(vehicle_id, user, db)
    stmt = (
        select(
            DriveRange.first_date,
            DriveRange.last_date,
            (DriveRange.range_km / (DriveLevel.level / 100.0)).label("range_estimated_full"),
        )
        .join(Drive, DriveRange.drive_id == Drive.id)
        .join(
            DriveLevel,
            (DriveLevel.drive_id == DriveRange.drive_id)
            & (DriveLevel.first_date == DriveRange.first_date)
        )
        .where(
            Drive.user_vehicle_id == vehicle.id,
            DriveLevel.level.isnot(None),
            DriveLevel.level > 0,
            DriveRange.range_km.isnot(None),
        )
    )
    stmt = _apply_time_filters(
        stmt, DriveRange.last_date, from_date, to_date, limit
    )
    rows = (await db.execute(stmt)).all()
    out = []
    for r in rows:
        val = float(r.range_estimated_full)
        out.append({"time": r.first_date.isoformat(), "range_estimated_full": val})
        out.append({"time": (r.last_date or r.first_date).isoformat(), "range_estimated_full": val})
    out.sort(key=lambda p: p["time"])
    out = out[: limit * 2]
    return out


@router.get("/{vehicle_id}/overview/efficiency", response_model=list[dict])
async def get_overview_efficiency(
    vehicle_id: uuid.UUID,
    from_date: datetime | None = Query(default=None),
    to_date: datetime | None = Query(default=None),
    limit: int = Query(default=10000, ge=1, le=50000),
    skip: int = Query(default=0, ge=0),
    user: User = Depends(get_current_active_user),
    db: AsyncSession = Depends(get_db),
):
    """Efficiency % = range_estimated_full / wltp_range * 100 (Grafana-style)."""
    vehicle = await _get_user_vehicle(vehicle_id, user, db)
    wltp_resp = await get_overview_wltp(vehicle_id, user, db)
    wltp = wltp_resp.wltp_range_km
    if wltp is None or wltp <= 0:
        return []

    stmt = (
        select(
            DriveRange.first_date,
            DriveRange.last_date,
            (((DriveRange.range_km / (DriveLevel.level / 100.0)) / float(wltp)) * 100.0).label("efficiency_pct"),
        )
        .join(Drive, DriveRange.drive_id == Drive.id)
        .join(
            DriveLevel,
            (DriveLevel.drive_id == DriveRange.drive_id)
            & (DriveLevel.first_date == DriveRange.first_date)
        )
        .where(
            Drive.user_vehicle_id == vehicle.id,
            DriveLevel.level.isnot(None),
            DriveLevel.level > 0,
            DriveRange.range_km.isnot(None),
        )
    )
    stmt = _apply_time_filters(
        stmt, DriveRange.last_date, from_date, to_date, limit
    )
    rows = (await db.execute(stmt)).all()
    out = []
    for r in rows:
        val = float(r.efficiency_pct)
        out.append({"time": r.first_date.isoformat(), "efficiency_pct": val})
        out.append({"time": (r.last_date or r.first_date).isoformat(), "efficiency_pct": val})
    out.sort(key=lambda p: p["time"])
    out = out[: limit * 2]
    return out


@router.get("/{vehicle_id}/statistics", response_model=list[StatisticsPeriod])
async def get_statistics(
    vehicle_id: uuid.UUID,
    period: str = Query(default="day", pattern="^(day|week|month|year)$"),
    limit: int = Query(default=30, ge=1, le=365),
    from_date: datetime | None = Query(default=None),
    to_date: datetime | None = Query(default=None),
    skip: int = Query(default=0, ge=0),
    user: User = Depends(get_current_active_user),
    db: AsyncSession = Depends(get_db),
):
    vehicle = await _get_user_vehicle(vehicle_id, user, db)

    trunc_map = {"day": "day", "week": "week", "month": "month", "year": "year"}
    trunc = trunc_map[period]

    # Sub-query for Trips
    trip_where = [Trip.user_vehicle_id == vehicle.id]
    if from_date:
        trip_where.append(Trip.start_date >= from_date)
    if to_date:
        trip_where.append(Trip.start_date <= to_date)
    time_driven_expr = func.sum(case((Trip.end_date.isnot(None), func.extract("epoch", Trip.end_date - Trip.start_date)), else_=func.extract("epoch", func.now() - Trip.start_date),))
    median_expr = func.percentile_cont(0.5).within_group((Trip.end_odometer - Trip.start_odometer).asc()).label("median_distance")
    # Use vehicle's home timezone for day/week/month/year truncation so trips
    # near local midnight are bucketed into the correct calendar day, not UTC day.
    # Falls back to 'Europe/Vilnius' if home_tz not set or not in whitelist.
    tz = _tz_for_vehicle(vehicle)
    # Use SQLAlchemy .op() for idiomatic AT TIME ZONE — tz is already validated
    # by _tz_for_vehicle() against the IANA whitelist before reaching SQL.
    local_start = Trip.start_date.op("AT TIME ZONE")(tz)
    stmt_trip = (
        select(
            func.date_trunc(trunc, local_start).label("period"),
            func.count().label("drives_count"),
            func.coalesce(func.sum(Trip.end_odometer - Trip.start_odometer), 0).label("total_distance"),
            func.coalesce(time_driven_expr, 0).label("time_driven_seconds"),
            median_expr,
            # Only trips with a real figure: NULL and 0 kWh (with distance) are unknown energy, not 0.
            # NULL when no trip of the period has one. energy_drives says how many drives the sum
            # covers, so a partly measured day is shown as such (review of #277).
            func.sum(Trip.kwh_consumed).filter(Trip.kwh_consumed > 0).label("total_consumed"),
            func.count().filter(Trip.kwh_consumed > 0).label("energy_drives"),
        )
        .where(*trip_where)
        # PostgreSQL allows referencing SELECT aliases in GROUP BY / ORDER BY.
        # Use the labeled 'period' column directly to avoid repeating the
        # date_trunc expression and eliminate any remaining f-string SQL risk.
        .group_by(text("period"))
        .order_by(text("period DESC"))
        .offset(skip).limit(limit)
    )
    trip_stats = await db.execute(stmt_trip)
    trip_rows = {row.period: row for row in trip_stats.all()}


    # Sub-query for Charging
    charge_where = [ChargingSession.user_vehicle_id == vehicle.id]
    if from_date:
        charge_where.append(ChargingSession.session_start >= from_date)
    if to_date:
        charge_where.append(ChargingSession.session_start <= to_date)
    time_charging_expr = func.sum(func.extract("epoch", func.coalesce(ChargingSession.session_end, func.now()) - ChargingSession.session_start,))
    # Use vehicle's home timezone for charging session day truncation
    local_charge_start = ChargingSession.session_start.op("AT TIME ZONE")(tz)
    stmt_charge = (
        select(
            func.date_trunc(trunc, local_charge_start).label("period"),
            func.count().label("sessions_count"),
            func.coalesce(func.sum(ChargingSession.energy_kwh), 0).label("total_energy"),
            func.coalesce(time_charging_expr, 0).label("time_charging_seconds"),
        )
        .where(*charge_where)
        # Reference the SELECT alias 'period' to avoid repeating expression
        .group_by(text("period"))
        .order_by(text("period DESC"))
        .offset(skip).limit(limit)
    )
    charge_stats = await db.execute(stmt_charge)
    charge_rows = {row.period: row for row in charge_stats.all()}

    # Consumption sourced directly from Trip.kwh_consumed (v_daily_consumption view skipped —
    # it misses days where charging happened during a parked period, causing 0kWh for those days)
    # NOTE: consume_rows is intentionally left as {} — trips.kwh_consumed already in stmt_trip
    consume_rows = {}

    # Merge results
    all_periods = sorted(set(list(trip_rows.keys()) + list(charge_rows.keys())), reverse=True)[:limit]


    results = []
    for p in all_periods:
        tr = trip_rows.get(p)
        cr = charge_rows.get(p)
        sessions_count = int(cr.sessions_count) if cr else 0
        total_energy = float(cr.total_energy) if cr else 0
        time_charging = float(cr.time_charging_seconds) if cr else 0
        # No trips: nothing was driven, so 0. Trips without any kWh: unknown (None).
        if tr is None:
            total_consumed: float | None = 0.0
        else:
            total_consumed = float(tr.total_consumed) if tr.total_consumed is not None else None
        results.append(
            StatisticsPeriod(
                period=p.isoformat() if p else "",
                drives_count=int(tr.drives_count) if tr else 0,
                total_distance_km=float(tr.total_distance) if tr else 0,
                time_driven_seconds=float(tr.time_driven_seconds) if tr else 0,
                median_distance_km=float(tr.median_distance) if tr and tr.median_distance is not None else None,
                charging_sessions_count=sessions_count,
                total_energy_kwh=total_energy,
                total_kwh_consumed=total_consumed,
                energy_drives_count=int(tr.energy_drives) if tr else 0,
                avg_energy_per_session_kwh=round(total_energy / sessions_count, 2) if sessions_count else 0,
                time_charging_seconds=time_charging,
            )
        )

    _log_statistics_query(
        "statistics", vehicle_id, from_date=from_date, to_date=to_date, limit=limit, result_count=len(results), extra={"period": period}, sql=" | ".join(filter(None, [_stmt_to_sql(stmt_trip), _stmt_to_sql(stmt_charge)])) or None
    )
    return results


@router.get("/{vehicle_id}/overview/battery-temperature", response_model=list[dict])
async def get_battery_temperature(
    vehicle_id: uuid.UUID,
    from_date: datetime | None = Query(default=None),
    to_date: datetime | None = Query(default=None),
    limit: int = Query(default=10000, ge=1, le=50000),
    skip: int = Query(default=0, ge=0),
    user: User = Depends(get_current_active_user),
    db: AsyncSession = Depends(get_db),
):
    vehicle = await _get_user_vehicle(vehicle_id, user, db)
    stmt = (
        select(BatteryTemperature.first_date, BatteryTemperature.battery_temperature)
        .where(
            BatteryTemperature.user_vehicle_id == vehicle.id,
            BatteryTemperature.battery_temperature.isnot(None),
        )
    )
    stmt = _apply_time_filters(stmt, BatteryTemperature.first_date, from_date, to_date, limit)
    rows = (await db.execute(stmt)).all()
    return [{"time": r.first_date.isoformat(), "battery_temperature": float(r.battery_temperature)} for r in rows]

@router.get("/{vehicle_id}/overview/charging-power", response_model=list[dict])
async def get_charging_power(
    vehicle_id: uuid.UUID,
    from_date: datetime | None = Query(default=None),
    to_date: datetime | None = Query(default=None),
    limit: int = Query(default=10000, ge=1, le=50000),
    skip: int = Query(default=0, ge=0),
    user: User = Depends(get_current_active_user),
    db: AsyncSession = Depends(get_db),
):
    vehicle = await _get_user_vehicle(vehicle_id, user, db)
    stmt = (
        select(ChargingPower.first_date, ChargingPower.power)
        .where(
            ChargingPower.user_vehicle_id == vehicle.id,
            ChargingPower.power.isnot(None),
        )
    )
    stmt = _apply_time_filters(stmt, ChargingPower.first_date, from_date, to_date, limit)
    rows = (await db.execute(stmt)).all()
    return [{"time": r.first_date.isoformat(), "power": float(r.power)} for r in rows]


@router.get("/{vehicle_id}/overview/electric-consumption", response_model=list[dict])
async def get_overview_electric_consumption(
    vehicle_id: uuid.UUID,
    from_date: datetime | None = Query(default=None),
    to_date: datetime | None = Query(default=None),
    limit: int = Query(default=10000, ge=1, le=50000),
    skip: int = Query(default=0, ge=0),
    user: User = Depends(get_current_active_user),
    db: AsyncSession = Depends(get_db),
):
    vehicle = await _get_user_vehicle(vehicle_id, user, db)
    # Get battery capacity from vehicle spec, fallback to 77 kWh (Enyaq 80)
    battery_kwh = float(vehicle.battery_capacity_kwh) if vehicle.battery_capacity_kwh else 77.0
    
    # Consumption (kWh/100km) = (battery_capacity / range_estimated_full) * 100
    stmt = (
        select(
            DriveRange.first_date,
            DriveRange.last_date,
            ((battery_kwh / (DriveRange.range_km / (DriveLevel.level / 100.0))) * 100.0).label("consumption"),
        )
        .join(Drive, DriveRange.drive_id == Drive.id)
        .join(
            DriveLevel,
            (DriveLevel.drive_id == DriveRange.drive_id)
            & (DriveLevel.first_date == DriveRange.first_date)
        )
        .where(
            Drive.user_vehicle_id == vehicle.id,
            DriveLevel.level.isnot(None),
            DriveLevel.level > 0,
            DriveRange.range_km.isnot(None),
            DriveRange.range_km > 0
        )
    )
    stmt = _apply_time_filters(
        stmt, DriveRange.last_date, from_date, to_date, limit
    )
    rows = (await db.execute(stmt)).all()
    out = []
    for r in rows:
        val = float(r.consumption)
        out.append({"time": r.first_date.isoformat(), "consumption": val})
        out.append({"time": (r.last_date or r.first_date).isoformat(), "consumption": val})
    out.sort(key=lambda p: p["time"])
    return out[: limit * 2]


@router.get("/{vehicle_id}/overview/visited", response_model=list[VisitedLocationItem])
async def get_visited_locations(
    vehicle_id: uuid.UUID,
    from_date: datetime | None = Query(default=None),
    to_date: datetime | None = Query(default=None),
    limit: int = Query(default=10000, ge=1, le=50000),
    skip: int = Query(default=0, ge=0),
    user: User = Depends(get_current_active_user),
    db: AsyncSession = Depends(get_db),
):
    """Historical visited locations combining vehicle positions and charging session locations."""
    from sqlalchemy import union_all, literal_column
    vehicle = await _get_user_vehicle(vehicle_id, user, db)

    # 1. Drive positions
    q1 = select(
        VehiclePosition.latitude,
        VehiclePosition.longitude,
        VehiclePosition.captured_at.label("timestamp"),
        literal_column("'position'").label("source")
    ).where(VehiclePosition.user_vehicle_id == vehicle.id)
    if from_date:
        q1 = q1.where(VehiclePosition.captured_at >= from_date)
    if to_date:
        q1 = q1.where(VehiclePosition.captured_at <= to_date)

    # 2. Charging session locations
    q2 = select(
        ChargingSession.latitude,
        ChargingSession.longitude,
        ChargingSession.session_start.label("timestamp"),
        literal_column("'charging'").label("source")
    ).where(
        ChargingSession.user_vehicle_id == vehicle.id,
        ChargingSession.latitude.isnot(None),
        ChargingSession.longitude.isnot(None),
    )
    if from_date:
        q2 = q2.where(ChargingSession.session_start >= from_date)
    if to_date:
        q2 = q2.where(ChargingSession.session_start <= to_date)

    # Combine with UNION ALL and paginate in SQL natively
    stmt = union_all(q1, q2).order_by(text("timestamp ASC")).offset(skip).limit(limit)
    
    rows = (await db.execute(stmt)).all()
    results = [
        VisitedLocationItem(latitude=r.latitude, longitude=r.longitude, timestamp=r.timestamp, source=r.source)
        for r in rows
    ]

    _log_statistics_query(
        "overview/visited", vehicle_id, from_date=from_date, to_date=to_date,
        limit=limit, result_count=len(results),
    )
    return results


@router.get("/{vehicle_id}/overview/top-places", response_model=list[TopPlaceItem])
async def get_top_places(
    vehicle_id: uuid.UUID,
    from_date: datetime | None = Query(default=None),
    to_date: datetime | None = Query(default=None),
    limit: int = Query(default=5, ge=1, le=20),
    user: User = Depends(get_current_active_user),
    db: AsyncSession = Depends(get_db),
):
    """
    Top places by time spent there, from stays built poll by poll (app.services.time_budget).
    - Known geofences: one row per geofence at the geofence centre
    - Unknown locations: one row per 4-dp grid cell (~11 m), reverse geocoded

    Not from `v_place_stay_durations`: that view takes each PARKED band of `vehicle_states` as a
    stay, and the collector closes a band after one parked poll, so a night at home became a
    dozen 30-minute "stays". The view stays in place for other readers (AI SQL tool).
    """
    vehicle = await _get_user_vehicle(vehicle_id, user, db)
    first = await time_budget.first_poll_at(db, vehicle.id) if from_date is None else None
    window_from, window_to = time_budget.window_or_default(from_date, to_date, first)
    totals = await time_budget.load_top_places(db, vehicle, window_from, window_to, limit)

    places = []
    for p in totals:
        place_name = p.place_name
        # Unknown locations: reverse geocode the coordinates to get an address
        if p.is_unknown_location:
            address = await reverse_geocode_address(p.latitude, p.longitude)
            if address:
                place_name = address
            elif p.geofence_address:
                place_name = p.geofence_address  # fallback to stored address

        places.append(TopPlaceItem(
            geofence_id=p.geofence_id,
            place_name=place_name,
            latitude=p.latitude,
            longitude=p.longitude,
            total_seconds=p.total_seconds,
            stay_count=p.stay_count,
        ))

    _log_statistics_query(
        "overview/top-places", vehicle_id,
        from_date=from_date, to_date=to_date,
        result_count=len(places),
    )
    return places
