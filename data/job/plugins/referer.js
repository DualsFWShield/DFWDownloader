/**
    MyGet - A multi-thread downloading library
    Copyright (C) 2014-2022 [Chandler Stimson]

    This program is free software: you can redistribute it and/or modify
    it under the terms of the Mozilla Public License as published by
    the Mozilla Foundation, either version 2 of the License, or
    (at your option) any later version.
    This program is distributed in the hope that it will be useful,
    but WITHOUT ANY WARRANTY; without even the implied warranty of
    MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
    Mozilla Public License for more details.
    You should have received a copy of the Mozilla Public License
    along with this program.  If not, see {https://www.mozilla.org/en-US/MPL/}.

    GitHub: https://github.com/chandler-stimson/live-stream-downloader/
    Homepage: https://webextension.org/listing/hls-downloader.html
*/

/* global events args */

const refererEl = document.getElementById('referer');
if (refererEl) {
  refererEl.textContent = args.get('href') || 'Empty';
}

let ruleQueue = Promise.resolve();
const enqueue = fn => {
  const next = ruleQueue.then(fn, fn);
  ruleQueue = next.catch(() => {});
  return next;
};

const getJobTabId = async () => {
  let tab = null;
  try {
    tab = await chrome.tabs.getCurrent();
  }
  catch (e) {}
  if (!tab) {
    [tab] = await new Promise(resolve => chrome.tabs.query({
      active: true,
      currentWindow: true
    }, resolve));
  }
  return tab?.id || null;
};

const buildHeaders = initiator => {
  const parsed = new URL(initiator);
  const {origin} = parsed;
  const refererValue = (parsed.pathname === '/' && !initiator.endsWith('/')) ?
    initiator + '/' : initiator;

  return [{
    'operation': 'set',
    'header': 'origin',
    'value': origin
  }, {
    'operation': 'set',
    'header': 'referer',
    'value': refererValue
  }];
};

const extractHostsAndPrefixes = (targetUrls = []) => {
  const hosts = new Set();
  const prefixes = new Set();

  for (const raw of targetUrls) {
    if (!raw || typeof raw !== 'string') {
      continue;
    }
    try {
      const u = new URL(raw);
      if (u.protocol !== 'http:' && u.protocol !== 'https:') {
        continue;
      }
      if (u.hostname) {
        hosts.add(u.hostname.toLowerCase());
      }
      const lastSlash = u.pathname.lastIndexOf('/');
      if (lastSlash > 0) {
        const prefix = `${u.origin}${u.pathname.slice(0, lastSlash + 1)}`;
        if (prefix.length > u.origin.length + 1 && /^[\x20-\x7e]+$/.test(prefix)) {
          prefixes.add(prefix);
        }
      }
    }
    catch (e) {}
  }

  return {
    uniqueHosts: [...hosts],
    uniquePrefixes: [...prefixes].slice(0, 4)
  };
};

const scopedJobs = new Map(); // jobKey -> { ruleIds: number[], headers, initiator }
let nextScopedRuleId = 100000;

