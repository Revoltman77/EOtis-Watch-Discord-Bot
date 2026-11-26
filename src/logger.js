import fs from 'node:fs';
import path from 'node:path';
import { config } from './config.js';

const LEVELS = { debug: 10, info: 20, warn: 30, error: 40 };

let lastPrunedDate = null;

function ensureLogDir() {
  if (!config.logToFile) return;
  try {
    fs.mkdirSync(config.logDir, { recursive: true });
  } catch {
    // Non bloquant
  }
}

function serialize(arg) {
  if (typeof arg === 'string') return arg;
  if (arg instanceof Error) return arg.stack || arg.message;
  try {
    return JSON.stringify(arg);
  } catch {
    return String(arg);
  }
}

/**
 * Supprime les fichiers YYYY-MM-DD.log plus anciens que `retentionDays`.
 */
export function pruneOldLogs(logDir = config.logDir, retentionDays = config.logRetentionDays) {
  if (!retentionDays || retentionDays <= 0) return 0;
  if (!fs.existsSync(logDir)) return 0;

  const cutoffMs = Date.now() - retentionDays * 24 * 60 * 60 * 1000;
  let removed = 0;

  try {
    for (const entry of fs.readdirSync(logDir)) {
      const match = entry.match(/^(\d{4}-\d{2}-\d{2})\.log$/);
      if (!match) continue;
      const fileDate = Date.parse(`${match[1]}T00:00:00Z`);
      if (!Number.isNaN(fileDate) && fileDate < cutoffMs) {
        fs.unlinkSync(path.join(logDir, entry));
        removed++;
      }
    }
  } catch {
    // Non bloquant
  }
  return removed;
}

function write(level, args) {
  const minLevel = LEVELS[config.logLevel] ?? LEVELS.info;
  if ((LEVELS[level] ?? LEVELS.info) < minLevel) return;

  const now = new Date();
  const iso = now.toISOString();
  const dateKey = iso.slice(0, 10);
  const line = `[${iso}] [${level.toUpperCase()}] ${args.map(serialize).join(' ')}`;

  if (level === 'error') console.error(line);
  else if (level === 'warn') console.warn(line);
  else console.log(line);

  if (!config.logToFile) return;

  try {
    if (lastPrunedDate !== dateKey) {
      ensureLogDir();
      lastPrunedDate = dateKey;
      pruneOldLogs();
    }
    fs.appendFileSync(path.join(config.logDir, `${dateKey}.log`), line + '\n');
  } catch (err) {
    console.error("Impossible d'écrire dans le fichier de log:", err.message);
  }
}

export const logger = {
  debug: (...args) => write('debug', args),
  info: (...args) => write('info', args),
  warn: (...args) => write('warn', args),
  error: (...args) => write('error', args),
  pruneOldLogs,
};
