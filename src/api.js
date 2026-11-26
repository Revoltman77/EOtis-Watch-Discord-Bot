import https from 'node:https';
import http from 'node:http';
import zlib from 'node:zlib';
import { config } from './config.js';
import { logger } from './logger.js';

/**
 * Client HTTP natif ultra-léger (zéro dépendance externe) :
 *  - Keep-Alive persistant : réutilise le même socket TLS pour tous les appareils d'un cycle
 *  - Compression native gzip / deflate / br
 *  - Retries avec backoff exponentiel sur erreurs transitoires (réseau, 429, 5xx)
 *  - Télémétrie intégrée (requêtes, octets réseau, succès/erreurs) pour /sante
 */

const BROWSER_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

let sharedHttpsAgent = null;
let sharedHttpAgent = null;

function getAgent(isHttps) {
  if (isHttps) {
    if (!sharedHttpsAgent) {
      sharedHttpsAgent = new https.Agent({
        keepAlive: true,
        keepAliveMsecs: 30_000,
        maxSockets: 4,
        rejectUnauthorized: !config.eotisInsecureTls,
      });
    }
    return sharedHttpsAgent;
  }
  if (!sharedHttpAgent) {
    sharedHttpAgent = new http.Agent({
      keepAlive: true,
      keepAliveMsecs: 30_000,
      maxSockets: 4,
    });
  }
  return sharedHttpAgent;
}

export function closeHttpAgents() {
  if (sharedHttpsAgent) {
    sharedHttpsAgent.destroy();
    sharedHttpsAgent = null;
  }
  if (sharedHttpAgent) {
    sharedHttpAgent.destroy();
    sharedHttpAgent = null;
  }
}

export const apiMetrics = {
  requests: 0,
  successes: 0,
  failures: 0,
  retries: 0,
  cacheHits: 0,
  wireBytesReceived: 0,
  uncompressedBytesReceived: 0,
  lastSuccessAt: null,
  lastErrorAt: null,
  lastErrorMessage: null,
};

function decompressBuffer(buffer, encoding) {
  if (!encoding) return buffer;
  const enc = String(encoding).toLowerCase();
  if (enc.includes('br')) return zlib.brotliDecompressSync(buffer);
  if (enc.includes('gzip')) return zlib.gunzipSync(buffer);
  if (enc.includes('deflate')) return zlib.inflateSync(buffer);
  return buffer;
}

/**
 * Effectue une requête HTTP(S) native avec keep-alive, timeout et décompression.
 */
