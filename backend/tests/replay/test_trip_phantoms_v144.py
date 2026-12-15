"""v1.4.4 (audit 2026-12-15): a charging car does not start a trip, and a 0 km flicker trip that
never gets a distance is removed by the live pass instead of waiting for the backfill script."""
import pytest

from .replay import Poll, replay, t, trips


@pytest.mark.asyncio
async def test_a_moving_flag_while_charging_opens_no_trip(replay_sessionmaker, vehicle_id):
    polls = [
        Poll(t("08:00"), moving=False, odometer=100, charge_state="CHARGING", power_kw=11, soc=40),
        Poll(t("08:05"), moving=True, odometer=100, charge_state="CHARGING", power_kw=11, soc=42),   # flicker
        Poll(t("08:10"), moving=False, odometer=100, charge_state="CHARGING", power_kw=11, soc=44),
        Poll(t("08:40"), moving=False, odometer=100, charge_state="CHARGING", power_kw=11, soc=55),
    ]
    await replay(replay_sessionmaker, vehicle_id, polls)
    assert await trips(replay_sessionmaker, vehicle_id) == []


@pytest.mark.asyncio
async def test_a_real_drive_after_charging_still_becomes_a_trip(replay_sessionmaker, vehicle_id):
    polls = [
        Poll(t("08:00"), moving=False, odometer=100, charge_state="CHARGING", power_kw=11, soc=80),
        Poll(t("08:30"), moving=False, odometer=100, charge_state="CONNECT_CABLE", power_kw=0, soc=82),
        Poll(t("08:50"), moving=True, odometer=104, charge_state="CONNECT_CABLE", power_kw=0, soc=80),
        Poll(t("09:00"), moving=True, odometer=112, charge_state="CONNECT_CABLE", power_kw=0, soc=77),
        Poll(t("09:10"), moving=False, odometer=118, charge_state="CONNECT_CABLE", power_kw=0, soc=75),
    ]
    await replay(replay_sessionmaker, vehicle_id, polls)
    (trip,) = await trips(replay_sessionmaker, vehicle_id)
    assert trip.distance_km == 18.0 and trip.end_date == t("09:10")


@pytest.mark.asyncio
async def test_a_flicker_trip_is_removed_once_the_odometer_had_its_chance(replay_sessionmaker, vehicle_id):
    polls = [
        Poll(t("08:00"), moving=False, odometer=100),
        Poll(t("08:05"), moving=True, odometer=100),    # one "moving" poll, nothing else
        Poll(t("08:10"), moving=False, odometer=100),
        Poll(t("09:00"), moving=False, odometer=100),   # still 0 km, but the lag window is open
    ]
    await replay(replay_sessionmaker, vehicle_id, polls)
    (trip,) = await trips(replay_sessionmaker, vehicle_id)
    assert trip.distance_km == 0 and trip.end_date == t("08:10")
    await replay(replay_sessionmaker, vehicle_id, [Poll(t("11:30"), moving=False, odometer=100)])
    assert await trips(replay_sessionmaker, vehicle_id) == []


@pytest.mark.asyncio
async def test_a_late_odometer_rescues_the_trip_before_the_purge(replay_sessionmaker, vehicle_id):
    polls = [
        Poll(t("08:00"), moving=False, odometer=100),
        Poll(t("08:05"), moving=True, odometer=100),
        Poll(t("08:10"), moving=False, odometer=100),
        Poll(t("08:40"), moving=False, odometer=107),   # Škoda catches up
        Poll(t("11:30"), moving=False, odometer=107),
    ]
    await replay(replay_sessionmaker, vehicle_id, polls)
    (trip,) = await trips(replay_sessionmaker, vehicle_id)
    assert trip.distance_km == 7.0
