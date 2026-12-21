"""Battery Passport content: the pure numbers, the PDF and the email (no database).

All data is synthetic: an invented vehicle, no VIN, no real owner, odometer or e-mail.
"""
from __future__ import annotations

import io
import re
from datetime import datetime, timezone
from email import message_from_bytes

import pytest
from PIL import Image

from app.services import battery_passport_report as r
from app.services.battery_passport import _html_part

NOW = datetime(2026, 12, 21, 9, 0, tzinfo=timezone.utc)
VID = "00000000-0000-4000-8000-0000000000aa"


def _months_back(n: int) -> list[str]:
    out, y, m = [], 2026, 12
    for _ in range(n):
        out.append(f"{y}-{m:02d}")
        m -= 1
        if m == 0:
            y, m = y - 1, 12
    return list(reversed(out))


def _data(months: int, *, rich: bool = True, name: str = "Test Škoda Ė") -> dict:
    trend = [{"month": mm, "soh_pct": round(97.6 - 0.15 * i, 2), "sample_count": 30}
             for i, mm in enumerate(_months_back(months))]
    if months == 1:
        trend[0]["soh_pct"] = 95.5
    methods = [
        {"method": "tesla_capacity", "soh_pct": 95.2, "confidence": "medium", "sample_count": 14},
        {"method": "throughput", "soh_pct": 96.8, "confidence": "low", "sample_count": 12},
        {"method": "range_drift_over_time", "soh_pct": None, "confidence": "low", "sample_count": 0,
         "inputs": {"reason": "need >= 10 range samples"}},
    ]
    if rich:
        methods += [
            {"method": "cell_imbalance", "soh_pct": 96.0, "confidence": "high", "sample_count": 2400,
             "extra": {"median_imbalance_mv": 11.4}},
            {"method": "fleet_benchmark", "soh_pct": 95.5, "confidence": "medium", "sample_count": 3,
             "extra": {"peer_count": 3, "similar_age_avg_soh": 94.7}},
            {"method": "charging_curve_taper", "soh_pct": 96.1, "confidence": "medium", "sample_count": 33,
             "extra": {"bucket_changes_pct": {"20-30": {"earlier_median_kw": 102, "recent_median_kw": 100},
                                              "10-20": {"earlier_median_kw": 98, "recent_median_kw": 96}}}},
        ]
    sessions = [{"charging_type": "DC", "energy_kwh": 32, "hours": 0.5, "start_level": 30, "end_level": 92}
                for _ in range(9)]
    sessions.append({"charging_type": "AC", "energy_kwh": 28, "hours": 4.0, "start_level": 40, "end_level": 80})
    return {
        "meta": {"vehicle_id": VID, "vehicle_name": name, "manufacturer": "Skoda", "model": "Enyaq",
                 "model_year": "2024", "battery_capacity_kwh": 58.0, "wltp_range_km": 400},
        "latest": {"soh_pct": trend[-1]["soh_pct"], "estimated_kwh": None, "confidence": "medium",
                   "sample_count": 400},
        "trend": trend,
        "methods": methods,
        "charging_sessions": sessions,
        "odo_km": 40000.0,
        "usage": {"km_last_30d": 1200.0, "consumption_kwh_100km": 17.0},
        "anomalies": ["Synthetic anomaly for the test"] if rich else [],
        "alerts": [],
        "bms_soh_pct": None,
    }


def _view(months: int, **kw) -> r.PassportView:
    return r.build_passport_view(_data(months, **kw), now=NOW, app_base_url="https://app.example.test/")


# ─── pure helpers ─────────────────────────────────────────────────────────────

def test_one_month_is_a_first_measurement_not_a_zero_change():
    c = r.soh_change([{"month": "2026-12", "soh_pct": 95.5}])
    assert c.first_measurement and c.delta_pts is None
    assert c.label == "First measurement" and "next month" in c.detail
    assert "0.00" not in c.label


def test_change_spans_oldest_to_newest_month():
    c = r.soh_change([{"month": "2026-01", "soh_pct": 97.0}, {"month": "2026-12", "soh_pct": 95.5}])
    assert not c.first_measurement and c.delta_pts == pytest.approx(-1.5) and c.months == 11
    assert c.label == "-1.5 pts" and "11 months" in c.detail


