import test from 'node:test';
import assert from 'node:assert/strict';
import {
  compactApiData,
  resolveDeviceKind,
  resolveEffectiveStatus,
  resolveIconSpec,
  resolveInterventionPlan,
  resolveRestartPlan,
  translateReason,
} from '../src/devices.js';

test('resolveDeviceKind détecte automatiquement tous les types Otis', () => {
  assert.equal(resolveDeviceKind({ apiType: 'ASCENSEUR' }).key, 'elevator');
  assert.equal(resolveDeviceKind({ apiType: 'PORTE' }).key, 'door');
  assert.equal(resolveDeviceKind({ apiType: 'PORTIS Pte' }).key, 'door');
  assert.equal(resolveDeviceKind({ apiType: 'PORTIS Pte', label: 'Portail Parking' }).key, 'portal');
  assert.equal(resolveDeviceKind({ apiType: 'PORTIS Pte', unitPosition: 'ACCES PORTAIL SUD' }).key, 'portal');
  assert.equal(resolveDeviceKind({ apiType: 'ESCALATOR' }).key, 'escalator');
  assert.equal(resolveDeviceKind({ apiType: 'MC NON ACC' }).key, 'freight');
  assert.equal(resolveDeviceKind({ apiType: 'DIVERS' }).key, 'elevator');
});

test('resolveDeviceKind respecte toujours la surcharge manuelle', () => {
  const kind = resolveDeviceKind({ typeOverride: 'portal', apiType: 'PORTE' });
  assert.equal(kind.key, 'portal');
  assert.equal(kind.definite, 'Le portail');
  assert.equal(kind.stoppedAdjective, 'arrêté');

  const door = resolveDeviceKind({ typeOverride: 'door', apiType: 'ASCENSEUR' });
  assert.equal(door.key, 'door');
  assert.equal(door.definite, 'La porte');
  assert.equal(door.stoppedAdjective, 'arrêtée');
});

test('resolveIconSpec génère les 9 icônes officielles eotisline.fr', () => {
  const cases = [
    ['elevator', 'WORKING', 'elevator-WORKING'],
    ['elevator', 'PENDING_INTERV', 'elevator-PENDING_INTERV'],
    ['elevator', 'STOPPED', 'elevator-STOPPED'],
    ['door', 'WORKING', 'doors-WORKING'],
    ['portal', 'STOPPED', 'doors-STOPPED'],
    ['escalator', 'PENDING_INTERV', 'escalator-PENDING_INTERV'],
    ['freight', 'STOPPED', 'elevator-STOPPED'],
  ];
  for (const [override, status, expectedKey] of cases) {
    const kind = resolveDeviceKind({ typeOverride: override });
    const spec = resolveIconSpec(kind, status);
    assert.equal(spec.key, expectedKey);
    assert.equal(spec.url, `https://eotisline.fr/assets/imgs/${expectedKey}.svg`);
  }
  assert.equal(resolveIconSpec(resolveDeviceKind({}), 'NO_CONTRACT'), null);
});

test('resolveEffectiveStatus détecte le statut hors contrat (actif=false)', () => {
  assert.equal(resolveEffectiveStatus({ status: 'WORKING', actif: true }), 'WORKING');
  assert.equal(resolveEffectiveStatus({ status: 'WORKING', actif: false }), 'NO_CONTRACT');
  assert.equal(resolveEffectiveStatus({ status: 'STOPPED', actif: false }), 'STOPPED');
});

test('translateReason traduit les codes i18n officiels et préserve le texte libre', () => {
  assert.equal(translateReason('door_issue'), 'Problème de portes');
  assert.equal(translateReason('noise'), 'Bruit anormal');
  assert.equal(translateReason('light_issue'), 'Éclairage défaillant');
  assert.equal(translateReason('Panne carte électronique'), 'Panne carte électronique');
  assert.equal(translateReason('   '), null);
});

test('resolveInterventionPlan & resolveRestartPlan reproduisent la logique officielle eotisline.fr', () => {
  const now = Date.parse('2026-11-26T12:00:00Z');
  assert.equal(resolveInterventionPlan({ ht1: '2026-11-26T15:00:00Z', interventionDelay: 'dans 3h' }, now).mode, 'DELAY');
  assert.equal(resolveInterventionPlan({ ht1: '2026-11-26T10:00:00Z' }, now).mode, 'LATER');
  assert.equal(resolveInterventionPlan({}, now).mode, 'SOON');

  assert.equal(resolveRestartPlan({ estimatedRestartDate: '2026-11-27T12:00:00Z' }, now).mode, 'SCHEDULED');
  assert.equal(resolveRestartPlan({ estimatedRestartDate: '2026-11-25T12:00:00Z' }, now).mode, 'EXPIRED');
  assert.equal(resolveRestartPlan({}, now).mode, 'SOON');
});

test('compactApiData réduit nettement la taille du JSON stocké en SQLite', () => {
  const raw = {
    id: 12345,
    ref: 'A1234',
    type: 'ASCENSEUR',
    building: '10 RUE DE L EXEMPLE 75000 PARIS',
    status: 'STOPPED',
    actif: true,
    token: 'abcdefghijklmnopqrstuvwxyz0123456789ABCDEFGH',
    showUCQuestion: true,
    stopReason: 'Panne moteur',
    comment: null,
    repairStep: '',
  };
  const compactHist = compactApiData(raw, { omitStaticMeta: true });
  assert.equal('token' in compactHist, false);
  assert.equal('showUCQuestion' in compactHist, false);
  assert.equal('building' in compactHist, false);
  assert.equal('comment' in compactHist, false);
  assert.equal(compactHist.stopReason, 'Panne moteur');
  assert.ok(JSON.stringify(compactHist).length < JSON.stringify(raw).length * 0.45);
});