export function httpRequest(urlStr, { method = 'GET', headers = {}, body = null, timeoutMs = config.apiTimeoutMs, useSharedAgent = true } = {}) {
  return new Promise((resolve, reject) => {
    const url = new URL(urlStr);
    const isHttps = url.protocol === 'https:';
    const transport = isHttps ? https : http;

    const reqHeaders = {
      'User-Agent': BROWSER_UA,
      'Accept-Encoding': 'gzip, deflate, br',
      ...headers,
    };

    let bodyBuf = null;
    if (body !== null && body !== undefined) {
      bodyBuf = Buffer.isBuffer(body) ? body : Buffer.from(String(body), 'utf-8');
      if (!reqHeaders['Content-Length']) {
        reqHeaders['Content-Length'] = String(bodyBuf.length);
      }
    }

    const req = transport.request(
      {
        hostname: url.hostname,
        port: url.port || (isHttps ? 443 : 80),
        path: url.pathname + url.search,
        method,
        headers: reqHeaders,
        agent: useSharedAgent ? getAgent(isHttps) : undefined,
        timeout: timeoutMs,
      },
      (res) => {
        const chunks = [];
        res.on('data', (chunk) => chunks.push(chunk));
        res.on('end', () => {
          const rawBuf = Buffer.concat(chunks);
          let dataBuf = rawBuf;
          try {
            dataBuf = decompressBuffer(rawBuf, res.headers['content-encoding']);
          } catch (err) {
            reject(new Error(`Erreur décompression (${res.headers['content-encoding']}): ${err.message}`));
            return;
          }
          resolve({
            status: res.statusCode || 0,
            headers: res.headers,
            wireBytes: rawBuf.length,
            buffer: dataBuf,
          });
        });
      }
    );

    req.on('timeout', () => {
      req.destroy(new Error(`Timeout après ${timeoutMs}ms`));
    });
    req.on('error', reject);

    if (bodyBuf) req.write(bodyBuf);
    req.end();
  });
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

function isRetryableStatus(status) {
  return status === 408 || status === 429 || (status >= 500 && status <= 599);
}

/**
 * Récupère TOUS les appareils correspondant à une référence Otis
 * (l'API renvoie un tableau : habituellement 1 élément, parfois 2 en cas d'homonyme).
 */
export async function fetchDeviceCandidates(ref, { maxAttempts = 3, baseUrl = config.eotisBaseUrl } = {}) {
  const cleanRef = String(ref || '').trim();
  if (!cleanRef) throw new Error('Référence appareil vide');

  const url = `${baseUrl}/${encodeURIComponent(cleanRef)}`;
  let lastErr = null;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    apiMetrics.requests++;
    try {
      const res = await httpRequest(url, {
        headers: { Accept: 'application/json, text/plain, */*' },
      });

      apiMetrics.wireBytesReceived += res.wireBytes;
      apiMetrics.uncompressedBytesReceived += res.buffer.length;

      if (res.status === 404) {
        apiMetrics.failures++;
        apiMetrics.lastErrorAt = new Date().toISOString();
        apiMetrics.lastErrorMessage = `Référence inconnue (${cleanRef}, HTTP 404)`;
        const err = new Error(`Référence "${cleanRef}" non reconnue par E-Otis Line (HTTP 404)`);
        err.code = 'NOT_FOUND';
        err.status = 404;
        throw err;
      }

      if (res.status < 200 || res.status >= 300) {
        const err = new Error(`HTTP ${res.status} pour ${cleanRef}`);
        err.status = res.status;
        if (isRetryableStatus(res.status) && attempt < maxAttempts) {
          lastErr = err;
          apiMetrics.retries++;
          const delayMs = 800 * 2 ** (attempt - 1) + Math.floor(Math.random() * 400);
          logger.warn(`[API] ${cleanRef} HTTP ${res.status}, tentative ${attempt}/${maxAttempts} — nouvel essai dans ${delayMs}ms`);
          await sleep(delayMs);
          continue;
        }
        throw err;
      }

      const text = res.buffer.toString('utf-8');
      let parsed;
      try {
        parsed = JSON.parse(text);
      } catch {
        throw new Error(`Réponse non-JSON reçue pour ${cleanRef}`);
      }

      if (!Array.isArray(parsed)) {
        // Cas d'erreur API structurée (ex: code 1002 "too many results")
        if (parsed?.value === 1002) {
          const err = new Error(`Trop de résultats pour "${cleanRef}" — précise le numéro Otis complet.`);
          err.code = 'TOO_MANY_RESULTS';
          throw err;
        }
        throw new Error(`Format de réponse inattendu pour ${cleanRef}`);
      }

      apiMetrics.successes++;
      apiMetrics.lastSuccessAt = new Date().toISOString();
      return parsed;
    } catch (err) {
      if (err.code === 'NOT_FOUND' || err.code === 'TOO_MANY_RESULTS') {
        throw err;
      }
      lastErr = err;
      if (attempt < maxAttempts) {
        apiMetrics.retries++;
        const delayMs = 800 * 2 ** (attempt - 1) + Math.floor(Math.random() * 400);
        logger.warn(`[API] ${cleanRef} erreur (${err.message}), tentative ${attempt}/${maxAttempts} — nouvel essai dans ${delayMs}ms`);
        await sleep(delayMs);
        continue;
      }
    }
  }

  apiMetrics.failures++;
  apiMetrics.lastErrorAt = new Date().toISOString();
  apiMetrics.lastErrorMessage = lastErr?.message || 'Erreur inconnue';
  throw lastErr || new Error(`Échec API pour ${cleanRef}`);
}

/**
 * Récupère un appareil précis. Si plusieurs appareils partagent la même ref,
 * sélectionne celui dont `id === otisId`, sinon le premier (en loggant un avertissement).
 */
export async function fetchDeviceData(ref, { otisId = null, baseUrl = config.eotisBaseUrl } = {}) {
  const candidates = await fetchDeviceCandidates(ref, { baseUrl });
  if (candidates.length === 0) {
    logger.warn(`[API] Réponse vide pour ${ref}`);
    return null;
  }
  if (candidates.length === 1) return candidates[0];

  if (otisId !== null && otisId !== undefined) {
    const exact = candidates.find((c) => Number(c.id) === Number(otisId));
    if (exact) return exact;
  }
  logger.warn(
    `[API] ${ref} renvoie ${candidates.length} appareils (IDs: ${candidates.map((c) => c.id).join(', ')}). Sélection du premier — utilise otisId pour cibler précisément.`
  );
  return candidates[0];
}
