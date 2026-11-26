# Contribuer à EOtis-Watch

Les contributions, signalements de bugs et propositions d'amélioration sont les bienvenus !

## Règles de confidentialité importantes

- **Ne publie jamais de vraies références d'appareils Otis**, d'adresses postales réelles, de tokens Discord, de topics ntfy privés, d'URLs de webhooks secrètes ou d'identifiants Free Mobile dans les issues, pull requests, tests ou commits.
- Utilise toujours des références fictives (`A1234`, `B5678`, `C9012`) et des adresses génériques (`10 Rue de l'Exemple, 75000 Paris`).

## Flux de contribution

1. Fork le dépôt [EOtis-Watch-Discord-Bot](https://github.com/Revoltman77/EOtis-Watch-Discord-Bot) et crée une branche claire (`feat/...`, `fix/...`, `docs/...`).
2. Installe les dépendances (`npm install`) sur **Node.js ≥ 22.5**.
3. Effectue tes modifications en gardant le code modulaire et sans dépendances superflues.
4. Ajoute ou mets à jour les tests dans `tests/`.
5. Vérifie que tout passe localement :
   ```bash
   npm run check
   npm test
   ```
6. Ouvre une Pull Request décrivant clairement le changement.
