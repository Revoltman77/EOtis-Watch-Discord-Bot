import { EmbedBuilder } from 'discord.js';
import { formatDeviceDisplayName, statusMeta } from './devices.js';
import { discordTimestamp, formatDuration } from './format.js';

export function buildStatsEmbed(device, stats, days) {
  const { kind, label, ref } = formatDeviceDisplayName(device, null);

  let color = 0x5865f2;
  if (stats?.uptimePercent !== null && stats?.uptimePercent !== undefined) {
    if (stats.uptimePercent >= 98) color = 0x3ba55d;
    else if (stats.uptimePercent >= 90) color = 0xe67e22;
    else color = 0xed4245;
  }

  const embed = new EmbedBuilder()
    .setColor(color)
    .setTitle(`📊 Statistiques — ${kind.emoji} ${label}`)
    .setTimestamp();

  if (!stats) {
    embed.setDescription(
      `Pas encore assez d'historique pour calculer des statistiques sur les **${days} derniers jours** (\`${ref}\`).`
    );
    return embed;
  }

  const curMeta = statusMeta(stats.currentStatus);
  const subtitleParts = [`${curMeta.emoji} Statut actuel : **${curMeta.label}**`, `\`${kind.label}\` · Réf. \`${ref}\``];
  if (stats.ongoingIncident) {
    subtitleParts.push(
      `⚠️ **Incident en cours** depuis ${discordTimestamp(stats.ongoingIncident.start, 'R')} (${formatDuration(stats.ongoingIncident.duration)})`
    );
  }
  embed.setDescription(subtitleParts.join('\n'));

  embed.addFields(
    {
      name: '📈 Disponibilité',
      value: stats.uptimePercent !== null ? `**${stats.uptimePercent.toFixed(2).replace('.', ',')}%**` : 'N/A',
      inline: true,
    },
    {
      name: '🔁 Pannes',
      value: `**${stats.incidentsCount}**`,
      inline: true,
    },
    {
      name: '🔥 Série sans panne',
      value: stats.currentUpStreakMs !== null ? formatDuration(stats.currentUpStreakMs) : 'En panne',
      inline: true,
    },
    {
      name: '✅ Temps fonctionnel',
      value: formatDuration(stats.totalUp),
      inline: true,
    },
    {
      name: "🛑 Temps d'arrêt cumulé",
      value: formatDuration(stats.totalDown),
      inline: true,
    },
    {
      name: '⏱️ Durée moy. (MTTR)',
      value: stats.incidentsCount ? formatDuration(stats.avgIncidentDuration) : 'Aucune panne',
      inline: true,
    },
    {
      name: '⏳ Panne la plus longue',
      value: stats.longestIncident
        ? `${formatDuration(stats.longestIncident.duration)} (${discordTimestamp(stats.longestIncident.start, 'd')})`
        : 'Aucune',
      inline: true,
    },
    {
      name: '🧭 Moy. entre pannes (MTBF)',
      value: stats.mtbfMs ? formatDuration(stats.mtbfMs) : 'N/A',
      inline: true,
    },
    {
      name: '🗓️ Dernier incident',
      value: stats.lastIncident
        ? `${discordTimestamp(stats.lastIncident.start, 'R')} (${formatDuration(stats.lastIncident.duration)})`
        : 'Aucun sur la période',
      inline: true,
    }
  );

  embed.setFooter({
    text: `Fenêtre : ${days} jours · Premier enregistrement : ${stats.firstRecord.toLocaleDateString('fr-FR')}`,
  });
  return embed;
}
