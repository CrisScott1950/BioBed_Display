const express = require('express');
const path = require('path');
const pool = require('./db/index');
const { buildLandingContext } = require('./lib/landing-context');
const patientsRouter = require('./routes/patients');
const devicesRouter   = require('./routes/devices');
const billingRouter   = require('./routes/billing');
const ehrRouter            = require('./routes/ehr');
const epicIntegrationsRouter = require('./routes/epicIntegrations');
const adminEpicRouter      = require('./routes/adminEpic');
const adminBillingRouter   = require('./routes/adminBilling');
const alertsRouter         = require('./routes/alerts');
const adminAlertRulesRouter   = require('./routes/adminAlertRules');
const notificationsRouter     = require('./routes/notifications');
const { start: startDeviceReader } = require('./services/deviceReader');
const { processBatch: processEpicOutbound } = require('./services/epicOutbound');

const app = express();
const port = process.env.PORT || 3000;

if (!process.env.DATABASE_URL) {
  console.error('ERROR: DATABASE_URL environment variable is required');
  process.exit(1);
}

// Cookie parser (used by analytics to track session_id)
app.use((req, _res, next) => {
  const cookieHeader = req.headers.cookie || '';
  req.cookies = Object.fromEntries(
    cookieHeader.split(';').map(c => c.trim().split('=').map(s => decodeURIComponent(s.trim())))
      .filter(parts => parts.length === 2)
  );
  next();
});

// Capture raw body for HMAC verification on the Epic inbound webhook
app.use((req, _res, next) => {
  if (req.path === '/api/integrations/epic/webhook') {
    let buf = '';
    req.setEncoding('utf8');
    req.on('data', chunk => { buf += chunk; });
    req.on('end', () => {
      req.rawBody = buf;
      try { req.body = JSON.parse(buf); } catch { req.body = {}; }
      next();
    });
  } else {
    next();
  }
});

app.use(express.json());

app.set('view engine', 'ejs');
app.set('views', path.join(__dirname, 'views'));

app.get('/health', (_req, res) => {
  res.json({ status: 'healthy' });
});

app.use(express.static(path.join(__dirname, 'public'), { index: false }));

app.get('/', (_req, res) => {
  res.render('layout', buildLandingContext());
});

// Patient API routes
app.use('/api/patients', patientsRouter);
app.use('/api/vitals',   patientsRouter);
app.use('/api/devices',  devicesRouter);

// Billing eligibility validation
app.use('/api/billing', billingRouter);

// EHR webhook integration (Epic/Cerner) — legacy route kept for backward compat
app.use('/api/ehr', ehrRouter);

// Epic FHIR R4 integration — inbound webhooks + outbound job trigger
app.use('/api/integrations/epic', epicIntegrationsRouter);

// Admin — Epic integration log
app.use('/admin/integrations/epic', adminEpicRouter);

// Admin — billing errors
app.use('/admin/billing-errors', adminBillingRouter);

// Clinical alert endpoints — active alerts, acknowledge
app.use('/api/alerts', alertsRouter);

// Admin — alert rule configuration
app.use('/admin/alert-rules', adminAlertRulesRouter);

// Clinician notification preferences + one-click unsubscribe
app.use('/dashboard/settings/notifications', notificationsRouter);

// Analytics routes
const analyticsRouter = require('./routes/analytics');
app.use('/api/analytics', analyticsRouter);

// Unified vitals timeline — chronological view for a specific patient
app.get('/dashboard/patients/:id/timeline', async (req, res) => {
  try {
    const pool = require('./db/index');
    const patientId = parseInt(req.params.id);
    if (isNaN(patientId)) return res.status(400).send('Invalid patient id');
    const result = await pool.query('SELECT * FROM patients WHERE id = $1', [patientId]);
    if (result.rows.length === 0) return res.status(404).send('Patient not found');
    res.render('timeline', { patient: result.rows[0] });
  } catch (err) {
    console.error('Timeline error:', err.message);
    res.status(500).send('Timeline error');
  }
});

// Clinical patient dashboard
app.get('/dashboard', async (_req, res) => {
  try {
    const [patientResult, statsResult] = await Promise.all([
      pool.query('SELECT * FROM patients WHERE id = 1'),
      pool.query(`
        SELECT
          COUNT(*) FILTER (WHERE program IS NOT NULL) AS enrolled_count,
          COUNT(*) FILTER (WHERE device_ids IS NOT NULL AND device_ids != '[]'::jsonb) AS devices_connected,
          COUNT(DISTINCT jsonb_array_elements_text(device_ids)) AS device_types
        FROM patients
      `),
    ]);

    const patient = patientResult.rows[0] || { id: 1, name: 'Maria Santos', age: 62, program: 'CHF Program', device_ids: [] };
    const stats = {
      enrolledCount: parseInt(statsResult.rows[0]?.enrolled_count) || 1,
      alertsToday: 3,
      devicesConnected: parseInt(statsResult.rows[0]?.devices_connected) || 4,
      deviceTypes: parseInt(statsResult.rows[0]?.device_types) || 4,
      avgResponseMin: 14,
    };

    res.render('dashboard', { patient, stats });
  } catch (err) {
    console.error('Dashboard error:', err.message);
    res.status(500).send('Dashboard error');
  }
});

// Device management dashboard for a specific patient
app.get('/dashboard/patients/:id/devices', async (req, res) => {
  try {
    const patientId = parseInt(req.params.id);
    if (isNaN(patientId)) return res.status(400).send('Invalid patient id');

    const [patientResult, devicesResult, vitalsResult] = await Promise.all([
      pool.query('SELECT * FROM patients WHERE id = $1', [patientId]),
      pool.query('SELECT * FROM devices WHERE patient_id = $1 ORDER BY paired_at DESC NULLS FIRST, created_at DESC', [patientId]),
      pool.query(`
        SELECT v.device_id, MAX(v.recorded_at) AS last_reading_at
        FROM vitals v WHERE v.patient_id = $1
        GROUP BY v.device_id
      `, [patientId]),
    ]);

    if (patientResult.rows.length === 0) return res.status(404).send('Patient not found');

    const patient = patientResult.rows[0];
    const lastReadingMap = {};
    for (const row of vitalsResult.rows) {
      lastReadingMap[row.device_id] = row.last_reading_at;
    }

    res.render('devices', { patient, devices: devicesResult.rows, lastReadingMap });
  } catch (err) {
    console.error('Device dashboard error:', err.message);
    res.status(500).send('Device dashboard error');
  }
});

app.listen(port, () => {
  console.log(`Server running on port ${port}`);
  startDeviceReader();
  // Poll Epic outbound job queue every 60s when in-process schedulers are enabled
  if (process.env.POLSIA_IN_PROCESS_CRONS_ENABLED === 'true') {
    setInterval(() => processEpicOutbound().catch(e => console.error('[epicOutbound]', e.message)), 60000);
  }
});