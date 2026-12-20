"""Charging-place recognition and per-place tariffs (#188, phase 1).

A charging place is a user geofence flagged `is_charging_place`. When a charging session closes
(and, for older rows, via `app.scripts.match_charging_places`) the session's position is matched
to the nearest charging place within `radius_meters + MATCH_MARGIN_M`. No match leaves
`geofence_id` NULL ("Unknown"), and an unknown place never receives a tariff.

Cost per session, in this order of precedence:
  receipt       `actual_cost_eur` stored on the session (what the user really paid)
  place_tariff  billing_energy_kwh x tariff, billing_energy_kwh = energy_kwh x (1 + loss_pct / 100)
  none          no receipt and no priced place
"""

from __future__ import annotations

import logging
import uuid
from dataclasses import dataclass
from datetime import datetime, timedelta
from typing import Any, Iterable

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.geofence import Geofence
from app.models.telemetry import ChargingSession, VehiclePosition
from app.services.charging_plans import haversine_m

logger = logging.getLogger(__name__)

MATCH_MARGIN_M = 50.0
POSITION_WINDOW = timedelta(minutes=10)

COST_BASIS_RECEIPT = "receipt"
COST_BASIS_PLACE = "place_tariff"
COST_BASIS_NONE = "none"
COST_BASIS_PLAN = "plan"           # set by charging-economics from a plan allocation


def _f(value: Any) -> float | None:
    return None if value is None else float(value)


# ── Matching ────────────────────────────────────────────────────────────────


def match_place(places: Iterable[Geofence], latitude: float | None, longitude: float | None) -> Geofence | None:
    """Nearest charging place whose circle (plus the margin) contains the point; None = unknown."""
    if latitude is None or longitude is None:
        return None
    best: Geofence | None = None
    best_distance: float | None = None
    for place in places:
        if not place.is_charging_place:
            continue
        distance = haversine_m(latitude, longitude, place.latitude, place.longitude)
        if distance <= float(place.radius_meters) + MATCH_MARGIN_M and (best_distance is None or distance < best_distance):
            best, best_distance = place, distance
    return best


async def load_charging_places(db: AsyncSession, user_id: uuid.UUID) -> list[Geofence]:
    result = await db.execute(
        select(Geofence).where(Geofence.user_id == user_id, Geofence.is_charging_place.is_(True))
    )
    return list(result.scalars().all())


async def session_position(db: AsyncSession, session: ChargingSession) -> tuple[float, float] | None:
    """The session's own coordinates, else the vehicle position nearest to session_start (+-10 min)."""
    if session.latitude is not None and session.longitude is not None:
        return float(session.latitude), float(session.longitude)
    if session.session_start is None:
        return None
    start = session.session_start
    row = (await db.execute(
        select(VehiclePosition.latitude, VehiclePosition.longitude)
        .where(
            VehiclePosition.user_vehicle_id == session.user_vehicle_id,
            VehiclePosition.captured_at >= start - POSITION_WINDOW,
            VehiclePosition.captured_at <= start + POSITION_WINDOW,
        )
        .order_by(func.abs(func.extract("epoch", VehiclePosition.captured_at - start)))
        .limit(1)
    )).first()
    if row is None:
        return None
    return float(row.latitude), float(row.longitude)


@dataclass
class MatchOutcome:
    session_id: int
    before: uuid.UUID | None
    after: uuid.UUID | None
    place_name: str | None
    skipped_manual: bool = False
    no_position: bool = False

    @property
    def changed(self) -> bool:
        return not self.skipped_manual and self.before != self.after


async def assign_place(db: AsyncSession, session: ChargingSession, places: list[Geofence]) -> MatchOutcome:
    """Set `session.geofence_id` from the nearest charging place. A manual assignment is kept as is."""
    if session.place_manual:
        return MatchOutcome(session.id, session.geofence_id, session.geofence_id, None, skipped_manual=True)
    position = await session_position(db, session)
    if position is None:
        return MatchOutcome(session.id, session.geofence_id, session.geofence_id, None, no_position=True)
    place = match_place(places, *position)
    before = session.geofence_id
    session.geofence_id = place.id if place else None
    return MatchOutcome(session.id, before, session.geofence_id, place.name if place else None)


