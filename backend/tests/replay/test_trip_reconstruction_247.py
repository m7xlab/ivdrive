"""#247: the reporter's day (2026-12-04) as polls, replayed through the live analytics pass.

MyŠkoda and TRONITY saw 7 legs / 61 km; iVDrive v1.4.1 stored 4 trips / 53 km. The missing 8 km
(4 + 3 + 1) were completed between two parked polls, so no poll ever saw the car move. The 20 km
afternoon leg was first seen 10 minutes in, with 75 % instead of the 79 % the car had when parked.
Times are the reporter's local times used as-is; odometers and SoC values are from the evidence
package (charging-state bands replaced by the per-poll values they compacted away).
"""
from datetime import timedelta

import pytest
from sqlalchemy import select

from app.models.telemetry import BatteryLevel, DeletedTrip, Trip
from app.services import analytics
from app.services.trip_reconcile import find_uncovered_gaps, reconstruct_unseen_movement

from .replay import Poll, replay, t, trips

DAY = "2026-12-04"


def P(hhmm: str, odo: int, soc: int, moving: bool = False, state: str = "CONNECT_CABLE", kw: float = 0) -> Poll:
    return Poll(t(hhmm, DAY), moving=moving, odometer=odo, soc=soc, charge_state=state, power_kw=kw)


def reporters_day() -> list[Poll]:
    return [
        P("05:49", 43049, 67), P("06:19", 43049, 67),
        P("06:49", 43053, 65),                                   # +4 km between parked polls
        P("06:55", 43053, 65), P("07:01", 43053, 65), P("07:07", 43053, 65), P("07:13", 43053, 65),
        P("07:43", 43056, 64),                                   # +3 km between parked polls
        P("07:49", 43056, 64), P("07:55", 43056, 64), P("08:01", 43056, 64),
        P("08:07", 43056, 62, moving=True),                      # A -> C first seen; odometer stale
        P("08:13", 43056, 60, moving=True), P("08:19", 43064, 58, moving=True),
        P("08:25", 43078, 55),                                   # arrived: 22 km
        P("08:31", 43078, 55, state="CHARGING", kw=4.8), P("09:31", 43078, 62, state="CHARGING", kw=4.8),
        P("10:31", 43078, 69, state="CHARGING", kw=4.8), P("11:31", 43078, 75, state="CHARGING", kw=4.8),
        P("12:19", 43078, 79, state="CHARGING", kw=4.8),
        P("12:25", 43078, 80, state="READY_FOR_CHARGING"), P("12:43", 43078, 80, state="READY_FOR_CHARGING"),
        P("13:13", 43078, 80, state="READY_FOR_CHARGING"), P("13:43", 43078, 80, state="READY_FOR_CHARGING"),
        P("14:13", 43078, 79),
        P("14:43", 43079, 79),                                   # +1 km local movement, unseen
        P("14:49", 43079, 79), P("14:55", 43079, 79), P("15:01", 43079, 79), P("15:07", 43079, 79),
        P("15:37", 43079, 79), P("16:07", 43079, 79), P("16:37", 43079, 79),
        P("17:07", 43079, 75, moving=True),                      # C -> D first seen 10 min in
        P("17:13", 43094, 75, moving=True),
        P("17:19", 43099, 73),                                   # arrived: 20 km
        P("17:25", 43099, 73, moving=True), P("17:31", 43101, 72, moving=True),
        P("17:37", 43107, 71),                                   # D -> E: 8 km
        P("17:43", 43107, 71), P("17:49", 43107, 70),
        P("17:55", 43107, 70, moving=True),
        P("18:01", 43110, 70),                                   # E -> A: 3 km, SoC unchanged
        P("18:07", 43110, 70), P("18:13", 43110, 70), P("18:19", 43110, 70), P("18:25", 43110, 70),
    ]


def _km(rows: list[Trip]) -> float:
    return sum(x.distance_km or 0 for x in rows)


