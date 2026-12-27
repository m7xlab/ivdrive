"""Reusable SMTP email service for iVDrive."""

import html
import logging
import smtplib
from email.mime.multipart import MIMEMultipart
from email.mime.text import MIMEText

from app.config import settings

logger = logging.getLogger(__name__)


def _invite_token_from_link(invite_link: str) -> str:
    from urllib.parse import parse_qs, urlparse

    return (parse_qs(urlparse(invite_link).query).get("token") or [""])[0]


def _build_invite_html(invite_link: str, email: str, token: str = "") -> str:
    """Build a clean HTML invitation email."""
    token_block = ""
    if token:
        token_block = f"""
    <p style="margin:24px 0 8px;font-size:14px;color:#888;line-height:1.6;text-align:center;">
      Prefer not to click the button? Open the register page and paste this invite token:
    </p>
    <p style="margin:0 0 8px;font-size:13px;color:#00bcd4;letter-spacing:0.4px;text-align:center;word-break:break-all;font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;">
      {token}
    </p>
    <p style="margin:0 0 8px;font-size:12px;color:#555;text-align:center;">
      You can also share this token with the person who should register.
    </p>
"""
    return f"""\
<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
</head>
<body style="margin:0;padding:0;background-color:#0a0a0f;font-family:'Segoe UI',Roboto,Helvetica,Arial,sans-serif;">
<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background-color:#0a0a0f;">
<tr><td align="center" style="padding:40px 20px;">
<table role="presentation" width="560" cellspacing="0" cellpadding="0" style="background-color:#141419;border-radius:16px;border:1px solid #1e1e2a;overflow:hidden;">

  <!-- Header -->
  <tr><td style="padding:40px 40px 24px;text-align:center;">
    <h1 style="margin:0;font-size:28px;font-weight:700;letter-spacing:-0.5px;">
      <span style="background:linear-gradient(135deg,#00e676,#00bcd4);-webkit-background-clip:text;-webkit-text-fill-color:transparent;">iV</span><span style="color:#e0f7fa;">Drive</span>
    </h1>
    <p style="margin:8px 0 0;font-size:13px;color:#888;text-transform:uppercase;letter-spacing:2px;font-weight:600;">You're Invited</p>
  </td></tr>

  <!-- Divider -->
  <tr><td style="padding:0 40px;">
    <div style="height:1px;background:linear-gradient(90deg,transparent,#1e1e2a,transparent);"></div>
  </td></tr>

  <!-- Body -->
  <tr><td style="padding:32px 40px;">
    <p style="margin:0 0 16px;font-size:16px;color:#c8c8d0;line-height:1.6;">
      Great news! Your request to join <strong style="color:#e0f7fa;">iVDrive</strong> has been approved.
    </p>
    <p style="margin:0 0 24px;font-size:15px;color:#888;line-height:1.6;">
      Click the button below to create your account and start monitoring your electric vehicle.
    </p>

    <!-- CTA Button -->
    <table role="presentation" cellspacing="0" cellpadding="0" style="margin:0 auto;">
    <tr><td style="border-radius:10px;background:linear-gradient(135deg,#00e676,#00bcd4);">
      <a href="{invite_link}" target="_blank" style="display:inline-block;padding:14px 40px;font-size:16px;font-weight:600;color:#0a0a0f;text-decoration:none;letter-spacing:0.3px;">
        Create Your Account &rarr;
      </a>
    </td></tr>
    </table>
{token_block}
    <p style="margin:28px 0 0;font-size:13px;color:#555;line-height:1.5;text-align:center;">
      This invitation was sent to <strong style="color:#888;">{email}</strong>.<br>
      If you did not request access, you can safely ignore this email.
    </p>
  </td></tr>

  <!-- Footer -->
  <tr><td style="padding:24px 40px;border-top:1px solid #1e1e2a;">
    <p style="margin:0;font-size:12px;color:#444;text-align:center;">
      &copy; iVDrive &mdash; Premium EV Monitoring
    </p>
  </td></tr>

</table>
</td></tr>
</table>
</body>
</html>"""