def test_degradation_rate_uses_the_trend_when_history_is_long_enough():
    hist = [{"month": m, "soh_pct": 98.0 - 0.15 * i} for i, m in enumerate(_months_back(12))]
    rate = r.degradation_rate(hist, 96.35, 2024, NOW)
    assert rate.basis == "trend" and rate.pct_per_year == pytest.approx(1.8)


def test_degradation_rate_falls_back_to_the_lifetime_average_then_unknown():
    hist = [{"month": "2026-11", "soh_pct": 96.0}, {"month": "2026-12", "soh_pct": 95.9}]
    rate = r.degradation_rate(hist, 95.0, 2024, NOW)          # 2 months is too short for a trend
    age = r.vehicle_age_years(2024, NOW)
    assert rate.basis == "lifetime" and rate.pct_per_year == pytest.approx(5.0 / age)
    unknown = r.degradation_rate(hist, 95.0, None, NOW)
    assert unknown.basis == "unknown" and unknown.pct_per_year is None


def test_forecast_and_years_to_threshold():
    pts = r.forecast_soh(95.0, 1.8)
    assert [(p.years, round(p.soh_pct, 2)) for p in pts] == [(1, 93.2), (3, 89.6), (5, 86.0)]
    assert r.forecast_soh(3.0, 1.8)[-1].soh_pct == 0.0                 # never below zero
    assert r.years_to_threshold(95.0, 2.5) == pytest.approx(10.0)
    assert r.years_to_threshold(95.0, 0.0) is None and r.years_to_threshold(95.0, None) is None


def test_warranty_progress_within_outside_and_unknown():
    w = r.warranty_progress(2024, 40_000, 95.0, NOW)
    assert w.status == "within" and w.km_remaining == 120_000 and w.km_pct == pytest.approx(25.0)
    assert w.years_remaining == pytest.approx(8 - r.vehicle_age_years(2024, NOW))
    assert w.soh_margin_pts == pytest.approx(25.0)
    assert r.warranty_progress(2024, 170_000, 95.0, NOW).status == "outside"
    assert r.warranty_progress(2017, 10_000, 95.0, NOW).status == "outside"
    unknown = r.warranty_progress(None, None, 95.0, NOW)
    assert unknown.status == "unknown" and not unknown.known


def test_a_battery_below_the_threshold_is_not_told_it_reaches_70_in_0_years():
    """Review of #293: the clamp to 0 printed "70 % in about 0 years" for a battery already below 70 %."""
    assert r.years_to_threshold(68.0, 2.0) is None and r.years_to_threshold(70.0, 2.0) is None
    data = _data(12)
    for row in data["trend"]:
        row["soh_pct"] -= 30.0
    data["latest"]["soh_pct"] = data["trend"][-1]["soh_pct"]
    view = r.build_passport_view(data, now=NOW)
    assert view.soh_pct < 70 and view.years_to_threshold_own is None
    drawn = "\n".join(r.build_passport_pdf(view).drawn_text)
    assert "in about 0 years" not in drawn and "already at or below the 70 % warranty threshold" in drawn


def test_warranty_claims_only_the_limit_that_is_known():
    """Review of #293: with no model year, a car under 160,000 km was told it is inside the 8-year window."""
    km_only = r.warranty_progress(None, 90_000, 95.0, NOW)
    assert km_only.status == "within" and "8-year" not in km_only.label and "model year" in km_only.label
    age_only = r.warranty_progress(2024, None, 95.0, NOW)
    assert age_only.status == "within" and "160,000" not in age_only.label and "km unknown" in age_only.label
    both = r.warranty_progress(2024, 40_000, 95.0, NOW)
    assert both.label == "Within the 8-year / 160,000 km window"


def test_charging_profile_score_and_tips_for_heavy_dc():
    p = r.charging_profile(_data(1)["charging_sessions"])
    assert (p.sessions, p.dc_sessions, p.ac_sessions) == (10, 9, 1)
    assert p.dc_kwh == 288 and p.ac_kwh == 28
    assert p.avg_power_kw == pytest.approx(316 / 8.5)
    assert p.high_soc_sessions == 9 and p.dc_share_pct == pytest.approx(90.0)
    assert p.habit_score == pytest.approx(10 - 7 * 0.9 - 1)            # most sessions end at >= 90 %
    tips = r.charging_tips(p)
    assert 2 <= len(tips) <= 3
    assert tips[0].startswith("9 of 10 sessions were DC") and "80 %" in tips[1]


