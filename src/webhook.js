import crypto from 'node:crypto';
import { config } from './config.js';
import { httpRequest } from './api.js';
import { formatDeviceDisplayName, resolveEffectiveStatus, statusMeta, translateReason } from './devices.js';
import { formatDuration } from './format.js';
import { logger } from './logger.js';

function isDiscordWebhook(urlStr) {
  return /^https:\/\/(?:canary\.|ptb\.)?discord(?:app)?\.com\/api\/webhooks\//i.test(urlStr);
}

/**
 * Calcule la signature HMAC-SHA256 d'un payload JSON (pour sécuriser un webhook sur ton propre domaine).
 */
export function signWebhookPayload(bodyStr, secret) {
  return 'sha256=' + crypto.createHmac('sha256', secret).update(bodyStr, 'utf-8').digest('hex');
}

/**
 * Résout l'URL et le secret webhook effectifs pour un appareil (URL propre à l'appareil en priorité,
 * sinon fallback global optionnel ; par défaut AUCUN webhook).
 */
export function resolveWebhookConfig(device, cfg = config) {
  const url = device?.webhook_url || device?.webhookUrl || cfg.webhookUrl || null;
  const secret = device?.webhook_secret || device?.webhookSecret || cfg.webhookSecret || null;
  return { url, secret };
}

/**
 * Construit le payload webhook (format embed Discord si URL Discord, sinon JSON structuré standard).
 */
export function buildWebhookPayload(data, extra = {}, { url, isTest = false } = {}) {
  const effectiveStatus = extra.effectiveStatus || resolveEffectiveStatus(data);
  const meta = statusMeta(effectiveStatus);
  const { kind, label, ref } = formatDeviceDisplayName(extra.device, data);
  const eventType = isTest ? 'test' : extra.eventType || 'status_change';

  if (url && isDiscordWebhook(url)) {
    const reason = translateReason(data.stopReason || data.requestReason || data.lastRequestReason);
    const desc = [
      isTest ? '🧪 **Notification de test EOtis-Watch**' : null,
      `**${meta.emoji} ${meta.label}** · \`${kind.label}\` · Réf. \`${ref}\``,
      data.building ? `📍 ${data.building}` : null,
      reason ? `❓ ${reason}` : null,
      data.repairStep ? `🛠️ ${data.repairStep}` : null,
      data.comment ? `💬 ${data.comment}` : null,
      extra.resolvedDurationMs != null
        ? `⏱️ Indisponibilité résolue : **${formatDuration(extra.resolvedDurationMs)}**`
        : null,
    ]
      .filter(Boolean)
      .join('\n');

    return {
      username: 'EOtis-Watch',
      embeds: [
        {
          title: `${kind.emoji} ${label}`,
          description: desc,
          color: isTest ? 0x5865f2 : meta.color,
          timestamp: new Date().toISOString(),
        },
      ],
    };
  }

  return {
    source: 'eotis-watch',
    version: '2.0',
    test: Boolean(isTest),
    timestamp: new Date().toISOString(),
    eventType,
    device: {
      ref,
      label,
      kind: kind.key,
      kindLabel: kind.label,
      building: data.building || extra.device?.building || null,
      unitPosition: data.unitPosition || extra.device?.unit_position || null,
    },
    status: effectiveStatus,
    statusLabel: meta.label,
    category: meta.category,
    previousStatus: extra.previousStatus || null,
    resolvedDurationMs: extra.resolvedDurationMs ?? null,
    changedFields: extra.changedFields || [],
    details: {
      reason: translateReason(data.stopReason || data.requestReason || data.lastRequestReason),
      repairStep: data.repairStep || null,
      comment: data.comment || null,
      lastJobRemarks: data.lastJobRemarks || null,
      stopDate: data.stopDate || null,
      estimatedRestartDate: data.estimatedRestartDate || null,
      ht1: data.ht1 || null,
      interventionDelay: data.interventionDelay || null,
    },
    followUrl: `https://eotisline.fr/home?elevatorRef=${encodeURIComponent(ref)}`,
  };
}

/**
 * Envoie une notification vers le webhook personnalisé de l'appareil (ou le webhook global si configuré).
 */
export async function sendWebhookNotification(
  data,
  extra = {},
  { cfg = config, isTest = false, requester = httpRequest } = {}
) {
  const { url, secret } = resolveWebhookConfig(extra.device, cfg);
  if (!url) {
    return { ok: false, skipped: true, reason: 'Aucune URL webhook configurée pour cet appareil' };
  }

  const startMs = Date.now();
  try {
    const payload = buildWebhookPayload(data, extra, { url, isTest });
    const bodyStr = JSON.stringify(payload);
    const headers = {
      'Content-Type': 'application/json; charset=utf-8',
      'X-EOtisWatch-Event': isTest ? 'test' : extra.eventType || 'status_change',
      'X-EOtisWatch-Device': String(data.ref || extra.device?.ref || ''),
    };

    if (secret && !isDiscordWebhook(url)) {
      headers['X-EOtisWatch-Signature'] = signWebhookPayload(bodyStr, secret);
    }

    const res = await requester(url, {
      method: 'POST',
      headers,
      body: bodyStr,
      timeoutMs: 10_000,
      useSharedAgent: false,
    });

    const latencyMs = Date.now() - startMs;
    if (res.status < 200 || res.status >= 300) {
      throw new Error(`HTTP ${res.status}`);
    }

    logger.info(`[Webhook] ${isTest ? 'Test' : 'Alerte'} envoyé pour ${data.ref} -> HTTP ${res.status} (${latencyMs}ms)`);
    return { ok: true, skipped: false, url, status: res.status, latencyMs };
  } catch (err) {
    const latencyMs = Date.now() - startMs;
    logger.error(`[Webhook] Erreur pour ${data.ref} (${url}) :`, err.message);
    return { ok: false, skipped: false, url, latencyMs, error: err.message };
  }
}
