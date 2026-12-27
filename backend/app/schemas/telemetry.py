from datetime import datetime
import uuid

from pydantic import BaseModel, Field, model_validator


class TimeRangeParams(BaseModel):
    from_date: datetime | None = None
    to_date: datetime | None = None
    limit: int = Field(default=100, ge=1, le=1000)


class BatteryHistoryItem(BaseModel):
    timestamp: datetime
    level: float


class RangeHistoryItem(BaseModel):
    timestamp: datetime
    range_km: float


class ChargingSessionItem(BaseModel):
    id: int
    session_start: datetime | None = None
    session_end: datetime | None = None
    start_level: float | None = None
    end_level: float | None = None
    charging_type: str | None = None
    energy_kwh: float | None = None
    actual_cost_eur: float | None = None
    base_cost_eur: float | None = None
    latitude: float | None = None
    longitude: float | None = None
    charging_plan_id: uuid.UUID | None = None
    # Charging place (#188): matched user geofence, or None = Unknown.
    geofence_id: uuid.UUID | None = None
    place_name: str | None = None
    place_manual: bool = False
    # receipt (actual_cost_eur) | place_tariff (billing kWh x place tariff) | none
    cost_basis: str = "none"
    estimated_cost_eur: float | None = None

    model_config = {"from_attributes": True}


class ChargingSessionPlaceSet(BaseModel):
    """Set the place of a charging session by hand. geofence_id None = Unknown, kept that way by matching."""
    geofence_id: uuid.UUID | None = None


class ChargingProviderItem(BaseModel):
    """One charging provider of the user: canonical (most used) spelling, sessions, last session start.
    `provider_key` groups spelling variants; `spellings` maps each stored spelling to its sessions."""
    provider_key: str
    name: str
    sessions_count: int
    last_used: datetime | None = None
    spellings: dict[str, int] = {}


class ChargingProviderMerge(BaseModel):
    """Move every session of provider `source` (all its spellings) to `target`, for this user only."""
    source: str = Field(min_length=1, max_length=100)
    target: str = Field(min_length=1, max_length=100)


class ChargingProviderMergeResult(BaseModel):
    name: str
    sessions_updated: int


class ChargingSessionCreate(BaseModel):
    session_start: datetime
    session_end: datetime | None = None
    start_level: float | None = Field(default=None, ge=0, le=100)
    end_level: float | None = Field(default=None, ge=0, le=100)
    energy_kwh: float | None = Field(default=None, ge=0)
    actual_cost_eur: float | None = Field(default=None, ge=0)
    provider_name: str | None = None
    charging_type: str | None = None


class ChargingStateItem(BaseModel):
    first_date: datetime
    last_date: datetime
    state: str | None = None
    charge_power_kw: float | None = None
    charge_rate_km_per_hour: float | None = None
    remaining_time_min: int | None = None
    target_soc_pct: int | None = None
    battery_pct: int | None = None
    remaining_range_m: int | None = None
    charge_type: str | None = None

    model_config = {"from_attributes": True}


class TripItem(BaseModel):
    id: int
    start_date: datetime
    end_date: datetime | None = None
    start_lat: float | None = None
    start_lon: float | None = None
    end_lat: float | None = None
    end_lon: float | None = None
    start_odometer: float | None = None
    end_odometer: float | None = None
    data_quality: str | None = None  # None = measured; estimated_start | estimated_times | skoda_history | reconstructed | manually_corrected
    manually_edited: bool = False
    distance_km: float | None = None
    kwh_consumed: float | None = None

    model_config = {"from_attributes": True}


