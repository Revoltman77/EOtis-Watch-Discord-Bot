import { EmbedBuilder, ButtonBuilder, ButtonStyle, ActionRowBuilder, AttachmentBuilder } from 'discord.js';
import {
  formatDeviceDisplayName,
  resolveEffectiveStatus,
  resolveInterventionPlan,
  resolveRestartPlan,
  statusMeta,
  translateReason,
} from './devices.js';
import {
  discordTimestamp,
  formatBytes,
  formatDuration,
  formatNextIntervention,
  truncateText,
} from './format.js';
import { getThumbnailPng } from './assets.js';

function quoteBlock(text, maxLen = 950) {
  const clean = truncateText(text, maxLen);
  return clean
    .split('\n')
    .map((line) => `> ${line}`)
    .join('\n');
}

function safeHostLabel(urlStr) {
  if (!urlStr) return null;
  try {
    return new URL(urlStr).hostname;
  } catch {
    return 'personnalisé';
  }
}

/**
 * Construit un embed Discord complet, clair et riche en informations pour un appareil.
 */
export async function buildDeviceEmbed(
  data,
  {
    device = null,
    state = null,
    stats30d = null,
    effectiveStatus = resolveEffectiveStatus(data),
    eventType = null,
    resolvedDurationMs = null,
    incidentDurationMs = null,
    changedFields = [],
    fromCache = false,
  } = {}
) {
  const meta = statusMeta(effectiveStatus);
  const { kind, label, ref } = formatDeviceDisplayName(device, data);

  const locationParts = [];
  if (data.building || device?.building) locationParts.push(`📍 ${data.building || device.building}`);
  if (data.unitPosition || device?.unit_position) locationParts.push(`📌 ${data.unitPosition || device.unit_position}`);

  const headerLines = [
    `**${meta.emoji} ${meta.label}**  ·  \`${kind.label}\` · Réf. \`${ref}\``,
    locationParts.length ? locationParts.join(' · ') : null,
  ].filter(Boolean);

  const embed = new EmbedBuilder()
    .setColor(meta.color)
    .setTitle(`${kind.emoji} ${label}`)
    .setDescription(headerLines.join('\n'))
    .setTimestamp();

  const footerParts = ['EOtis-Watch · E-Otis Line'];
  if (eventType === 'incident_update') footerParts.push('Mise à jour en cours');
  else if (eventType === 'stale_reminder') footerParts.push("Rappel d'incident prolongé");
  else if (eventType === 'test') footerParts.push('Notification de test');
  else if (fromCache) footerParts.push('Cache récent');
  else footerParts.push('Suivi temps réel');
  embed.setFooter({ text: footerParts.join(' · ') });

  const files = [];
  const thumb = await getThumbnailPng(kind, effectiveStatus);
  if (thumb) {
    files.push(new AttachmentBuilder(thumb.path, { name: thumb.filename }));
    embed.setThumbnail(`attachment://${thumb.filename}`);
  }

  // Encart rappel prolongé
  if (eventType === 'stale_reminder' && incidentDurationMs) {
    embed.addFields({
      name: '⏰ Rappel — Incident toujours en cours',
      value: `${kind.definite} est indisponible depuis **${formatDuration(incidentDurationMs)}** sans nouvelle mise à jour d'Otis.`,
      inline: false,
    });
  }

  // Encart "Ce qui vient de changer" lors d'une mise à jour d'incident en cours
  if (eventType === 'incident_update' && Array.isArray(changedFields) && changedFields.length > 0) {
    const diffLines = changedFields.map((c) => `• **${c.label}** : ${truncateText(c.after, 200)}`);
    embed.addFields({
      name: '🆕 Mise à jour détectée',
      value: diffLines.join('\n'),
      inline: false,
    });
  }

  // --- Détails spécifiques par statut ---
  if (effectiveStatus === 'WORKING') {
    const sinceIso = state?.state_since || state?.updated_at;
    if (sinceIso) {
      embed.addFields({
        name: '✅ En service depuis',
        value: `${discordTimestamp(sinceIso, 'f')} (${discordTimestamp(sinceIso, 'R')})`,
        inline: true,
      });
    }

    if (stats30d && stats30d.uptimePercent !== null) {
      const incTxt =
        stats30d.incidentsCount === 0
          ? '0 panne'
          : stats30d.incidentsCount === 1
            ? '1 panne'
            : `${stats30d.incidentsCount} pannes`;
      embed.addFields({
        name: '📊 Fiabilité (30j)',
        value: `**${stats30d.uptimePercent.toFixed(1).replace('.', ',')}%** (${incTxt})`,
        inline: true,
      });
    }

    if (resolvedDurationMs !== null && resolvedDurationMs !== undefined) {
      embed.addFields({
        name: `🎉 ${kind.definite} est de nouveau ${kind.workingAdjective}`,
        value: `Durée totale de l'indisponibilité : **${formatDuration(resolvedDurationMs)}**`,
        inline: false,
      });
    }

    if (data.lastCallTime) {
      embed.addFields({
        name: '📞 Dernier appel reçu',
        value: `${discordTimestamp(data.lastCallTime, 'f')} (${discordTimestamp(data.lastCallTime, 'R')})`,
        inline: false,
      });
    }

    const lastReason = translateReason(data.lastRequestReason);
    if (lastReason) {
      embed.addFields({ name: '❓ Dernier motif signalé', value: quoteBlock(lastReason), inline: false });
    }

    if (data.lastJobRemarks) {
      embed.addFields({
        name: '🛠️ Dernière action du technicien',
        value: quoteBlock(data.lastJobRemarks),
        inline: false,
      });
    }
  } else if (effectiveStatus === 'PENDING_INTERV') {
    const reason = translateReason(data.requestReason || data.lastRequestReason);
    if (reason) {
      embed.addFields({ name: '❓ Motif du signalement', value: quoteBlock(reason), inline: false });
    }

    if (data.callTime) {
      embed.addFields({
        name: '📞 Signalement reçu',
        value: `${discordTimestamp(data.callTime, 'f')}\n(${discordTimestamp(data.callTime, 'R')})`,
        inline: true,
      });
    }

    if (data.interventionRequestDate && data.interventionRequestDate !== data.callTime) {
      embed.addFields({
        name: '🗓️ Demande enregistrée',
        value: discordTimestamp(data.interventionRequestDate, 'f'),
        inline: true,
      });
    }

    const plan = resolveInterventionPlan(data);
    let planText;
    if (plan.mode === 'LATER') {
      planText = `Intervention planifiée ultérieurement\n*(créneau initial dépassé : ${discordTimestamp(plan.ht1, 'f')})*`;
    } else if (plan.mode === 'DELAY') {
      const parts = [];
      if (plan.ht1) parts.push(formatNextIntervention(plan.ht1));
      if (plan.delay) parts.push(`Délai annoncé : **${plan.delay}**`);
      planText = parts.join('\n');
    } else {
      planText = 'Intervention planifiée prochainement *(horaire non encore précisé)*';
    }
    embed.addFields({ name: '🔧 Planification Otis', value: quoteBlock(planText), inline: false });

    if (data.repairStep) {
      embed.addFields({ name: '🛠️ Avancement', value: quoteBlock(data.repairStep), inline: false });
    }
    if (data.comment) {
      embed.addFields({ name: '💬 Commentaire Otis', value: quoteBlock(data.comment), inline: false });
    }
    if (data.lastCallTime && data.lastCallTime !== data.callTime) {
      embed.addFields({
        name: '🕓 Appel précédent',
        value: `${discordTimestamp(data.lastCallTime, 'f')} (${discordTimestamp(data.lastCallTime, 'R')})`,
        inline: true,
      });
    }
    if (data.lastJobRemarks) {
      embed.addFields({
        name: '🔧 Dernière action technicien',
        value: quoteBlock(data.lastJobRemarks),
        inline: false,
      });
    }
  } else if (effectiveStatus === 'STOPPED') {
    if (data.stopDate) {
      embed.addFields({
        name: `🛑 ${kind.definite} est ${kind.stoppedAdjective} depuis`,
        value: `${discordTimestamp(data.stopDate, 'f')}\n(${discordTimestamp(data.stopDate, 'R')})`,
        inline: true,
      });
    }

    const restart = resolveRestartPlan(data);
    let restartText;
    if (restart.mode === 'SCHEDULED') {
      restartText = `${discordTimestamp(restart.date, 'f')}\n(${discordTimestamp(restart.date, 'R')})`;
    } else if (restart.mode === 'EXPIRED') {
      restartText = `Date initiale dépassée (${discordTimestamp(restart.date, 'D')})\n*En attente d'une nouvelle estimation*`;
    } else {
      restartText = 'Prochainement *(date non encore définie)*';
    }
    embed.addFields({ name: '🔧 Remise en service prévue', value: restartText, inline: true });

    const stopReason = translateReason(data.stopReason);
    if (stopReason) {
      embed.addFields({ name: "❓ Motif de l'arrêt", value: quoteBlock(stopReason), inline: false });
    }
    if (data.repairStep) {
      embed.addFields({ name: '🛠️ Étape de réparation', value: quoteBlock(data.repairStep), inline: false });
    }
    if (data.comment) {
      embed.addFields({ name: '💬 Commentaire Otis', value: quoteBlock(data.comment), inline: false });
    }
    if (data.lastCallTime) {
      const lastReason = translateReason(data.lastRequestReason);
      embed.addFields({
        name: '📞 Dernier appel',
        value:
          `${discordTimestamp(data.lastCallTime, 'f')} (${discordTimestamp(data.lastCallTime, 'R')})` +
          (lastReason ? `\nMotif : *${truncateText(lastReason, 200)}*` : ''),
        inline: false,
      });
    }
    if (data.lastJobRemarks) {
      embed.addFields({
        name: '🔧 Dernière action technicien',
        value: quoteBlock(data.lastJobRemarks),
        inline: false,
      });
    }
  } else if (effectiveStatus === 'NO_CONTRACT') {
    embed.addFields({
      name: '⚠️ Contrat de maintenance Otis inactif',
      value:
        "E-Otis Line indique que cet appareil n'est plus sous contrat de maintenance Otis (`actif: false`). Rapproche-toi du gestionnaire de site pour connaître le nouveau prestataire.",
      inline: false,
    });
    if (data.lastCallTime) {
      embed.addFields({
        name: '📞 Dernier appel connu',
        value: `${discordTimestamp(data.lastCallTime, 'f')} (${discordTimestamp(data.lastCallTime, 'R')})`,
        inline: false,
      });
    }
  } else {
    embed.addFields({
      name: '⚠️ Statut brut non reconnu',
      value: `\`${data.status || 'inconnu'}\` — Cet état n'est pas encore répertorié dans EOtis-Watch.`,
      inline: false,
    });
    const fallbackReason = translateReason(data.requestReason || data.stopReason || data.lastRequestReason);
    if (fallbackReason) {
      embed.addFields({ name: '❓ Motif', value: quoteBlock(fallbackReason), inline: false });
    }
    if (data.comment) {
      embed.addFields({ name: '💬 Commentaire', value: quoteBlock(data.comment), inline: false });
    }
    if (data.lastCallTime) {
      embed.addFields({
        name: '📞 Dernier appel',
        value: `${discordTimestamp(data.lastCallTime, 'f')} (${discordTimestamp(data.lastCallTime, 'R')})`,
        inline: false,
      });
    }
  }

  return { embed, files };
}

