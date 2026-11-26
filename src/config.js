import 'dotenv/config';
import fs from 'node:fs';
import path from 'node:path';

function parseBool(val, defaultValue = false) {
  if (val === undefined || val === null || val === '') return defaultValue;
  const normalized = String(val).trim().toLowerCase();
  if (['1', 'true', 'yes', 'oui', 'on'].includes(normalized)) return true;
  if (['0', 'false', 'no', 'non', 'off'].includes(normalized)) return false;
  return defaultValue;
}

function parseIntClamped(val, defaultValue, min = 0, max = Number.MAX_SAFE_INTEGER) {
  if (val === undefined || val === null || val === '') return defaultValue;
  const n = Number.parseInt(String(val), 10);
  if (Number.isNaN(n)) return defaultValue;
  return Math.min(max, Math.max(min, n));
}

function parseIdList(val) {
  if (!val) return [];
  return String(val)
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

/**
 * Parse un créneau "HH:MM-HH:MM" (ex: "00:00-06:00" ou "23:00-07:00").
 */
export function parseQuietHours(raw) {
  if (!raw || !String(raw).trim()) return null;
  const match = String(raw).trim().match(/^(\d{1,2}):(\d{2})\s*-\s*(\d{1,2}):(\d{2})$/);
  if (!match) return null;
  const [, sh, sm, eh, em] = match.map(Number);
  if (sh > 23 || sm > 59 || eh > 23 || em > 59) return null;
  return {
    startMin: sh * 60 + sm,
    endMin: eh * 60 + em,
    raw: `${String(sh).padStart(2, '0')}:${String(sm).padStart(2, '0')}-${String(eh).padStart(2, '0')}:${String(em).padStart(2, '0')}`,
  };
}

/**
 * Vérifie si un instant `date` tombe dans un créneau horaire (dans le fuseau `tz`).
 */
export function isInQuietHours(quietHours, date = new Date(), tz = 'Europe/Paris') {
  if (!quietHours) return false;
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: tz,
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(date);
  const h = Number(parts.find((p) => p.type === 'hour')?.value ?? 0) % 24;
  const m = Number(parts.find((p) => p.type === 'minute')?.value ?? 0);
  const currentMin = h * 60 + m;

  const { startMin, endMin } = quietHours;
  if (startMin === endMin) return false;
  if (startMin < endMin) {
    return currentMin >= startMin && currentMin < endMin;
  }
  return currentMin >= startMin || currentMin < endMin;
}

/**
 * Vérifie si le jour actuel correspond au filtre `activeDays` ('all' | 'weekdays' | 'weekends').
 */
export function isActiveDay(activeDays = 'all', date = new Date(), tz = 'Europe/Paris') {
  if (!activeDays || activeDays === 'all') return true;
  const weekday = new Intl.DateTimeFormat('en-US', { timeZone: tz, weekday: 'short' }).format(date);
  const isWeekend = weekday === 'Sat' || weekday === 'Sun';
  if (activeDays === 'weekdays') return !isWeekend;
  if (activeDays === 'weekends') return isWeekend;
  return true;
}

/**
 * Parse les destinataires SMS Free Mobile :
 *  - Mode simple : FREE_MOBILE_USER + FREE_MOBILE_PASS -> profil "default"
 *  - Mode multi-destinataires : FREE_MOBILE_RECIPIENTS
 *      Format texte : "moi:12345678:CLE1,famille:87654321:CLE2" (ou "12345678:CLE1,87654321:CLE2")
 *      OU format JSON : [{"name":"moi","user":"12345678","pass":"CLE1"}, ...]
 */
export function parseFreeMobileRecipients(env = process.env) {
  const list = [];
  const seenUsers = new Set();

  const add = (name, user, pass) => {
    const cleanUser = String(user || '').trim();
    const cleanPass = String(pass || '').trim();
    if (!cleanUser || !cleanPass) return;
    if (seenUsers.has(cleanUser)) return;
    seenUsers.add(cleanUser);
    list.push({
      name: String(name || `ligne${list.length + 1}`).trim().toLowerCase(),
      user: cleanUser,
      pass: cleanPass,
    });
  };

  if (env.FREE_MOBILE_USER && env.FREE_MOBILE_PASS) {
    add('default', env.FREE_MOBILE_USER, env.FREE_MOBILE_PASS);
  }

  const rawMulti = env.FREE_MOBILE_RECIPIENTS?.trim();
  if (rawMulti) {
    if (rawMulti.startsWith('[')) {
      try {
        const parsed = JSON.parse(rawMulti);
        if (Array.isArray(parsed)) {
          for (const item of parsed) {
            if (item && item.user && item.pass) {
              add(item.name || item.label, item.user, item.pass);
            }
          }
        }
      } catch {
        // Ignoré silencieusement si JSON malformé (géré par validation)
      }
    } else {
      for (const entry of rawMulti.split(',')) {
        const parts = entry.trim().split(':').map((p) => p.trim());
        if (parts.length === 3) {
          add(parts[0], parts[1], parts[2]);
        } else if (parts.length === 2) {
          add(null, parts[0], parts[1]);
        }
      }
    }
  }

  return list;
}

/**
 * Valide qu'une URL de webhook est bien en http(s):// avec un hostname valide.
 */
export function validateWebhookUrl(raw) {
  if (!raw || !String(raw).trim()) return { ok: true, url: null };
  try {
    const parsed = new URL(String(raw).trim());
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      return { ok: false, error: 'Le lien webhook doit commencer par https:// ou http://' };
    }
    if (!parsed.hostname) {
      return { ok: false, error: 'Nom de domaine manquant dans le lien webhook.' };
    }
    return { ok: true, url: parsed.toString() };
  } catch {
    return { ok: false, error: 'URL de webhook invalide.' };
  }
}

