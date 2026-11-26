// Usage : node scripts/import-legacy-state.mjs <ref> <chemin_vers_ancien_state.json>
// Exemple : node scripts/import-legacy-state.mjs A1234 ./elevator_state.json
//
// Importe un ancien fichier JSON d'état (v1) dans la base SQLite EOtis-Watch v2.

import fs from 'node:fs';
import { getStore } from '../src/db.js';

const [, , rawRef, legacyPath] = process.argv;

if (!rawRef || !legacyPath) {
  console.error('Usage: node scripts/import-legacy-state.mjs <ref> <chemin_vers_state.json>');
  process.exit(1);
}

if (!fs.existsSync(legacyPath)) {
  console.error(`Fichier introuvable : ${legacyPath}`);
  process.exit(1);
}

const ref = rawRef.trim().toUpperCase();
const legacy = JSON.parse(fs.readFileSync(legacyPath, 'utf-8'));

const store = getStore();
store.upsertDevice({ ref, label: `Appareil ${ref}` });
store.saveCurrentStateAndHistory(
  ref,
  legacy.status || 'WORKING',
  {
    ref,
    id: legacy.id,
    status: legacy.status || 'WORKING',
    lastCallTime: legacy.lastCallTime,
  },
  legacy.lastCallTime || null
);
store.close();

console.log(`Import terminé pour ${ref} : statut "${legacy.status || 'WORKING'}" enregistré.`);