/**
 * Embed de synthèse globale (pratique quand plusieurs appareils sont suivis).
 */
export function buildOverviewEmbed(entries) {
  const downCount = entries.filter((e) => statusMeta(e.effectiveStatus).category === 'down').length;
  const okCount = entries.filter((e) => statusMeta(e.effectiveStatus).category === 'up').length;
  const errCount = entries.filter((e) => !e.ok).length;

  let color = 0x3ba55d;
  let headline = `Tous les appareils fonctionnent normalement (${okCount}/${entries.length})`;
  if (downCount > 0) {
    color = 0xed4245;
    headline = `${downCount} incident${downCount > 1 ? 's' : ''} en cours sur ${entries.length} appareil${entries.length > 1 ? 's' : ''}`;
  } else if (errCount > 0) {
    color = 0xe67e22;
    headline = `${errCount} appareil${errCount > 1 ? 's' : ''} injoignable${errCount > 1 ? 's' : ''}`;
  }

  const lines = entries.map((e) => {
    const { kind, label, ref } = formatDeviceDisplayName(e.device, e.data);
    if (!e.ok) {
      return `⚠️ ${kind.emoji} **${label}** (\`${ref}\`) — Erreur de récupération`;
    }
    const meta = statusMeta(e.effectiveStatus);
    const pct =
      e.stats30d && e.stats30d.uptimePercent !== null
        ? ` · \`${e.stats30d.uptimePercent.toFixed(1).replace('.', ',')}% / 30j\``
        : '';
    const extra =
      e.effectiveStatus === 'STOPPED' && e.data?.stopDate
        ? ` — arrêté ${discordTimestamp(e.data.stopDate, 'R')}`
        : e.effectiveStatus === 'PENDING_INTERV' && e.data?.callTime
          ? ` — signalé ${discordTimestamp(e.data.callTime, 'R')}`
          : '';
    return `${meta.emoji} ${kind.emoji} **${label}** (\`${ref}\`) · ${meta.shortLabel}${pct}${extra}`;
  });

  return new EmbedBuilder()
    .setColor(color)
    .setTitle('📋 Vue globale — EOtis-Watch')
    .setDescription(`**${headline}**\n\n${lines.join('\n')}`)
    .setFooter({ text: 'Utilise /status appareil:<nom> pour le détail complet ou clique sur un bouton ci-dessous' })
    .setTimestamp();
}

