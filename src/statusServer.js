import http from 'node:http';
import { config } from './config.js';
import { formatDeviceDisplayName, statusMeta } from './devices.js';
import { computeUptimeStats } from './stats.js';
import { logger } from './logger.js';

function escapeXml(str) {
  return String(str).replace(/[<>&'"]/g, (c) =>
    ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', "'": '&apos;', '"': '&quot;' }[c])
  );
}

function colorHex(colorInt) {
  return '#' + colorInt.toString(16).padStart(6, '0');
}

/**
 * Génère un badge SVG compact (style shields.io) pour intégrer l'état d'un appareil
 * sur un dashboard personnel, une page de statut ou Home Assistant.
 */
export function renderStatusBadgeSvg(leftText, rightText, rightColorHex) {
  const leftW = Math.max(54, leftText.length * 6.8 + 16);
  const rightW = Math.max(64, rightText.length * 6.8 + 16);
  const totalW = Math.round(leftW + rightW);

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${totalW}" height="20" role="img" aria-label="${escapeXml(leftText)}: ${escapeXml(rightText)}">
  <clipPath id="r"><rect width="${totalW}" height="20" rx="3" fill="#fff"/></clipPath>
  <g clip-path="url(#r)">
    <rect width="${Math.round(leftW)}" height="20" fill="#2b2d31"/>
    <rect x="${Math.round(leftW)}" width="${Math.round(rightW)}" height="20" fill="${rightColorHex}"/>
  </g>
  <g fill="#fff" text-anchor="middle" font-family="DejaVu Sans,Verdana,Geneva,sans-serif" font-size="11">
    <text x="${Math.round(leftW / 2)}" y="14">${escapeXml(leftText)}</text>
    <text x="${Math.round(leftW + rightW / 2)}" y="14" font-weight="700">${escapeXml(rightText)}</text>
  </g>
</svg>`;
}

function isAuthorized(req, urlObj, token) {
  if (!token) return true;
  const auth = req.headers.authorization || '';
  if (auth === `Bearer ${token}`) return true;
  if (urlObj.searchParams.get('token') === token) return true;
  return false;
}

/**
 * Mini serveur HTTP optionnel (0 dépendance, activé uniquement si STATUS_API_PORT > 0) :
 *  - GET /health           -> Healthcheck JSON (Uptime Kuma / Dokploy)
 *  - GET /api/status       -> État JSON de tous les appareils (protégé si STATUS_API_TOKEN défini)
 *  - GET /api/status/:ref  -> État JSON d'un appareil précis
 *  - GET /badge/:ref.svg   -> Badge SVG dynamique temps réel
 */
export function createStatusServer({ store, scheduler, cfg = config } = {}) {
  let server = null;

  function serializeDevice(dev, state) {
    const { kind, label, ref } = formatDeviceDisplayName(dev, state?.raw);
    const meta = statusMeta(state?.status || 'UNKNOWN');
    const since30d = new Date(Date.now() - cfg.historyWindowDays * 24 * 60 * 60 * 1000);
    const stats = computeUptimeStats(ref, since30d, { store });

    return {
      ref,
      label,
      kind: kind.key,
      kindLabel: kind.label,
      building: dev.building || state?.raw?.building || null,
      unitPosition: dev.unit_position || state?.raw?.unitPosition || null,
      paused: dev.paused,
      status: state?.status || 'UNKNOWN',
      statusLabel: meta.label,
      category: meta.category,
      updatedAt: state?.updated_at || null,
      stateSince: state?.state_since || null,
      incidentStartedAt: state?.incident_started_at || null,
      uptime30dPercent: stats?.uptimePercent !== null && stats?.uptimePercent !== undefined ? Number(stats.uptimePercent.toFixed(2)) : null,
      incidents30d: stats?.incidentsCount ?? 0,
      details: state?.raw || {},
    };
  }

  function handleRequest(req, res) {
    const urlObj = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
    const pathname = urlObj.pathname.replace(/\/+$/, '') || '/';

    if (req.method !== 'GET') {
      res.writeHead(405, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Method Not Allowed' }));
      return;
    }

    if (pathname === '/health') {
      const sched = scheduler?.getStatus?.() || { uptimeMs: 0 };
      const devices = store.listDevices();
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-cache' });
      res.end(
        JSON.stringify({
          ok: true,
          service: 'eotis-watch',
          version: '2.0.0',
          uptimeSeconds: Math.floor((sched.uptimeMs || 0) / 1000),
          devicesCount: devices.length,
        })
      );
      return;
    }

    // Badge SVG : /badge/<REF>.svg
    const badgeMatch = pathname.match(/^\/badge\/([^/]+)\.svg$/i);
    if (badgeMatch) {
      const ref = decodeURIComponent(badgeMatch[1]).toUpperCase();
      const dev = store.getDevice(ref);
      const state = store.getCurrentState(ref);
      if (!dev && !state) {
        const svg = renderStatusBadgeSvg(ref, 'Inconnu', '#747f8d');
        res.writeHead(404, { 'Content-Type': 'image/svg+xml; charset=utf-8', 'Cache-Control': 'no-cache' });
        res.end(svg);
        return;
      }
      const { label } = formatDeviceDisplayName(dev, state?.raw);
      const meta = statusMeta(state?.status || 'UNKNOWN');
      const svg = renderStatusBadgeSvg(label, meta.shortLabel, colorHex(meta.color));
      res.writeHead(200, { 'Content-Type': 'image/svg+xml; charset=utf-8', 'Cache-Control': 'no-cache, max-age=60' });
      res.end(svg);
      return;
    }

    // API JSON : /api/status et /api/status/:ref
    if (pathname === '/api/status' || pathname.startsWith('/api/status/')) {
      if (!isAuthorized(req, urlObj, cfg.statusApiToken)) {
        res.writeHead(401, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ error: 'Unauthorized' }));
        return;
      }

      if (pathname === '/api/status') {
        const devices = store.listDevices();
        const states = store.getAllCurrentStates();
        const items = devices.map((d) => serializeDevice(d, states.get(d.ref)));
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-cache' });
        res.end(JSON.stringify({ generatedAt: new Date().toISOString(), count: items.length, devices: items }));
        return;
      }

      const ref = decodeURIComponent(pathname.slice('/api/status/'.length)).toUpperCase();
      const dev = store.getDevice(ref);
      if (!dev) {
        res.writeHead(404, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ error: `Appareil ${ref} introuvable` }));
        return;
      }
      const state = store.getCurrentState(dev.ref);
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-cache' });
      res.end(JSON.stringify(serializeDevice(dev, state)));
      return;
    }

    res.writeHead(404, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ error: 'Not Found', endpoints: ['/health', '/api/status', '/badge/:ref.svg'] }));
  }

  function start() {
    if (!cfg.statusApiPort || cfg.statusApiPort <= 0) return null;
    server = http.createServer(handleRequest);
    server.listen(cfg.statusApiPort, cfg.statusApiHost, () => {
      logger.info(`[HTTP] Mini API statut & badges active sur http://${cfg.statusApiHost}:${cfg.statusApiPort}`);
    });
    server.on('error', (err) => {
      logger.error('[HTTP] Erreur serveur statut :', err.message);
    });
    return server;
  }

  function stop() {
    if (!server) return;
    try {
      server.close();
      logger.info('[HTTP] Mini API statut arrêtée.');
    } catch {
      // Ignorer
    }
    server = null;
  }

  return { start, stop, handleRequest };
}
