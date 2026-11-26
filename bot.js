import { Client, GatewayIntentBits, Partials, AttachmentBuilder, MessageFlags } from 'discord.js';
import { config, isAdmin, isAllowedUser, loadSeedDevices, validateWebhookUrl } from './src/config.js';
import { getStore } from './src/db.js';
import { apiMetrics, closeHttpAgents, fetchDeviceCandidates } from './src/api.js';
import { formatDeviceDisplayName, resolveDeviceKind } from './src/devices.js';
import { checkDevice, clearLiveCache } from './src/monitor.js';
import { createScheduler } from './src/scheduler.js';
import { computeUptimeStats } from './src/stats.js';
import { renderUptimeChart } from './src/charts.js';
import { getCacheStats } from './src/assets.js';
import { buildCsvReport, buildMarkdownReport } from './src/export.js';
import { createStatusServer } from './src/statusServer.js';
import {
  buildButtons,
  buildDeviceEmbed,
  buildDevicesListEmbed,
  buildHealthEmbed,
  buildHistoryEmbed,
  buildOverviewEmbed,
  dedupeFiles,
} from './src/embeds.js';
import { buildStatsEmbed } from './src/statsEmbed.js';
import { registerCommands } from './src/commands.js';
import { sendNtfyNotification } from './src/ntfy.js';
import { sendFreeSMS } from './src/sms.js';
import { sendWebhookNotification } from './src/webhook.js';
import { logger } from './src/logger.js';

if (!config.discordBotToken) {
  logger.error('DISCORD_BOT_TOKEN manquant. Copie .env.example vers .env et renseigne ton token.');
  process.exit(1);
}

if (!config.discordUserId && !config.discordAlertChannelId) {
  logger.warn(
    'Ni DISCORD_USER_ID ni DISCORD_ALERT_CHANNEL_ID défini : les alertes Discord globales seront désactivées.'
  );
}

// --- Initialisation base SQLite (auto-migration v1/v2 -> v3 sans perte) ---
const store = getStore();

const seedResult = loadSeedDevices();
if (seedResult && !Array.isArray(seedResult) && seedResult.error) {
  logger.error(`[Config] ${seedResult.error}`);
} else if (Array.isArray(seedResult) && seedResult.length > 0) {
  const synced = store.syncSeedDevices(seedResult);
  logger.info(`[Config] ${synced} appareil(s) synchronisé(s) depuis la configuration initiale.`);
}

const client = new Client({
  intents: [GatewayIntentBits.Guilds, GatewayIntentBits.DirectMessages],
  partials: [Partials.Channel],
});

// --- Envoi Discord (DM et/ou salon dédié de l'appareil ou global) ---
async function sendDiscordAlert(data, extra = {}) {
  const device = extra.device || store.getDevice(data.ref);
  const since30d = new Date(Date.now() - config.historyWindowDays * 24 * 60 * 60 * 1000);
  const stats30d = computeUptimeStats(data.ref, since30d, { store });

  const { embed, files } = await buildDeviceEmbed(data, { ...extra, device, stats30d });
  const row = buildButtons(data.ref);
  const payload = { embeds: [embed], components: [row], files };

  const sentTargets = [];
  const errors = [];

  if (config.discordSendDm && config.discordUserId) {
    try {
      const user = await client.users.fetch(config.discordUserId);
      await user.send(payload);
      sentTargets.push('DM');
      logger.info(`[Discord DM] Alerte envoyée pour ${data.ref} (${extra.effectiveStatus || data.status})`);
    } catch (err) {
      errors.push(`DM: ${err.message}`);
      logger.error(`[Discord DM] Erreur envoi pour ${data.ref} :`, err.message);
    }
  }

  // Salon dédié à l'appareil en priorité, sinon salon global optionnel
  const targetChannelId = device?.discord_channel_id || config.discordAlertChannelId;
  if (targetChannelId) {
    try {
      const channel = await client.channels.fetch(targetChannelId);
      if (channel?.isTextBased()) {
        await channel.send(payload);
        sentTargets.push(`<#${targetChannelId}>`);
        logger.info(`[Discord Salon] Alerte publiée pour ${data.ref} dans ${targetChannelId}`);
      }
    } catch (err) {
      errors.push(`Salon ${targetChannelId}: ${err.message}`);
      logger.error(`[Discord Salon] Erreur envoi pour ${data.ref} :`, err.message);
    }
  }

  return { ok: sentTargets.length > 0 && errors.length === 0, sentTargets, errors };
}