export function buildButtons(ref, { showStats = true } = {}) {
  const cleanRef = String(ref).trim().toUpperCase();
  const components = [
    new ButtonBuilder()
      .setCustomId(`refresh_device_${cleanRef}`)
      .setLabel('Actualiser')
      .setStyle(ButtonStyle.Secondary)
      .setEmoji('🔄'),
  ];

  if (showStats) {
    components.push(
      new ButtonBuilder()
        .setCustomId(`stats_device_${cleanRef}`)
        .setLabel('Stats 30j')
        .setStyle(ButtonStyle.Primary)
        .setEmoji('📊')
    );
  }

  components.push(
    new ButtonBuilder()
      .setLabel('E-Otis Line')
      .setStyle(ButtonStyle.Link)
      .setURL(`https://eotisline.fr/home?elevatorRef=${encodeURIComponent(cleanRef)}`)
      .setEmoji('🌐')
  );

  return new ActionRowBuilder().addComponents(components);
}

export function buildHistoryEmbed(device, rows, limit) {
  const { kind, label, ref } = formatDeviceDisplayName(device, null);
  const embed = new EmbedBuilder()
    .setColor(0x5865f2)
    .setTitle(`📜 Historique — ${kind.emoji} ${label}`)
    .setTimestamp();

  if (!rows || rows.length === 0) {
    embed.setDescription(`Aucun événement enregistré pour \`${ref}\` pour le moment.`);
    return embed;
  }

  const lines = rows.slice(0, limit).map((r) => {
    const meta = statusMeta(r.status);
    const badge = r.event_type === 'incident_update' ? '🆕 Mise à jour' : `${meta.emoji} ${meta.shortLabel}`;
    const details = [];
    const reason = translateReason(r.raw?.stopReason || r.raw?.requestReason || r.raw?.lastRequestReason);
    if (reason && r.status !== 'WORKING') details.push(truncateText(reason, 80));
    if (r.raw?.repairStep) details.push(`Étape : ${truncateText(r.raw.repairStep, 80)}`);
    if (r.raw?.lastJobRemarks && r.status === 'WORKING') {
      details.push(`Tech : ${truncateText(r.raw.lastJobRemarks, 90)}`);
    }
    const suffix = details.length ? `\n> ${details.join(' · ')}` : '';
    return `${discordTimestamp(r.detected_at, 'f')} (${discordTimestamp(r.detected_at, 'R')}) — **${badge}**${suffix}`;
  });

  embed.setDescription(truncateText(lines.join('\n\n'), 3900));
  embed.setFooter({ text: `${Math.min(rows.length, limit)} dernier(s) événement(s) · Réf. ${ref}` });
  return embed;
}

