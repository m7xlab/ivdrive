"""Battery Passport content: the numbers, the PDF and the HTML email.

Everything here is pure (no database, no network): `battery_passport` loads the rows and calls
`build_passport_view`, then renders the view with `render_passport_pdf` and `render_passport_email`.
Tests build a view from synthetic rows and render it directly.

Layout of the view -> both renderers read the same `PassportView`, so the PDF and the email can never
disagree about a figure.
"""
from __future__ import annotations

import html
import io
import math
import statistics
from dataclasses import dataclass
from datetime import date, datetime, timedelta, timezone
from pathlib import Path
from typing import Any, Iterable, Mapping, Sequence

from fpdf import FPDF
from PIL import Image, ImageDraw, ImageFont

# ─── Domain constants ─────────────────────────────────────────────────────────

# Same figure as the Battery SoH dashboard's forecast (BatterySoHDashboard.tsx, computeForecast).
FLEET_DEGRADATION_PCT_PER_YEAR = 1.8
# The fleet-typical band drawn around that average on the history chart (slow and fast batteries).
FLEET_BAND_PCT_PER_YEAR = (1.0, 2.6)
WARRANTY_YEARS = 8
WARRANTY_KM = 160_000
WARRANTY_SOH_PCT = 70.0
FORECAST_YEARS = (1, 3, 5)
# Own degradation pace: a trend needs this many months of history; otherwise the lifetime average
# since the model year is used once the car is at least this old.
TREND_MIN_SPAN_MONTHS = 6
LIFETIME_MIN_AGE_YEARS = 0.5
HIGH_SOC_PCT = 90.0
LOW_SOC_PCT = 10.0
CELL_IMBALANCE_WATCH_MV = 15.0
CELL_IMBALANCE_WARN_MV = 25.0

METHOD_LABELS: dict[str, str] = {
    "tesla_capacity": "Charge-based capacity",
    "charging_curve_taper": "DC charging taper",
    "cell_imbalance": "Cell imbalance",
    "throughput": "Energy throughput",
    "fleet_benchmark": "Fleet benchmark",
    "range_drift_over_time": "Range vs new",
}

CONFIDENCE_TEXT: dict[str, str] = {
    "high": "High confidence: several independent methods agree and rest on plenty of charging data.",
    "medium": "Medium confidence: at least one method has a solid result; more charging sessions will tighten it.",
    "low": "Low confidence: the estimate rests on few measurements, so treat it as indicative.",
}

FONT_DIR = Path(__file__).resolve().parent.parent / "assets" / "fonts"
FONT_REGULAR = FONT_DIR / "NotoSans-Regular.ttf"
FONT_BOLD = FONT_DIR / "NotoSans-Bold.ttf"


# ─── View model ───────────────────────────────────────────────────────────────

@dataclass
class SohChange:
    first_measurement: bool
    delta_pts: float | None          # newest month minus oldest month, None on the first measurement
    since_month: str | None
    months: int
    label: str
    detail: str


@dataclass
class DegradationRate:
    pct_per_year: float | None
    basis: str                        # 'trend' | 'lifetime' | 'unknown'
    detail: str


@dataclass
class ForecastPoint:
    years: int
    soh_pct: float


@dataclass
class WarrantyProgress:
    known: bool
    years_elapsed: float | None
    years_remaining: float | None
    years_pct: float | None           # 0..100 of the 8 years used
    km: float | None
    km_remaining: float | None
    km_pct: float | None              # 0..100 of the 160,000 km used
    soh_margin_pts: float | None      # SoH minus the 70 % threshold
    status: str                       # 'within' | 'outside' | 'unknown'
    label: str


@dataclass
class ChargingProfile:
    sessions: int = 0
    ac_sessions: int = 0
    dc_sessions: int = 0
    # None when no session of that type reported its energy: unknown, not 0 kWh.
    ac_kwh: float | None = None
    dc_kwh: float | None = None
    avg_power_kw: float | None = None
    ac_avg_kw: float | None = None
    dc_avg_kw: float | None = None
    high_soc_sessions: int = 0
    deep_discharge_sessions: int = 0
    dc_share_pct: float | None = None
    habit_score: float | None = None

    @property
    def total_kwh(self) -> float | None:
        """Energy of the sessions that reported it; None when none did."""
        if self.ac_kwh is None and self.dc_kwh is None:
            return None
        return (self.ac_kwh or 0.0) + (self.dc_kwh or 0.0)


@dataclass
class MethodRow:
    key: str
    label: str
    soh_pct: float | None
    confidence: str | None
    sample_count: int | None
    reason: str | None


@dataclass
class PassportView:
    vehicle_id: str
    vehicle_name: str
    vehicle_model: str
    report_month: str                 # "December 2026"
    generated_on: str                 # "2026-12-21"
    soh_pct: float
    soh_status: str
    soh_tone: str                     # 'good' | 'warn' | 'bad'
    confidence: str
    confidence_text: str
    estimated_kwh: float | None
    factory_kwh: float | None
    bms_soh_pct: float | None
    history: list[dict[str, Any]]
    change: SohChange
    rate: DegradationRate
    fleet_rate: float
    fleet_peer_count: int | None
    fleet_peer_avg_soh: float | None
    forecast_fleet: list[ForecastPoint]
    forecast_own: list[ForecastPoint] | None
    years_to_threshold_own: float | None
    warranty: WarrantyProgress
    charging: ChargingProfile
    tips: list[str]
    odometer_km: float | None
    km_last_30d: float | None
    consumption_kwh_100km: float | None
    range_wltp_new_km: float | None
    range_wltp_now_km: float | None
    range_real_world_km: float | None
    cell_imbalance_mv: float | None
    range_retention_pct: float | None
    taper_buckets: list[dict[str, Any]]
    methods: list[MethodRow]
    methods_without_result: list[MethodRow]
    anomalies: list[str]
    sample_count: int | None
    app_url: str | None = None


# ─── Pure helpers (unit-tested) ───────────────────────────────────────────────

def _f(v: Any) -> float | None:
    if v is None:
        return None
    try:
        out = float(v)
    except (TypeError, ValueError):
        return None
    return out if math.isfinite(out) else None


def fmt_pct(v: float | None, digits: int = 1) -> str:
    return "n/a" if v is None else f"{v:.{digits}f} %"


def fmt_kwh(v: float | None, digits: int = 1) -> str:
    return "n/a" if v is None else f"{v:,.{digits}f} kWh"


def fmt_km(v: float | None) -> str:
    return "n/a" if v is None else f"{v:,.0f} km"


def soh_status(soh: float) -> tuple[str, str]:
    """A word for the SoH and its tone."""
    if soh >= 95:
        return "Excellent", "good"
    if soh >= 90:
        return "Healthy", "good"
    if soh >= 80:
        return "Normal wear", "warn"
    if soh >= WARRANTY_SOH_PCT:
        return "Reduced capacity", "warn"
    return "Below the warranty threshold", "bad"


def _month_index(month: str) -> int:
    y, m = month.split("-")
    return int(y) * 12 + int(m) - 1


def _month_label(month: str) -> str:
    y, m = month.split("-")
    return date(int(y), int(m), 1).strftime("%b %Y")


def soh_change(history: Sequence[Mapping[str, Any]]) -> SohChange:
    """Change between the oldest and newest month. One month is a first measurement, never '+0.00 %'."""
    if len(history) < 2:
        month = history[0]["month"] if history else None
        return SohChange(
            first_measurement=True, delta_pts=None, since_month=month, months=0,
            label="First measurement",
            detail="the change is shown from next month",
        )
    first, last = history[0], history[-1]
    delta = float(last["soh_pct"]) - float(first["soh_pct"])
    months = _month_index(last["month"]) - _month_index(first["month"])
    return SohChange(
        first_measurement=False, delta_pts=delta, since_month=first["month"], months=months,
        label=f"{delta:+.1f} pts",
        detail=f"since {_month_label(first['month'])} ({months} month{'s' if months != 1 else ''})",
    )


def degradation_rate(
    history: Sequence[Mapping[str, Any]], soh: float, model_year: int | None, now: datetime,
) -> DegradationRate:
    """Own SoH loss per year, positive = losing capacity.

    A least-squares trend over the monthly history when it spans TREND_MIN_SPAN_MONTHS or more;
    otherwise the lifetime average (100 % at the start of the model year down to today's SoH).
    """
    if len(history) >= 2:
        xs = [_month_index(h["month"]) for h in history]
        span = max(xs) - min(xs)
        if span >= TREND_MIN_SPAN_MONTHS:
            ys = [float(h["soh_pct"]) for h in history]
            mx, my = statistics.fmean(xs), statistics.fmean(ys)
            sxx = sum((x - mx) ** 2 for x in xs)
            slope = sum((x - mx) * (y - my) for x, y in zip(xs, ys)) / sxx if sxx else 0.0
            rate = max(0.0, -slope * 12)
            return DegradationRate(rate, "trend", f"trend over the last {span} months")
    age = vehicle_age_years(model_year, now)
    if age is not None and age >= LIFETIME_MIN_AGE_YEARS:
        rate = max(0.0, (100.0 - soh) / age)
        return DegradationRate(rate, "lifetime", f"lifetime average since model year {model_year}")
    return DegradationRate(None, "unknown", f"needs {TREND_MIN_SPAN_MONTHS} months of history or the model year")


def vehicle_age_years(model_year: int | None, now: datetime) -> float | None:
    """Age counted from 1 January of the model year (conservative: never younger than the car is)."""
    if not model_year:
        return None
    start = datetime(int(model_year), 1, 1, tzinfo=timezone.utc)
    now_utc = now if now.tzinfo else now.replace(tzinfo=timezone.utc)
    days = (now_utc - start).days
    return max(0.0, days / 365.25)


def forecast_soh(soh: float, rate: float, years: Iterable[int] = FORECAST_YEARS) -> list[ForecastPoint]:
    return [ForecastPoint(y, max(0.0, soh - rate * y)) for y in years]


def years_to_threshold(soh: float, rate: float | None, threshold: float = WARRANTY_SOH_PCT) -> float | None:
    """Years until the SoH reaches the threshold at a steady pace.

    None when the battery is already at or below it, when it never does (rate 0) or when the rate is unknown.
    """
    if rate is None or rate <= 0 or soh <= threshold:
        return None
    return (soh - threshold) / rate


def warranty_progress(model_year: int | None, odometer_km: float | None, soh: float, now: datetime) -> WarrantyProgress:
    """How much of the 8-year / 160,000 km battery warranty is used, and the SoH margin to 70 %."""
    age = vehicle_age_years(model_year, now)
    years_pct = min(100.0, age / WARRANTY_YEARS * 100) if age is not None else None
    years_remaining = max(0.0, WARRANTY_YEARS - age) if age is not None else None
    km_pct = min(100.0, odometer_km / WARRANTY_KM * 100) if odometer_km is not None else None
    km_remaining = max(0.0, WARRANTY_KM - odometer_km) if odometer_km is not None else None
    margin = soh - WARRANTY_SOH_PCT
    known = age is not None or odometer_km is not None
    expired = (age is not None and age >= WARRANTY_YEARS) or (odometer_km is not None and odometer_km >= WARRANTY_KM)
    if not known:
        status, label = "unknown", "Add the model year to see the warranty window"
    elif expired:
        status, label = "outside", "Outside the 8-year / 160,000 km window"
    elif age is not None and odometer_km is not None:
        status, label = "within", "Within the 8-year / 160,000 km window"
    elif age is not None:
        # only claim the limit that is known
        status, label = "within", f"Within {WARRANTY_YEARS} years so far; km unknown"
    else:
        status, label = "within", f"Under {WARRANTY_KM:,} km so far; add the model year"
    return WarrantyProgress(
        known=known, years_elapsed=age, years_remaining=years_remaining, years_pct=years_pct,
        km=odometer_km, km_remaining=km_remaining, km_pct=km_pct, soh_margin_pts=margin,
        status=status, label=label,
    )


