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


# ── Clean names on write and the user's own provider list ─────────────────────────────────────────
# A name is stored trimmed with inner whitespace collapsed, an empty one as NULL, and a name that
# groups with one the user already has (same provider_key) as that user's most used spelling. Always
# per user: another user's spelling is never looked at.


def clean_provider_name(name: str | None) -> str | None:
    """Trim and collapse inner whitespace; an empty or blank name is None (no provider)."""
    if name is None:
        return None
    return _display(name) or None


@dataclass
class UserProvider:
    """One provider group of one user: its canonical (most used) spelling and how it is used."""
    key: str
    name: str
    sessions_count: int
    last_used: datetime | None
    spellings: dict[str, int]


def _ts(when: datetime | None) -> float:
    return when.timestamp() if when is not None else float("-inf")


def group_user_providers(rows: Iterable[tuple[str | None, int, datetime | None]]) -> list[UserProvider]:
    """(provider_name, sessions, last session start) rows -> provider groups, most used first.

    The canonical spelling is the one with the most sessions; a tie goes to the most recently used,
    then to the alphabetically first, so the answer is stable. Sessions without a provider, and names
    made only of punctuation, are left out (nothing to snap to).
    """
    spellings: dict[str, Counter] = {}
    last_by_name: dict[str, datetime] = {}
    for raw, count, last in rows:
        name = clean_provider_name(raw)
        if name is None:
            continue
        key = provider_key(name)
        if key == UNSPECIFIED_KEY:
            continue
        spellings.setdefault(key, Counter())[name] += int(count)
        if last is not None and (name not in last_by_name or last > last_by_name[name]):
            last_by_name[name] = last
    out: list[UserProvider] = []
    for key, counts in spellings.items():
        canonical = min(counts, key=lambda n: (-counts[n], -_ts(last_by_name.get(n)), n))
        lasts = [last_by_name[n] for n in counts if n in last_by_name]
        out.append(UserProvider(key=key, name=canonical, sessions_count=sum(counts.values()),
                                last_used=max(lasts) if lasts else None, spellings=dict(counts)))
    out.sort(key=lambda p: (-p.sessions_count, -_ts(p.last_used), p.name.casefold()))
    return out


async def load_user_providers(db, user_id, exclude_session_id: int | None = None) -> list[UserProvider]:
    """The provider groups of one user across all of their vehicles, most used first."""
    from sqlalchemy import func, select

    from app.models.telemetry import ChargingSession
    from app.models.vehicle import UserVehicle

    stmt = (
        select(ChargingSession.provider_name, func.count(), func.max(ChargingSession.session_start))
        .join(UserVehicle, UserVehicle.id == ChargingSession.user_vehicle_id)
        .where(UserVehicle.user_id == user_id, ChargingSession.provider_name.is_not(None))
        .group_by(ChargingSession.provider_name)
    )
    if exclude_session_id is not None:
        stmt = stmt.where(ChargingSession.id != exclude_session_id)
    rows = (await db.execute(stmt)).all()
    return group_user_providers((r[0], r[1], r[2]) for r in rows)


def snap_to_existing(name: str | None, providers: Iterable[UserProvider]) -> str | None:
    """The cleaned name, or the user's canonical spelling when it groups with one they already use."""
    cleaned = clean_provider_name(name)
    if cleaned is None:
        return None
    key = provider_key(cleaned)
    return next((p.name for p in providers if p.key == key), cleaned)


async def normalise_provider_name(db, user_id, name: str | None, exclude_session_id: int | None = None) -> str | None:
    """What to store for a provider the user typed: cleaned, empty -> None, snapped to their spelling.

    `exclude_session_id` leaves the session being edited out of the counts, so its own old spelling
    does not decide what it is renamed to.
    """
    cleaned = clean_provider_name(name)
    if cleaned is None:
        return None
    return snap_to_existing(cleaned, await load_user_providers(db, user_id, exclude_session_id))


async def merge_user_providers(db, user_id, source: str, target: str) -> tuple[str, int]:
    """Rename every session of one user's provider group `source` to `target`. Returns (name, rows).

    The group is found by key, so every spelling of `source` moves. When `target` is a spelling of the
    same group, it is a rename and kept exactly as given; otherwise it snaps to the user's spelling of
    the target group. Only this user's sessions are touched. The caller commits.
    """
    from sqlalchemy import select, update

    from app.models.telemetry import ChargingSession
    from app.models.vehicle import UserVehicle

    src, dst = clean_provider_name(source), clean_provider_name(target)
    if src is None or dst is None:
        raise ValueError("Both providers need a name")
    src_key = provider_key(src)
    if src_key == UNSPECIFIED_KEY or provider_key(dst) == UNSPECIFIED_KEY:
        raise ValueError("Both providers need a name")
    providers = await load_user_providers(db, user_id)
    group = next((p for p in providers if p.key == src_key), None)
    if group is None:
        raise LookupError("Provider not found")
    name = dst if provider_key(dst) == src_key else snap_to_existing(dst, providers)
    # The raw stored values whose cleaned spelling is in the group (rows the migration has not cleaned yet too).
    raw = (await db.execute(
        select(ChargingSession.provider_name)
        .join(UserVehicle, UserVehicle.id == ChargingSession.user_vehicle_id)
        .where(UserVehicle.user_id == user_id, ChargingSession.provider_name.is_not(None))
        .distinct()
    )).scalars().all()
    members = [r for r in raw if clean_provider_name(r) in group.spellings]
    vehicle_ids = select(UserVehicle.id).where(UserVehicle.user_id == user_id).scalar_subquery()
    result = await db.execute(
        update(ChargingSession)
        .where(ChargingSession.user_vehicle_id.in_(vehicle_ids), ChargingSession.provider_name.in_(members))
        .values(provider_name=name)
        .execution_options(synchronize_session=False)
    )
    return name, int(result.rowcount or 0)