export function buildDevicesListEmbed(devices, statesMap) {
  const embed = new EmbedBuilder()
    .setColor(0x5865f2)
    .setTitle(`⚙️ Appareils surveillés (${devices.length})`)
    .setTimestamp();

  if (devices.length === 0) {
    embed.setDescription(
      "Aucun appareil configuré pour l'instant.\nUtilise `/appareil ajouter ref:<REFERENCE>` pour commencer la surveillance !"
    );
    return embed;
  }

  const DAY_LABELS = { weekdays: 'Lun–Ven', weekends: 'Sam–Dim' };
  const MODE_LABELS = { status_only: 'États seuls', incidents_only: 'Pannes seules' };

  const lines = devices.map((dev) => {
    const st = statesMap.get(dev.ref);
    const { kind, label } = formatDeviceDisplayName(dev, st?.raw);
    const meta = st ? statusMeta(st.status) : statusMeta('UNKNOWN');

    const channels = [];
    if (dev.notifyDiscord) {
      channels.push(dev.discord_channel_id ? `Discord (<#${dev.discord_channel_id}>)` : 'Discord');
    }
    if (dev.notifySms) {
      channels.push(dev.sms_targets ? `SMS [${dev.sms_targets}]` : 'SMS Free');
    }
    if (dev.notifyNtfy) {
      channels.push(dev.ntfy_topic ? 'ntfy (dédié)' : 'ntfy');
    }
    if (dev.notifyWebhook) {
      const host = safeHostLabel(dev.webhook_url);
      channels.push(host ? `Webhook (${host})` : 'Webhook');
    }

    const flags = [];
    if (dev.paused) flags.push('⏸️ En pause');
    if (DAY_LABELS[dev.active_days]) flags.push(`📅 ${DAY_LABELS[dev.active_days]}`);
    if (MODE_LABELS[dev.notify_mode]) flags.push(`🔕 ${MODE_LABELS[dev.notify_mode]}`);
    if (dev.check_interval_minutes) flags.push(`⏱️ ${dev.check_interval_minutes} min`);
    if (dev.consecutive_errors > 0) flags.push(`⚠️ ${dev.consecutive_errors} err.`);

    const extra = flags.length ? ` · ${flags.join(' · ')}` : '';
    const loc = dev.building ? `\n> 📍 ${dev.building}` : '';
    return `${meta.emoji} ${kind.emoji} **${label}** (\`${dev.ref}\` · ${kind.label})\n> Canaux : ${channels.join(', ') || 'Aucun'}${extra}${loc}`;
  });

  embed.setDescription(truncateText(lines.join('\n\n'), 3900));
  embed.setFooter({ text: 'Commandes : /appareil ajouter · /appareil modifier · /tester · /exporter' });
  return embed;
}

