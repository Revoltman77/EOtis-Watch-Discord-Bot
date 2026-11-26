import test from 'node:test';
import assert from 'node:assert/strict';
import { createDatabase } from '../src/db.js';
import { computeUptimeStats } from '../src/stats.js';
import { renderUptimeChart } from '../src/charts.js';
import { buildDeviceEmbed, buildHealthEmbed, buildHistoryEmbed, buildOverviewEmbed } from '../src/embeds.js';
import { buildStatsEmbed } from '../src/statsEmbed.js';
import { buildNtfyPayload } from '../src/ntfy.js';
import { buildSmsMessage } from '../src/smsMessages.js';
import { loadConfig } from '../src/config.js';

test('computeUptimeStats calcule MTTR, MTBF, série sans panne et ignore les incident_update', () => {
  const store = createDatabase(':memory:');
  store.upsertDevice({ ref: 'A1234', label: 'Ascenseur Hall A' });

  const ins = store.db.prepare(
    'INSERT INTO history (device_ref, status, detected_at, event_time, raw_json, event_type) VALUES (?, ?, ?, ?, ?, ?)'
  );
  // Fenêtre de 100h au total : 80h UP, 20h DOWN (2 pannes de 10h chacune)
  ins.run('A1234', 'WORKING', '2026-11-20T00:00:00.000Z', null, '{}', 'status_change');
  ins.run('A1234', 'STOPPED', '2026-11-21T00:00:00.000Z', null, '{}', 'status_change');
  ins.run('A1234', 'STOPPED', '2026-11-21T05:00:00.000Z', null, '{"repairStep":"Pièce en route"}', 'incident_update');
  ins.run('A1234', 'WORKING', '2026-11-21T10:00:00.000Z', null, '{}', 'status_change');
  ins.run('A1234', 'PENDING_INTERV', '2026-11-22T10:00:00.000Z', null, '{}', 'status_change');
  ins.run('A1234', 'WORKING', '2026-11-22T20:00:00.000Z', null, '{}', 'status_change');

  const now = new Date('2026-11-24T04:00:00.000Z'); // 100h après le début
  const stats = computeUptimeStats('A1234', null, { store, now });

  assert.equal(stats.incidentsCount, 2);
  assert.equal(stats.totalDown, 20 * 3600 * 1000);
  assert.equal(stats.totalUp, 80 * 3600 * 1000);
  assert.equal(Math.round(stats.uptimePercent), 80);
  assert.equal(stats.avgIncidentDuration, 10 * 3600 * 1000);
  assert.equal(stats.mtbfMs, 40 * 3600 * 1000);
  assert.equal(stats.currentUpStreakMs, 32 * 3600 * 1000);
  assert.equal(stats.ongoingIncident, null);

  store.close();
});

test('renderUptimeChart génère un PNG 8-bit compact et valide', async () => {
  const nowMs = Date.parse('2026-11-26T18:00:00Z');
  const buf = await renderUptimeChart(
    [
      {
        ref: 'A1234',
        label: 'Ascenseur Hall A',
        kindLabel: 'Ascenseur',
        currentStatus: 'WORKING',
        stats: {
          uptimePercent: 98.4,
          incidentsCount: 1,
          currentStatus: 'WORKING',
          rows: [
            { status: 'WORKING', detected_at: '2026-11-01T00:00:00Z' },
            { status: 'STOPPED', detected_at: '2026-11-15T10:00:00Z' },
            { status: 'WORKING', detected_at: '2026-11-15T18:00:00Z' },
          ],
        },
      },
      {
        ref: 'B5678',
        label: 'Portail Parking',
        kindLabel: 'Portail',
        currentStatus: 'STOPPED',
        stats: null,
      },
    ],
    30,
    { nowMs }
  );

  // Vérifie signature PNG (\x89PNG\r\n\x1a\n)
  assert.equal(buf[0], 0x89);
  assert.equal(buf[1], 0x50);
  assert.equal(buf[2], 0x4e);
  assert.equal(buf[3], 0x47);
  // Vérifie que le PNG optimisé reste très léger (< 30 Ko)
  assert.ok(buf.length < 30 * 1024, `PNG trop lourd : ${buf.length} octets`);
});

