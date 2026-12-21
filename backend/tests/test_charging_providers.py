"""Spend by charging provider: grouping, coverage and €/kWh (pure, no DB)."""

from datetime import date, datetime, timezone
from zoneinfo import ZoneInfo

import pytest

from app.services.charging_providers import (
    UNSPECIFIED_KEY,
    ProviderSession,
    period_start,
    period_unit_for,
    provider_key,
    provider_periods,
    provider_totals,
)


def test_clean_provider_name_trims_collapses_and_empties_to_none():
    from app.services.charging_providers import clean_provider_name

    assert clean_provider_name("  Provider \t  A \n") == "Provider A"
    assert clean_provider_name("ProviderA ") == "ProviderA"
    assert clean_provider_name("") is None
    assert clean_provider_name("   ") is None
    assert clean_provider_name(None) is None


def test_user_providers_pick_the_most_used_spelling_then_the_latest():
    from app.services.charging_providers import group_user_providers, snap_to_existing

    jan, feb, mar = (datetime(2026, m, 1, tzinfo=timezone.utc) for m in (1, 2, 3))
    groups = group_user_providers([
        ("ProviderA", 3, jan), ("Provider A ", 1, mar), ("provider a", 1, feb),
        ("Home", 2, feb), ("home", 2, mar),           # tie: the later one wins
        ("ProviderB", 4, jan),
        (None, 9, mar), ("", 9, mar), ("-", 1, mar),   # nothing to snap to
    ])
    assert [(g.name, g.sessions_count) for g in groups] == [("ProviderA", 5), ("home", 4), ("ProviderB", 4)]
    assert groups[0].last_used == mar and groups[0].spellings == {"ProviderA": 3, "Provider A": 1, "provider a": 1}
    assert snap_to_existing(" provider   A", groups) == "ProviderA"
    assert snap_to_existing("ProviderC ", groups) == "ProviderC"
    assert snap_to_existing("  ", groups) is None


@pytest.mark.asyncio
async def test_user_cache_invalidation_drops_every_vehicle_scoped_entry_of_that_user(monkeypatch):
    """A merge calls invalidate_user_cache: it must drop the per-vehicle session and provider lists
    of all the user's vehicles (keys from CacheMiddleware in main.py), and nobody else's (review of #291)."""
    from fnmatch import fnmatchcase

    from app.services import cache

    class FakeValkey:
        def __init__(self, keys):
            self.keys = set(keys)

        async def scan(self, cursor, match, count):
            return 0, [k for k in self.keys if fnmatchcase(k, match)]

        async def delete(self, *keys):
            self.keys -= set(keys)

    me, other = "u-1", "u-2"
    fake = FakeValkey({
        f"ivdrive:api:cache:{me}:v1:/api/v1/vehicles/veh-a/analytics/charging-sessions:application/json?limit=10",
        f"ivdrive:api:cache:{me}:v1:/api/v1/vehicles/veh-b/charging/providers:application/json",
        f"ivdrive:api:cache:{other}:v1:/api/v1/vehicles/veh-c/charging/providers:application/json",
    })
    monkeypatch.setattr(cache, "valkey_client", fake)
    await cache.invalidate_user_cache(me)
    assert fake.keys == {f"ivdrive:api:cache:{other}:v1:/api/v1/vehicles/veh-c/charging/providers:application/json"}


def _s(name, kwh, paid, kind="AC", day=1, month=3):
    return ProviderSession(provider_name=name, energy_kwh=kwh, paid_eur=paid, charging_type=kind,
                           session_start=datetime(2026, month, day, 10, tzinfo=timezone.utc))


def test_spelling_variants_share_one_key():
    assert provider_key("ProviderA") == provider_key("ProviderA ") == provider_key("  provider  a")
    assert provider_key("Grid Co") == provider_key("GridCo") == provider_key("grid-co")
    assert provider_key("Garage - Local") == provider_key("garage local")
    assert provider_key("ProviderA") != provider_key("ProviderB")
    assert provider_key(None) == provider_key("") == provider_key("   ") == UNSPECIFIED_KEY


def test_variants_merge_and_show_the_most_frequent_spelling():
    rows = [_s("ProviderA", 10, 5.0), _s("ProviderA ", 10, 5.0), _s("Provider  A", 10, 5.0), _s("providera", 10, 5.0),
            _s("ProviderA", 10, 5.0)]
    [only] = provider_totals(rows)
    assert only["provider_name"] == "ProviderA"
    assert (only["sessions_count"], only["total_kwh"], only["total_paid"]) == (5, 50.0, 25.0)


