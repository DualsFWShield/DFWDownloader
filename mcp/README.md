# Documentation du serveur MCP — DFWDownloader

DFWDownloader expose un serveur d'outils cross-extension compatible JSON-RPC 2.0 / MCP (voir [mcp.json](mcp.json) et [mcp.output](mcp.output)).

## Découverte du schéma
Un client externe (extension passerelle / agent MCP) peut récupérer la définition des outils via `chrome.runtime.sendMessage` :

```js
const schema = await chrome.runtime.sendMessage(EXTENSION_ID, {cmd: 'mcp.json'});
const samples = await chrome.runtime.sendMessage(EXTENSION_ID, {cmd: 'mcp.output'});
```

## Connexion et format des erreurs
Ouvrir un port externe avec `chrome.runtime.connect(EXTENSION_ID)` et envoyer les commandes via `port.postMessage(...)` :

```js
const port = chrome.runtime.connect(EXTENSION_ID);
port.onMessage.addListener(msg => console.log('MCP response:', msg));
```

Toutes les erreurs retournent un format unifié :
```json
{
  "type": "error",
  "message": "No matching tab found",
  "error": "No matching tab found"
}
```
*(La clé `error` est conservée en plus de `type` / `message` pour compatibilité avec les anciens clients.)*

## Outils disponibles

| Outil MCP | `cmd` | Réponse principale | Rôle |
| --- | --- | --- | --- |
| `find_media` | `find-media` | `media-detected` | Détecte les flux vidéo/audio/HLS/DASH sur un onglet existant ou nouvellement ouvert (`stream: true` pour émission unitaire). |
| `download_media` | `download-media` | `queued` | Ouvre la fenêtre de téléchargement avec une liste d'URLs ou d'objets `{url, initiator}`. |
| `inspect_season_page` | `inspect-season-page` | `season-inspected` | Inspecte tous les frames d'une page série (saisons, épisodes, `Play`, `Épisode suivant`, `GO`, miroirs, profil sauvegardé et présence passive de CAPTCHA). |
| `manage_season_profile` | `manage-season-profile` | `season-profile` | Lit, liste, met à jour ou réinitialise les profils de sélecteurs par domaine (`season-profiles`). |
| `open_season_downloader` | `open-season-downloader` | `season-opened` | Ouvre l'onglet **Téléchargement Saison / Auto** pré-rempli (saisons, plage d'épisodes, téléchargements parallèles, modèle de nom, qualité, sélecteurs). |
| `pilot_season_page` | `pilot-season-page` | `season-action-result` | Exécute une action DOM unitaire (`read-state`, `select-season`, `select-episode`, `click-next`, `select-mirror`, `trigger-play`, `pause-media`, `highlight`). |

## Exemples d'utilisation

### 1. `find_media`
```json
{
  "cmd": "find-media",
  "query": {"url": "https://example.com/watch"},
  "open": true,
  "stream": true
}
```

### 2. `download_media`
```json
{
  "cmd": "download-media",
  "jobs": [
    {
      "url": "https://cdn.example.com/master.m3u8",
      "initiator": "https://example.com/watch"
    }
  ]
}
```

### 3. `inspect_season_page`
```json
{
  "cmd": "inspect-season-page",
  "tabId": 42
}
```

### 4. `manage_season_profile`
```json
{
  "cmd": "manage-season-profile",
  "action": "set",
  "hostname": "example-streaming.test",
  "profile": {
    "seriesTitle": "Example Series",
    "filenameTemplate": "{series.dot}.s{s}.e{e}",
    "selectors": {
      "play": {"selector": "#click_me", "mode": "button", "inIframe": false},
      "next": {"selector": "a > div.ctrl-net", "mode": "button"}
    }
  }
}
```
Actions supportées : `list`, `get`, `set`, `reset`.

### 5. `open_season_downloader`
```json
{
  "cmd": "open-season-downloader",
  "tabId": 42,
  "seasons": "all",
  "startEpisode": 1,
  "endEpisode": 12,
  "concurrency": 5,
  "quality": "highest",
  "useSubfolders": true,
  "skipExisting": true,
  "seriesTitle": "Example Series",
  "filenameTemplate": "{series.dot}.s{s}.e{e}"
}
```
`seasons` accepte `"all"` ou un tableau d'entiers (index 0-based ou numéros de saison 1-based).

### 6. `pilot_season_page`
```json
{
  "cmd": "pilot-season-page",
  "tabId": 42,
  "action": "select-season",
  "seasonIndex": 1,
  "targetEpisodeIndex": 0
}
```
Actions supportées :
- `read-state` — lit l'état courant des saisons/épisodes/miroirs et le statut `captcha`.
- `select-season` — change de saison (`seasonIndex`, `targetEpisodeIndex` optionnel).
- `select-episode` — sélectionne un épisode (`episodeIndex`).
- `click-next` — clique sur le bouton **Épisode suivant**.
- `select-mirror` — sélectionne un lecteur (`preferredMirror` ou `fallbackIndex`).
- `trigger-play` — tente de lancer la lecture (avec `allowCenterFallback` optionnel).
- `pause-media` — met en pause et coupe le son des éléments `<video>`/`<audio>`.
- `highlight` — surligne un élément par `role` ou `selector` (`inIframe` optionnel).

## Workflow recommandé pour un agent
1. Appeler `inspect_season_page` sur l'onglet série.
2. Vérifier `captcha.detected` : si `true`, demander à l'utilisateur de valider la vérification dans l'onglet avant de continuer.
3. Ajuster les sélecteurs si nécessaire via `manage_season_profile` (`action: "set"`).
4. Appeler `open_season_downloader` avec les préréglages souhaités pour ouvrir le panneau prêt à démarrer.

## Limites navigateur & sécurité
- **Dossier de destination** : l'API `showDirectoryPicker` exige une action utilisateur explicite dans la fenêtre de l'extension. `open_season_downloader` pré-remplit donc l'interface, puis l'utilisateur clique sur **Choisir dossier & Démarrer**.
- **Anti-bot / CAPTCHA** : les outils MCP ne cliquent, ne résolvent et ne contournent jamais les widgets Turnstile / reCAPTCHA / hCaptcha. Ils les signalent uniquement via `captcha.detected`.
- **ID d'extension fixe** : pour les clients Chrome cross-extension, configure le secret GitHub `CHROME_EXTENSION_KEY` afin de conserver le même `EXTENSION_ID` entre chaque build `.crx`.