export function buildHealthEmbed({ schedulerStatus, apiMetrics, dbStats, cacheStats, cfg, devices }) {
  const activeCount = devices.filter((d) => !d.paused).length;
  const pausedCount = devices.length - activeCount;
  const errorDevices = devices.filter((d) => d.consecutive_errors > 0);
  const successRate =
    apiMetrics.requests > 0 ? ((apiMetrics.successes / apiMetrics.requests) * 100).toFixed(1).replace('.', ',') : '100,0';

  const pollingMode = schedulerStatus.isQuietHoursNow
    ? `🌙 Heures creuses (${cfg.checkIntervalNightMinutes} min)`
    : `☀️ Mode normal (${cfg.checkIntervalMinutes} min | panne : ${cfg.checkIntervalIncidentMinutes} min)`;

  const smsCount = cfg.freeMobileRecipients?.length || 0;
  const smsSummary =
    smsCount > 0
      ? `${smsCount} ligne(s) (${cfg.freeMobileRecipients.map((r) => r.name).join(', ')})` +
        (cfg.smsQuietHours ? ` · NPD ${cfg.smsQuietHours.raw}` : '')
      : 'Désactivé';

  const featuresSummary = [
    `SMS Free : **${smsSummary}**`,
    `ntfy.sh : **${cfg.ntfyTopic ? 'Configuré' : 'Par appareil / off'}**`,
    `Digest : **${cfg.digestSchedule === 'off' ? 'Désactivé' : cfg.digestSchedule}**`,
    `API HTTP / Badges : **${cfg.statusApiPort > 0 ? `Port ${cfg.statusApiPort}` : 'Désactivé'}**`,
  ].join('\n');

  const embed = new EmbedBuilder()
    .setColor(errorDevices.length > 0 ? 0xe67e22 : 0x3ba55d)
    .setTitle('🩺 Santé & Consommation — EOtis-Watch v2')
    .addFields(
      { name: '⏱️ Uptime du bot', value: formatDuration(schedulerStatus.uptimeMs), inline: true },
      { name: '📡 Appareils suivis', value: `${activeCount} actif(s)${pausedCount ? ` · ${pausedCount} en pause` : ''}`, inline: true },
      { name: '🌿 Mode Éco', value: cfg.ecoMode ? 'Activé (0 image)' : 'Standard (PNG 8-bit)', inline: true },
      { name: '🔄 Mode polling actuel', value: pollingMode, inline: false },
      { name: '🔔 Canaux & options', value: featuresSummary, inline: false },
      {
        name: '🌐 Réseau & API E-Otis Line',
        value:
          `Requêtes : **${apiMetrics.requests}** (succès : **${successRate}%**, retries : ${apiMetrics.retries}, cache hits : **${apiMetrics.cacheHits}**)\n` +
          `Données reçues : **${formatBytes(apiMetrics.wireBytesReceived)}**` +
          (apiMetrics.lastSuccessAt ? ` · Dernier OK : ${discordTimestamp(apiMetrics.lastSuccessAt, 'R')}` : ''),
        inline: false,
      },
      {
        name: '💾 Stockage local',
        value:
          `Base SQLite : **${formatBytes(dbStats.fileBytes)}** (${dbStats.historyRows} lignes d'historique)\n` +
          `Cache miniatures : **${formatBytes(cacheStats.bytes)}** (${cacheStats.files} icône(s)) · Rétention logs : ${cfg.logRetentionDays || '∞'}j · Historique : ${cfg.historyRetentionDays || '∞'}j`,
        inline: false,
      }
    )
    .setTimestamp();

  if (errorDevices.length > 0) {
    const errLines = errorDevices.map(
      (d) => `• \`${d.ref}\` (${d.consecutive_errors} échecs) : ${truncateText(d.last_error || 'erreur inconnue', 100)}`
    );
    embed.addFields({ name: '⚠️ Appareils en erreur', value: errLines.join('\n'), inline: false });
  }

  return embed;
}

export function dedupeFiles(filesArrays) {
  const seen = new Set();
  const result = [];
  for (const files of filesArrays) {
    for (const file of files || []) {
      if (seen.has(file.name)) continue;
      seen.add(file.name);
      result.push(file);
    }
  }
  return result;
}
