"""Pure maths for the vehicle page's period KPI panel ("Advanced Analytics, last 30 days").

Rules that every function here follows:

* A figure that cannot be computed is ``None``. There are no fallback constants: no default
  efficiency, no default electricity or petrol price, no "cold = warm when one side is missing".
* Consumption is distance-weighted (``SUM(kWh) / SUM(km) * 100``), never an average of per-trip
  ratios. See migration 93b2a201b1a4 (fix_advanced_trip_stats_math) for why.
* Nothing here touches the database; the endpoint in ``app.api.v1.analytics`` feeds it plain rows.
"""

from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime
from typing import Sequence

COLD_MAX_CELSIUS = 7.0    # the view's "cold" band: avg_temp_celsius < 7
WARM_MIN_CELSIUS = 12.0   # the view's "warm" band: avg_temp_celsius > 12


def weighted_consumption(kwh_sum: float | None, km_sum: float | None) -> float | None:
    """kWh/100 km over a set of trips, weighted by distance. None without energy or distance."""
    if kwh_sum is None or km_sum is None or km_sum <= 0:
        return None
    return float(kwh_sum) / float(km_sum) * 100.0


def user_average_price(priced_eur: float | None, priced_kwh: float | None) -> float | None:
    """€/kWh the user actually paid, from sessions with both a cost and an energy figure."""
    if priced_eur is None or priced_kwh is None or priced_kwh <= 0:
        return None
    return float(priced_eur) / float(priced_kwh)


@dataclass(frozen=True)
class SessionCost:
    energy_kwh: float | None
    actual_cost_eur: float | None


@dataclass(frozen=True)
class CostBasis:
    """How a period's charging cost was put together, so the UI can say it in one line."""
    total_eur: float | None
    priced_sessions: int
    priced_kwh: float
    priced_eur: float
    estimated_sessions: int
    estimated_kwh: float
    estimated_eur: float
    estimate_basis: str | None          # "user_average" | "country_price" | None
    estimate_rate_eur_kwh: float | None
    unpriced_sessions: int              # energy known, no price basis at all
    unpriced_kwh: float
    sessions_without_energy: int        # neither energy nor cost: cannot be counted


def estimate_charging_cost(
    sessions: Sequence[SessionCost],
    user_avg_price: float | None,
    country_price: float | None,
) -> CostBasis:
    """Σ(actual cost where set, else energy × user average €/kWh, else energy × country price).

    The total is the sum over the sessions that could be priced (owner's decision, v1.5.3): a session
    without an energy figure or without any price basis is left out and counted in
    `sessions_without_energy` / `unpriced_sessions`, so the UI says "11 of 12 sessions". The total
    is None only when no session at all could be priced.
    """
    if user_avg_price is not None and user_avg_price > 0:
        basis, rate = "user_average", float(user_avg_price)
    elif country_price is not None and country_price > 0:
        basis, rate = "country_price", float(country_price)
    else:
        basis, rate = None, None

    priced_n = priced_kwh = priced_eur = 0.0
    est_n = est_kwh = est_eur = 0.0
    unpriced_n = unpriced_kwh = 0.0
    no_energy = 0
    for s in sessions:
        energy = float(s.energy_kwh) if s.energy_kwh is not None and s.energy_kwh > 0 else None
        if s.actual_cost_eur is not None:
            priced_n += 1
            priced_eur += float(s.actual_cost_eur)
            priced_kwh += energy or 0.0
        elif energy is None:
            no_energy += 1
        elif rate is not None:
            est_n += 1
            est_kwh += energy
            est_eur += energy * rate
        else:
            unpriced_n += 1
            unpriced_kwh += energy

    counted = priced_n + est_n
    total = priced_eur + est_eur if counted > 0 else None
    return CostBasis(
        total_eur=total,
        priced_sessions=int(priced_n),
        priced_kwh=priced_kwh,
        priced_eur=priced_eur,
        estimated_sessions=int(est_n),
        estimated_kwh=est_kwh,
        estimated_eur=est_eur,
        estimate_basis=basis if est_n > 0 else None,
        estimate_rate_eur_kwh=rate if est_n > 0 else None,
        unpriced_sessions=int(unpriced_n),
        unpriced_kwh=unpriced_kwh,
        sessions_without_energy=no_energy,
    )


def cost_per_100km(total_eur: float | None, distance_km: float | None) -> float | None:
    if total_eur is None or distance_km is None or distance_km <= 0:
        return None
    return float(total_eur) / float(distance_km) * 100.0


def cold_penalty_pct(cold: float | None, warm: float | None) -> float | None:
    """Extra consumption in the cold band relative to the warm band. Needs both bands."""
    if cold is None or warm is None or warm <= 0:
        return None
    return (float(cold) - float(warm)) / float(warm) * 100.0


def ice_equivalent_cost(
    distance_km: float | None, ice_l_per_100km: float | None, petrol_eur_l: float | None
) -> float | None:
    """What the same distance would have cost in the comparable combustion car the user configured."""
    if distance_km is None or ice_l_per_100km is None or petrol_eur_l is None:
        return None
    if distance_km <= 0 or ice_l_per_100km <= 0 or petrol_eur_l <= 0:
        return None
    return float(distance_km) / 100.0 * float(ice_l_per_100km) * float(petrol_eur_l)


def share_pct(part: int | float | None, total: int | float | None) -> float | None:
    if part is None or total is None or total <= 0:
        return None
    return float(part) / float(total) * 100.0


def data_coverage_pct(
    poll_times: Sequence[datetime],
    start: datetime,
    end: datetime,
    max_gap_hours: float = 1.0,
) -> float | None:
    """Share of [start, end] that polls cover. A gap longer than ``max_gap_hours`` between two
    polls (or between the window edge and the nearest poll) is not covered. None without polls."""
    span = (end - start).total_seconds()
    if span <= 0:
        return None
    polls = sorted(p for p in poll_times if start <= p <= end)
    if not polls:
        return None
    max_gap = max_gap_hours * 3600.0
    covered = 0.0
    edges = [start, *polls, end]
    for prev, nxt in zip(edges, edges[1:]):
        gap = (nxt - prev).total_seconds()
        if gap <= max_gap:
            covered += gap
    return min(100.0, covered / span * 100.0)
