# Politique de sécurité — EOtis-Watch

## Bonnes pratiques pour les utilisateurs

- **Ne committe jamais** ton fichier `.env`, ton `devices.json`, ni ta base `data/history.sqlite`.
- Utilise un **token Discord dédié** et régénère-le immédiatement depuis le Discord Developer Portal en cas de fuite.
- Si tu exposes des **webhooks personnalisés**, configure un `webhook_secret` afin de vérifier la signature HMAC-SHA256 (`X-EOtisWatch-Signature`) côté serveur.
- Si tu actives la **mini API HTTP** (`STATUS_API_PORT`), définis un `STATUS_API_TOKEN` fort ou limite l'écoute à `127.0.0.1` derrière un reverse-proxy HTTPS.
- Active `PRIVATE_MODE=true` si le bot est présent sur un serveur partagé dont tu veux restreindre l'accès.

## Signaler une vulnérabilité

Si tu découvres une faille de sécurité, merci de ne pas publier d'exploit publiquement dans une issue.
Ouvre un rapport privé via l'onglet **Security → Advisories → Report a vulnerability** du dépôt GitHub [EOtis-Watch-Discord-Bot](https://github.com/Revoltman77/EOtis-Watch-Discord-Bot/security).
