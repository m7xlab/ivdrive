# Battery Passport (monthly report)

The Battery Passport is the monthly state-of-health report iVDrive emails to a vehicle's owner: an HTML
summary and a two-page PDF attachment. It goes out on the **1st of each month at 09:00 UTC**
from the API container's scheduler.

## What the report contains

- **PDF, page 1**: the SoH as a gauge with its status, usable capacity against the factory figure and the
  confidence in words; key figures (SoH change, loss per year, real-world range, warranty left); the
  12-month SoH history against the fleet-typical path (one month of data shows a "first measurement"
  state, never a "+0.00 %" change); the forecast at 1, 3 and 5 years against the 70 % warranty threshold;
  your loss per year against the fleet average (~1.8 %/yr); the warranty (8 years / 160,000 km, counted
  from the model year) as progress bars.
- **PDF, page 2**: the last 30 days of charging (AC/DC split, energy, average power, a habit score and
  two or three tips), usage (odometer, km driven, consumption), cell balance or range retention when
  measured, anomalies and alerts, the per-method scorecard, DC charging power by state of charge when
  there is room, and how the figures are measured. Sections without data are left out.
- **Email**: the same figures in short (hero, key cards, history, forecast, charging tips), a
  "View full report in iVDrive" button to the vehicle's Battery page (needs `APP_BASE_URL`), and the PDF
  attached. The SoH ring in the hero is an animated GIF sent inline; in Apple Mail and iOS the cards fade
  in and the bars fill (CSS animation, off under "reduce motion"). The email reads the same without
  animation, without CSS and with images blocked.

## Which SoH figure the report uses

The report, and the eligibility check below, read the **v2 combined result**: the latest row of
`battery_health_analytics` with `method = 'combined'`, computed by `battery_health_v2` (the six-method
analysis the Battery SoH page shows, refreshed by the 03:30 UTC daily recompute for vehicles that drove or
charged in the last two days). The confidence of that row is the confidence the tier minimum is checked
against.

The older ops model (`battery_soh_estimates`, method `aggregate`) is **not** used by the report any more.
It still feeds the fleet health card and anomaly alerts. If the two disagree (for example 99.46 % low vs
95.29 % medium), the report shows the v2 figure, which is also what the owner sees on the Battery SoH page.

A combined row with no value means no method produced a measurement; the report treats that as "no
estimate", never as 0 %.

## Eligibility rules

One function decides who gets a report (`evaluate_passport_eligibility` in
`backend/app/services/battery_passport.py`). The monthly job and the Admin UI call the same function, so
what the Admin UI shows is what the job does. A vehicle is skipped when any of these holds, and every
reason that applies is listed:

| Reason | Meaning | What an admin can do |
|---|---|---|
| `pdf_disabled` | The effective tier has `pdf_enabled = false`, or the user's override turns PDF off. | Enable PDF on the tier, or set a per-user override. |
| `no_estimate` | No combined SoH result stored yet, or the latest one has no value. | Open the vehicle's Battery SoH page or run a recompute. |
| `confidence_below_minimum` | The combined result's confidence is below the tier's `min_confidence_required`. | Lower the tier minimum, or wait for more charging data. |
| `smtp_not_configured` | `SMTP_HOST`, `SMTP_USER` and `SMTP_PASS` are not all set. | Configure SMTP in the server environment and restart the API. |
| `already_sent_this_month` | A report was already sent to the owner in this UTC calendar month. | Nothing; the next one goes on the 1st. Test reports do not count. |

Confidence ranks `low < medium < high`; a missing confidence counts as `low`.

## Tiers and overrides

Three tiers live in `battery_tier_configs`: `free`, `plus`, `pro`. The defaults (seeded on install, never
overwritten) are:

| Tier | PDF | Alerts | Minimum confidence |
|---|---|---|---|
| free | off | off | medium |
| plus | on | on | medium |
| pro | on | on | low |

Every user is on `free` unless an override in `battery_user_overrides` says otherwise. An override can set
the tier, force PDF on or off, force alerts on or off, and carry a note. A field left empty means "use the
tier default". There is no billing: the price column is a placeholder.

## Admin UI

**Admin → Battery Passport** (superusers only) shows:

- **Tier configuration**: edit PDF, alerts, resale calculator, estimate frequency, minimum confidence,
  price and description per tier.
- **Users**: one row per vehicle with the effective tier, PDF setting and where each comes from (tier or
  override), the latest v2 SoH and confidence, and the eligibility verdict. Set or clear an override from
  the row.
- **Eligibility**: pick a vehicle to see every reason it would be skipped, in plain language, with the
  figures the decision used.
- **Send test report**: runs the same eligibility check and, if it passes, emails the PDF to **your own
  address** (the signed-in admin), not the owner's. If it does not pass, nothing is sent and the reasons
  are returned. The rules are never bypassed. A test send is listed in the history with a "test" mark and
  does not count as the owner's report for the month.
- **Report history**: what was sent, when, for which user and vehicle, owner report or test, who
  triggered it, PDF size, and whether a download link was included.

## API (superuser)

All under `/api/v1/admin/battery`:

| Method | Path | Purpose |
|---|---|---|
| GET | `/tier-configs` | List tiers |
| PUT | `/tier-configs/{tier}` | Edit a tier |
| GET | `/users` | Users with effective tier, override, latest SoH and eligibility |
| PUT | `/users/{user_id}` | Set an override; a field sent as `null` clears that field |
| DELETE | `/users/{user_id}/override` | Remove the override |
| GET | `/vehicles/{vehicle_id}/eligibility` | Eligibility with reasons |
| GET | `/reports` | Report history (`?include_tests=false` to hide test sends) |
| POST | `/vehicles/{vehicle_id}/test-report` | Same eligibility; emails the PDF to the admin |

## Self-hosting notes

- SMTP: set `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS` and `SMTP_FROM` in `.env`. Without them the
  report is skipped with `smtp_not_configured` (earlier versions logged a "would send" line and moved on).
- Fresh installs made with `init_db` get the tier rows seeded at install and at API start. Installs that
  ran the migrations already have them.
- Object storage (`BATTERY_PASSPORTS_BUCKET`) is optional: with it the email also carries a 7-day download
  link; without it the PDF is attached only.
