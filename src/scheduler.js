import { config, isActiveDay, isInQuietHours } from './config.js';
import { getStore } from './db.js';
import { statusMeta } from './devices.js';
import { checkDevice } from './monitor.js';
import { logger } from './logger.js';

/**
 * Vérifie si un appareil doit recevoir une notification pour un événement donné
 * selon son `notify_mode` ('all' | 'status_only' | 'incidents_only').
 */
export function shouldNotifyForDeviceMode(device, extra) {
  const mode = device?.notify_mode || device?.notifyMode || 'all';
  if (mode === 'all') return true;
  if (mode === 'status_only') {
    return extra.eventType === 'status_change' || extra.eventType === 'first_seen' || extra.eventType === 'stale_reminder';
  }
  if (mode === 'incidents_only') {
    const cat = statusMeta(extra.effectiveStatus).category;
    return cat === 'down' && (extra.eventType === 'status_change' || extra.eventType === 'first_seen' || extra.eventType === 'stale_reminder');
  }
  return true;
}

/**
 * Calcule l'intervalle adaptatif (en minutes) avant la prochaine vérification
 * d'un appareil, selon :
 *  - son état courant (panne = polling rapide, normal = polling standard)
 *  - les heures creuses / nuit (polling ralenti sur les appareils sains)
 *  - un intervalle personnalisé sur l'appareil
 *  - un backoff exponentiel en cas d'erreurs consécutives
 */
export function computeNextIntervalMinutes(device, currentState, cfg = config, now = new Date()) {
  const status = currentState?.status || 'WORKING';
  const isDown = statusMeta(status).category === 'down';
  const quiet = isInQuietHours(cfg.quietHours, now, cfg.timezone);

  let baseMinutes;
  if (device?.check_interval_minutes && device.check_interval_minutes > 0) {
    baseMinutes = isDown
      ? Math.min(device.check_interval_minutes, cfg.checkIntervalIncidentMinutes)
      : device.check_interval_minutes;
  } else if (isDown) {
    baseMinutes = cfg.checkIntervalIncidentMinutes;
  } else if (quiet) {
    baseMinutes = cfg.checkIntervalNightMinutes;
  } else {
    baseMinutes = cfg.checkIntervalMinutes;
  }

  const errors = Number(device?.consecutive_errors || 0);
  if (errors >= 2) {
    const multiplier = Math.min(4, 2 ** (errors - 1));
    return Math.min(60, Math.round(baseMinutes * multiplier));
  }

  return baseMinutes;
}

/**
 * Détermine si un bilan périodique (digest hebdo ou mensuel) doit être envoyé maintenant.
 */
export function computeDigestDue(cfg, lastDigestKey, now = new Date()) {
  if (!cfg.digestSchedule || cfg.digestSchedule === 'off') return null;

  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: cfg.timezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    weekday: 'short',
    hour12: false,
  }).formatToParts(now);

  const get = (type) => parts.find((p) => p.type === type)?.value;
  const year = get('year');
  const month = get('month');
  const day = Number(get('day'));
  const hour = Number(get('hour')) % 24;
  const weekday = get('weekday');

  if (hour < (cfg.digestHour ?? 9)) return null;

  if (cfg.digestSchedule === 'weekly' && weekday === 'Mon') {
    const key = `weekly-${year}-${month}-${String(day).padStart(2, '0')}`;
    return lastDigestKey === key ? null : { key, days: 7, label: 'hebdomadaire' };
  }

  if (cfg.digestSchedule === 'monthly' && day === 1) {
    const key = `monthly-${year}-${month}`;
    return lastDigestKey === key ? null : { key, days: 30, label: 'mensuel' };
  }

  return null;
}

/**
 * Ordonnanceur adaptatif avec :
 *  - verrou anti-chevauchement
 *  - filtre jours actifs par appareil (`all` | `weekdays` | `weekends`)
 *  - rappel optionnel d'incident prolongé (`STALE_INCIDENT_REMINDER_HOURS`)
 *  - bilan périodique optionnel (`DIGEST_SCHEDULE=weekly|monthly`)
 *  - maintenance quotidienne automatique (SQLite + purge logs)
 */
