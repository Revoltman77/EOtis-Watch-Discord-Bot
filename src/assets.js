import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import { config } from './config.js';
import { httpRequest } from './api.js';
import { resolveIconSpec } from './devices.js';
import { logger } from './logger.js';

/**
 * Gestionnaire de miniatures SVG -> PNG ultra-légères :
 *  - Supporte les 9 icônes officielles eotisline.fr (elevator / doors / escalator × 3 statuts)
 *  - Redimensionne en 128×128 PNG palette 8-bit compressé niveau 9 (~3-5 Ko au lieu de ~25 Ko)
 *  - Cache persistant sur disque (aucun re-téléchargement)
 *  - Respecte ECO_MODE=true (0 Ko uploadé sur Discord)
 */

function ensureCacheDir(cacheDir = config.cacheDir) {
  fs.mkdirSync(cacheDir, { recursive: true });
}

export async function getThumbnailPng(kind, status, { cfg = config } = {}) {
  if (cfg.ecoMode) return null;

  const spec = resolveIconSpec(kind, status);
  if (!spec) return null;

  ensureCacheDir(cfg.cacheDir);
  const filename = `${spec.key}.png`;
  const cachePath = path.join(cfg.cacheDir, filename);

  if (fs.existsSync(cachePath)) {
    return { path: cachePath, filename };
  }

  try {
    const res = await httpRequest(spec.url, { timeoutMs: 10_000 });
    if (res.status < 200 || res.status >= 300 || !res.buffer.length) {
      throw new Error(`HTTP ${res.status}`);
    }

    const pngBuffer = await sharp(res.buffer, { density: 200 })
      .resize(128, 128, { fit: 'contain', background: { r: 0, g: 0, b: 0, alpha: 0 } })
      .png({ palette: true, colours: 64, compressionLevel: 9, effort: 10 })
      .toBuffer();

    fs.writeFileSync(cachePath, pngBuffer);
    logger.info(`[Assets] Miniature mise en cache : ${filename} (${(pngBuffer.length / 1024).toFixed(1)} Ko)`);
    return { path: cachePath, filename };
  } catch (err) {
    logger.warn(`[Assets] Impossible de récupérer/convertir ${spec.key} : ${err.message}`);
    return null;
  }
}

export function getCacheStats(cacheDir = config.cacheDir) {
  if (!fs.existsSync(cacheDir)) return { files: 0, bytes: 0 };
  let files = 0;
  let bytes = 0;
  try {
    for (const entry of fs.readdirSync(cacheDir)) {
      const full = path.join(cacheDir, entry);
      const st = fs.statSync(full);
      if (st.isFile()) {
        files++;
        bytes += st.size;
      }
    }
  } catch {
    // Non bloquant
  }
  return { files, bytes };
}
