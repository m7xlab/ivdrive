"""_logsafe neutralizes CR/LF so request-derived values can't forge log lines (CodeQL py/log-injection)."""
from app.services.battery_passport import _logsafe


def test_logsafe_escapes_newlines_and_carriage_returns():
    forged = "veh-1\nINFO: fake log line injected\r\nERROR: another"
    out = _logsafe(forged)
    assert "\n" not in out and "\r" not in out
    assert out == "veh-1\\nINFO: fake log line injected\\r\\nERROR: another"


def test_logsafe_passes_clean_values_through():
    assert _logsafe("battery-passports/2026-12/veh-1/x.pdf") == "battery-passports/2026-12/veh-1/x.pdf"
    assert _logsafe(123) == "123"
