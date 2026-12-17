import uuid
from datetime import datetime

from sqlalchemy import Boolean, DateTime, Float, ForeignKey, Integer, String, Text
from sqlalchemy import JSON
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column, relationship

# JSONB on Postgres; a plain JSON column where the models are created on sqlite (tests).
_JSONB = JSONB().with_variant(JSON(), "sqlite")

from app.models.base import Base, TimestampMixin, generate_uuid


class UserVehicle(TimestampMixin, Base):
    __tablename__ = "user_vehicles"

    id: Mapped[uuid.UUID] = mapped_column(primary_key=True, default=generate_uuid)
    user_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True
    )
    vin_hash: Mapped[str] = mapped_column(String(64), unique=True, nullable=False, index=True)
    vin_encrypted: Mapped[str] = mapped_column(Text, nullable=False)
    display_name: Mapped[str | None] = mapped_column(String(100))
    manufacturer: Mapped[str | None] = mapped_column(String(50))
    model: Mapped[str | None] = mapped_column(String(100))
    model_year: Mapped[str | None] = mapped_column(String(4))
    license_plate_encrypted: Mapped[str | None] = mapped_column(Text)
    connector_config_encrypted: Mapped[str | None] = mapped_column(Text)
    collection_enabled: Mapped[bool] = mapped_column(Boolean, default=True, nullable=False)
    incognito_mode: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)
    active_interval_seconds: Mapped[int] = mapped_column(Integer, default=300, nullable=False)
    parked_interval_seconds: Mapped[int] = mapped_column(Integer, default=1800, nullable=False)
    wltp_range_km: Mapped[float | None] = mapped_column(Float)

    image_url: Mapped[str | None] = mapped_column(Text)
    body_type: Mapped[str | None] = mapped_column(String(50))
    trim_level: Mapped[str | None] = mapped_column(String(100))
    exterior_colour: Mapped[str | None] = mapped_column(String(50))
    battery_capacity_kwh: Mapped[float | None] = mapped_column(Float)
    max_charging_power_kw: Mapped[float | None] = mapped_column(Float)
    engine_power_kw: Mapped[float | None] = mapped_column(Float)
    software_version: Mapped[str | None] = mapped_column(String(100))
    capabilities: Mapped[list | None] = mapped_column(_JSONB)
    specifications: Mapped[dict | None] = mapped_column(_JSONB)
    warning_lights: Mapped[list | None] = mapped_column(_JSONB)
    country_code: Mapped[str] = mapped_column(String(2), default="LT", nullable=False)

    # Efficiency calibration (null = use app-level defaults)
    charger_power_kw: Mapped[float | None] = mapped_column(Float, default=None)
    ice_l_per_100km: Mapped[float | None] = mapped_column(Float, default=None)
    uphill_kwh_per_100km_per_100m: Mapped[float | None] = mapped_column(Float, default=None)
    downhill_kwh_per_100km_per_100m: Mapped[float | None] = mapped_column(Float, default=None)
    speed_city_threshold_kmh: Mapped[float | None] = mapped_column(Float, default=None)
    speed_highway_threshold_kmh: Mapped[float | None] = mapped_column(Float, default=None)
    temp_cold_max_celsius: Mapped[float | None] = mapped_column(Float, default=None)
    temp_optimal_min_celsius: Mapped[float | None] = mapped_column(Float, default=None)
    temp_optimal_max_celsius: Mapped[float | None] = mapped_column(Float, default=None)

    # Home location for timezone-aware statistics (e.g. date truncation in local time)
    home_lat: Mapped[float | None] = mapped_column(Float, default=None)
    home_lon: Mapped[float | None] = mapped_column(Float, default=None)
    home_tz: Mapped[str | None] = mapped_column(String(50), default=None)  # e.g. "Europe/Vilnius"

    # Dual-stack Škoda source: auto | legacy | public
    telemetry_source: Mapped[str] = mapped_column(
        String(16), default="auto", server_default="auto", nullable=False
    )

    user: Mapped["User"] = relationship(back_populates="vehicles")  # noqa: F821
    connector_session: Mapped["ConnectorSession | None"] = relationship(
        back_populates="user_vehicle", cascade="all, delete-orphan", uselist=False, lazy="selectin"
    )
    drives: Mapped[list["Drive"]] = relationship(  # noqa: F821
        back_populates="user_vehicle", cascade="all, delete-orphan", lazy="noload"
    )
    charging_sessions: Mapped[list["ChargingSession"]] = relationship(  # noqa: F821
        back_populates="user_vehicle", cascade="all, delete-orphan", lazy="noload"
    )
    charging_states: Mapped[list["ChargingState"]] = relationship(  # noqa: F821
        back_populates="user_vehicle", cascade="all, delete-orphan", lazy="noload"
    )
    vehicle_states: Mapped[list["VehicleState"]] = relationship(  # noqa: F821
        back_populates="user_vehicle", cascade="all, delete-orphan", lazy="noload"
    )
    vehicle_positions: Mapped[list["VehiclePosition"]] = relationship(  # noqa: F821
        back_populates="user_vehicle", cascade="all, delete-orphan", lazy="noload"
    )
    trips: Mapped[list["Trip"]] = relationship(  # noqa: F821
        back_populates="user_vehicle", cascade="all, delete-orphan", lazy="noload"
    )
    air_conditioning_states: Mapped[list["AirConditioningState"]] = relationship(  # noqa: F821
        back_populates="user_vehicle", cascade="all, delete-orphan", lazy="noload"
    )
    maintenance_reports: Mapped[list["MaintenanceReport"]] = relationship(  # noqa: F821
        back_populates="user_vehicle", cascade="all, delete-orphan", lazy="noload"
    )
    odometer_readings: Mapped[list["OdometerReading"]] = relationship(  # noqa: F821
        back_populates="user_vehicle", cascade="all, delete-orphan", lazy="noload"
    )
    battery_health_records: Mapped[list["BatteryHealth"]] = relationship(
        back_populates="user_vehicle", cascade="all, delete-orphan", lazy="noload"
    )
    power_usage_records: Mapped[list["PowerUsage"]] = relationship(
        back_populates="user_vehicle", cascade="all, delete-orphan", lazy="noload"
    )
    charging_curves: Mapped[list["ChargingCurve"]] = relationship(
        back_populates="user_vehicle", cascade="all, delete-orphan", lazy="noload"
    )

    connection_states: Mapped[list["ConnectionState"]] = relationship(  # noqa: F821
        back_populates="user_vehicle", cascade="all, delete-orphan", lazy="noload"
    )

    abrp_connection: Mapped["ABRPConnection | None"] = relationship(
        back_populates="user_vehicle", cascade="all, delete-orphan", uselist=False, lazy="selectin"
    )


