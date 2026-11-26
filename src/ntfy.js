import { config } from './config.js';
import { httpRequest } from './api.js';
import {
  formatDeviceDisplayName,
  resolveEffectiveStatus,
  resolveInterventionPlan,
  resolveRestartPlan,
  translateReason,
} from './devices.js';
import { formatDateTimeFr, formatDuration, formatRelativeFr } from './format.js';
import { logger } from './logger.js';

/**
 * Construit le payload JSON officiel ntfy.sh (100% compatible UTF-8 / emojis).
 */
export function buildNtfyPayload(data, extra = {}, topic, { isTest = false } = {}) {
  const effectiveStatus = extra.effectiveStatus || resolveEffectiveStatus(data);
  const { kind, label, ref } = formatDeviceDisplayName(extra.device, data);
  const followUrl = `https://eotisline.fr/home?elevatorRef=${encodeURIComponent(ref)}`;
  const isUpdate = extra.eventType === 'incident_update';
  const isReminder = extra.eventType === 'stale_reminder';

  if (isTest) {
    return {
      topic,
      title: `🧪 Test EOtis-Watch — ${label}`,
      message: `Les notifications push ntfy.sh fonctionnent correctement pour ${label} (${ref}).`,
      priority: 3,
      tags: ['white_check_mark', 'bell'],
      click: followUrl,
      actions: [{ action: 'view', label: 'Suivi E-Otis Line', url: followUrl }],
    };
  }

  let title = '';
  let priority = 3;
  const tags = [kind.key === 'escalator' ? 'ladder' : kind.key === 'door' || kind.key === 'portal' ? 'door' : 'elevator'];
  const lines = [];

  if (isReminder && extra.incidentDurationMs) {
    lines.push(`⏰ Rappel : incident toujours en cours depuis ${formatDuration(extra.incidentDurationMs)} sans évolution.`);
  }

  if (isUpdate && Array.isArray(extra.changedFields) && extra.changedFields.length > 0) {
    lines.push('Mise à jour : ' + extra.changedFields.map((c) => `${c.label} (${c.after})`).join(' · '));
  }

  switch (effectiveStatus) {
    case 'PENDING_INTERV': {
      title = isReminder
        ? `⏰ Rappel — ${label} toujours en attente`
        : isUpdate
          ? `${kind.emoji} ${label} — Mise à jour intervention`
          : `${kind.emoji} ${label} : INTERVENTION DEMANDÉE`;
      priority = isUpdate || isReminder ? 3 : 4;
      tags.push('warning');

      const reason = translateReason(data.requestReason || data.lastRequestReason);
      if (reason) lines.push(`Motif : ${reason}`);
      if (data.building) lines.push(`Lieu : ${data.building}`);
      if (data.callTime) {
        lines.push(`Signalé le ${formatDateTimeFr(data.callTime)} (${formatRelativeFr(data.callTime)})`);
      }
      const plan = resolveInterventionPlan(data);
      if (plan.mode === 'DELAY') {
        if (plan.ht1) lines.push(`Intervention : ${formatDateTimeFr(plan.ht1)} (${formatRelativeFr(plan.ht1)})`);
        if (plan.delay) lines.push(`Délai : ${plan.delay}`);
      } else if (plan.mode === 'LATER') {
        lines.push('Intervention planifiée ultérieurement');
      } else {
        lines.push('Intervention planifiée prochainement');
      }
      if (data.comment) lines.push(`Otis : ${data.comment}`);
      break;
    }

    case 'STOPPED': {
      title = isReminder
        ? `⏰ Rappel — ${label} toujours ${kind.stoppedAdjective}`
        : isUpdate
          ? `🛠️ ${label} — Mise à jour réparation`
          : `🛑 ${label} : ${kind.stoppedAdjective.toUpperCase()}`;
      priority = isUpdate || isReminder ? 3 : 4;
      tags.push('no_entry');

      const reason = translateReason(data.stopReason);
      if (reason) lines.push(`Motif : ${reason}`);
      if (data.building) lines.push(`Lieu : ${data.building}`);
      if (data.unitPosition) lines.push(`Position : ${data.unitPosition}`);
      if (data.repairStep) lines.push(`Étape : ${data.repairStep}`);
      if (data.comment) lines.push(`Otis : ${data.comment}`);
      if (data.stopDate) {
        lines.push(`Arrêté depuis le ${formatDateTimeFr(data.stopDate)} (${formatRelativeFr(data.stopDate)})`);
      }
      const restart = resolveRestartPlan(data);
      if (restart.mode === 'SCHEDULED') {
        lines.push(`Reprise estimée : ${formatDateTimeFr(restart.date)} (${formatRelativeFr(restart.date)})`);
      }
      break;
    }

    case 'WORKING': {
      title = `✅ ${label} : ${kind.workingAdjective.toUpperCase()}`;
      priority = 3;
      tags.push('white_check_mark');

      lines.push(`${kind.definite} fonctionne de nouveau normalement.`);
      if (data.building) lines.push(`Lieu : ${data.building}`);
      if (extra.resolvedDurationMs !== null && extra.resolvedDurationMs !== undefined) {
        lines.push(`Durée d'indisponibilité : ${formatDuration(extra.resolvedDurationMs)}`);
      }
      if (data.lastJobRemarks) lines.push(`Action technicien : ${data.lastJobRemarks}`);
      break;
    }

    case 'NO_CONTRACT': {
      title = `⚫ ${label} : HORS CONTRAT OTIS`;
      priority = 3;
      tags.push('warning');
      lines.push("Cet appareil n'est plus sous contrat de maintenance Otis.");
      if (data.building) lines.push(`Lieu : ${data.building}`);
      break;
    }

    default: {
      title = `⚪ ${label} : Statut ${effectiveStatus}`;
      priority = 3;
      tags.push('grey_question');
      lines.push(`Statut brut API : ${effectiveStatus}`);
      if (data.building) lines.push(`Lieu : ${data.building}`);
      break;
    }
  }

  return {
    topic,
    title,
    message: lines.join('\n') || `Statut : ${effectiveStatus}`,
    priority,
    tags,
    click: followUrl,
    actions: [{ action: 'view', label: 'Suivi E-Otis Line', url: followUrl }],
  };
}

