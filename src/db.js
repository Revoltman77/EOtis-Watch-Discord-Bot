import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import { config } from './config.js';
import { compactApiData, resolveEffectiveStatus, statusMeta } from './devices.js';
import { logger } from './logger.js';

const CURRENT_SCHEMA_VERSION = 3;

function hasTable(db, tableName) {
  const row = db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?")
    .get(tableName);
  return Boolean(row);
}

function getColumnNames(db, tableName) {
  return new Set(db.prepare(`PRAGMA table_info(${tableName})`).all().map((c) => c.name));
}

function safeJsonParse(str) {
  try {
    return JSON.parse(str);
  } catch {
    return {};
  }
}

/**
 * Ouvre et initialise une base SQLite EOtis-Watch (avec migration 100% sans perte depuis v1 & v2).
 */
export function createDatabase(dbPath = config.dbPath) {
  const isMemory = dbPath === ':memory:';
  if (!isMemory) {
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  }

  const existedBefore = !isMemory && fs.existsSync(dbPath) && fs.statSync(dbPath).size > 0;
  const db = new DatabaseSync(dbPath);

  if (!isMemory) {
    db.exec('PRAGMA journal_mode = WAL;');
    db.exec('PRAGMA synchronous = NORMAL;');
    db.exec('PRAGMA auto_vacuum = INCREMENTAL;');
  }
  db.exec('PRAGMA busy_timeout = 5000;');
  db.exec('PRAGMA foreign_keys = ON;');

  // --- Détection & sauvegarde automatique avant migration v1 -> v2+ ---
  const isLegacyV1 =
    existedBefore && hasTable(db, 'current_state') && hasTable(db, 'history') && !hasTable(db, 'schema_meta');

  if (isLegacyV1) {
    const backupPath = `${dbPath}.v1.bak`;
    if (!fs.existsSync(backupPath)) {
      try {
        fs.copyFileSync(dbPath, backupPath);
        logger.info(`[DB] Base v1 détectée — sauvegarde de sécurité créée : ${backupPath}`);
      } catch (err) {
        logger.warn(`[DB] Impossible de créer la sauvegarde v1 (${err.message}), poursuite prudente.`);
      }
    }
  }

  // --- Tables principales (100% compatible avec le schéma v1 existant) ---
  db.exec(`
    CREATE TABLE IF NOT EXISTS schema_meta (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    ) STRICT;

    CREATE TABLE IF NOT EXISTS current_state (
      device_ref TEXT PRIMARY KEY,
      status TEXT NOT NULL,
      raw_json TEXT NOT NULL,
      updated_at TEXT NOT NULL
    ) STRICT;

    CREATE TABLE IF NOT EXISTS history (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      device_ref TEXT NOT NULL,
      status TEXT NOT NULL,
      detected_at TEXT NOT NULL,
      event_time TEXT,
      raw_json TEXT NOT NULL
    ) STRICT;

    CREATE TABLE IF NOT EXISTS devices (
      ref TEXT PRIMARY KEY,
      otis_id INTEGER,
      label TEXT NOT NULL,
      type_override TEXT NOT NULL DEFAULT 'auto',
      detected_type TEXT,
      building TEXT,
      unit_position TEXT,
      notify_discord INTEGER NOT NULL DEFAULT 1,
      notify_ntfy INTEGER NOT NULL DEFAULT 0,
      notify_sms INTEGER NOT NULL DEFAULT 0,
      notify_webhook INTEGER NOT NULL DEFAULT 0,
      ntfy_topic TEXT,
      webhook_url TEXT,
      webhook_secret TEXT,
      sms_targets TEXT,
      discord_channel_id TEXT,
      active_days TEXT NOT NULL DEFAULT 'all',
      notify_mode TEXT NOT NULL DEFAULT 'all',
      check_interval_minutes INTEGER,
      paused INTEGER NOT NULL DEFAULT 0,
      consecutive_errors INTEGER NOT NULL DEFAULT 0,
      last_error TEXT,
      last_checked_at TEXT,
      last_reminder_at TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    ) STRICT;

    CREATE INDEX IF NOT EXISTS idx_history_device_time ON history(device_ref, detected_at);
  `);

  // --- Migrations incrémentales de colonnes (non destructives) ---
  const stateCols = getColumnNames(db, 'current_state');
  if (!stateCols.has('incident_started_at')) {
    db.exec('ALTER TABLE current_state ADD COLUMN incident_started_at TEXT;');
  }
  if (!stateCols.has('state_since')) {
    db.exec('ALTER TABLE current_state ADD COLUMN state_since TEXT;');
  }

  const historyCols = getColumnNames(db, 'history');
  if (!historyCols.has('event_type')) {
    db.exec("ALTER TABLE history ADD COLUMN event_type TEXT NOT NULL DEFAULT 'status_change';");
  }

  const deviceCols = getColumnNames(db, 'devices');
  const deviceMigrations = [
    ['webhook_url', 'ALTER TABLE devices ADD COLUMN webhook_url TEXT;'],
    ['webhook_secret', 'ALTER TABLE devices ADD COLUMN webhook_secret TEXT;'],
    ['sms_targets', 'ALTER TABLE devices ADD COLUMN sms_targets TEXT;'],
    ['discord_channel_id', 'ALTER TABLE devices ADD COLUMN discord_channel_id TEXT;'],
    ['active_days', "ALTER TABLE devices ADD COLUMN active_days TEXT NOT NULL DEFAULT 'all';"],
    ['notify_mode', "ALTER TABLE devices ADD COLUMN notify_mode TEXT NOT NULL DEFAULT 'all';"],
    ['last_reminder_at', 'ALTER TABLE devices ADD COLUMN last_reminder_at TEXT;'],
  ];
  for (const [col, sql] of deviceMigrations) {
    if (!deviceCols.has(col)) db.exec(sql);
  }

  // --- Auto-migration des appareils & dates d'incident depuis une base v1 ---
  const existingDeviceCount = db.prepare('SELECT COUNT(*) AS n FROM devices').get().n;
  if (existingDeviceCount === 0) {
    const legacyRefs = db
      .prepare(
        `SELECT device_ref FROM current_state
         UNION
         SELECT DISTINCT device_ref FROM history`
      )
      .all()
      .map((r) => r.device_ref);

    if (legacyRefs.length > 0) {
      const now = new Date().toISOString();
      const insertDevice = db.prepare(`
        INSERT OR IGNORE INTO devices
          (ref, otis_id, label, type_override, detected_type, building, unit_position,
           notify_discord, notify_ntfy, notify_sms, notify_webhook, created_at, updated_at)
        VALUES (?, ?, ?, 'auto', ?, ?, ?, 1, 0, 0, 0, ?, ?)
      `);

      for (const ref of legacyRefs) {
        const cur = db.prepare('SELECT * FROM current_state WHERE device_ref = ?').get(ref);
        const raw = cur ? safeJsonParse(cur.raw_json) : {};
        const detectedType = raw.type || null;
        const building = raw.building || null;
        const unitPosition = raw.unitPosition || null;
        const otisId = typeof raw.id === 'number' ? raw.id : null;
        const defaultLabel = detectedType ? `${detectedType} ${ref}` : `Appareil ${ref}`;
        insertDevice.run(ref, otisId, defaultLabel, detectedType, building, unitPosition, now, now);
      }

      logger.info(`[DB] Migration v1 -> v2 : ${legacyRefs.length} appareil(s) importé(s) automatiquement sans perte d'historique.`);
    }
  }

  // Rétro-remplissage de incident_started_at et state_since sur les lignes migrées
  const unbackfilled = db
    .prepare('SELECT device_ref, status, updated_at FROM current_state WHERE state_since IS NULL')
    .all();
  for (const row of unbackfilled) {
    const histRows = db
      .prepare('SELECT status, detected_at FROM history WHERE device_ref = ? ORDER BY detected_at DESC, id DESC LIMIT 100')
      .all(row.device_ref);

    let stateSince = row.updated_at;
    let incidentStartedAt = null;
    const isDown = statusMeta(row.status).category === 'down';

    for (const h of histRows) {
      if (h.status === row.status) stateSince = h.detected_at;
      else break;
    }
    if (isDown) {
      incidentStartedAt = stateSince;
      for (const h of histRows) {
        if (statusMeta(h.status).category === 'down') incidentStartedAt = h.detected_at;
        else break;
      }
    }

    db.prepare('UPDATE current_state SET state_since = ?, incident_started_at = ? WHERE device_ref = ?').run(
      stateSince,
      incidentStartedAt,
      row.device_ref
    );
  }

  db.prepare("INSERT OR REPLACE INTO schema_meta (key, value) VALUES ('version', ?)").run(
    String(CURRENT_SCHEMA_VERSION)
  );

  // --- Prepared statements ---
  const stmtUpsertState = db.prepare(`
    INSERT INTO current_state (device_ref, status, raw_json, updated_at, incident_started_at, state_since)
    VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(device_ref) DO UPDATE SET
      status = excluded.status,
      raw_json = excluded.raw_json,
      updated_at = excluded.updated_at,
      incident_started_at = excluded.incident_started_at,
      state_since = excluded.state_since
  `);

  const stmtInsertHistory = db.prepare(`
    INSERT INTO history (device_ref, status, detected_at, event_time, raw_json, event_type)
    VALUES (?, ?, ?, ?, ?, ?)
  `);

  const stmtSelectState = db.prepare('SELECT * FROM current_state WHERE device_ref = ?');
  const stmtSelectAllStates = db.prepare('SELECT * FROM current_state');
  const stmtSelectHistory = db.prepare(
    "SELECT * FROM history WHERE device_ref = ? AND event_type = 'status_change' ORDER BY detected_at ASC, id ASC"
  );
  const stmtSelectHistorySince = db.prepare(
    "SELECT * FROM history WHERE device_ref = ? AND event_type = 'status_change' AND detected_at >= ? ORDER BY detected_at ASC, id ASC"
  );
  const stmtLastRowBefore = db.prepare(
    "SELECT * FROM history WHERE device_ref = ? AND event_type = 'status_change' AND detected_at < ? ORDER BY detected_at DESC, id DESC LIMIT 1"
  );
  const stmtRecentHistory = db.prepare(
    'SELECT * FROM history WHERE device_ref = ? ORDER BY detected_at DESC, id DESC LIMIT ?'
  );

  function getMeta(key) {
    const row = db.prepare('SELECT value FROM schema_meta WHERE key = ?').get(key);
    return row ? row.value : null;
  }

  function setMeta(key, value) {
    db.prepare('INSERT OR REPLACE INTO schema_meta (key, value) VALUES (?, ?)').run(key, String(value));
  }

  function normalizeDeviceRow(row) {
    if (!row) return null;
    return {
      ...row,
      notifyDiscord: Boolean(row.notify_discord),
      notifyNtfy: Boolean(row.notify_ntfy),
      notifySms: Boolean(row.notify_sms),
      notifyWebhook: Boolean(row.notify_webhook),
      paused: Boolean(row.paused),
      activeDays: row.active_days || 'all',
      notifyMode: row.notify_mode || 'all',
    };
  }

  function listDevices({ includePaused = true } = {}) {
    const sql = includePaused
      ? 'SELECT * FROM devices ORDER BY created_at ASC, ref ASC'
      : 'SELECT * FROM devices WHERE paused = 0 ORDER BY created_at ASC, ref ASC';
    return db.prepare(sql).all().map(normalizeDeviceRow);
  }

  function getDevice(ref) {
    const row = db.prepare('SELECT * FROM devices WHERE UPPER(ref) = UPPER(?)').get(String(ref || '').trim());
    return normalizeDeviceRow(row);
  }

  function normalizeSmsTargets(val) {
    if (val === undefined) return undefined;
    if (val === null || val === '') return null;
    if (Array.isArray(val)) {
      const joined = val.map((s) => String(s).trim().toLowerCase()).filter(Boolean).join(',');
      return joined || null;
    }
    const clean = String(val)
      .split(',')
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean)
      .join(',');
    return clean || null;
  }

  function upsertDevice(device) {
    const now = new Date().toISOString();
    const ref = String(device.ref).trim().toUpperCase();
    const existing = getDevice(ref);

    const smsTargetsNorm = normalizeSmsTargets(
      device.smsTargets !== undefined ? device.smsTargets : device.sms_targets
    );

    if (existing) {
      db.prepare(`
        UPDATE devices SET
          otis_id = ?,
          label = ?,
          type_override = ?,
          detected_type = ?,
          building = ?,
          unit_position = ?,
          notify_discord = ?,
          notify_ntfy = ?,
          notify_sms = ?,
          notify_webhook = ?,
          ntfy_topic = ?,
          webhook_url = ?,
          webhook_secret = ?,
          sms_targets = ?,
          discord_channel_id = ?,
          active_days = ?,
          notify_mode = ?,
          check_interval_minutes = ?,
          paused = ?,
          updated_at = ?
        WHERE ref = ?
      `).run(
        device.otisId !== undefined ? device.otisId : existing.otis_id,
        device.label ?? existing.label,
        device.type ?? device.type_override ?? existing.type_override,
        device.detectedType ?? device.detected_type ?? existing.detected_type,
        device.building ?? existing.building,
        device.unitPosition ?? device.unit_position ?? existing.unit_position,
        device.notifyDiscord !== undefined ? (device.notifyDiscord ? 1 : 0) : (existing.notify_discord ? 1 : 0),
        device.notifyNtfy !== undefined ? (device.notifyNtfy ? 1 : 0) : (existing.notify_ntfy ? 1 : 0),
        device.notifySms !== undefined ? (device.notifySms ? 1 : 0) : (existing.notify_sms ? 1 : 0),
        device.notifyWebhook !== undefined ? (device.notifyWebhook ? 1 : 0) : (existing.notify_webhook ? 1 : 0),
        device.ntfyTopic !== undefined ? device.ntfyTopic : existing.ntfy_topic,
        device.webhookUrl !== undefined ? device.webhookUrl : existing.webhook_url,
        device.webhookSecret !== undefined ? device.webhookSecret : existing.webhook_secret,
        smsTargetsNorm !== undefined ? smsTargetsNorm : existing.sms_targets,
        device.discordChannelId !== undefined ? device.discordChannelId : existing.discord_channel_id,
        device.activeDays ?? device.active_days ?? existing.active_days ?? 'all',
        device.notifyMode ?? device.notify_mode ?? existing.notify_mode ?? 'all',
        device.checkIntervalMinutes !== undefined ? device.checkIntervalMinutes : existing.check_interval_minutes,
        device.paused !== undefined ? (device.paused ? 1 : 0) : (existing.paused ? 1 : 0),
        now,
        existing.ref
      );
      return getDevice(existing.ref);
    }

    // Si une webhookUrl dédiée est fournie à la création sans préciser notifyWebhook, on l'active auto
    const webhookUrl = device.webhookUrl ?? device.webhook_url ?? null;
    const notifyWebhook =
      device.notifyWebhook !== undefined ? Boolean(device.notifyWebhook) : Boolean(webhookUrl);

    db.prepare(`
      INSERT INTO devices
        (ref, otis_id, label, type_override, detected_type, building, unit_position,
         notify_discord, notify_ntfy, notify_sms, notify_webhook, ntfy_topic,
         webhook_url, webhook_secret, sms_targets, discord_channel_id,
         active_days, notify_mode, check_interval_minutes, paused, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      ref,
      device.otisId ?? null,
      device.label || `Appareil ${ref}`,
      device.type || device.type_override || 'auto',
      device.detectedType || device.detected_type || null,
      device.building || null,
      device.unitPosition || device.unit_position || null,
      device.notifyDiscord === false ? 0 : 1,
      device.notifyNtfy ? 1 : 0,
      device.notifySms ? 1 : 0,
      notifyWebhook ? 1 : 0,
      device.ntfyTopic || null,
      webhookUrl,
      device.webhookSecret ?? device.webhook_secret ?? null,
      smsTargetsNorm ?? null,
      device.discordChannelId ?? device.discord_channel_id ?? null,
      device.activeDays || device.active_days || 'all',
      device.notifyMode || device.notify_mode || 'all',
      device.checkIntervalMinutes ?? null,
      device.paused ? 1 : 0,
      now,
      now
    );
    return getDevice(ref);
  }

  function syncSeedDevices(seedList = []) {
    if (!Array.isArray(seedList) || seedList.length === 0) return 0;
    const alreadySeeded = getMeta('initial_seed_applied') === '1';
    let synced = 0;

    for (const item of seedList) {
      if (!item || !item.ref) continue;
      const existing = getDevice(item.ref);

      // Après le premier import initial, on n'écrase JAMAIS un appareil déjà présent
      // en base (pour préserver toutes les modifications faites via /appareil modifier).
      if (existing && alreadySeeded) continue;

      const webhookUrl = item.webhookUrl ?? existing?.webhook_url ?? null;
      upsertDevice({
        ref: item.ref,
        otisId: item.otisId ?? existing?.otis_id ?? null,
        label: item.label || existing?.label || `Appareil ${item.ref}`,
        type: item.type || existing?.type_override || 'auto',
        notifyDiscord: item.notifyDiscord ?? item.discord ?? existing?.notifyDiscord ?? true,
        notifyNtfy: item.notifyNtfy ?? item.ntfy ?? existing?.notifyNtfy ?? false,
        notifySms: item.notifySms ?? item.sms ?? existing?.notifySms ?? false,
        notifyWebhook: item.notifyWebhook ?? item.webhook ?? (webhookUrl ? true : existing?.notifyWebhook ?? false),
        ntfyTopic: item.ntfyTopic ?? existing?.ntfy_topic ?? null,
        webhookUrl,
        webhookSecret: item.webhookSecret ?? existing?.webhook_secret ?? null,
        smsTargets: item.smsTargets !== undefined ? item.smsTargets : existing?.sms_targets ?? null,
        discordChannelId: item.discordChannelId ?? existing?.discord_channel_id ?? null,
        activeDays: item.activeDays ?? existing?.active_days ?? 'all',
        notifyMode: item.notifyMode ?? existing?.notify_mode ?? 'all',
        checkIntervalMinutes: item.checkIntervalMinutes ?? existing?.check_interval_minutes ?? null,
        paused: item.paused ?? existing?.paused ?? false,
      });
      synced++;
    }

    if (!alreadySeeded) {
      setMeta('initial_seed_applied', '1');
    }
    return synced;
  }

  function removeDevice(ref, { deleteHistory = false } = {}) {
    const dev = getDevice(ref);
    if (!dev) return false;
    db.prepare('DELETE FROM devices WHERE ref = ?').run(dev.ref);
    if (deleteHistory) {
      db.prepare('DELETE FROM current_state WHERE device_ref = ?').run(dev.ref);
      db.prepare('DELETE FROM history WHERE device_ref = ?').run(dev.ref);
    }
    return true;
  }

  function updateDeviceApiMetadata(ref, apiData) {
    if (!apiData) return;
    const now = new Date().toISOString();
    db.prepare(`
      UPDATE devices SET
        otis_id = COALESCE(otis_id, ?),
        detected_type = COALESCE(?, detected_type),
        building = COALESCE(?, building),
        unit_position = COALESCE(?, unit_position),
        consecutive_errors = 0,
        last_error = NULL,
        last_checked_at = ?,
        updated_at = ?
      WHERE UPPER(ref) = UPPER(?)
    `).run(
      typeof apiData.id === 'number' ? apiData.id : null,
      apiData.type || null,
      apiData.building || null,
      apiData.unitPosition || null,
      now,
      now,
      ref
    );
  }

  function recordDeviceCheckError(ref, errorMessage) {
    const now = new Date().toISOString();
    db.prepare(`
      UPDATE devices SET
        consecutive_errors = consecutive_errors + 1,
        last_error = ?,
        last_checked_at = ?,
        updated_at = ?
      WHERE UPPER(ref) = UPPER(?)
    `).run(String(errorMessage || 'Erreur inconnue').slice(0, 300), now, now, ref);
  }

  function markReminderSent(ref, nowIso = new Date().toISOString()) {
    db.prepare('UPDATE devices SET last_reminder_at = ? WHERE UPPER(ref) = UPPER(?)').run(nowIso, ref);
  }

  function clearReminder(ref) {
    db.prepare('UPDATE devices SET last_reminder_at = NULL WHERE UPPER(ref) = UPPER(?)').run(ref);
  }

  function getCurrentState(ref) {
    const row = stmtSelectState.get(ref);
    if (!row) return null;
    return { ...row, raw: safeJsonParse(row.raw_json) };
  }

  function getAllCurrentStates() {
    const map = new Map();
    for (const row of stmtSelectAllStates.all()) {
      map.set(row.device_ref, { ...row, raw: safeJsonParse(row.raw_json) });
    }
    return map;
  }

  function saveState(
    ref,
    rawData,
    {
      effectiveStatus = resolveEffectiveStatus(rawData),
      eventTime = null,
      recordHistory = true,
      eventType = 'status_change',
      incidentStartedAt = null,
      stateSince = null,
      nowIso = new Date().toISOString(),
    } = {}
  ) {
    const compactState = compactApiData(rawData, { omitStaticMeta: false });
    const stateJson = JSON.stringify(compactState);

    stmtUpsertState.run(ref, effectiveStatus, stateJson, nowIso, incidentStartedAt, stateSince || nowIso);

    if (statusMeta(effectiveStatus).category === 'up') {
      clearReminder(ref);
    }

    if (recordHistory) {
      const compactHist = compactApiData(rawData, { omitStaticMeta: true });
      stmtInsertHistory.run(ref, effectiveStatus, nowIso, eventTime || null, JSON.stringify(compactHist), eventType);
      logger.info(`[DB] ${ref}: événement "${eventType}" enregistré (${effectiveStatus})`);
    }
  }

  function saveCurrentStateAndHistory(ref, status, rawData, eventTime) {
    const nowIso = new Date().toISOString();
    const isDown = statusMeta(status).category === 'down';
    saveState(ref, rawData, {
      effectiveStatus: status,
      eventTime,
      recordHistory: true,
      eventType: 'status_change',
      incidentStartedAt: isDown ? nowIso : null,
      stateSince: nowIso,
      nowIso,
    });
  }

  function getHistory(ref) {
    return stmtSelectHistory.all(ref).map((r) => ({ ...r, raw: safeJsonParse(r.raw_json) }));
  }

  function getHistorySinceWithContext(ref, sinceIso) {
    const rows = stmtSelectHistorySince.all(ref, sinceIso).map((r) => ({ ...r, raw: safeJsonParse(r.raw_json) }));
    const before = stmtLastRowBefore.get(ref, sinceIso);
    if (before) {
      const contextRow = { ...before, raw: safeJsonParse(before.raw_json), detected_at: sinceIso };
      return [contextRow, ...rows];
    }
    return rows;
  }

  function getRecentHistory(ref, limit = 10) {
    return stmtRecentHistory.all(ref, limit).map((r) => ({ ...r, raw: safeJsonParse(r.raw_json) }));
  }

  function runMaintenance({ historyRetentionDays = config.historyRetentionDays } = {}) {
    let deleted = 0;
    if (historyRetentionDays > 0) {
      const cutoffIso = new Date(Date.now() - historyRetentionDays * 24 * 60 * 60 * 1000).toISOString();
      const refs = db.prepare('SELECT DISTINCT device_ref FROM history').all().map((r) => r.device_ref);

      const delStmt = db.prepare('DELETE FROM history WHERE device_ref = ? AND detected_at < ? AND id != ?');
      const delAllBeforeStmt = db.prepare('DELETE FROM history WHERE device_ref = ? AND detected_at < ?');

      for (const ref of refs) {
        const keepRow = stmtLastRowBefore.get(ref, cutoffIso);
        const res = keepRow
          ? delStmt.run(ref, cutoffIso, keepRow.id)
          : delAllBeforeStmt.run(ref, cutoffIso);
        deleted += Number(res.changes || 0);
      }
    }

    if (!isMemory) {
      try {
        db.exec('PRAGMA incremental_vacuum(200);');
        db.exec('PRAGMA wal_checkpoint(TRUNCATE);');
      } catch {
        // Non bloquant
      }
    }

    if (deleted > 0) {
      logger.info(`[DB] Maintenance : ${deleted} ancienne(s) ligne(s) d'historique purgée(s) (> ${historyRetentionDays}j).`);
    }
    return { deleted };
  }

  function getDbStats() {
    let fileBytes = 0;
    if (!isMemory && fs.existsSync(dbPath)) {
      fileBytes = fs.statSync(dbPath).size;
      for (const suffix of ['-wal', '-shm']) {
        if (fs.existsSync(dbPath + suffix)) {
          fileBytes += fs.statSync(dbPath + suffix).size;
        }
      }
    }
    const historyRows = db.prepare('SELECT COUNT(*) AS n FROM history').get().n;
    const devicesCount = db.prepare('SELECT COUNT(*) AS n FROM devices').get().n;
    const statesCount = db.prepare('SELECT COUNT(*) AS n FROM current_state').get().n;
    return { fileBytes, historyRows, devicesCount, statesCount };
  }

  function close() {
    try {
      db.close();
    } catch {
      // Déjà fermé
    }
  }

  return {
    db,
    getMeta,
    setMeta,
    listDevices,
    getDevice,
    upsertDevice,
    syncSeedDevices,
    removeDevice,
    updateDeviceApiMetadata,
    recordDeviceCheckError,
    markReminderSent,
    clearReminder,
    getCurrentState,
    getAllCurrentStates,
    saveState,
    saveCurrentStateAndHistory,
    getHistory,
    getHistorySinceWithContext,
    getRecentHistory,
    runMaintenance,
    getDbStats,
    close,
  };
}

let defaultStore = null;

export function getStore() {
  if (!defaultStore) {
    defaultStore = createDatabase(config.dbPath);
  }
  return defaultStore;
}