async def assign_place_on_close(db: AsyncSession, session: ChargingSession, user_id: uuid.UUID | None) -> None:
    """Called by the collector when a session closes. Never raises: a failed match must not lose the session."""
    if user_id is None or session.place_manual:
        return
    try:
        places = await load_charging_places(db, user_id)
        if not places:
            return
        outcome = await assign_place(db, session, places)
        if outcome.after is not None:
            logger.info("ChargingSession %s matched to place %r", session.id, outcome.place_name)
    except Exception:  # noqa: BLE001
        logger.warning("Charging-place match failed for session %s", session.id, exc_info=True)


# ── Cost ────────────────────────────────────────────────────────────────────


def billing_energy_kwh(energy_kwh: float | None, loss_pct: float | None) -> float | None:
    """Energy the charger bills for: battery energy plus the place's charging loss (default 0 %)."""
    if energy_kwh is None:
        return None
    return float(energy_kwh) * (1.0 + (float(loss_pct or 0.0) / 100.0))


def place_tariff_cost(energy_kwh: float | None, place: Geofence | None) -> float | None:
    """billing_energy_kwh x tariff; None when there is no place, no tariff or no energy."""
    # A geofence that is not (or no longer) a charging place keeps its tariff field but never prices.
    if place is None or not place.is_charging_place or place.tariff_eur_per_kwh is None:
        return None
    billing = billing_energy_kwh(energy_kwh, _f(place.charging_loss_pct))
    if billing is None:
        return None
    return round(billing * float(place.tariff_eur_per_kwh), 2)


def session_cost(session: ChargingSession, place: Geofence | None) -> tuple[str, float | None]:
    """(cost_basis, cost_eur): a stored receipt wins; otherwise the place tariff; otherwise nothing.

    `place` must be the place the session is assigned to (session.geofence_id); passing a place for an
    unknown session is the caller's bug, so it is ignored here as well.
    """
    if session.actual_cost_eur is not None:
        return COST_BASIS_RECEIPT, round(float(session.actual_cost_eur), 2)
    if place is not None and session.geofence_id == place.id:
        estimated = place_tariff_cost(_f(session.energy_kwh), place)
        if estimated is not None:
            return COST_BASIS_PLACE, estimated
    return COST_BASIS_NONE, None


def place_fields(session: ChargingSession, places_by_id: dict[uuid.UUID, Geofence]) -> dict[str, Any]:
    """The place/cost fields the charging-session API exposes."""
    place = places_by_id.get(session.geofence_id) if session.geofence_id else None
    basis, cost = session_cost(session, place)
    return {
        "geofence_id": session.geofence_id,
        "place_name": place.name if place else None,
        "place_manual": bool(session.place_manual),
        "cost_basis": basis,
        "estimated_cost_eur": cost,
    }


async def load_user_geofences_by_id(db: AsyncSession, user_id: uuid.UUID) -> dict[uuid.UUID, Geofence]:
    result = await db.execute(select(Geofence).where(Geofence.user_id == user_id))
    return {g.id: g for g in result.scalars().all()}


# ── One-off matching of existing sessions ───────────────────────────────────


@dataclass
class MatchReport:
    vehicle_id: uuid.UUID
    checked: int = 0
    matched: int = 0
    cleared: int = 0
    unchanged: int = 0
    skipped_manual: int = 0
    no_position: int = 0
    outcomes: list[MatchOutcome] | None = None


async def match_vehicle_sessions(
    db: AsyncSession, vehicle_id: uuid.UUID, user_id: uuid.UUID, *, since: datetime | None = None
) -> MatchReport:
    """Match every closed session of one vehicle. The caller commits (apply) or rolls back (dry run)."""
    places = await load_charging_places(db, user_id)
    stmt = select(ChargingSession).where(
        ChargingSession.user_vehicle_id == vehicle_id, ChargingSession.session_end.is_not(None)
    )
    if since is not None:
        stmt = stmt.where(ChargingSession.session_start >= since)
    sessions = list((await db.execute(stmt.order_by(ChargingSession.session_start))).scalars().all())
    report = MatchReport(vehicle_id=vehicle_id, outcomes=[])
    for s in sessions:
        report.checked += 1
        outcome = await assign_place(db, s, places)
        report.outcomes.append(outcome)
        if outcome.skipped_manual:
            report.skipped_manual += 1
        elif outcome.no_position:
            report.no_position += 1
        elif not outcome.changed:
            report.unchanged += 1
        elif outcome.after is not None:
            report.matched += 1
        else:
            report.cleared += 1
    return report
