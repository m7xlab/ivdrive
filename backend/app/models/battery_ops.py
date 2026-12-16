"""ORM models for the Battery Passport ops tables (migration a1b2c3d4e5g7).

The documented self-host install is `init_db` (ORM create_all) followed by `alembic stamp head`, so a
table that only a migration creates never exists on a fresh install (#203 had the same problem with the
AI tables). The admin Battery Passport endpoints and the monthly job read these five tables; with the
models here, create_all makes them and `app.services.battery_seed` fills the tier defaults (#222).

The application code keeps using raw SQL against these tables; the models exist so the schema is
created everywhere the rest of the schema is.
"""
import uuid
from datetime import datetime
from typing import Any

from sqlalchemy import Boolean, CheckConstraint, DateTime, ForeignKey, Index, Integer, Numeric, String, Text
from sqlalchemy.orm import Mapped, mapped_column
from sqlalchemy.sql import func

from app.models.base import Base
from app.models.telemetry import _JSONB


class BatterySohEstimate(Base):
    """Append-only history of the ops-model SoH calculations (admin page, alerts)."""
    __tablename__ = "battery_soh_estimates"
    __table_args__ = (
        CheckConstraint("method IN ('capacity', 'throughput', 'resistance', 'aggregate')", name="ck_battery_soh_estimates_method"),
        CheckConstraint("confidence IS NULL OR confidence IN ('high', 'medium', 'low')", name="ck_battery_soh_estimates_confidence"),
        Index("ix_battery_soh_estimates_vehicle_time", "user_vehicle_id", "estimated_at"),
    )

    id: Mapped[uuid.UUID] = mapped_column(primary_key=True, server_default=func.gen_random_uuid())
    user_vehicle_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("user_vehicles.id", ondelete="CASCADE"), nullable=False)
    estimated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    method: Mapped[str] = mapped_column(String(30), nullable=False, index=True)
    soh_pct: Mapped[float] = mapped_column(Numeric(5, 2), nullable=False)
    estimated_kwh: Mapped[float | None] = mapped_column(Numeric(6, 2))
    sample_count: Mapped[int | None] = mapped_column(Integer)
    inputs_json: Mapped[Any | None] = mapped_column(_JSONB)
    anomalies_json: Mapped[Any | None] = mapped_column(_JSONB)
    confidence: Mapped[str | None] = mapped_column(String(10))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, server_default=func.now())


class BatterySohAlert(Base):
    __tablename__ = "battery_soh_alerts"
    __table_args__ = (
        CheckConstraint("alert_type IN ('sudden_drop', 'degradation_acceleration', 'low_confidence', 'invalid_data')",
                        name="ck_battery_soh_alerts_type"),
        CheckConstraint("severity IN ('info', 'warn', 'critical')", name="ck_battery_soh_alerts_severity"),
    )

    id: Mapped[uuid.UUID] = mapped_column(primary_key=True, server_default=func.gen_random_uuid())
    user_vehicle_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("user_vehicles.id", ondelete="CASCADE"), nullable=False, index=True)
    alert_type: Mapped[str] = mapped_column(String(50), nullable=False)
    severity: Mapped[str] = mapped_column(String(10), nullable=False)
    soh_before: Mapped[float | None] = mapped_column(Numeric(5, 2))
    soh_after: Mapped[float | None] = mapped_column(Numeric(5, 2))
    delta_pct: Mapped[float | None] = mapped_column(Numeric(5, 2))
    message: Mapped[str | None] = mapped_column(Text)
    detected_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, server_default=func.now())
    acknowledged_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    acknowledged_by: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("users.id", ondelete="SET NULL"))


class BatteryTierConfig(Base):
    """Per-tier defaults: free / plus / pro. Seeded by app.services.battery_seed."""
    __tablename__ = "battery_tier_configs"
    __table_args__ = (
        CheckConstraint("tier IN ('free', 'plus', 'pro')", name="ck_battery_tier_configs_tier"),
        CheckConstraint("estimate_frequency IN ('daily', 'weekly', 'monthly')", name="ck_battery_tier_configs_frequency"),
        CheckConstraint("min_confidence_required IN ('low', 'medium', 'high')", name="ck_battery_tier_configs_confidence"),
    )

    tier: Mapped[str] = mapped_column(String(20), primary_key=True)
    pdf_enabled: Mapped[bool] = mapped_column(Boolean, nullable=False, server_default="false")
    alerts_enabled: Mapped[bool] = mapped_column(Boolean, nullable=False, server_default="false")
    resale_calc_enabled: Mapped[bool] = mapped_column(Boolean, nullable=False, server_default="false")
    estimate_frequency: Mapped[str] = mapped_column(String(20), nullable=False, server_default="weekly")
    min_confidence_required: Mapped[str] = mapped_column(String(10), nullable=False, server_default="medium")
    monthly_price_eur: Mapped[float] = mapped_column(Numeric(8, 2), nullable=False, server_default="0")
    description: Mapped[str] = mapped_column(Text, nullable=False, server_default="")
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, server_default=func.now())


class BatteryUserOverride(Base):
    """Admin per-user override; a NULL field means 'use the tier default'."""
    __tablename__ = "battery_user_overrides"
    __table_args__ = (
        CheckConstraint("tier_override IS NULL OR tier_override IN ('free', 'plus', 'pro')", name="ck_battery_user_overrides_tier"),
    )

    user_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), primary_key=True)
    tier_override: Mapped[str | None] = mapped_column(String(20))
    pdf_enabled_override: Mapped[bool | None] = mapped_column(Boolean)
    alerts_enabled_override: Mapped[bool | None] = mapped_column(Boolean)
    note: Mapped[str | None] = mapped_column(Text)
    updated_by_user_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("users.id", ondelete="SET NULL"))
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, server_default=func.now())


class BatterySohUsageLog(Base):
    """Every estimate, PDF send, alert and admin change; the admin report history reads 'pdf_sent'."""
    __tablename__ = "battery_soh_usage_log"
    __table_args__ = (
        CheckConstraint("event_type IN ('estimate_generated', 'pdf_sent', 'alert_fired', 'admin_override', 'tier_change')",
                        name="ck_battery_soh_usage_log_event_type"),
        Index("ix_battery_soh_usage_log_user_time", "user_id", "event_at"),
        Index("ix_battery_soh_usage_log_vehicle_time", "user_vehicle_id", "event_at"),
    )

    id: Mapped[uuid.UUID] = mapped_column(primary_key=True, server_default=func.gen_random_uuid())
    user_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"))
    user_vehicle_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("user_vehicles.id", ondelete="SET NULL"))
    event_type: Mapped[str] = mapped_column(String(30), nullable=False, index=True)
    event_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False, server_default=func.now())
    soh_pct: Mapped[float | None] = mapped_column(Numeric(5, 2))
    confidence: Mapped[str | None] = mapped_column(String(10))
    metadata_json: Mapped[Any | None] = mapped_column(_JSONB)
