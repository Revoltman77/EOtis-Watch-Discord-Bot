import { config } from './config.js';
import { apiMetrics, fetchDeviceData } from './api.js';
import { getStore } from './db.js';
import { resolveEffectiveStatus, statusMeta, translateReason } from './devices.js';
import { logger } from './logger.js';

// Cache mémoire court pour éviter le spam sur /status et le bouton Actualiser
const liveCache = new Map(); // ref -> { data, fetchedAt }

export function clearLiveCache(ref = null) {
  if (ref) liveCache.delete(String(ref).toUpperCase());
  else liveCache.clear();
}

const INCIDENT_WATCHED_FIELDS = [
  { key: 'repairStep', label: 'Étape de réparation' },
  { key: 'estimatedRestartDate', label: 'Remise en service prévue' },
  { key: 'ht1', label: 'Date de prochaine intervention' },
  { key: 'interventionDelay', label: 'Délai annoncé' },
  { key: 'comment', label: 'Commentaire Otis' },
  { key: 'stopReason', label: "Motif de l'arrêt" },
  { key: 'requestReason', label: 'Motif du signalement' },
  { key: 'lastJobRemarks', label: 'Action du technicien' },
];

function normVal(v) {
  if (v === null || v === undefined) return '';
  return String(v).trim();
}

/**
 * Compare les champs métier d'un incident entre deux snapshots API.
 * Retourne une liste lisible des évolutions détectées.
 */
export function diffIncidentFields(prevRaw = {}, nextRaw = {}) {
  const changes = [];
  for (const field of INCIDENT_WATCHED_FIELDS) {
    const before = normVal(prevRaw?.[field.key]);
    const after = normVal(nextRaw?.[field.key]);
    if (before !== after && after !== '') {
      const displayVal =
        field.key === 'stopReason' || field.key === 'requestReason' ? translateReason(after) : after;
      changes.push({
        key: field.key,
        label: field.label,
        before: before || null,
        after: displayVal,
      });
    }
  }
  return changes;
}

/**
 * Fonction pure qui analyse la transition entre l'état précédent stocké en base
 * et les nouvelles données reçues de l'API E-Otis Line.
 */
export function evaluateTransition(previous, data, cfg = config, nowMs = Date.now()) {
  const nowIso = new Date(nowMs).toISOString();
  const effectiveStatus = resolveEffectiveStatus(data);
  const nextMeta = statusMeta(effectiveStatus);
  const isDownNow = nextMeta.category === 'down';

  // Cas 1 : toute première observation de cet appareil
  if (!previous) {
    return {
      eventType: 'first_seen',
      effectiveStatus,
      shouldSaveState: true,
      shouldRecordHistory: true,
      historyEventType: 'status_change',
      shouldNotify: Boolean(cfg.notifyOnFirstSeen) || isDownNow,
      resolvedDurationMs: null,
      incidentStartedAt: isDownNow ? nowIso : null,
      stateSince: nowIso,
      changedFields: [],
      previousStatus: null,
    };
  }

  const prevStatus = previous.status;
  const prevMeta = statusMeta(prevStatus);
  const wasDown = prevMeta.category === 'down';

  // Cas 2 : véritable changement de statut (WORKING <-> PENDING_INTERV <-> STOPPED <-> NO_CONTRACT)
  if (prevStatus !== effectiveStatus) {
    let resolvedDurationMs = null;
    let incidentStartedAt = null;

    if (wasDown && !isDownNow && effectiveStatus === 'WORKING') {
      const startRef = previous.incident_started_at || previous.state_since || previous.updated_at;
      const startMs = Date.parse(startRef);
      if (!Number.isNaN(startMs)) {
        resolvedDurationMs = Math.max(0, nowMs - startMs);
      }
    } else if (isDownNow) {
      // Si l'appareil passe de PENDING_INTERV -> STOPPED (ou inversement),
      // on conserve le VRAI début de l'incident pour ne pas fausser la durée totale !
      incidentStartedAt = wasDown ? previous.incident_started_at || previous.state_since || previous.updated_at : nowIso;
    }

    return {
      eventType: 'status_change',
      effectiveStatus,
      shouldSaveState: true,
      shouldRecordHistory: true,
      historyEventType: 'status_change',
      shouldNotify: true,
      resolvedDurationMs,
      incidentStartedAt,
      stateSince: nowIso,
      changedFields: [],
      previousStatus: prevStatus,
    };
  }

  // Cas 3 : l'appareil reste en incident (PENDING_INTERV ou STOPPED), mais Otis met à jour des détails
  if (isDownNow) {
    const changedFields = diffIncidentFields(previous.raw, data);
    const callChanged = normVal(previous.raw?.lastCallTime) !== normVal(data.lastCallTime) && Boolean(data.lastCallTime);

    if (changedFields.length > 0 || callChanged) {
      if (callChanged && changedFields.length === 0) {
        changedFields.push({ key: 'lastCallTime', label: 'Nouvel appel enregistré', before: previous.raw?.lastCallTime || null, after: data.lastCallTime });
      }
      return {
        eventType: 'incident_update',
        effectiveStatus,
        shouldSaveState: true,
        // On trace l'évolution dans l'historique avec event_type='incident_update'
        // (affiché dans /historique, mais ignoré par /stats pour ne pas casser la durée d'incident)
        shouldRecordHistory: true,
        historyEventType: 'incident_update',
        shouldNotify: Boolean(cfg.notifyIncidentUpdates) && changedFields.some((c) => c.key !== 'lastCallTime'),
        resolvedDurationMs: null,
        incidentStartedAt: previous.incident_started_at || previous.state_since || previous.updated_at,
        stateSince: previous.state_since || previous.updated_at,
        changedFields,
        previousStatus: prevStatus,
      };
    }
  }

  // Cas 4 : l'appareil reste WORKING, mais un nouvel appel ou une nouvelle remarque technicien apparaît
  if (effectiveStatus === 'WORKING') {
    const lastCallChanged =
      normVal(previous.raw?.lastCallTime) !== normVal(data.lastCallTime) && Boolean(data.lastCallTime);
    const remarksChanged =
      normVal(previous.raw?.lastJobRemarks) !== normVal(data.lastJobRemarks) && Boolean(data.lastJobRemarks);

    if (lastCallChanged || remarksChanged) {
      const changedFields = [];
      if (lastCallChanged) {
        changedFields.push({ key: 'lastCallTime', label: 'Dernier appel', before: previous.raw?.lastCallTime || null, after: data.lastCallTime });
      }
      if (remarksChanged) {
        changedFields.push({ key: 'lastJobRemarks', label: 'Action du technicien', before: previous.raw?.lastJobRemarks || null, after: data.lastJobRemarks });
      }
      return {
        eventType: 'working_update',
        effectiveStatus,
        shouldSaveState: true,
        shouldRecordHistory: false,
        historyEventType: null,
        shouldNotify: Boolean(cfg.notifyWorkingUpdates),
        resolvedDurationMs: null,
        incidentStartedAt: null,
        stateSince: previous.state_since || previous.updated_at,
        changedFields,
        previousStatus: prevStatus,
      };
    }
  }

  // Cas 5 : aucun changement pertinent
  return {
    eventType: 'none',
    effectiveStatus,
    shouldSaveState: false,
    shouldRecordHistory: false,
    historyEventType: null,
    shouldNotify: false,
    resolvedDurationMs: null,
    incidentStartedAt: previous.incident_started_at || null,
    stateSince: previous.state_since || previous.updated_at,
    changedFields: [],
    previousStatus: prevStatus,
  };
}

