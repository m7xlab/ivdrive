"""Admin Activeness: per-user Public-API health classification (#admin-monitoring)."""
from types import SimpleNamespace
from app.api.v1.admin import _api_status


def test_api_status_classifies_key_and_error():
    assert _api_status(SimpleNamespace(skoda_public_api_key_encrypted=None, skoda_public_last_error=None)) == "none"
    assert _api_status(SimpleNamespace(skoda_public_api_key_encrypted="k", skoda_public_last_error=None)) == "ok"
    assert _api_status(SimpleNamespace(skoda_public_api_key_encrypted="k", skoda_public_last_error="expired")) == "failed"
