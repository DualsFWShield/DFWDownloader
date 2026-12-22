# DFWDownloader

Extension Manifest V3 pour Chrome et Firefox basée sur **Live Stream Downloader** (MIT, fichiers upstream conservant leurs notices MPL-2.0), enrichie d'un mode **Téléchargement Saison / Auto** (multi-saisons, détection automatique et Element Picker cross-frame).

## Fonctionnalités
- Détection et téléchargement multi-thread HLS (`.m3u8`), DASH (`.mpd`) et médias directs.
- Onglet **Téléchargement Saison / Auto** :
  - Détection automatique des boutons `Play`, `Épisode suivant`, listes/dropdowns `Saisons` et `Épisodes` (y compris multi-select par saison), `GO`, et sélecteur de lecteur/miroir.
  - Element Picker interactif en Shadow DOM compatible cross-origin iframes (sauvegarde par domaine dans `chrome.storage.local`).
  - Scoring réseau des flux (priorise master `.m3u8` > variant `.m3u8` > `.mpd` > vidéo directe), fallback miroir, sous-dossiers par saison, ignore les épisodes déjà téléchargés.
  - Pause automatique en présence d'un challenge anti-bot / CAPTCHA (jamais contourné) avec reprise automatique dès que la lecture démarre.

## Structure
- `manifest.json` — Manifest MV3 Chrome / Edge / Chromium.
- `manifest-firefox.json` — Manifest MV3 Firefox (`browser_specific_settings.gecko`).
- `worker.js`, `context.js`, `network/`, `plugins/`, `data/`, `_locales/`, `mcp/` — Code source de l'extension.
- `scripts/verify.mjs` — Vérifications syntaxiques, manifests, CSP HTML et tests unitaires Node.js.
- `scripts/build.mjs` — Build sans dépendance (`dist/chrome/`, `dist/firefox/`, `.zip`, `.crx`, `.xpi`) avec vérification `--verify`.
- `.github/workflows/build.yml` — Workflow GitHub Actions (CI + artifacts + releases sur tags `v*`).

## Serveur MCP
L'extension expose 6 outils JSON-RPC 2.0 / MCP pour pilotage externe : `find_media`, `download_media`, `inspect_season_page`, `manage_season_profile`, `open_season_downloader` et `pilot_season_page`.
- Documentation complète et exemples : [mcp/README.md](mcp/README.md)
- Schéma des outils : [mcp/mcp.json](mcp/mcp.json)
- Exemples de réponses : [mcp/mcp.output](mcp/mcp.output)

## Build local (Node.js ≥ 22)
```bash
npm run verify
npm run build:verify
```

Sorties générées dans `dist/` :
- `dist/chrome/` — Extension Chrome décompressée.
- `dist/firefox/` — Extension Firefox décompressée.
- `dist/DFWDownloader-v<version>-chrome.zip` — Archive ZIP Chrome.
- `dist/DFWDownloader-v<version>-chrome.crx` — Paquet CRX3 signé.
- `dist/DFWDownloader-v<version>-firefox.zip` — Archive ZIP Firefox.
- `dist/DFWDownloader-v<version>-firefox.xpi` — Paquet WebExtension Firefox.

## Installation
- **Chrome / Edge / Brave** : `chrome://extensions` → Mode développeur → Charger l'extension non empaquetée → sélectionner `dist/chrome/`.
- **Firefox** : `about:debugging#/runtime/this-firefox` → Charger un module complémentaire temporaire → sélectionner `dist/firefox/manifest.json` (ou utiliser `.xpi` signé via AMO pour une installation permanente).

## GitHub Actions & Releases
- Chaque `push` / `pull_request` sur `main` ou `master` (ou déclenchement manuel `workflow_dispatch`) exécute `verify.mjs` puis `build.mjs --verify` et publie les artifacts `chrome-packages`, `firefox-packages`, `chrome-unpacked` et `firefox-unpacked`.
- Chaque `push` sur `main`/`master`, tag `v*` ou déclenchement manuel publie automatiquement (ou met à jour si la version n'a pas changé) la GitHub Release `v<version>` avec les `.zip`, `.crx` et `.xpi` (ignoré sur les `pull_request`).
- Secret optionnel `CHROME_EXTENSION_KEY` (clé privée RSA-2048 au format PEM ou base64 du PEM) : permet de conserver un ID d'extension fixe pour le `.crx`. Sans ce secret, une clé éphémère est générée à chaque build.

## Licence
Distribué sous licence [MIT License](LICENSE). Les fichiers d'origine issus de `live-stream-downloader` conservent leurs mentions MPL-2.0 d'attribution.
