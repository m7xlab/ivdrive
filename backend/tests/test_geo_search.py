"""#298: forward geocode (address → coordinates) for the trip place picker."""
import pytest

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
    called = False
    async def _boom(*a, **k):
        nonlocal called; called = True; return []
    monkeypatch.setattr(geo, "_search_nominatim", _boom)
    out = await search_places(GeoSearchRequest(query="ab"), _user=None)
    assert out == {"results": [], "retry_after_seconds": None}
    assert called is False       # provider is never hit for a 2-char query


@pytest.mark.asyncio
async def test_search_places_returns_provider_hits(monkeypatch):
    hit = GeoSearchHit(display_name="Vilnius", latitude=54.6872, longitude=25.2797)
    async def _hits(query, limit):
        assert limit <= 10
        return [hit]
    monkeypatch.setattr(geo, "_search_nominatim", _hits)
    out = await search_places(GeoSearchRequest(query="vilnius", limit=50), _user=None)
    assert out["results"] == [hit] and out["retry_after_seconds"] is None


@pytest.mark.asyncio
async def test_search_places_falls_back_to_photon_on_cooldown(monkeypatch):
    async def _cooling(query, limit):
        return None               # Nominatim cooling down
    hit = GeoSearchHit(display_name="Photon place", latitude=1.0, longitude=2.0)
    async def _photon(query, limit):
        return [hit]
    monkeypatch.setattr(geo, "_search_nominatim", _cooling)
    monkeypatch.setattr(geo, "_search_photon", _photon)
    out = await search_places(GeoSearchRequest(query="somewhere"), _user=None)
    assert out["results"] == [hit]
