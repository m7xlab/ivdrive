"""The €/kWh the user actually paid, and the electricity rate EV vs ICE prices driving at.

One rule for both pages. A session is "paid" when it has a real paid figure: a plan allocation
or a stored receipt (the same precedence as charging economics: plan > receipt > place tariff >
nothing). A place-tariff estimate or the grid-average fallback is not a paid figure.

The paid average is weighted by kWh: total paid / priced kWh, over paid sessions with kWh > 0.
A paid session with 0 kWh adds money that buys no energy, so it is left out of both sides (it
would otherwise raise the rate), exactly like the per-provider €/kWh.

EV vs ICE picks its electricity rate in this order:
  1. paid_in_period   - the paid average over the charging sessions in the same window, when the
                        window has at least MIN_RATED_SESSIONS rated sessions and they cover at
                        least MIN_PRICED_SHARE of the window's charged kWh;
  2. paid_last_90_days - otherwise the same average over the 90 days before the window's end,
                        under the same two conditions;
  3. country_average  - otherwise the national average household price (CountryEconomics);
  4. unavailable      - no country price either: the rate is None (unknown, never 0).
"""

from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from typing import Any, Iterable
from uuid import UUID

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.telemetry import ChargingSession
from app.services.charging_places import (
    COST_BASIS_NONE,
    COST_BASIS_PLACE,
    COST_BASIS_PLAN,
    COST_BASIS_RECEIPT,
    load_user_geofences_by_id,
    session_cost,
)
from app.services.charging_plans import load_user_plans, plan_costs_for_sessions

SOURCE_PAID_IN_PERIOD = "paid_in_period"
SOURCE_PAID_LAST_90_DAYS = "paid_last_90_days"
SOURCE_COUNTRY_AVERAGE = "country_average"
SOURCE_UNAVAILABLE = "unavailable"   # no paid rate and no country price: the rate is unknown

# A paid average stands for the window only when it rests on at least two rated sessions and
# they cover at least half of the energy charged in it. One receipt (a single motorway DC stop)
# or a quarter of the energy is too thin to replace the country average.
MIN_RATED_SESSIONS = 2
MIN_PRICED_SHARE = 0.5
FALLBACK_DAYS = 90


def resolve_session_paid(
    session: ChargingSession, plan_alloc: dict[str, Any] | None, place: Any | None
) -> tuple[float, str]:
    """(paid_eur, cost_basis) for one session: plan allocation > receipt > place tariff > grid fallback."""
    alloc = plan_alloc or {}
    place_basis, place_cost = session_cost(session, place)
    if alloc.get("plan_cost_eur") is not None:
        return float(alloc["plan_cost_eur"]), COST_BASIS_PLAN
    if place_basis == COST_BASIS_RECEIPT:
        return float(place_cost), COST_BASIS_RECEIPT
    if place_basis == COST_BASIS_PLACE:
        return float(place_cost), COST_BASIS_PLACE
    return float(session.base_cost_eur or 0.0), COST_BASIS_NONE


def is_paid_basis(cost_basis: str) -> bool:
    """A real paid figure: a plan allocation or a receipt (never an estimate or the fallback)."""
    return cost_basis in (COST_BASIS_PLAN, COST_BASIS_RECEIPT)


@dataclass(frozen=True)
class PaidRate:
    """The kWh-weighted paid €/kWh over a set of sessions, with its coverage."""
    sessions_count: int        # every session in the set
    charged_kwh: float         # energy of every session in the set
    rated_sessions: int        # paid sessions with kWh > 0: the ones the average is made of
    priced_kwh: float          # their energy
    paid_eur: float            # their paid total
    eur_per_kwh: float | None  # paid_eur / priced_kwh; None with no rated session

    @property
    def priced_share(self) -> float:
        return self.priced_kwh / self.charged_kwh if self.charged_kwh > 0 else 0.0

    def is_sufficient(self) -> bool:
        return (
            self.eur_per_kwh is not None
            and self.rated_sessions >= MIN_RATED_SESSIONS
            and self.priced_share >= MIN_PRICED_SHARE
        )


def weighted_paid_rate(rows: Iterable[tuple[float | None, float | None]]) -> PaidRate:
    """rows: (energy_kwh, paid_eur or None when the session has no real paid figure)."""
    sessions = 0
    charged = 0.0
    rated = 0
    priced_kwh = 0.0
    paid = 0.0
    for energy_kwh, paid_eur in rows:
        sessions += 1
        energy = max(0.0, float(energy_kwh or 0.0))
        charged += energy
        if paid_eur is None or energy <= 0:
            continue
        rated += 1
        priced_kwh += energy
        paid += float(paid_eur)
    return PaidRate(
        sessions_count=sessions,
        charged_kwh=charged,
        rated_sessions=rated,
        priced_kwh=priced_kwh,
        paid_eur=paid,
        eur_per_kwh=(paid / priced_kwh) if priced_kwh > 0 else None,
    )