@pytest.mark.asyncio
async def test_the_reporters_day_accounts_for_all_61_km(replay_sessionmaker, vehicle_id):
    await replay(replay_sessionmaker, vehicle_id, reporters_day())
    got = await trips(replay_sessionmaker, vehicle_id)
    assert _km(got) == pytest.approx(61.0), [(x.start_date.strftime("%H:%M"), x.distance_km, x.data_quality) for x in got]
    rebuilt = [x for x in got if x.data_quality == "reconstructed"]
    assert sorted(x.distance_km for x in rebuilt) == [1.0, 3.0, 4.0]
    # rebuilt rows carry the surrounding readings' times, the SoC the car reported then, and no route
    four = next(x for x in rebuilt if x.distance_km == 4.0)
    assert (four.start_date, four.end_date) == (t("06:19", DAY), t("06:49", DAY))
    assert (four.start_odometer, four.end_odometer, four.start_soc, four.end_soc) == (43049, 43053, 67, 65)
    assert four.kwh_consumed == pytest.approx(1.54) and four.start_lat is None and four.end_lat is None


@pytest.mark.asyncio
async def test_the_late_seen_20_km_leg_starts_at_the_last_parked_observation(replay_sessionmaker, vehicle_id):
    await replay(replay_sessionmaker, vehicle_id, reporters_day())
    leg = next(x for x in await trips(replay_sessionmaker, vehicle_id) if x.distance_km == 20.0)
    assert leg.start_soc == 79 and leg.end_soc == 73, (leg.start_soc, leg.end_soc)   # not 75 -> 73
    assert leg.start_date == t("16:37", DAY) and leg.end_date == t("17:19", DAY)
    assert leg.start_odometer == 43079 and leg.data_quality == "estimated_start"
    assert leg.kwh_consumed == pytest.approx(4.62)                                     # 6 % of 77 kWh
    # the morning 22 km leg likewise: 64 % at the last parked poll, not the 62 % first seen moving
    morning = next(x for x in await trips(replay_sessionmaker, vehicle_id) if x.distance_km == 22.0)
    assert (morning.start_soc, morning.end_soc, morning.start_date) == (64, 55, t("08:01", DAY))
    assert morning.kwh_consumed == pytest.approx(6.93)


@pytest.mark.asyncio
async def test_unknown_energy_stays_null_in_trips_and_in_rebuilt_rows(replay_sessionmaker, vehicle_id):
    await replay(replay_sessionmaker, vehicle_id, reporters_day())
    got = await trips(replay_sessionmaker, vehicle_id)
    last = next(x for x in got if x.distance_km == 3.0 and x.data_quality is None)
    assert (last.start_soc, last.end_soc, last.kwh_consumed) == (70, 70, None)
    local = next(x for x in got if x.distance_km == 1.0)
    assert local.data_quality == "reconstructed" and (local.start_soc, local.end_soc) == (79, 79)
    assert local.kwh_consumed is None


@pytest.mark.asyncio
async def test_a_trip_seen_on_time_keeps_its_own_start(replay_sessionmaker, vehicle_id):
    """17:25 moving with the odometer and SoC of the 17:19 parked poll: nothing was missed."""
    await replay(replay_sessionmaker, vehicle_id, reporters_day())
    eight = next(x for x in await trips(replay_sessionmaker, vehicle_id) if x.distance_km == 8.0)
    assert eight.start_date == t("17:25", DAY) and eight.data_quality is None
    assert (eight.start_soc, eight.end_soc) == (73, 71)


@pytest.mark.asyncio
async def test_a_second_pass_over_the_same_polls_creates_nothing(replay_sessionmaker, vehicle_id):
    await replay(replay_sessionmaker, vehicle_id, reporters_day())
    before = [(x.id, x.start_date, x.distance_km, x.data_quality) for x in await trips(replay_sessionmaker, vehicle_id)]
    for ts in (t("18:25", DAY), t("18:25", DAY), t("23:55", DAY)):
        await analytics.process_completed_trips_and_charges(vehicle_id, now=ts)
    async with replay_sessionmaker() as s:
        assert await reconstruct_unseen_movement(s, vehicle_id, now=t("23:55", DAY)) == 0
        await s.commit()
    # another parked poll the next morning, same odometer: still nothing new
    await replay(replay_sessionmaker, vehicle_id,
                 [Poll(t("06:00", "2026-12-05"), odometer=43110, soc=69, charge_state="CONNECT_CABLE")])
    after = [(x.id, x.start_date, x.distance_km, x.data_quality) for x in await trips(replay_sessionmaker, vehicle_id)]
    assert after == before and _km(await trips(replay_sessionmaker, vehicle_id)) == pytest.approx(61.0)