class TripEdit(BaseModel):
    """Fields a user may correct. Anything left out stays as it is.

    The endpoint coordinates move only the start/end pins and their reverse-geocoded place label;
    they never add position samples, so a dashed "direct" trip stays dashed (#298)."""
    start_date: datetime | None = None
    end_date: datetime | None = None
    distance_km: float | None = Field(default=None, ge=0, le=5000)
    kwh_consumed: float | None = Field(default=None, ge=0, le=1000)
    start_lat: float | None = Field(default=None, ge=-90, le=90)
    start_lon: float | None = Field(default=None, ge=-180, le=180)
    end_lat: float | None = Field(default=None, ge=-90, le=90)
    end_lon: float | None = Field(default=None, ge=-180, le=180)

    @model_validator(mode="after")
    def _coords_in_pairs(self) -> "TripEdit":
        # A place is a point: moving one axis without the other would leave an endpoint half on the
        # old spot. Require lat+lon together (both or neither) for each end.
        if (self.start_lat is None) != (self.start_lon is None):
            raise ValueError("start_lat and start_lon must be provided together.")
        if (self.end_lat is None) != (self.end_lon is None):
            raise ValueError("end_lat and end_lon must be provided together.")
        return self


class TripCreate(BaseModel):
    """Create a user-entered trip to fill a gap between two recorded trips (#298).

    The new trip carries **no** position samples, so it always renders as a dashed/direct line —
    filling a gap never fabricates a recorded road route. ``data_quality`` is forced to
    ``"inferred"`` and ``manually_edited`` to True by the endpoint, so syncs leave it alone."""
    start_date: datetime
    end_date: datetime
    # A gap fill is a trip the car actually drove, so distance must be positive. Energy, if given,
    # must be positive too — unknown energy is omitted (NULL), never stored as 0 (a 0-kWh trip with
    # distance would skew average-consumption stats toward zero).
    distance_km: float = Field(gt=0, le=5000)
    kwh_consumed: float | None = Field(default=None, gt=0, le=1000)
    start_lat: float | None = Field(default=None, ge=-90, le=90)
    start_lon: float | None = Field(default=None, ge=-180, le=180)
    end_lat: float | None = Field(default=None, ge=-90, le=90)
    end_lon: float | None = Field(default=None, ge=-180, le=180)

    @model_validator(mode="after")
    def _coords_in_pairs(self) -> "TripCreate":
        # Reject timezone-naive timestamps up front (422): the trip columns are TIMESTAMPTZ, so a
        # naive value would otherwise 500 — a TypeError on the aware/naive comparison, or an asyncpg
        # DataError in the overlap query. The web client always sends UTC ISO (…Z).
        if self.start_date.tzinfo is None or self.end_date.tzinfo is None:
            raise ValueError("start_date and end_date must include a timezone.")
        if (self.start_lat is None) != (self.start_lon is None):
            raise ValueError("start_lat and start_lon must be provided together.")
        if (self.end_lat is None) != (self.end_lon is None):
            raise ValueError("end_lat and end_lon must be provided together.")
        return self


class TripGap(BaseModel):
    """A gap between two consecutive recorded trips that a single trip could fill (#298).

    The suggestion is derived from the neighbours: it starts where the previous trip ended and
    ends where the next trip began. ``distance_km`` is the odometer delta across the gap when both
    readings exist (else None — the user supplies it). It is an **estimate** the user confirms or
    edits; the app does not claim exactly one trip is missing (two or more cannot be told apart
    from the neighbours alone)."""
    prev_trip_id: int
    next_trip_id: int
    start_date: datetime
    end_date: datetime
    start_lat: float | None = None
    start_lon: float | None = None
    end_lat: float | None = None
    end_lon: float | None = None
    distance_km: float | None = None
    # True when distance_km came from an odometer delta (a known number) rather than being unknown.
    distance_from_odometer: bool = False


class TripAnalyticsItem(BaseModel):
    trip_id: int
    data_quality: str | None = None       # None = measured
    manually_edited: bool = False
    start_time: datetime
    end_time: datetime | None = None
    start_latitude: float | None = None
    start_longitude: float | None = None
    destination_latitude: float | None = None
    destination_longitude: float | None = None
    distance_km: float | None = None
    duration_minutes: float | None = None
    average_speed_kmh: float | None = None
    kwh_used: float | None = None
    efficiency_kwh_100km: float | None = None

    model_config = {"from_attributes": True}