def charging_profile(sessions: Iterable[Mapping[str, Any]]) -> ChargingProfile:
    """Aggregate the last 30 days of charging sessions.

    Each session: charging_type ('AC'/'DC'), energy_kwh, hours (duration), start_level, end_level.
    Average power only counts sessions with both energy and a duration.
    """
    p = ChargingProfile()
    energy_by: dict[str, float | None] = {"AC": None, "DC": None}   # None until a session reports energy
    timed = {"AC": [0.0, 0.0], "DC": [0.0, 0.0]}     # kWh, hours
    for s in sessions:
        kind = str(s.get("charging_type") or "").upper()
        if kind not in ("AC", "DC"):
            continue
        p.sessions += 1
        if kind == "AC":
            p.ac_sessions += 1
        else:
            p.dc_sessions += 1
        kwh = _f(s.get("energy_kwh"))
        if kwh is not None:
            energy_by[kind] = (energy_by[kind] or 0.0) + max(0.0, kwh)
        hours = _f(s.get("hours"))
        if kwh is not None and kwh > 0 and hours and hours > 0:
            timed[kind][0] += kwh
            timed[kind][1] += hours
        end_level = _f(s.get("end_level"))
        start_level = _f(s.get("start_level"))
        if end_level is not None and end_level >= HIGH_SOC_PCT:
            p.high_soc_sessions += 1
        if start_level is not None and start_level <= LOW_SOC_PCT:
            p.deep_discharge_sessions += 1
    p.ac_kwh = round(energy_by["AC"], 2) if energy_by["AC"] is not None else None
    p.dc_kwh = round(energy_by["DC"], 2) if energy_by["DC"] is not None else None
    for kind in ("AC", "DC"):
        kwh, hours = timed[kind]
        if hours > 0:
            setattr(p, f"{kind.lower()}_avg_kw", kwh / hours)
    all_kwh = timed["AC"][0] + timed["DC"][0]
    all_h = timed["AC"][1] + timed["DC"][1]
    p.avg_power_kw = all_kwh / all_h if all_h > 0 else None
    if p.sessions:
        p.dc_share_pct = p.dc_sessions / p.sessions * 100
        p.habit_score = habit_score(p)
    return p


def habit_score(p: ChargingProfile) -> float:
    """0-10: 10 minus 7 x the DC share, minus 1 when most sessions end at 90 % or above."""
    share = (p.dc_sessions / p.sessions) if p.sessions else 0.0
    score = 10.0 - 7.0 * share
    if p.sessions and p.high_soc_sessions / p.sessions > 0.5:
        score -= 1.0
    return round(max(1.0, min(10.0, score)), 1)


def charging_tips(p: ChargingProfile) -> list[str]:
    """Two or three concrete tips for the month's charging."""
    if p.sessions == 0:
        return [
            "No charging sessions were recorded in the last 30 days.",
            "For daily driving, an overnight AC charge to about 80 % is the gentlest routine.",
        ]
    tips: list[str] = []
    if p.dc_share_pct is not None and p.dc_share_pct >= 50:
        tips.append(
            f"{p.dc_sessions} of {p.sessions} sessions were DC fast charges. For daily driving, charge on AC at home "
            "or work and keep DC for trips."
        )
    if p.high_soc_sessions:
        tips.append(
            f"{p.high_soc_sessions} session{'s' if p.high_soc_sessions != 1 else ''} ended at {HIGH_SOC_PCT:.0f} % or more. "
            "Set the charge limit to 80 % for daily use and raise it only before long trips."
        )
    if p.deep_discharge_sessions:
        tips.append(
            f"{p.deep_discharge_sessions} session{'s' if p.deep_discharge_sessions != 1 else ''} started at "
            f"{LOW_SOC_PCT:.0f} % or less. Plugging in before 20 % avoids the most stressful part of the range."
        )
    if p.dc_sessions and len(tips) < 3:
        tips.append("Before a fast charge in cold weather, navigate to the charger so the car preheats the battery: "
                    "a warm pack charges faster and with less wear.")
    if not tips:
        tips.append("Your charging is gentle: mostly AC and moderate charge levels. Keep it up.")
        tips.append("A charge limit of 80 % for daily use keeps it that way.")
    return tips[:3]


def method_rows(methods: Iterable[Mapping[str, Any]]) -> tuple[list[MethodRow], list[MethodRow]]:
    """Methods with a result (the scorecard) and those still waiting for data, each with its reason."""
    with_result: list[MethodRow] = []
    without: list[MethodRow] = []
    for m in methods:
        key = str(m.get("method") or "")
        if key == "combined" or not key:
            continue
        label = METHOD_LABELS.get(key, key.replace("_", " ").capitalize())
        soh = _f(m.get("soh_pct"))
        inputs = m.get("inputs") if isinstance(m.get("inputs"), Mapping) else {}
        reason = m.get("reason") or inputs.get("reason")
        row = MethodRow(key, label, soh, m.get("confidence"), m.get("sample_count"),
                        str(reason) if (soh is None and reason) else None)
        (with_result if soh is not None else without).append(row)
    order = list(METHOD_LABELS)
    for rows in (with_result, without):
        rows.sort(key=lambda r: order.index(r.key) if r.key in order else 99)
    return with_result, without


def confidence_text(confidence: str, methods_with_result: int) -> str:
    base = CONFIDENCE_TEXT.get(confidence, CONFIDENCE_TEXT["low"])
    if methods_with_result:
        return f"{base} {methods_with_result} of {len(METHOD_LABELS)} methods produced a result."
    return base


def report_month(now: datetime) -> str:
    """The month the report covers: the one that ended yesterday (the job runs on the 1st)."""
    return (now - timedelta(days=1)).strftime("%B %Y")


def deep_link(app_base_url: str | None, vehicle_id: str) -> str | None:
    if not app_base_url:
        return None
    return f"{app_base_url.rstrip('/')}/vehicles/{vehicle_id}/statistics/battery-soh"


def build_passport_view(data: Mapping[str, Any], *, now: datetime | None = None, app_base_url: str | None = None) -> PassportView:
    """Every figure the PDF and email show, from the rows `battery_passport._load_passport_data` returns."""
    now = now or datetime.now(timezone.utc)
    meta = data["meta"]
    latest = data["latest"]
    if not latest or latest.get("soh_pct") is None:
        # The loader already maps a NULL combined result to latest=None; callers check that first.
        raise ValueError("no combined SoH result to report")
    soh = float(latest["soh_pct"])
    factory_kwh = _f(meta.get("battery_capacity_kwh"))
    est_kwh = _f(latest.get("estimated_kwh"))
    if est_kwh is None and factory_kwh:
        est_kwh = factory_kwh * soh / 100.0
    confidence = (latest.get("confidence") or "low").lower()
    model_year = None
    try:
        model_year = int(meta["model_year"]) if meta.get("model_year") else None
    except (TypeError, ValueError):
        model_year = None

    history = [{"month": h["month"], "soh_pct": float(h["soh_pct"])} for h in data.get("trend") or []
               if h.get("soh_pct") is not None]
    change = soh_change(history)
    rate = degradation_rate(history, soh, model_year, now)

    methods_raw = data.get("methods") or []
    rows, without = method_rows(methods_raw)
    by_key = {str(m.get("method")): m for m in methods_raw}

    def extra(key: str) -> dict:
        e = (by_key.get(key) or {}).get("extra") or {}
        return e if isinstance(e, dict) else {}

    fleet_extra = extra("fleet_benchmark")
    peer_count = fleet_extra.get("peer_count")
    peer_avg = _f(fleet_extra.get("similar_age_avg_soh"))

    odo = _f(data.get("odo_km"))
    usage = data.get("usage") or {}
    consumption = _f(usage.get("consumption_kwh_100km"))
    if consumption is not None and not (5.0 <= consumption <= 60.0):
        consumption = None                           # a few short trips can give nonsense
    wltp = _f(meta.get("wltp_range_km"))
    range_real = (est_kwh / consumption * 100.0) if (est_kwh and consumption) else None

    taper = extra("charging_curve_taper").get("bucket_changes_pct") or {}
    taper_buckets = []
    if isinstance(taper, dict):
        def _bucket_key(k: str) -> float:
            try:
                return float(str(k).split("-")[0])
            except ValueError:
                return 0.0
        for k in sorted(taper, key=_bucket_key):
            d = taper[k] or {}
            e, r = _f(d.get("earlier_median_kw")), _f(d.get("recent_median_kw"))
            if e is not None and r is not None:
                taper_buckets.append({"bucket": str(k), "earlier": e, "recent": r})

    charging = charging_profile(data.get("charging_sessions") or _sessions_from_habit(data.get("habit") or []))
    anomalies = [str(a) for a in (data.get("anomalies") or []) if a]
    for a in data.get("alerts") or []:
        msg = a.get("message") or a.get("alert_type")
        if msg:
            anomalies.append(f"{str(a.get('severity') or 'info').capitalize()}: {msg}")

    status, tone = soh_status(soh)
    retention = _f(extra("range_drift_over_time").get("retention_pct"))
    vehicle_model = " ".join(str(x) for x in (meta.get("manufacturer"), meta.get("model"), model_year) if x)

    return PassportView(
        vehicle_id=str(meta.get("vehicle_id") or ""),
        vehicle_name=str(meta.get("vehicle_name") or meta.get("model") or "Your vehicle"),
        vehicle_model=vehicle_model,
        report_month=report_month(now),
        generated_on=now.strftime("%Y-%m-%d"),
        soh_pct=soh,
        soh_status=status,
        soh_tone=tone,
        confidence=confidence,
        confidence_text=confidence_text(confidence, len(rows)),
        estimated_kwh=est_kwh,
        factory_kwh=factory_kwh,
        bms_soh_pct=_f(data.get("bms_soh_pct")),
        history=history,
        change=change,
        rate=rate,
        fleet_rate=FLEET_DEGRADATION_PCT_PER_YEAR,
        fleet_peer_count=int(peer_count) if isinstance(peer_count, (int, float)) and peer_count > 0 else None,
        fleet_peer_avg_soh=peer_avg,
        forecast_fleet=forecast_soh(soh, FLEET_DEGRADATION_PCT_PER_YEAR),
        forecast_own=forecast_soh(soh, rate.pct_per_year) if rate.pct_per_year is not None else None,
        years_to_threshold_own=years_to_threshold(soh, rate.pct_per_year),
        warranty=warranty_progress(model_year, odo, soh, now),
        charging=charging,
        tips=charging_tips(charging),
        odometer_km=odo,
        km_last_30d=_f(usage.get("km_last_30d")),
        consumption_kwh_100km=consumption,
        range_wltp_new_km=wltp,
        range_wltp_now_km=wltp * soh / 100.0 if wltp else None,
        range_real_world_km=range_real,
        cell_imbalance_mv=_f(extra("cell_imbalance").get("median_imbalance_mv")),
        range_retention_pct=retention,
        taper_buckets=taper_buckets,
        methods=rows,
        methods_without_result=without,
        anomalies=anomalies,
        sample_count=latest.get("sample_count"),
        app_url=deep_link(app_base_url, str(meta.get("vehicle_id") or "")),
    )


def _sessions_from_habit(habit: Iterable[Mapping[str, Any]]) -> list[dict[str, Any]]:
    """Fallback when only per-type counts are known: one pseudo-session per counted session."""
    out: list[dict[str, Any]] = []
    for r in habit:
        n = int(r.get("n") or 0)
        total = _f(r.get("total_kwh"))
        kwh = total / n if (n and total is not None) else None
        out.extend({"charging_type": r.get("charging_type"), "energy_kwh": kwh} for _ in range(n))
    return out


def passport_subject(view: PassportView) -> str:
    return f"Battery health {view.report_month}: {view.soh_pct:.1f} % · {view.vehicle_name}"


# ─── Colours ──────────────────────────────────────────────────────────────────

BG = (10, 10, 15)
CARD = (20, 20, 26)
CARD_HI = (27, 27, 36)
BORDER = (38, 38, 52)
TRACK = (40, 40, 54)
TEXT = (232, 245, 247)
SOFT = (176, 190, 197)
MUTED = (128, 134, 150)
GREEN = (0, 230, 118)
CYAN = (0, 188, 212)
GOOD = (16, 185, 129)
WARN = (245, 158, 11)
BAD = (239, 68, 68)
TONE = {"good": GOOD, "warn": WARN, "bad": BAD}


def _hex(c: tuple[int, int, int]) -> str:
    return "#{:02x}{:02x}{:02x}".format(*c)


def _mix(a: tuple[int, int, int], b: tuple[int, int, int], t: float) -> tuple[int, int, int]:
    return tuple(round(x + (y - x) * t) for x, y in zip(a, b))  # type: ignore[return-value]


def _rate_tone(rate: float | None) -> tuple[int, int, int]:
    if rate is None:
        return MUTED
    if rate <= FLEET_DEGRADATION_PCT_PER_YEAR:
        return GOOD
    if rate <= FLEET_BAND_PCT_PER_YEAR[1]:
        return WARN
    return BAD


def _score_tone(score: float | None) -> tuple[int, int, int]:
    if score is None:
        return MUTED
    return GOOD if score >= 7 else WARN if score >= 4 else BAD