@pytest.mark.asyncio
async def test_a_gap_starting_at_an_existing_trips_time_is_skipped_not_duplicated(replay_sessionmaker, vehicle_id):
    """uq_trips_vehicle_start: a trip already starting at the reading's time (whatever its odometer
    span) means the gap is skipped, not inserted into an IntegrityError that aborts the whole poll."""
    from app.services.trip_reconcile import Gap, create_reconstructed_trips
    async with replay_sessionmaker() as s:
        s.add(Trip(user_vehicle_id=vehicle_id, start_date=t("06:19", DAY), end_date=t("06:40", DAY),
                   start_odometer=42000, end_odometer=42005, distance_km=5, data_quality="skoda_history"))
        await s.commit()
    async with replay_sessionmaker() as s:
        assert await create_reconstructed_trips(s, vehicle_id, [Gap(t("06:19", DAY), t("06:49", DAY), 43049, 43053)]) == 0
        await s.commit()
    assert len(await trips(replay_sessionmaker, vehicle_id)) == 1


@pytest.mark.asyncio
async def test_a_deleted_rebuilt_trip_is_not_brought_back(replay_sessionmaker, vehicle_id):
    await replay(replay_sessionmaker, vehicle_id, reporters_day())
    async with replay_sessionmaker() as s:
        four = (await s.execute(select(Trip).where(Trip.user_vehicle_id == vehicle_id, Trip.distance_km == 4.0))).scalar_one()
        s.add(DeletedTrip(user_vehicle_id=vehicle_id, start_date=four.start_date, end_date=four.end_date,
                          start_odometer=four.start_odometer, end_odometer=four.end_odometer))   # as the API does
        await s.delete(four)
        await s.commit()
    await analytics.process_completed_trips_and_charges(vehicle_id, now=t("18:30", DAY))
    got = await trips(replay_sessionmaker, vehicle_id)
    assert _km(got) == pytest.approx(57.0) and not [x for x in got if x.distance_km == 4.0]


@pytest.mark.asyncio
async def test_a_period_the_user_corrected_is_left_alone(replay_sessionmaker, vehicle_id):
    """The user shortens the rebuilt 06:19-06:49 row to 2 km from 06:25. The 2 km that no longer
    has a trip is the user's decision, not a gap to refill."""
    await replay(replay_sessionmaker, vehicle_id, reporters_day())
    async with replay_sessionmaker() as s:
        four = (await s.execute(select(Trip).where(Trip.user_vehicle_id == vehicle_id, Trip.distance_km == 4.0))).scalar_one()
        four.start_date = t("06:25", DAY)
        four.distance_km = 2.0
        four.end_odometer = 43051.0
        four.manually_edited = True
        four.data_quality = "manually_corrected"
        await s.commit()
    async with replay_sessionmaker() as s:
        assert await find_uncovered_gaps(s, vehicle_id) == []
    await analytics.process_completed_trips_and_charges(vehicle_id, now=t("18:30", DAY))
    got = await trips(replay_sessionmaker, vehicle_id)
    assert len([x for x in got if x.start_date < t("07:00", DAY)]) == 1
    assert _km(got) == pytest.approx(59.0)


@pytest.mark.asyncio
async def test_rebuilding_waits_three_hours_and_ignores_old_history(replay_sessionmaker, vehicle_id):
    polls = [P("06:19", 43049, 67), P("06:49", 43053, 65), P("07:19", 43053, 65)]
    await replay(replay_sessionmaker, vehicle_id, polls)
    assert await trips(replay_sessionmaker, vehicle_id) == []                   # 30 min old: odometer may still catch up
    await replay(replay_sessionmaker, vehicle_id, [P("09:48", 43053, 65)])
    assert await trips(replay_sessionmaker, vehicle_id) == []                   # 2 h 59 min: not yet
    await replay(replay_sessionmaker, vehicle_id, [P("09:49", 43053, 65)])
    (row,) = await trips(replay_sessionmaker, vehicle_id)
    assert row.data_quality == "reconstructed" and row.distance_km == 4.0
    # a gap older than two days is sparse-polling history, left to the manual per-vehicle backfill
    old = [Poll(t("06:19", "2026-12-01"), odometer=43000, soc=90), Poll(t("06:49", "2026-12-01"), odometer=43010, soc=88)]
    async with replay_sessionmaker() as s:
        from app.models.telemetry import OdometerReading
        for p in old:
            s.add(OdometerReading(user_vehicle_id=vehicle_id, captured_at=p.ts, mileage_in_km=p.odometer))
        await s.commit()
    await analytics.process_completed_trips_and_charges(vehicle_id, now=t("09:50", DAY))
    assert [x.distance_km for x in await trips(replay_sessionmaker, vehicle_id)] == [4.0]


