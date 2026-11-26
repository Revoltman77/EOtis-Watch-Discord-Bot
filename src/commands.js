import { SlashCommandBuilder, REST, Routes, ChannelType } from 'discord.js';
import { config } from './config.js';
import { DEVICE_KINDS } from './devices.js';

const TYPE_CHOICES = [
  { name: 'Automatique (détecté par E-Otis Line)', value: 'auto' },
  ...Object.values(DEVICE_KINDS).map((k) => ({ name: `${k.emoji} ${k.label}`, value: k.key })),
];

const ACTIVE_DAYS_CHOICES = [
  { name: 'Tous les jours (7j/7)', value: 'all' },
  { name: 'Semaine uniquement (Lun–Ven)', value: 'weekdays' },
  { name: 'Week-end uniquement (Sam–Dim)', value: 'weekends' },
];

const NOTIFY_MODE_CHOICES = [
  { name: 'Tout (pannes, retours et mises à jour)', value: 'all' },
  { name: "Changements d'état uniquement (sans mises à jour)", value: 'status_only' },
  { name: 'Pannes et arrêts uniquement', value: 'incidents_only' },
];

export const commandsData = [
  new SlashCommandBuilder()
    .setName('status')
    .setDescription("Affiche l'état en direct d'un ou de tous les appareils surveillés")
    .addStringOption((opt) =>
      opt
        .setName('appareil')
        .setDescription('Appareil précis (laisser vide = tous)')
        .setRequired(false)
        .setAutocomplete(true)
    )
    .addBooleanOption((opt) =>
      opt
        .setName('forcer')
        .setDescription('Ignorer le cache court et interroger directement E-Otis Line')
        .setRequired(false)
    ),

  new SlashCommandBuilder()
    .setName('stats')
    .setDescription('Statistiques de disponibilité (uptime, pannes, MTTR, MTBF) et graphique')
    .addStringOption((opt) =>
      opt
        .setName('appareil')
        .setDescription('Appareil précis (laisser vide = tous)')
        .setRequired(false)
        .setAutocomplete(true)
    )
    .addIntegerOption((opt) =>
      opt
        .setName('jours')
        .setDescription(`Nombre de jours à analyser (défaut : ${config.historyWindowDays})`)
        .setRequired(false)
        .setMinValue(1)
        .setMaxValue(365)
    ),

  new SlashCommandBuilder()
    .setName('historique')
    .setDescription("Affiche les derniers événements et pannes enregistrés d'un appareil")
    .addStringOption((opt) =>
      opt.setName('appareil').setDescription('Appareil à consulter').setRequired(true).setAutocomplete(true)
    )
    .addIntegerOption((opt) =>
      opt
        .setName('limite')
        .setDescription("Nombre d'événements à afficher (défaut : 10, max : 25)")
        .setRequired(false)
        .setMinValue(1)
        .setMaxValue(25)
    ),

  new SlashCommandBuilder()
    .setName('exporter')
    .setDescription("Exporte un rapport d'incidents téléchargeable (CSV Excel ou rapport syndic)")
    .addStringOption((opt) =>
      opt.setName('appareil').setDescription('Appareil à exporter').setRequired(true).setAutocomplete(true)
    )
    .addIntegerOption((opt) =>
      opt
        .setName('jours')
        .setDescription(`Période à inclure en jours (défaut : ${config.historyWindowDays}, max : 365)`)
        .setRequired(false)
        .setMinValue(1)
        .setMaxValue(365)
    )
    .addStringOption((opt) =>
      opt
        .setName('format')
        .setDescription('Format du fichier exporté (défaut : CSV Excel)')
        .setRequired(false)
        .addChoices(
          { name: '📊 CSV (Excel / LibreOffice)', value: 'csv' },
          { name: '📝 Rapport Markdown / texte (syndic / bailleur)', value: 'markdown' }
        )
    ),

  new SlashCommandBuilder()
    .setName('tester')
    .setDescription("Envoie une notification de test sur les canaux d'un appareil (Discord, SMS, ntfy, Webhook)")
    .addStringOption((opt) =>
      opt.setName('appareil').setDescription('Appareil à tester').setRequired(true).setAutocomplete(true)
    )
    .addStringOption((opt) =>
      opt
        .setName('canal')
        .setDescription('Canal à tester (défaut : tous les canaux activés sur cet appareil)')
        .setRequired(false)
        .addChoices(
          { name: 'Tous les canaux activés', value: 'all' },
          { name: '💬 Discord', value: 'discord' },
          { name: '📱 SMS Free Mobile', value: 'sms' },
          { name: '🔔 ntfy.sh', value: 'ntfy' },
          { name: '🔗 Webhook personnalisé', value: 'webhook' }
        )
    ),

  new SlashCommandBuilder()
    .setName('appareil')
    .setDescription('Gérer les appareils surveillés et leurs préférences de notification')
    .addSubcommand((sub) =>
      sub
        .setName('liste')
        .setDescription('Liste tous les appareils configurés, leurs canaux et leurs filtres')
    )
    .addSubcommand((sub) =>
      sub
        .setName('ajouter')
        .setDescription('Ajoute un nouvel appareil E-Otis Line (testé en direct avant ajout)')
        .addStringOption((opt) =>
          opt.setName('ref').setDescription("Référence Otis de l'appareil (ex: A1234)").setRequired(true)
        )
        .addStringOption((opt) =>
          opt.setName('nom').setDescription('Nom personnalisé (ex: Ascenseur Hall A, Portail Parking)').setRequired(false)
        )
        .addStringOption((opt) =>
          opt.setName('type').setDescription("Type d'appareil (auto par défaut)").setRequired(false).addChoices(...TYPE_CHOICES)
        )
        .addBooleanOption((opt) =>
          opt.setName('discord').setDescription('Activer les alertes Discord (défaut : oui)').setRequired(false)
        )
        .addChannelOption((opt) =>
          opt
            .setName('salon_discord')
            .setDescription('Salon Discord dédié à cet appareil (optionnel)')
            .addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement)
            .setRequired(false)
        )
        .addBooleanOption((opt) =>
          opt.setName('sms').setDescription('Activer les SMS Free Mobile (défaut : non)').setRequired(false)
        )
        .addStringOption((opt) =>
          opt
            .setName('sms_destinataires')
            .setDescription('Profils Free Mobile ciblés (ex: moi,famille — vide = tous)')
            .setRequired(false)
        )
        .addBooleanOption((opt) =>
          opt.setName('ntfy').setDescription('Activer les alertes push ntfy.sh (défaut : non)').setRequired(false)
        )
        .addStringOption((opt) =>
          opt.setName('ntfy_topic').setDescription('Topic ntfy.sh spécifique à cet appareil (optionnel)').setRequired(false)
        )
        .addBooleanOption((opt) =>
          opt.setName('webhook').setDescription('Activer le webhook (défaut : non, auto si webhook_url fourni)').setRequired(false)
        )
        .addStringOption((opt) =>
          opt
            .setName('webhook_url')
            .setDescription('URL webhook personnalisée pour cet appareil (ex: https://mon-domaine.fr/hook)')
            .setRequired(false)
        )
        .addStringOption((opt) =>
          opt
            .setName('webhook_secret')
            .setDescription('Secret HMAC-SHA256 optionnel pour signer les appels webhook')
            .setRequired(false)
        )
        .addStringOption((opt) =>
          opt.setName('jours').setDescription('Jours de surveillance actifs').setRequired(false).addChoices(...ACTIVE_DAYS_CHOICES)
        )
        .addStringOption((opt) =>
          opt.setName('mode_alertes').setDescription("Types d'événements notifiés").setRequired(false).addChoices(...NOTIFY_MODE_CHOICES)
        )
        .addIntegerOption((opt) =>
          opt
            .setName('intervalle')
            .setDescription('Intervalle personnalisé en minutes (vide = adaptatif global)')
            .setRequired(false)
            .setMinValue(5)
            .setMaxValue(1440)
        )
    )
    .addSubcommand((sub) =>
      sub
        .setName('modifier')
        .setDescription("Modifie les préférences d'un appareil à chaud")
        .addStringOption((opt) =>
          opt.setName('appareil').setDescription('Appareil à modifier').setRequired(true).setAutocomplete(true)
        )
        .addStringOption((opt) => opt.setName('nom').setDescription('Nouveau nom personnalisé').setRequired(false))
        .addStringOption((opt) =>
          opt.setName('type').setDescription("Changer le type d'appareil").setRequired(false).addChoices(...TYPE_CHOICES)
        )
        .addBooleanOption((opt) => opt.setName('discord').setDescription('Alertes Discord').setRequired(false))
        .addChannelOption((opt) =>
          opt
            .setName('salon_discord')
            .setDescription('Salon Discord dédié à cet appareil')
            .addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement)
            .setRequired(false)
        )
        .addBooleanOption((opt) => opt.setName('sms').setDescription('Alertes SMS Free Mobile').setRequired(false))
        .addStringOption((opt) =>
          opt
            .setName('sms_destinataires')
            .setDescription('Profils Free Mobile (ex: moi,famille — "-" pour tous)')
            .setRequired(false)
        )
        .addBooleanOption((opt) => opt.setName('ntfy').setDescription('Alertes push ntfy.sh').setRequired(false))
        .addStringOption((opt) =>
          opt.setName('ntfy_topic').setDescription('Topic ntfy.sh dédié ("-" pour réinitialiser)').setRequired(false)
        )
        .addBooleanOption((opt) => opt.setName('webhook').setDescription('Activer/désactiver le webhook').setRequired(false))
        .addStringOption((opt) =>
          opt
            .setName('webhook_url')
            .setDescription('Lien webhook perso ("-" pour supprimer)')
            .setRequired(false)
        )
        .addStringOption((opt) =>
          opt
            .setName('webhook_secret')
            .setDescription('Secret HMAC-SHA256 du webhook ("-" pour supprimer)')
            .setRequired(false)
        )
        .addStringOption((opt) =>
          opt.setName('jours').setDescription('Jours de surveillance actifs').setRequired(false).addChoices(...ACTIVE_DAYS_CHOICES)
        )
        .addStringOption((opt) =>
          opt.setName('mode_alertes').setDescription("Types d'événements notifiés").setRequired(false).addChoices(...NOTIFY_MODE_CHOICES)
        )
        .addIntegerOption((opt) =>
          opt
            .setName('intervalle')
            .setDescription('Intervalle en minutes (0 = retour au mode adaptatif global)')
            .setRequired(false)
            .setMinValue(0)
            .setMaxValue(1440)
        )
        .addBooleanOption((opt) =>
          opt.setName('pause').setDescription('Mettre en pause la surveillance de cet appareil').setRequired(false)
        )
    )
    .addSubcommand((sub) =>
      sub
        .setName('retirer')
        .setDescription('Retire un appareil de la surveillance')
        .addStringOption((opt) =>
          opt.setName('appareil').setDescription('Appareil à retirer').setRequired(true).setAutocomplete(true)
        )
        .addBooleanOption((opt) =>
          opt
            .setName('supprimer_historique')
            .setDescription("Effacer aussi son historique SQLite (défaut : non, l'historique est conservé)")
            .setRequired(false)
        )
    ),

  new SlashCommandBuilder()
    .setName('sante')
    .setDescription('Affiche la santé du bot, le mode de polling, les canaux et la consommation de données'),
].map((c) => c.toJSON());

export async function registerCommands(token, clientId, guildId) {
  const rest = new REST({ version: '10' }).setToken(token);
  const route = guildId
    ? Routes.applicationGuildCommands(clientId, guildId)
    : Routes.applicationCommands(clientId);
  await rest.put(route, { body: commandsData });
}
