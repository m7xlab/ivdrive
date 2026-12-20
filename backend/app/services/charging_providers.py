"""Spend and prices per charging provider for the Charging statistics page.

The provider is the free-text name the user types on each charging session, so the same company
shows up spelled several ways ("ProviderA", "ProviderA ", "provider a"). Sessions are grouped by a
normalisation key and the group is shown under its most frequent original spelling.

Money only comes from sessions with a real paid figure (a receipt or a plan allocation). A session
priced by nothing better than the grid-average fallback, or only by a place tariff estimate, counts
in the sessions and kWh, never in the spend or the €/kWh.
"""

from __future__ import annotations

import re
import unicodedata
from collections import Counter
from dataclasses import dataclass, field
from datetime import date, datetime, timedelta, tzinfo
from typing import Iterable

UNSPECIFIED_KEY = "__unspecified__"
UNSPECIFIED_NAME = "Unspecified"

# Spend-over-time buckets follow the window length, like the period chart.
PERIOD_UNITS = ("day", "week", "month", "year")

_NON_ALNUM = re.compile(r"[\W_]+", re.UNICODE)


def provider_key(name: str | None) -> str:
    """Normalisation key: trim, casefold, drop whitespace and punctuation. Empty -> Unspecified."""
    if name is None:
        return UNSPECIFIED_KEY
    text = unicodedata.normalize("NFKC", name).strip().casefold()
    key = _NON_ALNUM.sub("", text)
    return key or UNSPECIFIED_KEY


def _display(name: str) -> str:
    """The spelling as shown: trimmed, inner whitespace collapsed."""
    return " ".join(name.split())


def period_unit_for(from_date: date | None, to_date: date | None, starts: Iterable[datetime]) -> str:
    """day up to ~6 weeks, week up to ~6 months, month up to 3 years, then year."""
    starts = list(starts)
    lo = from_date or (min(starts).date() if starts else None)
    hi = to_date or (max(starts).date() if starts else None)
    if lo is None or hi is None:
        return "month"
    days = (hi - lo).days + 1
    if days <= 45:
        return "day"
    if days <= 190:
        return "week"
    if days <= 3 * 366:
        return "month"
    return "year"


def period_start(when: datetime, unit: str, tz: tzinfo | None) -> date:
    """The first day of the bucket the local date of `when` falls in (ISO weeks start on Monday)."""
    local = when.astimezone(tz) if tz is not None and when.tzinfo is not None else when
    d = local.date()
    if unit == "day":
        return d
    if unit == "week":
        return d - timedelta(days=d.weekday())
    if unit == "month":
        return d.replace(day=1)
    return d.replace(month=1, day=1)


def _charger(raw: str | None) -> str:
    t = (raw or "").strip().upper()
    if t.startswith("AC"):
        return "AC"
    if t.startswith("DC"):
        return "DC"
    return "unknown"


@dataclass
class _Bucket:
    key: str
    spellings: Counter = field(default_factory=Counter)
    sessions_count: int = 0
    total_kwh: float = 0.0
    total_paid: float = 0.0
    priced_sessions: int = 0
    priced_kwh: float = 0.0
    rated_sessions: int = 0         # priced sessions with kWh > 0: the ones a €/kWh is made of
    rate_paid: float = 0.0          # paid of the priced sessions with kWh > 0 (numerator of the avg)
    min_rate: float | None = None
    max_rate: float | None = None
    ac_kwh: float = 0.0
    dc_kwh: float = 0.0
    unknown_type_kwh: float = 0.0
    dc_priced_kwh: float = 0.0
    dc_paid: float = 0.0
    dc_priced_sessions: int = 0
    first_seen: datetime | None = None
    last_seen: datetime | None = None


@dataclass
class ProviderSession:
    """What the aggregation needs from one charging session."""
    provider_name: str | None
    energy_kwh: float
    paid_eur: float | None          # None when the session has no real paid figure
    charging_type: str | None
    session_start: datetime | None