def test_charging_tips_without_sessions_and_for_gentle_charging():
    assert "No charging sessions" in r.charging_tips(r.charging_profile([]))[0]
    gentle = r.charging_profile([{"charging_type": "AC", "energy_kwh": 20, "hours": 3, "start_level": 40,
                                  "end_level": 80}] * 4)
    assert gentle.habit_score == 10.0
    tips = r.charging_tips(gentle)
    assert len(tips) == 2 and "gentle" in tips[0]


def test_sessions_without_an_energy_reading_are_unknown_not_zero_kwh():
    """Review of #293: a NULL energy_kwh was summed as 0 and printed as "0.0 kWh"."""
    unknown = r.charging_profile([{"charging_type": "AC", "energy_kwh": None, "hours": 5}] * 3)
    assert unknown.sessions == 3 and unknown.ac_kwh is None and unknown.dc_kwh is None
    assert unknown.total_kwh is None and unknown.avg_power_kw is None
    mixed = r.charging_profile([{"charging_type": "AC", "energy_kwh": None},
                                {"charging_type": "DC", "energy_kwh": 30.0, "hours": 0.5}])
    assert mixed.ac_kwh is None and mixed.dc_kwh == 30.0 and mixed.total_kwh == 30.0

    data = _data(1, rich=False)
    data["charging_sessions"] = [{"charging_type": "AC", "energy_kwh": None, "start_level": 40, "end_level": 80}]
    view = r.build_passport_view(data, now=NOW)
    drawn = r.build_passport_pdf(view).drawn_text
    energy = drawn[drawn.index("ENERGY ADDED") + 1]
    assert energy == "n/a" and "0.0 kWh" not in drawn
    _, body = r.render_passport_email(view)
    assert "0.0 kWh" not in body and re.search(r">Energy</div><div[^>]*>n/a<", body)


def test_the_view_refuses_a_missing_soh_instead_of_crashing_on_float():
    data = _data(1)
    data["latest"]["soh_pct"] = None
    with pytest.raises(ValueError, match="no combined SoH"):
        r.build_passport_view(data, now=NOW)


def test_method_rows_split_results_from_methods_still_collecting():
    rows, waiting = r.method_rows([
        {"method": "combined", "soh_pct": 95.0},
        {"method": "throughput", "soh_pct": 96.8, "confidence": "low", "sample_count": 12},
        {"method": "tesla_capacity", "soh_pct": 95.2, "confidence": "medium", "sample_count": 14},
        {"method": "cell_imbalance", "soh_pct": None, "inputs": {"reason": "no cell data"}},
    ])
    assert [x.key for x in rows] == ["tesla_capacity", "throughput"]
    assert [(x.label, x.reason) for x in waiting] == [("Cell imbalance", "no cell data")]


def test_report_month_and_deep_link():
    assert r.report_month(datetime(2027, 1, 1, 4, tzinfo=timezone.utc)) == "December 2026"
    assert r.report_month(NOW) == "December 2026"
    assert r.deep_link("https://app.example.test/", VID) == f"https://app.example.test/vehicles/{VID}/statistics/battery-soh"
    assert r.deep_link(None, VID) is None


def test_view_fills_capacity_ranges_and_subject():
    v = _view(12)
    assert v.estimated_kwh == pytest.approx(58.0 * v.soh_pct / 100)
    assert v.range_real_world_km == pytest.approx(v.estimated_kwh / 17.0 * 100)
    assert v.fleet_peer_count == 3 and v.cell_imbalance_mv == 11.4
    assert [b["bucket"] for b in v.taper_buckets] == ["10-20", "20-30"]
    assert r.passport_subject(v) == f"Battery health December 2026: {v.soh_pct:.1f} % · Test Škoda Ė"


# ─── PDF ──────────────────────────────────────────────────────────────────────

PAGE1_TITLES = ["BATTERY PASSPORT", "STATE OF HEALTH", "SOH HISTORY", "FORECAST", "COMPARED WITH THE FLEET",
                "BATTERY WARRANTY"]
PAGE2_TITLES = ["CHARGING PROFILE", "TIPS FOR NEXT MONTH", "USAGE", "HOW THE SOH WAS MEASURED"]