/**
 * Vérifie un appareil : appelle l'API (ou le cache anti-spam si manuel),
 * met à jour SQLite si nécessaire et déclenche `sendAlert` si pertinent.
 */
export async function checkDevice(
  deviceConfig,
  {
    manual = false,
    force = false,
    sendAlert = null,
    store = getStore(),
    fetcher = fetchDeviceData,
    cfg = config,
  } = {}
) {
  const ref = String(deviceConfig.ref).trim().toUpperCase();
  const cacheTtlMs = (cfg.manualCacheSeconds ?? 60) * 1000;

  // Cache court uniquement sur appels manuels (/status, bouton Actualiser)
  if (manual && !force && cacheTtlMs > 0) {
    const cached = liveCache.get(ref);
    if (cached && Date.now() - cached.fetchedAt < cacheTtlMs) {
      apiMetrics.cacheHits++;
      const current = store.getCurrentState(ref);
      return {
        ok: true,
        fromCache: true,
        data: cached.data,
        effectiveStatus: resolveEffectiveStatus(cached.data),
        changed: false,
        eventType: 'none',
        state: current,
        resolvedDurationMs: null,
        changedFields: [],
      };
    }
  }

  try {
    const data = await fetcher(ref, { otisId: deviceConfig.otis_id ?? deviceConfig.otisId ?? null });
    if (!data) {
      store.recordDeviceCheckError(ref, 'Réponse API vide');
      return { ok: false, data: null, error: new Error('Réponse API vide') };
    }

    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();
    liveCache.set(ref, { data, fetchedAt: nowMs });
    store.updateDeviceApiMetadata(ref, data);

    const previous = store.getCurrentState(ref);
    const transition = evaluateTransition(previous, data, cfg, nowMs);
    const eventTime = data.lastCallTime || data.callTime || data.stopDate || null;

    if (transition.shouldSaveState) {
      store.saveState(ref, data, {
        effectiveStatus: transition.effectiveStatus,
        eventTime,
        recordHistory: transition.shouldRecordHistory,
        eventType: transition.historyEventType || 'status_change',
        incidentStartedAt: transition.incidentStartedAt,
        stateSince: transition.stateSince,
        nowIso,
      });
    } else if (cfg.logHeartbeat) {
      logger.info(`[${ref}] Pas de changement détecté (${transition.effectiveStatus})`);
    } else {
      logger.debug(`[${ref}] Pas de changement (${transition.effectiveStatus})`);
    }

    const latestState = store.getCurrentState(ref);
    const latestDevice = store.getDevice(ref) || deviceConfig;

    if (!manual && transition.shouldNotify && typeof sendAlert === 'function') {
      await sendAlert(data, {
        device: latestDevice,
        state: latestState,
        effectiveStatus: transition.effectiveStatus,
        eventType: transition.eventType,
        previousStatus: transition.previousStatus,
        resolvedDurationMs: transition.resolvedDurationMs,
        changedFields: transition.changedFields,
      });
    }

    return {
      ok: true,
      fromCache: false,
      data,
      effectiveStatus: transition.effectiveStatus,
      changed: transition.eventType !== 'none',
      eventType: transition.eventType,
      state: latestState,
      resolvedDurationMs: transition.resolvedDurationMs,
      changedFields: transition.changedFields,
    };
  } catch (err) {
    store.recordDeviceCheckError(ref, err.message);
    logger.error(`[${ref}] Erreur lors de la vérification :`, err.message);
    return { ok: false, data: null, error: err };
  }
}