def _build_invite_plain(invite_link: str, email: str, token: str) -> str:
    """Plaintext fallback for the invitation email."""
    token_lines = (
        f"Invite token (paste this on the register form if you do not want to open the link):\n{token}\n\n"
        if token
        else ""
    )
    return (
        f"You're Invited to iVDrive!\n\n"
        f"Your request to join iVDrive has been approved.\n\n"
        f"Create your account here:\n{invite_link}\n\n"
        f"{token_lines}"
        f"This invitation was sent to {email}.\n"
        f"If you did not request access, you can safely ignore this email.\n\n"
        f"— iVDrive"
    )


def _build_password_reset_html(reset_link: str, email: str) -> str:
    """Build a clean HTML password reset email."""
    return f"""\
<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
</head>
<body style="margin:0;padding:0;background-color:#0a0a0f;font-family:'Segoe UI',Roboto,Helvetica,Arial,sans-serif;">
<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background-color:#0a0a0f;">
<tr><td align="center" style="padding:40px 20px;">
<table role="presentation" width="560" cellspacing="0" cellpadding="0" style="background-color:#141419;border-radius:16px;border:1px solid #1e1e2a;overflow:hidden;">

  <!-- Header -->
  <tr><td style="padding:40px 40px 24px;text-align:center;">
    <h1 style="margin:0;font-size:28px;font-weight:700;letter-spacing:-0.5px;">
      <span style="background:linear-gradient(135deg,#00e676,#00bcd4);-webkit-background-clip:text;-webkit-text-fill-color:transparent;">iV</span><span style="color:#e0f7fa;">Drive</span>
    </h1>
    <p style="margin:8px 0 0;font-size:13px;color:#888;text-transform:uppercase;letter-spacing:2px;font-weight:600;">Password Reset</p>
  </td></tr>

  <!-- Divider -->
  <tr><td style="padding:0 40px;">
    <div style="height:1px;background:linear-gradient(90deg,transparent,#1e1e2a,transparent);"></div>
  </td></tr>

  <!-- Body -->
  <tr><td style="padding:32px 40px;">
    <p style="margin:0 0 16px;font-size:16px;color:#c8c8d0;line-height:1.6;">
      We received a request to reset the password for your <strong style="color:#e0f7fa;">iVDrive</strong> account.
    </p>
    <p style="margin:0 0 24px;font-size:15px;color:#888;line-height:1.6;">
      Click the button below to set a new password. This link is valid for <strong style="color:#c8c8d0;">30 minutes</strong>.
    </p>

    <!-- CTA Button -->
    <table role="presentation" cellspacing="0" cellpadding="0" style="margin:0 auto;">
    <tr><td style="border-radius:10px;background:linear-gradient(135deg,#00e676,#00bcd4);">
      <a href="{reset_link}" target="_blank" style="display:inline-block;padding:14px 40px;font-size:16px;font-weight:600;color:#0a0a0f;text-decoration:none;letter-spacing:0.3px;">
        Reset Password &rarr;
      </a>
    </td></tr>
    </table>

    <p style="margin:28px 0 0;font-size:13px;color:#555;line-height:1.5;text-align:center;">
      This email was sent to <strong style="color:#888;">{email}</strong>.<br>
      If you did not request a password reset, you can safely ignore this email.<br>
      Your password will not change unless you click the link above.
    </p>
  </td></tr>

  <!-- Footer -->
  <tr><td style="padding:24px 40px;border-top:1px solid #1e1e2a;">
    <p style="margin:0;font-size:12px;color:#444;text-align:center;">
      &copy; iVDrive &mdash; Premium EV Monitoring
    </p>
  </td></tr>

</table>
</td></tr>
</table>
</body>
</html>"""