const net = {
  async add(initiator) {
    if (!initiator || initiator.startsWith('http') === false) {
      console.warn('referer skipped', initiator);
      return;
    }

    return enqueue(async () => {
      const cId = await getJobTabId();
      if (!cId) {
        return;
      }
      net.id = cId;
      const headers = buildHeaders(initiator);

      await chrome.declarativeNetRequest.updateSessionRules({
        removeRuleIds: [cId],
        addRules: [{
          'id': cId,
          'priority': 1,
          'action': {
            'type': 'modifyHeaders',
            'requestHeaders': headers
          },
          'condition': {
            'tabIds': [cId]
          }
        }]
      });
    });
  },
  remove() {
    return enqueue(async () => {
      if (net.id) {
        await chrome.declarativeNetRequest.updateSessionRules({
          removeRuleIds: [net.id]
        });
      }
    });
  },
  addScoped(jobKey, targetUrls = [], initiator = '') {
    if (!jobKey || !initiator || initiator.startsWith('http') === false) {
      return Promise.resolve();
    }

    return enqueue(async () => {
      const cId = await getJobTabId();
      if (!cId) {
        return;
      }
      net.id = cId;

      const headers = buildHeaders(initiator);
      const {uniqueHosts, uniquePrefixes} = extractHostsAndPrefixes(targetUrls);
      const prev = scopedJobs.get(jobKey);
      const removeRuleIds = [...(prev?.ruleIds || []), cId];
      const addRules = [];
      const jobOnlyRuleIds = [];

      if (uniqueHosts.length) {
        const id = nextScopedRuleId++;
        jobOnlyRuleIds.push(id);
        addRules.push({
          'id': id,
          'priority': 2,
          'action': {
            'type': 'modifyHeaders',
            'requestHeaders': headers
          },
          'condition': {
            'tabIds': [cId],
            'requestDomains': uniqueHosts
          }
        });
      }

      for (const prefix of uniquePrefixes) {
        const id = nextScopedRuleId++;
        jobOnlyRuleIds.push(id);
        addRules.push({
          'id': id,
          'priority': 3,
          'action': {
            'type': 'modifyHeaders',
            'requestHeaders': headers
          },
          'condition': {
            'tabIds': [cId],
            'urlFilter': '|' + prefix
          }
        });
      }

      // Keep a low-priority fallback rule for redirected edge CDNs
      addRules.push({
        'id': cId,
        'priority': 1,
        'action': {
          'type': 'modifyHeaders',
          'requestHeaders': headers
        },
        'condition': {
          'tabIds': [cId]
        }
      });

      await chrome.declarativeNetRequest.updateSessionRules({
        removeRuleIds,
        addRules
      });

      scopedJobs.set(jobKey, {
        ruleIds: jobOnlyRuleIds,
        headers,
        initiator
      });

      const el = document.getElementById('referer');
      if (el) {
        el.textContent = initiator;
      }
    });
  },
  removeScoped(jobKey) {
    if (!jobKey) {
      return Promise.resolve();
    }

    return enqueue(async () => {
      const rec = scopedJobs.get(jobKey);
      if (!rec) {
        return;
      }
      scopedJobs.delete(jobKey);

      const removeRuleIds = [...rec.ruleIds];
      const addRules = [];

      if (net.id) {
        removeRuleIds.push(net.id);
        if (scopedJobs.size > 0) {
          const remaining = [...scopedJobs.values()];
          const last = remaining[remaining.length - 1];
          addRules.push({
            'id': net.id,
            'priority': 1,
            'action': {
              'type': 'modifyHeaders',
              'requestHeaders': last.headers
            },
            'condition': {
              'tabIds': [net.id]
            }
          });
        }
      }

      if (removeRuleIds.length || addRules.length) {
        const update = {removeRuleIds};
        if (addRules.length) {
          update.addRules = addRules;
        }
        await chrome.declarativeNetRequest.updateSessionRules(update);
      }
    });
  },
  removeAllScoped() {
    return enqueue(async () => {
      const removeRuleIds = [];
      for (const rec of scopedJobs.values()) {
        removeRuleIds.push(...rec.ruleIds);
      }
      scopedJobs.clear();
      if (net.id) {
        removeRuleIds.push(net.id);
      }
      if (removeRuleIds.length) {
        await chrome.declarativeNetRequest.updateSessionRules({
          removeRuleIds: [...new Set(removeRuleIds)]
        });
      }
    });
  }
};

events.before.add(async o => {
  const referer = o.initiator || args.get('href');
  if (referer.startsWith('http')) {
    await net.add(referer);
  }
  const el = document.getElementById('referer');
  if (el) {
    el.textContent = referer || 'Empty';
  }
});

events.after.add(() => {
  net.remove();
});

self.refererNet = net;