def fleet_verdict(rate: float | None, fleet: float = FLEET_DEGRADATION_PCT_PER_YEAR) -> str:
    if rate is None:
        return "Your own pace appears once there are 6 months of history."
    if fleet <= 0:
        return ""
    diff = (rate - fleet) / fleet * 100
    if abs(diff) < 10:
        return "In line with the fleet average."
    if diff < 0:
        return f"{abs(diff):.0f} % slower than the fleet average: better than typical."
    return f"{diff:.0f} % faster than the fleet average."


# ─── PDF ──────────────────────────────────────────────────────────────────────

PAGE_W, PAGE_H = 210.0, 297.0
M = 14.0                       # page margin
CW = PAGE_W - 2 * M            # content width
GAP = 4.0
PT = 0.3528                    # mm per point


class _PassportPDF(FPDF):
    def __init__(self, view: PassportView):
        super().__init__(orientation="P", unit="mm", format="A4")
        self.view = view
        self.set_auto_page_break(auto=False)
        self.set_margins(M, M, M)
        self.unicode = FONT_REGULAR.exists() and FONT_BOLD.exists()
        if self.unicode:
            self.add_font("Noto", "", str(FONT_REGULAR))
            self.add_font("Noto", "B", str(FONT_BOLD))
            self.family = "Noto"
        else:                                              # pragma: no cover - the fonts ship with the app
            self.family = "Helvetica"
        self.set_title(f"Battery Passport {view.report_month} - {view.vehicle_name}")
        self.set_author("iVDrive")
        self.set_creator("iVDrive")
        # Every string drawn, in order: the embedded font is subset, so the PDF bytes are not greppable
        # and the tests read the section titles from here.
        self.drawn_text: list[str] = []

    # text ---------------------------------------------------------------------
    def clean(self, s: str) -> str:
        if self.unicode:
            return s
        return s.encode("latin-1", "replace").decode("latin-1")   # pragma: no cover

    def font(self, size: float, bold: bool = False, color: tuple[int, int, int] = TEXT, spacing: float = 0.0):
        self.set_font(self.family, "B" if bold else "", size)
        self.set_text_color(*color)
        self.set_char_spacing(spacing)

    def text_at(self, x: float, y: float, w: float, s: str, size: float, *, bold: bool = False,
                color: tuple[int, int, int] = TEXT, align: str = "L", spacing: float = 0.0) -> None:
        """One line of text whose top edge sits at y."""
        self.font(size, bold, color, spacing)
        self.set_xy(x, y)
        self.cell(w, size * PT * 1.25, self.clean(s), align=align)
        self.set_char_spacing(0)
        self.drawn_text.append(s)

    def para(self, x: float, y: float, w: float, s: str, size: float, *, color=SOFT, bold=False, lh: float = 1.35) -> float:
        """Wrapped paragraph; returns its height."""
        self.font(size, bold, color)
        self.set_xy(x, y)
        h = size * PT * lh
        self.multi_cell(w, h, self.clean(s), align="L")
        self.drawn_text.append(s)
        return self.get_y() - y

    def para_height(self, w: float, s: str, size: float, lh: float = 1.35, bold: bool = False) -> float:
        self.font(size, bold)
        lines = self.multi_cell(w, size * PT * lh, self.clean(s), dry_run=True, output="LINES")
        return len(lines) * size * PT * lh

    # shapes -------------------------------------------------------------------
    def card(self, x: float, y: float, w: float, h: float, *, fill=CARD, radius: float = 3.0) -> None:
        self.set_fill_color(*fill)
        self.set_draw_color(*BORDER)
        self.set_line_width(0.25)
        self.rect(x, y, w, h, style="DF", round_corners=True, corner_radius=radius)

    def card_title(self, x: float, y: float, w: float, title: str, subtitle: str | None = None) -> float:
        self.set_fill_color(*CYAN)
        self.rect(x, y + 0.6, 1.0, 3.2, style="F")
        self.text_at(x + 2.6, y, w - 3, title.upper(), 7.5, bold=True, color=SOFT, spacing=0.4)
        if subtitle:
            self.text_at(x + 2.6, y + 4.4, w - 3, subtitle, 7, color=MUTED)
            return 9.5
        return 6.0

    def bar(self, x: float, y: float, w: float, h: float, pct: float, color, track=TRACK) -> None:
        pct = max(0.0, min(100.0, pct))
        self.set_fill_color(*track)
        self.rect(x, y, w, h, style="F", round_corners=True, corner_radius=h / 2)
        if pct > 0:
            fw = max(h, w * pct / 100)
            self.set_fill_color(*color)
            self.rect(x, y, fw, h, style="F", round_corners=True, corner_radius=h / 2)

    def pill(self, x: float, y: float, s: str, color, size: float = 6.5) -> float:
        self.font(size, True, color, 0.3)
        w = self.get_string_width(self.clean(s)) + 5
        h = size * PT * 1.9
        with self.local_context(fill_opacity=0.16):
            self.set_fill_color(*color)
            self.rect(x, y, w, h, style="F", round_corners=True, corner_radius=h / 2)
        self.set_xy(x, y)
        self.cell(w, h, self.clean(s), align="C")
        self.set_char_spacing(0)
        return w

    def ring(self, cx: float, cy: float, r: float, pct: float, width: float, colors=(GREEN, CYAN), track=TRACK) -> None:
        """A gauge ring: full track, then the value clockwise from 12 o'clock with a green-to-cyan sweep."""
        self.set_line_width(width)
        self.set_draw_color(*track)
        self.ellipse(cx - r, cy - r, 2 * r, 2 * r, style="D")
        # fpdf2 measures arc angles clockwise on the page from 3 o'clock, so 12 o'clock is 270.
        pct = max(0.0, min(100.0, pct))
        steps = max(1, int(pct * 1.2))
        sweep = 360 * pct / 100
        for i in range(steps):
            a0 = 270 + sweep * i / steps
            a1 = 270 + min(sweep, sweep * (i + 1) / steps + 0.6)
            self.set_draw_color(*_mix(colors[0], colors[1], i / max(1, steps - 1)))
            self.arc(cx - r, cy - r, 2 * r, a0, a1, style="D")
        # round caps
        self.set_fill_color(*colors[0])
        self.ellipse(cx - width / 2, cy - r - width / 2, width, width, style="F")
        end = math.radians(270 + sweep)
        ex, ey = cx + r * math.cos(end), cy + r * math.sin(end)
        self.set_fill_color(*colors[1])
        self.ellipse(ex - width / 2, ey - width / 2, width, width, style="F")
        self.set_line_width(0.2)

    def fit_size(self, s: str, w: float, size: float, *, bold: bool = False, minimum: float = 6.0) -> float:
        """The largest font size up to `size` at which `s` fits in `w` mm."""
        while size > minimum:
            self.font(size, bold)
            if self.get_string_width(self.clean(s)) <= w:
                break
            size -= 0.5
        return size

    def half_gauge(self, cx: float, cy: float, r: float, score: float, width: float, color) -> None:
        """Upper half circle, filled left to right. fpdf2 measures arc angles clockwise on the page."""
        self.set_line_width(width)
        self.set_draw_color(*TRACK)
        self.arc(cx - r, cy - r, 2 * r, 180, 360, style="D")
        frac = max(0.0, min(1.0, score / 10))
        if frac > 0:
            self.set_draw_color(*color)
            self.arc(cx - r, cy - r, 2 * r, 180, 180 + 180 * frac, style="D")
        self.set_line_width(0.2)


def _nice_range(lo: float, hi: float) -> tuple[float, float, float]:
    span = max(hi - lo, 2.0)
    step = 1.0 if span <= 6 else 2.0 if span <= 12 else 5.0
    lo_t = math.floor(lo / step) * step
    hi_t = math.ceil(hi / step) * step
    if hi_t - lo_t < 2 * step:
        hi_t = lo_t + 2 * step
    return lo_t, hi_t, step


