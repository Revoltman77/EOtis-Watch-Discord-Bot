import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createDatabase } from '../src/db.js';
import { computeUptimeStats } from '../src/stats.js';

test('Migration automatique v1 -> v2 : sauvegarde .bak, 0 perte d’historique, auto-import appareils', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'eotis-watch-mig-'));
  const dbPath = path.join(tmpDir, 'history.sqlite');

  try {
    // 1. Crée une vraie base au format EXACT de la v1
    const v1 = new DatabaseSync(dbPath);
    v1.exec(`
      CREATE TABLE current_state (
        device_ref TEXT PRIMARY KEY,
        status TEXT NOT NULL,
        raw_json TEXT NOT NULL,
        updated_at TEXT NOT NULL
      ) STRICT;
      CREATE TABLE history (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        device_ref TEXT NOT NULL,
        status TEXT NOT NULL,
        detected_at TEXT NOT NULL,
        event_time TEXT,
        raw_json TEXT NOT NULL
      ) STRICT;
    `);

    const t1 = '2026-11-01T10:00:00.000Z';
    const t2 = '2026-11-10T10:00:00.000Z';
    const t3 = '2026-11-10T14:00:00.000Z';
    const t4 = '2026-11-20T08:00:00.000Z';

    v1.prepare('INSERT INTO current_state VALUES (?, ?, ?, ?)').run(
      'A1234',
      'WORKING',
      JSON.stringify({ id: 101, ref: 'A1234', type: 'ASCENSEUR', building: '10 Rue Exemple', status: 'WORKING' }),
      t3
    );
    v1.prepare('INSERT INTO current_state VALUES (?, ?, ?, ?)').run(
      'B5678',
      'STOPPED',
      JSON.stringify({ id: 202, ref: 'B5678', type: 'PORTIS Pte', building: '10 Rue Exemple', status: 'STOPPED' }),
      t4
    );

    const insHist = v1.prepare('INSERT INTO history (device_ref, status, detected_at, event_time, raw_json) VALUES (?, ?, ?, ?, ?)');
    insHist.run('A1234', 'WORKING', t1, t1, JSON.stringify({ status: 'WORKING' }));
    insHist.run('A1234', 'PENDING_INTERV', t2, t2, JSON.stringify({ status: 'PENDING_INTERV' }));
    insHist.run('A1234', 'WORKING', t3, t3, JSON.stringify({ status: 'WORKING' }));
    insHist.run('B5678', 'WORKING', t1, t1, JSON.stringify({ status: 'WORKING' }));
    insHist.run('B5678', 'STOPPED', t4, t4, JSON.stringify({ status: 'STOPPED' }));
    v1.close();

    // 2. Ouvre la base v1 avec EOtis-Watch v2
    const store = createDatabase(dbPath);

    // Sauvegarde de sécurité créée automatiquement
    assert.equal(fs.existsSync(`${dbPath}.v1.bak`), true);

    // Appareils importés automatiquement
    const devices = store.listDevices();
    assert.equal(devices.length, 2);
    const devA = store.getDevice('A1234');
    const devB = store.getDevice('B5678');
    assert.equal(devA.detected_type, 'ASCENSEUR');
    assert.equal(devA.building, '10 Rue Exemple');
    assert.equal(devB.detected_type, 'PORTIS Pte');

    // Historique 100% intact
    assert.equal(store.getHistory('A1234').length, 3);
    assert.equal(store.getHistory('B5678').length, 2);

    // incident_started_at et state_since rétro-remplis
    const stateB = store.getCurrentState('B5678');
    assert.equal(stateB.incident_started_at, t4);
    assert.equal(stateB.state_since, t4);

    // Stats fonctionnent directement sur les données migrées
    const statsA = computeUptimeStats('A1234', null, { store, now: new Date('2026-11-26T10:00:00.000Z') });
    assert.equal(statsA.incidentsCount, 1);
    assert.equal(statsA.totalDown, 4 * 3600 * 1000);

    // syncSeedDevices enrichit les labels & canaux sans rien perdre
    store.syncSeedDevices([
      { ref: 'A1234', label: 'Ascenseur Hall A', notifySms: true, notifyNtfy: true },
      { ref: 'C9012', label: 'Escalator Sud', type: 'escalator', notifyNtfy: true },
    ]);
    assert.equal(store.listDevices().length, 3);
    assert.equal(store.getDevice('A1234').label, 'Ascenseur Hall A');
    assert.equal(store.getDevice('A1234').notifySms, true);
    assert.equal(store.getDevice('A1234').notifyNtfy, true);
    assert.equal(store.getHistory('A1234').length, 3);

    // Modification partielle (comme /appareil modifier appareil:A1234 ntfy:false)
    const patched = store.upsertDevice({ ref: 'A1234', notifyNtfy: false });
    assert.equal(patched.notifyNtfy, false);
    assert.equal(patched.notifySms, true);
    assert.equal(patched.paused, false);

    // Un second syncSeedDevices (redémarrage container) NE doit PAS écraser les modifs Discord !
    const resynced = store.syncSeedDevices([
      { ref: 'A1234', label: 'Ascenseur Hall A', notifySms: true, notifyNtfy: true },
    ]);
    assert.equal(resynced, 0);
    assert.equal(store.getDevice('A1234').notifyNtfy, false);

    store.close();
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('runMaintenance purge les très vieilles lignes tout en gardant le point de contexte', () => {
  const store = createDatabase(':memory:');
  store.upsertDevice({ ref: 'A1234', label: 'Ascenseur A' });

  const insert = store.db.prepare(
    "INSERT INTO history (device_ref, status, detected_at, event_time, raw_json, event_type) VALUES (?, ?, ?, ?, '{}', 'status_change')"
  );
  insert.run('A1234', 'WORKING', '2024-01-01T00:00:00.000Z', null);
  insert.run('A1234', 'STOPPED', '2024-06-01T00:00:00.000Z', null);
  insert.run('A1234', 'WORKING', '2024-06-02T00:00:00.000Z', null); // dernière avant cutoff -> à garder !
  insert.run('A1234', 'WORKING', new Date().toISOString(), null);

  const res = store.runMaintenance({ historyRetentionDays: 30 });
  assert.equal(res.deleted, 2);
  const remaining = store.getHistory('A1234');
  assert.equal(remaining.length, 2);
  assert.equal(remaining[0].detected_at, '2024-06-02T00:00:00.000Z');
  store.close();
});
