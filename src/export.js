import { formatDeviceDisplayName, statusMeta, translateReason } from './devices.js';
import { formatDateTimeFr, formatDuration } from './format.js';

function csvEscape(val) {
  const s = String(val ?? '');
  if (/[;"\r\n]/.test(s)) {
    return '"' + s.replace(/"/g, '""') + '"';
  }
  return s;
}

/**
 * Génère un fichier CSV (UTF-8 BOM, séparateur ";" compatible Excel FR)
 * listant tous les incidents sur la période choisie.
 */
export function buildCsvReport(device, stats, days) {
  const { kind, label, ref } = formatDeviceDisplayName(device, null);
  const header = ['Appareil', 'Type', 'Référence', 'Bâtiment', 'Début', 'Fin', 'Durée', 'Durée (min)', 'Statut', 'En cours', 'Motif'];
  const lines = [header.map(csvEscape).join(';')];

  const incidents = stats?.incidents || [];
  for (const inc of incidents) {
    const meta = statusMeta(inc.status);
    lines.push(
      [
        label,
        kind.label,
        ref,
        device?.building || '',
        formatDateTimeFr(inc.start) || '',
        inc.ongoing ? 'En cours' : formatDateTimeFr(inc.end) || '',
        formatDuration(inc.duration),
        Math.round(inc.duration / 60_000),
        meta.label,
        inc.ongoing ? 'Oui' : 'Non',
        translateReason(inc.reason) || '',
      ]
        .map(csvEscape)
        .join(';')
    );
  }

  // Ligne de synthèse en bas si des stats existent
  if (stats) {
    lines.push('');
    lines.push(
      [
        `Synthèse (${days} jours)`,
        `Disponibilité : ${stats.uptimePercent !== null ? stats.uptimePercent.toFixed(2).replace('.', ',') + '%' : 'N/A'}`,
        `Pannes : ${stats.incidentsCount}`,
        `Arrêt cumulé : ${formatDuration(stats.totalDown)}`,
        `MTTR : ${stats.incidentsCount ? formatDuration(stats.avgIncidentDuration) : 'N/A'}`,
      ]
        .map(csvEscape)
        .join(';')
    );
  }

  return Buffer.from('\uFEFF' + lines.join('\r\n'), 'utf-8');
}

/**
 * Génère un rapport Markdown / texte propre prêt à envoyer au syndic ou bailleur.
 */
export function buildMarkdownReport(device, stats, days) {
  const { kind, label, ref } = formatDeviceDisplayName(device, null);
  const generated = formatDateTimeFr(new Date()) || new Date().toISOString();

  const lines = [
    `# Rapport de disponibilité — ${label}`,
    '',
    `- **Appareil** : ${label} (${kind.label})`,
    `- **Référence Otis** : \`${ref}\``,
    device?.building ? `- **Adresse / Bâtiment** : ${device.building}` : null,
    `- **Période analysée** : ${days} derniers jours`,
    `- **Généré le** : ${generated} via EOtis-Watch`,
    '',
  ].filter((l) => l !== null);

  if (!stats) {
    lines.push('> Aucun historique disponible sur cette période.');
    return Buffer.from(lines.join('\n'), 'utf-8');
  }

  lines.push(
    '## Synthèse',
    '',
    `- **Taux de disponibilité** : ${stats.uptimePercent !== null ? `**${stats.uptimePercent.toFixed(2).replace('.', ',')}%**` : 'N/A'}`,
    `- **Temps fonctionnel** : ${formatDuration(stats.totalUp)}`,
    `- **Temps d'arrêt cumulé** : ${formatDuration(stats.totalDown)}`,
    `- **Nombre d'incidents** : ${stats.incidentsCount}`,
    `- **Durée moyenne d'une panne (MTTR)** : ${stats.incidentsCount ? formatDuration(stats.avgIncidentDuration) : 'Aucune panne'}`,
    `- **Temps moyen entre pannes (MTBF)** : ${stats.mtbfMs ? formatDuration(stats.mtbfMs) : 'N/A'}`,
    `- **Panne la plus longue** : ${stats.longestIncident ? `${formatDuration(stats.longestIncident.duration)} (le ${formatDateTimeFr(stats.longestIncident.start)})` : 'Aucune'}`,
    '',
    '## Détail chronologique des incidents',
    ''
  );

  if (stats.incidents.length === 0) {
    lines.push('Aucun incident enregistré sur cette période.');
  } else {
    lines.push('| # | Début | Fin | Durée | Statut | Motif |');
    lines.push('|---:|---|---|---|---|---|');
    stats.incidents.forEach((inc, idx) => {
      const meta = statusMeta(inc.status);
      const reason = translateReason(inc.reason) || '—';
      lines.push(
        `| ${idx + 1} | ${formatDateTimeFr(inc.start)} | ${inc.ongoing ? '**En cours**' : formatDateTimeFr(inc.end)} | ${formatDuration(inc.duration)} | ${meta.label} | ${reason.replace(/\|/g, '/')} |`
      );
    });
  }

  return Buffer.from(lines.join('\n') + '\n', 'utf-8');
}
