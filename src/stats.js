import { getStore } from './db.js';
import { statusMeta } from './devices.js';

/**
 * Calcule les statistiques complètes de disponibilité d'un appareil :
 *  - Disponibilité %, temps fonctionnel / arrêté / inconnu
 *  - Nombre de pannes, panne en cours éventuelle
 *  - MTTR (durée moyenne d'une panne) & MTBF (temps moyen entre pannes)
 *  - Panne la plus longue & dernier incident
 *  - Série actuelle sans panne (si WORKING)
 */
export function computeUptimeStats(ref, since = null, { store = getStore(), now = new Date() } = {}) {
  const rows = since
    ? store.getHistorySinceWithContext(ref, since.toISOString())
    : store.getHistory(ref);

  if (rows.length === 0) return null;

  let totalUp = 0;
  let totalDown = 0;
  let totalUnknown = 0;
  const incidents = [];
  let currentIncidentStart = null;
  let currentIncidentDuration = 0;
  let currentIncidentStatus = null;
  let currentIncidentReason = null;

  for (let i = 0; i < rows.length; i++) {
    const start = new Date(rows[i].detected_at);
    const end = i + 1 < rows.length ? new Date(rows[i + 1].detected_at) : now;
    const duration = Math.max(0, end - start);
    const category = statusMeta(rows[i].status).category;

    if (category === 'up') totalUp += duration;
    else if (category === 'down') totalDown += duration;
    else totalUnknown += duration;

    if (category === 'down') {
      if (currentIncidentStart === null) {
        currentIncidentStart = start;
        currentIncidentStatus = rows[i].status;
        currentIncidentReason = rows[i].raw?.stopReason || rows[i].raw?.requestReason || null;
      }
      currentIncidentDuration += duration;
    } else if (currentIncidentStart !== null) {
      incidents.push({
        start: currentIncidentStart,
        end: start,
        duration: currentIncidentDuration,
        status: currentIncidentStatus,
        reason: currentIncidentReason,
        ongoing: false,
      });
      currentIncidentStart = null;
      currentIncidentDuration = 0;
      currentIncidentStatus = null;
      currentIncidentReason = null;
    }
  }

  if (currentIncidentStart !== null) {
    incidents.push({
      start: currentIncidentStart,
      end: now,
      duration: currentIncidentDuration,
      status: currentIncidentStatus,
      reason: currentIncidentReason,
      ongoing: true,
    });
  }

  const totalTracked = totalUp + totalDown;
  const uptimePercent = totalTracked > 0 ? (totalUp / totalTracked) * 100 : null;
  const avgIncidentDuration =
    incidents.length > 0 ? incidents.reduce((s, inc) => s + inc.duration, 0) / incidents.length : 0;
  const longestIncident = incidents.reduce(
    (max, inc) => (inc.duration > (max?.duration || 0) ? inc : max),
    null
  );
  const lastIncident = incidents.length > 0 ? incidents[incidents.length - 1] : null;
  const ongoingIncident = lastIncident?.ongoing ? lastIncident : null;

  // MTBF (temps moyen de fonctionnement entre deux pannes)
  const mtbfMs = incidents.length > 0 && totalUp > 0 ? totalUp / incidents.length : null;

  // Série en cours sans panne (si le dernier état est 'up')
  const latestRow = rows[rows.length - 1];
  let currentUpStreakMs = null;
  if (statusMeta(latestRow.status).category === 'up') {
    let streakStart = new Date(latestRow.detected_at);
    for (let i = rows.length - 2; i >= 0; i--) {
      if (statusMeta(rows[i].status).category === 'up') {
        streakStart = new Date(rows[i].detected_at);
      } else {
        break;
      }
    }
    currentUpStreakMs = Math.max(0, now - streakStart);
  }

  return {
    ref,
    firstRecord: new Date(rows[0].detected_at),
    lastRecord: new Date(rows[rows.length - 1].detected_at),
    currentStatus: latestRow.status,
    totalUp,
    totalDown,
    totalUnknown,
    uptimePercent,
    incidentsCount: incidents.length,
    avgIncidentDuration,
    mtbfMs,
    longestIncident,
    lastIncident,
    ongoingIncident,
    currentUpStreakMs,
    incidents,
    rows,
  };
}
