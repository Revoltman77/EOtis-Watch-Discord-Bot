import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import {
  isActiveDay,
  loadConfig,
  parseFreeMobileRecipients,
  validateWebhookUrl,
} from '../src/config.js';
import { createDatabase } from '../src/db.js';
import { resolveSmsRecipients, sendFreeSMS } from '../src/sms.js';
import { resolveWebhookConfig, sendWebhookNotification, signWebhookPayload } from '../src/webhook.js';
import { computeDigestDue, shouldNotifyForDeviceMode } from '../src/scheduler.js';
import { buildCsvReport, buildMarkdownReport } from '../src/export.js';
import { computeUptimeStats } from '../src/stats.js';
import { createStatusServer } from '../src/statusServer.js';

test('Free Mobile multi-destinataires : parsing, filtrage par appareil et Ne Pas Déranger SMS', async () => {
  const cfg = loadConfig({
    FREE_MOBILE_USER: '11111111',
    FREE_MOBILE_PASS: 'PASS_DEFAULT',
    FREE_MOBILE_RECIPIENTS: 'moi:22222222:PASS_MOI,famille:33333333:PASS_FAM',
    SMS_QUIET_HOURS: '23:00-07:00',
    TZ: 'Europe/Paris',
  });

  assert.equal(cfg.freeMobileRecipients.length, 3);
  assert.deepEqual(
    cfg.freeMobileRecipients.map((r) => r.name),
    ['default', 'moi', 'famille']
  );

  // Format JSON également supporté
  const jsonRecips = parseFreeMobileRecipients({
    FREE_MOBILE_RECIPIENTS: JSON.stringify([{ name: 'gardien', user: '44444444', pass: 'PASS_G' }]),
  });
  assert.equal(jsonRecips.length, 1);
  assert.equal(jsonRecips[0].name, 'gardien');

  // Filtrage par appareil
  assert.equal(resolveSmsRecipients({ sms_targets: null }, cfg).length, 3);
  const subset = resolveSmsRecipients({ sms_targets: 'moi,famille' }, cfg);
  assert.deepEqual(subset.map((r) => r.name), ['moi', 'famille']);

  // Envoi mocké vers 2 destinataires en journée
  const calledUrls = [];
  const requester = async (url) => {
    calledUrls.push(url);
    return { status: 200, buffer: Buffer.from('') };
  };
  const daytime = new Date('2026-11-26T14:00:00+01:00');
  const res = await sendFreeSMS(
    { ref: 'A1234', status: 'STOPPED', type: 'ASCENSEUR', stopReason: 'Panne' },
    { device: { ref: 'A1234', label: 'Ascenseur A', sms_targets: 'moi,famille' } },
    { cfg, requester, now: daytime }
  );
  assert.equal(res.ok, true);
  assert.equal(res.sentCount, 2);
  assert.equal(calledUrls.length, 2);
  assert.ok(calledUrls[0].includes('user=22222222'));
  assert.ok(calledUrls[1].includes('user=33333333'));

  // Heures silencieuses SMS -> ignoré en prod, mais autorisé en mode test (/tester)
  const night = new Date('2026-11-26T02:00:00+01:00');
  const skipped = await sendFreeSMS(
    { ref: 'A1234', status: 'STOPPED' },
    { device: { ref: 'A1234', sms_targets: 'moi' } },
    { cfg, requester, now: night }
  );
  assert.equal(skipped.skipped, true);

  const forcedTest = await sendFreeSMS(
    { ref: 'A1234', status: 'WORKING' },
    { device: { ref: 'A1234', sms_targets: 'moi' } },
    { cfg, requester, now: night, isTest: true }
  );
  assert.equal(forcedTest.ok, true);
  assert.equal(forcedTest.sentCount, 1);
});

test('Webhook personnalisé par appareil (aucun par défaut) + signature HMAC-SHA256', async () => {
  const cfg = loadConfig({});
  // Par défaut : aucun webhook configuré
  assert.equal(resolveWebhookConfig({ ref: 'A1234' }, cfg).url, null);
  const noHook = await sendWebhookNotification({ ref: 'A1234', status: 'WORKING' }, { device: { ref: 'A1234' } }, { cfg });
  assert.equal(noHook.skipped, true);

  // Validation URL
  assert.equal(validateWebhookUrl('https://mon-domaine.example.com/hook').ok, true);
  assert.equal(validateWebhookUrl('ftp://invalid.test').ok, false);
  assert.equal(validateWebhookUrl('pas-une-url').ok, false);

  // Envoi vers domaine personnalisé avec signature HMAC-SHA256
  let captured = null;
  const requester = async (url, opts) => {
    captured = { url, ...opts };
    return { status: 204, buffer: Buffer.from('') };
  };
  const device = {
    ref: 'B5678',
    label: 'Portail Parking',
    type_override: 'portal',
    webhook_url: 'https://mon-domaine.example.com/webhooks/portail',
    webhook_secret: 'super-secret-key',
  };
  const res = await sendWebhookNotification(
    { ref: 'B5678', type: 'PORTIS Pte', status: 'STOPPED', stopReason: 'door_issue' },
    { device, eventType: 'status_change' },
    { cfg, requester }
  );

  assert.equal(res.ok, true);
  assert.equal(res.status, 204);
  assert.equal(captured.url, 'https://mon-domaine.example.com/webhooks/portail');
  assert.equal(captured.headers['X-EOtisWatch-Event'], 'status_change');
  assert.equal(captured.headers['X-EOtisWatch-Signature'], signWebhookPayload(captured.body, 'super-secret-key'));
  const parsedBody = JSON.parse(captured.body);
  assert.equal(parsedBody.device.kind, 'portal');
  assert.equal(parsedBody.details.reason, 'Problème de portes');
});

