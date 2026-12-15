import uuid
from datetime import datetime

from pydantic import BaseModel, Field


class GeofenceCreate(BaseModel):
    name: str
    latitude: float
    longitude: float
    radius_meters: float
    address: str | None = None
    # Charging place (#188): tariff and loss price the sessions charged inside this geofence.
    is_charging_place: bool = False
    tariff_eur_per_kwh: float | None = Field(default=None, ge=0, le=9999)
    charging_loss_pct: float | None = Field(default=None, ge=0, le=100)


class GeofenceUpdate(BaseModel):
    name: str | None = None
    latitude: float | None = None
    longitude: float | None = None
    radius_meters: float | None = None
    address: str | None = None
    is_charging_place: bool | None = None
    tariff_eur_per_kwh: float | None = Field(default=None, ge=0, le=9999)
    charging_loss_pct: float | None = Field(default=None, ge=0, le=100)


class GeofenceResponse(BaseModel):
    id: uuid.UUID
    name: str
    latitude: float
    longitude: float
    radius_meters: float
    address: str | None = None
    is_charging_place: bool = False
    tariff_eur_per_kwh: float | None = None
    charging_loss_pct: float | None = None
    created_at: datetime

    model_config = {"from_attributes": True}
