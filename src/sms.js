import { config, isInQuietHours } from './config.js';
import { httpRequest } from './api.js';
import { buildSmsMessage } from './smsMessages.js';
import { logger } from './logger.js';

// L'API Free Mobile tronque les SMS sur \n mais accepte \r comme saut de ligne.
function toFreeMobileLineBreaks(msg) {
  return msg.replace(/\n/g, '\r');
}

function truncate(msg, maxLength) {
  if (msg.length <= maxLength) return msg;
  logger.warn(`[SMS Free] Message tronqué (${msg.length} -> ${maxLength} caractères)`);
  return msg.slice(0, maxLength - 1) + '…';
}

/**
 * Résout la liste des destinataires Free Mobile pour un appareil donné :
 *  - Si `device.sms_targets` est vide/null : tous les comptes Free configurés
 *  - Si `device.sms_targets` vaut ex: "moi,famille" : filtre sur ces profils (ou identifiants)
 */
export function resolveSmsRecipients(device, cfg = config) {
  const all = cfg.freeMobileRecipients || [];
  if (all.length === 0) return [];

  const rawTargets = device?.sms_targets || device?.smsTargets;
  if (!rawTargets) return all;

  const wanted = new Set(
    (Array.isArray(rawTargets) ? rawTargets : String(rawTargets).split(','))
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean)
  );
  if (wanted.size === 0 || wanted.has('all') || wanted.has('*')) return all;

  return all.filter((r) => wanted.has(r.name.toLowerCase()) || wanted.has(r.user.toLowerCase()));
}

export async function sendFreeSMS(
  data,
  extra = {},
  { cfg = config, isTest = false, requester = httpRequest, now = new Date() } = {}
) {
  const recipients = resolveSmsRecipients(extra.device, cfg);
  if (recipients.length === 0) {
    return { ok: false, skipped: true, reason: 'Aucun destinataire Free Mobile configuré pour cet appareil', results: [] };
  }

  // Respect du mode Ne Pas Déranger SMS la nuit (ignoré lors d'un /tester)
  if (!isTest && cfg.smsQuietHours && isInQuietHours(cfg.smsQuietHours, now, cfg.timezone)) {
    logger.info(`[SMS Free] Envoi différé/ignoré pour ${data.ref} (mode Ne Pas Déranger SMS ${cfg.smsQuietHours.raw})`);
    return { ok: false, skipped: true, reason: `Heures silencieuses SMS (${cfg.smsQuietHours.raw})`, results: [] };
  }

  const fullMessage = isTest
    ? `🧪 TEST EOtis-Watch\n${extra.device?.label || data.ref} (${data.ref})\nLes alertes SMS Free Mobile fonctionnent correctement !`
    : buildSmsMessage(data, extra);
  const safeMessage = truncate(fullMessage, cfg.smsMaxLength);
  const encodedMsg = toFreeMobileLineBreaks(safeMessage);

  const results = [];
  for (const recipient of recipients) {
    const startMs = Date.now();
    try {
      const url = new URL('https://smsapi.free-mobile.fr/sendmsg');
      url.searchParams.append('user', recipient.user);
      url.searchParams.append('pass', recipient.pass);
      url.searchParams.append('msg', encodedMsg);

      const res = await requester(url.toString(), {
        method: 'GET',
        timeoutMs: 10_000,
        useSharedAgent: false,
      });

      const latencyMs = Date.now() - startMs;
      if (res.status < 200 || res.status >= 300) {
        throw new Error(`HTTP ${res.status}`);
      }

      logger.info(`[SMS Free] Envoyé pour ${data.ref} vers [${recipient.name}] (${safeMessage.length} caractères, ${latencyMs}ms)`);
      results.push({ name: recipient.name, ok: true, status: res.status, latencyMs });
    } catch (err) {
      const latencyMs = Date.now() - startMs;
      logger.error(`[SMS Free] Erreur pour ${data.ref} [${recipient.name}] :`, err.message);
      results.push({ name: recipient.name, ok: false, latencyMs, error: err.message });
    }
  }

  return {
    ok: results.every((r) => r.ok),
    skipped: false,
    sentCount: results.filter((r) => r.ok).length,
    failedCount: results.filter((r) => !r.ok).length,
    results,
  };
}