def test_unpriced_sessions_count_in_kwh_but_not_in_spend_or_rate():
    rows = [_s("Home", 20, 4.0), _s("Home", 30, None), _s("Home", 10, 3.0)]
    [home] = provider_totals(rows)
    assert (home["sessions_count"], home["total_kwh"]) == (3, 60.0)
    assert (home["priced_sessions"], home["priced_kwh"], home["total_paid"]) == (2, 30.0, 7.0)
    assert home["avg_eur_per_kwh"] == pytest.approx(7.0 / 30, abs=1e-4)
    assert (home["min_eur_per_kwh"], home["max_eur_per_kwh"]) == (0.2, 0.3)


def test_zero_kwh_session_is_skipped_for_the_rate_but_kept_in_the_spend():
    rows = [_s("ProviderB", 0, 2.0, "DC"), _s("ProviderB", 20, 10.0, "DC")]
    [b] = provider_totals(rows)
    assert (b["priced_sessions"], b["total_paid"], b["priced_kwh"]) == (2, 12.0, 20.0)
    # Only the session with energy is a rate sample (review of #288): rate guards use rated_sessions.
    assert b["rated_sessions"] == 1
    assert b["avg_eur_per_kwh"] == b["min_eur_per_kwh"] == b["max_eur_per_kwh"] == 0.5
    assert (b["dc_priced_kwh"], b["dc_paid"], b["dc_priced_sessions"]) == (20.0, 10.0, 1)


def test_no_priced_session_gives_no_rate():
    [c] = provider_totals([_s("ProviderC", 15, None)])
    assert c["avg_eur_per_kwh"] is None and c["min_eur_per_kwh"] is None and c["total_paid"] == 0.0


def test_ac_dc_split_and_first_last_seen():
    rows = [_s("ProviderA", 10, 5.0, "AC", day=4), _s("ProviderA", 20, 10.0, "DC_FAST", day=2), _s("ProviderA", 5, 1.0, None, day=9)]
    [a] = provider_totals(rows)
    assert (a["ac_kwh"], a["dc_kwh"], a["unknown_type_kwh"]) == (10.0, 20.0, 5.0)
    assert a["first_seen"].startswith("2026-03-02") and a["last_seen"].startswith("2026-03-09")


def test_sorted_by_spend_with_unspecified_last():
    rows = [_s(None, 50, 40.0), _s("Home", 40, 8.0), _s("ProviderA", 20, 12.0), _s(" ", 5, 1.0)]
    out = provider_totals(rows)
    assert [r["provider_name"] for r in out] == ["ProviderA", "Home", "Unspecified"]
    assert out[-1]["provider_key"] == UNSPECIFIED_KEY
    assert (out[-1]["sessions_count"], out[-1]["total_paid"]) == (2, 41.0)


def test_period_unit_follows_the_window_length():
    assert period_unit_for(date(2026, 3, 1), date(2026, 3, 31), []) == "day"
    assert period_unit_for(date(2026, 1, 1), date(2026, 3, 31), []) == "week"
    assert period_unit_for(date(2025, 4, 1), date(2026, 3, 31), []) == "month"
    assert period_unit_for(date(2020, 1, 1), date(2026, 3, 31), []) == "year"
    starts = [datetime(2026, 3, 1, tzinfo=timezone.utc), datetime(2026, 3, 5, tzinfo=timezone.utc)]
    assert period_unit_for(None, None, starts) == "day"
    assert period_unit_for(None, None, []) == "month"


def test_period_start_uses_the_local_day():
    late = datetime(2026, 3, 31, 22, 30, tzinfo=timezone.utc)        # already 1 April in Vilnius
    tz = ZoneInfo("Europe/Vilnius")
    assert period_start(late, "day", tz) == date(2026, 4, 1)
    assert period_start(late, "month", tz) == date(2026, 4, 1)
    assert period_start(datetime(2026, 3, 5, 12, tzinfo=timezone.utc), "week", tz) == date(2026, 3, 2)
    assert period_start(datetime(2026, 3, 5, 12, tzinfo=timezone.utc), "year", tz) == date(2026, 1, 1)


def test_provider_periods_group_variants_and_count_spend_from_priced_sessions_only():
    rows = [_s("ProviderA", 10, 5.0, day=1), _s("ProviderA ", 10, None, day=20), _s("Home", 30, 6.0, day=3, month=4)]
    out = provider_periods(rows, "month", timezone.utc)
    assert out == [
        {"period": "2026-03-01", "provider_key": "providera", "total_paid": 5.0, "total_kwh": 20.0},
        {"period": "2026-04-01", "provider_key": "home", "total_paid": 6.0, "total_kwh": 30.0},
    ]
