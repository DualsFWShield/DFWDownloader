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

{
  let id;
  let content;

  self.notify = (msg, timeout = 750) => {
    if (id === undefined) {
      content = document.title;
    }
    document.title = msg;

    if (timeout) {
      clearTimeout(id);
      id = setTimeout(() => {
        document.title = content;
        id = undefined;
      }, timeout);
    }
  };
}
{
  const cache = [];

  self.prompt = (msg, buttons = {
    ok: 'Retry',
    no: 'Cancel',
    value: ''
  }, confirm = false) => {
    return new Promise((resolve, reject) => {
      const root = document.getElementById('prompt');
      cache.push({resolve, reject});

      if (root.open === false) {
        root.querySelector('p').textContent = msg;
        root.dataset.mode = confirm ? 'confirm' : 'prompt';

        root.querySelector('[name=value]').required = confirm;
        root.querySelector('[name=value]').value = buttons.value;
        root.querySelector('[name=value]').select();
        root.querySelector('[name=value]').type = isNaN(buttons.value) ? 'text' : 'number';
        root.querySelector('[value=default]').textContent = buttons.ok;
        root.querySelector('[value=cancel]').textContent = buttons.no;
        [...root.querySelectorAll('[value=extra]')].forEach((e, n) => {
          e.textContent = buttons.extra ? buttons.extra[n] : '';
        });

        let value = Error('USER_ABORT');

        root.onsubmit = e => {
          e.preventDefault();
          if (e.submitter.value === 'default') {
            value = root.querySelector('[name=value]').value;
            root.close();
          }
          else if (e.submitter.value === 'extra') {
            value = e.submitter.dataset.id;
            root.close();
          }
        };
        root.onclick = e => {
          if (e.target.type === 'button' && e.target.value === 'cancel') {
            root.close();
          }
        };
        root.onclose = () => {
          if (value instanceof Error) {
            for (const {reject} of cache) {
              reject(value);
            }
          }
          else {
            for (const {resolve} of cache) {
              resolve(value);
            }
          }
          cache.length = 0;
        };

        root.showModal();
        root.querySelector(confirm ? '[name=value]' : '[value=default]').focus();
      }
    });
  };
}

const helper = {};

