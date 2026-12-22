/**
    Season Pilot - Background monitor & popup guard for DFWDownloader
    License: MIT
*/

/* global network, open */

{
  const watchedTabs = new Map(); // tabId -> { ports: Set<Port>, listener: Function }
  const portTabs = new Map(); // Port -> Set<tabId>
  const popupGuards = new Map(); // tabId -> expiresAtMs

  const STATIC_EXT_RE = /\.(?:js|mjs|css|png|jpe?g|gif|webp|svg|woff2?|ttf|otf|ico|json|html?|xml|map)(?:[?#]|$)/i;
  const STREAM_URL_RE = /\.(?:m3u8|mpd|mp4|webm|mkv|mov|flv|m4v|ogv)(?:[?#]|$)|[?&](?:format|type)=(?:m3u8|mpd|hls|dash)/i;
  const MEDIA_CT_RE = /^(?:video\/|audio\/|application\/vnd\.apple\.mpegurl|application\/x-mpegurl|audio\/mpegurl|audio\/x-mpegurl|application\/dash\+xml)/i;

  const getHeader = (headers, target) => {
    if (!Array.isArray(headers)) {
      return '';
    }
    const found = headers.find(h => h.name && h.name.toLowerCase() === target);
    return found?.value || '';
  };

  const toSeasonEntry = d => {
    const headers = Array.isArray(d.responseHeaders) ? d.responseHeaders : [];
    const contentType = getHeader(headers, 'content-type');
    const isMediaCt = MEDIA_CT_RE.test(contentType);

    if (!isMediaCt && d.type !== 'media' && STATIC_EXT_RE.test(d.url)) {
      return null;
    }

    const matches = d.type === 'media' || isMediaCt || STREAM_URL_RE.test(d.url);
    if (!matches) {
      return null;
    }

    return {
      url: d.url,
      initiator: d.initiator || d.documentUrl || '',
      frameId: typeof d.frameId === 'number' ? d.frameId : 0,
      type: d.type || 'xmlhttprequest',
      timeStamp: d.timeStamp || Date.now(),
      responseHeaders: headers.filter(o => o.name && network.HEADERS.includes(o.name.toLowerCase()))
    };
  };

  const broadcastMedia = (tabId, entry) => {
    const record = watchedTabs.get(tabId);
    if (!record || !entry?.url) {
      return;
    }
    for (const port of [...record.ports]) {
      try {
        port.postMessage({
          cmd: 'media-captured',
          tabId,
          entry
        });
      }
      catch (e) {
        record.ports.delete(port);
      }
    }
  };

  self.seasonOnMedia = (tabId, entry) => {
    if (watchedTabs.has(tabId) && entry?.url) {
      broadcastMedia(tabId, entry);
    }
  };

  const startWatch = (port, tabId) => {
    if (!Number.isInteger(tabId) || tabId <= 0) {
      return;
    }
    let record = watchedTabs.get(tabId);
    if (!record) {
      const listener = d => {
        if (d.tabId !== tabId) {
          return;
        }
        const entry = toSeasonEntry(d);
        if (entry) {
          broadcastMedia(tabId, entry);
        }
      };
      record = {
        ports: new Set(),
        listener
      };
      watchedTabs.set(tabId, record);
      chrome.webRequest.onHeadersReceived.addListener(
        listener,
        {
          urls: ['*://*/*'],
          tabId,
          types: ['media', 'xmlhttprequest', 'other']
        },
        ['responseHeaders']
      );
    }
    record.ports.add(port);

    let tabs = portTabs.get(port);
    if (!tabs) {
      tabs = new Set();
      portTabs.set(port, tabs);
    }
    tabs.add(tabId);
  };

  const stopWatch = (port, tabId) => {
    const record = watchedTabs.get(tabId);
    if (record) {
      record.ports.delete(port);
      if (record.ports.size === 0) {
        try {
          chrome.webRequest.onHeadersReceived.removeListener(record.listener);
        }
        catch (e) {}
        watchedTabs.delete(tabId);
      }
    }
    const tabs = portTabs.get(port);
    if (tabs) {
      tabs.delete(tabId);
    }
  };

  chrome.runtime.onConnect.addListener(port => {
    if (port.name !== 'season-monitor') {
      return;
    }
    port.onMessage.addListener(msg => {
      if (!msg || typeof msg !== 'object') {
        return;
      }
      if (msg.cmd === 'watch-start') {
        startWatch(port, Number(msg.tabId));
      }
      else if (msg.cmd === 'watch-stop') {
        stopWatch(port, Number(msg.tabId));
      }
      else if (msg.cmd === 'popup-guard-arm') {
        const tabId = Number(msg.tabId);
        const durationMs = Math.max(500, Math.min(10000, Number(msg.durationMs) || 2500));
        if (Number.isInteger(tabId) && tabId > 0) {
          popupGuards.set(tabId, Date.now() + durationMs);
        }
      }
      else if (msg.cmd === 'popup-guard-disarm') {
        popupGuards.delete(Number(msg.tabId));
      }
    });
    port.onDisconnect.addListener(() => {
      const tabs = portTabs.get(port);
      if (tabs) {
        for (const tabId of [...tabs]) {
          stopWatch(port, tabId);
        }
        portTabs.delete(port);
      }
    });
  });

  chrome.tabs.onRemoved.addListener(tabId => {
    const record = watchedTabs.get(tabId);
    if (record) {
      try {
        chrome.webRequest.onHeadersReceived.removeListener(record.listener);
      }
      catch (e) {}
      watchedTabs.delete(tabId);
    }
    popupGuards.delete(tabId);
  });

  chrome.tabs.onCreated.addListener(tab => {
    const now = Date.now();
    for (const [id, exp] of popupGuards.entries()) {
      if (now > exp) {
        popupGuards.delete(id);
      }
    }
    if (popupGuards.size === 0) {
      return;
    }

    const url = tab.pendingUrl || tab.url || '';
    if (url.startsWith('chrome-extension://') || url.startsWith('moz-extension://')) {
      return;
    }

    // Case 1: popup linked directly via openerTabId
    const openerId = tab.openerTabId;
    if (openerId && popupGuards.has(openerId)) {
      if (tab.id === openerId) {
        return;
      }
      chrome.tabs.remove(tab.id).catch(() => {});
      chrome.tabs.update(openerId, {active: true}).catch(() => {});
      return;
    }

    // Case 2: noopener popunder (window.open(..., '_blank', 'noopener') or rel="noopener")
    if (!openerId && /^https?:\/\//i.test(url)) {
      const guardedTabId = popupGuards.keys().next().value;
      if (guardedTabId && tab.id !== guardedTabId) {
        chrome.tabs.remove(tab.id).catch(() => {});
        chrome.tabs.update(guardedTabId, {active: true}).catch(() => {});
      }
    }
  });

  /* Action context menu entry */
  {
    const once = () => {
      if (once.done) {
        return;
      }
      once.done = true;
      chrome.contextMenus.create({
        title: 'DFWDownloader — Télécharger une saison',
        id: 'season-downloader',
        contexts: ['action'],
        documentUrlPatterns: ['*://*/*']
      }, () => void chrome.runtime.lastError);
    };
    chrome.runtime.onStartup.addListener(once);
    chrome.runtime.onInstalled.addListener(once);
  }

  chrome.contextMenus.onClicked.addListener((info, tab) => {
    if (info.menuItemId === 'season-downloader') {
      open(tab, [{
        key: 'view',
        value: 'season'
      }]);
    }
  });

  /* External MCP support for Season Auto-Downloader */
  const PROFILE_STORAGE_KEY = 'season-profiles';
  const ALLOWED_SELECTOR_ROLES = ['play', 'next', 'season', 'episode', 'go', 'mirror'];
  const seasonPresets = new Map(); // tabId -> preset object

  chrome.runtime.onMessage.addListener((request, sender, response) => {
    if (request?.method === 'get-season-preset') {
      const id = Number(request.tabId);
      response(seasonPresets.get(id) || null);
      seasonPresets.delete(id);
    }
  });

  chrome.tabs.onRemoved.addListener(tabId => {
    seasonPresets.delete(tabId);
  });

  const postMcpError = (eport, message) => {
    const msg = String(message || 'Unknown error');
    eport.postMessage({
      type: 'error',
      message: msg,
      error: msg
    });
  };

  const loadSeasonProfiles = async () => {
    const data = await chrome.storage.local.get({[PROFILE_STORAGE_KEY]: {}});
    return data[PROFILE_STORAGE_KEY] || {};
  };

  const saveSeasonProfiles = async profiles => {
    await chrome.storage.local.set({[PROFILE_STORAGE_KEY]: profiles});
  };

  const sanitizeSelectors = raw => {
    const clean = {};
    if (!raw || typeof raw !== 'object') {
      return clean;
    }
    for (const role of ALLOWED_SELECTOR_ROLES) {
      const desc = raw[role];
      if (desc && typeof desc === 'object' && typeof desc.selector === 'string' && desc.selector.trim()) {
        clean[role] = {
          ...desc,
          selector: desc.selector.trim(),
          source: desc.source || 'manual'
        };
      }
    }
    return clean;
  };

  const waitTabReady = async (tabId, timeoutMs = 12000) => {
    const start = Date.now();
    let done = false;
    const onUpdated = (id, info) => {
      if (id === tabId && info.status === 'complete') {
        done = true;
      }
    };
    chrome.tabs.onUpdated.addListener(onUpdated);
    try {
      while (!done && Date.now() - start < timeoutMs) {
        await new Promise(r => setTimeout(r, 200));
      }
    }
    finally {
      chrome.tabs.onUpdated.removeListener(onUpdated);
    }
  };

  const findExternalTab = async (opts = {}) => {
    const {tabId, query, open: shouldOpen} = opts;
    if (tabId != null) {
      return await chrome.tabs.get(Number(tabId));
    }
    if (query && !shouldOpen) {
      const tabs = await chrome.tabs.query(query);
      if (tabs.length) {
        return tabs[0];
      }
    }
    if (shouldOpen && query?.url) {
      const created = await chrome.tabs.create({url: query.url});
      await waitTabReady(created.id, 12000);
      return await chrome.tabs.get(created.id);
    }
    return null;
  };

  const runAgentInTab = async (tabId, action, payload = null, {allFrames = false} = {}) => {
    const target = {tabId, allFrames};
    try {
      await chrome.scripting.executeScript({
        target,
        files: ['/data/job/season/page-agent.js']
      });
    }
    catch (e) {
      if (allFrames) {
        try {
          await chrome.scripting.executeScript({
            target: {tabId},
            files: ['/data/job/season/page-agent.js']
          });
        }
        catch (err) {
          return [];
        }
      }
      else {
        return [];
      }
    }

    try {
      const res = await chrome.scripting.executeScript({
        target,
        func: (act, arg) => {
          const agent = window.__dfwSeasonAgent;
          if (!agent || typeof agent[act] !== 'function') {
            return null;
          }
          return agent[act](arg);
        },
        args: [action, payload]
      });
      return (res || []).map(r => ({frameId: r.frameId, result: r.result})).filter(r => r.result != null);
    }
    catch (e) {
      return [];
    }
  };

  const mergeSelectorsWithProfile = (savedSelectors = {}, autoMap = {}) => {
    const merged = {};
    for (const role of ALLOWED_SELECTOR_ROLES) {
      const manual = savedSelectors[role];
      const auto = autoMap[role] || null;
      if (manual?.selector) {
        merged[role] = {
          ...auto,
          ...manual,
          source: 'manual',
          autoFallback: auto
        };
      }
      else {
        merged[role] = auto;
      }
    }
    return merged;
  };

  const getHostname = url => {
    try {
      return new URL(url).hostname;
    }
    catch (e) {
      return '';
    }
  };

  self.seasonMcpHandle = async (request, eport) => {
    const cmd = request?.cmd;
    if (
      cmd !== 'inspect-season-page' &&
      cmd !== 'manage-season-profile' &&
      cmd !== 'open-season-downloader' &&
      cmd !== 'pilot-season-page'
    ) {
      return false;
    }

    try {
      if (cmd === 'manage-season-profile') {
        const action = request.action || 'get';
        const profiles = await loadSeasonProfiles();

        if (action === 'list') {
          eport.postMessage({
            cmd: 'season-profile',
            value: {action: 'list', profiles}
          });
          return true;
        }

        const hostname = String(request.hostname || '').trim();
        if (!hostname) {
          postMcpError(eport, 'Missing required "hostname" field');
          return true;
        }

        if (action === 'get') {
          eport.postMessage({
            cmd: 'season-profile',
            value: {action: 'get', hostname, profile: profiles[hostname] || null}
          });
          return true;
        }

        if (action === 'set') {
          if (!request.profile || typeof request.profile !== 'object') {
            postMcpError(eport, 'Missing required "profile" object for action "set"');
            return true;
          }
          const existing = profiles[hostname] || {};
          const nextProfile = {
            ...existing,
            ...request.profile,
            selectors: {
              ...(existing.selectors || {}),
              ...sanitizeSelectors(request.profile.selectors)
            },
            updatedAt: Date.now()
          };
          profiles[hostname] = nextProfile;
          await saveSeasonProfiles(profiles);
          eport.postMessage({
            cmd: 'season-profile',
            value: {action: 'set', hostname, profile: nextProfile}
          });
          return true;
        }

        if (action === 'reset') {
          delete profiles[hostname];
          await saveSeasonProfiles(profiles);
          eport.postMessage({
            cmd: 'season-profile',
            value: {action: 'reset', hostname, profile: null}
          });
          return true;
        }

        postMcpError(eport, `Unknown manage-season-profile action: ${action}`);
        return true;
      }

      const tab = await findExternalTab(request);
      if (!tab) {
        postMcpError(eport, 'No matching tab found');
        return true;
      }
      const hostname = getHostname(tab.url);
      const profiles = await loadSeasonProfiles();
      const savedProfile = profiles[hostname] || {};

      if (cmd === 'inspect-season-page') {
        const frameResults = await runAgentInTab(tab.id, 'detectAllInFrame', null, {allFrames: true});
        const topEntry = frameResults.find(r => r.result?.isTop)?.result || {};
        const childEntries = frameResults.filter(r => !r.result?.isTop).map(r => r.result);

        const playCandidates = [
          ...(topEntry.play ? [topEntry.play] : []),
          ...childEntries.filter(c => c.play && c.width >= 200 && c.height >= 120).map(c => c.play)
        ].sort((a, b) => (b.score || 0) - (a.score || 0));

        const selectors = mergeSelectorsWithProfile(savedProfile.selectors, {
          play: playCandidates[0] || null,
          next: topEntry.next || null,
          season: topEntry.season || null,
          episode: topEntry.episode || null,
          go: topEntry.go || null,
          mirror: topEntry.mirror || null
        });

        const liveRes = await runAgentInTab(tab.id, 'readState', selectors, {allFrames: false});
        const liveState = liveRes[0]?.result || {};
        const captchaHit = frameResults.find(r => r.result?.captcha?.detected)?.result?.captcha || {
          detected: false,
          reason: ''
        };

        eport.postMessage({
          cmd: 'season-inspected',
          value: {
            tabId: tab.id,
            hostname,
            url: tab.url,
            title: tab.title,
            seriesTitle: savedProfile.seriesTitle || topEntry.seriesTitle || liveState.seriesTitle || 'Serie',
            selectors,
            seasons: liveState.seasons || selectors.season?.options || [],
            currentSeasonIndex: liveState.currentSeasonIndex || 0,
            episodes: liveState.episodes || selectors.episode?.options || [],
            currentEpisodeIndex: liveState.currentEpisodeIndex || 0,
            mirrors: liveState.mirrors || selectors.mirror?.mirrors || [],
            hasVideo: Boolean(topEntry.hasVideo || childEntries.some(c => c.hasVideo)),
            hasPlayerIframe: Boolean(topEntry.playerIframes?.length),
            captcha: captchaHit
          }
        });
        return true;
      }

      if (cmd === 'open-season-downloader') {
        const preset = {};
        const presetKeys = [
          'seasons', 'startEpisode', 'endEpisode', 'maxEpisodes', 'concurrency',
          'seriesTitle', 'filenameTemplate', 'quality',
          'useSubfolders', 'skipExisting', 'closePopups', 'mirrorFallback'
        ];
        for (const k of presetKeys) {
          if (request[k] !== undefined) {
            preset[k] = request[k];
          }
        }
        if (request.selectors && hostname) {
          const cleanSelectors = sanitizeSelectors(request.selectors);
          if (Object.keys(cleanSelectors).length) {
            profiles[hostname] = {
              ...savedProfile,
              selectors: {
                ...(savedProfile.selectors || {}),
                ...cleanSelectors
              },
              updatedAt: Date.now()
            };
            await saveSeasonProfiles(profiles);
          }
        }
        if (Object.keys(preset).length) {
          seasonPresets.set(tab.id, preset);
        }
        const win = await open(tab, [
          {key: 'view', value: 'season'},
          ...(Object.keys(preset).length ? [{key: 'preset', value: 'true'}] : [])
        ]);
        eport.postMessage({
          cmd: 'season-opened',
          value: {
            tabId: tab.id,
            windowId: win?.id || null,
            hostname,
            note: 'Season panel opened. User gesture is required in the window to pick the output directory and start downloading.'
          }
        });
        return true;
      }

      if (cmd === 'pilot-season-page') {
        const action = request.action;
        const selectors = savedProfile.selectors || {};
        let result = null;

        if (action === 'read-state') {
          const [stateRes, captchaRes] = await Promise.all([
            runAgentInTab(tab.id, 'readState', selectors, {allFrames: false}),
            runAgentInTab(tab.id, 'detectCaptcha', null, {allFrames: true})
          ]);
          const captcha = captchaRes.find(r => r.result?.detected)?.result || {detected: false, reason: ''};
          result = {...(stateRes[0]?.result || {}), captcha};
        }
        else if (action === 'select-season') {
          const res = await runAgentInTab(tab.id, 'selectSeason', {
            seasonDescriptor: selectors.season,
            seasonIndex: Number(request.seasonIndex) || 0,
            episodeDescriptor: selectors.episode,
            goDescriptor: selectors.go,
            targetEpisodeIndex: Number(request.targetEpisodeIndex) || 0
          }, {allFrames: false});
          result = res[0]?.result || {ok: false};
        }
        else if (action === 'select-episode') {
          const res = await runAgentInTab(tab.id, 'selectEpisode', {
            episodeDescriptor: selectors.episode,
            episodeIndex: Number(request.episodeIndex) || 0,
            goDescriptor: selectors.go
          }, {allFrames: false});
          result = res[0]?.result || {ok: false};
        }
        else if (action === 'click-next') {
          const res = await runAgentInTab(tab.id, 'clickNext', {
            nextDescriptor: selectors.next
          }, {allFrames: false});
          result = res[0]?.result || {clicked: false};
        }
        else if (action === 'select-mirror') {
          const res = await runAgentInTab(tab.id, 'selectMirror', {
            mirrorDescriptor: selectors.mirror,
            preferredText: request.preferredMirror || '',
            fallbackIndex: typeof request.fallbackIndex === 'number' ? request.fallbackIndex : null
          }, {allFrames: false});
          result = res[0]?.result || {clicked: false};
        }
        else if (action === 'trigger-play') {
          const res = await runAgentInTab(tab.id, 'triggerPlay', {
            playDescriptor: selectors.play,
            allowCenterFallback: Boolean(request.allowCenterFallback)
          }, {allFrames: true});
          result = res.map(r => ({frameId: r.frameId, ...r.result}));
        }
        else if (action === 'pause-media') {
          const res = await runAgentInTab(tab.id, 'pauseAndMuteMedia', null, {allFrames: true});
          result = {pausedFrames: res.length, elements: res.reduce((acc, r) => acc + (r.result?.count || 0), 0)};
        }
        else if (action === 'highlight') {
          const desc = request.selector ?
            {selector: String(request.selector), inIframe: Boolean(request.inIframe)} :
            selectors[request.role];
          if (!desc?.selector) {
            postMcpError(eport, 'Missing selector or unknown role for highlight');
            return true;
          }
          const res = await runAgentInTab(tab.id, 'highlightElement', desc, {allFrames: true});
          result = {highlighted: res.some(r => r.result?.highlighted)};
        }
        else {
          postMcpError(eport, `Unknown pilot-season-page action: ${action}`);
          return true;
        }

        eport.postMessage({
          cmd: 'season-action-result',
          value: {tabId: tab.id, action, result}
        });
        return true;
      }
    }
    catch (e) {
      postMcpError(eport, e?.message || String(e));
      return true;
    }

    return false;
  };
}