/**
 * Charge les appareils initiaux depuis DEVICES_JSON, DEVICES_FILE (./devices.json)
 * ou un fichier devices.json placé dans le dossier persistant de la base SQLite (/app/data/devices.json).
 */
export function loadSeedDevices(env = process.env) {
  if (env.DEVICES_JSON && env.DEVICES_JSON.trim()) {
    try {
      const parsed = JSON.parse(env.DEVICES_JSON);
      if (Array.isArray(parsed)) return parsed;
    } catch {
      return { error: 'DEVICES_JSON contient du JSON invalide' };
    }
  }

  const dbPath = env.DB_PATH || './data/history.sqlite';
  const candidateFiles = [
    env.DEVICES_FILE || './devices.json',
    path.join(path.dirname(dbPath), 'devices.json'),
  ];

  for (const devicesFile of candidateFiles) {
    if (devicesFile && fs.existsSync(devicesFile)) {
      try {
        const parsed = JSON.parse(fs.readFileSync(devicesFile, 'utf-8'));
        if (Array.isArray(parsed)) return parsed;
      } catch (err) {
        return { error: `Impossible de lire ${devicesFile}: ${err.message}` };
      }
    }
  }

  return [];
}

export function loadConfig(env = process.env) {
  const discordUserId = env.DISCORD_USER_ID?.trim() || null;
  const adminUserIds = new Set(parseIdList(env.ADMIN_USER_IDS));
  if (discordUserId) adminUserIds.add(discordUserId);

  const allowedUserIds = new Set([...adminUserIds, ...parseIdList(env.ALLOWED_USER_IDS)]);
  const freeMobileRecipients = parseFreeMobileRecipients(env);
  const digestRaw = (env.DIGEST_SCHEDULE || 'off').trim().toLowerCase();
  const digestSchedule = ['weekly', 'monthly'].includes(digestRaw) ? digestRaw : 'off';

  return {
    // Discord
    discordBotToken: env.DISCORD_BOT_TOKEN?.trim() || null,
    discordUserId,
    discordGuildId: env.DISCORD_GUILD_ID?.trim() || null,
    discordAlertChannelId: env.DISCORD_ALERT_CHANNEL_ID?.trim() || null,
    discordSendDm: parseBool(env.DISCORD_SEND_DM, true),
    adminUserIds,
    privateMode: parseBool(env.PRIVATE_MODE, false),
    allowedUserIds,

    // Polling adaptatif & économie de données
    checkIntervalMinutes: parseIntClamped(env.CHECK_INTERVAL_MINUTES, 20, 2, 1440),
    checkIntervalIncidentMinutes: parseIntClamped(env.CHECK_INTERVAL_INCIDENT_MINUTES, 10, 2, 1440),
    checkIntervalNightMinutes: parseIntClamped(env.CHECK_INTERVAL_NIGHT_MINUTES, 60, 5, 1440),
    quietHours: parseQuietHours(env.QUIET_HOURS ?? '00:00-06:00'),
    ecoMode: parseBool(env.ECO_MODE, false),
    manualCacheSeconds: parseIntClamped(env.MANUAL_CACHE_SECONDS, 60, 0, 600),

    // Notifications fines, rappels & digest
    notifyIncidentUpdates: parseBool(env.NOTIFY_INCIDENT_UPDATES, true),
    notifyWorkingUpdates: parseBool(env.NOTIFY_WORKING_UPDATES, false),
    notifyOnFirstSeen: parseBool(env.NOTIFY_ON_FIRST_SEEN, false),
    staleIncidentReminderHours: parseIntClamped(env.STALE_INCIDENT_REMINDER_HOURS, 0, 0, 720),
    digestSchedule,
    digestHour: parseIntClamped(env.DIGEST_HOUR, 9, 0, 23),

    // ntfy.sh
    ntfyServer: (env.NTFY_SERVER || 'https://ntfy.sh').replace(/\/+$/, ''),
    ntfyTopic: env.NTFY_TOPIC?.trim() || null,
    ntfyToken: env.NTFY_TOKEN?.trim() || null,

    // SMS Free Mobile (1 ou plusieurs destinataires + mode ne pas déranger SMS)
    freeMobileUser: env.FREE_MOBILE_USER?.trim() || null,
    freeMobilePass: env.FREE_MOBILE_PASS?.trim() || null,
    freeMobileRecipients,
    smsMaxLength: parseIntClamped(env.SMS_MAX_LENGTH, 600, 140, 2000),
    smsQuietHours: parseQuietHours(env.SMS_QUIET_HOURS || ''),

    // Webhook global optionnel (par défaut aucun — configurable par appareil)
    webhookUrl: env.WEBHOOK_URL?.trim() || null,
    webhookSecret: env.WEBHOOK_SECRET?.trim() || null,

    // Mini serveur HTTP local optionnel (API JSON + badges SVG + /health) — désactivé par défaut
    statusApiPort: parseIntClamped(env.STATUS_API_PORT, 0, 0, 65535),
    statusApiHost: env.STATUS_API_HOST?.trim() || '0.0.0.0',
    statusApiToken: env.STATUS_API_TOKEN?.trim() || null,

    // Stockage, logs & rétention
    timezone: env.TZ || 'Europe/Paris',
    dbPath: env.DB_PATH || './data/history.sqlite',
    logDir: env.LOG_DIR || './logs',
    logToFile: parseBool(env.LOG_TO_FILE, true),
    logLevel: (env.LOG_LEVEL || 'info').toLowerCase(),
    logHeartbeat: parseBool(env.LOG_HEARTBEAT, false),
    logRetentionDays: parseIntClamped(env.LOG_RETENTION_DAYS, 14, 0, 3650),
    historyRetentionDays: parseIntClamped(env.HISTORY_RETENTION_DAYS, 365, 0, 3650),
    historyWindowDays: parseIntClamped(env.HISTORY_WINDOW_DAYS, 30, 1, 365),

    // API E-Otis Line
    eotisBaseUrl: (env.EOTIS_BASE_URL || 'https://eotisline.fr/ws/elevator').replace(/\/+$/, ''),
    eotisWebUrl: 'https://eotisline.fr',
    apiTimeoutMs: parseIntClamped(env.API_TIMEOUT_MS, 15000, 3000, 60000),
    // eotisline.fr ne renvoie pas son certificat intermédiaire lors du handshake TLS,
    // ce qui provoque "unable to verify the first certificate" sous Linux/Docker (OpenSSL).
    // Activé par défaut uniquement pour l'agent eotisline.fr (Free/ntfy/Webhooks restent en TLS strict).
    eotisInsecureTls: parseBool(env.EOTIS_INSECURE_TLS, true),
    cacheDir: env.CACHE_DIR || './assets/cache',
  };
}

export const config = loadConfig();

export function isAdmin(userId, cfg = config) {
  if (!userId) return false;
  return cfg.adminUserIds.has(String(userId));
}

export function isAllowedUser(userId, cfg = config) {
  if (!cfg.privateMode) return true;
  if (!userId) return false;
  return cfg.allowedUserIds.has(String(userId));
}
