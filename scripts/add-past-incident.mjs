// Usage :
//   node scripts/add-past-incident.mjs <ref> <date> <heure> <duree_heures> [statut]
//
// Exemple : le 15/06/2026 à 14h30, l'appareil A1234 est tombé en panne pendant 3h
//   node scripts/add-past-incident.mjs A1234 15/06/2026 14:30 3
//
// <date>          : JJ/MM/AAAA (ex: 15/06/2026) ou AAAA-MM-JJ (ex: 2026-06-15)
// <heure>         : HH:MM (ex: 14:30), heure de Paris
// <duree_heures>  : durée de la panne en heures, décimales acceptées (ex: 2.5)
// <statut>        : optionnel, "STOPPED" (défaut) ou "PENDING_INTERV"

import { getStore } from '../src/db.js';
import { config } from '../src/config.js';

const [, , rawRef, dateArg, heureArg, dureeArg, statutArg] = process.argv;

if (!rawRef || !dateArg || !heureArg || !dureeArg) {
  console.error('Usage: node scripts/add-past-incident.mjs <ref> <date> <heure> <duree_heures> [statut]');
  console.error('  Exemple : node scripts/add-past-incident.mjs A1234 15/06/2026 14:30 3');
  process.exit(1);
}

function parseLocalDateTime(dateStr, timeStr, tz) {
  let day, month, year;
  if (dateStr.includes('/')) {
    [day, month, year] = dateStr.split('/').map(Number);
  } else if (dateStr.includes('-')) {
    [year, month, day] = dateStr.split('-').map(Number);
  } else {
    return null;
  }
  const [hour, minute] = timeStr.split(':').map(Number);
  if ([day, month, year, hour, minute].some((n) => Number.isNaN(n))) return null;

  const utcGuess = new Date(Date.UTC(year, month - 1, day, hour, minute));
  const tzString = utcGuess.toLocaleString('en-US', { timeZone: tz, hour12: false });
  const tzAsUtc = new Date(tzString.replace(',', '') + ' UTC');
  const offsetMs = tzAsUtc.getTime() - utcGuess.getTime();
  return new Date(utcGuess.getTime() - offsetMs);
}

const ref = rawRef.trim().toUpperCase();
const start = parseLocalDateTime(dateArg, heureArg, config.timezone);
if (!start || Number.isNaN(start.getTime())) {
  console.error(`Date/heure invalide : "${dateArg} ${heureArg}"`);
  process.exit(1);
}

const dureeHeures = Number.parseFloat(dureeArg);
if (Number.isNaN(dureeHeures) || dureeHeures <= 0) {
  console.error(`Durée invalide : "${dureeArg}"`);
  process.exit(1);
}

const status = (statutArg || 'STOPPED').trim().toUpperCase();
const end = new Date(start.getTime() + dureeHeures * 3600 * 1000);

const store = getStore();
const insert = store.db.prepare(
  "INSERT INTO history (device_ref, status, detected_at, event_time, raw_json, event_type) VALUES (?, ?, ?, ?, ?, 'status_change')"
);

insert.run(ref, status, start.toISOString(), start.toISOString(), JSON.stringify({ manual: true, note: 'Panne ajoutée manuellement' }));
insert.run(ref, 'WORKING', end.toISOString(), end.toISOString(), JSON.stringify({ manual: true, note: 'Retour à la normale ajouté manuellement' }));

store.close();
console.log(`OK : panne ajoutée pour ${ref}`);
console.log(`  Début  : ${start.toLocaleString('fr-FR', { timeZone: config.timezone })}`);
console.log(`  Fin    : ${end.toLocaleString('fr-FR', { timeZone: config.timezone })}`);
console.log(`  Durée  : ${dureeHeures}h, statut "${status}"`);
