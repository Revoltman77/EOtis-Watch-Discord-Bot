import test from 'node:test';
import assert from 'node:assert/strict';
import { createDatabase } from '../src/db.js';
import { loadConfig, parseQuietHours, isInQuietHours } from '../src/config.js';
import { checkDevice, clearLiveCache, evaluateTransition } from '../src/monitor.js';
import { computeNextIntervalMinutes } from '../src/scheduler.js';

test('evaluateTransition préserve le vrai début de panne entre PENDING_INTERV -> STOPPED -> mise à jour -> WORKING', () => {
  const cfg = loadConfig({ NOTIFY_INCIDENT_UPDATES: 'true', NOTIFY_ON_FIRST_SEEN: 'false' });
  const t0 = Date.parse('2026-11-26T08:00:00Z');
  const t1 = Date.parse('2026-11-26T09:00:00Z');
  const t2 = Date.parse('2026-11-26T10:00:00Z');
  const t3 = Date.parse('2026-11-26T11:00:00Z');
  const t4 = Date.parse('2026-11-26T13:00:00Z');

  // 1. Premier relevé sain
  const tr0 = evaluateTransition(null, { ref: 'A1234', status: 'WORKING', actif: true }, cfg, t0);
  assert.equal(tr0.eventType, 'first_seen');
  assert.equal(tr0.shouldNotify, false);

  // 2. Passage en PENDING_INTERV à 09:00
  const state0 = { status: 'WORKING', raw: { status: 'WORKING' }, updated_at: new Date(t0).toISOString(), state_since: new Date(t0).toISOString(), incident_started_at: null };
  const tr1 = evaluateTransition(state0, { ref: 'A1234', status: 'PENDING_INTERV', requestReason: 'door_issue' }, cfg, t1);
  assert.equal(tr1.eventType, 'status_change');
  assert.equal(tr1.shouldNotify, true);
  assert.equal(tr1.incidentStartedAt, new Date(t1).toISOString());

  // 3. Passage en STOPPED à 10:00 -> garde incidentStartedAt = 09:00 !
  const state1 = { status: 'PENDING_INTERV', raw: { status: 'PENDING_INTERV', requestReason: 'door_issue' }, updated_at: new Date(t1).toISOString(), state_since: new Date(t1).toISOString(), incident_started_at: tr1.incidentStartedAt };
  const tr2 = evaluateTransition(state1, { ref: 'A1234', status: 'STOPPED', stopReason: 'Porte bloquée', repairStep: 'Diagnostic' }, cfg, t2);
  assert.equal(tr2.eventType, 'status_change');
  assert.equal(tr2.incidentStartedAt, new Date(t1).toISOString());

  // 4. Mise à jour de repairStep à 11:00 -> incident_update avec diff lisible !
  const state2 = { status: 'STOPPED', raw: { status: 'STOPPED', stopReason: 'Porte bloquée', repairStep: 'Diagnostic' }, updated_at: new Date(t2).toISOString(), state_since: new Date(t2).toISOString(), incident_started_at: tr2.incidentStartedAt };
  const tr3 = evaluateTransition(state2, { ref: 'A1234', status: 'STOPPED', stopReason: 'Porte bloquée', repairStep: 'Pièce reçue' }, cfg, t3);
  assert.equal(tr3.eventType, 'incident_update');
  assert.equal(tr3.historyEventType, 'incident_update');
  assert.equal(tr3.shouldNotify, true);
  assert.equal(tr3.changedFields.length, 1);
  assert.equal(tr3.changedFields[0].key, 'repairStep');
  assert.equal(tr3.incidentStartedAt, new Date(t1).toISOString());

  // 5. Retour WORKING à 13:00 -> durée résolue = 4 heures (09:00 -> 13:00), pas 2 heures !
  const state3 = { status: 'STOPPED', raw: { status: 'STOPPED', repairStep: 'Pièce reçue' }, updated_at: new Date(t3).toISOString(), state_since: new Date(t2).toISOString(), incident_started_at: tr3.incidentStartedAt };
  const tr4 = evaluateTransition(state3, { ref: 'A1234', status: 'WORKING', actif: true, lastJobRemarks: 'Capteur remplacé' }, cfg, t4);
  assert.equal(tr4.eventType, 'status_change');
  assert.equal(tr4.resolvedDurationMs, 4 * 3600 * 1000);
});