// --- Envoi multi-canaux des alertes selon les préférences de CHAQUE appareil ---
async function sendAlert(data, extra = {}) {
  const device = extra.device || store.getDevice(data.ref);

  // 1. Discord (uniquement si activé sur cet appareil)
  if (!device || device.notifyDiscord !== false) {
    await sendDiscordAlert(data, { ...extra, device });
  }

  // 2. ntfy.sh (uniquement si activé sur cet appareil)
  if (device?.notifyNtfy) {
    await sendNtfyNotification(data, { ...extra, device });
  }

  // 3. SMS Free Mobile (1 ou plusieurs destinataires selon sms_targets de cet appareil)
  if (device?.notifySms) {
    await sendFreeSMS(data, { ...extra, device });
  }

  // 4. Webhook personnalisé de l'appareil (ou global si défini — aucun par défaut)
  if (device?.notifyWebhook) {
    await sendWebhookNotification(data, { ...extra, device });
  }
}

// --- Helper génération réponse /stats et bilan périodique ---
async function buildStatsReply(targets, days, { titlePrefix = null } = {}) {
  const since = new Date(Date.now() - days * 24 * 60 * 60 * 1000);
  const statesMap = store.getAllCurrentStates();

  const devicesData = targets.map((d) => {
    const st = statesMap.get(d.ref);
    const { kind, label } = formatDeviceDisplayName(d, st?.raw);
    return {
      device: d,
      ref: d.ref,
      label,
      kindLabel: kind.label,
      currentStatus: st?.status || null,
      stats: computeUptimeStats(d.ref, since, { store }),
    };
  });

  const embeds = devicesData.slice(0, 10).map((d) => buildStatsEmbed(d.device, d.stats, days));
  const chartBuffer = await renderUptimeChart(devicesData.slice(0, 15), days);
  const attachment = new AttachmentBuilder(chartBuffer, { name: 'eotis_watch_uptime.png' });
  if (embeds.length) embeds[0].setImage('attachment://eotis_watch_uptime.png');

  return {
    content: titlePrefix || undefined,
    embeds,
    files: [attachment],
  };
}

// --- Bilan périodique automatique (hebdo / mensuel si DIGEST_SCHEDULE != off) ---
async function sendDigest(due) {
  const devices = store.listDevices({ includePaused: false });
  if (devices.length === 0) return;
  const payload = await buildStatsReply(devices, due.days, {
    titlePrefix: `🗓️ **Bilan ${due.label} EOtis-Watch** (${due.days} derniers jours)`,
  });

  if (config.discordSendDm && config.discordUserId) {
    const user = await client.users.fetch(config.discordUserId);
    await user.send(payload);
  }
  if (config.discordAlertChannelId) {
    const channel = await client.channels.fetch(config.discordAlertChannelId);
    if (channel?.isTextBased()) await channel.send(payload);
  }
}

const scheduler = createScheduler({ store, sendAlert, onDigest: sendDigest, cfg: config });
const statusServer = createStatusServer({ store, scheduler, cfg: config });

client.once('clientReady', async () => {
  logger.info(`EOtis-Watch v2 connecté en tant que ${client.user.tag}`);

  try {
    await registerCommands(config.discordBotToken, client.user.id, config.discordGuildId);
    logger.info(
      config.discordGuildId
        ? 'Commandes slash enregistrées sur le serveur (instantané).'
        : 'Commandes slash enregistrées en global (propagation possible sous ~1h).'
    );
  } catch (err) {
    logger.error('Erreur enregistrement des commandes slash :', err.message);
  }

  const devices = store.listDevices();
  logger.info(
    `[Init] ${devices.length} appareil(s) en base | SMS Free : ${config.freeMobileRecipients.length} ligne(s)`
  );
  scheduler.start();
  statusServer.start();
});

