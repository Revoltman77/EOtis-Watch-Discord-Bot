<div align="center">

# 🛗 EOtis-Watch `[Discord Bot]`

**Bot Discord open-source de suivi temps réel E-Otis Line (ascenseurs, portes automatiques, portails, escalators & monte-charges) : alertes multi-canaux configurables par appareil, historique SQLite, statistiques d'uptime, graphiques dark-mode, exports syndic et mini API de badges.**

[![Node.js](https://img.shields.io/badge/Node.js-22.5%2B%20%7C%2024-339933?logo=node.js&logoColor=white)](https://nodejs.org/)
[![discord.js](https://img.shields.io/badge/discord.js-v14-5865F2?logo=discord&logoColor=white)](https://discord.js.org/)
[![SQLite](https://img.shields.io/badge/SQLite-node%3Asqlite-003B57?logo=sqlite&logoColor=white)](https://nodejs.org/api/sqlite.html)
[![Docker](https://img.shields.io/badge/Docker-Ready-2496ED?logo=docker&logoColor=white)](./Dockerfile)
[![CI](https://github.com/Revoltman77/EOtis-Watch-Discord-Bot/actions/workflows/ci.yml/badge.svg)](https://github.com/Revoltman77/EOtis-Watch-Discord-Bot/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](./LICENSE)

[Fonctionnalités](#-fonctionnalités) •
[Modes & Statuts](#️-modes-dappareils--statuts) •
[Commandes](#-commandes-discord) •
[Installation](#-installation) •
[Canaux d'alerte](#-canaux-de-notification) •
[API & Badges](#-mini-api-http--badges-svg-optionnel) •
[Configuration](#️-référence-env) •
[Migration v1](#-migration-depuis-une-base-v1-zéro-perte)

</div>

---

## ✨ Fonctionnalités

- **100 % pilotable depuis Discord** — Ajoute, modifie, mets en pause ou retire des appareils directement via `/appareil` avec test en direct sur E-Otis Line et **autocomplete dynamique** (aucune ligne de code à éditer).
- **Tous les équipements E-Otis Line pris en charge** — Détection automatique du type (+ surcharge manuelle) avec les **9 icônes SVG officielles** et les bons accords en français :
  - 🛗 **Ascenseurs** (`ASCENSEUR`)
  - 🚪 **Portes automatiques** (`PORTE`, `PORTIS Pte`)
  - 🚧 **Portails / accès parking** (`PORTAIL` ou surcharge `portal`)
  - 🪜 **Escalators & trottoirs roulants** (`ESCALATOR`)
  - 📦 **Monte-charges** (`MC NON ACC`)
- **Toutes les infos utiles d'E-Otis Line** — Statut officiel (`WORKING`, `PENDING_INTERV`, `STOPPED` + détection fin de contrat `actif: false`), motifs traduits automatiquement (`door_issue`, `noise`, `light_issue`…), planification Otis (`ht1` + `interventionDelay` + reprise estimée), étape de réparation (`repairStep`), **commentaire Otis (`comment`)**, **dernière action du technicien (`lastJobRemarks`)**, position (`unitPosition`) et durée exacte d'indisponibilité.
- **Alertes multi-canaux configurables individuellement par appareil** :
  - 💬 **Discord** (DM privé et/ou salon dédié différent par appareil)
  - 📱 **SMS Free Mobile** (**1 ou plusieurs lignes/numéros**, filtrables par appareil + mode Ne Pas Déranger SMS la nuit)
  - 🔔 **[ntfy.sh](https://ntfy.sh)** (notifications push discrètes sur PC navigateur ou mobile, topic dédié & token privé optionnel)
  - 🔗 **Webhooks personnalisés par appareil** (aucun par défaut — pointe vers ton propre domaine, Home Assistant, n8n, Make ou un webhook Discord, avec signature **HMAC-SHA256** optionnelle)
- **Filtres fins & automatisations** :
  - Jours actifs par appareil (`7j/7`, `Lun–Ven` uniquement pour un appareil de bureau, ou `Sam–Dim`)
  - Filtre d'événements par appareil (`tout`, `changements d'état seuls`, `pannes seules`)
  - Commande `/tester` pour valider instantanément chaque canal avec code HTTP et latence
  - **Export `/exporter`** en **CSV compatible Excel** ou **rapport Markdown prêt pour le syndic / bailleur**
  - **Bilan périodique automatique** (`weekly` / `monthly`) et **rappel d'incident prolongé** (optionnels)
- **Statistiques & graphiques dark-mode** — Disponibilité `%`, temps fonctionnel/arrêté, nombre de pannes, **MTTR** (durée moyenne d'une panne), **MTBF** (temps moyen entre pannes), panne la plus longue, série sans panne actuelle et frise chronologique PNG avec axe de dates.
- **Conçu pour consommer un minimum de données & de RAM** :
  - Client HTTP natif `node:https` **zéro-dépendance** (Keep-Alive TLS partagé + compression `gzip/deflate/br` + retries backoff)
  - **Polling adaptatif** : rapide en panne (`10 min`), normal en journée (`20 min`), ralenti en heures creuses (`60 min`)
  - Miniatures PNG 8-bit ultra-légères (**~1,7 Ko**) et graphiques compressés (**~15 Ko**), + **`ECO_MODE=true`** (0 Ko d'image)
  - Base SQLite (`node:sqlite` natif, 0 compilation C++) en mode WAL avec snapshots compactés (`-60%`) et purge automatique des logs & historiques
  - Seulement **3 dépendances npm** (`discord.js`, `dotenv`, `sharp`), compatible Linux **x64 & ARM64** (Raspberry Pi, mini-PC, VPS, Docker/Dokploy)

---

## 🎛️ Modes d'appareils & Statuts

### Types d'équipements supportés

| Mode (`type`) | Détection API E-Otis Line | Emoji | Icônes SVG officielles | Exemples |
| :--- | :--- | :---: | :--- | :--- |
| `auto` *(défaut)* | Détection automatique | — | Selon le type détecté | Recommandé |
| `elevator` | `ASCENSEUR`, `DIVERS` | 🛗 | `elevator-{STATUT}.svg` | Ascenseur d'immeuble |
| `door` | `PORTE`, `PORTIS Pte` | 🚪 | `doors-{STATUT}.svg` | Porte automatique, sas |
| `portal` | `PORTAIL` ou mot-clé *Portail* | 🚧 | `doors-{STATUT}.svg` | Portail parking / garage |
| `escalator` | `ESCALATOR`, `TROTTOIR` | 🪜 | `escalator-{STATUT}.svg` | Escalator, tapis roulant |
| `freight` | `MC NON ACC`, `MONTE-CHARGE` | 📦 | `elevator-{STATUT}.svg` | Monte-charge |

### Statuts détectés

| Statut | Badge | Catégorie stats | Comportement |
| :--- | :--- | :---: | :--- |
| `WORKING` | 🟢 En fonctionnement | `up` | Fonctionnement normal (affiche la durée de la panne résolue au retour) |
| `PENDING_INTERV` | 🟠 Intervention demandée | `down` | Signalement ouvert, affiche motif traduit, créneau Otis et délai |
| `STOPPED` | 🔴 À l'arrêt | `down` | Appareil arrêté, affiche motif, étape de réparation, commentaire Otis et reprise estimée |
| `NO_CONTRACT` | ⚫ Hors contrat Otis | `unknown` | Détecté automatiquement quand `actif: false` |
| *Inconnu* | ⚪ Statut inconnu | `unknown` | Repli propre sans plantage |

> **Suivi des mises à jour en cours de panne** : si un appareil reste `STOPPED` ou `PENDING_INTERV` mais qu'Otis met à jour l'étape de réparation, le commentaire ou la date estimée de reprise, le bot envoie un encart **« 🆕 Mise à jour détectée »** **sans réinitialiser la durée totale de l'incident**.

---

## 💬 Commandes Discord

Toutes les commandes disposent d'un **autocomplete dynamique** sur tes appareils (aucune limite à 25 choix statiques et aucun redémarrage requis après ajout).

| Commande | Description | Accès |
| :--- | :--- | :---: |
| `/status [appareil] [forcer]` | État en direct d'un ou de tous les appareils (+ vue globale synthétique si plusieurs) | Tous* |
| `/stats [appareil] [jours]` | Disponibilité `%`, MTTR, MTBF, série sans panne, dernier incident + graphique PNG | Tous* |
| `/historique <appareil> [limite]` | Journal chronologique des derniers statuts, pannes et étapes de réparation | Tous* |
| `/exporter <appareil> [jours] [format]` | Télécharge un fichier **CSV (Excel FR)** ou un **rapport Markdown** prêt pour le syndic | Tous* |
| `/appareil liste` | Liste tous les appareils surveillés, leurs canaux actifs et leurs filtres | Tous* |
| `/appareil ajouter <ref> [...]` | Vérifie la référence sur E-Otis Line et l'ajoute avec ses préférences | Admin |
| `/appareil modifier <appareil> [...]` | Modifie à chaud nom, type, Discord/salon, SMS, ntfy, webhook, jours, mode, pause | Admin |
| `/appareil retirer <appareil> [...]` | Retire un appareil (l'historique SQLite est conservé par défaut) | Admin |
| `/tester <appareil> [canal]` | Teste Discord, SMS Free, ntfy ou Webhook et retourne le code HTTP + latence | Admin |
| `/sante` | Uptime du bot, mode polling (jour/nuit/éco), canaux actifs, trafic réseau et taille SQLite | Tous* |

*\* Si `PRIVATE_MODE=true`, seules les personnes dans `DISCORD_USER_ID`, `ADMIN_USER_IDS` ou `ALLOWED_USER_IDS` peuvent utiliser le bot.*

Chaque alerte et carte `/status` dispose également de 3 boutons rapides : **`🔄 Actualiser`**, **`📊 Stats 30j`** et **`🌐 E-Otis Line`**.

---

## 🚀 Installation

### 1. Créer le bot Discord (2 minutes)

1. Va sur le [Discord Developer Portal](https://discord.com/developers/applications) → **New Application** → onglet **Bot** → **Reset Token** pour récupérer ton `DISCORD_BOT_TOKEN`.
2. **Aucun Privileged Intent requis** : le bot fonctionne uniquement avec `Guilds` et `DirectMessages` (pas besoin d'activer *Message Content Intent*).
3. Dans **OAuth2 → URL Generator** : coche `bot` et `applications.commands`, puis les permissions *Send Messages*, *Embed Links*, *Attach Files*, et invite le bot sur ton serveur (ou garde un serveur privé pour tes commandes slash et tes DM).
4. Active le *Mode développeur* dans Discord (Paramètres → Avancés) → clic droit sur ton profil → **Copier l'identifiant** (`DISCORD_USER_ID`).

### 2. Option A — Docker / Dokploy (recommandé)

```bash
git clone https://github.com/Revoltman77/EOtis-Watch-Discord-Bot.git
cd EOtis-Watch-Discord-Bot
cp .env.example .env
# Renseigne au minimum DISCORD_BOT_TOKEN et DISCORD_USER_ID dans .env
docker compose up -d --build
```

**Sur Dokploy** :
1. Crée un service **Docker Compose** lié à `Revoltman77/EOtis-Watch-Discord-Bot` (branche `main`, `Compose Path: ./docker-compose.yml`).
2. Renseigne tes variables dans l'onglet **Environment** (`DISCORD_BOT_TOKEN`, `DISCORD_USER_ID`, et tes options Free Mobile / ntfy / etc.).
3. Déploie puis ajoute tes appareils directement sur Discord avec `/appareil ajouter ref:<REFERENCE>` (ou via `DEVICES_JSON` / `/app/data/devices.json`).

### 3. Option B — Node.js en local / Linux (x64 & ARM64)

Prérequis : **Node.js ≥ 22.5** (Node 24 recommandé). Sous Debian/Ubuntu, installe les polices système pour le rendu texte des graphiques :

```bash
sudo apt-get update && sudo apt-get install -y fontconfig fonts-dejavu-core
git clone https://github.com/Revoltman77/EOtis-Watch-Discord-Bot.git
cd EOtis-Watch-Discord-Bot
npm install --omit=dev
cp .env.example .env
nano .env
npm start
```

<details>
<summary>Exemple de service <code>systemd</code> pour démarrage automatique sous Linux</summary>

```ini
[Unit]
Description=EOtis-Watch Discord Bot
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
WorkingDirectory=/opt/eotis-watch
ExecStart=/usr/bin/node bot.js
Restart=on-failure
RestartSec=10
Environment=NODE_ENV=production

[Install]
WantedBy=multi-user.target
```

</details>

---

## 🔔 Canaux de notification

Chaque appareil possède ses propres réglages indépendants : tu peux par exemple activer **SMS Free uniquement** sur un appareil (`discord:false sms:true`), **Discord + ntfy uniquement du lundi au vendredi** sur un autre (`jours:weekdays`), et un **webhook vers ton domaine** sur un troisième.

### 💬 Discord (DM et/ou Salons)
- DM automatique vers `DISCORD_USER_ID` (`DISCORD_SEND_DM=true`)
- Salon global optionnel (`DISCORD_ALERT_CHANNEL_ID`) **et/ou** salon dédié par appareil (`salon_discord` dans `/appareil modifier`)

### 📱 SMS Free Mobile (1 ou plusieurs destinataires)
Active l'option gratuite **Notifications par SMS** dans ton Espace Abonné Free Mobile, puis configure :

```env
# Mode simple (1 ligne = profil "default")
FREE_MOBILE_USER=12345678
FREE_MOBILE_PASS=VOTRE_CLE_API

# OU / ET mode multi-destinataires ("nom:user:pass,nom2:user2:pass2")
FREE_MOBILE_RECIPIENTS=moi:12345678:CLE_1,famille:87654321:CLE_2

# Optionnel : bloque les SMS la nuit tout en gardant Discord/ntfy/Webhook
SMS_QUIET_HOURS=23:00-07:00
```

Tu choisis ensuite par appareil qui reçoit les SMS :
```text
/appareil modifier appareil:A1234 sms:true sms_destinataires:moi,famille
```

### 🔔 ntfy.sh (push discret PC / mobile)
```env
NTFY_SERVER=https://ntfy.sh
NTFY_TOPIC=mon-topic-secret
# Optionnel pour un serveur ntfy privé ou topic protégé :
NTFY_TOKEN=tk_...
```
Chaque appareil peut aussi avoir son propre `ntfy_topic` via `/appareil modifier`.

### 🔗 Webhooks personnalisés par appareil (aucun par défaut)
Branche n'importe quel appareil sur **ton propre domaine**, Home Assistant, n8n, Make ou un webhook Discord :

```text
/appareil modifier appareil:B5678 webhook_url:https://mon-domaine.fr/webhooks/portail webhook_secret:mon_secret
```

- Si l'URL est un webhook Discord (`discord.com/api/webhooks/...`), le message est envoyé sous forme d'embed Discord prêt à l'emploi.
- Sinon, EOtis-Watch envoie un `POST` JSON signé en **HMAC-SHA256** (`X-EOtisWatch-Signature: sha256=<hex>`).

<details>
<summary>Exemple de vérification de la signature HMAC-SHA256 côté serveur (Node.js)</summary>

```js
import crypto from 'node:crypto';

export function verifyEOtisWatchSignature(rawBody, signatureHeader, secret) {
  if (!signatureHeader || !secret) return false;
  const expected = 'sha256=' + crypto.createHmac('sha256', secret).update(rawBody, 'utf-8').digest('hex');
  const a = Buffer.from(signatureHeader);
  const b = Buffer.from(expected);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}
```

</details>

Utilise ensuite **`/tester appareil:B5678 canal:webhook`** pour vérifier instantanément le statut HTTP et la latence !

---

## 🌐 Mini API HTTP & Badges SVG (optionnel)

Désactivée par défaut (`STATUS_API_PORT=0`). Définis un port (ex. `STATUS_API_PORT=3080`) pour exposer un micro-serveur HTTP natif sans dépendance :

| Endpoint | Description | Auth |
| :--- | :--- | :---: |
| `GET /health` | Healthcheck JSON (`ok`, `uptimeSeconds`, `devicesCount`) pour Uptime Kuma / Dokploy | Libre |
| `GET /api/status` | État JSON + dispo 30j de tous les appareils (Home Assistant, dashboards…) | `STATUS_API_TOKEN`* |
| `GET /api/status/<REF>` | État JSON détaillé d'un appareil précis | `STATUS_API_TOKEN`* |
| `GET /badge/<REF>.svg` | Badge SVG dynamique (`Ascenseur A \| Fonctionnel`) intégrable partout | Libre |

*\* En-tête `Authorization: Bearer <STATUS_API_TOKEN>` ou paramètre `?token=<STATUS_API_TOKEN>` si défini.*

---

## ⚙️ Référence `.env`

Consulte [.env.example](./.env.example) pour le modèle complet commenté. Principaux paramètres d'économie de données :

| Variable | Défaut | Rôle |
| :--- | :---: | :--- |
| `CHECK_INTERVAL_MINUTES` | `20` | Intervalle normal quand l'appareil fonctionne |
| `CHECK_INTERVAL_INCIDENT_MINUTES` | `10` | Intervalle rapide dès qu'une panne / intervention est active |
| `QUIET_HOURS` / `CHECK_INTERVAL_NIGHT_MINUTES` | `00:00-06:00` / `60` | Ralentit les vérifications la nuit (appareils sains uniquement) |
| `ECO_MODE` | `false` | `true` désactive les miniatures PNG Discord (`0 Ko` d'image) |
| `MANUAL_CACHE_SECONDS` | `60` | Cache anti-spam pour `/status` et le bouton *Actualiser* |
| `LOG_HEARTBEAT` | `false` | Évite le spam de logs quand rien n'a changé (`-98%` de volume) |
| `LOG_RETENTION_DAYS` | `14` | Purge automatique des anciens fichiers `.log` (`0` = infini) |
| `HISTORY_RETENTION_DAYS` | `365` | Purge automatique de l'historique expiré tout en gardant le point de contexte (`0` = infini) |
| `DIGEST_SCHEDULE` / `DIGEST_HOUR` | `off` / `9` | Bilan automatique `weekly` (lundi) ou `monthly` (1er du mois) |
| `STALE_INCIDENT_REMINDER_HOURS` | `0` | Rappel automatique si un incident reste bloqué sans évolution pendant X heures |

---

## 🔄 Migration depuis une base v1 (zéro perte)

Si tu utilises déjà une base `history.sqlite` de la v1 :

1. Monte ton dossier existant vers `/app/data` (ou renseigne `DATA_HOST_PATH` / `DB_PATH`).
2. Au premier démarrage, EOtis-Watch v2 :
   - crée automatiquement une sauvegarde de sécurité `history.sqlite.v1.bak` ;
   - ajoute les nouvelles tables/colonnes sans modifier ni effacer ton historique existant ;
   - importe automatiquement tous tes appareils présents en base (et synchronise `devices.json` ou `/app/data/devices.json` s'il existe) ;
   - reste compatible avec les anciens boutons **Actualiser** déjà présents dans tes anciens messages Discord !

---

## 🗂️ Architecture du projet

```text
EOtis-Watch-Discord-Bot/
├── bot.js                        Point d'entrée Discord, commandes, boutons & arrêt propre
├── src/
│   ├── config.js                 Chargement .env, multi-SMS Free, heures creuses, seed devices
│   ├── devices.js                Modèle métier (5 types, 9 icônes SVG, traductions i18n, compactage)
│   ├── api.js                    Client HTTP natif (Keep-Alive TLS, gzip/br, retries, télémétrie)
│   ├── db.js                     SQLite natif (node:sqlite), WAL, migration auto v1->v2, maintenance
│   ├── monitor.js                Détection fine des transitions & mises à jour d'incidents
│   ├── scheduler.js              Ordonnanceur adaptatif (jour/nuit/panne/jours actifs/digest/rappels)
│   ├── stats.js                  Calcul uptime %, MTTR, MTBF, série sans panne, incidents
│   ├── charts.js                 Graphiques dark-mode PNG 8-bit avec axe de dates (sharp)
│   ├── assets.js                 Conversion & cache disque des 9 miniatures SVG -> PNG (~1,7 Ko)
│   ├── embeds.js                 Embeds Discord (/status, /historique, /appareil, /sante)
│   ├── statsEmbed.js             Embed enrichi pour /stats
│   ├── commands.js               Déclaration des commandes slash avec autocomplete dynamique
│   ├── export.js                 Exports CSV (Excel BOM) et rapports Markdown syndic
│   ├── sms.js & smsMessages.js   SMS Free Mobile multi-destinataires + Ne Pas Déranger
│   ├── ntfy.js                   Notifications push JSON UTF-8 ntfy.sh
│   ├── webhook.js                Webhooks personnalisés par appareil + signature HMAC-SHA256
│   ├── statusServer.js           Mini API HTTP JSON + Badges SVG optionnelle
│   └── logger.js                 Logs par niveau avec rotation & purge automatique
├── scripts/                      Scripts utilitaires (add-past-incident, fix-state-start-time…)
├── tests/                        Suite de tests automatisés (node:test)
├── Dockerfile & docker-compose.yml
└── .github/workflows/ci.yml      Vérification syntaxique + tests automatiques sur Node 24
```

---

## 🛠️ Scripts & tests

```bash
npm run check   # Vérification syntaxique de tous les fichiers JS/MJS
npm test        # Exécution de la suite de tests (node:test)

# Ajouter manuellement une panne passée dans l'historique (complète /stats)
node scripts/add-past-incident.mjs A1234 15/06/2026 14:30 3 STOPPED

# Corriger l'heure de début d'un incident en cours (ex: commencé il y a 10h)
node scripts/fix-state-start-time.mjs A1234 10
```

---

## ⚖️ Avertissement

**EOtis-Watch** est un projet communautaire open-source indépendant, **non affilié, non approuvé et non soutenu par Otis Worldwide Corporation ou E-Otis Line**. Il consulte uniquement les données publiques accessibles via les références d'appareils. Merci de conserver des intervalles de vérification raisonnables afin de respecter les serveurs tiers.

---

## 📄 Licence & sécurité

- Distribué sous licence **MIT** — voir [LICENSE](./LICENSE).
- Contribuer : voir [CONTRIBUTING.md](./CONTRIBUTING.md).
- Sécurité : voir [SECURITY.md](./SECURITY.md).
