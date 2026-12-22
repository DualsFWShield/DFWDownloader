/**
    Season Pilot - Background monitor & popup guard for Live Stream Downloader
    License: MPL-2.0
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
    const openerId = tab.openerTabId;
    if (!openerId || !popupGuards.has(openerId)) {
      return;
    }
    const expiresAt = popupGuards.get(openerId);
    if (Date.now() > expiresAt) {
      popupGuards.delete(openerId);
      return;
    }
    if (tab.id === openerId) {
      return;
    }
    const url = tab.pendingUrl || tab.url || '';
    if (url.startsWith('chrome-extension://') || url.startsWith('moz-extension://')) {
      return;
    }
    chrome.tabs.remove(tab.id).catch(() => {});
    chrome.tabs.update(openerId, {active: true}).catch(() => {});
  });

  /* Action context menu entry */
  {
    const once = () => {
      if (once.done) {
        return;
      }
      once.done = true;
      chrome.contextMenus.create({
        title: 'Auto-Download Season / Series',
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
}