@dataclass(frozen=True)
class ElectricityRate:
    eur_per_kwh: float | None  # None only for the unavailable source
    source: str                # paid_in_period | paid_last_90_days | country_average | unavailable
    basis: PaidRate | None     # the sessions the paid rate came from; None for the country average


def choose_electricity_rate(
    in_period: PaidRate, last_90_days: PaidRate | None, country_eur_per_kwh: float | None
) -> ElectricityRate:
    """The paid average in the window, else over the last 90 days, else the country average, else unknown."""
    if in_period.is_sufficient():
        return ElectricityRate(float(in_period.eur_per_kwh), SOURCE_PAID_IN_PERIOD, in_period)
    if last_90_days is not None and last_90_days.is_sufficient():
        return ElectricityRate(float(last_90_days.eur_per_kwh), SOURCE_PAID_LAST_90_DAYS, last_90_days)
    if country_eur_per_kwh is None:
        return ElectricityRate(None, SOURCE_UNAVAILABLE, None)
    return ElectricityRate(float(country_eur_per_kwh), SOURCE_COUNTRY_AVERAGE, None)


def _aware(dt: datetime | None) -> datetime | None:
    """A naive bound is read as UTC, so it compares with the timestamptz session starts."""
    if dt is None or dt.tzinfo is not None:
        return dt
    return dt.replace(tzinfo=timezone.utc)


async def priced_sessions_between(
    db: AsyncSession,
    user_id: UUID,
    vehicle_id: UUID,
    start: datetime | None,
    end: datetime | None,
) -> list[tuple[datetime | None, float | None, float | None]]:
    """(session_start, energy_kwh, paid_eur or None) per session with start <= session_start <= end.

    One query and one plan/place load for the whole range; callers slice it in memory.
    """
    stmt = (
        select(ChargingSession)
        .where(ChargingSession.user_vehicle_id == vehicle_id)
        .where(ChargingSession.energy_kwh.is_not(None))
    )
    if start is not None:
        stmt = stmt.where(ChargingSession.session_start >= start)
    if end is not None:
        stmt = stmt.where(ChargingSession.session_start <= end)
    sessions = list((await db.execute(stmt)).scalars().all())
    if not sessions:
        return []
    plans = await load_user_plans(db, user_id)
    plan_costs = await plan_costs_for_sessions(db, user_id, sessions, plans=plans)
    places = await load_user_geofences_by_id(db, user_id)
    rows = []
    for s in sessions:
        place = places.get(s.geofence_id) if s.geofence_id else None
        paid, basis = resolve_session_paid(s, plan_costs.get(s.id), place)
        rows.append((s.session_start, s.energy_kwh, paid if is_paid_basis(basis) else None))
    return rows


def _slice(
    rows: list[tuple[datetime | None, float | None, float | None]], start: datetime | None, end: datetime | None
) -> PaidRate:
    return weighted_paid_rate(
        (energy, paid)
        for when, energy, paid in rows
        if when is not None
        and (start is None or _aware(when) >= start)
        and (end is None or _aware(when) <= end)
    )


async def electricity_rate_for_window(
    db: AsyncSession,
    user_id: UUID,
    vehicle_id: UUID,
    start: datetime | None,
    end: datetime | None,
    country_eur_per_kwh: float | None,
    now: datetime | None = None,
) -> tuple[ElectricityRate, PaidRate]:
    """(the chosen rate, the window's own paid average). The 90 days end at `end`, or now.

    The window and the 90 days before its end are fetched and priced once, as one range, and
    sliced in memory (review of #290: no second pass over the same sessions).
    """
    start, end = _aware(start), _aware(end)
    fallback_end = end or _aware(now) or datetime.now(timezone.utc)
    fallback_start = fallback_end - timedelta(days=FALLBACK_DAYS)
    lo = None if start is None else min(start, fallback_start)
    # Both ranges end at `end` (the 90 days end there too); an open end needs no upper bound.
    rows = await priced_sessions_between(db, user_id, vehicle_id, lo, end)
    in_period = _slice(rows, start, end)
    last_90 = None if in_period.is_sufficient() else _slice(rows, fallback_start, fallback_end)
    return choose_electricity_rate(in_period, last_90, country_eur_per_kwh), in_period