export function createScheduler({ store = getStore(), sendAlert, onDigest = null, cfg = config } = {}) {
  const nextCheckByRef = new Map();
  let timer = null;
  let maintenanceTimer = null;
  let running = false;
  let totalCycles = 0;
  let lastCycleAt = null;
  const startedAt = Date.now();

  function scheduleNext(device, currentState, nowMs = Date.now()) {
    const minutes = computeNextIntervalMinutes(device, currentState, cfg, new Date(nowMs));
    nextCheckByRef.set(device.ref, nowMs + minutes * 60_000);
    return minutes;
  }

  async function maybeSendStaleReminder(device, latestState, liveData, nowMs) {
    if (!cfg.staleIncidentReminderHours || cfg.staleIncidentReminderHours <= 0) return;
    if (!latestState || statusMeta(latestState.status).category !== 'down') return;

    const thresholdMs = cfg.staleIncidentReminderHours * 3600 * 1000;
    const refTimeMs = Date.parse(latestState.updated_at || latestState.incident_started_at);
    if (Number.isNaN(refTimeMs) || nowMs - refTimeMs < thresholdMs) return;

    if (device.last_reminder_at) {
      const lastRemMs = Date.parse(device.last_reminder_at);
      if (!Number.isNaN(lastRemMs) && nowMs - lastRemMs < thresholdMs) return;
    }

    const startMs = Date.parse(latestState.incident_started_at || latestState.state_since || latestState.updated_at);
    const incidentDurationMs = Number.isNaN(startMs) ? thresholdMs : Math.max(0, nowMs - startMs);

    store.markReminderSent(device.ref, new Date(nowMs).toISOString());
    if (typeof sendAlert === 'function') {
      await sendAlert(liveData || latestState.raw, {
        device,
        state: latestState,
        effectiveStatus: latestState.status,
        eventType: 'stale_reminder',
        incidentDurationMs,
        changedFields: [],
      });
    }
  }

  async function maybeRunDigest(now = new Date()) {
    if (typeof onDigest !== 'function') return;
    const lastKey = store.getMeta('last_digest_key');
    const due = computeDigestDue(cfg, lastKey, now);
    if (!due) return;

    try {
      await onDigest(due);
      store.setMeta('last_digest_key', due.key);
      logger.info(`[Scheduler] Bilan ${due.label} envoyé (${due.key}).`);
    } catch (err) {
      logger.error(`[Scheduler] Erreur lors du bilan ${due.label} :`, err.message);
    }
  }

  async function tick({ forceAll = false } = {}) {
    if (running) {
      logger.debug('[Scheduler] Cycle précédent toujours en cours — tick ignoré.');
      return;
    }
    running = true;

    try {
      const devices = store.listDevices({ includePaused: false });
      const now = new Date();
      const nowMs = now.getTime();
      let checkedInTick = 0;

      for (const device of devices) {
        // Respect du filtre jours actifs (ex: weekdays uniquement pour l'ascenseur du bureau !)
        if (!forceAll && !isActiveDay(device.active_days, now, cfg.timezone)) {
          continue;
        }

        const dueAt = nextCheckByRef.get(device.ref) ?? 0;
        if (!forceAll && nowMs < dueAt) continue;

        const filteredAlert = async (data, extra) => {
          if (!shouldNotifyForDeviceMode(extra.device || device, extra)) {
            logger.debug(`[${device.ref}] Notification ignorée par notify_mode=${device.notify_mode}`);
            return;
          }
          if (typeof sendAlert === 'function') {
            await sendAlert(data, extra);
          }
        };

        const result = await checkDevice(device, {
          manual: false,
          sendAlert: filteredAlert,
          store,
          cfg,
        });
        checkedInTick++;

        const refreshedDevice = store.getDevice(device.ref) || device;
        const latestState = result.state || store.getCurrentState(device.ref);

        if (result.ok && result.eventType === 'none') {
          await maybeSendStaleReminder(refreshedDevice, latestState, result.data, Date.now());
        }

        const mins = scheduleNext(refreshedDevice, latestState, Date.now());
        logger.debug(`[Scheduler] ${device.ref} : prochaine vérif dans ${mins} min`);
      }

      await maybeRunDigest(now);

      if (checkedInTick > 0) {
        totalCycles++;
        lastCycleAt = new Date().toISOString();
      }
    } catch (err) {
      logger.error('[Scheduler] Erreur inattendue dans la boucle de surveillance :', err.message);
    } finally {
      running = false;
    }
  }

  function runDailyMaintenance() {
    try {
      store.runMaintenance({ historyRetentionDays: cfg.historyRetentionDays });
      logger.pruneOldLogs(cfg.logDir, cfg.logRetentionDays);
    } catch (err) {
      logger.warn('[Scheduler] Erreur maintenance quotidienne :', err.message);
    }
  }

  function start() {
    if (timer) return;
    runDailyMaintenance();
    tick({ forceAll: true });

    timer = setInterval(() => {
      tick({ forceAll: false });
    }, 30_000);

    maintenanceTimer = setInterval(runDailyMaintenance, 24 * 60 * 60 * 1000);
    logger.info(
      `[Scheduler] Démarré (normal: ${cfg.checkIntervalMinutes}min | incident: ${cfg.checkIntervalIncidentMinutes}min` +
        (cfg.quietHours ? ` | nuit ${cfg.quietHours.raw}: ${cfg.checkIntervalNightMinutes}min` : '') +
        (cfg.digestSchedule !== 'off' ? ` | digest: ${cfg.digestSchedule}` : '') +
        ')'
    );
  }

  function stop() {
    if (timer) {
      clearInterval(timer);
      timer = null;
    }
    if (maintenanceTimer) {
      clearInterval(maintenanceTimer);
      maintenanceTimer = null;
    }
    logger.info('[Scheduler] Arrêté proprement.');
  }

  function triggerDeviceSoon(ref) {
    nextCheckByRef.set(String(ref).toUpperCase(), 0);
  }

  function removeDeviceSchedule(ref) {
    nextCheckByRef.delete(String(ref).toUpperCase());
  }

  function getStatus() {
    const now = new Date();
    return {
      startedAt,
      uptimeMs: Date.now() - startedAt,
      totalCycles,
      lastCycleAt,
      isQuietHoursNow: isInQuietHours(cfg.quietHours, now, cfg.timezone),
      quietHours: cfg.quietHours?.raw || null,
      digestSchedule: cfg.digestSchedule,
      nextChecks: Object.fromEntries(nextCheckByRef.entries()),
    };
  }

  return {
    start,
    stop,
    tick,
    triggerDeviceSoon,
    removeDeviceSchedule,
    getStatus,
  };
}