def _build_password_reset_plain(reset_link: str, email: str) -> str:
    """Plaintext fallback for the password reset email."""
    return (
        f"iVDrive — Password Reset\n\n"
        f"We received a request to reset the password for your account ({email}).\n\n"
        f"Reset your password here (link valid for 30 minutes):\n{reset_link}\n\n"
        f"If you did not request this, you can safely ignore this email.\n\n"
        f"— iVDrive"
    )


def send_password_reset_email(to_email: str, reset_link: str) -> bool:
    """Send a password reset email. Returns True on success, False on failure.

    If SMTP is not configured, logs a generic warning and returns True
    (graceful degradation for dev/testing).
    """
    if not all([settings.smtp_host, settings.smtp_user, settings.smtp_pass]):
        logger.warning(
            "SMTP not configured — password reset email not sent to %s",
            to_email,
        )
        return True  # non-blocking in dev/testing; do not log reset tokens/links

    msg = MIMEMultipart("alternative")
    msg["Subject"] = "Reset your iVDrive password"
    msg["From"] = settings.smtp_from or settings.smtp_user
    msg["To"] = to_email

    msg.attach(MIMEText(_build_password_reset_plain(reset_link, to_email), "plain"))
    msg.attach(MIMEText(_build_password_reset_html(reset_link, to_email), "html"))

    try:
        with smtplib.SMTP(settings.smtp_host, settings.smtp_port, timeout=15) as server:
            server.ehlo()
            if settings.smtp_port != 25:
                server.starttls()
                server.ehlo()
            server.login(settings.smtp_user, settings.smtp_pass)
            server.sendmail(msg["From"], [to_email], msg.as_string())
        logger.info("Password reset email sent to %s", to_email)
        return True
    except Exception:
        logger.exception("Failed to send password reset email to %s", to_email)
        return False


def _login_reminder_links() -> tuple[str | None, str | None]:
    """(vehicles_link, settings_link) built from app_base_url, or (None, None) if unset."""
    base = settings.app_base_url
    if not base:
        return None, None
    base = base.rstrip("/")
    return f"{base}/settings/vehicles", f"{base}/settings"


def _build_login_reminder_html(display_name: str | None, reminder_number: int) -> str:
    """Build a friendly HTML dead-login reminder email."""
    # display_name is user-controlled; escape it before interpolating into HTML.
    greeting = f"Hi {html.escape(display_name)}," if display_name else "Hi there,"
    vehicles_link, settings_link = _login_reminder_links()
    reconnect_href = vehicles_link or "#"
    settings_href = settings_link or "#"
    return f"""\
<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
</head>
<body style="margin:0;padding:0;background-color:#0a0a0f;font-family:'Segoe UI',Roboto,Helvetica,Arial,sans-serif;">
<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background-color:#0a0a0f;">
<tr><td align="center" style="padding:40px 20px;">
<table role="presentation" width="560" cellspacing="0" cellpadding="0" style="background-color:#141419;border-radius:16px;border:1px solid #1e1e2a;overflow:hidden;">

  <!-- Header -->
  <tr><td style="padding:40px 40px 24px;text-align:center;">
    <h1 style="margin:0;font-size:28px;font-weight:700;letter-spacing:-0.5px;">
      <span style="background:linear-gradient(135deg,#00e676,#00bcd4);-webkit-background-clip:text;-webkit-text-fill-color:transparent;">iV</span><span style="color:#e0f7fa;">Drive</span>
    </h1>
    <p style="margin:8px 0 0;font-size:13px;color:#888;text-transform:uppercase;letter-spacing:2px;font-weight:600;">Action Needed</p>
  </td></tr>

  <!-- Divider -->
  <tr><td style="padding:0 40px;">
    <div style="height:1px;background:linear-gradient(90deg,transparent,#1e1e2a,transparent);"></div>
  </td></tr>

  <!-- Body -->
  <tr><td style="padding:32px 40px;">
    <p style="margin:0 0 16px;font-size:16px;color:#c8c8d0;line-height:1.6;">
      {greeting}
    </p>
    <p style="margin:0 0 16px;font-size:15px;color:#c8c8d0;line-height:1.6;">
      iVDrive has stopped collecting your vehicle data because your
      <strong style="color:#e0f7fa;">MyŠkoda login</strong> needs reconnecting. This affects
      only MyŠkoda-login data collection; any separate Public&#8209;API key keeps working on its own.
    </p>
    <p style="margin:0 0 24px;font-size:15px;color:#888;line-height:1.6;">
      To start monitoring again, reconnect your MyŠkoda login under
      <strong style="color:#c8c8d0;">Settings &rarr; Vehicles</strong>. If you no longer use
      iVDrive, you can remove your account from <strong style="color:#c8c8d0;">Settings</strong> instead.
    </p>

    <!-- CTA Button -->
    <table role="presentation" cellspacing="0" cellpadding="0" style="margin:0 auto;">
    <tr><td style="border-radius:10px;background:linear-gradient(135deg,#00e676,#00bcd4);">
      <a href="{reconnect_href}" target="_blank" style="display:inline-block;padding:14px 40px;font-size:16px;font-weight:600;color:#0a0a0f;text-decoration:none;letter-spacing:0.3px;">
        Reconnect MyŠkoda &rarr;
      </a>
    </td></tr>
    </table>

    <p style="margin:28px 0 0;font-size:13px;color:#555;line-height:1.5;text-align:center;">
      Prefer to close your account? Open
      <a href="{settings_href}" target="_blank" style="color:#00bcd4;text-decoration:none;">Settings</a>
      to remove it.<br>
      After repeated reminders, an administrator may remove an inactive account.
    </p>
  </td></tr>

  <!-- Footer -->
  <tr><td style="padding:24px 40px;border-top:1px solid #1e1e2a;">
    <p style="margin:0;font-size:12px;color:#444;text-align:center;">
      &copy; iVDrive &mdash; Premium EV Monitoring
    </p>
  </td></tr>

</table>
</td></tr>
</table>
</body>
</html>"""


