// Usage : node scripts/fix-state-start-time.mjs <ref> <quand>
//   <quand> = nombre d'heures écoulées depuis le début réel (ex: 10)
//          OU une date/heure ISO précise (ex: 2026-07-05T22:00Z)
//
// Exemple :
//   node scripts/fix-state-start-time.mjs A1234 10

import { getStore } from '../src/db.js';
import { statusMeta } from '../src/devices.js';

const [, , rawRef, quand] = process.argv;

if (!rawRef || !quand) {
  console.error('Usage: node scripts/fix-state-start-time.mjs <ref> <quand>');
  console.error('  <quand> = heures écoulées (ex: 10) OU date ISO (ex: 2026-07-05T22:00Z)');
  process.exit(1);
}

let correctedDate;
if (/^\d+(\.\d+)?$/.test(quand)) {
  correctedDate = new Date(Date.now() - Number.parseFloat(quand) * 3600 * 1000);
} else {
  correctedDate = new Date(quand);
}

if (Number.isNaN(correctedDate.getTime())) {
  console.error(`Date/durée invalide : "${quand}"`);
  process.exit(1);
}

const ref = rawRef.trim().toUpperCase();
const correctedIso = correctedDate.toISOString();
const store = getStore();

const current = store.db.prepare('SELECT * FROM current_state WHERE device_ref = ?').get(ref);
if (!current) {
  console.error(`Aucun état trouvé pour "${ref}".`);
  store.close();
  process.exit(1);
}

const isDown = statusMeta(current.status).category === 'down';
store.db
  .prepare('UPDATE current_state SET updated_at = ?, state_since = ?, incident_started_at = ? WHERE device_ref = ?')
  .run(correctedIso, correctedIso, isDown ? correctedIso : null, ref);

const lastHistoryRow = store.db
  .prepare(
    "SELECT id FROM history WHERE device_ref = ? AND status = ? AND event_type = 'status_change' ORDER BY detected_at DESC, id DESC LIMIT 1"
  )
  .get(ref, current.status);

if (lastHistoryRow) {
  store.db.prepare('UPDATE history SET detected_at = ? WHERE id = ?').run(correctedIso, lastHistoryRow.id);
}

store.close();
console.log(`OK : ${ref} (statut "${current.status}") corrigé -> démarré le ${correctedIso}`);
