"""#298: forward geocode (address → coordinates) for the trip place picker."""
import pytest

from types import SimpleNamespace

from app.api.v1 import geo
from app.api.v1.geo import GeoSearchHit, GeoSearchRequest, search_places, _parse_search_hits, _parse_photon_hits


def test_parse_nominatim_hits_maps_fields_and_skips_bad_rows():
    hits = _parse_search_hits([
        {"display_name": "Gedimino pr. 1, Vilnius", "lat": "54.6872", "lon": "25.2797"},
        {"display_name": "no coords"},               # skipped
        {"lat": "1", "lon": "2"},                    # skipped (no name)
    ])
    assert len(hits) == 1
    assert (hits[0].display_name, hits[0].latitude, hits[0].longitude) == ("Gedimino pr. 1, Vilnius", 54.6872, 25.2797)


def test_parse_photon_hits_builds_label_from_properties():
    hits = _parse_photon_hits({"features": [
        {"geometry": {"coordinates": [25.2797, 54.6872]},
         "properties": {"name": "Cathedral", "city": "Vilnius", "country": "Lithuania"}},
    ]})
    assert hits[0].latitude == 54.6872 and hits[0].longitude == 25.2797
    assert "Cathedral" in hits[0].display_name and "Vilnius" in hits[0].display_name


@pytest.mark.asyncio
async def test_search_places_short_query_returns_nothing(monkeypatch):
    monkeypatch.setattr(geo, "_search_rate_limited", lambda uid: _async_false())
    called = False
    async def _boom(*a, **k):
        nonlocal called; called = True; return []
    monkeypatch.setattr(geo, "_search_nominatim", _boom)
    out = await search_places(GeoSearchRequest(query="ab"), user=SimpleNamespace(id="u1"))
    assert out == {"results": [], "retry_after_seconds": None}
    assert called is False       # provider is never hit for a 2-char query


@pytest.mark.asyncio
async def test_search_places_returns_provider_hits(monkeypatch):
    monkeypatch.setattr(geo, "_search_rate_limited", lambda uid: _async_false())
    hit = GeoSearchHit(display_name="Vilnius", latitude=54.6872, longitude=25.2797)
    async def _hits(query, limit):
        assert limit <= 10
        return [hit]
    monkeypatch.setattr(geo, "_search_nominatim", _hits)
    out = await search_places(GeoSearchRequest(query="vilnius", limit=10), user=SimpleNamespace(id="u1"))
    assert out["results"] == [hit] and out["retry_after_seconds"] is None


@pytest.mark.asyncio
async def test_search_places_falls_back_to_photon_on_cooldown(monkeypatch):
    monkeypatch.setattr(geo, "_search_rate_limited", lambda uid: _async_false())
    async def _cooling(query, limit):
        return None               # Nominatim cooling down
    hit = GeoSearchHit(display_name="Photon place", latitude=1.0, longitude=2.0)
    async def _photon(query, limit):
        return [hit]
    monkeypatch.setattr(geo, "_search_nominatim", _cooling)
    monkeypatch.setattr(geo, "_search_photon", _photon)
    out = await search_places(GeoSearchRequest(query="somewhere"), user=SimpleNamespace(id="u1"))
    assert out["results"] == [hit]


async def _async_false():
    return False


@pytest.mark.asyncio
async def test_search_places_throttles_per_user(monkeypatch):
    async def _limited(uid):
        assert uid == "u1"
        return True
    monkeypatch.setattr(geo, "_search_rate_limited", _limited)
    called = False
    async def _boom(*a, **k):
        nonlocal called; called = True; return []
    monkeypatch.setattr(geo, "_search_nominatim", _boom)
    out = await search_places(GeoSearchRequest(query="vilnius"), user=SimpleNamespace(id="u1"))
    assert out == {"results": [], "retry_after_seconds": geo.SEARCH_RL_WINDOW_SECONDS}
    assert called is False       # throttled before any provider call


def test_geosearch_query_length_is_bounded():
    import pytest as _pytest
    from pydantic import ValidationError
    with _pytest.raises(ValidationError):
        GeoSearchRequest(query="x" * 121)
    GeoSearchRequest(query="x" * 120)   # at the limit is fine


@pytest.mark.asyncio
async def test_rate_limiter_uses_a_fixed_window_that_resets(monkeypatch):
    store: dict = {}
    async def _get(k): return store.get(k)
    async def _set(k, v, expire_seconds=60): store[k] = v
    monkeypatch.setattr(geo, "cache_get", _get)
    monkeypatch.setattr(geo, "cache_set", _set)

    now = [1_000_000]
    monkeypatch.setattr(geo.time, "time", lambda: now[0])
    # Fill the window: the first MAX pass, the next is limited.
    for _ in range(geo.SEARCH_RL_MAX_PER_WINDOW):
        assert await geo._search_rate_limited("u1") is False
    assert await geo._search_rate_limited("u1") is True
    # Advance past the window → new bucket → allowed again.
    now[0] += geo.SEARCH_RL_WINDOW_SECONDS
    assert await geo._search_rate_limited("u1") is False