def _build_login_reminder_plain(display_name: str | None, reminder_number: int) -> str:
    """Plaintext fallback for the dead-login reminder email."""
    greeting = f"Hi {display_name}," if display_name else "Hi there,"
    vehicles_link, settings_link = _login_reminder_links()
    reconnect_line = (
        f"Reconnect it under Settings -> Vehicles:\n{vehicles_link}\n\n"
        if vehicles_link
        else "Reconnect it under Settings -> Vehicles.\n\n"
    )
    settings_line = (
        f"If you no longer use iVDrive, you can remove your account from Settings:\n{settings_link}\n\n"
        if settings_link
        else "If you no longer use iVDrive, you can remove your account from Settings.\n\n"
    )
    return (
        f"iVDrive — Action Needed\n\n"
        f"{greeting}\n\n"
        f"iVDrive has stopped collecting your vehicle data because your "
        f"MyŠkoda login needs reconnecting. This affects only MyŠkoda-login data "
        f"collection; any separate Public-API key keeps working on its own.\n\n"
        f"{reconnect_line}"
        f"{settings_line}"
        f"After repeated reminders, an administrator may remove an inactive account.\n\n"
        f"— iVDrive"
    )


def send_login_reminder_email(
    to_email: str, display_name: str | None, reminder_number: int
) -> bool:
    """Send a dead-login reminder email. Returns True on success, False on failure.

    Returns **False** when SMTP is not configured: no email went out, so the caller must not
    advance the reminder counter or flag the account (otherwise a self-host without SMTP would
    flag users for removal having never emailed them).
    """
    if not all([settings.smtp_host, settings.smtp_user, settings.smtp_pass]):
        logger.warning(
            "SMTP not configured — login reminder not sent; reminder not counted",
        )
        return False

    msg = MIMEMultipart("alternative")
    msg["Subject"] = "Reconnect your MyŠkoda login to keep iVDrive running"
    msg["From"] = settings.smtp_from or settings.smtp_user
    msg["To"] = to_email

    msg.attach(MIMEText(_build_login_reminder_plain(display_name, reminder_number), "plain"))
    msg.attach(MIMEText(_build_login_reminder_html(display_name, reminder_number), "html"))

    try:
        with smtplib.SMTP(settings.smtp_host, settings.smtp_port, timeout=15) as server:
            server.ehlo()
            if settings.smtp_port != 25:
                server.starttls()
                server.ehlo()
            server.login(settings.smtp_user, settings.smtp_pass)
            server.sendmail(msg["From"], [to_email], msg.as_string())
        logger.info("Login reminder email sent (reminder #%d)", reminder_number)
        return True
    except Exception as exc:
        # Log only the exception class — smtplib errors (e.g. SMTPRecipientsRefused) embed the
        # recipient address, and a full traceback would leak it into the logs.
        logger.warning("Failed to send login reminder email: %s", type(exc).__name__)
        return False