test('checkDevice utilise le cache court sur appels manuels et déclenche les alertes en auto', async () => {
  clearLiveCache();
  const store = createDatabase(':memory:');
  const cfg = loadConfig({ MANUAL_CACHE_SECONDS: '60', NOTIFY_ON_FIRST_SEEN: 'false' });
  store.upsertDevice({ ref: 'A1234', label: 'Ascenseur A' });

  let fetchCalls = 0;
  let alerts = [];
  let apiPayload = { id: 1, ref: 'A1234', type: 'ASCENSEUR', building: '10 Rue Exemple', status: 'WORKING', actif: true };
  const fetcher = async () => {
    fetchCalls++;
    return { ...apiPayload };
  };
  const sendAlert = async (data, extra) => alerts.push({ data, extra });

  // Premier check auto -> enregistre l'état, pas d'alerte car WORKING et NOTIFY_ON_FIRST_SEEN=false
  const r1 = await checkDevice(store.getDevice('A1234'), { manual: false, sendAlert, store, fetcher, cfg });
  assert.equal(r1.ok, true);
  assert.equal(fetchCalls, 1);
  assert.equal(alerts.length, 0);

  // Check manuel immédiat -> servi depuis le cache (0 nouvel appel réseau !)
  const r2 = await checkDevice(store.getDevice('A1234'), { manual: true, force: false, store, fetcher, cfg });
  assert.equal(r2.ok, true);
  assert.equal(r2.fromCache, true);
  assert.equal(fetchCalls, 1);

  // Passage en panne -> check auto déclenche une alerte
  apiPayload = { id: 1, ref: 'A1234', type: 'ASCENSEUR', building: '10 Rue Exemple', status: 'STOPPED', stopReason: 'Panne porte', actif: true };
  const r3 = await checkDevice(store.getDevice('A1234'), { manual: false, sendAlert, store, fetcher, cfg });
  assert.equal(r3.ok, true);
  assert.equal(fetchCalls, 2);
  assert.equal(alerts.length, 1);
  assert.equal(alerts[0].extra.effectiveStatus, 'STOPPED');

  store.close();
});

test('Polling adaptatif : jour, heures creuses (y compris à cheval sur minuit), incident et backoff erreurs', () => {
  const cfg = loadConfig({
    CHECK_INTERVAL_MINUTES: '20',
    CHECK_INTERVAL_INCIDENT_MINUTES: '10',
    CHECK_INTERVAL_NIGHT_MINUTES: '60',
    QUIET_HOURS: '00:00-06:00',
    TZ: 'Europe/Paris',
  });

  const daytime = new Date('2026-11-26T14:00:00+01:00');
  const nighttime = new Date('2026-11-26T03:00:00+01:00');

  // Sain de jour -> 20 min
  assert.equal(computeNextIntervalMinutes({ consecutive_errors: 0 }, { status: 'WORKING' }, cfg, daytime), 20);
  // Sain de nuit -> 60 min (économie de data !)
  assert.equal(computeNextIntervalMinutes({ consecutive_errors: 0 }, { status: 'WORKING' }, cfg, nighttime), 60);
  // En panne de nuit -> 10 min (toujours réactif sur incident !)
  assert.equal(computeNextIntervalMinutes({ consecutive_errors: 0 }, { status: 'STOPPED' }, cfg, nighttime), 10);
  // Erreurs consécutives -> backoff progressif plafonné à 60 min
  assert.equal(computeNextIntervalMinutes({ consecutive_errors: 2 }, { status: 'WORKING' }, cfg, daytime), 40);
  assert.equal(computeNextIntervalMinutes({ consecutive_errors: 5 }, { status: 'WORKING' }, cfg, daytime), 60);

  // Créneau à cheval sur minuit
  const crossMidnight = parseQuietHours('23:00-06:30');
  assert.equal(isInQuietHours(crossMidnight, new Date('2026-11-26T23:30:00+01:00'), 'Europe/Paris'), true);
  assert.equal(isInQuietHours(crossMidnight, new Date('2026-11-26T05:00:00+01:00'), 'Europe/Paris'), true);
  assert.equal(isInQuietHours(crossMidnight, new Date('2026-11-26T12:00:00+01:00'), 'Europe/Paris'), false);
});