// --- Autocomplete dynamique ---
function handleAutocomplete(interaction) {
  const focused = interaction.options.getFocused().trim().toLowerCase();
  const devices = store.listDevices();
  const matches = devices
    .filter(
      (d) =>
        !focused ||
        d.ref.toLowerCase().includes(focused) ||
        d.label.toLowerCase().includes(focused) ||
        (d.building && d.building.toLowerCase().includes(focused))
    )
    .slice(0, 25)
    .map((d) => {
      const kind = resolveDeviceKind({
        typeOverride: d.type_override,
        apiType: d.detected_type,
        unitPosition: d.unit_position,
        label: d.label,
      });
      const name = `${kind.emoji} ${d.label} (${d.ref})`.slice(0, 100);
      return { name, value: d.ref };
    });
  return interaction.respond(matches);
}

client.on('interactionCreate', async (interaction) => {
  try {
    if (interaction.isAutocomplete()) {
      await handleAutocomplete(interaction);
      return;
    }

    if (!isAllowedUser(interaction.user.id)) {
      if (interaction.isRepliable()) {
        await interaction.reply({
          content: '🔒 Ce bot fonctionne en mode privé. Tu ne disposes pas des droits pour l’utiliser.',
          flags: MessageFlags.Ephemeral,
        });
      }
      return;
    }

    // --- Boutons interactifs ---
    if (interaction.isButton()) {
      if (interaction.customId.startsWith('refresh_device_') || interaction.customId.startsWith('refresh_elevator_')) {
        const ref = interaction.customId.replace(/^refresh_(?:device|elevator)_/, '').toUpperCase();
        await interaction.deferUpdate();

        const device = store.getDevice(ref) || { ref, label: `Appareil ${ref}` };
        const result = await checkDevice(device, { manual: true, force: false, store });

        if (result.ok && result.data) {
          const since30d = new Date(Date.now() - config.historyWindowDays * 24 * 60 * 60 * 1000);
          const stats30d = computeUptimeStats(ref, since30d, { store });
          const { embed, files } = await buildDeviceEmbed(result.data, {
            device: store.getDevice(ref) || device,
            state: result.state,
            stats30d,
            effectiveStatus: result.effectiveStatus,
            fromCache: result.fromCache,
          });
          const row = buildButtons(ref);
          await interaction.editReply({ content: '', embeds: [embed], components: [row], files });
          logger.info(`[Discord] Carte actualisée pour ${ref}${result.fromCache ? ' (cache)' : ''}.`);
        } else {
          await interaction.followUp({
            content: `⚠️ Impossible de récupérer les données actuelles pour \`${ref}\` (${result.error?.message || 'API injoignable'}).`,
            flags: MessageFlags.Ephemeral,
          });
        }
        return;
      }

      if (interaction.customId.startsWith('stats_device_')) {
        const ref = interaction.customId.replace('stats_device_', '').toUpperCase();
        await interaction.deferReply({ flags: MessageFlags.Ephemeral });
        const device = store.getDevice(ref) || { ref, label: `Appareil ${ref}` };
        const replyPayload = await buildStatsReply([device], config.historyWindowDays);
        await interaction.editReply(replyPayload);
        return;
      }
      return;
    }

    if (!interaction.isChatInputCommand()) return;

    // --- /status [appareil] [forcer] ---
    if (interaction.commandName === 'status') {
      await interaction.deferReply();
      const refOpt = interaction.options.getString('appareil');
      const force = interaction.options.getBoolean('forcer') || false;

      const allDevices = store.listDevices();
      if (allDevices.length === 0) {
        await interaction.editReply({
          content: "Aucun appareil n'est encore surveillé. Utilise `/appareil ajouter ref:<REFERENCE>` pour commencer !",
        });
        return;
      }

      const targets = refOpt
        ? allDevices.filter((d) => d.ref.toUpperCase() === refOpt.trim().toUpperCase())
        : allDevices;

      if (targets.length === 0) {
        await interaction.editReply({ content: `⚠️ Appareil \`${refOpt}\` introuvable. Vérifie \`/appareil liste\`.` });
        return;
      }

      const since30d = new Date(Date.now() - config.historyWindowDays * 24 * 60 * 60 * 1000);
      const entries = [];
      for (const dev of targets) {
        const res = await checkDevice(dev, { manual: true, force, store });
        const stats30d = computeUptimeStats(dev.ref, since30d, { store });
        entries.push({
          device: store.getDevice(dev.ref) || dev,
          ...res,
          stats30d,
        });
      }

      if (entries.length > 4) {
        const overview = buildOverviewEmbed(entries);
        await interaction.editReply({ embeds: [overview] });
        return;
      }

      const embeds = [];
      const rows = [];
      const fileGroups = [];

      if (entries.length > 1) {
        embeds.push(buildOverviewEmbed(entries));
      }

      for (const entry of entries) {
        if (entry.ok && entry.data) {
          const { embed, files } = await buildDeviceEmbed(entry.data, {
            device: entry.device,
            state: entry.state,
            stats30d: entry.stats30d,
            effectiveStatus: entry.effectiveStatus,
            fromCache: entry.fromCache,
          });
          embeds.push(embed);
          rows.push(buildButtons(entry.device.ref));
          fileGroups.push(files);
        }
      }

      if (embeds.length === 0) {
        await interaction.editReply({
          content: '⚠️ Impossible de joindre E-Otis Line pour le moment. Réessaie dans quelques instants.',
        });
        return;
      }

      await interaction.editReply({
        embeds: embeds.slice(0, 10),
        components: rows.slice(0, 5),
        files: dedupeFiles(fileGroups),
      });
      return;
    }

    // --- /stats [appareil] [jours] ---
    if (interaction.commandName === 'stats') {
      await interaction.deferReply();
      const refOpt = interaction.options.getString('appareil');
      const days = interaction.options.getInteger('jours') || config.historyWindowDays;

      const allDevices = store.listDevices();
      if (allDevices.length === 0) {
        await interaction.editReply({ content: "Aucun appareil n'est encore surveillé. Utilise `/appareil ajouter`." });
        return;
      }

      const targets = refOpt
        ? allDevices.filter((d) => d.ref.toUpperCase() === refOpt.trim().toUpperCase())
        : allDevices;

      if (targets.length === 0) {
        await interaction.editReply({ content: `⚠️ Appareil \`${refOpt}\` introuvable.` });
        return;
      }

      const replyPayload = await buildStatsReply(targets, days);
      await interaction.editReply(replyPayload);
      return;
    }

    // --- /historique <appareil> [limite] ---
    if (interaction.commandName === 'historique') {
      await interaction.deferReply();
      const refOpt = interaction.options.getString('appareil', true).trim().toUpperCase();
      const limit = interaction.options.getInteger('limite') || 10;

      const device = store.getDevice(refOpt);
      if (!device) {
        await interaction.editReply({ content: `⚠️ Appareil \`${refOpt}\` introuvable.` });
        return;
      }

      const rows = store.getRecentHistory(device.ref, limit);
      const embed = buildHistoryEmbed(device, rows, limit);
      await interaction.editReply({ embeds: [embed] });
      return;
    }

    // --- /exporter <appareil> [jours] [format] ---
    if (interaction.commandName === 'exporter') {
      await interaction.deferReply();
      const refOpt = interaction.options.getString('appareil', true).trim().toUpperCase();
      const days = interaction.options.getInteger('jours') || config.historyWindowDays;
      const format = interaction.options.getString('format') || 'csv';

      const device = store.getDevice(refOpt);
      if (!device) {
        await interaction.editReply({ content: `⚠️ Appareil \`${refOpt}\` introuvable.` });
        return;
      }

      const since = new Date(Date.now() - days * 24 * 60 * 60 * 1000);
      const stats = computeUptimeStats(device.ref, since, { store });
      const dateTag = new Date().toISOString().slice(0, 10);

      if (format === 'markdown') {
        const buf = buildMarkdownReport(device, stats, days);
        const file = new AttachmentBuilder(buf, { name: `rapport_${device.ref}_${days}j_${dateTag}.md` });
        await interaction.editReply({
          content: `📝 Rapport d'incidents de **${device.label}** (\`${device.ref}\`) sur les **${days} derniers jours** (${stats?.incidentsCount ?? 0} incident(s)).`,
          files: [file],
        });
      } else {
        const buf = buildCsvReport(device, stats, days);
        const file = new AttachmentBuilder(buf, { name: `incidents_${device.ref}_${days}j_${dateTag}.csv` });
        await interaction.editReply({
          content: `📊 Export CSV (compatible Excel) de **${device.label}** (\`${device.ref}\`) sur les **${days} derniers jours** (${stats?.incidentsCount ?? 0} incident(s)).`,
          files: [file],
        });
      }
      return;
    }

    // --- /tester <appareil> [canal] ---
    if (interaction.commandName === 'tester') {
      if (!isAdmin(interaction.user.id)) {
        await interaction.reply({
          content: '🔒 Seul un administrateur du bot peut lancer des tests de notification.',
          flags: MessageFlags.Ephemeral,
        });
        return;
      }

      await interaction.deferReply({ flags: MessageFlags.Ephemeral });
      const refOpt = interaction.options.getString('appareil', true).trim().toUpperCase();
      const canal = interaction.options.getString('canal') || 'all';
      const device = store.getDevice(refOpt);
      if (!device) {
        await interaction.editReply({ content: `⚠️ Appareil \`${refOpt}\` introuvable.` });
        return;
      }

      const curState = store.getCurrentState(device.ref);
      const sampleData = curState?.raw || {
        ref: device.ref,
        type: device.detected_type || 'ASCENSEUR',
        building: device.building || 'Test EOtis-Watch',
        status: curState?.status || 'WORKING',
        actif: true,
      };
      const testExtra = {
        device,
        state: curState,
        effectiveStatus: curState?.status || 'WORKING',
        eventType: 'test',
      };

      const lines = [`🧪 **Rapport de test — ${device.label}** (\`${device.ref}\`)`, ''];

      if (canal === 'discord' || (canal === 'all' && device.notifyDiscord)) {
        const r = await sendDiscordAlert(sampleData, testExtra);
        lines.push(
          r.ok
            ? `• 💬 **Discord** : ✅ Envoyé (${r.sentTargets.join(', ')})`
            : `• 💬 **Discord** : ❌ ${r.errors.join(' · ') || 'Aucun destinataire Discord configuré'}`
        );
      }

      if (canal === 'sms' || (canal === 'all' && device.notifySms)) {
        const r = await sendFreeSMS(sampleData, testExtra, { isTest: true });
        if (r.skipped) {
          lines.push(`• 📱 **SMS Free Mobile** : ⚠️ ${r.reason}`);
        } else {
          const detail = r.results
            .map((x) => (x.ok ? `${x.name}: ✅ (${x.latencyMs}ms)` : `${x.name}: ❌ ${x.error}`))
            .join(', ');
          lines.push(`• 📱 **SMS Free Mobile** : ${detail}`);
        }
      }

      if (canal === 'ntfy' || (canal === 'all' && device.notifyNtfy)) {
        const r = await sendNtfyNotification(sampleData, testExtra, { isTest: true });
        lines.push(
          r.ok
            ? `• 🔔 **ntfy.sh** : ✅ HTTP ${r.status} (${r.latencyMs}ms)`
            : `• 🔔 **ntfy.sh** : ${r.skipped ? '⚠️' : '❌'} ${r.reason || r.error}`
        );
      }

      if (canal === 'webhook' || (canal === 'all' && device.notifyWebhook)) {
        const r = await sendWebhookNotification(sampleData, testExtra, { isTest: true });
        lines.push(
          r.ok
            ? `• 🔗 **Webhook** : ✅ HTTP ${r.status} (${r.latencyMs}ms)`
            : `• 🔗 **Webhook** : ${r.skipped ? '⚠️' : '❌'} ${r.reason || r.error}`
        );
      }

      if (lines.length === 2) {
        lines.push('Aucun canal activé sur cet appareil. Active au moins un canal avec `/appareil modifier`.');
      }

      await interaction.editReply({ content: lines.join('\n') });
      return;
    }

    // --- /sante ---
    if (interaction.commandName === 'sante') {
      await interaction.deferReply();
      const embed = buildHealthEmbed({
        schedulerStatus: scheduler.getStatus(),
        apiMetrics,
        dbStats: store.getDbStats(),
        cacheStats: getCacheStats(),
        cfg: config,
        devices: store.listDevices(),
      });
      await interaction.editReply({ embeds: [embed] });
      return;
    }

    // --- /appareil (liste / ajouter / modifier / retirer) ---
    if (interaction.commandName === 'appareil') {
      const sub = interaction.options.getSubcommand();

      if (sub === 'liste') {
        const devices = store.listDevices();
        const statesMap = store.getAllCurrentStates();
        await interaction.reply({ embeds: [buildDevicesListEmbed(devices, statesMap)] });
        return;
      }

      if (!isAdmin(interaction.user.id)) {
        await interaction.reply({
          content: '🔒 Seul un administrateur du bot (`DISCORD_USER_ID` / `ADMIN_USER_IDS`) peut modifier les appareils.',
          flags: MessageFlags.Ephemeral,
        });
        return;
      }

      if (sub === 'ajouter') {
        await interaction.deferReply();
        const ref = interaction.options.getString('ref', true).trim().toUpperCase();
        const customLabel = interaction.options.getString('nom')?.trim() || null;
        const typeOverride = interaction.options.getString('type') || 'auto';
        const notifyDiscord = interaction.options.getBoolean('discord') ?? true;
        const discordChannel = interaction.options.getChannel('salon_discord');
        const notifySms = interaction.options.getBoolean('sms') ?? false;
        const smsTargets = interaction.options.getString('sms_destinataires')?.trim() || null;
        const notifyNtfy = interaction.options.getBoolean('ntfy') ?? false;
        const ntfyTopic = interaction.options.getString('ntfy_topic')?.trim() || null;
        const rawWebhookUrl = interaction.options.getString('webhook_url')?.trim() || null;
        const webhookSecret = interaction.options.getString('webhook_secret')?.trim() || null;
        const activeDays = interaction.options.getString('jours') || 'all';
        const notifyMode = interaction.options.getString('mode_alertes') || 'all';
        const checkIntervalMinutes = interaction.options.getInteger('intervalle') ?? null;

        const urlCheck = validateWebhookUrl(rawWebhookUrl);
        if (!urlCheck.ok) {
          await interaction.editReply({ content: `❌ ${urlCheck.error}` });
          return;
        }
        const webhookOpt = interaction.options.getBoolean('webhook');
        const notifyWebhook = webhookOpt !== null ? webhookOpt : Boolean(urlCheck.url);

        let candidates;
        try {
          candidates = await fetchDeviceCandidates(ref);
        } catch (err) {
          await interaction.editReply({
            content: `❌ Impossible de valider la référence \`${ref}\` sur E-Otis Line : ${err.message}`,
          });
          return;
        }

        if (!candidates || candidates.length === 0) {
          await interaction.editReply({
            content: `❌ Aucun appareil trouvé sur E-Otis Line pour la référence \`${ref}\`.`,
          });
          return;
        }

        const live = candidates[0];
        const kind = resolveDeviceKind({
          typeOverride,
          apiType: live.type,
          unitPosition: live.unitPosition,
          label: customLabel,
        });
        const label = customLabel || `${kind.label} ${ref}`;

        const saved = store.upsertDevice({
          ref,
          otisId: typeof live.id === 'number' ? live.id : null,
          label,
          type: typeOverride,
          detectedType: live.type || null,
          building: live.building || null,
          unitPosition: live.unitPosition || null,
          notifyDiscord,
          discordChannelId: discordChannel?.id || null,
          notifySms,
          smsTargets,
          notifyNtfy,
          ntfyTopic,
          notifyWebhook,
          webhookUrl: urlCheck.url,
          webhookSecret,
          activeDays,
          notifyMode,
          checkIntervalMinutes,
          paused: false,
        });

        clearLiveCache(ref);
        const checkRes = await checkDevice(saved, { manual: true, force: true, store });
        scheduler.triggerDeviceSoon(ref);

        const dupNote =
          candidates.length > 1
            ? `\n⚠️ *Note : cette référence correspond à ${candidates.length} appareils Otis ; le premier (ID \`${live.id}\`) a été retenu.*`
            : '';

        const { embed, files } = await buildDeviceEmbed(live, {
          device: store.getDevice(ref) || saved,
          state: checkRes.state,
          effectiveStatus: checkRes.effectiveStatus,
        });

        await interaction.editReply({
          content: `✅ Appareil **${label}** (\`${ref}\` · ${kind.emoji} ${kind.label}) ajouté à la surveillance !${dupNote}`,
          embeds: [embed],
          components: [buildButtons(ref)],
          files,
        });
        return;
      }

      if (sub === 'modifier') {
        const ref = interaction.options.getString('appareil', true).trim().toUpperCase();
        const existing = store.getDevice(ref);
        if (!existing) {
          await interaction.reply({ content: `⚠️ Appareil \`${ref}\` introuvable.`, flags: MessageFlags.Ephemeral });
          return;
        }

        const patch = { ref: existing.ref };
        const nom = interaction.options.getString('nom');
        if (nom !== null) patch.label = nom.trim();
        const type = interaction.options.getString('type');
        if (type !== null) patch.type = type;
        const discord = interaction.options.getBoolean('discord');
        if (discord !== null) patch.notifyDiscord = discord;
        const discordChannel = interaction.options.getChannel('salon_discord');
        if (discordChannel !== null) patch.discordChannelId = discordChannel.id;
        const sms = interaction.options.getBoolean('sms');
        if (sms !== null) patch.notifySms = sms;
        const smsTargets = interaction.options.getString('sms_destinataires');
        if (smsTargets !== null) patch.smsTargets = smsTargets.trim() === '-' ? null : smsTargets.trim();
        const ntfy = interaction.options.getBoolean('ntfy');
        if (ntfy !== null) patch.notifyNtfy = ntfy;
        const topic = interaction.options.getString('ntfy_topic');
        if (topic !== null) patch.ntfyTopic = topic.trim() === '-' ? null : topic.trim();

        const rawWebhookUrl = interaction.options.getString('webhook_url');
        if (rawWebhookUrl !== null) {
          if (rawWebhookUrl.trim() === '-') {
            patch.webhookUrl = null;
            patch.notifyWebhook = false;
          } else {
            const urlCheck = validateWebhookUrl(rawWebhookUrl);
            if (!urlCheck.ok) {
              await interaction.reply({ content: `❌ ${urlCheck.error}`, flags: MessageFlags.Ephemeral });
              return;
            }
            patch.webhookUrl = urlCheck.url;
            patch.notifyWebhook = true;
          }
        }
        const webhookOpt = interaction.options.getBoolean('webhook');
        if (webhookOpt !== null) patch.notifyWebhook = webhookOpt;

        const webhookSecret = interaction.options.getString('webhook_secret');
        if (webhookSecret !== null) patch.webhookSecret = webhookSecret.trim() === '-' ? null : webhookSecret.trim();

        const activeDays = interaction.options.getString('jours');
        if (activeDays !== null) patch.activeDays = activeDays;
        const notifyMode = interaction.options.getString('mode_alertes');
        if (notifyMode !== null) patch.notifyMode = notifyMode;
        const interval = interaction.options.getInteger('intervalle');
        if (interval !== null) patch.checkIntervalMinutes = interval === 0 ? null : interval;
        const pause = interaction.options.getBoolean('pause');
        if (pause !== null) patch.paused = pause;

        const updated = store.upsertDevice(patch);
        if (!updated.paused) scheduler.triggerDeviceSoon(updated.ref);

        const kind = resolveDeviceKind({
          typeOverride: updated.type_override,
          apiType: updated.detected_type,
          unitPosition: updated.unit_position,
          label: updated.label,
        });

        let webhookDisplay = updated.notifyWebhook ? 'oui' : 'non';
        if (updated.webhook_url) {
          try {
            webhookDisplay += ` (${new URL(updated.webhook_url).hostname})`;
          } catch {
            // Ignorer
          }
        }

        await interaction.reply({
          content:
            `✅ Appareil **${updated.label}** (\`${updated.ref}\`) mis à jour :\n` +
            `• Type : ${kind.emoji} ${kind.label} (\`${updated.type_override}\`)\n` +
            `• Canaux : Discord=${updated.notifyDiscord ? (updated.discord_channel_id ? `oui (<#${updated.discord_channel_id}>)` : 'oui') : 'non'}` +
            ` · SMS=${updated.notifySms ? (updated.sms_targets ? `oui [${updated.sms_targets}]` : 'oui (tous)') : 'non'}` +
            ` · ntfy=${updated.notifyNtfy ? 'oui' : 'non'}` +
            ` · Webhook=${webhookDisplay}\n` +
            `• Filtres : jours=\`${updated.active_days}\` · alertes=\`${updated.notify_mode}\` · intervalle=${updated.check_interval_minutes ? `${updated.check_interval_minutes} min` : 'adaptatif'}\n` +
            `• Surveillance : ${updated.paused ? '⏸️ En pause' : '▶️ Active'}\n` +
            `*Astuce : lance \`/tester appareil:${updated.ref}\` pour vérifier immédiatement tes canaux !*`,
          flags: MessageFlags.Ephemeral,
        });
        return;
      }

      if (sub === 'retirer') {
        const ref = interaction.options.getString('appareil', true).trim().toUpperCase();
        const deleteHistory = interaction.options.getBoolean('supprimer_historique') ?? false;
        const existing = store.getDevice(ref);
        if (!existing) {
          await interaction.reply({ content: `⚠️ Appareil \`${ref}\` introuvable.`, flags: MessageFlags.Ephemeral });
          return;
        }

        store.removeDevice(ref, { deleteHistory });
        clearLiveCache(ref);
        scheduler.removeDeviceSchedule(ref);

        await interaction.reply({
          content:
            `🗑️ Appareil **${existing.label}** (\`${existing.ref}\`) retiré de la surveillance.` +
            (deleteHistory ? ' Son historique SQLite a été supprimé.' : ' Son historique SQLite a été conservé.'),
        });
        return;
      }
    }
  } catch (err) {
    logger.error('Erreur traitement interaction :', err.stack || err.message);
    if (interaction.isRepliable()) {
      const msg = { content: '⚠️ Une erreur interne est survenue. Consulte les logs du bot.', flags: MessageFlags.Ephemeral };
      if (interaction.deferred || interaction.replied) {
        await interaction.editReply({ content: msg.content }).catch(() => {});
      } else {
        await interaction.reply(msg).catch(() => {});
      }
    }
  }
});

// --- Arrêt propre (essentiel pour Docker / Dokploy et l'intégrité SQLite WAL) ---
let shuttingDown = false;
async function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  logger.info(`[System] Signal ${signal} reçu — arrêt propre en cours...`);
  scheduler.stop();
  statusServer.stop();
  closeHttpAgents();
  try {
    await client.destroy();
  } catch {
    // Ignorer
  }
  store.close();
  logger.info('[System] Arrêt propre terminé.');
  process.exit(0);
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('unhandledRejection', (reason) => {
  logger.error('[Process] Promesse rejetée non gérée :', reason);
});
process.on('uncaughtException', (err) => {
  logger.error('[Process] Exception non capturée :', err);
});

client.login(config.discordBotToken);
