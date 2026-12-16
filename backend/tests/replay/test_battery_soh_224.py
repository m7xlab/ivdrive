"""#224: range drift must weigh each calendar day once, not each telemetry sample.

The reporter's Enyaq: 12,217 samples over 75 days, 240-288 a day in September and under 100 a day
after 20 October. Split by sample count, the halves' median days were 25 days apart; split by
calendar day they are 38. The 60-day requirement itself does not change."""
from datetime import datetime, timedelta, timezone

import pytest

from app.models.telemetry import Drive, DriveRangeEstimatedFull
from app.services import battery_health_v2 as bh

# Anchored to the live clock: the method filters on now() - lookback, so a fixed date would rot.
NOW = datetime.now(timezone.utc).replace(hour=12, minute=0, second=0, microsecond=0)


async def _daily_ranges(sm, vid, per_day: dict[int, int], km=400.0):
    """`per_day` maps days-ago to the number of samples on that UTC day, spread evenly through it."""
    async with sm() as s:
        d = Drive(user_vehicle_id=vid, type='electric')
        s.add(d)
        await s.flush()
        rows = []
        for n, count in per_day.items():
            day_start = (NOW - timedelta(days=n)).replace(hour=0, minute=0, second=0, microsecond=0)
            step = timedelta(minutes=1440 / count)
            for j in range(count):
                ts = day_start + j * step
                rows.append(DriveRangeEstimatedFull(drive_id=d.id, first_date=ts, last_date=ts, range_estimated_full=km))
        s.add_all(rows)
        await s.commit()


@pytest.mark.asyncio
async def test_halves_are_split_by_calendar_day_not_by_sample_count(replay_sessionmaker, vehicle_id):
    """The reporter's shape: 75 days, 240 samples/day for the first 50 days, 30/day for the last 25
    (12,750 samples). By sample count the halves' median days are ~26 days apart (the dense weeks
    hold the split); by calendar day, 38 days."""
    per_day = {n: (240 if n > 25 else 30) for n in range(1, 76)}
    await _daily_ranges(replay_sessionmaker, vehicle_id, per_day, km=420.0)
    async with replay_sessionmaker() as s:
        r = await bh.estimate_range_drift_over_time(s, vehicle_id, lookback_days=365)
    assert r.sample_count == 12_750                                   # the raw count is still reported
    assert r.inputs["days_with_data"] == 75 and r.extra["day_count"] == 75
    assert r.inputs["days_first_half"] == 37 and r.inputs["days_second_half"] == 38
    assert r.inputs["halves_apart_days"] >= 35, r.inputs["halves_apart_days"]
    # the 60-day requirement is unchanged: 38 days apart is still no result, and the reason counts days
    assert r.soh_pct is None
    assert "12750 samples on 75 days" in r.inputs["reason"]
    assert "37 days in the earlier half" in r.inputs["reason"] and "38 days in the later half" in r.inputs["reason"]
    assert ">= 60 days apart" in r.inputs["reason"]


@pytest.mark.asyncio
async def test_one_dense_day_does_not_outweigh_the_other_days_of_its_half(replay_sessionmaker, vehicle_id):
    """Later half: 69 days with one 400 km sample each and one day with 1,000 samples at 300 km.
    The median of the daily medians is 400 km (retention 95.2 %); the median of the samples would
    be 300 km (71.4 %)."""
    await _daily_ranges(replay_sessionmaker, vehicle_id, {n: 2 for n in range(71, 141)}, km=420.0)
    await _daily_ranges(replay_sessionmaker, vehicle_id, {n: 1 for n in range(2, 71)}, km=400.0)
    await _daily_ranges(replay_sessionmaker, vehicle_id, {1: 1000}, km=300.0)
    async with replay_sessionmaker() as s:
        r = await bh.estimate_range_drift_over_time(s, vehicle_id, lookback_days=365)
    assert r.inputs["days_with_data"] == 140 and r.inputs["halves_apart_days"] >= 60
    assert r.soh_pct is not None and abs(r.extra["retention_pct"] - 95.24) < 0.1, r.extra
    assert r.extra["first_half_median_km"] == 420.0 and r.extra["second_half_median_km"] == 400.0
    assert r.sample_count == 140 + 69 + 1000 and r.extra["day_count"] == 140


@pytest.mark.asyncio
async def test_a_rise_between_the_day_halves_is_still_no_result(replay_sessionmaker, vehicle_id):
    await _daily_ranges(replay_sessionmaker, vehicle_id, {n: 3 for n in range(71, 141)}, km=400.0)
    await _daily_ranges(replay_sessionmaker, vehicle_id, {n: 3 for n in range(1, 71)}, km=440.0)
    async with replay_sessionmaker() as s:
        r = await bh.estimate_range_drift_over_time(s, vehicle_id, lookback_days=365)
    assert r.soh_pct is None and r.confidence == "low"
    assert "rose from 400 to 440 km" in r.inputs["reason"] and r.extra["retention_pct"] == 110.0
    assert r.inputs["days_first_half"] == 70 and r.inputs["days_second_half"] == 70 and r.extra["day_count"] == 140


@pytest.mark.asyncio
async def test_fewer_than_ten_samples_is_no_result_whatever_the_days(replay_sessionmaker, vehicle_id):
    await _daily_ranges(replay_sessionmaker, vehicle_id, {1: 2, 2: 3, 40: 4}, km=400.0)     # 9 samples on 3 days
    async with replay_sessionmaker() as s:
        r = await bh.estimate_range_drift_over_time(s, vehicle_id, lookback_days=365)
    assert r.soh_pct is None and r.sample_count == 9 and r.extra["day_count"] == 3
    assert "need >= 10 range samples" in r.inputs["reason"]


@pytest.mark.asyncio
async def test_a_single_day_of_data_has_no_earlier_half(replay_sessionmaker, vehicle_id):
    await _daily_ranges(replay_sessionmaker, vehicle_id, {3: 12}, km=400.0)
    async with replay_sessionmaker() as s:
        r = await bh.estimate_range_drift_over_time(s, vehicle_id, lookback_days=365)
    assert r.soh_pct is None and r.sample_count == 12
    assert r.inputs["days_with_data"] == 1 and r.extra["day_count"] == 1
    assert r.inputs["days_first_half"] == 0 and r.inputs["days_second_half"] == 1
    assert r.inputs["first_half_median_date"] is None and r.inputs["halves_apart_days"] == 0
    assert "12 samples on 1 day span" in r.inputs["reason"]


def test_confidence_counts_days_not_samples():
    """Review of PR #254: three dense polling days must not outrank four months sampled once a day."""
    from app.services.battery_health_v2 import _confidence_from_samples
    assert _confidence_from_samples("range_drift_over_time", 3) == "low"       # 3 days × 500 samples
    assert _confidence_from_samples("range_drift_over_time", 75) == "medium"   # the reporter's 75 days
    assert _confidence_from_samples("range_drift_over_time", 120) == "high"    # once a day for 120 days
