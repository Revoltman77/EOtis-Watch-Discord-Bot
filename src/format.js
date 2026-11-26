import { config } from './config.js';

/**
 * Convertit une date (ISO string, Date ou timestamp ms) en timestamp Unix (secondes).
 */
export function toUnixSeconds(isoOrDate) {
  if (isoOrDate === null || isoOrDate === undefined || isoOrDate === '') return null;
  const d = isoOrDate instanceof Date ? isoOrDate : new Date(isoOrDate);
  if (Number.isNaN(d.getTime())) return null;
  return Math.floor(d.getTime() / 1000);
}

/**
 * Balise de timestamp dynamique Discord, ex: <t:1234567890:f>
 */
export function discordTimestamp(isoOrDate, style = 'f') {
  const ts = toUnixSeconds(isoOrDate);
  if (ts === null) return 'N/A';
  return `<t:${ts}:${style}>`;
}

/**
 * Formatte une date+heure future/passée "Le <date> à <heure> (<relatif>)"
 */
export function formatNextIntervention(iso) {
  const ts = toUnixSeconds(iso);
  if (ts === null) return null;
  return `Le <t:${ts}:D> à <t:${ts}:t> (<t:${ts}:R>)`;
}

/**
 * Convertit une durée en millisecondes en texte lisible "2j 4h 32min" (ou "< 1min").
 */
export function formatDuration(ms) {
  if (ms === null || ms === undefined || Number.isNaN(ms)) return 'N/A';
  if (ms < 0) ms = 0;
  if (ms > 0 && ms < 60_000) {
    const secs = Math.max(1, Math.round(ms / 1000));
    return `${secs}s`;
  }
  const totalMinutes = Math.floor(ms / 60_000);
  const days = Math.floor(totalMinutes / 1440);
  const hours = Math.floor((totalMinutes % 1440) / 60);
  const minutes = totalMinutes % 60;
  const parts = [];
  if (days) parts.push(`${days}j`);
  if (hours) parts.push(`${hours}h`);
  if (minutes || parts.length === 0) parts.push(`${minutes}min`);
  return parts.join(' ');
}

/**
 * Formatte une taille en octets ("4,2 Ko", "1,3 Mo").
 */
export function formatBytes(bytes) {
  if (bytes === null || bytes === undefined || Number.isNaN(bytes)) return '0 o';
  if (bytes < 1024) return `${Math.round(bytes)} o`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1).replace('.', ',')} Ko`;
  return `${(bytes / (1024 * 1024)).toFixed(2).replace('.', ',')} Mo`;
}

/**
 * Formatte une date ISO en "05/07/2026 à 18h11" (texte brut pour SMS / ntfy / logs).
 */
export function formatDateTimeFr(iso, tz = config.timezone || 'Europe/Paris') {
  if (!iso) return null;
  const d = iso instanceof Date ? iso : new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  const datePart = d.toLocaleDateString('fr-FR', {
    timeZone: tz,
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
  });
  const timePart = d
    .toLocaleTimeString('fr-FR', {
      timeZone: tz,
      hour: '2-digit',
      minute: '2-digit',
    })
    .replace(':', 'h');
  return `${datePart} à ${timePart}`;
}

/**
 * Formatte une date courte "05/07" (pratique pour les axes de graphiques).
 */
export function formatShortDateFr(isoOrDate, tz = config.timezone || 'Europe/Paris') {
  const d = isoOrDate instanceof Date ? isoOrDate : new Date(isoOrDate);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleDateString('fr-FR', {
    timeZone: tz,
    day: '2-digit',
    month: '2-digit',
  });
}

/**
 * Formatte un décalage relatif "il y a 3h 15min" / "dans 2h".
 */
export function formatRelativeFr(iso, nowMs = Date.now()) {
  const ts = toUnixSeconds(iso);
  if (ts === null) return null;
  const diffMs = nowMs - ts * 1000;
  return diffMs >= 0 ? `il y a ${formatDuration(diffMs)}` : `dans ${formatDuration(-diffMs)}`;
}

/**
 * Tronque proprement une chaîne pour respecter les limites Discord (ex: 1024 chars par field).
 */
export function truncateText(str, maxLen = 1000) {
  if (!str) return '';
  const s = String(str).trim();
  if (s.length <= maxLen) return s;
  return s.slice(0, maxLen - 1) + '…';
}