export async function sendNtfyNotification(
  data,
  extra = {},
  { cfg = config, isTest = false, requester = httpRequest } = {}
) {
  const topic = extra.device?.ntfy_topic || cfg.ntfyTopic;
  if (!topic) {
    return { ok: false, skipped: true, reason: 'Aucun topic ntfy.sh configuré' };
  }

  const startMs = Date.now();
  try {
    const payload = buildNtfyPayload(data, extra, topic, { isTest });
    const headers = {
      'Content-Type': 'application/json; charset=utf-8',
    };
    if (cfg.ntfyToken) {
      headers.Authorization = `Bearer ${cfg.ntfyToken}`;
    }

    const res = await requester(cfg.ntfyServer, {
      method: 'POST',
      headers,
      body: JSON.stringify(payload),
      timeoutMs: 10_000,
      useSharedAgent: false,
    });

    const latencyMs = Date.now() - startMs;
    if (res.status < 200 || res.status >= 300) {
      throw new Error(`HTTP ${res.status}`);
    }

    logger.info(`[ntfy] ${isTest ? 'Test' : 'Notification'} envoyé pour ${data.ref} (topic: ${topic}, ${latencyMs}ms)`);
    return { ok: true, skipped: false, topic, status: res.status, latencyMs };
  } catch (err) {
    const latencyMs = Date.now() - startMs;
    logger.error(`[ntfy] Erreur lors de l'envoi pour ${data.ref} :`, err.message);
    return { ok: false, skipped: false, topic, latencyMs, error: err.message };
  }
}