/* normalize a series/media name into dot-separated filename style */
helper.toDotName = str => {
  return String(str || '')
    .replace(/['’\s\\/:*?"<>|\0]+/g, '.')
    .replace(/\.{2,}/g, '.')
    .replace(/^\.+|\.+$/g, '');
};

/* extract Series.Name.s{s}.e{e} (or Series.Name for standalone media) */
helper.formatMediaEpisodeName = ({title = '', href = '', domInfo = null} = {}) => {
  const cleanTitle = String(title || '').replace(/\s+/g, ' ').trim();
  const h1 = String(domInfo?.h1 || '').replace(/\s+/g, ' ').trim();
  const seasonText = String(domInfo?.seasonText || '').replace(/\s+/g, ' ').trim();
  const episodeText = String(domInfo?.episodeText || '').replace(/\s+/g, ' ').trim();

  let pathname = '';
  if (href) {
    try {
      pathname = new URL(href).pathname || '';
    }
    catch (e) {
      pathname = String(href);
    }
  }

  let seasonNum = null;
  let episodeNum = null;

  const parseSingleInt = (text, re) => {
    const m = String(text || '').match(re);
    if (!m) {
      return null;
    }
    const n = Number(m[1]);
    return Number.isFinite(n) && n >= 0 ? n : null;
  };

  // 1. Explicit DOM dropdowns (highest confidence)
  if (seasonText) {
    seasonNum = parseSingleInt(seasonText, /(?:saison|season|temporada|staffel|s)\s*0*(\d{1,3})\b/i) ??
      parseSingleInt(seasonText, /(\d{1,3})/);
  }
  if (episodeText) {
    episodeNum = parseSingleInt(episodeText, /(?:[ée]pisode|episode|ep\.?|cap[ií]tulo|e)\s*0*(\d{1,4})\b/i) ??
      parseSingleInt(episodeText, /(\d{1,4})/);
  }

  // 2. Combined patterns from title / h1 / URL (e.g. S02E10, s1.e1, 3x07)
  const extractCombined = str => {
    const s = String(str || '');
    const se = s.match(/\bs\s*0*(\d{1,3})\s*[._\s-]*e(?:p(?:isode)?)?\s*0*(\d{1,4})\b/i) ||
      s.match(/\b(\d{1,2})x0*(\d{1,4})\b/i);
    if (se) {
      return {s: Number(se[1]), e: Number(se[2])};
    }
    return null;
  };

  for (const src of [h1, cleanTitle, pathname]) {
    if (seasonNum !== null && episodeNum !== null) {
      break;
    }
    if (!src) {
      continue;
    }
    const combo = extractCombined(src);
    if (combo) {
      if (seasonNum === null) {
        seasonNum = combo.s;
      }
      if (episodeNum === null) {
        episodeNum = combo.e;
      }
      continue;
    }
    if (seasonNum === null) {
      const mS = src.match(/(?:^|[^a-z0-9])(?:saison|season|temporada|staffel)[\s._-]*0*(\d{1,3})(?:$|[^a-z0-9])/i) ||
        src.match(/(?:^|\/)0*(\d{1,3})-saison(?:$|\/)/i) ||
        src.match(/(?:^|\/)s0*(\d{1,3})(?:\/|$)/i);
      if (mS) {
        seasonNum = Number(mS[1]);
      }
    }
    if (episodeNum === null) {
      const mE = src.match(/(?:^|[^a-z0-9])(?:[ée]pisode|episode|ep\.?|cap[ií]tulo)[\s._-]*0*(\d{1,4})(?:$|[^a-z0-9])/i) ||
        src.match(/(?:^|\/)0*(\d{1,4})-episode(?:\.html?|\/|$)/i) ||
        src.match(/(?:^|\/)e0*(\d{1,4})(?:\.html?|\/|$)/i);
      if (mE) {
        episodeNum = Number(mE[1]);
      }
    }
  }

  if (episodeNum !== null && seasonNum === null) {
    seasonNum = 1;
  }

  const cleanSeriesCandidate = raw => {
    if (!raw) {
      return '';
    }
    let t = String(raw).replace(/\s+/g, ' ').trim();
    t = t.split(/\s*[|•—–]\s*/)[0].trim();
    t = t.replace(/\s+sur\s+[a-z0-9.-]+$/i, '').trim();
    t = t.replace(/[\s(\[{]*(?:saison|season|temporada|staffel)\s*0*\d+.*$/i, '');
    t = t.replace(/[\s(\[{]*s\s*0*\d+\s*[._\s-]*e(?:p(?:isode)?)?\s*0*\d+.*$/i, '');
    t = t.replace(/[\s(\[{]*\d{1,2}x0*\d+.*$/i, '');
    t = t.replace(/[\s(\[{]*(?:[ée]pisode|episode|ep\.?)\s*0*\d+.*$/i, '');
    t = t.replace(/\b(?:regarder|voir|streaming|film|s[ée]rie|vf|vostfr|vost|fhd|uhd|hd|4k|720p|1080p|gratuit|complet|en\s+ligne|watch|online|free|sub|dub|et)\b/gi, ' ');
    t = t.replace(/\s+-\s*$/, '').replace(/\s+/g, ' ').trim();
    if (/^(?:nouvel\s+onglet|new\s+tab|dfwdownloader|video|watch|streaming)$/i.test(t)) {
      return '';
    }
    return t;
  };

  let seriesName = cleanSeriesCandidate(h1) || cleanSeriesCandidate(cleanTitle);

  if (!seriesName && pathname) {
    const parts = pathname.split('/').filter(Boolean);
    for (const seg of parts) {
      if (/^(?:serie|series|anime|film|films|movie|movies|saison|season|watch|show|action-s|drame-s|comedie-s|horreur-s|thriller-s|sf-s|fantastique-s|aventure-s)$/i.test(seg)) {
        continue;
      }
      if (/^\d+-(?:saison|episode)(?:\.html?)?$/i.test(seg) || /^(?:saison|season|episode|ep)-\d+(?:\.html?)?$/i.test(seg) || /^[se]\d+(?:\.html?)?$/i.test(seg)) {
        continue;
      }
      const cleaned = seg
        .replace(/^\d+-/, '')
        .replace(/\.html?$/i, '')
        .replace(/[-_]+/g, ' ')
        .trim();
      if (cleaned.length >= 2) {
        seriesName = cleaned.replace(/\b\w/g, c => c.toUpperCase());
        break;
      }
    }
  }

  const dotSeries = helper.toDotName(seriesName);
  if (!dotSeries) {
    return episodeNum !== null ? `s${seasonNum}.e${episodeNum}` : 'Video';
  }
  if (episodeNum !== null) {
    return `${dotSeries}.s${seasonNum}.e${episodeNum}`;
  }
  return dotSeries;
};

const episodeNameCache = new Map();

helper.resolveEpisodeBaseName = async ({title = '', href = '', tabId = 0} = {}) => {
  const cacheKey = `${tabId}|${href}|${title}`;
  if (episodeNameCache.has(cacheKey)) {
    return episodeNameCache.get(cacheKey);
  }

  let baseName = helper.formatMediaEpisodeName({title, href});
  const hasEpisode = /\.s\d+\.e\d+$/i.test(baseName);
  const needsDomLookup = tabId > 0 && (!hasEpisode || !baseName || baseName === 'Video') &&
    typeof chrome !== 'undefined' && chrome.scripting?.executeScript;

  if (needsDomLookup) {
    try {
      const res = await chrome.scripting.executeScript({
        target: {tabId},
        func: () => {
          const h1 = document.querySelector('h1')?.textContent || '';
          let seasonText = '';
          let episodeText = '';
          for (const sel of document.querySelectorAll('select')) {
            const style = getComputedStyle(sel);
            if (style.display === 'none' || style.visibility === 'hidden') {
              continue;
            }
            const meta = `${sel.id || ''} ${sel.name || ''} ${sel.className || ''}`.toLowerCase();
            const optText = sel.options?.[sel.selectedIndex]?.textContent || '';
            if (!seasonText && (/season|saison|temporada|staffel/.test(meta) || /saison|season/i.test(optText))) {
              seasonText = optText;
            }
            else if (!episodeText && (/episode|ep\b|cap/.test(meta) || /[ée]pisode|episode/i.test(optText))) {
              episodeText = optText;
            }
          }
          if (!seasonText || !episodeText) {
            for (const chip of document.querySelectorAll('.active, .selected, .current, [aria-current="page"], [aria-current="true"]')) {
              const txt = (chip.textContent || '').replace(/\s+/g, ' ').trim();
              if (!txt || txt.length > 32) {
                continue;
              }
              if (!seasonText && /(?:saison|season)\s*\d+/i.test(txt)) {
                seasonText = txt;
              }
              else if (!episodeText && /(?:[ée]pisode|episode|ep\.?)\s*\d+/i.test(txt)) {
                episodeText = txt;
              }
            }
          }
          return {url: location.href, docTitle: document.title, h1, seasonText, episodeText};
        }
      });
      const domInfo = res?.[0]?.result || null;
      if (domInfo) {
        const refined = helper.formatMediaEpisodeName({
          title: title || domInfo.docTitle || '',
          href: href || domInfo.url || '',
          domInfo
        });
        if (refined && refined !== 'Video') {
          baseName = refined;
        }
      }
    }
    catch (e) {}
  }

  episodeNameCache.set(cacheKey, baseName);
  return baseName;
};

/* is this link downloadable or we need to parse it first */
helper.downloadable = ({meta, entry}) => {
  return meta.ext !== 'txt' &&
    meta.ext !== 'm3u8' &&
    meta.ext !== 'mpd' &&
    entry.url.includes('.m3u8') === false &&
    entry.url.includes('.mpd') === false &&
    entry.url.includes('format=m3u8') === false &&
    entry.url.includes('format=mpd') === false &&
    entry.url.includes('data:application/dash+xml') === false &&
    entry.url.includes('data:application/vnd.apple.mpegurl') === false &&
    entry.url.includes('data:x-mpegURL') === false &&
    entry.url.includes('data:audio/mpegurl') === false &&
    entry.url.includes('data:audio/x-mpegurl') === false;
};

/* generate options for save dialog */
helper.options = ({meta}) => {
  const options = {
    types: [{
      description: 'Video or Audio Files'
    }]
  };

  // this way, the file can get played while download is in progress
  if (meta.unified || meta.ext === 'm3u8' || meta.ext === 'mpd') {
    const df = document.getElementById('default-format')?.value || 'mkv';
    if (df === 'ts') {
      options.types[0].accept = {
        'video/MP2T': ['.ts']
      };
    }
    else {
      options.types[0].accept = {
        'video/x-matroska': ['.mkv']
      };
    }
    options.suggestedName =
      (meta.gname || meta.name || 'Untitled') +
      (meta.index ? (' - ' + meta.index) : '') +
      '.' + df;
  }
  else if (meta.ext === '') {
    options.types[0].accept = {
      'video/x-matroska': ['.mkv']
    };
    options.suggestedName =
      (meta.gname || meta.name || 'Untitled') +
      (meta.index ? (' - ' + meta.index) : '') +
      '.mkv';
  }
  else if (meta.ext) {
    if (meta.mime) {
      options.types[0].accept = {
        [meta.mime]: ['.' + meta.ext]
      };
    }
    options.suggestedName =
      (meta.gname || meta.name || 'Untitled') +
      (meta.index ? (' - ' + meta.index) : '') +
      '.' + meta.ext;
  }

  return options;
};

/* the job's name without any numbering suffix, computed from a meta copy so
   that scanning other entries never disturbs a numbering already assigned */
helper.baseName = div => helper.options({meta: {...div.meta, index: undefined}}).suggestedName;

/* assign the first free name for a job and record it in `taken` (a Set of names
   already used in the target folder and/or this batch), then return it.
   When `numbered` is true, numbering starts at 1 even when the plain name is
   free (Strict Batch Numbering, or a name duplicated within the relevant
   group); otherwise the plain name is kept when free and suffixes start at
   - 1 only on collision. The numbering is stored as div.meta.index, which
   helper.options() renders as the suffix; a plain name leaves it unset. */
helper.freeName = (div, taken, numbered) => {
  // a previous batch may have left a numbering behind; recompute from the
  // unnumbered name so repeat runs in the same window behave the same way
  delete div.meta.index;

  for (let n = numbered ? 1 : 0; ; n += 1) {
    if (n) {
      div.meta.index = n;
    }
    const name = helper.options(div).suggestedName;
    if (!name || !taken.has(name)) {
      taken.add(name);
      return name;
    }
  }
};