test('Embeds, ntfy JSON et SMS adaptent le genre et affichent lastJobRemarks & comment', async () => {
  const doorDevice = { ref: 'B5678', label: 'Porte Garage', type_override: 'door', building: '10 Rue Exemple' };
  const escalatorDevice = { ref: 'C9012', label: 'Escalator Hall', type_override: 'escalator', building: 'Centre Nord' };

  const stoppedData = {
    ref: 'B5678',
    type: 'PORTIS Pte',
    building: '10 Rue Exemple',
    unitPosition: 'ACCES PARKING',
    status: 'STOPPED',
    stopDate: '2026-11-26T08:00:00Z',
    stopReason: 'door_issue',
    repairStep: 'Commande de pièce',
    comment: 'Technicien prévu demain matin',
    lastJobRemarks: 'Sécurisation effectuée',
    actif: true,
  };

  // SMS adapté au féminin ("PORTE AUTOMATIQUE ARRÊTÉE")
  const sms = buildSmsMessage(stoppedData, { device: doorDevice });
  assert.ok(sms.includes('PORTE AUTOMATIQUE ARRÊTÉE'));
  assert.ok(sms.includes('Problème de portes'));
  assert.ok(sms.includes('Technicien prévu demain matin'));

  // ntfy payload JSON (UTF-8 natif, pas de headers cassés)
  const ntfy = buildNtfyPayload(
    { ref: 'C9012', type: 'ESCALATOR', building: 'Centre Nord', status: 'WORKING', lastJobRemarks: 'Chaîne retendue', actif: true },
    { device: escalatorDevice, resolvedDurationMs: 5_400_000 },
    'test-topic'
  );
  assert.equal(ntfy.topic, 'test-topic');
  assert.ok(ntfy.title.includes('FONCTIONNEL'));
  assert.ok(ntfy.message.includes("L'escalator fonctionne de nouveau normalement"));
  assert.ok(ntfy.message.includes('Chaîne retendue'));

  // Embeds complets sans erreur
  const { embed } = await buildDeviceEmbed(stoppedData, { device: doorDevice, eventType: 'incident_update', changedFields: [{ label: 'Étape de réparation', after: 'Commande de pièce' }] });
  const json = embed.toJSON();
  assert.ok(json.title.includes('🚪'));
  assert.ok(json.fields.some((f) => f.name.includes('Commentaire Otis')));
  assert.ok(json.fields.some((f) => f.name.includes('Dernière action technicien')));
  assert.ok(json.fields.some((f) => f.name.includes('Mise à jour détectée')));

  // Autres embeds
  assert.ok(buildOverviewEmbed([{ ok: true, device: doorDevice, data: stoppedData, effectiveStatus: 'STOPPED' }]).toJSON().description.includes('1 incident'));
  assert.ok(buildStatsEmbed(doorDevice, null, 30).toJSON().title.includes('Porte Garage'));
  assert.ok(buildHistoryEmbed(doorDevice, [], 10).toJSON().title.includes('Historique'));
  assert.ok(
    buildHealthEmbed({
      schedulerStatus: { uptimeMs: 120_000, isQuietHoursNow: false },
      apiMetrics: { requests: 10, successes: 10, retries: 0, cacheHits: 2, wireBytesReceived: 4096, lastSuccessAt: new Date().toISOString() },
      dbStats: { fileBytes: 16384, historyRows: 42 },
      cacheStats: { files: 3, bytes: 12000 },
      cfg: loadConfig({}),
      devices: [doorDevice],
    }).toJSON().title.includes('Santé')
  );
});