def _history_chart(pdf: _PassportPDF, x: float, y: float, w: float, h: float, view: PassportView) -> None:
    """SoH line with the fleet-typical band; a first-measurement state when there is one month."""
    hist = view.history or [{"month": datetime.strptime(view.report_month, "%B %Y").strftime("%Y-%m"),
                             "soh_pct": view.soh_pct}]
    first = len(hist) == 1
    m0 = _month_index(hist[0]["month"])
    m_last = _month_index(hist[-1]["month"])
    m_end = m0 + 12 if first else max(m_last, m0 + 2)
    slow, fast = FLEET_BAND_PCT_PER_YEAR
    s0 = hist[0]["soh_pct"]

    def band(m: int) -> tuple[float, float, float]:
        t = (m - m0) / 12
        return s0 - slow * t, s0 - FLEET_DEGRADATION_PCT_PER_YEAR * t, s0 - fast * t

    vals = [p["soh_pct"] for p in hist] + [band(m_end)[2], s0 + 0.5]
    lo, hi, step = _nice_range(min(vals) - 0.6, max(vals) + 0.6)
    pl, pr, pt_, pb = 12.0, 4.0, 3.0, 8.0
    cx0, cx1 = x + pl, x + w - pr
    cy0, cy1 = y + pt_, y + h - pb

    def X(m: float) -> float:
        return cx0 + (m - m0) / (m_end - m0) * (cx1 - cx0)

    def Y(v: float) -> float:
        return cy1 - (v - lo) / (hi - lo) * (cy1 - cy0)

    # grid + y labels
    pdf.set_line_width(0.15)
    v = lo
    while v <= hi + 1e-6:
        pdf.set_draw_color(*BORDER)
        pdf.line(cx0, Y(v), cx1, Y(v))
        pdf.text_at(x, Y(v) - 1.6, pl - 2, f"{v:.0f} %", 6.5, color=MUTED, align="R")
        v += step
    # fleet band
    ms = list(range(m0, m_end + 1))
    upper = [(X(m), Y(band(m)[0])) for m in ms]
    lower = [(X(m), Y(band(m)[2])) for m in reversed(ms)]
    with pdf.local_context(fill_opacity=0.13):
        pdf.set_fill_color(*CYAN)
        pdf.polygon(upper + lower, style="F")
    pdf.set_draw_color(*CYAN)
    pdf.set_line_width(0.3)
    pdf.set_dash_pattern(dash=1.2, gap=1.2)
    pdf.line(X(m0), Y(band(m0)[1]), X(m_end), Y(band(m_end)[1]))
    pdf.set_dash_pattern()
    # x labels
    if first:
        ticks = [m0, m0 + 3, m0 + 6, m0 + 9, m0 + 12]
    else:
        n = m_end - m0
        stride = 1 if n <= 6 else 2 if n <= 12 else 3
        ticks = list(range(m0, m_end + 1, stride))
        if ticks[-1] != m_end:
            ticks.append(m_end)
    for m in ticks:
        lab = date(m // 12, m % 12 + 1, 1).strftime("%b %y")
        pdf.text_at(X(m) - 8, cy1 + 1.8, 16, lab, 6.5, color=MUTED, align="C")
    # the line
    pts = [(X(_month_index(p["month"])), Y(p["soh_pct"])) for p in hist]
    if len(pts) >= 2:
        with pdf.local_context(fill_opacity=0.10):
            pdf.set_fill_color(*GREEN)
            pdf.polygon(pts + [(pts[-1][0], cy1), (pts[0][0], cy1)], style="F")
        pdf.set_draw_color(*GREEN)
        pdf.set_line_width(0.7)
        pdf.polyline(pts, style="D")
    for i, (px, py) in enumerate(pts):
        r = 1.5 if i == len(pts) - 1 else 0.9
        pdf.set_fill_color(*BG)
        pdf.set_draw_color(*GREEN)
        pdf.set_line_width(0.5)
        pdf.ellipse(px - r, py - r, 2 * r, 2 * r, style="DF")
    pdf.set_line_width(0.2)
    lx, ly = pts[-1]
    tag = f"{view.soh_pct:.1f} %"
    pdf.font(7.5, True, BG)
    tw = pdf.get_string_width(tag) + 4
    tx = min(lx + 2.5, cx1 - tw) if not first else lx + 3
    if not first and lx + 2.5 + tw > cx1:
        tx = lx - tw - 2.5
    pdf.set_fill_color(*GREEN)
    pdf.rect(tx, ly - 6.5, tw, 4.6, style="F", round_corners=True, corner_radius=2.3)
    pdf.text_at(tx, ly - 6.2, tw, tag, 7.5, bold=True, color=BG, align="C")
    if first:
        note_x = X(m0 + 3.2)
        pdf.text_at(note_x, cy0 + 1, cx1 - note_x, "First measurement", 9, bold=True)
        pdf.para(note_x, cy0 + 6, cx1 - note_x - 2,
                 f"Your trend line starts next month. The band is where a typical battery goes from here: "
                 f"{slow:.1f} to {fast:.1f} % per year (dashed: the {FLEET_DEGRADATION_PCT_PER_YEAR:.1f} % fleet average).",
                 7, color=SOFT)


def _kpi_cards(view: PassportView) -> list[tuple[str, str, str, tuple[int, int, int]]]:
    cards: list[tuple[str, str, str, tuple[int, int, int]]] = []
    c = view.change
    if c.first_measurement:
        cards.append(("SoH change", c.label, c.detail, CYAN))
    else:
        tone = GOOD if (c.delta_pts or 0) > -FLEET_DEGRADATION_PCT_PER_YEAR * max(c.months, 1) / 12 - 0.3 else WARN
        cards.append(("SoH change", c.label, c.detail, tone))
    if view.rate.pct_per_year is not None:
        cards.append(("Loss per year", f"{view.rate.pct_per_year:.1f} %",
                      f"fleet ~{view.fleet_rate:.1f} % · {view.rate.basis}", _rate_tone(view.rate.pct_per_year)))
    if view.range_real_world_km:
        cards.append(("Real-world range", fmt_km(view.range_real_world_km),
                      f"at {view.consumption_kwh_100km:.1f} kWh/100 km", TEXT))
    elif view.range_wltp_now_km:
        cards.append(("Range now (WLTP)", fmt_km(view.range_wltp_now_km),
                      f"{fmt_km(view.range_wltp_new_km)} when new", TEXT))
    if view.warranty.status == "within" and view.warranty.years_remaining is not None:
        sub = (f"{view.warranty.km_remaining:,.0f} km to go" if view.warranty.km_remaining is not None
               else f"of {WARRANTY_YEARS} years")
        cards.append(("Warranty left", f"{view.warranty.years_remaining:.1f} yrs", sub, GOOD))
    elif view.warranty.status == "within" and view.warranty.km_remaining is not None:
        cards.append(("Warranty left", f"{view.warranty.km_remaining:,.0f} km", f"of {WARRANTY_KM:,} km", GOOD))
    elif view.warranty.status == "outside":
        cards.append(("Warranty", "Ended", "8 years or 160,000 km reached", WARN))
    if len(cards) < 4 and view.charging.habit_score is not None:
        cards.append(("Charging score", f"{view.charging.habit_score:.1f}/10",
                      f"{view.charging.sessions} sessions, 30 days", _score_tone(view.charging.habit_score)))
    if len(cards) < 4 and view.estimated_kwh:
        cards.append(("Usable capacity", f"{view.estimated_kwh:.1f} kWh",
                      f"of {view.factory_kwh:.1f} kWh" if view.factory_kwh else "estimated", TEXT))
    return cards[:4]


def _footer(pdf: _PassportPDF) -> None:
    v = pdf.view
    y = PAGE_H - 10.5
    pdf.set_draw_color(*BORDER)
    pdf.set_line_width(0.2)
    pdf.line(M, y - 2, PAGE_W - M, y - 2)
    pdf.text_at(M, y, CW / 2, f"iVDrive · Battery Passport · {v.vehicle_name}", 6.5, color=MUTED)
    pdf.text_at(M, y, CW, f"Generated {v.generated_on}", 6.5, color=MUTED, align="C")
    pdf.text_at(M, y, CW, f"Page {pdf.page_no()} of {{nb}}", 6.5, color=MUTED, align="R")


def _page_background(pdf: _PassportPDF) -> None:
    pdf.set_fill_color(*BG)
    pdf.rect(0, 0, PAGE_W, PAGE_H, style="F")


def _brand(pdf: _PassportPDF, y: float, small: bool = False) -> float:
    v = pdf.view
    size = 13 if small else 20
    pdf.font(size, True, GREEN)
    w_iv = pdf.get_string_width("iV")
    pdf.text_at(M, y, 30, "iV", size, bold=True, color=GREEN)
    pdf.text_at(M + w_iv, y, 40, "Drive", size, bold=True, color=TEXT)
    if small:
        pdf.text_at(M, y + 0.8, CW, f"Battery Passport · {v.report_month} · {v.vehicle_name}", 7.5, color=MUTED, align="R")
        bottom = y + 8
    else:
        pdf.text_at(M, y + 0.5, CW, "BATTERY PASSPORT", 8, bold=True, color=CYAN, align="R", spacing=1.2)
        pdf.text_at(M, y + 5.2, CW, f"{v.report_month} · {v.vehicle_name}", 9.5, bold=True, align="R")
        if v.vehicle_model:
            pdf.text_at(M, y + 10.2, CW, v.vehicle_model, 7, color=MUTED, align="R")
        bottom = y + 15
    # two-tone rule
    pdf.set_line_width(0.6)
    pdf.set_draw_color(*GREEN)
    pdf.line(M, bottom, M + CW * 0.35, bottom)
    pdf.set_draw_color(*CYAN)
    pdf.line(M + CW * 0.35, bottom, M + CW * 0.6, bottom)
    pdf.set_draw_color(*BORDER)
    pdf.line(M + CW * 0.6, bottom, M + CW, bottom)
    pdf.set_line_width(0.2)
    return bottom + 4


def _hero(pdf: _PassportPDF, y: float) -> float:
    v = pdf.view
    h = 56.0
    pdf.card(M, y, CW, h, fill=CARD)
    # ring
    cx, cy, r = M + 27, y + h / 2, 19.0
    pdf.ring(cx, cy, r, v.soh_pct, 4.2)
    pdf.font(19, True)
    num = f"{v.soh_pct:.1f}"
    nw = pdf.get_string_width(num)
    pdf.font(10, True)
    pw = pdf.get_string_width("%")
    sx = cx - (nw + pw + 0.6) / 2
    pdf.text_at(sx, cy - 6.2, nw + 1, num, 19, bold=True)
    pdf.text_at(sx + nw + 0.6, cy - 4.3, pw + 1, "%", 10, bold=True, color=SOFT)
    pdf.text_at(cx - 15, cy + 2.6, 30, "STATE OF HEALTH", 5.8, bold=True, color=MUTED, align="C", spacing=0.4)
    # middle column
    x1, w1 = M + 54, 76.0
    pdf.text_at(x1, y + 6, w1, "BATTERY CONDITION", 7, bold=True, color=MUTED, spacing=0.4)
    pdf.text_at(x1, y + 10.2, w1, v.soh_status, 17, bold=True, color=TONE[v.soh_tone])
    yy = y + 20.5
    if v.estimated_kwh:
        cap = f"{v.estimated_kwh:.1f} kWh usable"
        pdf.text_at(x1, yy, w1, cap, 9, bold=True)
        if v.factory_kwh:
            pdf.text_at(x1, yy + 0.4, w1, f"of {v.factory_kwh:.1f} kWh factory", 7.5, color=MUTED, align="R")
            pdf.bar(x1, yy + 5.2, w1, 2.0, v.estimated_kwh / v.factory_kwh * 100, GREEN)
        yy += 10
    pill_w = pdf.pill(x1, yy, f"{v.confidence.upper()} CONFIDENCE",
                      {"high": GOOD, "medium": WARN}.get(v.confidence, BAD))
    del pill_w
    pdf.para(x1, yy + 5.4, w1, v.confidence_text, 6.8, color=SOFT, lh=1.3)
    # right column: mini stats
    x2 = M + 136
    w2 = CW - (x2 - M) - 5
    pdf.set_draw_color(*BORDER)
    pdf.set_line_width(0.2)
    pdf.line(x2 - 3, y + 6, x2 - 3, y + h - 6)
    # The KPI row shows the real-world range (or, without consumption data, the WLTP one); the hero
    # adds the WLTP view only when the KPI row is not already showing it.
    stats: list[tuple[str, str, str]] = []
    if v.range_wltp_now_km and v.range_real_world_km:
        stats.append(("Range now (WLTP)", fmt_km(v.range_wltp_now_km), f"{fmt_km(v.range_wltp_new_km)} when new"))
    if v.bms_soh_pct is not None:
        stats.append(("Škoda BMS SoH", fmt_pct(v.bms_soh_pct), "reported by the car"))
    if v.odometer_km is not None:
        stats.append(("Odometer", fmt_km(v.odometer_km),
                      f"+{v.km_last_30d:,.0f} km in 30 days" if v.km_last_30d else "latest reading"))
    if v.sample_count:
        stats.append(("Measured from", f"{v.sample_count:,} samples",
                      f"{len(v.methods)} method{'s' if len(v.methods) != 1 else ''} with a result"))
    if len(stats) < 3:
        stats.append(("Report", v.report_month, f"generated {v.generated_on}"))
    sy = y + 5
    for label, value, sub in stats[:3]:
        pdf.text_at(x2, sy, w2, label.upper(), 6, bold=True, color=MUTED, spacing=0.3)
        pdf.text_at(x2, sy + 3.2, w2, value, 11, bold=True)
        pdf.text_at(x2, sy + 8.4, w2, sub, 6.5, color=MUTED)
        sy += 15.5
    return y + h + GAP


def _kpi_row(pdf: _PassportPDF, y: float) -> float:
    cards = _kpi_cards(pdf.view)
    if not cards:
        return y
    h = 22.0
    n = len(cards)
    w = (CW - GAP * (n - 1)) / n
    for i, (label, value, sub, color) in enumerate(cards):
        x = M + i * (w + GAP)
        pdf.card(x, y, w, h)
        pdf.text_at(x + 4, y + 3.6, w - 8, label.upper(), 6.5, bold=True, color=MUTED, spacing=0.4)
        vs = pdf.fit_size(value, w - 8, 14, bold=True, minimum=9)
        pdf.text_at(x + 4, y + 7.6 + (14 - vs) * PT * 0.6, w - 8, value, vs, bold=True, color=color)
        pdf.text_at(x + 4, y + 15.2, w - 8, sub, pdf.fit_size(sub, w - 8, 6.8, minimum=5.5), color=SOFT)
    return y + h + GAP


def _history_card(pdf: _PassportPDF, y: float, h: float = 64.0) -> float:
    v = pdf.view
    pdf.card(M, y, CW, h)
    sub = ("Monthly state of health, last 12 months" if len(v.history) >= 2
           else "One month of data so far")
    th = pdf.card_title(M + 5, y + 4.5, CW - 10, "SoH history", sub)
    # legend (right)
    lx = M + CW - 72
    pdf.set_draw_color(*GREEN)
    pdf.set_line_width(0.7)
    pdf.line(lx, y + 6.6, lx + 5, y + 6.6)
    pdf.text_at(lx + 6.5, y + 5, 25, "Your battery", 6.8, color=SOFT)
    with pdf.local_context(fill_opacity=0.25):
        pdf.set_fill_color(*CYAN)
        pdf.rect(lx + 30, y + 5.4, 5, 2.6, style="F")
    pdf.text_at(lx + 36.5, y + 5, 36, "Fleet-typical path", 6.8, color=SOFT)
    pdf.set_line_width(0.2)
    _history_chart(pdf, M + 4, y + 4.5 + th + 1, CW - 8, h - th - 8, v)
    return y + h + GAP


def _forecast_card(pdf: _PassportPDF, x: float, y: float, w: float, h: float) -> None:
    v = pdf.view
    pdf.card(x, y, w, h)
    th = pdf.card_title(x + 5, y + 4.5, w - 10, "Forecast",
                        f"at the fleet-typical {v.fleet_rate:.1f} % per year")
    lo, hi = 60.0, 100.0
    bx, bw = x + 17, w - 36
    by = y + 4.5 + th + 2.5

    def X(val: float) -> float:
        return bx + (max(lo, min(hi, val)) - lo) / (hi - lo) * bw

    rows = [("Today", v.soh_pct)] + [(f"In {p.years} yr{'s' if p.years > 1 else ''}", p.soh_pct) for p in v.forecast_fleet]
    for i, (label, val) in enumerate(rows):
        ry = by + i * 7.2
        pdf.text_at(x + 5, ry - 0.4, 12, label, 7, color=SOFT)
        tone = GREEN if i == 0 else (GOOD if val >= 80 else WARN if val >= WARRANTY_SOH_PCT else BAD)
        pdf.bar(bx, ry + 0.6, bw, 3.0, (val - lo) / (hi - lo) * 100, tone)
        pdf.text_at(bx + bw + 1.5, ry - 0.4, 16, f"{val:.1f} %", 7.5, bold=True)
    # threshold marker
    tx = X(WARRANTY_SOH_PCT)
    top, bottom = by - 1.5, by + (len(rows) - 1) * 7.2 + 5
    pdf.set_draw_color(*BAD)
    pdf.set_line_width(0.3)
    pdf.set_dash_pattern(dash=0.8, gap=0.8)
    pdf.line(tx, top, tx, bottom)
    pdf.set_dash_pattern()
    pdf.text_at(tx - 15, bottom + 0.6, 30, f"warranty {WARRANTY_SOH_PCT:.0f} %", 6, color=BAD, align="C")
    # own pace
    yb = bottom + 5.5
    if v.soh_pct <= WARRANTY_SOH_PCT:
        msg = (f"The battery is already at or below the {WARRANTY_SOH_PCT:.0f} % warranty threshold: "
               "check your warranty terms with the dealer.")
    elif v.forecast_own is not None and v.rate.pct_per_year is not None:
        five = v.forecast_own[-1].soh_pct
        msg = f"At your own pace ({v.rate.pct_per_year:.1f} %/yr): {five:.1f} % in 5 years."
        if v.years_to_threshold_own is not None:
            msg += f" 70 % in about {v.years_to_threshold_own:.0f} years."
        else:
            msg += " No measurable loss yet."
    else:
        yrs = years_to_threshold(v.soh_pct, v.fleet_rate)
        msg = (f"At the fleet pace the battery reaches 70 % in about {yrs:.0f} years; "
               f"the warranty covers {WARRANTY_YEARS}.") if yrs is not None else ""
    if msg:
        pdf.para(x + 5, yb, w - 10, msg, 6.8, color=SOFT)


def _fleet_card(pdf: _PassportPDF, x: float, y: float, w: float, h: float) -> None:
    v = pdf.view
    pdf.card(x, y, w, h)
    th = pdf.card_title(x + 5, y + 4.5, w - 10, "Compared with the fleet", "SoH loss per year")
    by = y + 4.5 + th + 2.5
    scale = max(4.0, (v.rate.pct_per_year or 0) * 1.2)
    bx, bw = x + 22, w - 42
    rows = []
    if v.rate.pct_per_year is not None:
        rows.append(("Your car", v.rate.pct_per_year, _rate_tone(v.rate.pct_per_year)))
    rows.append(("Fleet avg", v.fleet_rate, CYAN))
    for i, (label, val, color) in enumerate(rows):
        ry = by + i * 8
        pdf.text_at(x + 5, ry - 0.2, 17, label, 7.2, color=SOFT)
        pdf.bar(bx, ry + 0.4, bw, 3.6, val / scale * 100, color)
        pdf.text_at(bx + bw + 1.5, ry - 0.2, 18, f"{val:.1f} %/yr", 7.5, bold=True)
    yy = by + len(rows) * 8 + 1
    verdict = fleet_verdict(v.rate.pct_per_year, v.fleet_rate)
    yy += pdf.para(x + 5, yy, w - 10, verdict, 7.5, color=TEXT, bold=True) + 1
    if v.rate.pct_per_year is not None:
        yy += pdf.para(x + 5, yy, w - 10, f"Basis: {v.rate.detail}.", 6.8, color=MUTED) + 1
    if v.fleet_peer_count and v.fleet_peer_avg_soh is not None:
        pdf.para(x + 5, yy, w - 10,
                 f"Similar-age iVDrive cars ({v.fleet_peer_count}): {v.fleet_peer_avg_soh:.1f} % average SoH, "
                 f"yours {v.soh_pct:.1f} %.", 6.8, color=SOFT)


def _warranty_card(pdf: _PassportPDF, y: float, h: float) -> float:
    v = pdf.view
    wv = v.warranty
    pdf.card(M, y, CW, h)
    tone = {"within": GOOD, "outside": WARN}.get(wv.status, MUTED)
    th = pdf.card_title(M + 5, y + 4.5, CW - 10, "Battery warranty",
                        f"{WARRANTY_YEARS} years or {WARRANTY_KM:,} km, whichever comes first; capacity kept above "
                        f"{WARRANTY_SOH_PCT:.0f} %")
    pdf.pill(M + CW - 5 - pdf.get_string_width(wv.label) - 10, y + 4.2, wv.label, tone, size=6.3)
    cols = []
    if wv.years_elapsed is not None:
        cols.append(("Age", f"{wv.years_elapsed:.1f} of {WARRANTY_YEARS} years",
                     f"{wv.years_remaining:.1f} years left (from the model year)", wv.years_pct or 0, CYAN))
    if wv.km is not None:
        cols.append(("Distance", f"{wv.km:,.0f} of {WARRANTY_KM:,} km",
                     f"{wv.km_remaining:,.0f} km left", wv.km_pct or 0, CYAN))
    cols.append(("Capacity", f"{v.soh_pct:.1f} % (limit {WARRANTY_SOH_PCT:.0f} %)",
                 f"{wv.soh_margin_pts:.1f} points above the limit" if (wv.soh_margin_pts or 0) >= 0
                 else f"{abs(wv.soh_margin_pts or 0):.1f} points below the limit",
                 v.soh_pct, TONE[v.soh_tone]))
    n = len(cols)
    cw = (CW - 10 - GAP * (n - 1)) / n
    cy = y + 4.5 + th + 2
    for i, (label, value, sub, pct, color) in enumerate(cols):
        cx = M + 5 + i * (cw + GAP)
        pdf.text_at(cx, cy, cw, label.upper(), 6.2, bold=True, color=MUTED, spacing=0.3)
        pdf.text_at(cx, cy + 3.4, cw, value, 9, bold=True)
        if label == "Capacity":
            pdf.bar(cx, cy + 8.8, cw, 2.4, pct, color)
            mx = cx + cw * WARRANTY_SOH_PCT / 100
            pdf.set_draw_color(*BAD)
            pdf.set_line_width(0.4)
            pdf.line(mx, cy + 8.0, mx, cy + 12.0)
            pdf.set_line_width(0.2)
        else:
            pdf.bar(cx, cy + 8.8, cw, 2.4, pct, color)
        pdf.text_at(cx, cy + 12.4, cw, sub, 6.5, color=SOFT)
    return y + h + GAP


def _charging_card(pdf: _PassportPDF, y: float) -> float:
    v = pdf.view
    c = v.charging
    tips_w = 78.0
    tip_h = sum(pdf.para_height(tips_w - 8, t, 7.2) + 2.2 for t in v.tips)
    h = max(56.0, 4.5 + 9.5 + 4 + tip_h + 8)
    pdf.card(M, y, CW, h)
    th = pdf.card_title(M + 5, y + 4.5, CW - 10, "Charging profile", "Last 30 days")
    top = y + 4.5 + th + 2
    # gauge
    gx, gy, gr = M + 22, top + 17, 14.0
    pdf.half_gauge(gx, gy, gr, c.habit_score or 0, 3.6, _score_tone(c.habit_score))
    score = f"{c.habit_score:.1f}" if c.habit_score is not None else "n/a"
    pdf.text_at(gx - 14, gy - 9.0, 28, score, 15, bold=True, color=_score_tone(c.habit_score), align="C")
    pdf.text_at(gx - 14, gy - 2.4, 28, "of 10", 6.5, color=MUTED, align="C")
    pdf.text_at(gx - 18, gy + 3.2, 36, "HABIT SCORE", 6.2, bold=True, color=MUTED, align="C", spacing=0.4)
    pdf.para(M + 6, gy + 7.6, 33, "10 - 7 × DC share, minus 1 when most charges end above 90 %", 5.8, color=MUTED, lh=1.25)
    # middle: split + stats
    mx, mw = M + 46, 54.0
    if c.sessions:
        ac_pct = c.ac_sessions / c.sessions * 100
        pdf.text_at(mx, top, mw, f"AC {c.ac_sessions}", 7.5, bold=True, color=GREEN)
        pdf.text_at(mx, top, mw, f"DC {c.dc_sessions}", 7.5, bold=True, color=CYAN, align="R")
        pdf.set_fill_color(*CYAN)
        pdf.rect(mx, top + 4.5, mw, 3.4, style="F", round_corners=True, corner_radius=1.7)
        if ac_pct > 0:
            pdf.set_fill_color(*GREEN)
            pdf.rect(mx, top + 4.5, max(3.4, mw * ac_pct / 100), 3.4, style="F", round_corners=True, corner_radius=1.7)
        pdf.text_at(mx, top + 8.6, mw, f"{ac_pct:.0f} % AC · {100 - ac_pct:.0f} % DC by sessions", 6.5, color=MUTED)
    else:
        pdf.text_at(mx, top, mw, "No sessions recorded", 8, bold=True, color=SOFT)
    stats = [
        ("Sessions", f"{c.sessions}"),
        ("Energy added", fmt_kwh(c.total_kwh, 1)),
        ("Avg power", f"{c.avg_power_kw:.1f} kW" if c.avg_power_kw else "n/a"),
        ("AC / DC energy", "n/a" if c.total_kwh is None else
         f"{'-' if c.ac_kwh is None else f'{c.ac_kwh:,.0f}'} / {'-' if c.dc_kwh is None else f'{c.dc_kwh:,.0f}'} kWh"),
    ]
    if c.ac_avg_kw or c.dc_avg_kw:
        stats[2] = ("Avg power AC / DC",
                    f"{(f'{c.ac_avg_kw:.1f}' if c.ac_avg_kw else '-')} / {(f'{c.dc_avg_kw:.0f}' if c.dc_avg_kw else '-')} kW")
    sy = top + 14.5
    sw = mw / 2
    for i, (label, value) in enumerate(stats):
        sx = mx + (i % 2) * sw
        yy = sy + (i // 2) * 12
        pdf.text_at(sx, yy, sw - 1, label.upper(), 5.8, bold=True, color=MUTED, spacing=0.3)
        pdf.text_at(sx, yy + 3.0, sw - 1, value, 9, bold=True)
    # tips
    tx = M + CW - tips_w
    pdf.set_draw_color(*BORDER)
    pdf.line(tx - 3, top, tx - 3, y + h - 6)
    pdf.text_at(tx, top - 0.5, tips_w - 5, "TIPS FOR NEXT MONTH", 6.5, bold=True, color=CYAN, spacing=0.4)
    ty = top + 4.5
    for i, tip in enumerate(v.tips):
        pdf.set_fill_color(*CARD_HI)
        pdf.ellipse(tx, ty + 0.2, 4, 4, style="F")
        pdf.text_at(tx, ty + 0.55, 4, str(i + 1), 6.2, bold=True, color=GREEN, align="C")
        ty += pdf.para(tx + 6, ty, tips_w - 11, tip, 7.2, color=SOFT) + 2.2
    return y + h + GAP


def _usage_and_cells(pdf: _PassportPDF, y: float) -> float:
    v = pdf.view
    usage = []
    if v.odometer_km is not None:
        usage.append(("Odometer", fmt_km(v.odometer_km)))
    if v.km_last_30d is not None:
        usage.append(("Driven, 30 days", fmt_km(v.km_last_30d)))
    if v.consumption_kwh_100km is not None:
        usage.append(("Avg consumption", f"{v.consumption_kwh_100km:.1f} kWh/100 km"))
    if v.range_real_world_km:
        usage.append(("Real-world range", fmt_km(v.range_real_world_km)))
    if v.range_wltp_now_km:
        usage.append(("WLTP range now", f"{fmt_km(v.range_wltp_now_km)}"))
    if v.range_wltp_new_km and len(usage) < 6:
        usage.append(("WLTP when new", fmt_km(v.range_wltp_new_km)))
    side = None
    if v.cell_imbalance_mv is not None:
        mv = v.cell_imbalance_mv
        tone, word = ((GOOD, "Healthy") if mv < CELL_IMBALANCE_WATCH_MV else
                      (WARN, "Watch") if mv < CELL_IMBALANCE_WARN_MV else (BAD, "Warning"))
        side = ("Cell balance", f"{mv:.1f} mV", word, tone,
                f"Median spread between the highest and lowest cell voltage. Below {CELL_IMBALANCE_WATCH_MV:.0f} mV is "
                f"healthy; above {CELL_IMBALANCE_WARN_MV:.0f} mV deserves a dealer check.",
                min(100.0, mv / 40 * 100))
    elif v.range_retention_pct is not None:
        rp = v.range_retention_pct
        tone = GOOD if rp >= 90 else WARN if rp >= 70 else BAD
        side = ("Range retention", f"{rp:.1f} %", "Range vs new", tone,
                "Full-charge range estimate of the recent half of your data compared with the earlier half.", rp)
    if not usage and not side:
        return y
    h = 36.0
    if usage and side:
        uw = CW * 0.56
        sw = CW - uw - GAP
    else:
        uw = sw = CW
    if usage:
        pdf.card(M, y, uw, h)
        th = pdf.card_title(M + 5, y + 4.5, uw - 10, "Usage", "Odometer, last 30 days and range")
        cols = 3 if len(usage) > 4 or not side else 2
        cols = min(cols, len(usage)) if not side else cols
        colw = (uw - 10) / cols
        for i, (label, value) in enumerate(usage[:6]):
            ux = M + 5 + (i % cols) * colw
            uy = y + 4.5 + th + 1.5 + (i // cols) * 10.5
            pdf.text_at(ux, uy, colw - 2, label.upper(), 5.8, bold=True, color=MUTED, spacing=0.3)
            pdf.text_at(ux, uy + 3.0, colw - 2, value, 9.5, bold=True)
    if side:
        sx = M + (uw + GAP if usage else 0)
        title, value, word, tone, note, pct = side
        pdf.card(sx, y, sw, h)
        th = pdf.card_title(sx + 5, y + 4.5, sw - 10, title)
        pdf.text_at(sx + 5, y + 4.5 + th, sw - 10, value, 15, bold=True, color=tone)
        pdf.pill(sx + sw - 5 - pdf.get_string_width(word) - 8, y + 4.5 + th + 1, word.upper(), tone)
        pdf.bar(sx + 5, y + 4.5 + th + 8.5, sw - 10, 2.2, pct, tone)
        pdf.para(sx + 5, y + 4.5 + th + 12.5, sw - 10, note, 6.4, color=SOFT, lh=1.3)
    return y + h + GAP


def _taper_card(pdf: _PassportPDF, y: float) -> float:
    v = pdf.view
    if not v.taper_buckets:
        return y
    h = TAPER_CARD_H
    pdf.card(M, y, CW, h)
    th = pdf.card_title(M + 5, y + 4.5, CW - 10, "DC charging power by state of charge",
                        "Median power at each SoC band, earlier vs recent: a weaker battery tapers earlier")
    lx = M + CW - 52
    pdf.set_fill_color(*MUTED)
    pdf.rect(lx, y + 5.4, 3, 2.6, style="F")
    pdf.text_at(lx + 4, y + 5, 20, "Earlier", 6.8, color=SOFT)
    pdf.set_fill_color(*CYAN)
    pdf.rect(lx + 22, y + 5.4, 3, 2.6, style="F")
    pdf.text_at(lx + 26, y + 5, 20, "Recent", 6.8, color=SOFT)
    buckets = v.taper_buckets[:10]
    top = y + 4.5 + th + 1
    bottom = y + h - 7
    vmax = max(max(b["earlier"], b["recent"]) for b in buckets) or 1
    n = len(buckets)
    slot = (CW - 14) / n
    bw = min(6.0, slot * 0.32)
    for i, b in enumerate(buckets):
        cx = M + 7 + slot * i + slot / 2
        for j, (key, color) in enumerate((("earlier", MUTED), ("recent", CYAN))):
            val = b[key]
            bh = (bottom - top - 4) * val / vmax
            bx = cx - bw - 0.4 + j * (bw + 0.8)
            pdf.set_fill_color(*color)
            pdf.rect(bx, bottom - bh, bw, bh, style="F", round_corners=True, corner_radius=0.8)
        pdf.text_at(cx - slot / 2, bottom + 1, slot, f"{b['bucket']} %", 6.3, color=MUTED, align="C")
        pdf.text_at(cx - slot / 2, bottom - (bottom - top - 4) * max(b["earlier"], b["recent"]) / vmax - 3.6,
                    slot, f"{b['recent']:.0f} kW", 5.8, color=SOFT, align="C")
    return y + h + GAP


def _truncate(pdf: _PassportPDF, s: str, w: float, size: float) -> str:
    pdf.font(size)
    if pdf.get_string_width(pdf.clean(s)) <= w:
        return s
    while s and pdf.get_string_width(pdf.clean(s + "…")) > w:
        s = s[:-1]
    return s.rstrip(" ,;:") + "…"


def _methods_card_height(view: PassportView) -> float:
    n = max(1, len(view.methods)) + len(view.methods_without_result)
    return 4.5 + 9.5 + 6 + n * 5.8 + 4


def _methods_card(pdf: _PassportPDF, y: float) -> float:
    v = pdf.view
    line_h = 5.8
    h = _methods_card_height(v)
    pdf.card(M, y, CW, h)
    th = pdf.card_title(M + 5, y + 4.5, CW - 10, "How the SoH was measured",
                        "Each method on its own; the headline figure is their weighted median")
    cols = [("Method", 58, "L"), ("SoH", 24, "R"), ("Confidence", 28, "R"), ("Samples", 24, "R"), ("", 38, "R")]
    hy = y + 4.5 + th + 1
    cx = M + 5
    for name, w, al in cols:
        pdf.text_at(cx, hy, w, name.upper(), 6, bold=True, color=MUTED, align=al, spacing=0.3)
        cx += w
    ry = hy + 5
    if not v.methods:
        pdf.text_at(M + 5, ry, CW - 10, "Only the combined figure is stored for this month.", 7.5, color=SOFT)
        ry += line_h
    for i, r in enumerate(v.methods):
        if i % 2 == 0:
            pdf.set_fill_color(*CARD_HI)
            pdf.rect(M + 3, ry - 1, CW - 6, line_h, style="F", round_corners=True, corner_radius=1.2)
        cx = M + 5
        tone = {"high": GOOD, "medium": WARN}.get(r.confidence or "", BAD)
        vals = [(r.label, TEXT, False), (fmt_pct(r.soh_pct, 2), TEXT, True),
                ((r.confidence or "low").capitalize(), tone, True),
                (f"{r.sample_count:,}" if r.sample_count else "n/a", SOFT, False)]
        for (val, color, bold), (_, w, al) in zip(vals, cols):
            pdf.text_at(cx, ry, w, val, 7.5, bold=bold, color=color, align=al)
            cx += w
        pdf.bar(cx + 6, ry + 1.2, cols[-1][1] - 6, 1.8, max(0.0, min(100.0, ((r.soh_pct or 0.0) - 60.0) / 40.0 * 100)),
                CYAN)
        ry += line_h
    for r in v.methods_without_result:
        pdf.text_at(M + 5, ry, cols[0][1], r.label, 7.5, color=MUTED)
        note = "Collecting data" + (f": {r.reason}" if r.reason else "")
        rest = CW - 10 - cols[0][1]
        pdf.text_at(M + 5 + cols[0][1], ry, rest, _truncate(pdf, note, rest, 6.8), 6.8, color=MUTED)
        ry += line_h
    return y + h + GAP


def _anomalies_height(pdf: _PassportPDF, view: PassportView) -> float:
    if not view.anomalies:
        return 0.0
    w = CW - 16
    return 4.5 + 7 + sum(pdf.para_height(w, a, 7.2) + 1.6 for a in view.anomalies[:4]) + 3


def _anomalies_card(pdf: _PassportPDF, y: float) -> float:
    v = pdf.view
    if not v.anomalies:
        return y
    w = CW - 16
    h = _anomalies_height(pdf, v)
    pdf.card(M, y, CW, h)
    with pdf.local_context(fill_opacity=0.08):
        pdf.set_fill_color(*WARN)
        pdf.rect(M, y, CW, h, style="F", round_corners=True, corner_radius=3)
    pdf.set_fill_color(*WARN)
    pdf.rect(M + 5, y + 5.1, 1.0, 3.2, style="F")
    pdf.text_at(M + 7.6, y + 4.5, CW - 10, "ANOMALIES AND ALERTS", 7.5, bold=True, color=WARN, spacing=0.4)
    ty = y + 4.5 + 7
    for a in v.anomalies[:4]:
        pdf.set_fill_color(*WARN)
        pdf.ellipse(M + 7, ty + 1.3, 1.6, 1.6, style="F")
        ty += pdf.para(M + 11, ty, w, a, 7.2, color=TEXT) + 1.6
    return y + h + GAP


CARE_GUIDE = (
    ("Daily charge limit", "80 % for everyday driving; 100 % only right before a long trip, then drive soon."),
    ("Low charge", "Plug in before 20 % when you can. Parking for days below 10 % stresses the cells."),
    ("Fast charging", "Fine for trips. Precondition on the way in winter; frequent DC for daily use adds wear."),
    ("Heat and parking", "Shade in summer and a garage in winter help. For a long stay, park at 50 to 60 %."),
)


def _care_card_height() -> float:
    return 4.5 + 9.5 + 2 * 15 + 2


def _care_card(pdf: _PassportPDF, y: float) -> float:
    h = _care_card_height()
    pdf.card(M, y, CW, h)
    th = pdf.card_title(M + 5, y + 4.5, CW - 10, "Battery care at a glance", "What keeps the SoH line flat")
    colw = (CW - 10 - GAP) / 2
    for i, (title, body) in enumerate(CARE_GUIDE):
        cx = M + 5 + (i % 2) * (colw + GAP)
        cy = y + 4.5 + th + 1 + (i // 2) * 15
        pdf.set_fill_color(*GREEN)
        pdf.ellipse(cx, cy + 1.0, 1.8, 1.8, style="F")
        pdf.text_at(cx + 3.5, cy, colw - 4, title, 8, bold=True)
        pdf.para(cx + 3.5, cy + 4.2, colw - 5, body, 6.8, color=SOFT, lh=1.3)
    return y + h + GAP


HOW_WE_MEASURE = (
    "How we measure. The state of health (SoH) is the weighted median of up to six independent methods: "
    "charge-based capacity (charger energy integrated over each session, divided by the SoC added; weight 3), "
    "the DC charging taper (2), and cell imbalance, energy throughput, range drift and the similar-age fleet "
    "benchmark (1 each). Confidence comes from how many samples each method had. "
    f"Forecasts assume the fleet-typical {FLEET_DEGRADATION_PCT_PER_YEAR:.1f} % loss per year unless your own pace is "
    f"stated. Warranty figures assume {WARRANTY_YEARS} years / {WARRANTY_KM:,} km and {WARRANTY_SOH_PCT:.0f} % SoH, "
    "counted from 1 January of the model year; check your own warranty terms. These are estimates from "
    "telemetry, not a manufacturer diagnosis."
)


def _how_height(pdf: _PassportPDF) -> float:
    return pdf.para_height(CW - 10, HOW_WE_MEASURE, 6.6, lh=1.4) + 8


def _how_we_measure(pdf: _PassportPDF, y: float, bottom: float) -> float:
    h = _how_height(pdf)
    y = max(y, bottom - h)
    pdf.card(M, y, CW, h, fill=(15, 15, 20))
    pdf.para(M + 5, y + 4, CW - 10, HOW_WE_MEASURE, 6.6, color=MUTED, lh=1.4)
    return y + h + GAP


TAPER_CARD_H = 40.0


def render_passport_pdf(view: PassportView) -> bytes:
    """The Passport as an A4 PDF: page 1 condition and outlook, page 2 this month and the evidence."""
    return bytes(build_passport_pdf(view).output())


def build_passport_pdf(view: PassportView) -> _PassportPDF:
    """The laid-out document before serialisation (tests read its pages and drawn text)."""
    pdf = _PassportPDF(view)
    bottom = PAGE_H - 15.0

    pdf.add_page()
    _page_background(pdf)
    y = _brand(pdf, 11)
    y = _hero(pdf, y)
    y = _kpi_row(pdf, y)
    y = _history_card(pdf, y, h=66.0)
    half = (CW - GAP) / 2
    row_h = 56.0
    _forecast_card(pdf, M, y, half, row_h)
    _fleet_card(pdf, M + half + GAP, y, half, row_h)
    y += row_h + GAP
    _warranty_card(pdf, y, max(30.0, bottom - y))
    _footer(pdf)

    # Page 2 flows top-down; the optional cards are added only while they fit above the footnote,
    # so the report never spills onto a third page.
    pdf.add_page()
    _page_background(pdf)
    y = _brand(pdf, 11, small=True)
    y = _charging_card(pdf, y)
    y = _usage_and_cells(pdf, y)
    limit = bottom - _how_height(pdf) - GAP
    an_h = _anomalies_height(pdf, view)
    if an_h and y + an_h + GAP + _methods_card_height(view) <= limit:
        y = _anomalies_card(pdf, y)
    y = _methods_card(pdf, y)
    if view.taper_buckets and y + TAPER_CARD_H <= limit:
        y = _taper_card(pdf, y)
    if y + _care_card_height() <= limit:
        y = _care_card(pdf, y)
    _how_we_measure(pdf, y, bottom)
    _footer(pdf)
    return pdf


# ─── Animated SoH ring (email hero) ───────────────────────────────────────────

def _ring_frame(pct: float, label: float, size: int, scale: int, font_big, font_small) -> Image.Image:
    S = size * scale
    img = Image.new("RGB", (S, S), CARD)
    d = ImageDraw.Draw(img)
    pad = int(S * 0.09)
    width = int(S * 0.085)
    box = (pad, pad, S - pad, S - pad)
    d.arc(box, 0, 360, fill=TRACK, width=width)
    sweep = 360 * max(0.0, min(100.0, pct)) / 100
    steps = max(1, int(sweep / 3))
    for i in range(steps):
        a0 = -90 + sweep * i / steps
        a1 = -90 + sweep * (i + 1) / steps + 0.8
        d.arc(box, a0, min(a1, -90 + sweep), fill=_mix(GREEN, CYAN, i / max(1, steps - 1)), width=width)
    if sweep > 0:
        r = (S - 2 * pad) / 2 - width / 2
        c = S / 2
        for ang, col in ((-90, GREEN), (-90 + sweep, CYAN if sweep > 3 else GREEN)):
            ex, ey = c + r * math.cos(math.radians(ang)), c + r * math.sin(math.radians(ang))
            d.ellipse((ex - width / 2, ey - width / 2, ex + width / 2, ey + width / 2), fill=col)
    num = f"{label:.1f}"
    nb = d.textbbox((0, 0), num, font=font_big)
    pb = d.textbbox((0, 0), "%", font=font_small)
    total = (nb[2] - nb[0]) + (pb[2] - pb[0]) + S * 0.01
    x0 = (S - total) / 2
    y0 = S / 2 - (nb[3] - nb[1]) / 2 - nb[1] - S * 0.04
    d.text((x0 - nb[0], y0), num, font=font_big, fill=TEXT)
    d.text((x0 + (nb[2] - nb[0]) + S * 0.01 - pb[0], y0 + (nb[3] - nb[1]) * 0.08), "%", font=font_small, fill=SOFT)
    cap = "STATE OF HEALTH"
    cb = d.textbbox((0, 0), cap, font=font_small)
    cap_font = font_small.font_variant(size=int(S * 0.052)) if hasattr(font_small, "font_variant") else font_small
    cb = d.textbbox((0, 0), cap, font=cap_font)
    d.text(((S - (cb[2] - cb[0])) / 2 - cb[0], S / 2 + S * 0.10), cap, font=cap_font, fill=MUTED)
    return img.resize((size, size), Image.LANCZOS)


def render_soh_ring_gif(soh: float, size: int = 280, frames: int = 16) -> bytes:
    """An animated GIF of the SoH ring filling up to its value, played once.

    The first frame is the finished ring (Outlook for Windows shows only the first frame), then the ring
    fills from empty with an ease-out and stops on the finished ring again.
    """
    scale = 2
    S = size * scale
    try:
        big = ImageFont.truetype(str(FONT_BOLD), int(S * 0.2))
        small = ImageFont.truetype(str(FONT_BOLD), int(S * 0.09))
    except OSError:                                               # pragma: no cover
        big = small = ImageFont.load_default()
    final = _ring_frame(soh, soh, size, scale, big, small)
    images = [final]
    durations = [700]
    for i in range(1, frames + 1):
        t = i / frames
        eased = 1 - (1 - t) ** 3
        images.append(_ring_frame(soh * eased, soh * eased, size, scale, big, small))
        durations.append(45)
    images.append(final)
    durations.append(5000)
    palette_src = final.quantize(colors=128, method=Image.Quantize.MEDIANCUT)
    pal_frames = [im.quantize(palette=palette_src, dither=Image.Dither.NONE) for im in images]
    buf = io.BytesIO()
    pal_frames[0].save(buf, format="GIF", save_all=True, append_images=pal_frames[1:], duration=durations,
                       optimize=False, disposal=1)
    return buf.getvalue()


# ─── HTML email ───────────────────────────────────────────────────────────────

SOH_RING_CID = "soh-ring@ivdrive"

_E = {
    "bg": "#0a0a0f", "card": _hex(CARD), "card_hi": _hex(CARD_HI), "border": _hex(BORDER), "track": _hex(TRACK),
    "text": _hex(TEXT), "soft": _hex(SOFT), "muted": "#8a90a0", "green": _hex(GREEN), "cyan": _hex(CYAN),
    "good": _hex(GOOD), "warn": _hex(WARN), "bad": _hex(BAD),
}
_FONT = "-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif"
_NUM = "font-variant-numeric:tabular-nums;"

_EMAIL_CSS = """
:root { color-scheme: dark light; supported-color-schemes: dark light; }
@keyframes ivFadeUp { from { opacity: 0; transform: translateY(10px); } to { opacity: 1; transform: none; } }
@keyframes ivGrow { from { transform: scaleX(0); } to { transform: scaleX(1); } }
@keyframes ivRise { from { transform: scaleY(0); } to { transform: scaleY(1); } }
@keyframes ivGlow { 0%, 100% { box-shadow: 0 0 0 0 rgba(0,230,118,0); } 50% { box-shadow: 0 0 22px 2px rgba(0,230,118,.35); } }
.iv-card { animation: ivFadeUp .7s cubic-bezier(.2,.8,.2,1) both; }
.iv-d1 { animation-delay: .08s; } .iv-d2 { animation-delay: .16s; } .iv-d3 { animation-delay: .24s; }
.iv-d4 { animation-delay: .32s; } .iv-d5 { animation-delay: .40s; } .iv-d6 { animation-delay: .48s; }
.iv-fill { transform-origin: left center; animation: ivGrow 1.4s cubic-bezier(.2,.8,.2,1) .3s both; }
.iv-col { transform-origin: center bottom; animation: ivRise 1s cubic-bezier(.2,.8,.2,1) .3s both; }
.iv-cta { animation: ivGlow 2.6s ease-in-out 1.2s 2; }
@media (prefers-reduced-motion: reduce) {
  .iv-card, .iv-fill, .iv-col, .iv-cta { animation: none !important; transform: none !important; opacity: 1 !important; }
}
@media screen and (max-width: 520px) {
  .iv-wrap { padding: 12px 8px !important; }
  .iv-pad { padding-left: 18px !important; padding-right: 18px !important; }
  .iv-stack { display: block !important; width: 100% !important; box-sizing: border-box; }
  .iv-hero-ring { text-align: center !important; padding-bottom: 6px !important; }
  .iv-hero-text { text-align: center !important; }
  .iv-big { font-size: 40px !important; line-height: 46px !important; }
  .iv-ring-dup { display: none !important; }
  .iv-kpi-v { font-size: 19px !important; line-height: 24px !important; }
  .iv-q { display: inline-block !important; width: 50% !important; box-sizing: border-box; }
}
"""


def _e(s: Any) -> str:
    return html.escape(str(s), quote=True)


def _email_bar(pct: float, color: str, height: int = 8) -> str:
    """A progress bar that is right with or without CSS: the cell widths carry the value, the inner div animates."""
    pct = max(0.0, min(100.0, pct))
    filled = max(1, round(pct))
    rest = 100 - filled
    rest_td = (f'<td width="{rest}%" style="background:{_E["track"]};font-size:0;line-height:0;">&nbsp;</td>'
               if rest > 0 else "")
    return (
        f'<table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" '
        f'style="border-collapse:separate;border-radius:{height}px;overflow:hidden;background:{_E["track"]};">'
        f'<tr><td width="{filled}%" height="{height}" bgcolor="{color}" style="background:{color};font-size:0;line-height:0;">'
        f'<div class="iv-fill" style="height:{height}px;background:{color};font-size:0;line-height:0;">&nbsp;</div></td>'
        f'{rest_td}</tr></table>'
    )


def _email_card(inner: str, delay: int = 0, pad: str = "18px 20px") -> str:
    return (
        f'<table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" '
        f'class="iv-card iv-d{delay}" style="background:{_E["card"]};border:1px solid {_E["border"]};border-radius:14px;">'
        f'<tr><td style="padding:{pad};">{inner}</td></tr></table>'
    )


def _email_label(s: str, color: str | None = None) -> str:
    return (f'<div style="font-size:11px;line-height:14px;font-weight:700;letter-spacing:1.2px;text-transform:uppercase;'
            f'color:{color or _E["muted"]};">{_e(s)}</div>')


def _email_history(view: PassportView) -> str:
    hist = view.history
    if len(hist) < 2:
        month = _month_label(hist[0]["month"]) if hist else view.report_month
        lo, hi = FLEET_BAND_PCT_PER_YEAR
        return (
            _email_label("SoH history")
            + f'<div style="font-size:16px;line-height:22px;font-weight:700;color:{_E["text"]};margin-top:8px;">'
              f'First measurement · {_e(month)}</div>'
            + f'<div style="font-size:13px;line-height:20px;color:{_E["soft"]};margin-top:4px;">'
              f'Your trend line starts next month. A typical battery loses {lo:.1f} to {hi:.1f} % per year '
              f'(fleet average {FLEET_DEGRADATION_PCT_PER_YEAR:.1f} %), so in 12 months expect about '
              f'<strong style="color:{_E["text"]};{_NUM}">{view.soh_pct - hi:.1f}&ndash;{view.soh_pct - lo:.1f} %</strong>.</div>'
        )
    vals = [p["soh_pct"] for p in hist]
    lo_v, hi_v, _ = _nice_range(min(vals) - 0.5, max(vals) + 0.3)
    max_h = 84
    col_w = round(100 / len(hist), 2)
    cells = []
    for i, p in enumerate(hist):
        hpx = max(6, round((p["soh_pct"] - lo_v) / (hi_v - lo_v) * max_h))
        last = i == len(hist) - 1
        color = _E["green"] if last else _E["cyan"]
        top_label = (f'<div style="font-size:10px;line-height:12px;font-weight:700;color:{_E["text"]};{_NUM}'
                     f'padding-bottom:3px;white-space:nowrap;">{p["soh_pct"]:.1f}</div>') if (last or i == 0) else ""
        cells.append(
            f'<td width="{col_w}%" valign="bottom" align="center" '
            f'style="width:{col_w}%;padding:0 2px;height:{max_h + 16}px;">{top_label}'
            f'<div class="iv-col" style="height:{hpx}px;background:{color};border-radius:3px 3px 0 0;'
            f'opacity:{1 if last else 0.55};font-size:0;line-height:0;">&nbsp;</div></td>'
        )
    labels = "".join(
        f'<td width="{col_w}%" align="center" style="width:{col_w}%;font-size:10px;line-height:12px;'
        f'color:{_E["muted"]};padding-top:4px;white-space:nowrap;">'
        f'{_e(_month_label(p["month"]).split()[0][:3]) if (i in (0, len(hist) - 1) or len(hist) <= 6) else "&nbsp;"}</td>'
        for i, p in enumerate(hist)
    )
    c = view.change
    return (
        _email_label("SoH history, last 12 months")
        + f'<div style="font-size:13px;line-height:20px;color:{_E["soft"]};margin:4px 0 10px;">'
          f'<strong style="color:{_E["text"]};{_NUM}">{_e(c.label)}</strong> {_e(c.detail)} · axis {lo_v:.0f}&ndash;{hi_v:.0f} %</div>'
        + f'<table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" '
          f'style="table-layout:fixed;border-bottom:1px solid {_E["border"]};"><tr>{"".join(cells)}</tr></table>'
        + f'<table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" '
          f'style="table-layout:fixed;"><tr>{labels}</tr></table>'
    )


def render_passport_email(view: PassportView, *, with_ring_gif: bool = True) -> tuple[str, str]:
    """(subject, html). With `with_ring_gif`, the hero shows `cid:soh-ring@ivdrive` (attach `render_soh_ring_gif`)."""
    subject = passport_subject(view)
    tone_hex = {"good": _E["good"], "warn": _E["warn"], "bad": _E["bad"]}[view.soh_tone]
    conf_hex = {"high": _E["good"], "medium": _E["warn"]}.get(view.confidence, _E["bad"])
    soh_txt = f"{view.soh_pct:.1f}"

    # hero
    if with_ring_gif:
        ring = (f'<img src="cid:{SOH_RING_CID}" width="140" height="140" alt="State of health {soh_txt} %" '
                f'style="display:block;width:140px;height:140px;border:0;outline:none;margin:0 auto;'
                f'font-size:22px;line-height:28px;font-weight:700;color:{_E["green"]};background:{_E["card"]};">')
    else:
        ring = (f'<div style="width:132px;height:132px;border-radius:66px;border:9px solid {_E["green"]};'
                f'box-sizing:border-box;margin:0 auto;text-align:center;">'
                f'<div style="padding-top:38px;font-size:26px;line-height:30px;font-weight:800;color:{_E["text"]};{_NUM}">'
                f'{soh_txt}<span style="font-size:14px;color:{_E["soft"]};">%</span></div>'
                f'<div style="font-size:8px;letter-spacing:1px;color:{_E["muted"]};">STATE OF HEALTH</div></div>')
    cap = ""
    if view.estimated_kwh:
        of = f" of {view.factory_kwh:.1f} kWh factory" if view.factory_kwh else ""
        cap = (f'<div style="font-size:13px;line-height:20px;color:{_E["soft"]};margin-top:10px;{_NUM}">'
               f'<strong style="color:{_E["text"]};">{view.estimated_kwh:.1f} kWh</strong> usable{_e(of)}</div>')
        if view.factory_kwh:
            cap += f'<div style="margin-top:6px;">{_email_bar(view.estimated_kwh / view.factory_kwh * 100, _E["green"])}</div>'
    change_line = (f'{_e(view.change.label)} &middot; {_e(view.change.detail)}')
    hero = _email_card(
        f'<table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0"><tr>'
        f'<td class="iv-stack iv-hero-ring" width="160" valign="middle" style="width:160px;padding-right:14px;">{ring}</td>'
        f'<td class="iv-stack iv-hero-text" valign="middle">'
        + _email_label("State of health")
        + f'<div class="iv-big{" iv-ring-dup" if with_ring_gif else ""}" style="font-size:48px;line-height:54px;font-weight:800;color:{_E["text"]};{_NUM}margin-top:2px;">'
          f'{soh_txt}<span style="font-size:24px;color:{_E["soft"]};"> %</span></div>'
        + f'<div style="font-size:16px;line-height:22px;font-weight:700;color:{tone_hex};">{_e(view.soh_status)}</div>'
        + f'<div style="font-size:12px;line-height:18px;color:{_E["muted"]};margin-top:2px;">{change_line}</div>'
        + cap
        + '</td></tr></table>'
        + f'<div style="margin-top:14px;padding-top:12px;border-top:1px solid {_E["border"]};font-size:12px;line-height:18px;color:{_E["soft"]};">'
          f'<span style="display:inline-block;padding:2px 8px;border-radius:10px;background:{_E["card_hi"]};color:{conf_hex};'
          f'font-weight:700;font-size:10px;letter-spacing:1px;">{_e(view.confidence.upper())} CONFIDENCE</span> '
          f'{_e(view.confidence_text)}</div>',
        delay=1, pad="20px 22px",
    )

    # KPI cards (2 x 2)
    kpis = _kpi_cards(view)
    kpi_cells = []
    for i, (label, value, sub, color) in enumerate(kpis):
        kpi_cells.append(
            '<td width="50%" valign="top" style="padding:6px;">'
            + _email_card(
                _email_label(label)
                + f'<div class="iv-kpi-v" style="font-size:24px;line-height:30px;font-weight:800;color:{_hex(color)};{_NUM}margin-top:4px;">{_e(value)}</div>'
                + f'<div style="font-size:12px;line-height:16px;color:{_E["soft"]};margin-top:2px;">{_e(sub)}</div>',
                delay=min(6, 2 + i), pad="14px 16px")
            + '</td>'
        )
    if len(kpi_cells) % 2:
        # an odd card spans the row instead of leaving an empty half
        last = kpi_cells.pop().replace('width="50%"', 'width="100%" colspan="2"', 1)
        kpi_cells.append(last)
    kpi_rows = "".join(f'<tr>{"".join(kpi_cells[i:i + 2])}</tr>' for i in range(0, len(kpi_cells), 2))
    kpi_html = (f'<table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" '
                f'style="table-layout:fixed;">{kpi_rows}</table>'
                if kpi_cells else "")

    # forecast
    fc = " &nbsp;·&nbsp; ".join(
        f'{p.years} yr{"s" if p.years > 1 else ""}: <strong style="color:{_E["text"]};{_NUM}">{p.soh_pct:.1f} %</strong>'
        for p in view.forecast_fleet)
    own = ""
    if view.rate.pct_per_year is not None:
        own = (f'<div style="font-size:12px;line-height:18px;color:{_E["muted"]};margin-top:6px;">Your own pace: '
               f'{view.rate.pct_per_year:.1f} % per year ({_e(view.rate.detail)}), fleet ~{view.fleet_rate:.1f} %. '
               f'{_e(fleet_verdict(view.rate.pct_per_year, view.fleet_rate))}</div>')
    forecast = _email_card(
        _email_label("Forecast at the fleet pace")
        + f'<div style="font-size:14px;line-height:22px;color:{_E["soft"]};margin-top:6px;">{fc}</div>'
        + f'<div style="font-size:12px;line-height:18px;color:{_E["muted"]};margin-top:6px;">Warranty threshold '
          f'{WARRANTY_SOH_PCT:.0f} % within {WARRANTY_YEARS} years / {WARRANTY_KM:,} km.</div>'
        + own,
        delay=4)

    # charging
    c = view.charging
    if c.sessions:
        ac_pct = c.ac_sessions / c.sessions * 100
        split = (
            f'<table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="margin-top:10px;"><tr>'
            f'<td style="font-size:12px;font-weight:700;color:{_E["green"]};{_NUM}">AC {c.ac_sessions}</td>'
            f'<td align="right" style="font-size:12px;font-weight:700;color:{_E["cyan"]};{_NUM}">DC {c.dc_sessions}</td></tr></table>'
            + f'<div style="margin-top:4px;">{_email_bar(ac_pct, _E["green"], 10).replace(_E["track"], _E["cyan"])}</div>'
        )
    else:
        split = f'<div style="font-size:13px;color:{_E["soft"]};margin-top:8px;">No charging sessions in the last 30 days.</div>'
    stats = [("Sessions", f"{c.sessions}"), ("Energy", fmt_kwh(c.total_kwh, 1)),
             ("Avg power", f"{c.avg_power_kw:.1f} kW" if c.avg_power_kw else "n/a"),
             ("Habit score", f"{c.habit_score:.1f}/10" if c.habit_score is not None else "n/a")]
    stat_cells = "".join(
        f'<td class="iv-q" width="25%" valign="top" style="padding-top:12px;">{_email_label(lab)}'
        f'<div style="font-size:16px;line-height:22px;font-weight:700;color:{_E["text"]};{_NUM}">{_e(val)}</div></td>'
        for lab, val in stats)
    tips = "".join(
        f'<tr><td valign="top" width="24" style="padding:6px 0;"><div style="width:20px;height:20px;border-radius:10px;'
        f'background:{_E["card_hi"]};color:{_E["green"]};font-size:11px;line-height:20px;font-weight:700;text-align:center;">{i + 1}</div></td>'
        f'<td valign="top" style="padding:6px 0 6px 8px;font-size:13px;line-height:19px;color:{_E["soft"]};">{_e(t)}</td></tr>'
        for i, t in enumerate(view.tips))
    charging = _email_card(
        _email_label("Charging, last 30 days")
        + split
        + f'<table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0"><tr>{stat_cells}</tr></table>'
        + f'<div style="margin-top:14px;">{_email_label("Tips for next month", _E["cyan"])}</div>'
        + f'<table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="margin-top:4px;">{tips}</table>',
        delay=5)

    alerts = ""
    if view.anomalies:
        items = "".join(f'<li style="margin:4px 0;">{_e(a)}</li>' for a in view.anomalies[:5])
        alerts = (f'<tr><td class="iv-pad" style="padding:6px 24px;">'
                  f'<table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" class="iv-card iv-d5" '
                  f'style="background:#1d1608;border:1px solid #5c430e;border-radius:14px;"><tr><td style="padding:14px 18px;">'
                  f'{_email_label("Anomalies and alerts", _E["warn"])}'
                  f'<ul style="margin:6px 0 0;padding-left:18px;font-size:13px;line-height:19px;color:{_E["text"]};">{items}</ul>'
                  f'</td></tr></table></td></tr>')

    if view.app_url:
        cta = (
            f'<table role="presentation" cellspacing="0" cellpadding="0" border="0" align="center"><tr>'
            f'<td class="iv-cta" bgcolor="{_E["green"]}" style="border-radius:10px;background:{_E["green"]};'
            f'background-image:linear-gradient(135deg,{_E["green"]},{_E["cyan"]});">'
            f'<a href="{_e(view.app_url)}" target="_blank" style="display:inline-block;padding:14px 28px;font-family:{_FONT};'
            f'font-size:15px;line-height:18px;font-weight:700;color:#06130c;text-decoration:none;border-radius:10px;">'
            f'View full report in iVDrive &rarr;</a></td></tr></table>'
        )
    else:
        cta = (f'<div style="font-size:13px;line-height:20px;color:{_E["soft"]};text-align:center;">'
               f'Open iVDrive &rarr; Statistics &rarr; Battery for the full report.</div>')

    preheader = (f"{view.vehicle_name}: {soh_txt} % state of health, {view.soh_status.lower()}. "
                 f"{view.change.label}; charging tips inside.")
    rows = [
        f'<tr><td class="iv-pad" style="padding:26px 24px 10px;">'
        f'<table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0"><tr>'
        f'<td valign="middle" style="font-size:24px;line-height:28px;font-weight:800;letter-spacing:-0.5px;">'
        f'<span style="color:{_E["green"]};">iV</span><span style="color:{_E["text"]};">Drive</span></td>'
        f'<td align="right" valign="middle" style="font-size:11px;line-height:15px;color:{_E["muted"]};">'
        f'<span style="color:{_E["cyan"]};font-weight:700;letter-spacing:1.5px;">BATTERY PASSPORT</span><br>'
        f'{_e(view.report_month)} &middot; <span style="color:{_E["text"]};font-weight:700;">{_e(view.vehicle_name)}</span></td>'
        f'</tr></table>'
        f'<div style="height:3px;line-height:3px;font-size:0;margin-top:14px;border-radius:2px;background:{_E["green"]};'
        f'background-image:linear-gradient(90deg,{_E["green"]},{_E["cyan"]} 60%,{_E["border"]});">&nbsp;</div></td></tr>',
        f'<tr><td class="iv-pad" style="padding:10px 24px 6px;">{hero}</td></tr>',
        f'<tr><td class="iv-pad" style="padding:0 18px;">{kpi_html}</td></tr>' if kpi_html else "",
        f'<tr><td class="iv-pad" style="padding:6px 24px;">{_email_card(_email_history(view), delay=3)}</td></tr>',
        f'<tr><td class="iv-pad" style="padding:6px 24px;">{forecast}</td></tr>',
        f'<tr><td class="iv-pad" style="padding:6px 24px;">{charging}</td></tr>',
        alerts,
        f'<tr><td class="iv-pad" style="padding:18px 24px 8px;">{cta}</td></tr>',
        '<tr><td class="iv-pad" style="padding:0 24px;">{{DOWNLOAD_BLOCK}}</td></tr>',
        f'<tr><td class="iv-pad" style="padding:18px 24px 28px;font-size:11px;line-height:17px;color:{_E["muted"]};">'
        f'The full two-page Battery Passport is attached as a PDF: history chart, forecast, warranty, charging profile '
        f'and how each method measured your battery.<br><br>'
        f'SoH is the weighted median of up to six independent methods; forecasts use the fleet-typical '
        f'{FLEET_DEGRADATION_PCT_PER_YEAR:.1f} % per year. Estimates from telemetry, not a manufacturer diagnosis.<br>'
        f'Generated {_e(view.generated_on)} by iVDrive.</td></tr>',
    ]
    body = f'''<!DOCTYPE html>
<html lang="en" xmlns="http://www.w3.org/1999/xhtml">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<meta name="color-scheme" content="dark light">
<meta name="supported-color-schemes" content="dark light">
<title>{_e(subject)}</title>
<style>{_EMAIL_CSS}</style>
</head>
<body style="margin:0;padding:0;background:{_E["bg"]};-webkit-text-size-adjust:100%;">
<div style="display:none;max-height:0;overflow:hidden;opacity:0;color:transparent;">{_e(preheader)}</div>
<table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" bgcolor="{_E["bg"]}" style="background:{_E["bg"]};">
<tr><td align="center" class="iv-wrap" style="padding:24px 12px;">
<table role="presentation" width="600" cellspacing="0" cellpadding="0" border="0" bgcolor="{_E["bg"]}"
  style="width:100%;max-width:600px;background:{_E["bg"]};font-family:{_FONT};color:{_E["text"]};">
{"".join(r for r in rows if r)}
</table>
</td></tr>
</table>
</body>
</html>'''
    return subject, body


__all__ = [
    "PassportView",
    "build_passport_view",
    "render_passport_pdf",
    "render_passport_email",
    "render_soh_ring_gif",
    "passport_subject",
    "soh_change",
    "degradation_rate",
    "forecast_soh",
    "years_to_threshold",
    "warranty_progress",
    "charging_profile",
    "charging_tips",
    "habit_score",
    "method_rows",
    "deep_link",
    "report_month",
    "SOH_RING_CID",
]
