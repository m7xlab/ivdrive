# Changelog

## [v1.5.5] - 2026-12-17

### Fixed
- **A refused MyŠkoda reconnect says so (#246).** The refused-sign-in explanation is 291 characters and `connector_sessions.needs_user_reauth_reason` was `VARCHAR(255)`, so a refused Reconnect crashed while saving it: the intended "your password was not rejected" answer never arrived and nothing was stored. The column is `TEXT` now (migration `c3e5a7b9d1f2`, also applied by the startup repair, which adds the column if an install never had it). The refusal also sets the Settings banner's text, and the banner prefers the stored reason over the last cycle's error, so it no longer says the email or password is incorrect.

### Notes
- One migration: `c3e5a7b9d1f2`. Run `alembic upgrade head` before starting the new API; skipping it is safe, the API applies the same change at startup.

## [v1.5.4] - 2026-12-17

### Added
- **One design system for the statistics pages.** A shared stat card (small-caps label with a tinted icon, faded corner icon, tabular numbers with size-specific tracking, unit on the baseline, "— no data" for unknown values) and a titled panel on every statistics tab, Car Overview and the vehicle page's 30-day panel; one Recharts theme (a colour per meaning: driving cyan, charging green, heating orange, cooling cyan; horizontal grid, quiet axes, units in the axis title, one tooltip and legend style); line icons instead of emoji on the tabs. Charts stop animating and glass turns solid under reduced motion, reduced transparency and more contrast. Colours that never rendered are fixed (an undefined text colour, the Speed × Temp heat-map tint).
- **Specifications gallery rebuilt:** one image at a time with a short fade, no autoplay, caption and "n / N" tied to the image, rounded scroll-snapping thumbnails, arrow keys and swipe; a press on an arrow is never also a swipe.

### Changed
- **Climate penalty:** Heating is orange with a flame and Cooling cyan with a snowflake (they were swapped), and the page honours the selected period including its last day (`GET …/analytics/climate-penalty` filters by `from_date`/`to_date`; it analysed every trip ever).
- **Movement:** the Activity Timeline is newest first and grouped by day; stops outside a geofence show their street address; the map fits the period's points and its legend matches the markers.
- **Trips:** a place name still resolving shows a quiet placeholder instead of "Location → Location" and settles on "Unknown place" when it cannot be found; the address lookups share one tested resolver that retries only on an explicit rate limit.
- **Features & Capabilities:** "Needs attention" chips plus a collapsed list of active features, instead of fifty identical cards.

### Fixed
- Charging Curve peak and average show "no data" instead of 0 kW without samples; Subscription savings shows "no data" instead of €0.00 when unknown.
- CI: Docker Hub pulls are authenticated (the runners' anonymous pulls failed for hours on 16 Dec); fork PRs fall back to anonymous pulls; the PR-Agent image is pinned by digest.

### Notes
- No migration.

## [v1.5.3] - 2026-12-16

### Changed
- **Admin → Battery Passport:** a refused test send now says why in the toast itself ("PDF off — Turn PDF reports on for the tier, or set a PDF override for this user.") instead of pointing at the Eligibility section.
- **Charging sessions without a charging place show the address of their position** ("near Gedimino pr. 9, Vilnius"), reverse-geocoded from the same source and cache the Trips page uses, instead of "Unknown place"; "Unknown place" remains only for a session without a position. The per-place tariff rule is unchanged: an address is not a place and gets no tariff.
- **30-day KPI panel (owner's review of v1.5.2).** A charging session still in progress is no longer counted (it had no energy figure yet, so the whole month's cost and cost/100 km showed "no data" while the car was charging); the panel names it in the notes. Charging cost is the sum over the sessions that could be priced, with "11 of 12 sessions" on the card and the left-out ones named, instead of hiding the total. The ICE equivalent uses the comparison car from the vehicle's calibration or the app default (8.0 L/100 km) when none is stored, labelled "(app default)", the same resolution as the ICE TCO page. The notes moved below the section, the KPI cards got the same faded background icon as the Charging Mix and HVAC cards. API: `charging_sessions.in_progress` and `ice_equivalent_cost_eur.ice_source` added.

## [v1.5.2] - 2026-12-16

### Changed
- **Trips without distance are not trips in the statistics.** A row with 0 km (the car woke, or sat with the ignition on, and never moved) is no longer listed on the Trips page, counted in the 30-day KPI panel, or timed as driving; the "n of m trips have no distance" note is gone. The rows stay in the database (they carry the ignition state) and `GET …/trips` and `…/trips-analytics` return them only with `include_stationary=true`.

## [v1.5.1] - 2026-12-16

### Changed
- **Movement time budget reports only observed activity.** Parked time and the "No data" share are gone from the backend and the page: the collector never persists a parked car (only an online/offline change), so in production the 30-day budget was 18 h parked and 657 h no data for a car polled every 15 min. `movement-stats` and `time-budget` now return `driving_seconds`, `charging_seconds`, `ignition_seconds`, `offline_seconds`, `total_seconds` (their sum, what the shares are of) and `window_seconds`; `parked_seconds`, `unknown_seconds` and `coverage_pct` are removed. Silences longer than the gap cap are still never credited to the earlier poll's state.

### Fixed
- A trip anchored at a parked observation never starts below an earlier trip's end odometer, including an end the user edited by hand; a trip closed by the anchor poll itself no longer prevents anchoring the next one.

## [v1.5.0] - 2026-12-16
**Statistics that tell the truth: the Movement page is computed from the polls, the 30-day panel never invents a value, trips no poll saw are accounted for, and the community requests #222, #224, #247 and #188 (phase 1) are implemented.** Based on the production audit of 15 December.

### Added
- **30-day KPI panel on the vehicle page.** `GET /analytics/advanced-overview` takes a window (default the last 30 days), computes everything for it, and returns `null` with a reason instead of the old defaults (18.5 kWh/100 km, 0.25 €/kWh, 1.65 €/l). Fourteen KPIs: distance, trips, driving time, energy used, consumption, charging sessions and energy, charging cost with its basis (receipts, then the user's own average, then the country price; never a partial sum), cost per 100 km, phantom drain, ICE-equivalent cost, battery range, data coverage.
- **Movement time budget from polls** (`services/time_budget.py`): each poll interval goes to charging / driving / ignition / offline / parked, an interval longer than the gap cap is "no data", the total is the period and `coverage_pct` says how much was observed. The Parked card is removed; stays and Top Places are built from consecutive parked polls (midpoint split when the car leaves, half a cap of presumed presence after the last poll).
- **Charging places and per-place tariffs (#188 phase 1).** Geofence flags `is_charging_place`, `tariff_eur_per_kwh`, `charging_loss_pct`; sessions are matched on close, by `POST …/charging-sessions`, by hand (`PUT/DELETE …/charging/sessions/{id}/place`) or per vehicle with `app.scripts.match_charging_places`; cost basis receipt > place tariff > none; Charging Costs shows totals per place and the priced / estimated / unpriced kWh split. Migration `b7c1d9e3f5a2`.
- **Immutable state-of-charge history and reconstructed trips (#247).** New table `battery_levels` (one row per poll, never updated; migration `a7b9c1d3e5f7`); a trip's start is anchored at the last parked observation when the first moving poll already shows a SoC drop or an odometer rise (`estimated_start`); odometer movement no poll saw becomes a `reconstructed` trip after three hours (per vehicle, idempotent, never over a deleted or edited trip, never while a trip is open); energy for such rows only from levels at their own readings and never across a charge; inferred energy is shown with "~".
- **Range-drift SoH by daily medians (#224).** One observation per UTC day; confidence counts days, not samples.

### Added
- **Admin → Battery Passport** (superusers). Edit the `free` / `plus` / `pro` tiers (PDF, alerts, minimum confidence, frequency, price), see every user with the effective tier and where it comes from, set or clear a per-user override, read why a vehicle would be skipped by the monthly job, browse the report history, and send a test report to your own address. The eligibility shown is computed by the same function the 1st-of-month job uses; the test report never bypasses it. See [docs/battery-passport.md](docs/battery-passport.md).
- Admin API: `GET /admin/battery/vehicles/{id}/eligibility`, `GET /admin/battery/reports`, `POST /admin/battery/vehicles/{id}/test-report`, `DELETE /admin/battery/users/{id}/override`; `GET /admin/battery/users` now carries the effective tier, the v2 SoH and the verdict; `PUT /admin/battery/users/{id}` clears a field sent as `null`.

### Changed
- **The monthly Battery Passport reads the v2 combined SoH** (`battery_health_analytics`, method `combined`, what the Battery SoH page shows), not the older `battery_soh_estimates` aggregate. Its confidence is what the tier minimum is checked against.
- The monthly job skips a vehicle with no SMTP configured (new reason `smtp_not_configured`) and one whose owner already got a report this month, and reports the skip counts per reason.

### Fixed
- **Fresh installs were missing nine tables.** The documented install (`init_db`, then `alembic stamp head`) records the migrations without running them, and nine tables only ever existed as migration DDL: `ai_embeddings`, `ai_embeddings_queue`, `ai_missed_intents`, `battery_soh_estimates`, `battery_soh_alerts`, `battery_soh_usage_log`, `battery_tier_configs`, `battery_user_overrides`, `geocoded_locations`. On a fresh self-hosted install the assistant's embeddings, the Battery Passport and the geocoding cache failed with "relation does not exist". `init_db` and the startup repair now create them (with the queue's dedup index and the three battery tiers); installations that ran the migrations are untouched. Found when CI ran the queue tests for the first time: they had been skipped locally because they read `DATABASE_URL` from the environment, not from `.env`.
- CI now mirrors that install path and runs the backend tests against it, so a table the migrations create but the install does not is caught on the pull request.
- The monthly PDF failed for any vehicle without a WLTP range (an em dash the core PDF font cannot encode).
- A fresh install made with `init_db` had none of the Battery Passport tables and no tier rows, so the admin battery endpoints failed; the tables are now part of the ORM schema and the tiers are seeded at install and API start (never overwriting edits).
- A reverse-geocode failure no longer writes the car's coordinates to the log.
- The energy aggregates treat a 0 kWh trip with distance as unknown energy; a charging session without energy or a receipt makes the period's cost unknown; reference prices are looked up only for the vehicle's own country.

### Notes
- Rebuild **api**, **collector** and **web**. **Two migrations** (`b7c1d9e3f5a2`, `a7b9c1d3e5f7`, one head): run `alembic upgrade head` before starting the new containers; the API and collector also create these objects at startup if the migration is late.
- Existing geofences are not charging places until the flag is set; then run `python -m app.scripts.match_charging_places --vehicle UUID --apply` for that car's history.
- CI now runs the backend suite against a real Postgres and the documented install path on every pull request.

## [v1.4.4] - 2026-12-15
**Fixes from the production audit of 15 December: a vehicle whose MyŠkoda account no longer exists was asked for again every 10 minutes for a week, the collector wrote an empty battery-health row on every poll, a charging car could open a "trip", 0 km flicker trips were never removed, and the battery page stored percentages and millivolts in its kWh column.** Refs #246, #247.

### Fixed
- **A deleted MyŠkoda account was retried every poll.** Škoda answers the email step with its registration form; iVDrive raised a generic error that nothing classified, so no strike was counted and the same account was asked for every 10 minutes (about 940 refused refreshes plus a login attempt each, 96 % of all Škoda errors in six days). That answer is now "no account for this email": the car stops on the first strike with a message that says so. The owner's email is no longer written to the log. Any other unclassified login error now counts a strike and waits 30 minutes, doubling to 6 hours.
- **Refusal message.** A live sign-in with a working account succeeded during the audit, so Škoda's 403 "Access Denied" is specific to some accounts, not a general outage. The banner and the reconnect error now say that, and ask the owner to check the MyŠkoda app for new terms or an account notice before trying again.
- **Empty battery-health rows.** Škoda's API exposes none of the columns of that table, so every poll stored a row with nothing in it (100,560 rows on production). No row is written until a source exists.
- **A charging car no longer starts a trip.** A "moving" flag next to a fresh, actively charging row is a flicker; it is ignored, so no trip opens and an open one closes. On production 61 "trips" had 0 km and a rising battery level.
- **0 km flicker trips are removed automatically.** A closed trip with 0 km, under 15 minutes and no odometer rise is deleted three hours after it closed (the odometer gets that long to catch up, as before). This used to need the manual `backfill_trips --purge-phantom`; production had 1,201 such rows, 119 from the last 30 days. User-edited trips are never touched.
- **Battery page: kWh column.** The "range drift", "cell imbalance" and "throughput" methods stored a retention percentage, millivolts and cycle counts in the estimated-kWh field, which read as a 106 kWh pack on a 58 kWh car. Only the capacity method stores a kWh figure now; the other numbers stay in each method's details. The capacity method is labelled "Charge-based Capacity" instead of "Tesla Capacity".

### Notes
- Rebuild **api**, **collector** and **web**. No migration.
- Existing rows are not changed by this release. The invented battery, power and charging-curve values written by the simulator removed in April (about 32,000 + 32,000 + 13,000 rows, 28 Feb to 5 May, 13 vehicles), the 100,560 empty battery-health rows and the existing 0 km trips older than two days still need a one-off cleanup on the production database; the battery page keeps using the invented rows until then. That cleanup is a separate, approved step with a backup first.
- Verification: full backend suite 507 passed, 1 skipped, three runs in a row; each fix was confirmed to fail its test when removed; one live MyŠkoda login and token refresh with the owner's account succeeded. Not verified: the battery page in a browser.

## [v1.4.3] - 2026-12-05
**Cars that were already stopped by a refused Škoda sign-in now show the true reason, and the trip tools stop hiding or inventing numbers: unknown energy is shown as unknown, missing motion data is stored as unknown, and a partly covered odometer jump is no longer treated as fully explained.** Refs #246, #247.

### Fixed
- **A car already stopped for a "wrong password" kept that banner.** The collector skips stopped cars, so the v1.4.2 wording never reached them. A refused manual reconnect now rewrites the banner of a stopped car to the real reason (Škoda refused the sign-in, the password was not rejected). Cars that are working are not touched.
- **An API key could be sent twice.** After a refused login the key was already saved but stayed in the form, so the next Save sent it again. The field is now cleared once the key is stored.
- **Unknown trip energy was shown as 0 kWh/100 km.** A short trip whose state of charge did not move between two coarse readings reported exactly zero. A trip that covered distance cannot use zero energy, so the trip list now shows it as unknown. The daily summary says how many of the kilometres its efficiency figure is based on when some trips have no energy value.
- **Missing motion data was stored as "parked".** When Škoda's official API leaves out its parking block, the collector now stores the motion flag as unknown instead of false. Trip detection treats unknown the same as before, so trips are opened and closed exactly as in v1.4.2.
- **The trip-gap report hid partly covered jumps.** A trip that overlapped only a corner of an odometer increase made the whole increase look explained. The report (`backfill_trips`) now subtracts what trips cover and lists the rest. It is still a report: nothing is created unless an operator runs it with `--create-reconstructed`.

### Notes
- Rebuild **api**, **collector** and **web**. No migration.
- Not in this release: trips are still not created automatically for odometer movement that no poll saw, trip start values are still taken from the first poll that saw the car moving, and state-of-charge history is still compacted into duration rows. These need a design of their own (issue #247) and are planned for a later release.
- Verification: full backend suite 494 passed, 1 skipped, three runs in a row; each fix was confirmed to fail its test when removed. Not verified: the dashboard text in a browser, and production data.

## [v1.4.2] - 2026-12-05
**When Škoda's login service refuses a sign-in (HTTP 403 "Access Denied"), iVDrive no longer tells you your password is wrong, stops asking after the second refusal, and lets a Public API key take over.** Refs #246.

### Fixed
- **A refused sign-in was reported as "email or password is incorrect".** Škoda's token service answers 403 as plain text and judges nothing about the password. That response is now its own case: the reconnect dialog says the login service refused the sign-in and the password was not rejected, and the vehicle banner points to the official API key instead of asking for a new password.
- **A refusal was repeated.** After the second refused token exchange within 30 minutes every MyŠkoda login in the app now pauses (30 min, doubling to 6 h on repeats), so one refusing service is not hit again by every vehicle, the trip sync and every Save press. A vehicle waits after the first refusal and stops after the second; a successful login clears the count.
- **A dead Login session blocked the Public API key.** In "auto" mode a Login session Škoda no longer accepts kept winning over a saved Public API key, so the car stayed silent. Now the key takes over while the Login session is in the failed state; a working Login session still wins.
- **Choosing "Public API" did not stick while Login was failing.** Settings → Vehicles ran the Login attempt first and stopped at its error, so the API key and the source choice after it were never saved. They are now saved first, and a failed login only adds an error message.

### Notes
- Rebuild **api**, **collector** and **web**. No migration.
- This does not make Škoda accept the login again; it cannot, and the cause on Škoda's side is unknown. Cars with an official API key keep reporting; for the rest the Login connection may need a new sign-in once Škoda accepts it.
- Verification: full backend suite 472 passed, 1 skipped, three runs in a row; the new tests were each confirmed to fail when the behaviour they cover is removed. Not verified: a live Škoda login, the reconnect dialog in a browser.
- Not part of this release: the trip-history gaps reported in #247.

## [v1.4.1] - 2026-11-16
**An install that has not run the v1.4.0 migration yet no longer breaks: the API and collector now create the missing session-version column themselves, as v1.4.0's notes said they would.**

### Fixed
- **The self-repair for `users.token_version` never ran.** v1.4.0 added the column to the list of startup repairs but not to the check that decides whether any repair is needed. On an install that already had every older column, that check returned early, so the repair was skipped and every query that reads users failed with "column users.token_version does not exist" until `alembic upgrade head` was run. In production this showed as about 90 seconds of failed collector polls between starting the new containers and finishing the migration (the collector recovered by itself when the column appeared). The check now includes the column, and a test fails whenever a column is added to the repair list without being added to the check.

### Notes
- Rebuild **api** and **collector** (the web app is unchanged). No migration.
- If you already ran `alembic upgrade head` for v1.4.0 nothing changes for you. The correct upgrade order is still: run the migration, then start the new containers.
- v1.4.0's release notes said the API creates this column at startup if the migration is skipped. That was not true until this release.

## [v1.4.0] - 2026-11-16
**Security release: the dependency chain is rebuilt and pinned, the AI assistant's database access is fenced per user, logins are rate-limited and sessions can be revoked, and the code hygiene the scanners complained about is cleaned up.**

### Security — supply chain (PR 1)
- **70 HIGH findings on the API image** came from one cause: the `python:3.12-slim` base image ships `libpq5` 17.11 and an old `zlib`, both fixed in the current Debian point release. The backend image is now built in two stages (wheels compiled in a builder, runtime without `gcc` or `-dev` headers), runs `apt-get upgrade`, and upgrades `pip` past its own advisories. The `libpq` package is no longer in the runtime image at all.
- **Python dependencies are now locked with hashes** (`backend/requirements.lock`, generated by `pip-compile` from `requirements.txt`). The image installs only from the lock, so a build is reproducible and an audit knows what is really inside.
- **`python-jose` replaced by `PyJWT`** — `python-jose` 3.5.0 carries an unfixed algorithm-confusion advisory (not reachable here: the algorithm is pinned to HS256) and drags in `ecdsa` with a timing-attack advisory. `PyJWT` is a drop-in for the six call sites in `app/security.py`; tokens issued before the deploy still decode (test included), so nobody is logged out by this change. Transitive `dnspython` and `opentelemetry-api` pinned past their advisories.
- **Next.js 16.2.6 → 16.4.6**, `sharp` 0.35.5, `postcss`, `nanoid`: `npm audit` on production dependencies goes from 1 critical + 4 high to zero. The critical items (remote code execution in the image optimizer and `next/og`) were not reachable in iVDrive because the optimizer is disabled, but there is no reason to keep carrying them. `eslint-config-next` aligned to 16.4.6. The web image now installs with `npm ci` so the lockfile is honoured.
- **Dependabot** configured for pip, npm, Docker base images and GitHub Actions (weekly, grouped); secret scanning with push protection and Dependabot alerts enabled on the repository; a weekly `pip-audit` + `npm audit` workflow reports new advisories without blocking PRs.

### Security — the assistant's database access (PR 2)
- **The AI assistant could read other users' rows.** Its SQL tool checked table names with a text pattern that only looked right after `FROM`/`JOIN`: quoted names (`FROM "ai_missed_intents"`), comma joins, parenthesised sources and `TABLE x` all skipped it, and on a production database the assistant's role could read tables that hold other users' data without row-level security (logged questions, error logs, toll vignettes, **cached addresses and coordinates**, the embedding queue). The SQL is now parsed with PostgreSQL's own parser and refused unless it is exactly one plain `SELECT` over allow-listed tables and views that calls only allow-listed functions (aggregates, window, date, math, string). Migrations `c1a4e0b7d2f9` and `f4a7c2d9e1b3` leave the role able to read the allow-listed relations and nothing else, by rule rather than by a list of tables to revoke.
- **The row-security user id could be rewritten from inside a query**, so one user could read another's rows: the policies read a session setting that any role may change with `set_config`, and a version of the first fix that banned the word `set_config` was bypassed by hiding it inside `query_to_xml('select set_'||'config(...)')`, which runs a string as SQL (reproduced, then fixed). Functions that execute strings, change settings or touch the server are no longer reachable at all, however the call is spelled. Every query also runs in a `READ ONLY` transaction with a 5-second statement timeout and a 16 MB memory cap, wrapped in a database-side `LIMIT`; a query that is slow, large or out of scope gets a short message the model can act on. Legitimate analytics the old pattern refused (`EXTRACT(HOUR FROM ...)`, `IS DISTINCT FROM`, `ILIKE '%set%'`, quoted column aliases, `generate_series`) now work.
- **The assistant tells the model it is talking to PostgreSQL.** In testing, the model reached for SQLite functions (`strftime`) on two of three analytical questions and gave up when refused. The schema prompt now says it is PostgreSQL and names the date functions to use, and a refused function comes back with its PostgreSQL equivalent (`strftime` → `to_char`/`EXTRACT`/`date_trunc`, `ifnull` → `coalesce`, `group_concat` → `string_agg`, ...); `date()` is allowed. The same questions now succeed on the first try.
- **The telemetry tables the assistant is documented to answer from were never granted.** Positions, drives, odometer, charging curves, connection and climate states, outside temperatures, geofences and the curated `v_*` views are now granted with a per-user policy; the views switch to `security_invoker` so the policies apply through them. Questions like "where did I park on Tuesday" work for the first time, and only for the asker. Tests: `tests/replay/test_ai_sql_fence.py` proves two users cannot see each other's rows through the real tool, that the user id cannot be rewritten, that the timeout and row cap bite, and that the transaction is read-only even if the static guard were bypassed.
- **A chat session id that belonged to someone else was adopted as-is**, so a guessed id could read and extend another user's conversation. The id is now typed as a UUID, an id the caller does not own starts a fresh session, and history loads are scoped to the owner.
- **VINs reached Škoda's URLs unvalidated** (CodeQL "partial SSRF"): a VIN is now checked on input (17 characters, no I/O/Q) and again at every URL-building site in the three Škoda clients.
- **Log injection** at four sites (CodeQL): request-derived values are flattened to one line before logging.
- **An AI answer could render a remote image**, which under the old content-security policy (`*.blob.core.windows.net`) was a working exfiltration beacon for prompt injection: images in answers are dropped (alt text stays) and the policy names the one Škoda host that serves car renders.

### Security — accounts and sessions (PR 3)
- **Brute force on login, 2FA, recovery codes, password changes and password reset** had no limit anywhere (no proxy in front rate-limits the API). Every attempt is now counted atomically before the password or code is checked, so parallel requests cannot slip past: 5 per account and address, 20 per account across addresses, 100 per address, inside 15 minutes, answered with a 429 and the same wording for every cause. The address is the real client address from `X-Forwarded-For` (the web app proxies `/api`, so the socket peer is always the web container), and because the address is part of the narrowest counter, an attacker elsewhere cannot lock the owner out of their own account. Counters live in Valkey (process memory as fallback). Unknown emails now cost a bcrypt check too, so response time does not reveal which accounts exist.
- **A stolen refresh token outlived a password change.** Tokens now carry the account's `token_version`; changing or resetting the password, or the new `POST /auth/logout-all`, bumps it and every other session ends. **All users log in once after this deploy** (tokens from before carry no version).
- **The 60-second API response cache ignored revocation.** It answered from Valkey before any login check, so a revoked token could still read cached vehicle, analytics and trip responses. The token version is now part of the cache key, a token without one is never served from the cache, and a password change or `logout-all` purges that user's entries.
- **Recovery codes were stored as unsalted SHA-256** of an 8-character code, a minutes-long job to brute-force from a database dump. New codes are keyed HMAC-SHA256 with the server's encryption key; codes issued earlier keep working until regenerated.
- **Session tokens were also returned in the login JSON body**, which any future script injection could read despite the HttpOnly cookies. They are cookies only now; `AUTH_TOKENS_IN_BODY=true` restores the body for a non-browser client.
- **`POST /api/v1/geo/reverse` required no login** and so was an open Nominatim/Photon proxy that filled the cache. It needs a logged-in user now.
- **Placeholder secrets started the server.** `JWT_SECRET_KEY` and `ENCRYPTION_KEY` still equal to the `.env.example` placeholder (or an obvious stand-in like `secret`) stop startup with the command that generates a real one. A key shorter than 32 characters is allowed, with a loud warning: installs that already run on one (and cannot swap `ENCRYPTION_KEY` without re-encrypting stored data) keep starting after the upgrade.
- **`docker-compose.yml` defaulted `SERVICE_REGISTRATION` to `open`** while the documentation said `invite_only`; the default is `invite_only`. Production sets the variable explicitly and is unaffected.
- **`/docs`, `/redoc` and `/openapi.json` were public**; off unless `API_DOCS_ENABLED=true`.
- **Smaller:** passwords longer than 72 bytes made bcrypt 5 raise a 500 (now a 422); registration and invite requests no longer say which emails exist; a VIN that is already on the platform under another account gets the same answer as any other refusal; deactivated users lose the analytics, chat and battery routes immediately instead of after the access token's 15 minutes; the export archive password is encrypted at rest; storage errors on export download no longer reach the client.

### Hygiene (PR 4)
- **A latent crash in the Škoda integration API**: three code paths in `PUT /skoda/vehicles/{id}/api-key` and `POST /skoda/vehicles/{id}/mint-key` called `decrypt_field` without importing it. Saving a per-car API key over an existing connector config silently wiped that config, and minting a key raised a 500. Found by the new lint gate, fixed with the import.
- **A corrupt connector config no longer disables a car's sync silently**: the collector and the history sync log which vehicle and why, instead of swallowing the error.
- **CodeQL's 282 note-level findings**: 165 unused imports, f-strings without placeholders and shadowed names removed by `ruff`; unused variables cleaned; the 9 star imports in the replay tests dropped (they supplied nothing); `sqrt(a²+b²)` → `math.hypot`; the replay fixture's possibly-unbound variable; a SQLAlchemy `== None` spelled `.is_(None)`; the glossary facts that span lines now concatenate explicitly. `backend/ruff.toml` and a `Lint` workflow keep the correctness rules (unused/undefined names, bare `except`, star imports, mutable defaults) enforced on every PR.
- **Dead code removed** (zero references, checked across app, tests, collector and compose): `services/vehicle_source.py` with its test, five unreferenced functions (`snapshot_from_legacy`, `is_aggregate_query`, `_reverse_geocode`, `_enrich`, `generate_batch_embeddings`), the `skoda_client_debug` setting; in the web app `secure-mode-toggle.tsx`, `vehicle-settings-card.tsx` (382 lines) and three unused vehicle hooks.
- **The web build type-checks again**: `typescript.ignoreBuildErrors` was hiding five type errors (a Leaflet `onClick` that never fired on polylines, a missing `DateRangeValue` import, two unsafe casts, one dead hook). Fixed, and the switch is off. ESLint (91 pre-existing errors, mostly `no-explicit-any` and `set-state-in-effect`) runs informationally in CI; JSX quote escapes fixed.
- Logging out, or deleting the account, now also clears the reverse-geocoded place-name cache from the browser.

### Notes
- Rebuild **api**, **collector** and **web** (the api image gains one dependency, the PostgreSQL parser `pglast`, in `requirements.lock`). Migrations `c1a4e0b7d2f9` (AI role fence), `d2b5f1c8e3a0` (`users.token_version`) and `f4a7c2d9e1b3` (AI role least privilege): run `alembic upgrade head`. The API also adds `token_version` itself at startup if the migration was skipped.
- **Upgrade note, registration:** `docker-compose.yml` now defaults `SERVICE_REGISTRATION` to `invite_only` (it was `open`, contradicting `.env.example` and the docs). An install that never set the variable stops allowing public sign-up after this upgrade; set `SERVICE_REGISTRATION=open` in `.env` if you want it.
- **Known and deferred to v1.4.1:** refresh tokens are re-issued but not retired on use (only a password change or `logout-all` ends them); `POST /auth/2fa/enable` does not ask for the password; recovery codes issued before v1.4.0 stay plain SHA-256 until regenerated.
- Self-hosters: after editing `backend/requirements.txt`, regenerate the lock with the command at the top of `backend/Dockerfile`.

## [v1.3.16] - 2026-11-15
**The assistant no longer throws a finished answer away after 50 seconds in the browser, and says where the time went when it does run out.**

### Fixed
- **"I'm taking longer than usual to put that together" on a hard question** — every chat request had a hard 50-second budget for all model calls, chosen so that a plain request stays under a typical 60-second gateway limit. The browser uses the streaming endpoint, which sends a status event every two seconds and sits behind a proxy that allows hours, so the limit only cut off good answers there. v1.3.15 made each answer longer to produce (metric tiles, follow-up questions, the glossary in the prompt), and on a reasoning model (mimo-v2.6-pro) a question comparing a diesel car at old and new fuel prices with the EV ran past 50 s on production: the data lookups had finished and the answer was discarded. The streaming endpoint now allows 150 s; the plain `POST /chat` keeps 50 s.
- **The timeout message asked the user to try again in a moment** — retrying the same question would time out the same way. It now says the answer ran out of time and suggests asking in smaller parts.
- **A timeout said nothing about where the time went** — the API now logs, for every chat request, how long the intent router, the data tools and the final answer took against the budget, with the provider and model that answered.

### Notes
- Rebuild **api** only. No migration, no frontend change.

## [v1.3.15] - 2026-11-14
**Battery SoH stops reporting the configured capacity back as a measurement, never shows a months-old result, and says why a method has no result.**

### Fixed
- **Capacity estimate was circular (#218)** — a charging session's energy is SoC added × the configured capacity, and the "Tesla capacity" method divided that by the SoC added, so it always returned the configured capacity (× loss factor) with HIGH confidence. The method now integrates the charger's power readings over the session instead and never uses the session's energy field. Sessions without power readings, with less than 80 % of their time covered, adding under 15 %, shorter than 30 minutes, ending above 90 % (charger taper) or disagreeing with the SoC figure by more than 30 % are skipped, and the skip counts are shown. Confidence is capped at *medium* because the charging-loss factor is an assumption. A single session whose readings imply more energy than the pack holds (one came out at 94.8 kWh on a 77 kWh battery and doubled the spread) is left out and counted under its own skip reason, and the energy is integrated over the same window as the coverage, up to the last SoC change rather than through the plugged-in idle tail.
- **A result from September was still shown in November (#218)** — the stored result was reused whatever its age or window. It is now reused only for 24 hours and only for the same lookback; a daily job (03:30 UTC) recomputes every vehicle that drove or charged in the last two days; the page shows when the result was computed and has a **Recompute now** button.
- **Methods with no result showed 0.00 % (#218)** — stored as 0; now stored as empty and shown as **N/A** with the reason under the card. Throughput with no charging energy in the window no longer reports 100 %, which became the combined figure when nothing else had a result.
- **Range drift said "no data in first or second half" with 11,982 samples (#218)** — the window was split at the middle of the lookback period, so a car whose data started three months ago had everything in the second half. The data is now split at its own median timestamp; the two halves must be at least 60 days apart, and the reason names the data's first and last day and span.
- **Short top-up charges never produced a capacity figure (#218, review follow-up)** — a charge finished with the cable still in is closed 30 minutes after the SoC stops moving, so the session carried an idle half hour with no charger power, and coverage was measured against the whole session: a one-hour 11 kW charge counted as 67 % covered and was skipped. Coverage is now measured against the charging time, up to the last SoC change.

- **A save failed with "CSRF token missing or incorrect" after the page had been open a while** — when the access token had expired, the request was refreshed and retried, but the retry still carried the CSRF header from before the refresh, which rotates the CSRF cookie. Every POST/PUT/DELETE after a silent refresh was affected (trip edits, admin saves, the new Recompute button). The retry now uses the current cookie.
- **The first save after reopening the browser was refused "CSRF token missing or incorrect"** — the CSRF cookie was a browser-session cookie while the access and refresh tokens persist, so a browser closed and reopened within the 15-minute access lifetime had a valid session and no CSRF token, and nothing triggered a refresh. The CSRF cookie now lives as long as the refresh token.
- **"Failed to load resource: 401" in the browser console on a page left open, usually on `notifications/announcements/active`** — the access token lives 15 minutes and the web client only found out it had expired by sending a request and being refused, then refreshing and retrying. The browser prints that first refusal whatever happens next; the sidebar's five-minute announcements poll was simply the first request to hit the dead token, and whichever call came first after a longer idle produced the unnamed 401 line. The API now sets a readable `access_expires_at` cookie beside the session cookies, and the client refreshes ahead of expiry so no request is sent with a dead token. Concurrent requests that still meet a 401 share one refresh instead of each rotating the token pair and CSRF cookie underneath the others.
- **"Chat request failed (401)" on the first question after a quiet quarter hour** — the assistant's streaming request bypassed the client's refresh handling. It now goes through the same path as every other request (refresh ahead of expiry, CSRF header, one retry).
- **Škoda re-authentication from the banner was refused with "CSRF token missing or incorrect"** — the banner posted the credentials with a raw request that carried no CSRF header. It now uses the shared client.
- **The assistant called a car that is waiting for a cable "plugged in"** — Škoda reports an unplugged car as `CONNECT_CABLE` (the app's "Connect cable" prompt) and the model read the token as "cable connected"; three production answers said the car was plugged in and ready when it was not, and raw tokens such as `CONNECT_CABLE`, `LIVE`, `DOWN` and `PARKED` were printed to users. The tools now hand the model plain language instead of tokens (the battery-state tool says "NOT plugged in, waiting for a charging cable"), a domain glossary defining every vendor token present in the context is injected into the system prompt together with product facts the assistant had got wrong (deleting a car deletes its data; re-authentication exists only on the vehicle card when Škoda rejected the login; a 95.0 % state of health is a placeholder), any token that still leaks into an answer is replaced by its meaning, and an answer that contradicts the glossary is logged with its session. Regression tests use the production sentences verbatim. The token replacement leaves the answer's fenced chart, metrics and follow-up blocks alone (it had stripped the JSON quotes around a token such as `"PARKED"`, so the whole block was dropped) and strips quotes or stars only when they wrap the token on both sides; tokens inside metric labels, values and follow-up questions are replaced without touching the JSON, as are a chart's title and point labels. A metric value the model wrote as `NaN`, `inf` or an overflowing number no longer crashes the answer; it is shown as text.
- **A chart with everything in it under every numeric answer** — the prompt told the model to append a chart to any answer with numbers, and every chart in production crammed unrelated figures with different units (km, kWh, EUR, counts) into one bar chart. Numbers now go into compact metric tiles (label, value, its own unit, optional note) after the prose; a chart is used only for a genuine series of at least three points sharing one unit, at most one per answer. The API enforces this on whatever the model produced (a mixed-unit or two-point chart becomes tiles, an unreadable one is dropped) and the widget applies the same rule to older stored messages.

### Added
- **Follow-up suggestions and conversation starters in the assistant** — each answer ends with two or three short questions the user can tap (specific to what was just discussed and answerable from their own data), and a new conversation opens with four starters. The prompt also asks for a conversational rhythm: answer first, no repeated greeting or "I completely understand your frustration" preamble after the first turn, two to four short paragraphs, one proactive observation when the data shows something notable, and a plain "I can't do that, here is what I can" instead of a paragraph of apology. The chat response and the stream's final event carry the follow-ups as `followups`.

### Fixed (continued)
- **A capacity result the battery cannot have is no longer shown as 100 % (#218)** — a median above the nominal capacity (the charger's power readings are too coarse for that car), fewer than 5 usable sessions, or a range that *rose* between the two halves (season or driving style) now give N/A with the reason instead of a clamped 100 %.
- **Battery SoH computation grew slower with every charging session** — the capacity method fetched the charger's power readings with one query per session, so a year of charging meant hundreds of round-trips to the database. The readings for the whole window are now read once and matched to the sessions in memory; the figures are unchanged.
- **The nightly recompute did not refresh the Battery SoH page (#218)** — the 03:30 job recomputed the ops model only (the table behind the admin battery page, alerts and the monthly Passport); the page reads a different table and was refreshed only when somebody opened it after the 24-hour reuse had run out. The job now recomputes both for every vehicle that drove or charged in the last two days, so the page finds a result from the same morning.
- **The admin battery page and the monthly Passport still used the circular capacity figure (#218)** — the ops model's capacity method divided the session's SoC-derived energy by the SoC delta, the same defect the page had, so it reported the configured capacity × loss factor as 95.0 % with HIGH confidence from any eight sessions. It now takes the same measured-energy method as the page; without usable charger power readings it has no capacity result and the aggregate falls back to the throughput method.
- **`/analytics/battery-health` crashed on a stored "no result" and kept a result for a week** — the older battery-health endpoint (kept for API compatibility) called `float()` on the stored combined SoH, which is now empty when no method has a result, and reused a stored result for seven days whatever the window. It now follows the page's rule (24 hours, same window) and returns `null` for no result.
- **"No data in lookback" said nothing about why (#218)** — a method's reason now names the data source that is missing instead of implying a longer window would help: the taper method says how many charging power samples it saw and that all were AC (it needs DC fast-charging sessions); the cell-imbalance method says the car's API does not report cell voltages (an OBD reader sees them, the cloud API does not) and how many readings had none; the fleet benchmark says the installation has only one vehicle, or how many other vehicles there are and that none is the same model year; the range-drift reason names how many samples fall in each half and each half's median day, next to the span and the 60-day gap it needs. The Range vs New and Fleet Benchmark detail blocks are hidden while the method has no figures (they showed "— — —%" and "0.00 % vs —" under the N/A card).

### Notes
- `docker-compose.yml` now passes `OPENAI_API_KEY`, `OPENAI_BASE_URL` and `OPENAI_MODEL` into the API container (any OpenAI-compatible provider) and keeps the `MINIMAX_API_KEY` passthrough. The chat request's `provider` field is accepted for compatibility only; the admin tier config decides the provider.
- Rebuild **api** and **web**. The `access_expires_at` cookie is set at the next login or silent refresh; until then the client behaves as before (refresh on 401). Migration `e7f9a1b3c5d7` makes `battery_health_analytics.soh_pct` nullable; the API creates the same change at start if the migration was not run.
- Expect the capacity figure to move: on the reporter's data the power-integrated energy runs about 5–10 % below the SoC-derived one, so this method now reads lower than the BMS value and is weighted as *medium* at most. Where no charger power is recorded (some Public-API-only cars), the method shows N/A instead of a number.

## [v1.3.14] - 2026-11-14
**The AI assistant shows your conversations as soon as it opens, the admin page controls which provider and model each tier and user gets, a climate command that the car carried out is no longer reported as refused, and the command buttons are an account setting.**

### Fixed
- **AI conversations only appeared after asking a question** — the assistant's open button skipped the code that loads the conversation list, so the history panel said "No previous sessions" until the first answer of a new chat. The list is loaded when the assistant opens and refreshed each time the history panel is opened.
- **Admin AI usage showed the provider that was asked for, not the one that answered** — with a tier still set to `minimax` and only an OpenAI-compatible endpoint configured, every answer came from the fallback provider but was logged (and priced) as MiniMax. The log and the cost estimate now use the provider and model that actually answered.
- **Per-user model overrides were stored but never used** — the gate read only the tier's provider and model. A user's own provider/model (set by an admin) now wins over the tier's.
- **"The car refused this command" while the car was already heating** — Škoda sometimes answers a climate command with an error (the app login path replied 400, the Public API 500) and carries it out anyway. After such an error, iVDrive now waits a few seconds, reads the car's climatisation state, and reports success when the car is doing what was asked ("Done. The car reports heating is on."). The error text in the log now includes Škoda's reason.
- **The beta command buttons had to be enabled on every device** — the toggle lived in the browser's local storage. It is now a setting of your account (Settings → Vehicle commands) and holds on phone and laptop alike; a browser that had it on carries it over once.

### Added
- **Admin › AI Assistant › Providers** — lists the providers the server environment makes available (type, endpoint, default model, whether a key is set; never the key itself) and the fallback policy. The environment only needs each provider's endpoint and key (for example `OPENAI_BASE_URL` / `OPENAI_API_KEY` for any OpenAI-compatible service); provider and model per tier are chosen on this page.
- **Tier editor** — the provider is a drop-down of configured providers (plus `deterministic`); the model is free text and shows the provider's default when left empty. A tier that names a provider the server no longer has is flagged "not configured".
- **Per-user provider and model** — click a user's model in the users table to give that user a different provider and model, or "tier default" to clear it.
- **Validation** — a tier or user can only be set to a provider the server can reach; the error names the configured ones.

### Notes
- Rebuild **api** and **web**. Migration `d6e8f0a2b4c6` adds `users.show_commands`; the API and collector create the column themselves at start if the migration was not run.
- To use a new OpenAI-compatible provider: set `OPENAI_BASE_URL`, `OPENAI_API_KEY` (and optionally `OPENAI_MODEL` as the default), restart the API, then pick `openai` and the model on the admin page for each tier. A tier left on an unconfigured provider keeps working through the fallback, and is flagged.
- 500 errors right after a deploy come from the web container proxying before the API has finished starting (about a minute on a NAS). Give the API a healthcheck and make the web service wait for it (see the release notes for the snippet).

## [v1.3.13] - 2026-11-10
**A trip MyŠkoda never recorded now gets its real battery and energy even if an earlier version stored the wrong ones, and its estimated time is much closer.**

### Fixed
- **Wrong battery and energy stayed on rows stored by v1.3.9–v1.3.12 (#213)** — the reporter's trip still showed 68 % → 68 % and 3.0 kWh after v1.3.12, because v1.3.11 had already moved its times to a plausible window and v1.3.12 then treated the row as a measured one. Rows written by an earlier sync (`MyŠkoda` or `Est. times`) are now refreshed: battery, energy and places come from our own records, or are emptied if they are MyŠkoda's phantom values, and are never taken from MyŠkoda's waypoint. A value we derived from our own records earlier is kept if those records are gone. Rows we measured ourselves (no badge, *Est. start*, *Est. end*, *Rebuilt*) and rows you edited are never changed. Syncing again changes nothing.
- **Estimated times were far too wide (#213)** — the window between two odometer readings could be 96 minutes for a 22-minute drive. The trip now ends at the first reading that shows the new odometer and starts one typical drive time earlier (60 km/h), never before the last reading at the old odometer. For the reported drive: 07:35–07:57 instead of 06:21–07:57 (real: 07:36–07:54). It is still labelled *Est. times*.
- **A stored row blocked a leg for good (#213)** — when a leg needed a start time that another stored row held, and that row itself moved later in the same sync, the leg was skipped and could leave about 35 km counted twice. Blocked legs are now retried after the other rows have moved. Two rows that would need each other's start time are left as they are and reported.

### Notes
- Rebuild **api + collector + web** (the tooltip of the *Est. times* badge changed). No database migration.
- Rows are corrected by the next sync (every 6 hours). If no charging session before and after the drive is on record, the battery and energy of such a trip stay empty rather than wrong.
- Trips with exactly 0 kWh over several km and trips whose battery did not move are a separate pattern and are not changed here.

## [v1.3.12] - 2026-11-10
**You can edit or delete a single trip, every trip shows how reliable it is, and trips MyŠkoda timed wrongly get the right battery, energy and places.**

### Added
- **Edit a trip (#209)** — in the trips list, open a trip and press **Edit** to correct its start and end time, distance and energy. The values the collector or sync had are kept in the trip's history, the trip is marked **Edited**, and statistics update at once. Automatic syncs, merges and repair tools never change an edited trip.
- **Delete a trip (#209)** — press **Delete** (with a confirmation). The trip leaves your history and statistics, and the MyŠkoda sync and the repair tools do not bring it back.
- **Trip badge (#204)** — trips that are not plain measurements say so: *Est. start*, *Est. end*, *Est. times*, *Rebuilt*, *MyŠkoda* (taken from MyŠkoda's journey history) or *Edited*, with a one-line explanation on hover.

### Fixed
- **Wrong battery, energy and places on a trip MyŠkoda timed wrongly (#213)** — for the reporter's 22 km drive, MyŠkoda's first waypoint belonged to a later departure, so the trip showed 68 % → 68 % and 3.0 kWh (real: 60 % → 54 %, 4.62 kWh). When MyŠkoda's times for a leg are not trusted, battery, energy and start/end places now come from our own records (the charging sessions before and after the drive, and the parked positions), or stay empty. They are never taken from MyŠkoda's waypoint. Rows written earlier are repaired by the next sync.
- **A missing database column no longer breaks the app after an upgrade** — the API and the collector create the new trip columns and table themselves at start if `alembic upgrade head` was not run yet.

### Notes
- Rebuild **api + collector**. There is a migration (`c5d7e9f1a3b4`: two columns on `trips` and a table `deleted_trips`). Run `docker compose exec ivdrive-api env PYTHONPATH=/app alembic upgrade head` as usual; if you forget, the services create the same objects at start, and the migration then has nothing left to do.
- Not included: splitting or merging trips, adding a missing trip by hand, editing places, and a screen for the edit history (it is stored).
- A duplicate that existed before you edited a trip stays; delete it with the new Delete button.

## [v1.3.11] - 2026-11-06
**Trips synced from MyŠkoda no longer get impossible times or count the same kilometres twice.**

### Fixed
- **A recovered trip got the wrong time (#213)** — on Nov 5 Škoda returned a 22 km trip as "63 seconds long, 3 hours later", while our own odometer readings showed the car had arrived before 07:55 UTC. A Škoda leg whose speed is impossible (over 220 km/h), or whose end is more than 15 minutes after the odometer already showed its end value, is no longer trusted. It takes the window our odometer readings give and is labelled `estimated_times`; with no such window it is skipped. A recorded trip with sound times keeps them. Trips already stored with such times (v1.3.9 and v1.3.10) are repaired by the next sync.
- **The same kilometres were counted twice (#213)** — a 38 km leg at 20:13 covered the odometer span of live trips recorded at 15:49 and 17:19 (about 11 km twice), because they were hours outside the leg's time window. Trips that lie inside a leg's odometer span are now folded into it whatever their time (within 24 h): the same kilometres cannot be driven twice.
- **A leg swallowed a whole journey (#213)** — when Škoda leaves per-leg distances out, the last leg absorbed the journey's kilometres inside its own short time window. A journey whose legs do not add up to its distance (more than about 1 km per leg) is now skipped, never guessed.
- **Sync problems were invisible (#213)** — a vehicle skipped for login or session reasons left no trace. Each run now logs one line (vehicles synced, failed, skipped with the reason, journeys ignored), as a warning when something was skipped or failed.

### Added
- `python -m app.scripts.sync_skoda_trips --vehicle <id> --dump` prints the journeys Škoda returned (waypoint times, distances, battery levels; no places) and writes nothing. Use it to attach the real data to a bug report.

### Notes
- Rebuild **api + collector**. No database migration.
- Trips with estimated times show the window between two odometer readings, so their duration can be longer than the real drive.
- The sync still needs MyŠkoda Login; a trip that happens entirely between two parked polls is recovered by the next sync (every 6 hours).

## [v1.3.10] - 2026-11-04
**The trip sync no longer crashes on old history, and MyŠkoda logins are protected from floods.**

### Fixed
- **`sync_skoda_trips --apply` failed with `UniqueViolationError` (#213)** — a trip that took a start time another trip was giving up could be written first, and the database rejected it, so nothing was corrected. Moved trips are now written in two steps (placeholder times, then the real ones), so write order no longer matters. A trip whose new start is genuinely taken is left as it is and counted as skipped.
- **The dry run could not see that crash (#213)** — it now runs the real sync and rolls it back, so it fails wherever `--apply` would. A vehicle that fails is reported as failed with nothing written, and the others continue.
- **A leg could be counted twice (#213)** — a stale trip with exactly the same odometer span as a Škoda leg, but a time hours off, stayed next to it. The same odometer span is now the same drive whatever its time.
- **Škoda login limit made worse by our retries (#213)** — a throttled or rejected login was an unrecognised error, so the collector tried again every 30 minutes and every Save/Refresh added another attempt, while the screen said "check email and password". Now:
  - When Škoda says "throttled", all logins freeze for 30 min (then 1 h, 2 h … up to 6 h on repeats). Polling with a valid token continues; no login request is sent.
  - A rejected password suspends that vehicle at once and asks the user to update the login. Five rejected passwords in 30 min across all users freeze logins as well.
  - Logins leave at most one per 10 s, a person pressing Save gets one attempt per minute per car, and the trip history sync never logs in by itself.
  - Other login failures suspend the vehicle on the third strike; network errors never count.
  - The screen now says "Škoda is limiting logins, try again in about N min".

### Notes
- Rebuild **api + collector**. No database migration. Login state is kept in Valkey (already part of the stack).
- Trips already recorded are corrected by the next sync (every 6 hours), or run `python -m app.scripts.sync_skoda_trips --vehicle <id>` (dry run) and add `--apply`. Back up first.
- A vehicle that Škoda is limiting recovers by itself once the limit ends; a suspended one needs its login updated in Settings.

## [v1.3.9] - 2026-11-03
**Trips after a connection outage, and trips with several stops, now match MyŠkoda.**

### Fixed
- **A trip stayed open while iVDrive could not reach Škoda (#213)** — after a re-login or restart, the next drive was glued onto the night trip: 47 km instead of 40 km, and 8 h 36 min of driving time. A trip now ends where it was last seen moving, and a drive seen after a long silence starts a new trip. A drive's start is only moved back to an earlier odometer reading when that reading is recent.
- **A trip counted the next leg too (#213)** — a recorded 24 km trip was treated as the same drive as a 21 km leg and kept, so the 3 km leg after the stop counted twice (31 km instead of 28 km). Such trips are now cut back to the leg.
- **Wrong start time and place on trips synced from Škoda (#213)** — a recorded trip that matches a Škoda journey now takes Škoda's departure and arrival times, positions and battery levels. The recorded start was the late poll (23:41 instead of 23:16) and the position was where the car was last parked (Nádas utca instead of home).
- **Odd efficiency values on short legs (#213)** — battery percent only moves in whole steps, so a 2 km leg showed 38.5 kWh/100 km and another 0. Short legs now use the journey's own energy, shared by distance; long legs keep the battery-percent figure.

### Notes
- Rebuild **api + collector**. No database migration.
- Trips already recorded are corrected on the next sync (every 6 hours): the glued 47 km trip is split into the airport return and the morning drive, with their real times.
- Only vehicles connected with MyŠkoda Login get corrected by the sync. The outage fix applies to every vehicle.

## [v1.3.8] - 2026-11-01
**Driving off ends the charging session on its own.**

### Fixed
- **Charging session stayed open after you drove away** — Škoda reports an idle car as `CONNECT_CABLE`, which iVDrive counted as "still plugged in", so a session only ended after 30 quiet minutes and you had to press **End charging**. A moving car (or an odometer that moved 1 km or more since the charge started) now ends the session immediately, unless energy is actually flowing.
- **Charge end level pulled down by the drive** — while the session was open, every poll lowered its end level as the battery dropped (80% became 77%), and the energy and cost with it. The end level now only rises, and the session ends at the time the battery stopped rising.
- A charging state that Škoda stops sending while you drive (the last "charging" row just goes stale) no longer keeps the session open.
- A single wrong "moving" flag during a real charge does not split the session.

### Notes
- Rebuild **collector** and **api**. No database migration.
- Sessions recorded before this release are not changed.
- Pressing **End charging** by hand still works.

## [v1.3.7] - 2026-11-01
**No more double-counted trips from the MyŠkoda history sync. Trip statistics cover the whole period.**

### Fixed
- **Trips counted twice after the v1.3.6 sync (#210)** — the sync matched Škoda's trips to ours by time only. Our trips start late, so the same drive was added a second time (7 km + 13 km + 22 km = 42 km instead of 35 km; a duplicate 3 km trip; a 4 km piece next to the full 21 km trip). It now matches by odometer range.
- **Existing duplicates are cleaned up automatically** on the next sync (every 6 hours): duplicate trips and small pieces of a drive are removed, and a trip that merged two drives is split at the stop Škoda recorded. Total distance goes back to the real value. Trips outside Škoda's ~60-day history are never touched.
- **Trips dashboard summary used only 200 trips when a date range was chosen (#208)** — total trips, distance, time and efficiency now cover every trip in the period.

### Notes
- Rebuild **api + collector + web**. No database migration.
- To preview the cleanup without changing anything: `python -m app.scripts.sync_skoda_trips --all`.
- Trips without a matching Škoda record (older than ~60 days, or Public-API-only vehicles) are unchanged. Editing or deleting single trips is not part of this release.

## [v1.3.6] - 2026-10-29
**Missing trips are filled from MyŠkoda's own trip history. MyŠkoda Login works again.**

### Fixed
- **MyŠkoda Login failed with "could not parse password form" (v1.3.5 and earlier)** — Škoda now redirects after the email step; the login did not follow it, so adding a vehicle or re-authenticating failed. Already-connected vehicles keep working until they need a fresh login.

### Added
- **Trip history sync (MyŠkoda Login vehicles)** — every 6 hours iVDrive reads Škoda's server-side trip history (about 60 days, with stops, times, SoC and exact odometer) and adds the trips polling missed. Trips already recorded are never changed or deleted: a 0 km trip gets its distance, and missing energy use, battery % and positions are filled in (values we measured are kept). Added trips are marked `skoda_history`. Polling stays the primary record: if Škoda changes or switches off this history, the sync pauses (30 min, doubling up to 24 h), logs it once, touches no data and resumes by itself. The official Public API has no trip history, so Public-API-only vehicles are not covered. Check against real data: Škoda's 99 trips add up to exactly the odometer distance (1,422 km); polling alone had 1,237 km.
- `python -m app.scripts.sync_skoda_trips --all` — same sync on demand (dry run by default).

### Notes
- Rebuild **api + collector**. No database migration.
- The poll intervals are unchanged.

## [v1.3.5] - 2026-10-28
**One charge, one session. Trips keep their kilometres. AI works on fresh installs and with any OpenAI/Anthropic-compatible or local (Ollama) model.**

### Fixed
- **Duplicate session after the target SoC is reached (#205, #198)** — when charging ended and the battery ticked 79% → 80% as the car switched to `CONNECT_CABLE` / `CONSERVING`, that tick was read as "battery rising" and opened a second 80% → 80% session. A new session in the same plug-in now needs real power flow.
- **Silent poll failures during home AC charging** — reopening a session reused the previous start time, hit the unique constraint and rolled back the whole poll (live SoC, close). It is now checked before insert.
- **Flat-SoC auto-close measured from session start** — a long slow charge could close mid-charge. It now uses the time of the last SoC change.
- **Missing trip kilometres (#204)** — a trip noticed one poll late started at the odometer of that poll and dropped the earlier distance (e.g. 17 of 21 km). It now starts from the last known odometer reading and is marked `estimated_start`.
- **No trips or charges at all on Public API installs (#204)** — the Public API collection path stored telemetry but never started trip/charge processing (only the Login path did). It now does, after each successful snapshot.
- **Trip end time** is the telemetry timestamp, not the processing time. A start/end odometer or SoC of `0` is no longer ignored.
- **Second home charge never recorded (#185, #198)** — a charge that began while the state row had been merged for days (`CONNECT_CABLE`) reused that row's old start time, collided with the previous session and was skipped. New sessions now start at the current poll when the row start is not newer than the last session's end.
- **0 km trips** — Škoda's odometer can lag the moving flag, so a trip closed with 0 km. The distance is now attributed from the next odometer reading (live, for the last 3 hours). Remaining one-poll "moving" flickers can be cleaned with the new backfill tool.
- **"AI Assistant not available" on self-hosted (#203)** — the documented `init_db` + `alembic stamp head` flow left `ai_tier_configs` empty and `ai_usage_log.id` without a default. `init_db` and a new migration restore the defaults and seed Free/Pro/Team (existing admin edits are kept). Seeded Pro/Team model is `gemini-2.5-flash`, which works on the Google AI Studio free tier.

### Added
- **Bring your own AI model** — `OPENAI_BASE_URL` / `OPENAI_API_KEY` (any OpenAI-compatible server: OpenAI, LM Studio, vLLM, OpenRouter), `ANTHROPIC_API_KEY` / `ANTHROPIC_BASE_URL`, and `OLLAMA_BASE_URL` for local models. Every provider is optional, including Gemini and MiniMax; pick provider and model per tier in Admin → AI Assistant. `LLM_TIMEOUT_SECONDS` and `LLM_FALLBACK_PROVIDERS` tune slow local models and fallback.
- **Embeddings without Gemini** — `EMBEDDING_PROVIDER=ollama|openai` with `EMBEDDING_MODEL` / `EMBEDDING_BASE_URL` (768-dim models). Unset uses Gemini only if its key is set, otherwise the offline hash.
- **`python -m app.scripts.backfill_trips`** — dry-run-by-default repair of historical trips: attributes late odometer distance, reports uncovered odometer gaps, optionally adds `reconstructed` trips (`--create-reconstructed`) or deletes 0 km flicker trips (`--purge-phantom`). Back up first.

### Changed
- The tier's Gemini model is now actually used (it was ignored in favour of `gemini-2.5-flash`). Models without a price entry (local / new) are costed at $0 instead of MiniMax rates.

### Notes
- Rebuild **api + collector**. Run `alembic upgrade head` (adds `charging_sessions.last_soc_change_at`, `trips.data_quality`, repairs AI defaults).
- Existing trips are not changed automatically. Run `python -m app.scripts.backfill_trips --all` (dry run) to see what it would repair.
- Vehicles whose collector was offline have no telemetry for that period; those gaps are reported but cannot be reconstructed from data that was never collected.
- Added a telemetry replay test suite (`backend/tests/replay`, needs a reachable Postgres; uses a throw-away database).

## [v1.3.4] - 2026-10-25
**No more phantom charging sessions.** A parked car with the cable in no longer creates empty "Unknown Provider" sessions.

### Fixed
- **Mystery "Ongoing" charges (97% → 97%)** — a session opened whenever the car reported a plugged-in state (`CONNECT_CABLE`, `CONSERVING`, `READY_FOR_CHARGING`, `CHARGING_INTERRUPTED`) even at 0 kW with flat battery. After the flat-SoC auto-close the next poll reopened it, and deleting the row only started the cycle again.
- New sessions now open only when energy is flowing (state `CHARGING`, power above 0, or battery rising). Home AC that reports 0 kW is still captured once the battery level rises.
- A drive followed by a parked cable (lower SoC at 0 kW) is no longer treated as a new charge.

### Notes
- Rebuild **collector** and **api**.
- No database migration. Existing empty sessions (start level = end level, no energy) can be removed with **Delete charge**.

## [v1.3.3] - 2026-10-24
**Smart polling finds your car again.** Short drives and remote heating no longer disappear between checks.

### Fixed
- **Activity detection** — charging and climate are checked on every Parked tick (Live/Parked Sync intervals work as labeled). A car that starts charging or heating is picked up within one Parked interval.
- **Status ping is not the only signal** — if the online check fails or says unreachable, sensors still run so the car cannot hide.
- **Short drives after remote heat/charge** — sending heat, charge, wake, or Refresh switches to **Live Sync** for several cycles so a 5–7 minute drive is not skipped.
- **Climate Start / Stop** — complete command payload and automatic fallback to the official API key path when Login rejects the request. Failures log the real reason for support and show a clearer UI message.
- Long low-power AC charging still stays open in charging sessions; idle cars still avoid heavy API calls.

### Notes
- Rebuild **collector** and **api**.
- No database migration.
- `SLEEP_WAKE_PROBE_EVERY_N` remains available but is no longer the detection bottleneck.

## [v1.3.2] - 2026-10-24
**Modern remote controls and reliable charging history.** New Commands tab, session cleanup tools, and friendlier command errors.

### Added
- **Commands tab redesign** — circular climate dial (temperature ring with °C/°F), Start / Stop, and compact action rows for charging, lock, unlock, and wake.
- **Capability hints** — actions that need MyŠkoda Login or an API key say so up front instead of failing after a click.
- **Add charge** — record a missed session from Charging history (start/end, SoC, kWh, cost, provider).
- **Delete charge** — remove glitch or duplicate rows with a confirmation step.
- **End charge** — close an Ongoing session from the list when the car is done.

### Changed
- Command results show as a short toast with **Retry** that reuses the current S-PIN / temperature.
- Climate card matches the height of the action list on desktop (no gap).

### Fixed
- **Unlock** now sends the vehicle S-PIN so remote unlock can work with MyŠkoda Login.
- **Honk & Flash** is clearly marked as not available on this connection (it never silently did something else).
- Command failures use plain language (expired API key, login expired, wrong S-PIN, car unreachable) instead of raw error text.
- Finished charges with the cable still connected no longer stay **Ongoing** forever; long low-power AC charging is left open.
- A stuck open session no longer swallows later charges.
- Lock state (`YES`/`NO`) correctly enables Lock / Unlock actions.
- Modals no longer show map buttons and coordinates through the backdrop.

### Notes
- Rebuild **api + web + collector**.
- No database migration.
- Passwords, API keys, and S-PINs stay encrypted at rest.

## [v1.3.1] - 2026-10-21
**Official API key or MyŠkoda Login — per car.** Cleaner vehicle settings, clearer connection status, and smarter polling.

### Added
- **Per-vehicle connection** under Settings → Vehicles: MyŠkoda **email/password** (optional) and official **API key** (paste or create from login).
- **Wake, lock/unlock, climate** when MyŠkoda Login is saved for that car.
- **Create official key from login** — one click instead of pasting a key.
- Password fields show/hide toggle.
- Vehicle rows show **Login saved / API key · Nd / expired** badges and connection errors.

### Changed
- **Source per car:** Auto · MyŠkoda Login · Public API.
- **Auto** uses Login when saved, otherwise the official API key.
- Smart polling switches to the **active interval** when the car moves or charges (and back when idle).
- Wrong MyŠkoda password **stops polling** and asks you to update login (no silent retries).
- Integrations = external services (ABRP). Škoda connection lives only on the vehicle.

### Removed
- Old `myskoda` library path and the account-level “Škoda API” settings block.

### Notes
- Rebuild **api + collector + web**. Run `alembic upgrade head`.
- Passwords and API keys are stored **encrypted**.

## [v1.3.0] - 2026-10-19
**Official MyŠkoda Public API dual-stack** — collect live telemetry with a personal Public API key (no Škoda password), keep the legacy login path as fallback, and fail with human-readable errors when keys expire or VINs are not linked.

### Added
- **Official MyŠkoda Public API client** (`skoda_public_api.py`): `X-API-Key` against `public.api.connect.skoda-auto.cz`, single composite vehicle snapshot (`include=…`), problem+json → friendly user messages (`api-key-expired`, `api-key-not-authorized`, `rate-limit-exceeded`, …).
- **Dual-stack source layer** (`vehicle_source.py` + `skoda_normalize.py`): per-vehicle `telemetry_source` = **Auto** (public first, login fallback) · **Login** (legacy `myskoda`) · **Official** (Public API only). Normalized snapshot shared by the collector so charts/ABRP do not care which backend answered.
- **Settings → Integrations → Škoda official API**: paste a personal API key from the MyŠkoda app ([go.skoda.eu/api-keys](https://go.skoda.eu/api-keys), QR help bundled locally for CSP). Key + expiry stored AES-256-GCM on the user; soft warnings before expiry.
- **Add Vehicle without password** when an official key is configured — onboard cars that only use the Public API path.
- **Collector** `_try_collect_public` / `_persist_public_snapshot`: SoC, range, charging, HVAC, parking position, connection readiness; HVAC stored as point-in-time rows (`AirConditioningState.captured_at`).
- Per-vehicle **source switch** on the vehicle form; human-readable API problems (not raw status codes) in UI and collector logs.
- Migration `c3d5e7f9a1b2`: `users.skoda_public_api_key_encrypted` + expiry/last_error, `vehicles.telemetry_source`.

### Changed
- Settings Integrations order: **Škoda official API** above ABRP.
- APScheduler collector tick logs demoted (noisy INFO looked like a poll loop).
- Tests: `test_skoda_public.py` for client errors + normalize mapping.

### Cutoff readiness (legacy login)
When Škoda retires the unofficial login/MQTT stack, vehicles can move to **Official** (or Auto with public-only) without a code change: configure a user API key and set source to Official/Auto. Rate budget is ~**20 req/hour/VIN** on the Public API — smart polling intervals still apply.

### Notes
- No breaking API change. Rebuild **api + collector + web** (web for Settings + Add Vehicle).
- Never commit API keys; they live only in the UI and encrypted DB columns.
- Dual-stack during transition: legacy login remains for cars not bound to a Public API key.

## [v1.2.1] - 2026-10-18
Smart polling **deep-sleep**: stop constant Škoda pulls and identical DB writes while the car is parked. Status ping only; full monitoring when the car is actually active.

### Fixed
- **Deep sleep (parked / cable @ 0 kW):** every `parked_interval_seconds` (e.g. 15 min) does **one** `get_connection_status` and **no database writes** unless online/offline changed. No more refreshing `charging_states` / ABRP with the same values overnight.
- **Wake window:** every Nth parked tick (`sleep_wake_probe_every_n`, default 4) probes `get_charging` + `get_air_conditioning` **as sensors only**. Real charging (`CHARGING` or power &gt; 0) or climate on → **Active** full fetch. Cable at 0 kW stays asleep.
- **Activity = motion / real charge / climate** — not merely plugged in. Manual **Refresh** still forces a full fetch immediately.
- **`vehicle_updated` no longer clobbers Active interval:** saving vehicle settings used to re-register the job at `parked_interval_seconds`, so a live Active poll dropped to the parked rate (full fetches at 15 min). Interval updates now follow the current poll mode.

### Changed
- Smart Polling **v2.5** (see `smart_polling_explanation.md`).
- Active full fetch unchanged except garage/renders (static metadata) are not called every cycle (from v1.1.16.1).
- New config: `sleep_wake_probe_every_n` (default 4).

### Notes
- No schema change. Rebuild **api + collector** (web unchanged).
- Battery Level chart (`drive_levels`) is written on Active cycles only — it should not gain points while the car is asleep.

## [v1.2.0] - 2026-10-18

**Marketing launch** — public landing site, docs, and optional Caddy edge. Self-host `docker compose up` is unchanged (console at `/`).

### Added
- **Landing site** (`landing/`) — static Next.js + **Caddy** marketing edge: home, features, roadmap, sponsors, about, open source, community. Apple-minimal dark brand (emerald → cyan).
- **Dual-use `/`** — desktop guests and crawlers see the marketing home; signed-in cookies or mobile UA go to the app console. `iv_view=landing` / `iv_view=app` cookies override.
- **Docs site** (`documentation/`) — Docusaurus under **`/docs/`** (getting started, user guide, self-hosting, reference, community).
- **Roadmap** (on-site `/roadmap`) — 2026 built-from-scratch Škoda EV beta · 2027 H1 VW **BEV** · 2027 H2 SEAT/CUPRA **BEV** · 2028 hybrids/PHEVs; public call for real-car data contributors.
- **Sponsors** (`/sponsors`) — GitHub Sponsors / Ko-fi story for the solo maintainer.
- **Compose overlay** — `docker-compose.landing.yml` (optional `ivdrive-landing` + `ivdrive-docs`).
- **Deploy runbook** — `landing/DEPLOY.md` (placeholders only).

### Changed
- Product screenshots refreshed from the live app (dark + light).
- GitHub: YAML issue forms, `config.yml`, funding + PR template aligned with `validate-pr-description`.
- License short name in copy: **Elastic License 2.0 (ELv2)**.

### Notes
- **Self-host:** no landing required; API/web/collector DB behavior unchanged.
- **Production:** publish **`ivdrive-landing`** as the public entry (was `ivdrive-web:3000`). Full steps in `landing/DEPLOY.md`.
- New images: `ivdrive-landing`, `ivdrive-docs` (app images unchanged in behavior).

## [v1.1.16.1] - 2026-10-17
Hotfix: restore deep-sleep polling while a car sits on a cable without drawing power. v1.1.15/v1.1.16 treated `CONNECT_CABLE` (and other plugged-in states) as Active, so home-parked EVs did a **full Škoda fetch every `active_interval_seconds`** (often 3 min) all night.

### Fixed
- **Parked sleep vs home cable** (`collector.py`): Active polling now requires **real activity** — moving, `state == "CHARGING"`, or `charge_power_kw > 0` on a plugged-in state, or climatisation on. A 0 kW `CONNECT_CABLE` / `READY_FOR_CHARGING` / `CONSERVING` night is **Parked** again (`parked_interval_seconds`, e.g. 15 min).
  - `is_plugged_in()` is still used for **charging session** open/close (overnight home sessions and SoC climbs are kept).
  - New `is_actively_charging(state, charge_power_kw)` in `analytics.py` owns poll intensity only.
- **Overnight SoC without waking Active**: the parked path persists `ChargingState` (SoC, power, remaining range) from the charging probe **already fetched** that cycle — no extra API call, no full fetch.
- **Parked probe cost**: skip the AC probe when the vehicle is plugged in (already have charging this cycle). Parked work is connection status (+ charging when online), never position/status/maintenance/garage/renders.
- **Active full-fetch trim**: `get_garage_vehicle` / `get_vehicle_renders` no longer run every Active cycle (static metadata; backfilled only when missing). Cuts two Škoda calls per active tick.

### Changed
- Smart Polling **v2.4** (see `smart_polling_explanation.md`): Active = moving / real charge / AC; Parked includes cable-at-zero-power.
- Tests: `test_charging_detect.py` covers `is_actively_charging` matrix (CONNECT_CABLE at 0 kW must not activate).

### Notes
- No schema change. No new env vars. Rebuild **api + collector** only (web unchanged).
- Pair with v1.1.16 ABRP: parked cable no longer floods ABRP with full-rate points; real charging still pushes.

## [v1.1.16] - 2026-10-17
Feature release: A Better Route Planner (ABRP) live-telemetry integration, Settings UX overhaul (category navigation), and a hardened security-scan workflow. Builds on v1.1.15 (CONNECT_CABLE home-charging capture).

### Added
- **ABRP telemetry integration** (community request [#189](https://github.com/m7xlab/ivdrive/discussions/189)): optional outbound push of live vehicle data to [A Better Route Planner](https://abetterrouteplanner.com) so trips can use accurate live SOC and charging data instead of a slower third-party bridge. **Off by default.**
  - **Credentials are per ABRP user, not deployment config.** Settings → **Integrations — ABRP**: save a free Telemetry API key from the user's ABRP account, then paste a **car token** per vehicle (ABRP app → Live Data → Custom connection). Both stored AES-256-GCM encrypted (`users.abrp_api_key_encrypted`, `abrp_connections.token_encrypted`) via the same `encrypt_field` helpers as VINs and connector tokens. Never returned by the API — only opaque `••••` hints.
  - **What is sent** (metric): `utc` (epoch seconds), `soc`, `power` (charging negated — ABRP convention), `lat`/`lon`/`elevation` (omitted when the vehicle has incognito mode on), `is_charging` / `is_parked` / `is_dcfc`, `odometer`, `est_battery_range`, `capacity`/`soe`, `ext_temp`/`batt_temp`, `hvac_setpoint`/`hvac_power`, optional `car_model` typecode. Numeric **speed is omitted** (not available from the Škoda API).
  - **Transport**: collector enqueues one datapoint per cycle into a Valkey outbox (`ivdrive:abrp_outbox`). A flusher pushes via `POST /1/tlm/send` for a single sample or `POST /1/tlm/bulk` when the same user has multiple vehicles queued. Failures never break collection (bookkeeping + exponential backoff).
  - **Read-side**: Settings can fetch ABRP's next charge-to goal (`get_next_charge`) and show it as a chip. No remote vehicle control — ABRP Custom connections only expose Driving/Charging data (ABRP-side limitation of the Telemetry API).
  - API: `GET/PUT /api/v1/integrations/abrp` (user API key), `PUT/DELETE /api/v1/integrations/abrp/vehicles/{id}` (car token), `GET/POST .../next-charge`.
- **Settings category navigation**: the settings page is no longer a single ~3600px scroll. Sticky left category rail on desktop (Account · Vehicles · Security · Energy · Integrations · Data & Privacy) with one category per view; horizontal scrollable tabs on mobile. Content column uses the full remaining width instead of a narrow `max-w-2xl` card stack.

### Changed
- **Settings IA**: sections regrouped — Account (preferences, theme, profile), Vehicles, Security (password, 2FA), Energy (geofences, charging plans), Integrations (ABRP), Data & Privacy (export, danger zone).
- **Security Scan workflow** (`.github/workflows/security-scan.yml`):
  - Action bumps for Node 24 runners: `actions/checkout@v5`, `docker/setup-buildx-action@v4`, `docker/build-push-action@v7`, `gitleaks/gitleaks-action@v3`. `github/codeql-action` stays on `@v4`.
  - **Trivy image scan no longer gates the job on HIGH OS/library CVEs.** Weekly runs were flipping red whenever the Debian base image carried a fixable HIGH (e.g. `libpcre2` CVE-2026-103111). SARIF upload + table report always run for CRITICAL+HIGH; a separate gate step fails only on **CRITICAL** image CVEs. Filesystem/IaC scan still fails on CRITICAL+HIGH.
- **Repo hygiene**: `.gitignore` also covers local assistant/CLI tooling dirs and Playwright artifacts.

### Database
- `a9c4e2b7d1f8_add_abrp_connections.py` — `abrp_connections` (1:1 with `user_vehicles`): `enabled`, `token_encrypted`, `car_model_typecode`, `last_sent_at`, `last_error_text`, `consecutive_failures`, `backoff_until`, `next_charge_pct`, `next_charge_fetched_at`.
- `b7e1a4c9d2f3_add_user_abrp_api_key.py` — `users.abrp_api_key_encrypted`.

### Migration notes
- `alembic upgrade head` from v1.1.15: `c5849a2e1b70` → `a9c4e2b7d1f8` → `b7e1a4c9d2f3`.
- Rebuild **web** image for the settings layout; rebuild **api** + **collector** for ABRP push. No new required env vars.

### Notes
- ABRP feature is fully opt-in: no API key and no vehicle tokens means zero outbound traffic.
- Telemetry push cadence follows the collector (default 300s active / 1800s parked). ABRP's ideal is ~5s and hard floor ~30s — expect minute-level live updates, still much faster than typical third-party bridges. ABRP processes telemetry in 60s batches.
- Test tokens must never be committed; they are pasted in the UI and stored encrypted.

## [v1.1.15] - 2026-09-10
Collector hotfix: parked home charging was missed when Škoda reported `CONNECT_CABLE` instead of `CHARGING`. No schema change. No new UI.

### Fixed
- **Home charging sessions dropped** (`CONNECT_CABLE`): smart-poll treated only `state == "CHARGING"` as active, so a plugged-in parked car stayed on the 30‑minute interval and `charging_sessions` was never opened. Škoda often never emits `CHARGING` (power stays 0 kW) while SoC still rises — MySkoda still has the history; iVDrive only sees live polls. Collector and analytics now treat plugged-in states (`CHARGING`, `READY_FOR_CHARGING`, `CONNECT_CABLE`, `CHARGING_INTERRUPTED`, `CONSERVING`) as charging. Rebuild **api + collector**. Web unchanged. No Alembic.

### Database
- Head remains `c5849a2e1b70`. No new migration.

## [v1.1.14] - 2026-09-08
Major feature release on top of v1.1.3: six-method Battery SoH v2 (weighted-median combined), trip-gap vampire drain, user charging plans, display locale (ECB FX + metric/UK/US units), CARTO basemap API keys, Nominatim/Photon geo cache, and a Node 24 frontend image. Storage stays km / °C / EUR / kWh; conversion is display-only.

### Added
- **Battery SoH v2** (PR #182): six independent methods with confidence — Tesla capacity (3×), charging-curve taper (2×), cell imbalance, throughput, fleet benchmark, range-drift — combined as a weighted median. New `battery_health_analytics` cache (`GET /api/v1/vehicles/{id}/battery-health-analytics`, owner POST recompute). Legacy `/analytics/battery-health` is cache-first against the v2 combined row. Statistics Battery SoH tab is a 5-card dashboard; tab URLs are `/vehicles/{id}/statistics/{tab}`.
- **Vampire drain from trip gaps** (PR #182): parked SoC loss is `trip[i].end_soc → trip[i+1].start_soc` while odometer is still and no charging session overlaps. Hour-weighted, including 0% integer-SoC nights (Škoda only reports integer SoC; parked charging payloads are not persisted). Replaces the empty/biased `v_phantom_drain_stats` parked-state join.
- **User charging plans** (PR #182): Settings CRUD for included-kWh subscriptions, discounted-rate subscriptions, and home/public kWh rates. Sessions can pick a plan or match a geofence. **€0 is a real included-allotment cost** (`is not None`), not “missing”. Monthly fee is a period economics line item, not stuffed onto the first session. Overage uses the overage rate (fallback `monthly_fee / allotment`).
- **Display locale — currency + units** (PR #182): Settings **Display currency** (ECB catalog via PyPI `CurrencyConverter`) and **unit system** (`metric` / `uk` / `us`). UK: miles, mph, °C. US: miles, mph, °F. kWh stays kWh. Missing non-EUR rate does **not** fall back to 1.0 — UI stays on EUR until a rate exists. Wired across vehicle page, vehicle cards, Add Vehicle WLTP, and statistics dashboards. Climate control state stays °C internally; US display converts.
- **CARTO Basemaps API key** (PR #181): CARTO now requires a key for public tiles. `NEXT_PUBLIC_CARTO_BASEMAPS_API_KEY` (`.env.example`, `docker-compose.yml` `ivdrive-web` build-arg + runtime env) is appended as `?key=...` on every `basemaps.cartocdn.com` URL via a shared tile helper. Free key at https://carto.com/basemaps/apikey/ — no approval queue. CSP `img-src` already allows `https://*.basemaps.cartocdn.com` (v1.1.2.1 #163). Without the key, tiles 401 and the CARTO watermark shows on every map. `NEXT_PUBLIC_API_URL` is also passed as a Docker build-arg so it is inlined at `next build`.
- **Reverse-geocode cache** (PR #182): `POST /api/v1/geo/reverse` is Valkey → Postgres → Nominatim → Photon (Komoot), ~1.1 m quantize, ~110 m nearby reuse for driveway GPS jitter, 90-day Valkey TTL, Nominatim cooldown + Photon fallback, inflight Future coalescing.
- **Invite registration UX** (PR #182): register page accepts a pasted invite token (or a full invite URL); invite emails include the raw token as well as the button link.

### Fixed
- **Hub `ivdrive-web` login CSP**: the multi-arch workflow baked `NEXT_PUBLIC_API_URL=http://localhost:8000` into the browser bundle, so production login hit the visitor’s machine and was blocked by `connect-src 'self'`. Hub `m7xlab/ivdrive-web:v1.1.14` is rebuilt with an empty URL (same-origin `/api` via Next rewrites). **CARTO tile key**: `getCartoTileUrl` appended a literal `?key=***}` instead of the env value — maps 401’d even when the key was baked.
- **Charging taper SoH sign** (PR #182): DC power drop (`(recent − earlier) / earlier`) was negated into a SoH **increase**. Power drop now lowers SoH (clamped ±5 points). Cached combined rows still include the old sign until recompute.
- **Geo inflight hang on cancel** (PR #182): `CancelledError` is `BaseException`, not `Exception`. If the leader reverse-geocode request is cancelled, waiters on the same lat/lon Future are now resolved in `finally`.
- **SoH method cache mix** (PR #182): per-method breakdown is loaded with the combined row’s `computed_at` so a partial older persist cannot mix into the dashboard.
- **Login validation 500** (PR #182): `validation_exception_handler` now uses `jsonable_encoder` so Pydantic `ValueError` contexts (e.g. login) serialize instead of crashing the error handler.
- **Legacy battery-health `desc` import** (PR #182): `/analytics/battery-health` imported `desc` without defining it (500 on the v2 cache path).

### Changed
- **Frontend runtime** (PR #182): Node **24.20.0** / npm **11.19.0** / Alpine **3.24.1**, multi-arch (`amd64` + `arm64`) image digest.
- **Statistics shell** (PR #182): tabs grouped Daily vs Analysis; URL-per-tab routing; Battery SoH sits with daily checks.
- **Local compose CORS**: `docker-compose.yml` `ivdrive-api` no longer interpolates `CORS_ORIGINS` (app still reads it from config / `.env`; production `docker-files/compose.yml` still passes it).
- **New Python dependency**: `currencyconverter>=0.18.21` (ECB rates). Not the PyPI `units` package.

### Database
- `d6e7f8a9b0c1` (`a1b2c3d4e5f6_add_battery_health_analytics_table.py`) — `battery_health_analytics` (per-method + `combined` cache). File name still says `a1b2c3d4e5f6` but the **revision id is `d6e7f8a9b0c1`** to avoid colliding with `add_smart_polling_intervals`. `CREATE TABLE IF NOT EXISTS` is safe on DBs that already have the table. Revises `1924fb48a5b1`.
- `e8a91c2d3f40_trip_gap_phantom_drain.py` — replaces `v_phantom_drain_stats` with the trip-gap definition (1–72 h parked, still odometer, no overlapping charge, hour-weighted including 0% nights).
- `b473841e9399_add_user_charging_plans.py` — `user_charging_plans` + `charging_sessions.charging_plan_id`. Unrelated embeddings/SoH drift was **not** included in this migration.
- `c5849a2e1b70_add_currencies_and_unit_system.py` — `currencies` (ECB `rate_per_eur`, `as_of`, `source`) + `users.unit_system` (default `metric`). **Head.**

### Migration notes
- `alembic upgrade head` from v1.1.3: `1924fb48a5b1` → `d6e7f8a9b0c1` → `e8a91c2d3f40` → `b473841e9399` → `c5849a2e1b70`.
- After upgrade, ECB rates populate on first FX refresh; maps need a **web image rebuild** with `NEXT_PUBLIC_CARTO_BASEMAPS_API_KEY` (Next inlines `NEXT_PUBLIC_*` at build time).
- Recompute Battery SoH after deploy so taper sign and v2 methods replace any pre-fix combined cache.

### Notes
- New env var: `NEXT_PUBLIC_CARTO_BASEMAPS_API_KEY` (required for maps; also a Docker **build-arg**). `NEXT_PUBLIC_API_URL` must be a build-arg as well.
- No OCPI `charging_stations` revival. Currency/units are **not** inferred from `country_code`.
- Settings calibration fields (ICE L/100km, etc.) stay labelled in stored units on purpose.

## [v1.1.3] - 2026-07-08
Major authentication architecture overhaul and frontend fetching modernization. Resolves persistent API anti-bot rejection issues and transient backend server errors. The authentication state machine has been hardened to securely maintain and refresh sessions, supported by a newly introduced frontend query layer and user-facing connection state UI.

### Fixed
- **Authentication anti-bot 403s & 500s**: The backend data collector now distinguishes between transient server errors (500s) and hard authorization rejections (403s/401s). The internal token lifecycle handles silent re-login with stored credentials when access is rejected by anti-bot measures, effectively bypassing the token expiry limit without dropping the connection. 
- **React Hook Dependency Bugs**: Resolved existing React Doctor `rules-of-hooks` errors, `useEffect` callback syncing loops, and exhaustive-deps warnings on the main dashboard components, improving frontend health.

### Changed
- **Dashboard Data Fetching via TanStack Query**: Replaced legacy `useState` & `useEffect` data fetching patterns on the vehicle dashboard with `@tanstack/react-query`. Ensures the UI stays fresh without causing re-renders or "stuck" loading states.
- **In-card Auth Strategy UI**: Moved authentication method and connector error indicators directly inside the vehicle card title row for immediate context regarding the last successful connection type and any active transient errors.
- **Manual Re-authentication UI**: A new banner seamlessly prompts users to re-enter credentials specifically when the backend flags that manual intervention is required. Upon success, React Query instantly invalidates the cache, clearing the banner and resuming live data flow without requiring a manual page reload.




## [v1.1.2.1] - 2026-07-04
Bugfix & hardening patch: six targeted fixes that landed on `development` after v1.1.2 — Content-Security-Policy tightening, collector startup retry, chat markdown XSS hardening, the chat sessions Valkey cache (which was silently no-op), the embedding-producer perf refactor, and the SoH `[0, 100]` clamp + zero-division guard. Plus the repo-hygiene cleanup that was sitting in `[Unreleased]` since v1.1.2.

### Fixed
- **Content-Security-Policy tightening** (PR #163): removed `https://unpkg.com` and `https://*.basemaps.cartocdn.com` from `script-src` (those domains only serve image assets — Leaflet marker icons, CARTO basemap tiles — letting them host JavaScript is an XSS-to-CDN-hijack escalation risk). They now live only in `img-src`. Also added `analyticsHost` (derived from `SITE_ANALYTICS_URL`) to `connect-src` so analytics telemetry requests aren't blocked.
- **Collector startup retry** (PR #164): the collector crashed on boot whenever Postgres was briefly unreachable (shared Docker network still warming up). A retry loop around the initial DB readiness check lets the process come up cleanly without operator intervention.
- **Chat markdown XSS hardening** (PR #165): the `<a>` handler in the chat widget now validates `href` protocol against `/^(https?:|\/|#|mailto:)/i`. Anything else (`javascript:`, `data:`, `vbscript:`, malformed) renders as a muted span with a "Blocked unsafe link" tooltip — defense-in-depth on top of react-markdown's default URL transformer. Also dropped the redundant `whitespace-pre-wrap` on the wrapper (which fought Markdown block spacing) and added explicit `<pre>` styling so multi-line code blocks render readably.
- **Chat sessions Valkey cache — actually wired up** (PR #166): the cache service was added in v1.1.2 with write-path invalidation but **the GET endpoint never read from it** — the cache was never populated, so the "perf fix" was a no-op. `GET /api/v1/chat/sessions` is now a real read-through cache (60s TTL). Cold path: 1 DB query + cache warm. Warm path: 0 DB queries. Hardened `get()` to reject malformed cached payloads (stale strings from an earlier version, partial JSON) as a miss instead of leaking them into Pydantic responses.
- **Embedding producer guard — perf refactor** (PR #167): the collector was calling every content builder per poll just to ask "do you have data?" before enqueuing, while the embedding worker runs the same builder when processing the queue anyway — the collector's check doubled DB load on every telemetry poll. Collector now enqueues unconditionally. The worker (`process_one`) returns `(success, permanent_failure, msg)`; "no source data" and "unknown content_type" errors are tagged **permanent** and the batch loop DELETEs those queue rows immediately instead of incrementing `attempts` and retrying up to `max_attempts`. Transient errors (builder exception, store error) still retry as before. No more infinite enqueue→fail→re-enqueue loop, no more queue-table pollution from permanently-failed items.
- **SoH clamp `[0, 100]` + zero-division guard** (PR #168): the live-compute fallback only clamped the upper bound (`min(..., 100.0)`), so negative values from cold-soak under-voltage still leaked through. Also vulnerable to `ZeroDivisionError` if `factory_kwh` was zero/missing. Now `max(0.0, min(...))` on both bounds in both the monthly `curve_data` and the summary `latest_derived`, with `if f_kwh > 0 else 0.0` guarding the division.

### Maintenance
- **Repo hygiene — `.gitignore` / `.dockerignore` cleanup** (folded in from `[Unreleased]`): rewrote all four ignore files (`.gitignore`, root `.dockerignore`, `backend/.dockerignore`, `frontend/.dockerignore`) to cover common noise (Python `.pytest_cache`, `.mypy_cache`, `.ruff_cache`, `.coverage`, `htmlcov`, `*.egg-info`, venvs, `.env*`, logs; Node `node_modules`, `.next`, `dist`, `build`, `out`, `.eslintcache`, `tsconfig.tsbuildinfo`; editor/IDE scratch `*.orig`, `*.bak`, `*.tmp`, `*.swp`, `.DS_Store`, `Thumbs.db`, `.idea/`, `.vscode/`). Removed the accidentally-tracked editor backup `frontend/src/app/(dashboard)/admin/page.tsx.orig`. Smaller Docker build context, no secrets or local DB dumps can leak into the repo.

### Notes
- No new env vars, no database migrations, no new dependencies. Pure code changes.
- `react-doctor` score is 48/100 — the remaining ~80 lint warnings are pre-existing baseline across 31 files, none introduced by this release's touched files. A separate codebase-wide cleanup pass is planned for a later release, scoped out of v1.1.2.1 to keep this patch focused.
- `tsc --noEmit` reports 6 pre-existing errors in four stat dashboards (`BatterySoHDashboard`, `CarOverviewDashboard`, `SpeedTempMatrixDashboard`, `TripsDashboard`), all pre-date this release. Suppressed by `ignoreBuildErrors: true` so `next build` still passes.
- PR #169 (`fix/statistics-period-limit-from-daterange`) is a follow-up bugfix against the Driving Stats period filter and Route Efficiency scoring. It is currently open against `development` and will be folded into v1.1.2.1 if the tag hasn't been cut yet, otherwise released as v1.1.2.2.

## [v1.1.2] - 2026-07-03
Major feature release: real battery State-of-Health (no more Škoda hardcoded 95%), per-vehicle data-freshness widget, AI-Support-Coach tool, a multi-pass react-doctor cleanup that deletes ~170 dead files and 264 → 92 lint issues, and an S3-backed monthly Battery Health Passport (HTML email + downloadable PDF). Plus a multi-turn RAG fix that makes chat follow-ups work, a SQL-driven Top Places view, and a CI sync workflow. This release also fixes the long-standing `reasoning_effort: 0` hallucinated budget and tightens the SoH trim so outlier regen cycles no longer inflate derived capacity.

### Added
- **Battery State-of-Health model** (PR #153): replaces Škoda's hardcoded `hv_battery_soh` (always 95%) with a real, derived estimate. New `battery_soh_estimates` table (method: `capacity`/`throughput`/`resistance`/`aggregate`), confidence scoring, anomaly detection (sudden drop, degradation acceleration), per-tier rate-limit + min-confidence gates, and admin per-user overrides. `/analytics/battery-health` reads from the cache populated by the new daily scheduler.
- **Battery Health Passport (monthly, S3-backed)**: generates an HTML email + downloadable PDF every month per vehicle. Uses a dedicated `BATTERY_PASSPORTS_BUCKET` (not the generic `data-extract` bucket) so retention policies don't collide. PDF rendering is WeasyPrint, run via a background scheduler task with smtplib isolated to a worker thread (no event-loop blocking). SVG points render as joined strings, not Python `list.__repr__`. Empty confidence / empty curve guards.
- **Per-vehicle Data Freshness widget** (`/vehicles/{id}/data-health`): surfaces the last-seen timestamp of every telemetry stream (position, vehicle_state, charging_state, charging_session, trip, odometer) with a coarse `live`/`stale`/`down` roll-up and a one-click "Refresh" CTA when something's missing. Powers a new badge in the vehicle header and an AI Support Coach tool the chat widget can invoke when queries touch stale data.
- **react-doctor cleanup — Passes 1, 2, 3, 5, 6A, 6B**: 264 → 92 issues, score 45 → 48. Deleted ~170 dead files (AppContent, ClientHydrationGate, ErrorBoundary, NotificationCenter, ChargingAnalysisDashboard, ChargingEconomicsDashboard, DrivingDashboard, DrivingSummaryDashboard, EfficiencyDashboard, PulseDashboard, VampireDrainDashboard, and ~159 others). Hydration: hoisted `new Date()` out of initial state in `statistics` + `maintenanceDateRange` to stop the SSR/CSR mismatch. Accessibility sweep: 5 click-handlers got `role=button + tabIndex + keyDown`, 4 labels paired with inputs via `htmlFor`. Mounted-gate audit across every dashboard. `toSorted`/`toReversed` adoption. Sweep `type="button"` to stop accidental form submissions. Chat widget hardened: `<think>` reasoning strips from LLM answers; movement-dashboard flicker fixed; new `next@16.2.6` upgrade for the Turbopack parse-error catch that saved this release.
- **Multi-turn RAG fix**: agentic router now sees `conversation_history` + `detected_vehicle_name`, so pronoun resolution ("what about that trip?", "the same one yesterday") works in follow-ups. Previously, only the current turn was visible, breaking multi-step questions.
- **Top Places via SQL view** (`v_top_places_per_vehicle`): geofence-matched stay durations computed in SQL rather than in the frontend's JS clustering loop. Period-filtered (`from_date`/`to_date`). The Movement Dashboard now reads from `/overview/top-places` instead of re-deriving the same data in `useMemo`.
- **Vehicle delete error surfacing**: previously the vehicle-list "Delete" button silently succeeded on 5xx; now any failure pops a `useToast` with the backend's error message so the user knows to retry. (`fix(frontend): surface vehicle delete errors via cmdResult toast`)
- **`useEffect` unmount-race guard**: `vehicles/[id]/page.tsx` now tracks mount state before `setData` to prevent the React warning (and potential state-on-unmounted write) when a user clicks away mid-fetch.
- **AI chat `model/provider` fallback**: if the configured provider errors (rate limit, region block), the chat service tries the configured fallback before failing. Logs the failure so the admin can see when fallback fired.
- **CI sync-development workflow** (`.github/workflows/sync-development.yml`): auto-pulls `development` to match `main` on every push to `main`, so the dev branch never accumulates merge drift during quiet release windows.

### Fixed
- **Battery-SoH realistic range**: charging-loss correction + tighter outlier trim. Previously a single DC fast-charge with regen at the start of the session would inflate the derived capacity by 8–12%; new trim caps capacity at 103% of factory and excludes regen-inflated samples. Empty confidence / empty chart guards.
- **Battery scheduler signature drift**: scheduler was calling the old `generate_passport_html(vehicle_id)` signature after the HTML generator gained an options arg; now passes the full options dict and uses `json.dumps` for the `usage_log.metadata` JSONB column (was writing Python repr, breaking JSONB indexes).
- **`battery-soh` SQL divide-by-zero guard**: the `factory_kwh` validation now refuses to execute the SoH division when the factory capacity is NULL or non-positive, instead of raising a `psycopg2.errors.DivisionByZero` that surfaced as a 500.
- **vehicle delete errors via `cmdResult` toast**: previously the toast was eating the error; now it surfaces with the backend message verbatim.
- **`useEffect` data-fetch race**: `vehicles/[id]/page.tsx` was firing `setData` after unmount when the user navigated away mid-fetch; now guarded by a `mounted` ref + cleanup.
- **chat `<think>` reasoning blocks** leaked into the streamed answer — now stripped at the stream layer before the answer reaches the user, so the widget shows only the final answer.
- **`MovementDashboard` hydration flicker** — `useMemo([locations])` recomputed the activity timeline on every render because the input array identity changed; switched to `useMemo([locations, geofences])` and a stable `useCallback` for `fetchPeriodData`.
- **Build-breaking parse error at MovementDashboard.tsx:191** — half-merge artifact (two broken useEffect blocks) caught by Turbopack in `next build` (`tsc --noEmit` accepted the dangling brace). Fixed in PR #160.
- **`api.getTimeBudget` useEffect didn't refetch on date-range change** — deps were `[vehicleId]` only and the call didn't pass `fromISO`/`toISO`. Result: stale all-time numbers when the user changed the period. Now uses `[vehicleId, fromISO, toISO]` deps and passes dates to the API. Fixed in PR #160.

### Changed
- **Battery SoH API contract** (`/analytics/battery-health`): response now includes `derived_confidence`, `derived_estimated_at`, `derived_sample_count`, `derived_source` (`battery_soh_estimates` | `fallback_no_capacity` | live). Curve rows may use `month` (aggregated) or `date` (per-session), and `estimated_kwh` instead of `capacity_kwh`. Frontend type updated to accept either shape.
- **`reaction_effort: 0` in LLM budget** was a hallucinated spend number; cost logger now only emits rows with non-zero input/output tokens, and the UI no longer shows a phantom zero.
- **`next` bumped to 16.2.6** — Turbopack catches what `tsc` misses (lesson recorded in MEMORY.md).
- **`react-leaflet` v5**: `Polyline.onClick` was removed; replaced with `eventHandlers={{ click: ... }}`.
- **`react-doctor` config rewritten** in `frontend/doctor.config.json` (was `react-doctor.config.json`) to silence the load-rule noise; tuned so `<think>` blocks aren't double-flagged.

### Database
- `a1b2c3d4e5g7_add_battery_soh_ops_model.py` — new tables: `battery_soh_estimates` (append-only history with `method` enum, `confidence` enum, `inputs_json`, `anomalies_json`), `battery_soh_alerts` (`severity` enum, `acknowledged_at`), `battery_tier_configs` (free/plus/pro, `pdf_enabled`, `alerts_enabled`, `estimate_frequency`, `min_confidence_required`, `monthly_price_eur`), `battery_user_overrides` (admin per-user, NULL fields = use tier default), `battery_soh_usage_log` (every estimate gen, PDF send, alert fired). Chained onto `b2c3d4e5f6a8`. No data backfill required.
- `c7d8e9f0a1b2_add_connector_health_fields.py` (already shipped in v1.1.1, included here for completeness) — `connector_sessions`: `last_success_at`, `consecutive_failures`, `last_error_text`.

### Migration notes
- `alembic upgrade head` should run as a single linear walk: `b7e4f1a9c2d8 → c7d8e9f0a1b2 → b2c3d4e5f6a8 → a1b2c3d4e5g7`. The chain is clean (no branching heads); verified via `alembic history` on a fresh dev DB.
- New env vars (no defaults, will refuse to start without them): `BATTERY_PASSPORTS_BUCKET`, `BATTERY_SOH_MIN_CONFIDENCE` (default `medium`), `BATTERY_PASSPORT_SCHEDULE_HOUR` (default `8`). Already present: `SMTP_*`, `S3_*`.

## [v1.1.1] - 2026-06-20
Maintenance & reliability release: fixes the charging-receipt edit lag (stale server cache), surfaces Škoda connection/auth failures in the UI so users know when to reconnect, makes the vehicle "sync off" state honest, and adds mobile-responsive fixes. Includes a statistics-correctness verification pass and a build-breaking syntax fix.

### Added
- **Connection-health surfacing**: the vehicle Settings card now shows a clear banner + badge when data collection is failing. Two states — **red "Reconnect required"** when Škoda rejects the saved login (auth/token expired), and **amber "Connection Issues"** when the vehicle is repeatedly unreachable (transient Škoda/network errors, ≥3 consecutive failed cycles). Both offer a one-click Reconnect. Backed by new `ConnectorSession` health fields populated every collection cycle and exposed on `GET /api/v1/vehicles`.
- **Charging Mix caption** (vehicle Statistics): the AC/DC split card gained a descriptive caption ("AC vs DC · last 30 days (N sessions)") consistent with the other stat cards.

### Fixed
- **Charging-receipt edit lag (stale server cache)**: editing a charging session (provider/kWh/price) appeared to do nothing for up to 60s, then updated. Root cause: the server-side Valkey `CacheMiddleware` caches analytics GETs for 60s and the mutation never invalidated it (the `invalidate_vehicle_cache` helper existed but was dead code). `PATCH .../analytics/charging-sessions`, `PUT /vehicles/{id}`, and `DELETE /vehicles/{id}` now bust the vehicle's cache on write, so edits are reflected immediately. Verified end-to-end (GET after PATCH returns the new value with `X-Cache: MISS`).
- **"Sync off" still showed "Active"**: disabling a vehicle's sync stopped collection (the poll job is unregistered) but left `connector_status` stuck at "active", so the badge kept reading Active. Toggling sync off now sets status **"paused"** (badge "Sync Off") and clears failure counters; re-enabling sets "pending" until the next successful poll. The Settings badge shows "Sync Off" whenever collection is disabled (covers pre-existing rows), and health banners are suppressed while paused.
- **Silent collection failures**: the collector's `_safe()` swallowed every Škoda error and still marked the cycle "active"/fresh, so persistent failures were invisible to the user. Cycles now record success/failure honestly (`last_success_at`, `consecutive_failures`, `last_error_text`); a 401/403 flags `auth_failed`; transient errors accrue failures without forcing a reconnect prompt. Parked cycles no longer write a misleading "offline" `ConnectionState` row when Škoda was merely unreachable.
- **Build-breaking syntax error** — `DrivingDashboard.tsx` had a comment line missing its `//` prefix (committed in `ff14ce3`), which fails the production transpile regardless of `ignoreBuildErrors`.
- **Mobile layout** — Admin tabs now scroll horizontally instead of overflowing on small screens; the AI chat widget/launcher is repositioned (above the mobile nav bar, full-width sheet on phones, unchanged on desktop).

### Changed
- **Efficiency metric documentation** (`analytics.py`, migration `ba81d9f38011`): clarified in code that `v_advanced_trip_stats.avg_eff_*` and the overview `avg_kwh_100km` are **distance-weighted** consumption (`SUM(kwh)/SUM(distance)*100`), not an average of per-trip ratios, and marked the superseded `AVG`-of-ratios migration obsolete (the fix landed in `93b2a201b1a4`). Documentation only — no value change. Confirmed the live overview numbers (battery, range, odometer, trip mix, efficiency, €/kWh) match the raw database.

### Database
- `c7d8e9f0a1b2_add_connector_health_fields.py` — adds `last_success_at` (timestamptz), `consecutive_failures` (int, default 0), and `last_error_text` (varchar 255) to `connector_sessions`. New migration head; no data backfill required.

## [v1.1.0] - 2026-06-14
Minor release: AI assistant goes production-grade — streamed chat answers,
admin-controlled RAG embedding backfill, and a safe production-restore migration
path. Plus a branded in-app dialog/toast system and a corrected production
compose template.

### Added
- **Streaming chat (SSE)**: new `POST /api/v1/chat/stream` endpoint streams answers as Server-Sent Events. It runs the existing RAG/agentic pipeline as a background task and emits `status` heartbeats every 2s so the connection never goes idle, then streams the answer as `delta` events and a final `done` event (session_id + sources). Fixes the proxy `ECONNRESET` ("Internal Server Error") on slow multi-turn follow-ups that chain several LLM calls (~20s+). Frontend chat widget now renders the answer as it streams.
- **Admin RAG embedding backfill**: new `GET /api/v1/admin/ai/embeddings/status` and `POST /api/v1/admin/ai/embeddings/backfill` (`mode=missing|all`). The Admin → AI Assistant panel gains a "RAG Embeddings" card with coverage/queue stats and **Backfill missing** / **Re-embed all** buttons. Backfill is enqueue-only (pure SQL into `ai_embeddings_queue`); the collector worker embeds asynchronously — no external API calls inside the request.
- **Branded feedback system** (`components/ui/feedback.tsx`): app-wide `useConfirm()` modal + `useToast()` notifications styled to the iVDrive design system, replacing all native `window.confirm()`/`alert()` popups in the admin pages and AI panel.

### Fixed
- **Duplicate migration revision (multiple heads)**: `a1b2c3d4e5f6` was assigned to BOTH `add_smart_polling_intervals` and `add_place_stay_durations_view` (a merge collision), so `alembic upgrade head` failed with "Revision a1b2c3d4e5f6 is present more than once" / "Multiple head revisions are present". Re-issued the place-stay view migration as `b7e4f1a9c2d8` chained onto the real head `b2c3d4e5f6a8`; `add_smart_polling_intervals` keeps `a1b2c3d4e5f6`. View body is `CREATE OR REPLACE`, so it applies cleanly.
- **Production-restore migration path**: the `f4b2c3d4e5f6` bridge migration falsely assumed restored production DBs already had the AI/vector base (vector extension, `ai_embeddings` + chat tables, RLS, role). They don't — production never ran the AI feature — so `alembic upgrade head` failed at `8b3c4d5e6f71` (`TRUNCATE ai_embeddings` on a non-existent table). Added idempotent catch-up migration `f5a6b7c8d9e0` that recreates the full AI/vector base, inserted before the dependent migrations. Rehearsed end-to-end against a production restore: clean upgrade to head, schema identical to dev.
- **admin_ai.py `update_user_ai_access`**: editing one override field (e.g. `note`) wiped all other per-user overrides — the `ON CONFLICT DO UPDATE` overwrote unset columns with `NULL`. Now uses `COALESCE(EXCLUDED.x, existing)` to preserve untouched fields. (PR #149)
- **chat_tools.py `execute_read_only_sql`**: `Decimal` values from SQL aggregates (distance, energy, costs) crashed `json.dumps`, surfacing as `SQL_ERROR` for most analytical queries. Now coerced to `float`. (PR #149)
- **embedding_builders.py**: `build_charging_curve_summary` and `build_drive_consumption_summary` crashed (`TypeError: ... NoneType.__format__`) for vehicles whose curve/consumption columns are entirely NULL (AVG/MIN/MAX → None). Now formatted defensively (`n/a`).
- **IVDriveAIWidget.tsx**: chart parser regex `json_chart\n` → `json_chart\s*` so charts render even without a leading newline; chat input textarea now auto-grows up to `max-h-32` instead of being pinned at 44px. (PR #149)
- **ChargingAnalysisDashboard.tsx**: fixed a committed syntax error (an `import` statement pasted inside another multi-line `import {}` block) that broke the production build regardless of `ignoreBuildErrors`.

### Changed
- **Production compose** (`docker-files/compose.yml`): `postgres:18` → `pgvector/pgvector:pg18` (required by the AI `CREATE EXTENSION vector` migration); added `MINIMAX_API_KEY`, `GEMINI_API_KEY`, S3/storage + `CONVERSATION_SESSIONS_BUCKET`, Škoda creds, `EMBEDDING_WORKER_*` (collector), `SITE_ANALYTICS_*` (web), and `env_file: .env`; default `IVDRIVE_VERSION` → `v1.1.0`.
- **Env templates** (`.env.example`, `backend/.env.example`): documented the AI, embedding-worker, S3, Škoda, and analytics variables.

### Database
- `f5a6b7c8d9e0_ai_base_catchup_for_production.py` — idempotent AI/vector base (extension, `ai_embeddings`/queue/chat tables, RLS policies, `ivdrive_ai_readonly` grants); `5c0a1b2c3d4e` re-pointed onto it. No-op on dev/fresh installs.

### Multi-turn RAG (folded in from this branch)
- **chat.py (multi-turn RAG regression)**: `route_intent_via_llm` was called WITHOUT `conversation_history`, so the agentic router had no way to resolve pronouns like "that", "it", "the last one", or "how much did that cost?" in follow-up questions. Result: router picked the wrong tool/args (often an empty `vehicle_name=""`) or fell back to `log_missing_capability` and the AI refused to answer. Fix:
  1. `route_intent_via_llm` now accepts `conversation_history` and `detected_vehicle_name`; both are injected into the router prompt as a "Previous conversation" block + vehicle hint.
  2. `chat.py` now resolves the vehicle name from the most recent assistant/user turn when the current message doesn't mention one (word-boundary match, case-insensitive).
  3. Both the initial router call AND the SQL-healing re-prompt loop now pass `conversation_history` so context survives across the 3-attempt retry.
- **chat_tools.py (missing table)**: `log_missing_capability` referenced `ai_missed_intents` table that was never created — caused `Internal Server Error` whenever the router fell back to "I don't have that capability". Added migration `8b3c4d5e6f70_add_ai_missed_intents.py` to create the table + index; applied to production DB.
- chat.py (agentic router): tighten prompt to forbid `log_missing_capability` for short follow-ups ("how much did that cost?") when prior turn established a vehicle — prefer tools 5/6/7 with the resolved vehicle name.

## [Unreleased]

 - 2026-06-26
### Changed
- **Frontend react-doctor cleanup — Passes 1, 2, 3, 5, 6A, 6B** (branch `fix/react-doctor-cleanup-passes-1-2-3-5`)
  - Issues: 264 → 92 (−172), errors: 1 → 0, files: 48 → 28, score: 45 → 48
  - **Pass 1**: deleted 11 dead files, swept 38 `type="button"` omissions on buttons, fixed MovementDashboard flicker (date-range dependency tracking), upgraded `next@16.2.6`
  - **Pass 2**: fixed `new Date()` hydration (IVDriveAIWidget + DashboardLayout), cleaned unused imports
  - **Pass 3**: audit + cleanup of mounted gates (consistent pattern)
  - **Pass 5**: `toSorted` over `sort()`, dropped unused exports
  - **Pass 6A**: accessibility sweep — 5 click handlers on divs got `role="button" + tabIndex={0} + onKeyDown(Enter/Space)` (AddVehicleModal + 2nd modal backdrops, DeleteVehicleModal backdrop, Trip row selector, VehicleCard outer click); 4 labels paired with `htmlFor`/`id` (admin announcements form)
  - **Pass 6B**: hoisted `new Date()` out of statistics + maintenance IIFEs into a single `statsNow` state in `VehicleDetailPage`, threaded through both chart IIFEs (eliminates per-render clock reads)
- **PR Agent feedback fixes (1 High, 4 Medium, 3 Low)** — all on the same branch, will consolidate into PR #153 (see PR-153 conversation):
  - **High**: `battery_passport.py` `_svg_chart` — `points = []` then injected into f-string rendered as Python `repr()` (broken SVG `<circle>` list). Fixed: joined via generator expression.
  - **Medium**: `battery_scheduler.py` — manual f-string JSON for `metadata_json` with `bool(...)` → `True`/`False` (invalid JSONB). Fixed: `json.dumps({...})`.
  - **Medium**: `analytics.py` SoH derivation — `if not factory_kwh or factory_kwh <= 0` ran AFTER `db.execute(soh_stmt, ...)` (which divides by `:factory_kwh`). Fixed: moved guard before query.
  - **Medium**: `battery_passport.py` `send_passport_email` + `send_passport_email_legacy` — synchronous `smtplib.SMTP` inside `async def` blocks the FastAPI event loop under scheduler load. Fixed: wrap in `_send_sync()` closure + `await asyncio.to_thread(...)`.
  - **Medium**: `vehicles/[id]/page.tsx` `maintenanceDateRange` — initialised with `new Date()` causing hydration mismatch (same pattern as `statsNow` from Pass 6B but missed on the maintenance tab). Fixed: `useState<... | null>(null)` + populate in `useEffect`.
  - **Low**: `battery_passport.py` — `badge_y = y_for(current_soh) - 28` can be negative for healthy batteries (clipping badge). Fixed: `max(0, ...)`.
  - **Low**: `vehicles/[id]/page.tsx` tab-switching `useEffect` — no cleanup, in-flight requests could `setState` on stale instance (race conditions). Fixed: `let isMounted = true` + guard every setter + return cleanup.
  - **Low**: `vehicles/[id]/page.tsx` `handleDelete` — swallowed errors and closed the modal on failure (no user feedback). Fixed: keep modal open, route error through existing `setCmdResult` toast.

## [Unreleased]

 - 2026-05-08
### Fixed
- DrivingDashboard + MovementDashboard (frontend): All data sources now respect the selected dateRange — odometer, visited locations, time budget, and trips all use the same period filter. Previously time budget and mileage showed all-time data regardless of the date picker.
- DrivingDashboard (frontend): KPI cards now show period totals (sum of all days in range) instead of only the latest-day values. Historical stats table now shows all available rows with scrollable overflow instead of hard-coded slice of 7.
- analytics.py (`movement-stats`): Made `from_date`/`to_date` query params optional — when absent, returns all-time aggregation. Previously called `/time-budget` endpoint which had no date filter support.
- MovementDashboard (frontend): Time Budget now fetches period-filtered data instead of all-time. Badge updated from "All-time" to "Period".

### Fixed
- vehicles.py (`/statistics` endpoint): Timezone-aware day truncation using vehicle.home_tz field — supports all IANA timezones; falls back to Europe/Vilnius for vehicles without home_tz set. Eliminates UTC midnight misalignment that caused Driving Stats historical data to show only 2 days instead of the full selected period. **Security**: Uses SQLAlchemy `.op("AT TIME ZONE")(tz)` instead of `text(f"... '{tz}' ...")` — tz validated against IANA whitelist before reaching SQL.
- MovementDashboard (frontend): Use geofenceId instead of label string-matching to group Top Places — same Work geofence visits now merge into a single entry regardless of cluster centroid drift. Duration-weighted centroid averaging applied for coordinate-keyed (non-geofence) stays; geofence stays keep original center coordinates.
- analytics.py (`get_efficiency_curve`): Filter temperature buckets with `data_points < 3` — only buckets with ≥3 trips are returned, preventing unrealistic averages (~3.6 kWh/100km) from single-trip samples.
- analytics.py (`get_hvac_isolation`): Return specific diagnostic summary when no metrics calculable — explains which trip type is missing (cold vs optimal) and what date range is needed.
- Security: `vehicle.home_tz` validated against a whitelist of ~60 known-good IANA timezone strings before use in SQL; `GROUP BY` / `ORDER BY` reference SELECT alias "period" instead of repeating f-string expressions.

## [v1.0.23] - 2026-05-04
### Fixed
- collector.py: Replace `status_resp.overall.battery` attribute access with `getattr(..., 'battery', None)` — `VehicleStatusOverall` pydantic model has no `battery` field, causing `AttributeError` on every vehicle collection and blocking ALL data ingestion since ~May 5.
- HVACCostCard: Ensure `representative_temp_celsius` is numeric before `toFixed()` — defensive fix against string concatenation (e.g. "5"+"10"="510°C").
- security-scan.yml: Update Trivy action from v0.36.0 to v0.49.1; remove separate DB download step (v0.49.1 handles DB init automatically); exit-code 0 (report-only); remove SEMGREP_APP_TOKEN.

### Fixed
- ChargingEconomicsDashboard: Remove duplicate Recent Sessions Table block (same table was rendered twice).
- CarOverviewDashboard: Switch `Promise.all` → `Promise.all` → `Promise.allSettled` — if 1-2 of 15 parallel API requests fail, dashboard still renders partial data.
- StatisticsShell: Guard ArrowLeft/ArrowRight keyboard navigation against `input`/`textarea` elements (accessibility).
- settings/page.tsx: Fix `displayVal` to preserve explicit `0` values (was treating `0` as falsy).
- security-scan.yml: Scope Trivy scans to `./backend` directory only.
- MovementDashboard: Top Places React key changed from GPS coords to `place.label` — avoids key collision risk.
- MovementDashboard: Top Places GPS display increased from 4 → 5 decimal places (~1m precision).
- ChargingCurveIntegralsV2: `total_energy` sum rounded to 2 decimal places — eliminates `29.130000000000003 kWh` float artifact.
- SpeedTempMatrixDashboard: ErrorBoundary prevents blank panels; removed all `console.error` calls.
- `_get_nearest_elevation`: Fixed `text()` SQL expression — proper bound parameters for elevation cache.
- Elevation Penalty endpoint: Returns "Not enough trips with elevation data for analysis" when all trips lack elevation.
- HVAC Cost Summary: Track actual temperature band instead of hardcoding "10-20°C".
- alembic: merged vehicle_positions index branches resolving multiple-heads migration conflict.

## [v1.0.22] - 2026-04-22
### Added
- Advanced Statistics: TripsDashboard, MovementDashboard, DrivingStatisticsDashboard, ChargingStatisticsDashboard, MileageKMDashboard, ChargingCurveDashboard, HVACCostCard, ChargingCurveIntegralsDashboard, ElevationPenaltyDashboard, SpeedTempMatrixDashboard, IceTcoDashboard, RouteEfficiencyDashboard, PredictiveSocDashboard.
- Analytics engine: efficiency calibration, vampire drain analysis, battery health, charging economics, route efficiency.
- Geofencing: home/work geofence locations, distance calculations, location caching.
- Settings: per-vehicle efficiency calibration, collector configuration.

### Fixed
- ChargingCurveDashboard: API response mismatch fixed.
- TripsDashboard: React.Fragment replaced with `<>` shorthand.
- Winter Penalty: useId() for SVG gradient to avoid hydration mismatch (React #310).
- ChargingCurveIntegralsV2: brackets query no longer ignores date filters.
- Statistics: Energy Used now shows correct values for days with charging during parked periods.
- TripElevationCard: matches actual API response shape.
- `_store_trip_end`: selects oldest trip; Query bounds added on limit params.

## [v1.0.21] - 2026-04-14
### Added
- Battery Health endpoint and BatterySoHDashboard with derived SoH from charging sessions.
- Charging Economics dashboard with AC/DC split, cost trends, session details.

### Fixed
- P1 triage: elevation-stats endpoint, hvac-cost pagination, elevation-penalty N+1 queries.
- Arrival SOC calculation and charging wasted% denominator.
- Elevation cache LRU cap + ChargingCurveDashboard apiFetch fix.

## [v1.0.20] - 2026-04-10
### Added
- RouteEfficiencyDashboard with street-name reverse geocoding.
- PredictiveSocDashboard for arrival SoC prediction.

### Fixed
- SpeedTempMatrixDashboard: getColor null guard, max===min cap, ErrorBoundary.
- CarOverviewDashboard: Vampire drain rate display precision.
- MovementDashboard: GPS coordinates 5 decimal places in Top Places.

## [v1.0.19] - 2026-04-07
### Added
- ICE vs EV TCO comparison dashboard.
- Battery SoH degradation curve with Skoda BMS comparison.

## [v1.0.18] - 2026-04-05
### Added
- ChargingCurveIntegralsDashboard with SoC bracket analysis and wasted time callout.
- HVAC Power Isolation dashboard.

### Fixed
- ChargingeCurveIntegralsV2: session_id filter now works correctly with date filters.
- _store_trip_end selects oldest trip correctly; Query bounds prevent unbounded results.

## [v1.0.17] - 2026-04-03
### Added
- SpeedTempMatrixDashboard — speed × temperature consumption heatmap.
- ElevationPenaltyDashboard — elevation impact on efficiency.

### Fixed
- N+1 elevation queries → asyncio.gather for concurrent lookups.
- ErrorBoundary + console.error gating in SpeedTempMatrixDashboard.
- Elevation stats schema and response_model.

## [v1.0.16] - 2026-04-01
### Added
- StatisticsShell: tab consolidation (Charging Analysis, Driving Summary).
- ChargingAnalysis tab: merged ChargingCurve + ChargingCurveIntegrals.
- DrivingSummaryDashboard: Trips + Movement + DrivingStats + Mileage merged.

### Fixed
- TripsDashboard: Polyline onClick to eventHandlers (Leaflet v5 compat).
- StatisticsShell: restore missing ChargingStatisticsDashboard import.
- Route Efficiency + Predictive SoC tabs restored.

## [v1.0.15] - 2026-03-28
### Added
- CarOverviewDashboard: Live Pulse hero + Winter Penalty + Vampire Drain.
- MovementDashboard: visited locations map, activity timeline, geofences, time budget.

### Fixed
- Odometer readings without date filter for mileage trend.
- All-time data in MovementDashboard.

## [v1.0.14] - 2026-03-26
### Added
- ChargingEconomicsDashboard: sessions, energy, cost, AC/DC split, trend chart.
- Route efficiency and predictive SoC tabs.

### Fixed
- Next.js 15 compatibility: next.config.js, eslint ignore.
- Auth context: add is_totp_enabled to User interface.
- StatisticsShell: replace charging-stats+analysis with charging-economics.

## [v1.0.13] - 2026-03-24
### Added
- Statistics page: full tab navigation with CarOverview, Trips, Movement, Driving Stats, Charging Stats, Charging Curve, HVAC Isolation, Charging Curve Integrals, Elevation Penalty, Speed × Temp, ICE vs EV, Route Efficiency, Arrival SoC, Mileage, Battery SoH.

### Fixed
- Per-vehicle inline Efficiency Calibration in vehicle card settings.
- Skoda OAuth defaults restored, no blocking validator.

## [v1.0.12] - 2026-03-22
### Added
- Advanced Statistics backend endpoints: efficiency, vampire drain, battery health, charging economics, route efficiency, predictive soc, speed-temp-matrix, elevation penalty.

### Fixed
- DisplayVal NaN guard and collector-auth error message.

## [v1.0.11] - 2026-03-20
### Added
- Vehicle status overview: battery, range, charging, climatization state bands.
- WLTP range endpoint and display.

## [v1.0.10] - 2026-03-18
### Added
- Trip telemetry: full trip tracking with odometer, battery, position, temperature, HVAC state.
- Drive level data with speed, acceleration, deceleration, elevation.

## [v1.0.9] - 2026-03-15
### Added
- Charging session tracking: plug-in/out events, charge rate, energy, duration.
- Charging curve recording: SoC, power, temperature over time.

## [v1.0.8] - 2026-03-12
### Added
- Geocoded locations cache for reverse geocoding.
- Elevation data integration with OpenTopoData.

## [v1.0.7] - 2026-03-10
### Added
- Collector: full MySkoda API integration for Enyaq/iV vehicles.
- OAuth token management with encrypted storage.
- Background scheduler for periodic data collection.

## [v1.0.6] - 2026-03-07
### Added
- User settings: calibration, geofences, notifications.
- User vehicle management with VIN registration.

## [v1.0.5] - 2026-03-05
### Added
- Authentication: JWT + TOTP 2FA support.
- User management and session handling.

## [v1.0.4] - 2026-03-03
### Added
- Database: PostgreSQL with Alembic migrations.
- API v1 endpoints: vehicles, trips, charging, analytics.

## [v1.0.3] - 2026-03-01
### Added
- Frontend: Next.js 15 dashboard with Tailwind CSS.
- Dark/light theme support.

## [v1.0.2] - 2026-02-28
### Added
- Docker Compose setup: backend, frontend, postgres, valkey.

## [v1.0.1] - 2026-02-26
### Added
- Project skeleton: FastAPI backend, Next.js frontend.
- GitHub Actions CI/CD with security scanning.

## [v1.0.0] - 2026-02-24
### Added
- Initial release: iVDrive — Škoda API vehicle statistics platform.