@pytest.mark.asyncio
async def test_soc_history_is_immutable_and_complete(replay_sessionmaker, vehicle_id):
    """Every poll with a SoC leaves exactly one row, and a later poll never changes an earlier one:
    the 07:43 value is still 64 although the charging-state band spanning it ends at 55."""
    polls = reporters_day()
    await replay(replay_sessionmaker, vehicle_id, polls)
    async with replay_sessionmaker() as s:
        rows = (await s.execute(select(BatteryLevel).where(BatteryLevel.user_vehicle_id == vehicle_id)
                                .order_by(BatteryLevel.captured_at))).scalars().all()
    assert [(r.captured_at, r.soc_pct) for r in rows] == [(p.ts, p.soc) for p in polls]
    assert {r.source for r in rows} == {"public"}
    from app.models.telemetry import ChargingState
    async with replay_sessionmaker() as s:
        band = (await s.execute(select(ChargingState).where(
            ChargingState.user_vehicle_id == vehicle_id, ChargingState.first_date == t("07:43", DAY)))).scalar_one_or_none()
    if band is not None:   # the compacted band is what the old code read: not what the car said at 07:43
        assert band.battery_pct == 55
    assert next(r.soc_pct for r in rows if r.captured_at == t("07:43", DAY)) == 64


@pytest.mark.asyncio
async def test_a_flicker_anchored_at_a_parked_poll_is_still_purged(replay_sessionmaker, vehicle_id):
    """A 1 % drain while parked, then one 'moving' poll with no odometer rise: the anchored start
    makes the row 36 min long, but it is still a 0 km flicker and goes after 3 h."""
    polls = [P("08:00", 100, 80), P("08:30", 100, 79), P("09:06", 100, 78, moving=True), P("09:12", 100, 78),
             P("09:42", 100, 78), P("12:13", 100, 78)]
    await replay(replay_sessionmaker, vehicle_id, polls[:4])
    (row,) = await trips(replay_sessionmaker, vehicle_id)
    assert row.start_date == t("08:30", DAY) and row.distance_km == 0
    await replay(replay_sessionmaker, vehicle_id, polls[4:])
    assert await trips(replay_sessionmaker, vehicle_id) == []
    assert timedelta(hours=3) < t("12:13", DAY) - t("09:12", DAY)


@pytest.mark.asyncio
async def test_an_odometer_rise_before_the_first_moving_poll_anchors_the_start(replay_sessionmaker, vehicle_id):
    """#204 rows: parked at 08:55 with 39917, first seen moving at 09:31 with 39934 (no SoC on that
    path). The 17 km were driven before 09:31, so the trip starts at the 08:55 observation."""
    polls = [Poll(t("08:55", DAY), odometer=39917), Poll(t("09:31", DAY), moving=True, odometer=39934),
             Poll(t("09:37", DAY), odometer=39938)]
    await replay(replay_sessionmaker, vehicle_id, polls)
    (row,) = await trips(replay_sessionmaker, vehicle_id)
    assert (row.start_date, row.start_odometer, row.distance_km, row.data_quality) == (t("08:55", DAY), 39917, 21.0, "estimated_start")


@pytest.mark.asyncio
async def test_after_an_outage_the_end_soc_is_the_level_at_the_last_moving_poll(replay_sessionmaker, vehicle_id):
    """#213 shape with SoC: the collector is blind from 00:50 to 09:50 and the car is used meanwhile.
    The trip ends at 00:50 with the 70 % seen then, not the 50 % the (refreshed) state band holds."""
    polls = [P("00:20", 1000, 80), P("00:35", 1000, 79, moving=True), P("00:50", 1020, 70, moving=True),
             P("09:50", 1047, 50)]
    await replay(replay_sessionmaker, vehicle_id, polls)
    row = next(x for x in await trips(replay_sessionmaker, vehicle_id) if x.data_quality != "reconstructed")
    assert row.end_date == t("00:50", DAY) and row.end_odometer == 1020
    assert (row.start_soc, row.end_soc) == (80, 70), (row.start_soc, row.end_soc)


