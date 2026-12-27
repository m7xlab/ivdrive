"""Unit tests for the admin user-announcement email builder and send guard (no SMTP, no DB)."""
from app.services import email as email_mod
from app.services.email import (
    ANNOUNCEMENT_TEMPLATES,
    MAX_ANNOUNCEMENT_STRIKES,
    announcement_counts_strike,
    _build_announcement_html,
    _build_announcement_plain,
    send_user_announcement_email,
)


def test_templates_and_strike_flags():
    assert set(ANNOUNCEMENT_TEMPLATES) == {"credentials", "no_vehicle", "finalize_login", "custom"}
    assert announcement_counts_strike("credentials") is True
    assert announcement_counts_strike("no_vehicle") is True
    assert announcement_counts_strike("finalize_login") is True
    assert announcement_counts_strike("custom") is False  # custom never counts a strike
    assert announcement_counts_strike("nope") is False


def test_html_renders_body_strike_and_escapes_user_input():
    html = _build_announcement_html("credentials", "<b>Al</b>", "Line one.\n\nLine two.", 2)
    assert f"reminder 2 of {MAX_ANNOUNCEMENT_STRIKES}" in html
    assert "Line one." in html and "Line two." in html
    # user-controlled display name and body are escaped, not injected
    assert "<b>Al</b>" not in html and "&lt;b&gt;Al&lt;/b&gt;" in html
    xss = _build_announcement_html("custom", None, "<script>alert(1)</script>", None)
    assert "<script>" not in xss and "&lt;script&gt;" in xss


def test_custom_has_no_strike_footer():
    html = _build_announcement_html("custom", "Al", "Hello there", None)
    assert "reminder" not in html.lower()
    plain = _build_announcement_plain("custom", "Al", "Hello there", None)
    assert "reminder" not in plain.lower() and "Hello there" in plain


def test_send_returns_false_when_smtp_unconfigured(monkeypatch):
    # No email went out, so the caller must not advance a strike.
    monkeypatch.setattr(email_mod.settings, "smtp_host", None, raising=False)
    assert send_user_announcement_email("user@example.com", "User", "credentials", "", 1) is False


def test_send_returns_false_for_unknown_template(monkeypatch):
    monkeypatch.setattr(email_mod.settings, "smtp_host", "smtp.example.com", raising=False)
    monkeypatch.setattr(email_mod.settings, "smtp_user", "u", raising=False)
    monkeypatch.setattr(email_mod.settings, "smtp_pass", "p", raising=False)
    assert send_user_announcement_email("user@example.com", "User", "bogus", "x", None) is False