class PositionItem(BaseModel):
    captured_at: datetime
    latitude: float
    longitude: float


class VisitedLocationItem(BaseModel):
    latitude: float
    longitude: float
    timestamp: datetime
    source: str  # "position" or "charging"
    model_config = {"from_attributes": True}


class VehicleStateItem(BaseModel):
    first_date: datetime
    last_date: datetime
    state: str | None = None
    doors_locked: str | None = None
    doors_open: str | None = None
    windows_open: str | None = None
    lights_on: str | None = None
    trunk_open: bool | None = None
    bonnet_open: bool | None = None

    model_config = {"from_attributes": True}


class AirConditioningItem(BaseModel):
    captured_at: datetime
    state: str | None = None
    target_temp_celsius: float | None = None
    outside_temp_celsius: float | None = None
    seat_heating_front_left: bool | None = None
    seat_heating_front_right: bool | None = None
    window_heating_enabled: bool | None = None

    model_config = {"from_attributes": True}


class MaintenanceItem(BaseModel):
    captured_at: datetime
    mileage_in_km: int | None = None
    inspection_due_in_days: int | None = None
    inspection_due_in_km: int | None = None
    oil_service_due_in_days: int | None = None
    oil_service_due_in_km: int | None = None

    model_config = {"from_attributes": True}


class OdometerItem(BaseModel):
    captured_at: datetime
    mileage_in_km: int

    model_config = {"from_attributes": True}


class ConnectionStateItem(BaseModel):
    captured_at: datetime
    is_online: bool | None = None
    in_motion: bool | None = None
    ignition_on: bool | None = None

    model_config = {"from_attributes": True}


class StatisticsPeriod(BaseModel):
    period: str
    drives_count: int = 0
    total_distance_km: float = 0
    time_driven_seconds: float = 0
    median_distance_km: float | None = None
    charging_sessions_count: int = 0
    total_energy_kwh: float = 0  # This will be renamed to "Energy Charged" in the frontend
    # None when the period has trips but none of them carries a kWh figure (unknown, not 0).
    total_kwh_consumed: float | None = 0
    # Drives of the period whose energy is known (kWh > 0); fewer than drives_count = partial sum.
    energy_drives_count: int = 0
    avg_energy_per_session_kwh: float = 0
    time_charging_seconds: float = 0


class StateBandItem(BaseModel):
    """Time band for Car Overview state timeline (e.g. Online, Climatization, Charging, Driving)."""
    from_date: datetime
    to_date: datetime
    state: str  # 'online' | 'climatization' | 'charging' | 'driving'


class RangeAt100Point(BaseModel):
    """Single point for Range at 100% SoC chart (Grafana-style)."""
    time: datetime
    range_estimated_full: float


class EfficiencyPoint(BaseModel):
    """Single point for Efficiency % chart (range_estimated_full / wltp_range * 100)."""
    time: datetime
    efficiency_pct: float


class WLTPResponse(BaseModel):
    """WLTP range in km for reference line (from drives or vehicle specs)."""
    wltp_range_km: float | None = None

class PulseResponse(BaseModel):
    status: str
    battery_pct: int
    remaining_range_km: int
    temperature_celsius: float | None
    weather_code: str | None
    is_online: bool
    charging_power_kw: float
    remaining_charge_time_min: int


class TripElevationStats(BaseModel):
    """Elevation stats for a single trip (start/end elevation from nearest vehicle_positions)."""
    trip_id: int
    start_elevation_m: float | None = None
    end_elevation_m: float | None = None
    elevation_gain_m: float = 0.0
    elevation_loss_m: float = 0.0
    net_elevation_m: float = 0.0

    model_config = {"from_attributes": True}