@pytest.mark.asyncio
async def test_a_stale_odometer_without_a_soc_drop_keeps_the_v143_behaviour(replay_sessionmaker, vehicle_id):
    polls = [P("08:00", 100, 80), P("08:05", 100, 80, moving=True), P("08:10", 100, 80), P("08:40", 110, 78)]
    await replay(replay_sessionmaker, vehicle_id, polls)
    (row,) = await trips(replay_sessionmaker, vehicle_id)
    assert row.start_date == t("08:05", DAY) and row.distance_km == 10.0 and row.data_quality == "estimated_end"


@pytest.mark.asyncio
async def test_public_api_polls_without_a_motion_flag_still_anchor_the_start(replay_sessionmaker, vehicle_id):
    """Review of #258: the Public API path stores in_motion as NULL when Škoda omits the block (v1.4.3).
    A NULL-flag parked poll is still a parked observation; the SoC drop is the evidence."""
    polls = reporters_day()
    for p in polls:
        if not p.moving:
            p.moving = None            # parked polls as the Public API path writes them
    await replay(replay_sessionmaker, vehicle_id, polls)
    leg = next(x for x in await trips(replay_sessionmaker, vehicle_id) if x.distance_km == 20.0)
    assert leg.start_soc == 79 and leg.data_quality == "estimated_start" and leg.start_date == t("16:37", DAY)
    assert _km(await trips(replay_sessionmaker, vehicle_id)) == 61.0


@pytest.mark.asyncio
async def test_a_deleted_open_trip_does_not_silence_reconstruction_forever(replay_sessionmaker, vehicle_id):
    """Review of #258: a tombstone without an end date (an open trip the user deleted) must cover
    its own moment only, not every later odometer movement."""
    async with replay_sessionmaker() as s:
        s.add(DeletedTrip(user_vehicle_id=vehicle_id, start_date=t("05:00", DAY), end_date=None,
                          start_odometer=None, end_odometer=None))
        await s.commit()
    await replay(replay_sessionmaker, vehicle_id, reporters_day())
    assert _km(await trips(replay_sessionmaker, vehicle_id)) == 61.0


@pytest.mark.asyncio
async def test_a_long_open_drive_is_not_rebuilt_a_second_time(replay_sessionmaker, vehicle_id):
    """Review of #258: readings taken during a trip that is still open are not covered yet; once
    they are three hours old they must not become a second, reconstructed copy of the same drive."""
    polls = [P("06:00", 43000, 90), P("06:30", 43000, 90)]
    odo, soc = 43000, 90
    for i in range(1, 40):                     # 06:36 .. 09:30, moving every 6 min: a 3.5 h motorway drive
        odo += 10; soc -= 1
        polls.append(Poll(t("06:30", DAY) + timedelta(minutes=6 * i), moving=True, odometer=odo, soc=soc,
                          charge_state="CONNECT_CABLE", power_kw=0))
    await replay(replay_sessionmaker, vehicle_id, polls)
    rows = await trips(replay_sessionmaker, vehicle_id)
    assert len(rows) == 1 and rows[0].end_date is None and rows[0].data_quality != "reconstructed"
    await replay(replay_sessionmaker, vehicle_id, [Poll(t("09:40", DAY), moving=False, odometer=odo, soc=soc,
                                                        charge_state="CONNECT_CABLE", power_kw=0)])
    rows = await trips(replay_sessionmaker, vehicle_id)
    assert [x.data_quality for x in rows].count("reconstructed") == 0 and sum(x.distance_km for x in rows) == 390.0


