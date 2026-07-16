# MedUnify

Clinical Bluetooth device aggregation into a single unified patient dashboard.

## Stack

Express.js + EJS + PostgreSQL (Neon). No frontend framework.

## Directory map

- `server.js` — entry point; mounts routes, middleware, starts device reader
- `views/` — EJS templates (layout.ejs = landing page; dashboard.ejs = live patient dashboard)
- `views/partials/` — reusable page sections (device-pairing-modal.ejs = Bluetooth pairing UX)
- `public/css/theme.css` — all styles (landing + dashboard)
- `lib/` — shared context/builders (landing-context.js)
- `db/` — database access layer
  - `index.js` — pg Pool singleton
  - `patients.js` — patient record queries
  - `vitals.js` — vital sign reading queries
- `routes/` — Express routers
  - `patients.js` — `/api/patients`, `/api/vitals`, and `/api/patients/:id/readings` (timeline) endpoints
  - `devices.js` — `/api/devices` enrollment: GET/POST/DELETE/PATCH (legacy), POST /enroll (pairing code), POST /pair (token), POST /readings (Bearer ingest), PATCH /:id/revoke
- `docs/device-api.md` — vendor integration guide (3 endpoints, curl examples, auth model)
  - `alerts.js` — `/api/alerts` list active + `/api/alerts/:id/acknowledge`
  - `adminAlertRules.js` — `/admin/alert-rules` rule toggle/edit UI
  - `epicIntegrations.js` — `/api/integrations/epic/*` inbound webhook + outbound trigger
  - `adminEpic.js` — `/admin/integrations/epic` integration log UI
  - `notifications.js` — `/dashboard/settings/notifications` clinician pref CRUD + one-click unsubscribe
- `views/timeline.ejs` — unified vitals timeline view (`/dashboard/patients/:id/timeline`)
- `services/` — background services
  - `deviceReader.js` — simulated device feed (30s interval, guarded by POLSIA_IN_PROCESS_CRONS_ENABLED)
  - `alertEvaluator.js` — evaluates enabled alert rules on every new vital reading; fires alertNotifier after insert
  - `alertNotifier.js` — sends email pages to subscribed clinicians; enforces 10-min per-(patient,rule) cooldown
  - `epicInbound.js` — FHIR R4 inbound event dispatch (Patient.Create/Update, Encounter.Start)
  - `epicOutbound.js` — outbound FHIR Observation posting with retry queue
  - `vitalWithOutbound.js` — wraps insertVital to enqueue outbound job for Epic MRN patients and fire alert evaluation
- `migrations/` — database migrations (timestamp-prefixed JS files)

## Database

- `patients` — id, name, age, program, device_ids (JSONB), epic_mrn (nullable), timestamps
- `vitals` — id, patient_id, device_id, type, systolic/diastolic/spo2/glucose/weight/pulse, recorded_at
- `devices` — id, patient_id, device_type (bp_monitor/glucometer/pulse_ox/scale/thermometer), device_id, display_name, manufacturer, model, serial_number, pairing_code (8-char, 15-min expiry, unique), device_token (nullable, long-lived bearer), status (pending/active/revoked), paired_at, last_seen_at, expires_at, revoked_at
- `alert_rules` — id, metric, operator (gt/lt/between/trend_down/trend_up/delta), threshold_value/low/high, window_minutes, severity, enabled, scope
- `alerts` — id, patient_id, rule_id, reading_id, severity, fired_at, acknowledged_at (nullable), detail JSONB
- `clinician_notification_prefs` — id, clinician_id, email, severity_threshold (critical/warn/all), patient_id (nullable), enabled, unsub_token (opaque)
- `alert_send_log` — id, patient_id, rule_id, alert_id, recipient, sent_at, status, error_message
- `epic_integration_log` — direction, event_type, status, http_code, payload_hash, epic_mrn, attempt, timestamps
- `epic_outbound_jobs` — db-backed queue for outbound FHIR Observation posts (epic_mrn, payload, retry state)
- `_migrations` — tracks applied migration names

## External integrations

- Epic EHR — inbound FHIR R4 webhooks (Patient.Create/Update, Encounter.Start) at `/api/integrations/epic/webhook`; outbound FHIR Observation posts to `EPIC_OUTBOUND_URL` with bearer token; HMAC-SHA256 on inbound via `EPIC_WEBHOOK_SECRET`.

## Recent changes

- 2026-06-25 — Device enrollment flow with token-authenticated ingest: devices table now has pairing_code (8-char, 15-min expiry), device_token (long-lived bearer), status (pending/active/revoked), serial_number, model; POST /api/devices/enroll (clinician → pairing code), POST /api/devices/pair (device → device_token), POST /api/devices/readings (Bearer token auth → vital insert via vitalWithOutbound); PATCH /api/devices/:deviceId/revoke (nulls token); /dashboard/patients/:id/devices page with device table, add modal with pairing code display + expiry countdown; docs/device-api.md for vendor integration.
- 2026-06-25 — Clinician alert paging via email: clinician_notification_prefs table (severity_threshold, patient scope, opaque unsub_token); alert_send_log table with 10-min per-(patient,rule) cooldown; alertNotifier service sends styled HTML email via POLSIA_EMAIL_PROXY_URL; alertEvaluator fires notifier after each new alert insert; /dashboard/settings/notifications settings UI (add/toggle/remove subscribers, recent send log); one-click ?token= unsubscribe endpoint (no PHI in URL); owner email seeded as default all-severity subscriber.
- 2026-06-24 — Clinical deterioration alert engine: alert_rules table with 9 seeded clinical defaults (SpO2 < 90 critical, SpO2 trend_down warn, SBP > 180 / < 90 critical, glucose > 250 / < 70 critical, weight delta > 2 lb/24h CHF warn, HR > 120 / < 50 warn); alerts table with dedup & severity; alertEvaluator service evaluates rules on every vital insert; GET /api/alerts + POST /api/alerts/:id/acknowledge; /admin/alert-rules page for clinician rule toggle/edit; alert banners on dashboard + timeline; alert count chip in sidebar
- 2026-06-24 — Unified vitals timeline view: /dashboard/patients/:id/timeline with sparkline strip per metric, filter chips (device type, reading type, abnormal-only), paginated scrolling timeline cards (colored in-range/borderline/out-of-range chips), copy-to-clipboard per reading, 24h/7d/30d/90d window selector, mobile-responsive at 768px; GET /api/patients/:id/readings endpoint with getTimelineReadings + getSparklineData in db/vitals.js; View Timeline link on dashboard patient header
- 2026-06-24 — Epic EHR webhook integration: FHIR R4 inbound (Patient.Create/Update, Encounter.Start) at /api/integrations/epic/webhook with HMAC-SHA256 verification; outbound FHIR Observation posting via db-backed job queue with exponential-backoff retry; epic_mrn on patients; epic_integration_log + epic_outbound_jobs tables; admin UI at /admin/integrations/epic; 21 integration tests all passing
- 2026-06-15 — Bluetooth device pairing UX: devices table (patient_id, device_type, device_id, status), REST API (GET/POST/DELETE/PATCH /api/devices), 3-step pairing modal in dashboard (type select → QR/manual/autodiscovery connect → confirm), paired devices sidebar with live status refresh every 30s
- 2026-06-11 — Live patient data service: PostgreSQL tables (patients, vitals), API endpoints (GET /api/patients, GET /api/patients/:id/vitals, POST /api/vitals), simulated device reader pushing readings every 30s, dashboard polls live data every 10s with "Updated Xs ago" ticker, SpO2 waveform canvas wired to real data buffer