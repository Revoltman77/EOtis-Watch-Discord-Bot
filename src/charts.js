import sharp from 'sharp';
import { config } from './config.js';
import { statusMeta } from './devices.js';
import { formatShortDateFr } from './format.js';

/**
 * Générateur de graphiques de disponibilité dark-mode Discord (SVG -> PNG 8-bit ultra-léger).
 * Zéro dépendance Canvas/Chromium — binaires sharp précompilés (x64 & ARM64).
 */

const WIDTH = 920;
const MARGIN = 36;
const HEADER_HEIGHT = 68;
const ROW_HEIGHT = 96;
const TIMELINE_HEIGHT = 28;
const AXIS_HEIGHT = 28;
const FOOTER_HEIGHT = 44;
const FONT_FAMILY = 'DejaVu Sans, Liberation Sans, Noto Sans, Segoe UI, Arial, sans-serif';

function escapeXml(str) {
  return String(str).replace(/[<>&'"]/g, (c) =>
    ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', "'": '&apos;', '"': '&quot;' }[c])
  );
}

function colorHex(colorInt) {
  return '#' + colorInt.toString(16).padStart(6, '0');
}

function uptimeBadgeColor(pct) {
  if (pct === null || pct === undefined) return '#949ba4';
  if (pct >= 98) return '#3ba55d';
  if (pct >= 90) return '#e67e22';
  return '#ed4245';
}

/**
 * devicesData : [{ ref, label, kindLabel, currentStatus, stats }]
 */
export async function renderUptimeChart(devicesData, windowDays = config.historyWindowDays, { nowMs = Date.now() } = {}) {
  const windowStart = nowMs - windowDays * 24 * 60 * 60 * 1000;
  const barWidth = WIDTH - MARGIN * 2;
  const rowsCount = Math.max(1, devicesData.length);
  const height = HEADER_HEIGHT + rowsCount * ROW_HEIGHT + AXIS_HEIGHT + FOOTER_HEIGHT;

  // 5 jalons temporels pour l'axe X
  const ticks = [0, 0.25, 0.5, 0.75, 1];
  const gridTop = HEADER_HEIGHT - 8;
  const gridBottom = HEADER_HEIGHT + rowsCount * ROW_HEIGHT - 12;

  let gridSvg = '';
  let axisLabelsSvg = '';
  const axisY = gridBottom + 20;

  for (const ratio of ticks) {
    const x = MARGIN + ratio * barWidth;
    const tMs = windowStart + ratio * (nowMs - windowStart);
    const label = ratio === 1 ? "Aujourd'hui" : formatShortDateFr(tMs);
    const anchor = ratio === 0 ? 'start' : ratio === 1 ? 'end' : 'middle';
    if (ratio > 0 && ratio < 1) {
      gridSvg += `<line x1="${x.toFixed(1)}" y1="${gridTop}" x2="${x.toFixed(1)}" y2="${gridBottom}" stroke="#2f3136" stroke-width="1" stroke-dasharray="3,4"/>`;
    }
    axisLabelsSvg += `<text x="${x.toFixed(1)}" y="${axisY}" fill="#949ba4" font-size="12" font-family="${FONT_FAMILY}" text-anchor="${anchor}">${escapeXml(label)}</text>`;
  }

  let clipDefs = '';
  let rowsSvg = '';

  devicesData.forEach((d, idx) => {
    const rowTop = HEADER_HEIGHT + idx * ROW_HEIGHT;
    const labelY = rowTop + 18;
    const barY = rowTop + 32;
    const stats = d.stats;

    const statusObj = statusMeta(d.currentStatus || stats?.currentStatus || 'UNKNOWN');
    const pctText =
      stats && stats.uptimePercent !== null ? `${stats.uptimePercent.toFixed(1).replace('.', ',')}%` : 'N/A';
    const incCount = stats?.incidentsCount ?? 0;
    const incLabel = incCount === 0 ? '0 panne' : incCount === 1 ? '1 panne' : `${incCount} pannes`;
    const metaRight = stats && stats.uptimePercent !== null ? `${pctText}  ·  ${incLabel}` : 'Pas assez de données';

    // Pastille statut actuel + Nom + Badge type
    rowsSvg += `<circle cx="${MARGIN + 6}" cy="${labelY - 5}" r="5.5" fill="${colorHex(statusObj.color)}"/>`;
    rowsSvg += `<text x="${MARGIN + 20}" y="${labelY}" fill="#f2f3f5" font-size="16" font-family="${FONT_FAMILY}" font-weight="700">${escapeXml(d.label)}</text>`;

    if (d.kindLabel) {
      const subText = `${d.kindLabel} · ${d.ref}`;
      rowsSvg += `<text x="${MARGIN + 20}" y="${barY + TIMELINE_HEIGHT + 16}" fill="#80848e" font-size="11.5" font-family="${FONT_FAMILY}">${escapeXml(subText)}</text>`;
    }

    rowsSvg += `<text x="${WIDTH - MARGIN}" y="${labelY}" fill="${uptimeBadgeColor(stats?.uptimePercent)}" font-size="14.5" font-family="${FONT_FAMILY}" font-weight="700" text-anchor="end">${escapeXml(metaRight)}</text>`;

    // Barre de fond arrondie + clipPath pour des segments nets
    const clipId = `clip-bar-${idx}`;
    clipDefs += `<clipPath id="${clipId}"><rect x="${MARGIN}" y="${barY}" width="${barWidth}" height="${TIMELINE_HEIGHT}" rx="6" ry="6"/></clipPath>`;
    rowsSvg += `<rect x="${MARGIN}" y="${barY}" width="${barWidth}" height="${TIMELINE_HEIGHT}" rx="6" fill="#2b2d31"/>`;

    if (stats && stats.rows && stats.rows.length > 0) {
      let segs = '';
      const histRows = stats.rows;
      for (let i = 0; i < histRows.length; i++) {
        const segStartRaw = new Date(histRows[i].detected_at).getTime();
        const segEndRaw = i + 1 < histRows.length ? new Date(histRows[i + 1].detected_at).getTime() : nowMs;
        if (segEndRaw < windowStart) continue;
        const segStart = Math.max(segStartRaw, windowStart);
        const segEnd = Math.max(segEndRaw, segStart);
        const x1 = MARGIN + ((segStart - windowStart) / (nowMs - windowStart)) * barWidth;
        const x2 = MARGIN + ((segEnd - windowStart) / (nowMs - windowStart)) * barWidth;
        const meta = statusMeta(histRows[i].status);
        const segW = Math.max(1.5, x2 - x1);
        segs += `<rect x="${x1.toFixed(1)}" y="${barY}" width="${segW.toFixed(1)}" height="${TIMELINE_HEIGHT}" fill="${colorHex(meta.color)}"/>`;
      }
      rowsSvg += `<g clip-path="url(#${clipId})">${segs}</g>`;
    } else {
      rowsSvg += `<text x="${WIDTH / 2}" y="${barY + TIMELINE_HEIGHT / 2 + 4}" fill="#80848e" font-size="12.5" text-anchor="middle" font-family="${FONT_FAMILY}">Aucun historique sur la période</text>`;
    }
  });

  // Légende propre en bas
  const legendY = height - 18;
  const legendItems = [
    { x: MARGIN, color: colorHex(statusMeta('WORKING').color), label: 'En fonctionnement' },
    { x: MARGIN + 180, color: colorHex(statusMeta('PENDING_INTERV').color), label: 'Intervention demandée' },
    { x: MARGIN + 390, color: colorHex(statusMeta('STOPPED').color), label: "À l'arrêt" },
    { x: MARGIN + 500, color: '#2b2d31', stroke: '#4e5058', label: 'Sans données' },
  ];

  const legendSvg = legendItems
    .map(
      (item) =>
        `<circle cx="${item.x + 5}" cy="${legendY - 4}" r="5" fill="${item.color}"${item.stroke ? ` stroke="${item.stroke}" stroke-width="1"` : ''}/>` +
        `<text x="${item.x + 16}" y="${legendY}" fill="#b5bac1" font-size="12.5" font-family="${FONT_FAMILY}">${escapeXml(item.label)}</text>`
    )
    .join('\n');

  const subtitle = `Période : ${windowDays} derniers jours · EOtis-Watch`;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${WIDTH}" height="${height}">
  <defs>${clipDefs}</defs>
  <rect width="${WIDTH}" height="${height}" rx="12" fill="#1e1f22"/>
  <text x="${MARGIN}" y="32" fill="#f2f3f5" font-size="19" font-family="${FONT_FAMILY}" font-weight="700">Disponibilité des appareils</text>
  <text x="${WIDTH - MARGIN}" y="31" fill="#949ba4" font-size="12.5" font-family="${FONT_FAMILY}" text-anchor="end">${escapeXml(subtitle)}</text>
  <line x1="${MARGIN}" y1="46" x2="${WIDTH - MARGIN}" y2="46" stroke="#2f3136" stroke-width="1"/>
  ${gridSvg}
  ${rowsSvg}
  ${axisLabelsSvg}
  <line x1="${MARGIN}" y1="${height - 36}" x2="${WIDTH - MARGIN}" y2="${height - 36}" stroke="#2f3136" stroke-width="1"/>
  ${legendSvg}
</svg>`;

  // Compression PNG palette 8-bit -> ~10-18 Ko au lieu de ~60 Ko (-75% de data)
  return sharp(Buffer.from(svg))
    .png({ palette: true, colours: 64, compressionLevel: 9, effort: 10 })
    .toBuffer();
}
