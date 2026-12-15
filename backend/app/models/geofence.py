import uuid
from decimal import Decimal

from sqlalchemy import Boolean, Float, ForeignKey, Numeric, String
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.models.base import Base, TimestampMixin, generate_uuid


class Geofence(TimestampMixin, Base):
    __tablename__ = "geofences"

    id: Mapped[uuid.UUID] = mapped_column(primary_key=True, default=generate_uuid)
    user_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("users.id", ondelete="CASCADE"), nullable=False, index=True
    )
    name: Mapped[str] = mapped_column(String(100), nullable=False)
    latitude: Mapped[float] = mapped_column(Float, nullable=False)
    longitude: Mapped[float] = mapped_column(Float, nullable=False)
    radius_meters: Mapped[float] = mapped_column(Float, nullable=False)
    address: Mapped[str | None] = mapped_column(String(300))

    # Charging place (#188 phase 1): a geofence flagged as a charging place is matched against
    # closed charging sessions; its tariff and loss price the sessions charged there.
    is_charging_place: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False, server_default="false")
    tariff_eur_per_kwh: Mapped[Decimal | None] = mapped_column(Numeric(8, 4))
    charging_loss_pct: Mapped[Decimal | None] = mapped_column(Numeric(5, 2))

    user: Mapped["User"] = relationship(back_populates="geofences")  # noqa: F821