@pytest.mark.parametrize("months", [1, 12])
def test_pdf_builds_on_one_or_two_pages_with_every_section(months):
    view = _view(months, rich=months > 1)
    doc = r.build_passport_pdf(view)
    assert 1 <= doc.pages_count <= 2
    drawn = "\n".join(doc.drawn_text)
    for title in PAGE1_TITLES + PAGE2_TITLES:
        assert title in drawn, title
    assert any(t.startswith("How we measure.") for t in doc.drawn_text)
    assert "(R)" not in drawn and "®" not in drawn
    pdf = r.render_passport_pdf(view)
    assert pdf.startswith(b"%PDF")
    assert 1 <= len(re.findall(rb"/Type /Page\b(?!s)", pdf)) <= 2
    if months == 1:
        assert "First measurement" in drawn and "+0.00" not in drawn
    else:
        assert "First measurement" not in drawn and "CELL BALANCE" in drawn
        assert "ANOMALIES AND ALERTS" in drawn


def test_pdf_omits_sections_without_data_instead_of_dashes():
    data = _data(1, rich=False)
    data["usage"] = {}
    data["odo_km"] = None
    data["meta"]["wltp_range_km"] = None
    doc = r.build_passport_pdf(r.build_passport_view(data, now=NOW))
    drawn = "\n".join(doc.drawn_text)
    assert "CELL BALANCE" not in drawn and "ANOMALIES AND ALERTS" not in drawn and "USAGE" not in drawn
    assert "—" not in drawn
    assert doc.pages_count == 2


# ─── Email ────────────────────────────────────────────────────────────────────

def test_email_has_the_hero_the_button_and_the_no_animation_fallback():
    view = _view(12)
    subject, body = r.render_passport_email(view)
    assert subject == r.passport_subject(view)
    soh = f"{view.soh_pct:.1f}"
    # hero: the ring image with alt text, and the number as text for images-off clients
    assert f'src="cid:{r.SOH_RING_CID}"' in body and f'alt="State of health {soh} %"' in body
    assert f"{soh}<span" in body and "Excellent" in body
    # button to the vehicle's Battery page
    assert f'href="https://app.example.test/vehicles/{VID}/statistics/battery-soh"' in body
    assert "View full report in iVDrive" in body
    # animation is an enhancement: keyframes in <style>, switched off for reduced motion,
    # and every animated bar carries its final width inline
    assert "@keyframes ivGrow" in body and "prefers-reduced-motion: reduce" in body
    assert "animation: none !important" in body
    for m in re.finditer(r'<td width="(\d+)%" height="\d+" bgcolor="[^"]+"[^>]*><div class="iv-fill"', body):
        assert 1 <= int(m.group(1)) <= 100
    assert body.count('class="iv-fill"') >= 2
    assert "{{DOWNLOAD_BLOCK}}" in body                        # send_passport_email fills or strips it


def test_email_first_measurement_without_app_url_or_gif():
    view = r.build_passport_view(_data(1, rich=False), now=NOW, app_base_url=None)
    _, body = r.render_passport_email(view, with_ring_gif=False)
    assert "cid:" not in body and "First measurement · Dec 2026" in body
    assert "href=" not in body and "Open iVDrive" in body
    assert "+0.00" not in body


def test_email_escapes_the_vehicle_name():
    _, body = r.render_passport_email(_view(1, rich=False, name='<script>alert("x")</script>'))
    assert "<script>alert" not in body and "&lt;script&gt;" in body


def test_ring_gif_shows_the_final_ring_first_and_plays_once():
    gif = r.render_soh_ring_gif(95.5, size=120, frames=6)
    assert gif.startswith(b"GIF89a")
    im = Image.open(io.BytesIO(gif))
    assert im.n_frames >= 4 and "loop" not in im.info
    first = im.convert("RGB").tobytes()
    im.seek(im.n_frames - 1)
    assert im.convert("RGB").tobytes() == first


def test_inline_images_go_into_a_related_part_with_content_ids():
    part = _html_part("<img src=\"cid:soh-ring@ivdrive\">", {r.SOH_RING_CID: r.render_soh_ring_gif(90, 60, 2)})
    msg = message_from_bytes(part.as_bytes())
    assert msg.get_content_type() == "multipart/related"
    img = [p for p in msg.walk() if p.get_content_type() == "image/gif"][0]
    assert img["Content-ID"] == f"<{r.SOH_RING_CID}>"
    assert _html_part("<p>x</p>", None).get_content_type() == "text/html"