@pytest.mark.asyncio
async def test_a_rebuilt_row_has_no_energy_when_the_gap_hides_a_charge_or_the_levels_are_stale(replay_sessionmaker, vehicle_id):
    """Review of #258: 80 % -> drive -> 60 % -> DC top-up -> 75 % between two parked polls must not
    become a 3.9 kWh drive; and a level observed long before the gap is not the departure level."""
    polls = [P("06:00", 43000, 80), P("06:30", 43000, 80),
             P("07:00", 43020, 75, state="CHARGING", kw=50),            # the next poll finds it charging
             P("07:30", 43020, 90, state="CHARGING", kw=50), P("10:30", 43020, 100)]
    await replay(replay_sessionmaker, vehicle_id, polls)
    rows = [x for x in await trips(replay_sessionmaker, vehicle_id) if x.data_quality == "reconstructed"]
    assert len(rows) == 1 and rows[0].distance_km == 20.0 and rows[0].kwh_consumed is None
    assert rows[0].start_soc == 80 and rows[0].end_soc == 75                 # the levels stay, the energy does not


@pytest.mark.asyncio
async def test_the_anchor_never_overlaps_a_trip_closed_blind_at_an_outage(replay_sessionmaker, vehicle_id, monkeypatch):
    """Review of #258: with a short parked interval the anchor window can reach back past an outage
    cutoff; the new trip must then start at its own poll, not inside the previous trip."""
    from app.models.vehicle import UserVehicle
    async with replay_sessionmaker() as s:
        v = await s.get(UserVehicle, vehicle_id)
        v.parked_interval_seconds = 60                   # outage gap 3 min, anchor window still 45 min
        await s.commit()
    monkeypatch.setattr(analytics, "TRIP_OUTAGE_MIN", timedelta(minutes=3))
    polls = [P("08:00", 100, 80), P("08:01", 100, 79, moving=True), P("08:02", 102, 78, moving=True),
             P("08:12", 110, 74, moving=True), P("08:13", 112, 73, moving=True), P("08:20", 112, 73)]
    await replay(replay_sessionmaker, vehicle_id, polls)
    rows = await trips(replay_sessionmaker, vehicle_id)
    assert len(rows) == 2
    first, second = rows
    assert first.end_date == t("08:02", DAY)                                       # closed blind at the cutoff
    assert second.start_date == t("08:12", DAY) and second.start_odometer >= first.end_odometer
    assert sum(x.distance_km for x in rows) == 12.0                                 # 100 -> 112 once, not twice


@pytest.mark.asyncio
async def test_a_hidden_top_up_seen_only_as_power_still_blocks_rebuilt_energy(replay_sessionmaker, vehicle_id):
    """Review of #258: a band that is not labelled CHARGING but carries power (CHARGING_INTERRUPTED
    does on production) is still a charge. CONNECT_CABLE itself means plugged in and not charging."""
    polls = [P("06:00", 43000, 80), P("06:30", 43000, 80),
             P("07:00", 43020, 75, state="CHARGING_INTERRUPTED", kw=9),       # found with power still flowing
             P("10:30", 43020, 90, state="CONNECT_CABLE", kw=0)]              # idle again: a new band
    await replay(replay_sessionmaker, vehicle_id, polls)
    rows = [x for x in await trips(replay_sessionmaker, vehicle_id) if x.data_quality == "reconstructed"]
    assert len(rows) == 1 and rows[0].kwh_consumed is None and rows[0].distance_km == 20.0


@pytest.mark.asyncio
async def test_an_anchored_start_never_undercuts_a_hand_edited_earlier_trip(replay_sessionmaker, vehicle_id):
    """Review of #261: raw readings cannot put the anchor below an earlier trip's end, but a user-edited
    end odometer can sit above the anchor's reading; those kilometres must not be counted twice."""
    await replay(replay_sessionmaker, vehicle_id, [
        P("08:00", 98, 80), P("08:05", 98, 79, moving=True), P("08:11", 100, 78, moving=True), P("08:20", 100, 78)])
    async with replay_sessionmaker() as s:
        (first,) = (await s.execute(select(Trip).where(Trip.user_vehicle_id == vehicle_id))).scalars().all()
        first.end_odometer, first.distance_km, first.manually_edited = 105, 7.0, True   # the user corrected it
        await s.commit()
    await replay(replay_sessionmaker, vehicle_id, [P("08:40", 100, 74, moving=True), P("08:46", 112, 72, moving=True), P("08:55", 112, 72)])
    rows = sorted(await trips(replay_sessionmaker, vehicle_id), key=lambda x: x.start_date)
    assert rows[1].data_quality == "estimated_start" and rows[1].start_date == t("08:20", DAY)
    assert rows[1].start_odometer == 105 and rows[1].distance_km == 7.0                # 105 -> 112, not 100 -> 112
