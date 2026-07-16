// seed-devices.js
// Seeds two active demo devices (BP cuff + pulse ox) for patient 1, then
// POSTs sample readings through the new enrollment + ingest endpoints.
// Run: node seed-devices.js
require('dotenv').config({ path: require('path').join(__dirname, '.env') });

const http = require('http');
const crypto = require('crypto');

const BASE = process.env.APP_URL || 'http://localhost:3000';

async function request(method, path, body, token) {
  return new Promise((resolve, reject) => {
    const url = new URL(path, BASE);
    const opts = {
      method,
      headers: { 'Content-Type': 'application/json' },
    };
    if (token) opts.headers['Authorization'] = `Bearer ${token}`;
    if (body) opts.body = JSON.stringify(body);
    const req = http.request(url, opts, res => {
      let data = '';
      res.on('data', chunk => { data += chunk; });
      res.on('end', () => {
        try { resolve({ status: res.statusCode, body: JSON.parse(data) }); }
        catch { resolve({ status: res.statusCode, body: data }); }
      });
    });
    req.on('error', reject);
    if (body) req.write(JSON.stringify(body));
    req.end();
  });
}

function uuid() {
  return crypto.randomUUID().replace(/-/g, '');
}

async function main() {
  console.log('Seeding demo devices for patient 1...\n');

  // Device 1: Blood Pressure Monitor (Omron BP785)
  const bpToken = uuid();
  const bpResult = await request('POST', '/api/devices/enroll', {
    patient_id: 1,
    device_type: 'bp_monitor',
    manufacturer: 'Omron',
    model: 'BP785',
    serial_number: 'OMRON-BP785-001',
    display_name: 'Omron BP785 — Home',
  });
  console.log('BP Monitor enrolled:', JSON.stringify(bpResult.body));

  // Pair the device immediately so we have a token
  const bpPairResult = await request('POST', '/api/devices/pair', { pairing_code: bpResult.body.pairing_code });
  console.log('BP Monitor paired, token:', bpPairResult.body.device_token ? 'received ✓' : 'MISSING ✗');

  // Device 2: Pulse Oximeter (Masimo MightySat)
  const pulseOxToken = uuid();
  const pulseOxResult = await request('POST', '/api/devices/enroll', {
    patient_id: 1,
    device_type: 'pulse_ox',
    manufacturer: 'Masimo',
    model: 'MightySat',
    serial_number: 'MASIMO-MightySat-002',
    display_name: 'Masimo MightySat — Bedroom',
  });
  console.log('Pulse Ox enrolled:', JSON.stringify(pulseOxResult.body));

  const pulseOxPairResult = await request('POST', '/api/devices/pair', { pairing_code: pulseOxResult.body.pairing_code });
  console.log('Pulse Ox paired, token:', pulseOxPairResult.body.device_token ? 'received ✓' : 'MISSING ✗');

  if (!bpPairResult.body.device_token || !pulseOxPairResult.body.device_token) {
    console.error('FATAL: Could not get device tokens. Check /api/devices/enroll and /api/devices/pair endpoints.');
    process.exit(1);
  }

  // Get device_ids for readings
  const bpDeviceId = bpPairResult.body.device_id;
  const pulseOxDeviceId = pulseOxPairResult.body.device_id;

  console.log('\nPosting sample readings...\n');

  // BP readings — last 3 hours, one every 30 min
  const bpReadings = [
    { metric: 'systolic', value: 132, unit: 'mmHg', ago: 180 },
    { metric: 'diastolic', value: 84, unit: 'mmHg', ago: 180 },
    { metric: 'systolic', value: 128, unit: 'mmHg', ago: 150 },
    { metric: 'diastolic', value: 81, unit: 'mmHg', ago: 150 },
    { metric: 'systolic', value: 135, unit: 'mmHg', ago: 120 },
    { metric: 'diastolic', value: 86, unit: 'mmHg', ago: 120 },
    { metric: 'systolic', value: 129, unit: 'mmHg', ago: 90 },
    { metric: 'diastolic', value: 82, unit: 'mmHg', ago: 90 },
    { metric: 'systolic', value: 131, unit: 'mmHg', ago: 60 },
    { metric: 'diastolic', value: 83, unit: 'mmHg', ago: 60 },
  ];

  for (const r of bpReadings) {
    const measuredAt = new Date(Date.now() - r.ago * 60 * 1000).toISOString();
    const res = await request('POST', '/api/devices/readings', {
      metric: r.metric,
      value: r.value,
      unit: r.unit,
      measured_at: measuredAt,
    }, bpPairResult.body.device_token);
    if (res.status >= 400) {
      console.error(`BP reading failed (${r.metric} ${r.value}):`, JSON.stringify(res.body));
    } else {
      console.log(`  ✓ BP ${r.metric}=${r.value} at ${measuredAt}`);
    }
  }

  // SpO2 + pulse readings
  const spo2Readings = [
    { spo2: 97.2, pulse: 71, ago: 150 },
    { spo2: 97.8, pulse: 73, ago: 120 },
    { spo2: 96.9, pulse: 68, ago: 90 },
    { spo2: 97.5, pulse: 72, ago: 60 },
    { spo2: 97.1, pulse: 70, ago: 30 },
  ];

  for (const r of spo2Readings) {
    const measuredAt = new Date(Date.now() - r.ago * 60 * 1000).toISOString();
    const res1 = await request('POST', '/api/devices/readings', {
      metric: 'spo2', value: r.spo2, unit: '%', measured_at: measuredAt,
    }, pulseOxPairResult.body.device_token);
    const res2 = await request('POST', '/api/devices/readings', {
      metric: 'pulse', value: r.pulse, unit: 'bpm', measured_at: measuredAt,
    }, pulseOxPairResult.body.device_token);
    if (res1.status < 400 && res2.status < 400) {
      console.log(`  ✓ SpO2=${r.spo2}% pulse=${r.pulse}bpm at ${measuredAt}`);
    } else {
      console.error(`  ✗ SpO2 reading failed:`, JSON.stringify(res1.body));
    }
  }

  console.log('\nSeed complete. Devices:', bpDeviceId, pulseOxDeviceId);
}

main().catch(e => { console.error(e); process.exit(1); });