# ── Admin user announcements (templated strike emails) ──────────────────────────────────────────

# The admin picks a template, the UI lists the matching audience, and each rule template carries a
# strike: after MAX_ANNOUNCEMENT_STRIKES the recipient is flagged for one-click admin removal (never
# auto-deleted). The "custom" template never counts a strike. Keys match the audience rules:
#   credentials    -> users with a dead MyŠkoda login or no working Public-API key
#   no_vehicle     -> users who signed in but never added a vehicle
#   finalize_login -> approved invites whose sign-up was never completed (no user yet)
#   custom         -> free-text to any recipient, no strike
MAX_ANNOUNCEMENT_STRIKES = 3

ANNOUNCEMENT_TEMPLATES: dict[str, dict] = {
    "credentials": {
        "subject": "Action needed: update your iVDrive connection",
        "eyebrow": "Action Needed",
        "heading": "Keep your iVDrive data flowing",
        "default_body": (
            "We noticed your iVDrive vehicle connection needs attention — your MyŠkoda login or "
            "API credentials have to be updated before we can collect your data again."
        ),
        "cta_label": "Open Settings",
        "cta_path": "/settings",
        "counts_strike": True,
    },
    "no_vehicle": {
        "subject": "Finish setting up iVDrive — add your vehicle",
        "eyebrow": "Getting Started",
        "heading": "Add your vehicle to begin",
        "default_body": (
            "Your iVDrive account is ready, but there's no vehicle on it yet. Add your car to start "
            "tracking range, charging and trips."
        ),
        "cta_label": "Add a vehicle",
        "cta_path": "/settings",
        "counts_strike": True,
    },
    "finalize_login": {
        "subject": "Your iVDrive invite is waiting — finish signing up",
        "eyebrow": "Invitation",
        "heading": "Finish creating your iVDrive account",
        "default_body": (
            "Your iVDrive access was approved, but your account sign-up was never completed. Finish "
            "it to start monitoring your EV."
        ),
        "cta_label": "Complete sign-up",
        "cta_path": "/login",
        "counts_strike": True,
    },
    "custom": {
        "subject": "A message from iVDrive",
        "eyebrow": "Announcement",
        "heading": "A message from iVDrive",
        "default_body": "",
        "cta_label": None,
        "cta_path": None,
        "counts_strike": False,
    },
}


def announcement_counts_strike(template_key: str) -> bool:
    """True when sending this template advances a strike (the three rule templates, not custom)."""
    return bool(ANNOUNCEMENT_TEMPLATES.get(template_key, {}).get("counts_strike"))


def _announcement_href(path: str | None) -> str | None:
    base = settings.app_base_url
    if not base or not path:
        return None
    return f"{base.rstrip('/')}{path}"


def _body_paragraphs_html(body_text: str) -> str:
    """Admin free text -> escaped HTML paragraphs. Blank lines split paragraphs; newlines break."""
    blocks = [b.strip() for b in body_text.split("\n\n") if b.strip()]
    out = []
    for block in blocks:
        safe = html.escape(block).replace("\n", "<br>")
        out.append(
            f'<p style="margin:0 0 16px;font-size:15px;color:#c8c8d0;line-height:1.6;">{safe}</p>'
        )
    return "\n".join(out)


