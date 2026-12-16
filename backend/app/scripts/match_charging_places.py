"""Match a vehicle's existing charging sessions to the owner's charging places (dry run by default).

  python -m app.scripts.match_charging_places --vehicle UUID            # report what would change
  python -m app.scripts.match_charging_places --vehicle UUID --apply    # write it
  python -m app.scripts.match_charging_places --vehicle UUID --since 2026-01-01

One vehicle per run, never fleet-wide. Sessions the user assigned by hand (place_manual) are never
touched. A session with no position (none on the row and no vehicle_positions row within 10 minutes
of its start) stays as it is. No match sets the place to Unknown (NULL); an unknown place never
receives a tariff. New sessions are matched by the collector when they close; this is for the rows
recorded before charging places existed (#188).
"""

import argparse
import asyncio
import os
import sys
from datetime import datetime, timezone
from uuid import UUID

sys.path.append(os.getcwd())

from sqlalchemy import select  # noqa: E402

from app.database import async_session  # noqa: E402
from app.models.vehicle import UserVehicle  # noqa: E402
from app.services.charging_places import MatchReport, match_vehicle_sessions  # noqa: E402


async def run(vehicle_id: UUID, *, apply: bool, since: datetime | None) -> MatchReport:
    async with async_session() as db:
        veh = (await db.execute(select(UserVehicle).where(UserVehicle.id == vehicle_id))).scalar_one_or_none()
        if veh is None:
            raise SystemExit(f"{vehicle_id}: vehicle not found")
        report = await match_vehicle_sessions(db, vehicle_id, veh.user_id, since=since)
        if apply:
            await db.commit()
        else:
            await db.rollback()
        return report


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--vehicle", type=UUID, required=True)
    ap.add_argument("--apply", action="store_true", help="write changes (default: dry run)")
    ap.add_argument("--since", type=lambda s: datetime.fromisoformat(s).replace(tzinfo=timezone.utc),
                    help="only sessions starting on/after this date (UTC)")
    a = ap.parse_args()
    r = asyncio.run(run(a.vehicle, apply=a.apply, since=a.since))
    for o in r.outcomes or []:
        if o.changed:
            print(f"  session {o.session_id}: {o.before or 'Unknown'} -> {o.place_name or 'Unknown'}")
    print(f"{r.vehicle_id}: {r.checked} closed sessions checked, {r.matched} matched to a place, "
          f"{r.cleared} set to Unknown, {r.unchanged} unchanged, {r.skipped_manual} manual (kept), "
          f"{r.no_position} without a position (kept)")
    print("APPLIED" if a.apply else "DRY RUN (nothing written; use --apply)")


if __name__ == "__main__":
    main()