test('Préférences par appareil : jours actifs, mode alertes, digest hebdo/mensuel', () => {
  // 2026-11-26 = jeudi, 2026-11-28 = samedi
  const thursday = new Date('2026-11-26T10:00:00+01:00');
  const saturday = new Date('2026-11-28T10:00:00+01:00');
  assert.equal(isActiveDay('weekdays', thursday, 'Europe/Paris'), true);
  assert.equal(isActiveDay('weekdays', saturday, 'Europe/Paris'), false);
  assert.equal(isActiveDay('weekends', saturday, 'Europe/Paris'), true);
  assert.equal(isActiveDay('all', saturday, 'Europe/Paris'), true);

  // notify_mode
  assert.equal(shouldNotifyForDeviceMode({ notify_mode: 'status_only' }, { eventType: 'incident_update', effectiveStatus: 'STOPPED' }), false);
  assert.equal(shouldNotifyForDeviceMode({ notify_mode: 'status_only' }, { eventType: 'status_change', effectiveStatus: 'WORKING' }), true);
  assert.equal(shouldNotifyForDeviceMode({ notify_mode: 'incidents_only' }, { eventType: 'status_change', effectiveStatus: 'WORKING' }), false);
  assert.equal(shouldNotifyForDeviceMode({ notify_mode: 'incidents_only' }, { eventType: 'status_change', effectiveStatus: 'STOPPED' }), true);

  // Digest hebdo le lundi >= 9h (2026-11-30 = lundi)
  const weeklyCfg = loadConfig({ DIGEST_SCHEDULE: 'weekly', DIGEST_HOUR: '9', TZ: 'Europe/Paris' });
  const mondayMorning = new Date('2026-11-30T09:15:00+01:00');
  const due = computeDigestDue(weeklyCfg, null, mondayMorning);
  assert.equal(due.days, 7);
  assert.equal(computeDigestDue(weeklyCfg, due.key, mondayMorning), null);
  assert.equal(computeDigestDue(weeklyCfg, null, thursday), null);
});

test('Export CSV (Excel BOM) et rapport Markdown syndic', () => {
  const store = createDatabase(':memory:');
  const dev = store.upsertDevice({ ref: 'A1234', label: 'Ascenseur Hall A', building: '10 Rue Exemple' });
  const ins = store.db.prepare(
    "INSERT INTO history (device_ref, status, detected_at, event_time, raw_json, event_type) VALUES (?, ?, ?, ?, ?, 'status_change')"
  );
  ins.run('A1234', 'WORKING', '2026-11-20T00:00:00Z', null, '{}');
  ins.run('A1234', 'STOPPED', '2026-11-21T08:00:00Z', null, JSON.stringify({ stopReason: 'door_issue' }));
  ins.run('A1234', 'WORKING', '2026-11-21T12:00:00Z', null, '{}');

  const stats = computeUptimeStats('A1234', null, { store, now: new Date('2026-11-26T00:00:00Z') });
  const csv = buildCsvReport(dev, stats, 30).toString('utf-8');
  assert.ok(csv.startsWith('\uFEFF'));
  assert.ok(csv.includes('Ascenseur Hall A;Ascenseur;A1234'));
  assert.ok(csv.includes('Problème de portes'));

  const md = buildMarkdownReport(dev, stats, 30).toString('utf-8');
  assert.ok(md.includes('# Rapport de disponibilité — Ascenseur Hall A'));
  assert.ok(md.includes('Problème de portes'));
  store.close();
});

test('Mini API HTTP optionnelle (/health, /api/status protégé, /badge/:ref.svg)', async () => {
  const store = createDatabase(':memory:');
  store.upsertDevice({ ref: 'A1234', label: 'Ascenseur A', type: 'elevator' });
  store.saveCurrentStateAndHistory('A1234', 'WORKING', { ref: 'A1234', type: 'ASCENSEUR', status: 'WORKING', actif: true });

  const cfg = loadConfig({ STATUS_API_PORT: '0', STATUS_API_TOKEN: 'secret-token' });
  const statusSrv = createStatusServer({ store, scheduler: { getStatus: () => ({ uptimeMs: 5000 }) }, cfg });
  const server = http.createServer(statusSrv.handleRequest);

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();

  const get = (p, headers = {}) =>
    new Promise((resolve, reject) => {
      http.get({ hostname: '127.0.0.1', port, path: p, headers }, (res) => {
        let data = '';
        res.on('data', (c) => (data += c));
        res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: data }));
      }).on('error', reject);
    });

  try {
    const health = await get('/health');
    assert.equal(health.status, 200);
    assert.equal(JSON.parse(health.body).ok, true);

    const unauth = await get('/api/status');
    assert.equal(unauth.status, 401);

    const auth = await get('/api/status', { Authorization: 'Bearer secret-token' });
    assert.equal(auth.status, 200);
    const json = JSON.parse(auth.body);
    assert.equal(json.count, 1);
    assert.equal(json.devices[0].status, 'WORKING');

    const badge = await get('/badge/A1234.svg');
    assert.equal(badge.status, 200);
    assert.ok(badge.headers['content-type'].includes('image/svg+xml'));
    assert.ok(badge.body.includes('<svg') && badge.body.includes('Fonctionnel'));
  } finally {
    server.close();
    store.close();
  }
});