def provider_totals(rows: Iterable[ProviderSession]) -> list[dict]:
    """One dict per provider group, sorted by spend (desc), the Unspecified bucket last."""
    buckets: dict[str, _Bucket] = {}
    for r in rows:
        key = provider_key(r.provider_name)
        b = buckets.setdefault(key, _Bucket(key=key))
        if key != UNSPECIFIED_KEY and r.provider_name is not None:
            b.spellings[_display(r.provider_name)] += 1
        energy = max(0.0, float(r.energy_kwh or 0.0))
        b.sessions_count += 1
        b.total_kwh += energy
        charger = _charger(r.charging_type)
        if charger == "AC":
            b.ac_kwh += energy
        elif charger == "DC":
            b.dc_kwh += energy
        else:
            b.unknown_type_kwh += energy
        if r.session_start is not None:
            b.first_seen = r.session_start if b.first_seen is None else min(b.first_seen, r.session_start)
            b.last_seen = r.session_start if b.last_seen is None else max(b.last_seen, r.session_start)
        if r.paid_eur is None:
            continue
        paid = float(r.paid_eur)
        b.priced_sessions += 1
        b.total_paid += paid
        if energy <= 0:
            continue  # no €/kWh from a session without energy
        b.priced_kwh += energy
        b.rated_sessions += 1
        b.rate_paid += paid
        rate = paid / energy
        b.min_rate = rate if b.min_rate is None else min(b.min_rate, rate)
        b.max_rate = rate if b.max_rate is None else max(b.max_rate, rate)
        if charger == "DC":
            b.dc_priced_kwh += energy
            b.dc_paid += paid
            b.dc_priced_sessions += 1

    out = []
    for b in buckets.values():
        if b.key == UNSPECIFIED_KEY:
            name = UNSPECIFIED_NAME
        else:
            # Most frequent spelling; ties go to the alphabetically first so the name is stable.
            name = sorted(b.spellings.items(), key=lambda kv: (-kv[1], kv[0]))[0][0]
        out.append({
            "provider_key": b.key,
            "provider_name": name,
            "sessions_count": b.sessions_count,
            "total_kwh": round(b.total_kwh, 2),
            "total_paid": round(b.total_paid, 2),
            "priced_sessions": b.priced_sessions,
            "priced_kwh": round(b.priced_kwh, 2),
            "rated_sessions": b.rated_sessions,
            "avg_eur_per_kwh": round(b.rate_paid / b.priced_kwh, 4) if b.priced_kwh > 0 else None,
            "min_eur_per_kwh": round(b.min_rate, 4) if b.min_rate is not None else None,
            "max_eur_per_kwh": round(b.max_rate, 4) if b.max_rate is not None else None,
            "ac_kwh": round(b.ac_kwh, 2),
            "dc_kwh": round(b.dc_kwh, 2),
            "unknown_type_kwh": round(b.unknown_type_kwh, 2),
            "dc_priced_kwh": round(b.dc_priced_kwh, 2),
            "dc_paid": round(b.dc_paid, 2),
            "dc_priced_sessions": b.dc_priced_sessions,
            "first_seen": b.first_seen.isoformat() if b.first_seen else None,
            "last_seen": b.last_seen.isoformat() if b.last_seen else None,
        })
    out.sort(key=lambda v: (v["provider_key"] == UNSPECIFIED_KEY, -v["total_paid"], -v["total_kwh"], v["provider_name"]))
    return out


def provider_periods(rows: Iterable[ProviderSession], unit: str, tz: tzinfo | None) -> list[dict]:
    """Spend and kWh per (bucket, provider_key), oldest bucket first. Spend counts priced sessions only."""
    cells: dict[tuple[date, str], dict] = {}
    for r in rows:
        if r.session_start is None:
            continue
        start = period_start(r.session_start, unit, tz)
        key = provider_key(r.provider_name)
        cell = cells.setdefault((start, key), {"total_paid": 0.0, "total_kwh": 0.0})
        cell["total_kwh"] += max(0.0, float(r.energy_kwh or 0.0))
        if r.paid_eur is not None:
            cell["total_paid"] += float(r.paid_eur)
    return [
        {
            "period": start.isoformat(),
            "provider_key": key,
            "total_paid": round(vals["total_paid"], 2),
            "total_kwh": round(vals["total_kwh"], 2),
        }
        for (start, key), vals in sorted(cells.items())
    ]
