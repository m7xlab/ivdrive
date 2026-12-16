"""#222: one pure function decides whether a vehicle gets the monthly Battery Passport, and says why not.

The scheduler and the admin "Battery Passport" page both call it, so what the admin sees is what the
1st-of-month job does. Every reason code is covered here; the DB-backed loader is covered in
tests/replay/test_battery_passport_admin_api.py.
"""
from datetime import datetime, timedelta, timezone

import pytest

from app.services.battery_passport import (
    REASON_ALREADY_SENT_THIS_MONTH,
    REASON_CONFIDENCE_BELOW_MINIMUM,
    REASON_MESSAGES,
    REASON_NO_ESTIMATE,
    REASON_PDF_DISABLED,
    REASON_SMTP_NOT_CONFIGURED,
    SOH_SOURCE,
    evaluate_passport_eligibility,
)

NOW = datetime(2026, 12, 1, 9, 0, tzinfo=timezone.utc)     # the job runs on the 1st at 09:00 UTC


def _ok(**overrides):
    """An eligible Plus user with a fresh medium-confidence result and SMTP set up."""
    kw = dict(
        tier="plus", tier_is_override=True, tier_pdf_enabled=True, pdf_enabled_override=None,
        min_confidence_required="medium", soh_pct=95.29, confidence="medium",
        estimated_at=NOW - timedelta(hours=6), smtp_configured=True, last_sent_at=None, now=NOW,
    )
    kw.update(overrides)
    return evaluate_passport_eligibility(**kw)


def test_an_eligible_vehicle_has_no_reasons_and_names_the_soh_source():
    e = _ok()
    assert e.eligible is True and e.reasons == () and e.messages == ()
    d = e.to_dict()
    assert d["soh_source"] == SOH_SOURCE and "combined" in d["soh_source"] and "battery_health_analytics" in d["soh_source"]
    assert d["tier"] == "plus" and d["pdf_enabled"] is True and d["soh_pct"] == 95.29


def test_the_reporters_case_free_tier_pdf_off_low_confidence_lists_both_reasons():
    """Issue #222: tier free, pdf_enabled false, min confidence medium, estimate low -> nothing sent, and nothing said why."""
    e = _ok(tier="free", tier_is_override=False, tier_pdf_enabled=False, confidence="low")
    assert e.eligible is False
    assert e.reasons == (REASON_PDF_DISABLED, REASON_CONFIDENCE_BELOW_MINIMUM)
    assert "free" in e.messages[0] and "tier" in e.messages[0]
    assert "low" in e.messages[1] and "medium" in e.messages[1]


def test_pdf_disabled_by_the_tier_says_tier_and_by_the_override_says_override():
    by_tier = _ok(tier="free", tier_pdf_enabled=False)
    assert by_tier.reasons == (REASON_PDF_DISABLED,) and by_tier.pdf_enabled_source == "tier" and "override" not in by_tier.messages[0]
    by_override = _ok(tier_pdf_enabled=True, pdf_enabled_override=False)
    assert by_override.reasons == (REASON_PDF_DISABLED,) and by_override.pdf_enabled_source == "override" and "override" in by_override.messages[0]


def test_an_override_turns_pdf_on_for_a_free_user():
    e = _ok(tier="free", tier_is_override=False, tier_pdf_enabled=False, pdf_enabled_override=True)
    assert e.eligible is True and e.pdf_enabled is True and e.pdf_enabled_source == "override"


@pytest.mark.parametrize("actual,required,eligible", [
    ("low", "medium", False), ("low", "high", False), ("medium", "high", False),
    ("medium", "medium", True), ("high", "medium", True), ("low", "low", True), ("high", "low", True),
])
def test_confidence_must_meet_the_tier_minimum(actual, required, eligible):
    e = _ok(confidence=actual, min_confidence_required=required)
    assert e.eligible is eligible
    assert (REASON_CONFIDENCE_BELOW_MINIMUM in e.reasons) is (not eligible)


def test_a_missing_confidence_counts_as_low():
    e = _ok(confidence=None, min_confidence_required="medium")
    assert e.reasons == (REASON_CONFIDENCE_BELOW_MINIMUM,) and "low" in e.messages[0]
    assert _ok(confidence=None, min_confidence_required="low").eligible is True


def test_no_stored_result_at_all_is_no_estimate_not_a_confidence_problem():
    e = _ok(soh_pct=None, confidence=None, estimated_at=None)
    assert e.reasons == (REASON_NO_ESTIMATE,)
    assert "no combined" in e.messages[0].lower() and "recompute" in e.messages[0].lower()


def test_a_stored_result_with_no_value_is_no_estimate_and_says_when_it_was_computed():
    """battery_health_analytics stores NULL when no method had a result (#218); that is 'no estimate', not 0 %."""
    e = _ok(soh_pct=None, confidence="low", estimated_at=datetime(2026, 11, 30, 3, 30, tzinfo=timezone.utc))
    assert e.reasons == (REASON_NO_ESTIMATE,) and "2026-11-30" in e.messages[0]


def test_smtp_not_configured_is_a_reason_even_when_everything_else_is_fine():
    e = _ok(smtp_configured=False)
    assert e.reasons == (REASON_SMTP_NOT_CONFIGURED,) and "SMTP_HOST" in e.messages[0]


def test_already_sent_this_month_compares_calendar_months_in_utc():
    assert _ok(last_sent_at=NOW - timedelta(hours=2)).reasons == (REASON_ALREADY_SENT_THIS_MONTH,)
    # 30 Nov 23:59 UTC is last month even though it is 15 minutes before this run's month started
    assert _ok(last_sent_at=datetime(2026, 11, 30, 23, 59, tzinfo=timezone.utc)).eligible is True
    # a send stamped 1 Dec 01:00 at UTC+2 is 30 Nov 23:00 UTC: last month, so this month's report still goes
    plus_two = timezone(timedelta(hours=2))
    assert _ok(last_sent_at=datetime(2026, 12, 1, 1, 0, tzinfo=plus_two)).eligible is True
    # the same month a year earlier does not count
    assert _ok(last_sent_at=datetime(2025, 12, 15, tzinfo=timezone.utc)).eligible is True
    assert "already" in _ok(last_sent_at=NOW).messages[0].lower()


def test_all_independent_reasons_are_reported_together():
    e = _ok(tier="free", tier_pdf_enabled=False, soh_pct=None, confidence=None, estimated_at=None,
            smtp_configured=False, last_sent_at=NOW - timedelta(hours=1))
    assert e.reasons == (REASON_PDF_DISABLED, REASON_NO_ESTIMATE, REASON_SMTP_NOT_CONFIGURED, REASON_ALREADY_SENT_THIS_MONTH)
    assert len(e.messages) == 4


def test_every_reason_code_has_a_message_template():
    codes = {REASON_PDF_DISABLED, REASON_CONFIDENCE_BELOW_MINIMUM, REASON_NO_ESTIMATE,
             REASON_SMTP_NOT_CONFIGURED, REASON_ALREADY_SENT_THIS_MONTH}
    assert set(REASON_MESSAGES) == codes


def test_to_dict_is_json_friendly():
    d = _ok(last_sent_at=NOW - timedelta(days=40)).to_dict()
    assert isinstance(d["reasons"], list) and isinstance(d["messages"], list)
    assert d["estimated_at"].endswith("+00:00") and d["last_sent_at"].endswith("+00:00")
    assert d["eligible"] is True and d["smtp_configured"] is True