def _build_announcement_html(
    template_key: str, display_name: str | None, body_text: str, strike: int | None
) -> str:
    tpl = ANNOUNCEMENT_TEMPLATES[template_key]
    greeting = f"Hi {html.escape(display_name)}," if display_name else "Hi there,"
    body_html = _body_paragraphs_html(body_text) or _body_paragraphs_html(tpl["default_body"])
    href = _announcement_href(tpl["cta_path"])
    cta_html = ""
    if tpl["cta_label"] and href:
        cta_html = f"""
    <table role="presentation" cellspacing="0" cellpadding="0" style="margin:0 auto;">
    <tr><td style="border-radius:10px;background:linear-gradient(135deg,#00e676,#00bcd4);">
      <a href="{href}" target="_blank" style="display:inline-block;padding:14px 40px;font-size:16px;font-weight:600;color:#0a0a0f;text-decoration:none;letter-spacing:0.3px;">
        {html.escape(tpl['cta_label'])} &rarr;
      </a>
    </td></tr>
    </table>"""
    strike_html = ""
    if strike is not None:
        strike_html = f"""
    <p style="margin:28px 0 0;font-size:13px;color:#555;line-height:1.5;text-align:center;">
      This is reminder {strike} of {MAX_ANNOUNCEMENT_STRIKES}. After {MAX_ANNOUNCEMENT_STRIKES} unanswered reminders an
      administrator may remove an inactive account from iVDrive.
    </p>"""
    return f"""\
<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
</head>
<body style="margin:0;padding:0;background-color:#0a0a0f;font-family:'Segoe UI',Roboto,Helvetica,Arial,sans-serif;">
<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background-color:#0a0a0f;">
<tr><td align="center" style="padding:40px 20px;">
<table role="presentation" width="560" cellspacing="0" cellpadding="0" style="background-color:#141419;border-radius:16px;border:1px solid #1e1e2a;overflow:hidden;">
  <tr><td style="padding:40px 40px 24px;text-align:center;">
    <h1 style="margin:0;font-size:28px;font-weight:700;letter-spacing:-0.5px;">
      <span style="background:linear-gradient(135deg,#00e676,#00bcd4);-webkit-background-clip:text;-webkit-text-fill-color:transparent;">iV</span><span style="color:#e0f7fa;">Drive</span>
    </h1>
    <p style="margin:8px 0 0;font-size:13px;color:#888;text-transform:uppercase;letter-spacing:2px;font-weight:600;">{html.escape(tpl['eyebrow'])}</p>
  </td></tr>
  <tr><td style="padding:0 40px;">
    <div style="height:1px;background:linear-gradient(90deg,transparent,#1e1e2a,transparent);"></div>
  </td></tr>
  <tr><td style="padding:32px 40px;">
    <p style="margin:0 0 8px;font-size:18px;font-weight:600;color:#e0f7fa;">{html.escape(tpl['heading'])}</p>
    <p style="margin:0 0 16px;font-size:16px;color:#c8c8d0;line-height:1.6;">{greeting}</p>
    {body_html}
    {cta_html}
    {strike_html}
  </td></tr>
  <tr><td style="padding:24px 40px;border-top:1px solid #1e1e2a;">
    <p style="margin:0;font-size:12px;color:#444;text-align:center;">
      &copy; iVDrive &mdash; Premium EV Monitoring
    </p>
  </td></tr>
</table>
</td></tr>
</table>
</body>
</html>"""