class ConnectorSession(TimestampMixin, Base):
    __tablename__ = "connector_sessions"

    id: Mapped[uuid.UUID] = mapped_column(primary_key=True, default=generate_uuid)
    user_vehicle_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("user_vehicles.id", ondelete="CASCADE"), unique=True, nullable=False
    )
    connector_type: Mapped[str] = mapped_column(String(50), default="skoda", nullable=False)
    access_token_encrypted: Mapped[str | None] = mapped_column(Text)
    refresh_token_encrypted: Mapped[str | None] = mapped_column(Text)
    token_expires_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    last_fetch_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    status: Mapped[str] = mapped_column(String(20), default="pending", nullable=False)
    # Connection health: last_success_at = last cycle that actually reached Škoda
    # (parked or active), consecutive_failures counts cycles that couldn't reach it,
    # last_error_text is a short human-readable reason for the most recent failure.
    last_success_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    consecutive_failures: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    last_error_text: Mapped[str | None] = mapped_column(String(255))
    
    # Advanced Auth Lifecycle tracking
    refresh_token_expires_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    last_auth_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    last_auth_method: Mapped[str | None] = mapped_column(String(50))
    last_auth_error: Mapped[str | None] = mapped_column(String(255))
    needs_user_reauth_reason: Mapped[str | None] = mapped_column(Text)   # a sentence for the user (#246: 291 chars)
    secure_mode: Mapped[bool] = mapped_column(Boolean, default=True, server_default="true", nullable=False)
    backoff_until: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    consecutive_auth_failures: Mapped[int] = mapped_column(Integer, default=0, server_default="0", nullable=False)
    force_login_next: Mapped[bool] = mapped_column(Boolean, default=False, server_default="false", nullable=False)

    user_vehicle: Mapped["UserVehicle"] = relationship(back_populates="connector_session")
    auth_events: Mapped[list["ConnectorAuthEvent"]] = relationship(
        back_populates="session", cascade="all, delete-orphan", order_by="desc(ConnectorAuthEvent.created_at)"
    )

class ConnectorAuthEvent(TimestampMixin, Base):
    __tablename__ = "connector_auth_events"

    id: Mapped[uuid.UUID] = mapped_column(primary_key=True, default=generate_uuid)
    session_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("connector_sessions.id", ondelete="CASCADE"), nullable=False
    )
    event_type: Mapped[str] = mapped_column(String(50), nullable=False)
    reason: Mapped[str | None] = mapped_column(String(255))
    details: Mapped[dict | None] = mapped_column(_JSONB)

    session: Mapped["ConnectorSession"] = relationship(back_populates="auth_events")


class ABRPConnection(TimestampMixin, Base):
    """Per-vehicle ABRP (A Better Route Planner) telemetry integration settings."""

    __tablename__ = "abrp_connections"

    id: Mapped[uuid.UUID] = mapped_column(primary_key=True, default=generate_uuid)
    user_vehicle_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("user_vehicles.id", ondelete="CASCADE"), unique=True, nullable=False, index=True
    )
    enabled: Mapped[bool] = mapped_column(Boolean, default=False, server_default="false", nullable=False)
    token_encrypted: Mapped[str | None] = mapped_column(Text)
    car_model_typecode: Mapped[str | None] = mapped_column(String(100))
    last_sent_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    last_error_text: Mapped[str | None] = mapped_column(String(255))
    consecutive_failures: Mapped[int] = mapped_column(Integer, default=0, server_default="0", nullable=False)
    backoff_until: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    next_charge_pct: Mapped[float | None] = mapped_column(Float)
    next_charge_fetched_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))

    user_vehicle: Mapped["UserVehicle"] = relationship(back_populates="abrp_connection")
