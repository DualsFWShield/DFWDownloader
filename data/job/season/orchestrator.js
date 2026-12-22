/**
    Season Pilot - Multi-season orchestration, stream scoring & profile persistence
    License: MIT
*/

/* global network, extract, MyGet, events */

{
  const AD_URL_RE = /(?:doubleclick\.net|googlesyndication\.com|imasdk\.googleapis\.com|adservice\.google|adsystem\.com|popads\.net|exoclick\.com|juicyads\.com|trafficjunky\.net|\/vast[/?]|vpaid|analytics\.js|gtm\.js)/i;
  const SUBTITLE_EXT_RE = /\.(?:vtt|webvtt|srt|ass|ssa)(?:[?#]|$)/i;
  const HLS_RE = /\.m3u8(?:[?#]|$)|[?&](?:format|type)=(?:m3u8|hls)|^data:application\/vnd\.apple\.mpegurl|^data:application\/x-mpegurl/i;
  const DASH_RE = /\.mpd(?:[?#]|$)|[?&](?:format|type)=(?:mpd|dash)|^data:application\/dash\+xml/i;
  const VIDEO_EXT_RE = /\.(?:mp4|webm|mkv|mov|flv|m4v|avi|ogv)(?:[?#]|$)/i;
  const SEGMENT_EXT_RE = /\.(?:ts|m4s|m4a|cmfv|cmfa)(?:[?#]|$)/i;
  const STATIC_SKIP_RE = /\.(?:js|mjs|css|png|jpe?g|gif|webp|svg|woff2?|ico|json|html?|xml)(?:[?#]|$)/i;

  const getHeaderValue = (headers, targetName) => {
    if (!Array.isArray(headers)) {
      return '';
    }
    const found = headers.find(h => h.name && h.name.toLowerCase() === targetName);
    return found?.value || '';
  };

  const parseContentLength = headers => {
    const cr = getHeaderValue(headers, 'content-range');
    if (cr && cr.includes('/')) {
      const total = Number(cr.split('/')[1]);
      if (Number.isFinite(total) && total > 0) {
        return total;
      }
    }
    const cl = Number(getHeaderValue(headers, 'content-length'));
    return Number.isFinite(cl) && cl > 0 ? cl : 0;
  };

  const sanitizeSegment = str => {
    return String(str || '')
      .replace(/[\\/:*?"<>|\0]/g, '_')
      .replace(/\s+/g, ' ')
      .replace(/^[.\s]+|[.\s]+$/g, '')
      .slice(0, 140) || 'Episode';
  };

  const extractNumber = (text, fallback = 1) => {
    const s = String(text || '');
    const m = s.match(/(?:saison|season|s|ep(?:isode)?|[ée]p(?:isode)?|e)\s*0*(\d{1,4})/i) ||
      s.match(/(\d{1,4})/);
    const n = m ? Number(m[1]) : NaN;
    return Number.isFinite(n) && n >= 0 ? n : fallback;
  };

  const DEFAULT_FILENAME_TEMPLATE = '{series.dot}.s{s}.e{e}';

  const toDotName = str => {
    return String(str || '')
      .replace(/['’\s\\/:*?"<>|\0]+/g, '.')
      .replace(/\.{2,}/g, '.')
      .replace(/^\.+|\.+$/g, '') || 'Serie';
  };

  const formatEpisodeFilename = (template, info = {}) => {
    const rawSeries = String(info.series || 'Serie').trim();
    const dotSeries = toDotName(rawSeries);
    const seasonNum = Number.isFinite(info.seasonNum) ? info.seasonNum : 1;
    const episodeNum = Number.isFinite(info.episodeNum) ? info.episodeNum : 1;
    const pad2 = n => String(n).padStart(2, '0');
    const tpl = String(template || DEFAULT_FILENAME_TEMPLATE);
    const isDotTemplate = !tpl.includes(' ') && tpl.includes('.');
    const seriesValue = isDotTemplate ? dotSeries : rawSeries;
    const raw = tpl
      .replaceAll('{series.dot}', dotSeries)
      .replaceAll('{series}', seriesValue)
      .replaceAll('{S}', pad2(seasonNum))
      .replaceAll('{E}', pad2(episodeNum))
      .replaceAll('{s}', String(seasonNum))
      .replaceAll('{e}', String(episodeNum))
      .replaceAll('{season}', info.seasonLabel || `Saison ${seasonNum}`)
      .replaceAll('{episode}', info.episodeLabel || `Episode ${episodeNum}`)
      .replaceAll('{title}', info.title || rawSeries);
    return sanitizeSegment(raw);
  };

  const scoreStreamCandidate = (entry, blockedFn = null) => {
    const url = entry?.url || '';
    if (!url || (!/^https?:\/\//i.test(url) && !url.startsWith('data:'))) {
      return -1;
    }
    if (blockedFn && blockedFn({host: entry.initiator || '', stream: url})?.value) {
      return -1;
    }
    if (SUBTITLE_EXT_RE.test(url) || AD_URL_RE.test(url)) {
      return -1;
    }

    const ct = getHeaderValue(entry.responseHeaders, 'content-type').toLowerCase();
    const size = parseContentLength(entry.responseHeaders);

    if (ct.startsWith('text/html') || ct.startsWith('image/') || ct.includes('javascript') || ct.startsWith('text/css')) {
      return -1;
    }
    if (!ct && STATIC_SKIP_RE.test(url)) {
      return -1;
    }

    // HLS Manifest (rank master > combined v+a > video-only > generic > audio-only)
    if (HLS_RE.test(url) || ct.includes('mpegurl')) {
      let score = 100;
      if (/(?:master|manifest)[^/]*\.m3u8/i.test(url)) {
        score = 125;
      }
      else if (/(?:^|[/._-])v\d+.*a\d+/i.test(url)) {
        score = 115;
      }
      else if (/(?:^|[/._-])a\d+(?:[/._-]|$)|index-a\d+|\/audio[-_/]/i.test(url)) {
        // Audio-only playlist: keep in capturedStreams for pairing, never beat video/master
        score = 50;
      }
      else if (/(?:^|[/._-])v\d+(?:[/._-]|$)|index-v\d+|\/video[-_/]/i.test(url)) {
        score = 108;
      }
      else if (/playlist[^/]*\.m3u8/i.test(url)) {
        score = 112;
      }
      if (/(?:preview|thumb|sprite|trailer|sample|ad[_-])/i.test(url)) {
        score -= 45;
      }
      return score;
    }

    // DASH Manifest
    if (DASH_RE.test(url) || ct.includes('dash+xml')) {
      return 92;
    }

    // Direct Video
    if (ct.startsWith('video/') || VIDEO_EXT_RE.test(url) || (entry.type === 'media' && !ct.startsWith('audio/'))) {
      let score = 75;
      if (size >= 5 * 1024 * 1024) {
        score += 20;
      }
      else if (size > 0 && size < 1 * 1024 * 1024) {
        score -= 35;
      }
      if (/(?:preview|thumb|sprite|ad[_-]|preroll|bumper)/i.test(url)) {
        score -= 40;
      }
      return score;
    }

    // Raw TS/M4S segments (low fallback priority)
    if (SEGMENT_EXT_RE.test(url)) {
      if (size > 0 && size < 500 * 1024) {
        return 5;
      }
      return 15;
    }

    if (ct.startsWith('audio/')) {
      return 30;
    }

    return -1;
  };

  const getStreamExtension = (stream, defaultFormat = 'mkv') => {
    const url = stream?.url || '';
    const ct = getHeaderValue(stream?.responseHeaders, 'content-type').toLowerCase();
    if (HLS_RE.test(url) || ct.includes('mpegurl') || DASH_RE.test(url) || ct.includes('dash+xml')) {
      return defaultFormat || 'mkv';
    }
    if (typeof MyGet !== 'undefined' && typeof MyGet.guess === 'function') {
      const headers = new Headers();
      for (const {name, value} of (stream?.responseHeaders || [])) {
        try {
          headers.set(name, value);
        }
        catch (e) {}
      }
      const meta = {};
      try {
        MyGet.guess({url, headers}, meta);
      }
      catch (e) {}
      if (meta.ext && meta.ext !== 'm3u8' && meta.ext !== 'mpd' && meta.ext !== 'txt') {
        return meta.ext;
      }
    }
    const extMatch = url.match(/\.([a-z0-9]{2,5})(?:[?#]|$)/i);
    if (extMatch && /^(?:mp4|webm|mkv|mov|flv|m4v|avi|ts)$/i.test(extMatch[1])) {
      return extMatch[1].toLowerCase();
    }
    return 'mp4';
  };

  const isManifestStream = stream => {
    const url = stream?.url || '';
    const ct = getHeaderValue(stream?.responseHeaders, 'content-type').toLowerCase();
    return HLS_RE.test(url) || DASH_RE.test(url) || ct.includes('mpegurl') || ct.includes('dash+xml');
  };

  const sleep = (ms, signal) => new Promise((resolve, reject) => {
    if (signal?.aborted) {
      return reject(signal.reason || Error('ABORTED'));
    }
    const id = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(id);
      reject(signal.reason || Error('ABORTED'));
    };
    signal?.addEventListener('abort', onAbort, {once: true});
  });

  const formatBytes = bytes => {
    if (!Number.isFinite(bytes) || bytes <= 0) {
      return '0 B';
    }
    if (typeof MyGet !== 'undefined' && typeof MyGet.size === 'function') {
      return MyGet.size(bytes);
    }
    const units = ['B', 'KB', 'MB', 'GB'];
    let i = 0;
    let v = bytes;
    while (v >= 1024 && i < units.length - 1) {
      v /= 1024;
      i += 1;
    }
    return `${v.toFixed(i === 0 ? 0 : 1)} ${units[i]}`;
  };

  const SeasonUtils = {
    DEFAULT_FILENAME_TEMPLATE,
    toDotName,
    sanitizeSegment,
    extractNumber,
    formatEpisodeFilename,
    scoreStreamCandidate,
    getStreamExtension,
    isManifestStream,
    parseContentLength,
    formatBytes
  };
  self.SeasonUtils = SeasonUtils;

  const PROFILE_STORAGE_KEY = 'season-profiles';
  const CHECK_EXTS = ['mkv', 'mp4', 'ts', 'webm', 'mov', 'flv', 'm4v'];

  class SeasonOrchestrator {
    constructor(onEvent = () => {}) {
      this.onEvent = onEvent;
      this.running = false;
      this.paused = false;
      this.aborted = false;
      this.pauseResolvers = [];
      this.manualResolvers = [];
      this.captureController = null;
      this.runController = null;
      this.activeDownloads = new Map(); // epId -> { id, name, controller, promise, percent, detail, muxed, fileKey }
      this.inFlightFiles = new Set(); // lowercase "${sIdx}|${baseFilename}"
      this.slotWaiters = [];
      this.currentConcurrency = 1;
      this.monitorPort = null;
      this.watchedTabId = null;
      this.capturedStreams = [];
      this.downloadedUrls = new Set();
      this.blockedFn = null;
      this.streamWaiterNotify = null;
    }

    emit(type, payload = {}) {
      try {
        this.onEvent({type, ...payload});
      }
      catch (e) {
        console.warn('SeasonOrchestrator listener error', e);
      }
    }

    /* Profile storage */
    async loadAllProfiles() {
      const data = await chrome.storage.local.get({[PROFILE_STORAGE_KEY]: {}});
      return data[PROFILE_STORAGE_KEY] || {};
    }

    async loadProfile(hostname) {
      if (!hostname) {
        return {};
      }
      const all = await this.loadAllProfiles();
      return all[hostname] || {};
    }

    async saveProfile(hostname, profile) {
      if (!hostname) {
        return;
      }
      const all = await this.loadAllProfiles();
      all[hostname] = {
        ...all[hostname],
        ...profile,
        updatedAt: Date.now()
      };
      await chrome.storage.local.set({[PROFILE_STORAGE_KEY]: all});
    }

    async resetProfile(hostname) {
      if (!hostname) {
        return;
      }
      const all = await this.loadAllProfiles();
      delete all[hostname];
      await chrome.storage.local.set({[PROFILE_STORAGE_KEY]: all});
    }

    /* Background port management */
    ensureMonitorPort(tabId) {
      if (this.monitorPort && this.watchedTabId === tabId) {
        return;
      }
      this.disconnectMonitor();
      const port = chrome.runtime.connect({name: 'season-monitor'});
      port.onMessage.addListener(msg => {
        if (msg?.cmd === 'media-captured' && msg.tabId === tabId && msg.entry?.url) {
          this.handleCapturedMedia(msg.entry);
        }
      });
      port.onDisconnect.addListener(() => {
        if (this.monitorPort === port) {
          this.monitorPort = null;
          if (this.running && !this.aborted && this.watchedTabId) {
            setTimeout(() => {
              if (this.running && !this.aborted) {
                this.ensureMonitorPort(this.watchedTabId);
              }
            }, 300);
          }
        }
      });
      this.monitorPort = port;
      this.watchedTabId = tabId;
      port.postMessage({cmd: 'watch-start', tabId});
    }

    disconnectMonitor() {
      if (this.monitorPort) {
        try {
          if (this.watchedTabId) {
            this.monitorPort.postMessage({cmd: 'watch-stop', tabId: this.watchedTabId});
            this.monitorPort.postMessage({cmd: 'popup-guard-disarm', tabId: this.watchedTabId});
          }
          this.monitorPort.disconnect();
        }
        catch (e) {}
        this.monitorPort = null;
      }
    }

    armPopupGuard(tabId, durationMs = 2500) {
      try {
        this.monitorPort?.postMessage({cmd: 'popup-guard-arm', tabId, durationMs});
      }
      catch (e) {}
    }

    handleCapturedMedia(entry) {
      const score = scoreStreamCandidate(entry, this.blockedFn);
      if (score < 0) {
        return;
      }
      const existing = this.capturedStreams.find(s => s.url === entry.url);
      if (existing) {
        existing.score = Math.max(existing.score, score);
        if (entry.responseHeaders?.length && !existing.responseHeaders?.length) {
          existing.responseHeaders = entry.responseHeaders;
        }
      }
      else {
        this.capturedStreams.push({
          ...entry,
          score
        });
      }
      if (this.streamWaiterNotify) {
        this.streamWaiterNotify();
      }
    }

    /* Injection helper */
    async runInTab(tabId, action, payload = null, {allFrames = false, frameIds = null} = {}) {
      const target = frameIds ? {tabId, frameIds} : {tabId, allFrames};
      try {
        await chrome.scripting.executeScript({
          target,
          files: ['/data/job/season/page-agent.js']
        });
      }
      catch (e) {
        // Fallback: try top frame if allFrames fails due to restricted frame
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
    }

    /* Inspect tab and merge saved manual profile */
    async inspectTab(tabId, profileOverride = null) {
      let tab = null;
      try {
        tab = await chrome.tabs.get(tabId);
      }
      catch (e) {
        return {error: 'Onglet source introuvable.'};
      }
      let hostname = '';
      try {
        hostname = new URL(tab.url).hostname;
      }
      catch (e) {}

      const savedProfile = profileOverride || await this.loadProfile(hostname);
      const frameResults = await this.runInTab(tabId, 'detectAllInFrame', null, {allFrames: true});
      const topEntry = frameResults.find(r => r.result?.isTop)?.result || {};
      const childEntries = frameResults.filter(r => !r.result?.isTop).map(r => ({
        frameId: r.frameId,
        ...r.result
      }));

      // Pick best auto play button (prefer large visible embed iframe play over top-frame fallback)
      const playCandidates = [
        ...(topEntry.play ? [topEntry.play] : []),
        ...childEntries.filter(c => c.play && c.width >= 200 && c.height >= 120).map(c => c.play)
      ].sort((a, b) => (b.score || 0) - (a.score || 0));
      const bestAutoPlay = playCandidates[0] || null;

      const captchaHit = frameResults.find(r => r.result?.captcha?.detected)?.result?.captcha || {detected: false, reason: ''};

      const mergeSlot = (role, autoDesc) => {
        const manual = savedProfile?.selectors?.[role];
        if (manual?.selector) {
          return {
            ...autoDesc,
            ...manual,
            source: 'manual',
            autoFallback: autoDesc || null,
            // Preserve live options/mirrors from auto-detection if same mode
            options: autoDesc?.options || manual.options || [],
            mirrors: autoDesc?.mirrors || manual.mirrors || []
          };
        }
        return autoDesc || null;
      };

      const mergedSelectors = {
        play: mergeSlot('play', bestAutoPlay),
        next: mergeSlot('next', topEntry.next || null),
        season: mergeSlot('season', topEntry.season || null),
        episode: mergeSlot('episode', topEntry.episode || null),
        go: mergeSlot('go', topEntry.go || null),
        mirror: mergeSlot('mirror', topEntry.mirror || null)
      };

      // Refresh live options if a manual season/episode/mirror selector was provided
      const liveState = await this.readLiveState(tabId, mergedSelectors);
      if (mergedSelectors.season && liveState?.seasons?.length) {
        mergedSelectors.season.options = liveState.seasons;
        mergedSelectors.season.count = liveState.seasons.length;
        mergedSelectors.season.selectedIndex = liveState.currentSeasonIndex;
        if (mergedSelectors.season.source === 'auto') {
          mergedSelectors.season.detail = `${liveState.seasons.length} saison(s)`;
        }
      }
      if (mergedSelectors.episode && liveState?.episodes?.length) {
        mergedSelectors.episode.options = liveState.episodes;
        mergedSelectors.episode.count = liveState.episodes.length;
        mergedSelectors.episode.selectedIndex = liveState.currentEpisodeIndex;
        if (mergedSelectors.episode.source === 'auto') {
          mergedSelectors.episode.detail = `${liveState.episodes.length} épisode(s)`;
        }
      }
      if (mergedSelectors.mirror && liveState?.mirrors?.length) {
        mergedSelectors.mirror.mirrors = liveState.mirrors;
      }

      return {
        hostname,
        url: tab.url,
        title: tab.title,
        seriesTitle: savedProfile?.seriesTitle || topEntry.seriesTitle || liveState?.seriesTitle || 'Serie',
        selectors: mergedSelectors,
        seasons: liveState?.seasons || mergedSelectors.season?.options || [],
        currentSeasonIndex: liveState?.currentSeasonIndex || 0,
        episodes: liveState?.episodes || mergedSelectors.episode?.options || [],
        currentEpisodeIndex: liveState?.currentEpisodeIndex || 0,
        mirrors: liveState?.mirrors || mergedSelectors.mirror?.mirrors || [],
        hasVideo: Boolean(topEntry.hasVideo || childEntries.some(c => c.hasVideo)),
        hasPlayerIframe: Boolean(topEntry.playerIframes?.length),
        captcha: captchaHit,
        savedProfile
      };
    }

    async readLiveState(tabId, selectors) {
      const res = await this.runInTab(tabId, 'readState', selectors, {allFrames: false});
      return res[0]?.result || null;
    }

    async readLiveStateWithRetry(tabId, selectors, {retries = 8, delayMs = 700, signal = null} = {}) {
      for (let attempt = 1; attempt <= retries; attempt += 1) {
        if (signal?.aborted) {
          throw signal.reason || Error('ABORTED');
        }
        try {
          const tab = await chrome.tabs.get(tabId);
          if (tab?.status === 'loading') {
            await this.waitForTabComplete(tabId, 15000, signal);
          }
        }
        catch (e) {
          // Tab may be gone
          if (attempt === retries) {
            return null;
          }
        }
        const st = await this.readLiveState(tabId, selectors);
        if (st) {
          return st;
        }
        if (attempt < retries) {
          await sleep(delayMs, signal);
        }
      }
      return null;
    }

    beginPageTransition(tabId, prevUrl, prevPlayerSig) {
      let sawLoading = false;
      let completedAfterLoading = false;
      let disposed = false;

      const onUpdated = (id, info) => {
        if (id !== tabId) {
          return;
        }
        if (info.status === 'loading') {
          sawLoading = true;
        }
        else if (info.status === 'complete' && sawLoading) {
          completedAfterLoading = true;
        }
      };
      chrome.tabs.onUpdated.addListener(onUpdated);

      const dispose = () => {
        if (!disposed) {
          disposed = true;
          chrome.tabs.onUpdated.removeListener(onUpdated);
        }
      };

      const wait = async ({timeoutMs = 12000, expectNavigation = false, signal = null} = {}) => {
        const start = Date.now();
        try {
          while (Date.now() - start < timeoutMs) {
            if (signal?.aborted) {
              throw signal.reason || Error('ABORTED');
            }
            if (completedAfterLoading) {
              await sleep(700, signal);
              return {transitioned: true, reason: 'navigation'};
            }
            try {
              const tab = await chrome.tabs.get(tabId);
              if (tab.url && tab.url !== prevUrl) {
                if (tab.status === 'complete') {
                  await sleep(700, signal);
                  return {transitioned: true, reason: 'url-change'};
                }
                sawLoading = true;
              }
              else if (sawLoading && tab.status === 'complete' && Date.now() - start >= 600) {
                await sleep(700, signal);
                return {transitioned: true, reason: 'reload'};
              }
              else if (!sawLoading && !expectNavigation && Date.now() - start >= 1200) {
                const st = await this.readLiveState(tabId, {});
                if (st?.domSignature && st.domSignature !== prevPlayerSig) {
                  await sleep(450, signal);
                  return {transitioned: true, reason: 'spa'};
                }
              }
            }
            catch (e) {}
            await sleep(250, signal);
          }
          // If navigation started right before timeout, wait for completion before returning
          if (sawLoading) {
            await this.waitForTabComplete(tabId, 10000, signal);
            return {transitioned: true, reason: 'late-navigation'};
          }
          return {transitioned: false, reason: 'timeout'};
        }
        finally {
          dispose();
        }
      };

      return {wait, dispose};
    }

    async detectCaptchaAllFrames(tabId) {
      const res = await this.runInTab(tabId, 'detectCaptcha', null, {allFrames: true});
      const hit = res.find(r => r.result?.detected);
      return hit?.result || {detected: false, reason: ''};
    }

    async highlightInTab(tabId, descriptor) {
      if (!descriptor?.selector) {
        return false;
      }
      const res = await this.runInTab(tabId, 'highlightElement', descriptor, {allFrames: true});
      return res.some(r => r.result?.highlighted);
    }

    /* Clear extension storage on tab before capturing a new episode */
    async clearTabMediaStorage(tabId) {
      this.capturedStreams = [];
      try {
        await chrome.scripting.executeScript({
          target: {tabId, allFrames: true},
          func: () => {
            if (self.storage?.clear) {
              self.storage.clear();
            }
          }
        });
      }
      catch (e) {}
    }

    /* Pause/resume & manual intervention gates */
    pause() {
      if (!this.running || this.paused) {
        return;
      }
      this.paused = true;
      this.emit('state', {status: 'paused'});
    }

    resume() {
      this.paused = false;
      while (this.pauseResolvers.length) {
        this.pauseResolvers.shift()();
      }
      while (this.manualResolvers.length) {
        this.manualResolvers.shift()('resume');
      }
      if (this.running) {
        this.emit('state', {status: 'running'});
      }
    }

    skipCurrentEpisode() {
      this.captureController?.abort(Error('EPISODE_SKIPPED'));
      while (this.manualResolvers.length) {
        this.manualResolvers.shift()('skip');
      }
      while (this.pauseResolvers.length) {
        this.pauseResolvers.shift()();
      }
    }

    cancelDownload(epId) {
      const job = this.activeDownloads.get(epId);
      if (job) {
        job.controller.abort(Error('EPISODE_SKIPPED'));
      }
    }

    notifySlotFree() {
      while (this.slotWaiters.length) {
        this.slotWaiters.shift()();
      }
    }

    async waitForDownloadSlot(limit) {
      while (this.activeDownloads.size >= limit && !this.aborted) {
        this.emit('status', {
          text: `${this.activeDownloads.size}/${limit} téléchargements en cours — attente d’une place libre...`
        });
        await new Promise(resolve => {
          let settled = false;
          const finish = () => {
            if (!settled) {
              settled = true;
              this.runController?.signal?.removeEventListener('abort', finish);
              resolve();
            }
          };
          this.slotWaiters.push(finish);
          if (this.runController?.signal?.aborted) {
            finish();
          }
          else {
            this.runController?.signal?.addEventListener('abort', finish, {once: true});
          }
        });
      }
      if (this.aborted) {
        throw Error('SEASON_STOPPED');
      }
      await this.waitIfPaused();
    }

    emitActiveDownloads() {
      const items = [...this.activeDownloads.values()].map(({id, name, percent, detail, muxed}) => ({
        id,
        name,
        percent: Number.isFinite(percent) ? percent : 0,
        detail: detail || '',
        muxed: Boolean(muxed)
      }));
      this.emit('active-downloads', {
        items,
        limit: this.currentConcurrency || 1
      });
    }

    stop() {
      this.aborted = true;
      this.paused = false;
      this.captureController?.abort(Error('SEASON_STOPPED'));
      this.runController?.abort(Error('SEASON_STOPPED'));
      for (const job of this.activeDownloads.values()) {
        try {
          job.controller.abort(Error('SEASON_STOPPED'));
        }
        catch (e) {}
      }
      while (this.pauseResolvers.length) {
        this.pauseResolvers.shift()();
      }
      while (this.manualResolvers.length) {
        this.manualResolvers.shift()('stop');
      }
      this.notifySlotFree();
    }

    async waitIfPaused() {
      while (this.paused && !this.aborted) {
        await new Promise(resolve => this.pauseResolvers.push(resolve));
      }
      if (this.aborted) {
        throw Error('SEASON_STOPPED');
      }
    }

    async waitForCaptchaAutoClear(tabId, {maxWaitMs = 15000, signal = null} = {}) {
      const start = Date.now();
      let clearStreak = 0;

      while (Date.now() - start < maxWaitMs) {
        if (signal?.aborted) {
          throw signal.reason || Error('ABORTED');
        }
        const hasStream = this.capturedStreams.some(s => s.score >= 60 && !this.downloadedUrls.has(s.url));
        if (hasStream) {
          return 'stream-ready';
        }
        const captcha = await this.detectCaptchaAllFrames(tabId);
        if (!captcha.detected) {
          clearStreak += 1;
          if (clearStreak >= 2) {
            // Give the newly unlocked embed iframe / Play button time to mount
            await sleep(1400, signal);
            return 'cleared';
          }
        }
        else {
          clearStreak = 0;
          const remaining = Math.max(1, Math.ceil((maxWaitMs - (Date.now() - start)) / 1000));
          this.emit('status', {text: `Vérification Cloudflare en cours… attente auto (${remaining}s)`});
        }
        await sleep(700, signal);
      }
      return 'still-present';
    }

    async waitForPlayerOrCaptcha(tabId, selectors, {maxWaitMs = 6000, signal = null} = {}) {
      const start = Date.now();
      while (Date.now() - start < maxWaitMs) {
        if (signal?.aborted) {
          throw signal.reason || Error('ABORTED');
        }
        if (this.capturedStreams.some(s => s.score >= 60 && !this.downloadedUrls.has(s.url))) {
          return 'stream-ready';
        }
        const captcha = await this.detectCaptchaAllFrames(tabId);
        if (captcha.detected) {
          return 'captcha';
        }
        const live = await this.readLiveState(tabId, selectors);
        if (live?.hasVideo || live?.hasPlayerIframe) {
          await sleep(600, signal);
          return 'player';
        }
        await sleep(500, signal);
      }
      return 'timeout';
    }

    async waitForManualAction(tabId, reason, {allowAutoStreamResume = true, watchCaptchaClear = false, signal} = {}) {
      this.emit('manual-required', {reason, tabId});
      try {
        const tab = await chrome.tabs.get(tabId);
        await chrome.windows.update(tab.windowId, {focused: true});
        await chrome.tabs.update(tabId, {active: true});
      }
      catch (e) {}

      return new Promise(resolve => {
        let settled = false;
        let clearStreak = 0;
        let pollingCaptcha = false;

        const finish = action => {
          if (settled) {
            return;
          }
          settled = true;
          clearInterval(pollId);
          this.streamWaiterNotify = null;
          signal?.removeEventListener('abort', onAbort);
          this.emit('manual-cleared');
          resolve(action);
        };
        const onAbort = () => finish(this.aborted ? 'stop' : 'skip');
        signal?.addEventListener('abort', onAbort, {once: true});

        this.manualResolvers.push(action => finish(action));

        const checkStream = () => {
          if (!allowAutoStreamResume) {
            return;
          }
          const valid = this.capturedStreams.filter(s => s.score >= 60 && !this.downloadedUrls.has(s.url));
          if (valid.length > 0) {
            finish('stream-ready');
          }
        };
        if (allowAutoStreamResume) {
          this.streamWaiterNotify = checkStream;
        }
        const pollId = setInterval(async () => {
          checkStream();
          if (settled || !watchCaptchaClear || pollingCaptcha) {
            return;
          }
          pollingCaptcha = true;
          try {
            const cap = await this.detectCaptchaAllFrames(tabId);
            if (!cap.detected) {
              clearStreak += 1;
              if (clearStreak >= 2) {
                await new Promise(r => setTimeout(r, 1200));
                finish('captcha-cleared');
              }
            }
            else {
              clearStreak = 0;
            }
          }
          catch (e) {}
          finally {
            pollingCaptcha = false;
          }
        }, 700);
      });
    }

    /* Wait for best stream candidate */
    async waitForBestStream(tabId, {timeoutMs = 15000, settleMs = 2000, signal} = {}) {
      const start = Date.now();
      let firstGoodAt = 0;

      while (Date.now() - start < timeoutMs) {
        if (signal?.aborted) {
          throw signal.reason || Error('ABORTED');
        }

        // Poll direct <video> & player JS objects as fallback
        const directRes = await this.runInTab(tabId, 'extractDirectMedia', null, {allFrames: true});
        for (const r of directRes) {
          for (const item of (r.result || [])) {
            this.handleCapturedMedia({...item, frameId: r.frameId, type: 'media'});
          }
        }
        if (typeof extract !== 'undefined' && typeof extract.player === 'function') {
          try {
            const pItems = await extract.player(tabId);
            for (const item of (pItems || [])) {
              this.handleCapturedMedia({...item, frameId: 0, type: 'media'});
            }
          }
          catch (e) {}
        }

        const fresh = this.capturedStreams
          .filter(s => !this.downloadedUrls.has(s.url))
          .sort((a, b) => b.score - a.score);

        const best = fresh[0];
        if (best && best.score >= 60) {
          if (!firstGoodAt) {
            firstGoodAt = Date.now();
          }
          const elapsedSinceGood = Date.now() - firstGoodAt;
          if ((best.score >= 110 && elapsedSinceGood >= 600) || elapsedSinceGood >= settleMs) {
            return best;
          }
        }

        await new Promise(resolve => {
          let done = false;
          const finish = () => {
            if (!done) {
              done = true;
              clearTimeout(t);
              this.streamWaiterNotify = null;
              resolve();
            }
          };
          const t = setTimeout(finish, 450);
          this.streamWaiterNotify = finish;
        });
      }

      // Return best available (even lower score like .mp4 or .ts) if timeout hit
      const fallback = this.capturedStreams
        .filter(s => !this.downloadedUrls.has(s.url) && s.score >= 15)
        .sort((a, b) => b.score - a.score)[0];
      return fallback || null;
    }

    async resolveStreamReferer(tabId, stream) {
      if (stream?.frameId > 0) {
        try {
          const res = await chrome.scripting.executeScript({
            target: {tabId, frameIds: [stream.frameId]},
            func: () => location.href
          });
          const frameUrl = res?.[0]?.result;
          if (frameUrl && /^https?:\/\//i.test(frameUrl)) {
            return frameUrl;
          }
        }
        catch (e) {}
      }
      if (stream?.initiator && /^https?:\/\//i.test(stream.initiator)) {
        return stream.initiator;
      }
      try {
        const tab = await chrome.tabs.get(tabId);
        return tab.url || '';
      }
      catch (e) {
        return '';
      }
    }

    async waitForPageTransition(tabId, prevUrl, prevDomSig, timeoutMs = 15000, signal = null) {
      const start = Date.now();
      let sawLoading = false;
      let completedAfterLoading = false;

      const onUpdated = (id, info) => {
        if (id !== tabId) {
          return;
        }
        if (info.status === 'loading') {
          sawLoading = true;
        }
        else if (info.status === 'complete' && sawLoading) {
          completedAfterLoading = true;
        }
      };
      chrome.tabs.onUpdated.addListener(onUpdated);

      try {
        while (Date.now() - start < timeoutMs) {
          if (signal?.aborted) {
            throw signal.reason || Error('ABORTED');
          }
          if (completedAfterLoading) {
            await sleep(700, signal);
            return true;
          }
          if (!sawLoading && Date.now() - start >= 1200) {
            try {
              const tab = await chrome.tabs.get(tabId);
              if (tab.url && tab.url !== prevUrl) {
                await sleep(700, signal);
                return true;
              }
              const st = await this.readLiveState(tabId, {});
              if (st?.domSignature && st.domSignature !== prevDomSig) {
                await sleep(450, signal);
                return true;
              }
            }
            catch (e) {}
          }
          await sleep(250, signal);
        }
        return false;
      }
      finally {
        chrome.tabs.onUpdated.removeListener(onUpdated);
      }
    }

    async waitForTabComplete(tabId, timeoutMs = 15000, signal = null) {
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
          if (signal?.aborted) {
            throw signal.reason || Error('ABORTED');
          }
          await sleep(200, signal);
        }
        await sleep(700, signal);
      }
      finally {
        chrome.tabs.onUpdated.removeListener(onUpdated);
      }
    }

    /* Folder & skip-if-exists helpers */
    async getSeasonDirectory(rootDir, seasonLabel, seasonNum, useSubfolders) {
      const supportsSubdirs = typeof window.showSaveFilePicker !== 'undefined' && typeof rootDir.getDirectoryHandle === 'function';
      if (!useSubfolders || !supportsSubdirs) {
        return rootDir;
      }
      const name = sanitizeSegment(seasonLabel || `Saison ${String(seasonNum).padStart(2, '0')}`);
      return rootDir.getDirectoryHandle(name, {create: true});
    }

    async fileExistsNonEmpty(dirHandle, baseName) {
      if (!dirHandle?.values) {
        return false;
      }
      try {
        const targets = new Set(CHECK_EXTS.map(ext => `${baseName}.${ext}`.toLowerCase()));
        for await (const entry of dirHandle.values()) {
          if (entry.kind === 'file' && targets.has(entry.name.toLowerCase())) {
            const file = await entry.getFile();
            if (file.size > 0) {
              return file.size;
            }
          }
        }
      }
      catch (e) {}
      return false;
    }

    /* Main multi-season execution loop */
    async start(config) {
      if (this.running) {
        return;
      }
      this.running = true;
      this.paused = false;
      this.aborted = false;
      this.runController = new AbortController();
      this.downloadedUrls.clear();
      this.capturedStreams = [];
      this.activeDownloads.clear();
      this.inFlightFiles.clear();
      this.slotWaiters = [];

      self.seasonRunning = true;
      self.seasonAutoMode = true;
      self.seasonAutoQuality = config.quality || 'highest';

      const {
        tabId,
        dirHandle,
        selectedSeasons,
        startEpisodeIndex = 0,
        endEpisodeIndex = null,
        maxEpisodes = 0,
        seriesTitle = 'Serie',
        filenameTemplate = DEFAULT_FILENAME_TEMPLATE,
        useSubfolders = true,
        skipExisting = true,
        closePopups = true,
        mirrorFallback = true,
        cloudflareWaitSec = 15,
        playRetries = 6,
        streamTimeoutSec = 30,
        delayBetweenEpisodesSec = 2,
        concurrency = 5,
        selectors = {}
      } = config;

      const maxConcurrent = Math.max(1, Math.min(8, Math.floor(Number(concurrency) || 5)));
      this.currentConcurrency = maxConcurrent;

      try {
        this.blockedFn = await network.blocked();
      }
      catch (e) {
        this.blockedFn = null;
      }

      this.ensureMonitorPort(tabId);
      self.wakeLockControl?.acquireIfEnabled?.();
      this.emit('state', {status: 'running'});
      this.emitActiveDownloads();

      const globalStats = {
        completed: 0,
        skipped: 0,
        failed: 0,
        processed: 0
      };

      try {
        for (let sIdx = 0; sIdx < selectedSeasons.length; sIdx += 1) {
          await this.waitIfPaused();

          const seasonInfo = selectedSeasons[sIdx];
          const isFirstSelectedSeason = sIdx === 0;
          const seasonNum = extractNumber(seasonInfo.text, seasonInfo.index + 1);
          const targetDir = await this.getSeasonDirectory(dirHandle, seasonInfo.text, seasonNum, useSubfolders);

          this.emit('log', {
            level: 'info',
            text: `=== ${seasonInfo.text || `Saison ${seasonNum}`} ===`
          });

          let state = await this.readLiveStateWithRetry(tabId, selectors, {signal: this.runController.signal});
          if (!state) {
            throw Error('Impossible de lire la page source (onglet fermé ou restreint).');
          }

          const resolveUrl = (raw, base) => {
            if (!raw) {
              return '';
            }
            try {
              return new URL(raw, base).href;
            }
            catch (e) {
              return '';
            }
          };

          // Switch season if needed (arm listener BEFORE clicking to avoid race condition)
          if (selectedSeasons.length > 0 && seasonInfo.hasControl && state.currentSeasonIndex !== seasonInfo.index) {
            this.emit('status', {text: `Changement vers ${seasonInfo.text}...`});
            const prevUrl = state.href;
            const prevSig = state.domSignature;
            const transition = this.beginPageTransition(tabId, prevUrl, prevSig);
            let info = null;
            let tr = {transitioned: false};
            try {
              const navRes = await this.runInTab(tabId, 'selectSeason', {
                seasonDescriptor: selectors.season,
                seasonIndex: seasonInfo.index,
                episodeDescriptor: selectors.episode,
                goDescriptor: selectors.go,
                targetEpisodeIndex: isFirstSelectedSeason ? startEpisodeIndex : 0
              }, {allFrames: false});
              info = navRes[0]?.result;
              const hintUrl = resolveUrl(info?.optionUrlHint, prevUrl);
              const expectNavigation = Boolean(info?.usedGo || (hintUrl && hintUrl !== prevUrl));
              tr = await transition.wait({
                timeoutMs: expectNavigation ? 6000 : 10000,
                expectNavigation,
                signal: this.runController.signal
              });
            }
            finally {
              transition.dispose();
            }

            const hintUrl = resolveUrl(info?.optionUrlHint, prevUrl);
            if (!tr.transitioned && hintUrl && hintUrl !== prevUrl) {
              await chrome.tabs.update(tabId, {url: hintUrl});
              await this.waitForTabComplete(tabId, 15000, this.runController.signal);
            }

            state = await this.readLiveStateWithRetry(tabId, selectors, {signal: this.runController.signal});
            // Safety fallback: if page still reports previous season and we have a direct URL, navigate directly
            if (state && state.currentSeasonIndex !== seasonInfo.index && hintUrl && hintUrl !== state.href) {
              await chrome.tabs.update(tabId, {url: hintUrl});
              await this.waitForTabComplete(tabId, 15000, this.runController.signal);
              state = await this.readLiveStateWithRetry(tabId, selectors, {signal: this.runController.signal});
            }
            if (!state) {
              this.emit('log', {level: 'warn', text: `Impossible de lire ${seasonInfo.text} après chargement.`});
              continue;
            }
            this.emit('log', {
              level: 'info',
              text: `${seasonInfo.text} chargée (${state.episodes?.length || 0} épisode(s) détecté(s)).`
            });
          }

          // Jump to start episode if first selected season and requested
          if (isFirstSelectedSeason && startEpisodeIndex > 0 && state?.episodes?.length > startEpisodeIndex && state.currentEpisodeIndex !== startEpisodeIndex) {
            this.emit('status', {text: `Navigation vers l'épisode ${startEpisodeIndex + 1}...`});
            const prevUrl = state.href;
            const prevSig = state.domSignature;
            const transition = this.beginPageTransition(tabId, prevUrl, prevSig);
            let info = null;
            let tr = {transitioned: false};
            try {
              const epRes = await this.runInTab(tabId, 'selectEpisode', {
                episodeDescriptor: selectors.episode,
                episodeIndex: startEpisodeIndex,
                goDescriptor: selectors.go
              }, {allFrames: false});
              info = epRes[0]?.result;
              const hintUrl = resolveUrl(info?.optionUrlHint, prevUrl);
              const expectNavigation = Boolean(info?.usedGo || (hintUrl && hintUrl !== prevUrl));
              tr = await transition.wait({
                timeoutMs: expectNavigation ? 6000 : 10000,
                expectNavigation,
                signal: this.runController.signal
              });
            }
            finally {
              transition.dispose();
            }
            const hintUrl = resolveUrl(info?.optionUrlHint, prevUrl);
            if (!tr.transitioned && hintUrl && hintUrl !== prevUrl) {
              await chrome.tabs.update(tabId, {url: hintUrl});
              await this.waitForTabComplete(tabId, 15000, this.runController.signal);
            }
            state = await this.readLiveStateWithRetry(tabId, selectors, {signal: this.runController.signal});
          }

          const visitedKeys = new Set();
          let epCountInSeason = 0;

          while (!this.aborted) {
            await this.waitIfPaused();

            state = await this.readLiveStateWithRetry(tabId, selectors, {signal: this.runController.signal});
            if (!state) {
              this.emit('log', {level: 'warn', text: `Impossible de lire la page (${seasonInfo.text}) — arrêt de la saison.`});
              break;
            }

            const currentEpIdx = state.episodes?.length ? state.currentEpisodeIndex : epCountInSeason;
            const currentEpObj = state.episodes?.[currentEpIdx];
            const epKey = `${seasonInfo.index}|${currentEpIdx}|${state.href}`;
            if (visitedKeys.has(epKey)) {
              this.emit('log', {level: 'warn', text: `Épisode déjà visité (${state.href}) — fin de ${seasonInfo.text}.`});
              break;
            }
            visitedKeys.add(epKey);

            if (isFirstSelectedSeason && endEpisodeIndex !== null && currentEpIdx > endEpisodeIndex) {
              break;
            }
            if (maxEpisodes > 0 && globalStats.processed >= maxEpisodes) {
              break;
            }

            const episodeNum = currentEpObj ? extractNumber(currentEpObj.text, currentEpIdx + 1) : (currentEpIdx + 1);
            const baseFilename = formatEpisodeFilename(filenameTemplate, {
              series: seriesTitle,
              seasonNum,
              episodeNum,
              seasonLabel: seasonInfo.text || `Saison ${seasonNum}`,
              episodeLabel: currentEpObj?.text || `Episode ${episodeNum}`,
              title: state.title || seriesTitle
            });

            const epTotalInSeason = state.episodes?.length || 0;
            this.emit('global-progress', {
              seasonIndex: sIdx + 1,
              seasonTotal: selectedSeasons.length,
              episodeIndex: currentEpIdx + 1,
              episodeTotal: epTotalInSeason,
              label: `${seasonInfo.text || `S${seasonNum}`} — ${baseFilename}`,
              stats: {...globalStats}
            });

            const epId = `${sIdx}-${currentEpIdx}-${Date.now()}`;
            const fileKey = `${sIdx}|${baseFilename.toLowerCase()}`;

            globalStats.processed += 1;
            epCountInSeason += 1;

            try {
              // 1. Skip-if-exists (or already downloading in flight) check
              if (skipExisting) {
                if (this.inFlightFiles.has(fileKey)) {
                  globalStats.skipped += 1;
                  this.emit('episode-update', {
                    id: epId,
                    name: baseFilename,
                    status: 'skipped',
                    detail: 'Déjà en cours de téléchargement'
                  });
                }
                else {
                  const existingSize = await this.fileExistsNonEmpty(targetDir, baseFilename);
                  if (existingSize) {
                    globalStats.skipped += 1;
                    this.emit('episode-update', {
                      id: epId,
                      name: baseFilename,
                      status: 'skipped',
                      detail: `Déjà présent (${formatBytes(existingSize)})`
                    });
                    // Advance cleanly without clicking Play
                  }
                  else {
                    await this.queueOrRunEpisode({
                      tabId,
                      targetDir,
                      baseFilename,
                      fileKey,
                      epId,
                      selectors,
                      mirrorFallback,
                      cloudflareWaitSec,
                      playRetries,
                      streamTimeoutSec,
                      closePopups,
                      maxConcurrent,
                      globalStats
                    });
                  }
                }
              }
              else {
                await this.queueOrRunEpisode({
                  tabId,
                  targetDir,
                  baseFilename,
                  fileKey,
                  epId,
                  selectors,
                  mirrorFallback,
                  cloudflareWaitSec,
                  playRetries,
                  streamTimeoutSec,
                  closePopups,
                  maxConcurrent,
                  globalStats
                });
              }
            }
            catch (err) {
              if (this.aborted || err?.message === 'SEASON_STOPPED') {
                throw err;
              }
              if (err?.message === 'EPISODE_SKIPPED') {
                globalStats.skipped += 1;
                this.emit('episode-update', {
                  id: epId,
                  name: baseFilename,
                  status: 'skipped',
                  detail: 'Passé par l’utilisateur'
                });
              }
              else {
                globalStats.failed += 1;
                this.emit('episode-update', {
                  id: epId,
                  name: baseFilename,
                  status: 'error',
                  detail: err?.message || 'Erreur inconnue'
                });
              }
            }
            finally {
              this.captureController = null;
            }

            if (this.aborted) {
              break;
            }
            if (isFirstSelectedSeason && endEpisodeIndex !== null && currentEpIdx >= endEpisodeIndex) {
              break;
            }
            if (maxEpisodes > 0 && globalStats.processed >= maxEpisodes) {
              break;
            }

            // Advance to next episode
            const preAdvance = await this.readLiveStateWithRetry(tabId, selectors, {signal: this.runController.signal});
            if (!preAdvance) {
              this.emit('log', {level: 'warn', text: `Impossible de lire l’état avant passage à l’épisode suivant.`});
              break;
            }
            const canNextBtn = Boolean(preAdvance.nextEnabled);
            const hasNextOption = preAdvance.episodes?.length > 0 && preAdvance.currentEpisodeIndex + 1 < preAdvance.episodes.length;

            if (!canNextBtn && !hasNextOption) {
              this.emit('log', {level: 'info', text: `Fin de ${seasonInfo.text || `Saison ${seasonNum}`}.`});
              break;
            }

            if (delayBetweenEpisodesSec > 0) {
              this.emit('status', {text: `Attente ${delayBetweenEpisodesSec}s avant l’épisode suivant...`});
              await sleep(delayBetweenEpisodesSec * 1000, this.runController.signal);
            }
            await this.waitIfPaused();

            const prevUrl = preAdvance.href;
            const prevSig = preAdvance.domSignature;
            let transitioned = false;

            if (canNextBtn) {
              this.emit('status', {text: 'Passage à l’épisode suivant...'});
              const transition = this.beginPageTransition(tabId, prevUrl, prevSig);
              let nextHref = '';
              try {
                const nextRes = await this.runInTab(tabId, 'clickNext', {nextDescriptor: selectors.next}, {allFrames: false});
                const nInfo = nextRes[0]?.result;
                nextHref = resolveUrl(nInfo?.href, prevUrl);
                if (nInfo?.clicked) {
                  const expectNavigation = Boolean(nextHref && nextHref !== prevUrl);
                  const tr = await transition.wait({
                    timeoutMs: expectNavigation ? 6000 : 12000,
                    expectNavigation,
                    signal: this.runController.signal
                  });
                  transitioned = tr.transitioned;
                }
              }
              finally {
                transition.dispose();
              }
              if (!transitioned && nextHref && nextHref !== prevUrl) {
                await chrome.tabs.update(tabId, {url: nextHref});
                await this.waitForTabComplete(tabId, 15000, this.runController.signal);
                transitioned = true;
              }
            }
            if (!transitioned && hasNextOption) {
              const targetIdx = preAdvance.currentEpisodeIndex + 1;
              const transition = this.beginPageTransition(tabId, prevUrl, prevSig);
              let hintUrl = '';
              try {
                const epRes = await this.runInTab(tabId, 'selectEpisode', {
                  episodeDescriptor: selectors.episode,
                  episodeIndex: targetIdx,
                  goDescriptor: selectors.go
                }, {allFrames: false});
                const info = epRes[0]?.result;
                hintUrl = resolveUrl(info?.optionUrlHint, prevUrl);
                const expectNavigation = Boolean(info?.usedGo || (hintUrl && hintUrl !== prevUrl));
                const tr = await transition.wait({
                  timeoutMs: expectNavigation ? 6000 : 12000,
                  expectNavigation,
                  signal: this.runController.signal
                });
                transitioned = tr.transitioned;
              }
              finally {
                transition.dispose();
              }
              if (!transitioned && hintUrl && hintUrl !== prevUrl) {
                await chrome.tabs.update(tabId, {url: hintUrl});
                await this.waitForTabComplete(tabId, 15000, this.runController.signal);
                transitioned = true;
              }
            }
            if (!transitioned) {
              this.emit('log', {level: 'warn', text: 'Impossible de passer à l’épisode suivant (fin de saison ?).'});
              break;
            }
          }

          if (maxEpisodes > 0 && globalStats.processed >= maxEpisodes) {
            break;
          }
        }

        // Drain remaining in-flight parallel downloads before finishing
        if (this.activeDownloads.size > 0) {
          if (!this.aborted) {
            this.emit('status', {
              text: `Finalisation de ${this.activeDownloads.size} téléchargement(s) en cours...`
            });
          }
          await Promise.allSettled([...this.activeDownloads.values()].map(d => d.promise));
        }

        this.emit('state', {status: 'done', stats: {...globalStats}});
      }
      catch (e) {
        if (this.aborted || e?.message === 'SEASON_STOPPED') {
          this.emit('state', {status: 'stopped', stats: {...globalStats}});
        }
        else {
          this.emit('state', {status: 'error', error: e?.message || String(e), stats: {...globalStats}});
        }
      }
      finally {
        if (this.activeDownloads.size > 0) {
          for (const job of this.activeDownloads.values()) {
            try {
              job.controller.abort(Error('SEASON_STOPPED'));
            }
            catch (e) {}
          }
          await Promise.allSettled([...this.activeDownloads.values()].map(d => d.promise));
        }
        await self.refererNet?.removeAllScoped?.();
        self.wakeLockControl?.release?.();
        this.activeDownloads.clear();
        this.inFlightFiles.clear();
        this.slotWaiters = [];
        this.emitActiveDownloads();
        this.disconnectMonitor();
        this.running = false;
        this.paused = false;
        self.seasonRunning = false;
        self.seasonAutoMode = false;
        delete self.seasonAutoQuality;
      }
    }

    async queueOrRunEpisode(ctx) {
      const {maxConcurrent} = ctx;

      // Apply backpressure before capturing stream so stream tokens stay fresh
      if (maxConcurrent > 1) {
        await this.waitForDownloadSlot(maxConcurrent);
      }

      this.captureController = new AbortController();
      const captured = await this.captureEpisodeStream({
        ...ctx,
        epSignal: this.captureController.signal
      });
      this.captureController = null;

      // Register immediately so next episode never re-captures the same URL or file
      this.downloadedUrls.add(captured.stream.url);
      if (captured.siblingAudioUrl) {
        this.downloadedUrls.add(captured.siblingAudioUrl);
      }
      this.inFlightFiles.add(ctx.fileKey);

      const downloadController = new AbortController();
      const jobRecord = {
        id: ctx.epId,
        name: captured.fullName,
        controller: downloadController,
        promise: null,
        percent: 0,
        detail: 'Démarrage...',
        muxed: Boolean(captured.siblingAudioUrl),
        fileKey: ctx.fileKey
      };
      this.activeDownloads.set(ctx.epId, jobRecord);
      const dlPromise = this.runEpisodeDownload({
        epId: ctx.epId,
        fullName: captured.fullName,
        fileKey: ctx.fileKey,
        stream: captured.stream,
        capturedUrls: captured.capturedUrls,
        siblingAudioUrl: captured.siblingAudioUrl,
        referer: captured.referer,
        fileHandle: captured.fileHandle,
        maxConcurrent,
        downloadController,
        globalStats: ctx.globalStats
      });
      jobRecord.promise = dlPromise;
      this.emitActiveDownloads();

      if (maxConcurrent <= 1) {
        await dlPromise;
      }
    }

    async captureEpisodeStream(ctx) {
      const {
        tabId,
        targetDir,
        baseFilename,
        epId,
        epSignal,
        selectors,
        mirrorFallback,
        cloudflareWaitSec,
        playRetries,
        streamTimeoutSec,
        closePopups
      } = ctx;

      this.emit('episode-update', {
        id: epId,
        name: baseFilename,
        status: 'detecting',
        detail: 'Recherche du flux vidéo...'
      });

      const stream = await this.captureStreamWithRetries({
        tabId,
        epId,
        baseFilename,
        epSignal,
        selectors,
        mirrorFallback,
        cloudflareWaitSec,
        playRetries,
        streamTimeoutSec,
        closePopups
      });

      if (!stream) {
        throw Error('Aucun flux vidéo détecté.');
      }

      const capturedUrls = this.capturedStreams.map(s => s.url).filter(Boolean);
      const siblingAudioUrl = isManifestStream(stream) ?
        (self.StreamMuxer?.findPairedAudioUrl?.(stream.url, capturedUrls) || null) :
        null;

      // Silence and pause video in tab so browser doesn't compete for bandwidth
      await this.runInTab(tabId, 'pauseAndMuteMedia', null, {allFrames: true});

      const defaultFormat = document.getElementById('default-format')?.value || 'mkv';
      const ext = getStreamExtension(stream, defaultFormat);
      const fullName = `${baseFilename}.${ext}`;

      this.emit('episode-update', {
        id: epId,
        name: fullName,
        status: 'downloading',
        detail: 'Préparation du téléchargement...',
        percent: 0
      });

      const referer = await this.resolveStreamReferer(tabId, stream);
      const fileHandle = await targetDir.getFileHandle(fullName, {create: true});

      return {
        stream,
        capturedUrls,
        siblingAudioUrl,
        referer,
        fullName,
        fileHandle
      };
    }

    async runEpisodeDownload(job) {
      const {
        epId,
        fullName,
        fileKey,
        stream,
        siblingAudioUrl,
        referer,
        fileHandle,
        maxConcurrent,
        downloadController,
        globalStats
      } = job;

      const perEpisodeThreads = maxConcurrent >= 3 ? 2 : (maxConcurrent === 2 ? 3 : null);
      const targetUrls = [stream.url, ...(siblingAudioUrl ? [siblingAudioUrl] : [])];

      if (referer && /^https?:\/\//i.test(referer)) {
        await self.refererNet?.addScoped?.(epId, targetUrls, referer);
      }

      const autoOptions = {
        auto: true,
        signal: downloadController.signal,
        ...(perEpisodeThreads ? {threads: perEpisodeThreads} : {}),
        onProgress: p => {
          const pct = Number.isFinite(p.percent) ? Math.max(0, Math.min(100, p.percent)) : 0;
          const detail = p.totalSegments > 1 ?
            `${pct.toFixed(1)}% [${p.current}/${p.totalSegments}] (${formatBytes(p.fetched)})` :
            (p.totalBytes ? `${pct.toFixed(1)}% (${formatBytes(p.fetched)} / ${formatBytes(p.totalBytes)})` : formatBytes(p.fetched));
          const active = this.activeDownloads.get(epId);
          if (active) {
            active.percent = pct;
            active.detail = detail;
            if (p.muxed) {
              active.muxed = true;
            }
          }
          this.emit('episode-update', {
            id: epId,
            name: fullName,
            status: 'downloading',
            percent: pct,
            detail
          });
          this.emitActiveDownloads();
        }
      };

      const ensureSegmentReferer = async (segments, muxInfo) => {
        if (!referer || !/^https?:\/\//i.test(referer)) {
          return;
        }
        const extraUrls = [];
        if (segments?.[0]?.uri) {
          extraUrls.push(segments[0].uri);
        }
        if (muxInfo?.audioSegments?.[0]?.uri) {
          extraUrls.push(muxInfo.audioSegments[0].uri);
        }
        const newUrls = [];
        const knownHosts = new Set();
        for (const raw of targetUrls) {
          try {
            knownHosts.add(new URL(raw).hostname.toLowerCase());
          }
          catch (e) {}
        }
        for (const raw of extraUrls) {
          try {
            const h = new URL(raw).hostname.toLowerCase();
            if (h && !knownHosts.has(h)) {
              knownHosts.add(h);
              newUrls.push(raw);
            }
          }
          catch (e) {}
        }
        if (newUrls.length) {
          targetUrls.push(...newUrls);
          await self.refererNet?.addScoped?.(epId, targetUrls, referer);
        }
      };

      let result = null;
      try {
        if (isManifestStream(stream)) {
          result = await self.seasonParse(stream.url, fileHandle, undefined, undefined, async (segments, file, codec, muxInfo) => {
            let effectiveMux = muxInfo || null;
            if (!effectiveMux?.audioSegments?.length && siblingAudioUrl && typeof m3u8Parser !== 'undefined') {
              try {
                const ar = await fetch(siblingAudioUrl, {signal: downloadController.signal});
                if (ar.ok) {
                  const ap = new m3u8Parser.Parser();
                  ap.push(await ar.text());
                  ap.end();
                  const aSegs = (ap.manifest?.segments || []).map(s => ({...s, base: siblingAudioUrl}));
                  if (aSegs.length) {
                    effectiveMux = {audioSegments: aSegs, audioMeta: {uri: siblingAudioUrl}};
                  }
                }
              }
              catch (e) {}
            }
            await ensureSegmentReferer(segments, effectiveMux);
            return self.seasonDownload(segments, file, codec, autoOptions, effectiveMux);
          });
        }
        else {
          result = await self.seasonDownload([{uri: stream.url}], fileHandle, '', autoOptions);
        }
        globalStats.completed += 1;
        const tag = result?.muxed ? ' [V+A]' : '';
        this.emit('episode-update', {
          id: epId,
          name: fullName,
          status: 'done',
          percent: 100,
          detail: result?.bytes ? `Terminé${tag} (${formatBytes(result.bytes)})` : `Terminé${tag}`
        });
        this.emit('global-stats', {stats: {...globalStats}});
      }
      catch (err) {
        if (this.aborted || err?.message === 'SEASON_STOPPED') {
          this.emit('episode-update', {
            id: epId,
            name: fullName,
            status: 'skipped',
            detail: 'Arrêté'
          });
        }
        else if (err?.message === 'EPISODE_SKIPPED') {
          globalStats.skipped += 1;
          this.emit('episode-update', {
            id: epId,
            name: fullName,
            status: 'skipped',
            detail: 'Annulé par l’utilisateur'
          });
          this.emit('global-stats', {stats: {...globalStats}});
        }
        else {
          globalStats.failed += 1;
          this.emit('episode-update', {
            id: epId,
            name: fullName,
            status: 'error',
            detail: err?.message || 'Erreur inconnue'
          });
          this.emit('global-stats', {stats: {...globalStats}});
        }
      }
      finally {
        this.activeDownloads.delete(epId);
        this.inFlightFiles.delete(fileKey);
        await self.refererNet?.removeScoped?.(epId);
        this.emitActiveDownloads();
        this.notifySlotFree();
      }
    }

    async captureStreamWithRetries({tabId, epId, baseFilename, epSignal, selectors, mirrorFallback, cloudflareWaitSec = 15, playRetries = 6, streamTimeoutSec = 30, closePopups}) {
      const state = await this.readLiveState(tabId, selectors);
      const mirrors = state?.mirrors || [];
      const maxMirrors = (mirrorFallback && mirrors.length > 0) ? Math.min(mirrors.length, 8) : (mirrors.length > 0 ? 1 : 1);
      const preferredMirrorText = selectors.mirror?.preferredText || '';

      const handleCaptchaPassively = async reason => {
        this.emit('episode-update', {
          id: epId,
          name: baseFilename,
          status: 'detecting',
          detail: `Anti-bot détecté — attente auto (${cloudflareWaitSec}s)...`
        });
        const autoRes = await this.waitForCaptchaAutoClear(tabId, {
          maxWaitMs: Math.max(5, Number(cloudflareWaitSec) || 15) * 1000,
          signal: epSignal
        });
        if (autoRes === 'stream-ready') {
          return 'stream-ready';
        }
        if (autoRes === 'cleared') {
          this.emit('episode-update', {
            id: epId,
            name: baseFilename,
            status: 'detecting',
            detail: 'Vérification validée — recherche du bouton Play...'
          });
          return 'cleared';
        }
        // Only pause for manual intervention if challenge is still visible after auto-wait
        this.emit('episode-update', {
          id: epId,
          name: baseFilename,
          status: 'manual',
          detail: reason
        });
        const manualAction = await this.waitForManualAction(tabId, reason, {
          allowAutoStreamResume: true,
          watchCaptchaClear: true,
          signal: epSignal
        });
        if (manualAction === 'stop') {
          throw Error('SEASON_STOPPED');
        }
        if (manualAction === 'skip') {
          throw Error('EPISODE_SKIPPED');
        }
        return manualAction;
      };

      for (let mIdx = 0; mIdx < maxMirrors; mIdx += 1) {
        if (epSignal.aborted) {
          throw epSignal.reason || Error('EPISODE_SKIPPED');
        }

        await this.clearTabMediaStorage(tabId);

        // Select mirror if needed (first mirror only if no iframe/video yet, or always on fallback)
        const liveBefore = await this.readLiveState(tabId, selectors);
        const needMirrorClick = selectors.mirror?.selector && (mIdx > 0 || (!liveBefore?.hasPlayerIframe && !liveBefore?.hasVideo));
        if (needMirrorClick) {
          this.emit('episode-update', {
            id: epId,
            name: baseFilename,
            status: 'detecting',
            detail: mIdx === 0 && preferredMirrorText ?
              `Sélection du lecteur ${preferredMirrorText}...` :
              `Sélection du lecteur ${mIdx + 1}/${maxMirrors}...`
          });
          if (closePopups) {
            this.armPopupGuard(tabId, 2000);
          }
          await this.runInTab(tabId, 'selectMirror', {
            mirrorDescriptor: selectors.mirror,
            preferredText: mIdx === 0 ? preferredMirrorText : '',
            fallbackIndex: mIdx === 0 && preferredMirrorText ? null : mIdx
          }, {allFrames: false});
          await this.waitForPlayerOrCaptcha(tabId, selectors, {maxWaitMs: 6500, signal: epSignal});
        }

        // Passive Cloudflare / anti-bot check — NEVER clicks or bypasses
        const captcha = await this.detectCaptchaAllFrames(tabId);
        if (captcha.detected) {
          const outcome = await handleCaptchaPassively(captcha.reason);
          if (outcome === 'stream-ready') {
            const best = await this.waitForBestStream(tabId, {timeoutMs: 3000, settleMs: 1200, signal: epSignal});
            if (best) {
              return best;
            }
          }
        }

        // Adaptive multi-click Play loop (handles 2-3 click shield overlays, top-gate -> iframe, and dead-mirror fast-skip)
        const mirrorDeadline = Date.now() + Math.max(12000, streamTimeoutSec * 1000);
        const hasFreshStream = () => this.capturedStreams.some(s => s.score >= 60 && !this.downloadedUrls.has(s.url));
        let mountWaits = 0;
        let topGateClicks = 0;

        for (let attempt = 1; attempt <= playRetries; attempt += 1) {
          if (epSignal.aborted) {
            throw epSignal.reason || Error('EPISODE_SKIPPED');
          }

          if (closePopups) {
            this.armPopupGuard(tabId, 3500);
          }
          const playRes = await this.runInTab(tabId, 'triggerPlay', {
            playDescriptor: selectors.play,
            allowCenterFallback: true,
            attempt
          }, {allFrames: true});

          const embedResults = playRes.filter(r => r.result && r.result.isTop === false);
          const deadHit = embedResults.find(r => r.result?.deadPlayer);
          const alreadyPlaying = playRes.some(r => r.result?.alreadyPlaying);
          const clickedEmbed = embedResults.some(r => r.result?.clicked);
          const clickedTop = playRes.some(r => r.result?.isTop && r.result?.clicked);
          const overlayHit = embedResults.some(r => r.result?.overlayHit);

          // Fast skip when embed iframe explicitly reports deleted/unavailable video
          if (deadHit && !alreadyPlaying && !hasFreshStream()) {
            await sleep(600, epSignal);
            if (!hasFreshStream()) {
              this.emit('episode-update', {
                id: epId,
                name: baseFilename,
                status: 'detecting',
                detail: `Lecteur indisponible (${deadHit.result.reason}) — lecteur suivant...`
              });
              break;
            }
          }

          // Check again in case clicking Play revealed a Cloudflare challenge
          await sleep(450, epSignal);
          const capAfter = await this.detectCaptchaAllFrames(tabId);
          if (capAfter.detected) {
            const outcome = await handleCaptchaPassively(capAfter.reason);
            if (outcome === 'stream-ready') {
              const best = await this.waitForBestStream(tabId, {timeoutMs: 3000, settleMs: 1200, signal: epSignal});
              if (best) {
                return best;
              }
            }
            // Retry Play right after Cloudflare cleared without consuming an attempt
            attempt = Math.max(0, attempt - 1);
            continue;
          }

          // Top-frame gate button (e.g. #click_me) clicked to reveal embed iframe
          if (clickedTop && !clickedEmbed && !alreadyPlaying && topGateClicks < 2) {
            topGateClicks += 1;
            this.emit('episode-update', {
              id: epId,
              name: baseFilename,
              status: 'detecting',
              detail: 'Ouverture du lecteur...'
            });
            await sleep(1200, epSignal);
            const quickFound = await this.waitForBestStream(tabId, {timeoutMs: 1000, settleMs: 800, signal: epSignal});
            if (quickFound) {
              return quickFound;
            }
            attempt -= 1;
            continue;
          }

          // Wait briefly if neither top gate nor iframe Play is mounted yet
          if (!clickedEmbed && !clickedTop && !alreadyPlaying && mountWaits < 3 && !hasFreshStream()) {
            mountWaits += 1;
            this.emit('episode-update', {
              id: epId,
              name: baseFilename,
              status: 'detecting',
              detail: 'Attente du chargement du lecteur...'
            });
            await sleep(1400, epSignal);
            attempt -= 1;
            continue;
          }

          const remainingMs = Math.max(1500, mirrorDeadline - Date.now());
          let probeMs;
          if (overlayHit && !alreadyPlaying && attempt < playRetries) {
            probeMs = Math.min(1400, remainingMs);
            this.emit('episode-update', {
              id: epId,
              name: baseFilename,
              status: 'detecting',
              detail: `Overlay fermé (${attempt}/${playRetries}) — clic suivant...`
            });
          }
          else if (!alreadyPlaying && attempt <= 3 && attempt < playRetries) {
            probeMs = Math.min(2300, remainingMs);
            this.emit('episode-update', {
              id: epId,
              name: baseFilename,
              status: 'detecting',
              detail: `Attente du flux (clic ${attempt}/${playRetries})...`
            });
          }
          else {
            probeMs = Math.min(
              Math.max(4000, Math.round((streamTimeoutSec * 1000) / Math.max(2, playRetries - 1))),
              remainingMs
            );
            this.emit('episode-update', {
              id: epId,
              name: baseFilename,
              status: 'detecting',
              detail: `Attente du flux (tentative ${attempt}/${playRetries})...`
            });
          }

          const found = await this.waitForBestStream(tabId, {
            timeoutMs: probeMs,
            settleMs: overlayHit ? 900 : 1800,
            signal: epSignal
          });
          if (found) {
            return found;
          }

          // If playback or buffering already started during a short probe, wait longer instead of clicking again
          if (!overlayHit && attempt <= 3 && attempt < playRetries && Date.now() < mirrorDeadline) {
            const playbackRes = await this.runInTab(tabId, 'getMediaPlaybackState', null, {allFrames: true});
            const isActive = playbackRes.some(r => r.result?.playing || r.result?.buffering);
            if (isActive) {
              const extWait = Math.min(6000, Math.max(1500, mirrorDeadline - Date.now()));
              const extFound = await this.waitForBestStream(tabId, {
                timeoutMs: extWait,
                settleMs: 1800,
                signal: epSignal
              });
              if (extFound) {
                return extFound;
              }
            }
          }

          if (Date.now() >= mirrorDeadline && attempt < playRetries) {
            break;
          }
        }
      }

      // Final fallback: ask user to intervene manually before giving up
      this.emit('episode-update', {
        id: epId,
        name: baseFilename,
        status: 'manual',
        detail: 'Flux introuvable — lancez la lecture manuellement.'
      });
      const manual = await this.waitForManualAction(
        tabId,
        `Aucun flux détecté pour "${baseFilename}". Lancez la lecture dans l’onglet ou cliquez sur Passer.`,
        {allowAutoStreamResume: true, watchCaptchaClear: true, signal: epSignal}
      );
      if (manual === 'stop') {
        throw Error('SEASON_STOPPED');
      }
      if (manual === 'skip') {
        throw Error('EPISODE_SKIPPED');
      }
      return await this.waitForBestStream(tabId, {timeoutMs: 8000, settleMs: 1500, signal: epSignal});
    }
  }

  self.SeasonOrchestrator = SeasonOrchestrator;
}