def _build_announcement_plain(
    template_key: str, display_name: str | None, body_text: str, strike: int | None
) -> str:
    tpl = ANNOUNCEMENT_TEMPLATES[template_key]
    greeting = f"Hi {display_name}," if display_name else "Hi there,"
    body = (body_text.strip() or tpl["default_body"]).strip()
    href = _announcement_href(tpl["cta_path"])
    cta_line = f"\n\n{tpl['cta_label']}: {href}" if tpl["cta_label"] and href else ""
    strike_line = ""
    if strike is not None:
        strike_line = (
            f"\n\nThis is reminder {strike} of {MAX_ANNOUNCEMENT_STRIKES}. After "
            f"{MAX_ANNOUNCEMENT_STRIKES} unanswered reminders an administrator may remove an "
            f"inactive account from iVDrive."
        )
    return f"iVDrive — {tpl['eyebrow']}\n\n{greeting}\n\n{body}{cta_line}{strike_line}\n\n— iVDrive"


def send_user_announcement_email(
    to_email: str,
    display_name: str | None,
    template_key: str,
    body_text: str = "",
    strike: int | None = None,
) -> bool:
    """Send an admin-composed announcement email. Returns True on success, False on failure.

    Returns **False** when SMTP is not configured (no email went out), so the caller must not
    advance the recipient's strike or flag them for removal. ``strike`` is the reminder number to
    show (None hides the strike footer, e.g. for the custom template).
    """
    tpl = ANNOUNCEMENT_TEMPLATES.get(template_key)
    if tpl is None:
        logger.warning("Unknown announcement template requested")
        return False
    if not all([settings.smtp_host, settings.smtp_user, settings.smtp_pass]):
        logger.warning("SMTP not configured — user announcement not sent; strike not counted")
        return False

    msg = MIMEMultipart("alternative")
    msg["Subject"] = tpl["subject"]
    msg["From"] = settings.smtp_from or settings.smtp_user
    msg["To"] = to_email
    msg.attach(MIMEText(_build_announcement_plain(template_key, display_name, body_text, strike), "plain"))
    msg.attach(MIMEText(_build_announcement_html(template_key, display_name, body_text, strike), "html"))

    try:
        with smtplib.SMTP(settings.smtp_host, settings.smtp_port, timeout=15) as server:
            server.ehlo()
            if settings.smtp_port != 25:
                server.starttls()
                server.ehlo()
            server.login(settings.smtp_user, settings.smtp_pass)
            server.sendmail(msg["From"], [to_email], msg.as_string())
        logger.info("User announcement email sent (template %s)", template_key)
        return True
    except Exception as exc:
        # Log only the exception class — the recipient address must never reach the logs.
        logger.warning("Failed to send user announcement email: %s", type(exc).__name__)
        return False


def send_invite_email(to_email: str, invite_link: str, token: str | None = None) -> bool:
    """Send an invitation email. Returns True on success, False on failure.

    If SMTP is not configured, logs the invite link and returns True
    (graceful degradation for dev/testing).
    """
    if not all([settings.smtp_host, settings.smtp_user, settings.smtp_pass]):
        logger.warning(
            "SMTP not configured — invite link for %s: %s",
            to_email,
            invite_link,
        )
        return True  # non-blocking: admin still sees the link in the response

    msg = MIMEMultipart("alternative")
    msg["Subject"] = "You're Invited to iVDrive"
    msg["From"] = settings.smtp_from or settings.smtp_user
    msg["To"] = to_email

    invite_token = token or _invite_token_from_link(invite_link)
    msg.attach(MIMEText(_build_invite_plain(invite_link, to_email, invite_token), "plain"))
    msg.attach(MIMEText(_build_invite_html(invite_link, to_email, invite_token), "html"))

    try:
        with smtplib.SMTP(settings.smtp_host, settings.smtp_port, timeout=15) as server:
            server.set_debuglevel(1)  # Enable debug output
            server.ehlo()
            if settings.smtp_port != 25:
                server.starttls()
                server.ehlo()
            server.login(settings.smtp_user, settings.smtp_pass)
            server.sendmail(msg["From"], [to_email], msg.as_string())
        logger.info("Invitation email sent to %s", to_email)
        return True
    except Exception:
        logger.exception("Failed to send invitation email to %s", to_email)
        return False
