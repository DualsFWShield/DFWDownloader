/**
    Season Pilot - Page-injected detection & DOM automation agent
    Idempotent: safe to inject repeatedly into top frame and cross-origin iframes.
    Never clicks, solves, or bypasses CAPTCHA/anti-bot elements.
    License: MIT
*/

(() => {
  if (window.__dfwSeasonAgent) {
    return;
  }

  const AD_OVERLAY_RE = /connecter|cr[ée]er\s*un\s*compte|inscri(?:vez|re|ption)|sign\s*up|log\s*in|login|regarder\b.*\bqualit[ée]|t[ée]l[ée]charger|download\s*now/i;
  const DEAD_PLAYER_RE = /\b(?:file\s+(?:was\s+)?(?:deleted|removed|not\s+found)|video\s+(?:not\s+found|has\s+been\s+(?:removed|deleted)|is\s+no\s+longer\s+available|unavailable)|(?:this\s+)?(?:media|stream|link)\s+is\s+(?:no\s+longer\s+available|unavailable|expired)|ce\s+fichier\s+n['’]existe\s+plus|vid[ée]o\s+(?:introuvable|supprim[ée]e|indisponible)|error\s*(?:404|410|502|520|521|522|523)|404\s+not\s+found|502\s+bad\s+gateway|522\s+connection\s+timed\s+out|domain\s+(?:is\s+)?for\s+sale)\b/i;
  const REAL_PLAY_CLASS_RE = /(?:^|[-_\s])(?:play|play[-_]?(?:btn|button|icon|overlay|wrapper|control)|vjs-big-play|jw-icon-display|jw-display-icon|plyr__control--overlaid|plyr__poster|vjs-poster|fp-play|fp-ui|art-state|dplayer-bezel|fluid_initial_play)(?:$|[-_\s])/i;
  const SEASON_TEXT_RE = /saison|season|temporada|staffel|\bs\s*\d{1,2}\b/i;
  const EPISODE_TEXT_RE = /[ée]pisode|episode|ep\.?\s*\d{1,3}|\be\s*\d{1,3}\b|cap[ií]tulo/i;
  const NEXT_TEXT_RE = /[ée]pisode\s*suivant|next\s*episode|next\s*ep\b|suivant\s*[→›»>]*$|next\s*[→›»>]*$/i;
  const GO_TEXT_RE = /^(?:go|ok|valider|charger|voir|apply|submit|aller)$/i;
  const MIRROR_ATTR_RE = /lecteur|server|serveur|host|mirror|miroir|player|source|lien/i;
  const KNOWN_HOST_RE = /\b(voe|doodstream|dood|uqload|vidoza|sibnet|sendvid|vidmoly|streamtape|filemoon|netu|upvid|uptostream|mixdrop|vidhide|streamwish|luluvdo|ok\.?ru|rutube|dailymotion|myvi|gounlimited|fembed|streamlare)\b/i;
  const CAPTCHA_HOST_RE = /(?:challenges\.cloudflare\.com|hcaptcha\.com|recaptcha\.net|google\.com\/recaptcha)/i;
  const CAPTCHA_SELECTORS = [
    'iframe[src*="challenges.cloudflare.com"]',
    'iframe[src*="turnstile"]',
    'iframe[src*="hcaptcha"]',
    'iframe[src*="recaptcha"]',
    '#xf-captcha-visible',
    '#xf_lock',
    '.cf-turnstile',
    '.g-recaptcha',
    '.h-captcha',
    '[data-sitekey]'
  ];
  const DYNAMIC_CLASS_RE = /^(?:open|active|current|selected|hover|focus|visible|hidden|disabled|yes-active|no-active|show|hide|in|out|is-.*|js-.*)$/i;
  const HASH_CLASS_RE = /^[a-z0-9_-]{20,}$|^[a-f0-9]{8,}$|^css-[a-z0-9]+$|^sc-[a-z0-9]+$/i;
  const UNSTABLE_ID_RE = /^\d+$|^[a-f0-9]{8,}$|\d{6,}|^:r[0-9a-z]+:$/i;

  const isVisible = el => {
    if (!el || !el.isConnected || el.nodeType !== 1) {
      return false;
    }
    const style = getComputedStyle(el);
    if (style.display === 'none' || style.visibility === 'hidden' || parseFloat(style.opacity || '1') === 0) {
      return false;
    }
    const rect = el.getBoundingClientRect();
    return rect.width > 1 && rect.height > 1;
  };

  const safeText = (el, max = 80) => {
    const t = (el?.innerText || el?.textContent || '').replace(/\s+/g, ' ').trim();
    return t.length > max ? t.slice(0, max) + '…' : t;
  };

  const cssEscape = val => {
    if (typeof CSS !== 'undefined' && typeof CSS.escape === 'function') {
      return CSS.escape(val);
    }
    return String(val).replace(/([^\w-])/g, '\\$1');
  };

  const querySafe = (selector, root = document) => {
    if (!selector || typeof selector !== 'string') {
      return null;
    }
    try {
      return root.querySelector(selector);
    }
    catch (e) {
      return null;
    }
  };

  const queryAllSafe = (selector, root = document) => {
    if (!selector || typeof selector !== 'string') {
      return [];
    }
    try {
      return [...root.querySelectorAll(selector)];
    }
    catch (e) {
      return [];
    }
  };

  const queryAllDeep = (selector, root = document, maxDepth = 3) => {
    const results = queryAllSafe(selector, root);
    if (maxDepth <= 0) {
      return results;
    }
    const hosts = queryAllSafe('*', root);
    for (const el of hosts) {
      if (el?.shadowRoot) {
        results.push(...queryAllDeep(selector, el.shadowRoot, maxDepth - 1));
      }
    }
    return results;
  };

  const isFakeModalOverlay = el => {
    let cur = el;
    let depth = 0;
    while (cur && cur.nodeType === 1 && depth < 6) {
      const idClass = `${cur.id || ''} ${typeof cur.className === 'string' ? cur.className : ''}`;
      if (/playerOver|login[-_]?modal/i.test(idClass)) {
        return true;
      }
      cur = cur.parentElement;
      depth += 1;
    }
    const text = safeText(el, 120);
    if (text && AD_OVERLAY_RE.test(text)) {
      return true;
    }
    return false;
  };

  const isSafeOverlayTarget = el => {
    if (!el || el === document.body || el === document.documentElement) {
      return false;
    }
    if (isCaptchaElement(el) || isFakeModalOverlay(el)) {
      return false;
    }
    const link = el.matches?.('a[href]') ? el : el.closest?.('a[href]');
    if (link) {
      const rawHref = link.getAttribute?.('href') || '';
      if (/^https?:\/\//i.test(rawHref)) {
        try {
          const targetUrl = new URL(rawHref, location.href);
          if (targetUrl.origin !== location.origin) {
            const targetAttr = (link.getAttribute?.('target') || '').toLowerCase();
            return targetAttr === '_blank';
          }
        }
        catch (e) {
          return false;
        }
      }
    }
    return true;
  };

  const isInsideAdOverlay = el => {
    let cur = el;
    let depth = 0;
    while (cur && cur.nodeType === 1 && depth < 6) {
      const idClass = `${cur.id || ''} ${typeof cur.className === 'string' ? cur.className : ''}`;
      if (/playerOver|ad[-_]?overlay|popup[-_]?ad|login[-_]?modal/i.test(idClass)) {
        return true;
      }
      cur = cur.parentElement;
      depth += 1;
    }
    const text = safeText(el, 120);
    if (text && AD_OVERLAY_RE.test(text)) {
      return true;
    }
    return false;
  };

  const isCaptchaElement = el => {
    if (!el || el.nodeType !== 1) {
      return false;
    }
    for (const sel of CAPTCHA_SELECTORS) {
      try {
        if (el.matches(sel) || el.closest(sel)) {
          return true;
        }
      }
      catch (e) {}
    }
    return false;
  };

  const buildSimplePart = (el, includeNth = false) => {
    const tag = el.tagName.toLowerCase();
    if (el.id && !UNSTABLE_ID_RE.test(el.id)) {
      const idSel = `#${cssEscape(el.id)}`;
      if (queryAllSafe(idSel).length === 1) {
        return idSel;
      }
    }
    for (const attr of ['data-testid', 'name', 'aria-label', 'data-id']) {
      const v = el.getAttribute(attr);
      if (v && v.length <= 48 && !/\d{6,}/.test(v)) {
        const attrSel = `${tag}[${attr}="${cssEscape(v)}"]`;
        if (queryAllSafe(attrSel).length === 1) {
          return attrSel;
        }
      }
    }
    let part = tag;
    if (el.classList?.length) {
      const stableClasses = [...el.classList]
        .filter(c => c && c.length < 36 && !DYNAMIC_CLASS_RE.test(c) && !HASH_CLASS_RE.test(c))
        .slice(0, 2);
      if (stableClasses.length) {
        part += stableClasses.map(c => `.${cssEscape(c)}`).join('');
      }
    }
    if (includeNth && el.parentElement) {
      const sameTag = [...el.parentElement.children].filter(c => c.tagName === el.tagName);
      if (sameTag.length > 1) {
        part += `:nth-of-type(${sameTag.indexOf(el) + 1})`;
      }
    }
    return part;
  };

  const PREV_TEXT_RE = /pr[ée]c[ée]dent|prev(?:ious)?\b|ctrl-prev/i;

  const isManualDescriptor = desc => Boolean(desc && desc.source === 'manual' && desc.selector);

  const isPreviousControl = el => {
    if (!el) {
      return false;
    }
    const text = safeText(el, 64);
    const clsId = `${el.id || ''} ${typeof el.className === 'string' ? el.className : ''} ${typeof el.firstElementChild?.className === 'string' ? el.firstElementChild.className : ''}`;
    return PREV_TEXT_RE.test(text + ' ' + clsId);
  };

  const buildResilientSelector = el => {
    if (!el || el.nodeType !== 1) {
      return '';
    }
    if (el.id && !UNSTABLE_ID_RE.test(el.id)) {
      const idSel = `#${cssEscape(el.id)}`;
      if (queryAllSafe(idSel).length === 1) {
        return idSel;
      }
    }

    // For wrapper links/buttons (e.g. <a><div class="ctrl-net yes-active">Épisode suivant</div></a>),
    // anchor on a stable child class via :has() so sibling links (e.g. Épisode précédent) cannot collide.
    const tag = el.tagName.toLowerCase();
    if ((tag === 'a' || tag === 'button') && el.firstElementChild?.classList?.length) {
      const childStable = [...el.firstElementChild.classList]
        .filter(c => c && c.length < 36 && !DYNAMIC_CLASS_RE.test(c) && !HASH_CLASS_RE.test(c));
      for (const cls of childStable) {
        const hasSel = `${tag}:has(.${cssEscape(cls)})`;
        if (queryAllSafe(hasSel).length === 1) {
          return hasSel;
        }
        if (el.parentElement) {
          const parentPart = buildSimplePart(el.parentElement, false);
          const scopedHasSel = `${parentPart} > ${tag}:has(.${cssEscape(cls)})`;
          if (queryAllSafe(scopedHasSel).length === 1) {
            return scopedHasSel;
          }
        }
      }
    }

    const parts = [];
    let cur = el;
    let depth = 0;
    while (cur && cur.nodeType === 1 && cur !== document.body && cur !== document.documentElement && depth < 5) {
      const part = buildSimplePart(cur, false);
      parts.unshift(part);
      const candidate = parts.join(' > ');
      if (queryAllSafe(candidate).length === 1) {
        return candidate;
      }
      if (part.startsWith('#')) {
        break;
      }
      cur = cur.parentElement;
      depth += 1;
    }

    // Fallback with :nth-of-type disambiguation
    const nthParts = [];
    cur = el;
    depth = 0;
    while (cur && cur.nodeType === 1 && cur !== document.body && cur !== document.documentElement && depth < 5) {
      const part = buildSimplePart(cur, true);
      nthParts.unshift(part);
      const candidate = nthParts.join(' > ');
      if (queryAllSafe(candidate).length === 1) {
        return candidate;
      }
      if (part.startsWith('#')) {
        break;
      }
      cur = cur.parentElement;
      depth += 1;
    }

    return nthParts.join(' > ') || el.tagName.toLowerCase();
  };

  const buildGroupSelector = el => {
    if (!el || el.nodeType !== 1) {
      return '';
    }
    const tag = el.tagName.toLowerCase();
    const stableClasses = [...(el.classList || [])]
      .filter(c => c && c.length < 36 && !DYNAMIC_CLASS_RE.test(c) && !HASH_CLASS_RE.test(c))
      .slice(0, 2);
    const selfPart = tag + stableClasses.map(c => `.${cssEscape(c)}`).join('');

    // Pattern: ul.player-list > li > div.lien-bis
    const parent = el.parentElement;
    if (parent && parent.parentElement && parent.tagName === 'LI') {
      const list = parent.parentElement;
      const listPart = buildSimplePart(list, false);
      const candidate = `${listPart} > li > ${selfPart}`;
      if (queryAllSafe(candidate).length >= 2) {
        return candidate;
      }
    }

    if (parent) {
      const parentPart = buildSimplePart(parent, false);
      const direct = `${parentPart} > ${selfPart}`;
      if (queryAllSafe(direct).length >= 2) {
        return direct;
      }
      if (parent.parentElement) {
        const gpPart = buildSimplePart(parent.parentElement, false);
        const nested = `${gpPart} ${selfPart}`;
        if (queryAllSafe(nested).length >= 2) {
          return nested;
        }
      }
    }

    if (stableClasses.length && queryAllSafe(selfPart).length >= 2) {
      return selfPart;
    }
    return buildResilientSelector(el);
  };

  const detectCaptcha = () => {
    if (CAPTCHA_HOST_RE.test(location.href)) {
      return {
        detected: true,
        reason: `Vérification anti-bot détectée (${location.hostname})`
      };
    }
    for (const sel of CAPTCHA_SELECTORS) {
      const matches = queryAllSafe(sel);
      for (const el of matches) {
        if (isVisible(el)) {
          return {
            detected: true,
            reason: `Vérification anti-bot / CAPTCHA détectée (${sel})`
          };
        }
      }
    }
    return {
      detected: false,
      reason: ''
    };
  };

  const extractCleanSeriesTitle = () => {
    const candidates = [
      document.querySelector('h1')?.textContent,
      document.querySelector('[class*="serie-title"], [class*="series-title"], .fheader h1, .short-title')?.textContent,
      document.querySelector('meta[property="og:title"]')?.getAttribute('content'),
      document.title
    ].filter(Boolean);

    for (const raw of candidates) {
      let t = String(raw).replace(/\s+/g, ' ').trim();
      t = t.split(/\s*[|•—–]\s*/)[0].trim();
      t = t.replace(/\b(?:regarder|voir|streaming|film|s[ée]rie|vf|vostfr|hd|720p|1080p|gratuit|complet|en\s+ligne)\b/gi, ' ');
      t = t.replace(/\b(?:saison|season|s)\s*\d+.*$/i, '');
      t = t.replace(/\b(?:[ée]pisode|ep\.?|e)\s*\d+.*$/i, '');
      t = t.replace(/\s+-\s*$/, '').replace(/\s+/g, ' ').trim();
      if (t.length >= 2) {
        return t;
      }
    }

    // URL slug fallback
    const parts = location.pathname.split('/').filter(Boolean);
    for (const p of parts) {
      if (!/^(?:serie|series|anime|saison|\d+-saison|\d+-episode|action-s|watch|show)/i.test(p)) {
        const cleaned = p.replace(/^\d+-/, '').replace(/\.html?$/i, '').replace(/[-_]+/g, ' ').trim();
        if (cleaned.length >= 2) {
          return cleaned.replace(/\b\w/g, c => c.toUpperCase());
        }
      }
    }
    return 'Serie';
  };

  const readSelectOptions = selectEl => {
    return [...(selectEl.options || [])].map((opt, index) => ({
      index,
      value: opt.value,
      text: (opt.textContent || opt.label || '').replace(/\s+/g, ' ').trim(),
      selected: index === selectEl.selectedIndex,
      href: /^(?:\/|https?:\/\/)/i.test(opt.value) ? opt.value : ''
    }));
  };

  const readListItems = selector => {
    const items = queryAllSafe(selector);
    return items.map((el, index) => {
      const a = el.matches('a') ? el : el.querySelector('a');
      const text = safeText(el, 60);
      const isSelected = el.matches('.active, .selected, .current, [aria-selected="true"], [aria-current="true"], [aria-current="page"]') ||
        Boolean(a?.href && a.href === location.href);
      return {
        index,
        value: a?.getAttribute('href') || el.getAttribute('data-value') || String(index + 1),
        text: text || `Item ${index + 1}`,
        selected: isSelected,
        href: a?.getAttribute('href') || ''
      };
    });
  };

  const normalizeHostKey = el => {
    const text = safeText(el, 60).toLowerCase();
    const attrs = `${el.getAttribute('onclick') || ''} ${el.getAttribute('data-server') || ''} ${el.getAttribute('data-host') || ''} ${el.className || ''}`.toLowerCase();
    const match = text.match(KNOWN_HOST_RE) || attrs.match(KNOWN_HOST_RE);
    if (match) {
      return match[1];
    }
    return text.replace(/^lien\s*\d+\s*:\s*/i, '').replace(/\s+/g, ' ').trim().slice(0, 24) || 'mirror';
  };

  const readMirrorsFromDescriptor = desc => {
    if (!desc?.selector) {
      return [];
    }
    if (desc.mode === 'select') {
      const sel = querySafe(desc.selector);
      if (!sel || sel.tagName !== 'SELECT') {
        return [];
      }
      return [...sel.options].map((opt, index) => ({
        index,
        text: (opt.textContent || '').trim(),
        hostKey: normalizeHostKey(opt)
      }));
    }
    const items = queryAllSafe(desc.selector);
    return items.map((el, index) => ({
      index,
      text: safeText(el, 60),
      hostKey: normalizeHostKey(el)
    }));
  };

  const scoreSelectElement = (el, kind) => {
    const opts = [...(el.options || [])];
    if (opts.length === 0) {
      return -100;
    }
    const meta = `${el.id || ''} ${el.name || ''} ${el.className || ''} ${el.getAttribute('aria-label') || ''}`.toLowerCase();
    const texts = opts.map(o => (o.textContent || '').trim());
    const re = kind === 'season' ? SEASON_TEXT_RE : EPISODE_TEXT_RE;
    const matchCount = texts.filter(t => re.test(t)).length;
    const matchRatio = matchCount / opts.length;

    let score = 0;
    if (matchRatio >= 0.5) {
      score += 50;
    }
    else if (matchCount >= 1) {
      score += 20;
    }

    if (kind === 'season' && /season|saison|temporada|staffel/.test(meta)) {
      score += 30;
    }
    if (kind === 'episode' && /episode|ep\b|cap/.test(meta)) {
      score += 30;
    }
    if (kind === 'season' && /episode/.test(meta)) {
      score -= 40;
    }
    if (kind === 'episode' && /season|saison/.test(meta)) {
      score -= 40;
    }

    if (opts.length >= 1 && opts.length <= 50 && kind === 'season') {
      score += 10;
    }
    if (opts.length >= 2 && kind === 'episode') {
      score += 10;
    }

    const vis = isVisible(el);
    if (kind === 'episode') {
      score += vis ? 45 : -25;
    }
    else {
      score += vis ? 15 : -10;
    }
    return score;
  };

  const detectListGroupByText = (textRe, excludeEl = null) => {
    const containers = new Map();
    for (const el of document.querySelectorAll('a, button, li')) {
      if (!isVisible(el) || isInsideAdOverlay(el)) {
        continue;
      }
      if (excludeEl && (excludeEl === el || excludeEl.contains(el))) {
        continue;
      }
      const t = safeText(el, 32);
      if (t && textRe.test(t)) {
        const parent = el.parentElement;
        if (!parent) {
          continue;
        }
        const list = containers.get(parent) || [];
        list.push(el);
        containers.set(parent, list);
      }
    }

    let best = null;
    for (const [, els] of containers.entries()) {
      if (els.length >= 2 && (!best || els.length > best.length)) {
        best = els;
      }
    }
    if (!best) {
      return null;
    }
    const selector = buildGroupSelector(best[0]);
    return {
      selector,
      mode: 'list',
      count: best.length,
      options: readListItems(selector)
    };
  };

  const detectSeasonControl = () => {
    const selects = [...document.querySelectorAll('select')];
    let bestSelect = null;
    let bestScore = 35;
    for (const sel of selects) {
      const s = scoreSelectElement(sel, 'season');
      if (s > bestScore) {
        bestScore = s;
        bestSelect = sel;
      }
    }
    if (bestSelect) {
      const options = readSelectOptions(bestSelect);
      return {
        element: bestSelect,
        descriptor: {
          selector: buildResilientSelector(bestSelect),
          mode: 'select',
          source: 'auto',
          count: options.length,
          options,
          selectedIndex: bestSelect.selectedIndex,
          detail: `${options.length} saison(s)`
        }
      };
    }

    const group = detectListGroupByText(/^(?:saison|season|s)\s*\d+\b/i);
    if (group) {
      return {
        element: querySafe(group.selector)?.parentElement || null,
        descriptor: {
          ...group,
          source: 'auto',
          selectedIndex: Math.max(0, group.options.findIndex(o => o.selected)),
          detail: `${group.count} saison(s) (liste)`
        }
      };
    }
    return {element: null, descriptor: null};
  };

  const findDynamicVisibleEpisodeSelect = epSelect => {
    if (!epSelect || !epSelect.parentElement) {
      return null;
    }
    const container = epSelect.closest('form') || epSelect.parentElement;
    const siblingSelects = [...container.querySelectorAll('select')].filter(s => s !== epSelect);
    const samePattern = siblingSelects.filter(s => {
      const sameName = epSelect.name && s.name === epSelect.name;
      const sameClass = [...epSelect.classList].some(c => !DYNAMIC_CLASS_RE.test(c) && s.classList.contains(c));
      return sameName || sameClass;
    });
    if (!samePattern.length) {
      return null;
    }
    const stableClass = [...epSelect.classList].find(c => !DYNAMIC_CLASS_RE.test(c) && !HASH_CLASS_RE.test(c));
    if (stableClass) {
      return `select.${cssEscape(stableClass)}.open, select.${cssEscape(stableClass)}`;
    }
    if (epSelect.name) {
      return `select[name="${cssEscape(epSelect.name)}"].open, select[name="${cssEscape(epSelect.name)}"]`;
    }
    return null;
  };

  const resolveActiveEpisodeSelect = epDescriptor => {
    const direct = querySafe(epDescriptor?.selector);
    if (direct && direct.tagName === 'SELECT' && isVisible(direct)) {
      return direct;
    }
    if (epDescriptor?.dynamicVisibleSelector) {
      for (const el of queryAllSafe(epDescriptor.dynamicVisibleSelector)) {
        if (el.tagName === 'SELECT' && isVisible(el)) {
          return el;
        }
      }
    }
    // If direct exists but is hidden (e.g., #nav-episode-1 after switching to Season 2),
    // find the visible sibling episode select in the same form/container!
    const anchor = direct || document.querySelector('select[name="episode"]');
    if (anchor) {
      const container = anchor.closest('form') || anchor.parentElement;
      if (container) {
        const candidates = [...container.querySelectorAll('select')].filter(s => isVisible(s));
        for (const s of candidates) {
          if (anchor.name && s.name === anchor.name) {
            return s;
          }
          if (scoreSelectElement(s, 'episode') > 25) {
            return s;
          }
        }
      }
    }
    return direct && direct.tagName === 'SELECT' ? direct : null;
  };

  const detectEpisodeControl = seasonEl => {
    const selects = [...document.querySelectorAll('select')].filter(s => s !== seasonEl);
    let bestSelect = null;
    let bestScore = 30;
    for (const sel of selects) {
      const s = scoreSelectElement(sel, 'episode');
      if (s > bestScore) {
        bestScore = s;
        bestSelect = sel;
      }
    }
    if (bestSelect) {
      const options = readSelectOptions(bestSelect);
      const dynamicVisibleSelector = findDynamicVisibleEpisodeSelect(bestSelect);
      return {
        element: bestSelect,
        descriptor: {
          selector: buildResilientSelector(bestSelect),
          dynamicVisibleSelector,
          mode: 'select',
          source: 'auto',
          count: options.length,
          options,
          selectedIndex: bestSelect.selectedIndex,
          detail: `${options.length} épisode(s)`
        }
      };
    }

    const group = detectListGroupByText(/^(?:[ée]pisode|episode|ep\.?)\s*\d+\b/i, seasonEl);
    if (group) {
      return {
        element: querySafe(group.selector)?.parentElement || null,
        descriptor: {
          ...group,
          source: 'auto',
          selectedIndex: Math.max(0, group.options.findIndex(o => o.selected)),
          detail: `${group.count} épisode(s) (liste)`
        }
      };
    }
    return {element: null, descriptor: null};
  };

  const detectGoButton = (seasonEl, episodeEl) => {
    const anchor = seasonEl || episodeEl;
    if (!anchor) {
      return null;
    }
    const scope = anchor.closest('form') || anchor.closest('[class*="ctrl"], [class*="control"], [class*="nav"]') || anchor.parentElement;
    if (!scope) {
      return null;
    }
    const candidates = [...scope.querySelectorAll('button, input[type="submit"], input[type="button"]')].filter(isVisible);
    for (const el of candidates) {
      const t = (el.tagName === 'INPUT' ? el.value : safeText(el, 32)).trim();
      if (GO_TEXT_RE.test(t) || el.type === 'submit') {
        return {
          selector: buildResilientSelector(el),
          mode: 'button',
          source: 'auto',
          detail: t || 'Submit'
        };
      }
    }
    return null;
  };

  const snapClickableAncestor = el => {
    let cur = el;
    let depth = 0;
    while (cur && cur.nodeType === 1 && depth < 4) {
      if (cur.matches('a, button, input[type="submit"], input[type="button"], [role="button"], [onclick]')) {
        return cur;
      }
      cur = cur.parentElement;
      depth += 1;
    }
    return el;
  };

  const isControlDisabled = el => {
    if (!el) {
      return true;
    }
    if (el.disabled || el.getAttribute('aria-disabled') === 'true') {
      return true;
    }
    const cls = `${typeof el.className === 'string' ? el.className : ''} ${typeof el.firstElementChild?.className === 'string' ? el.firstElementChild.className : ''}`;
    if (/\b(?:disabled|no-active|inactive)\b/i.test(cls)) {
      return true;
    }
    const hasAction = el.matches('a[href], button, input[type="button"], input[type="submit"], [onclick], [role="button"]') ||
      Boolean(el.querySelector('[onclick], a[href]'));
    return !hasAction;
  };

  const detectNextButton = (controlContainer) => {
    const query = 'a, button, [role="button"], [onclick], .ctrl-net, [class*="next" i], [id*="next" i], [rel="next"]';
    const seen = new Set();
    let best = null;
    let bestScore = 35;

    for (const raw of document.querySelectorAll(query)) {
      const el = snapClickableAncestor(raw);
      if (seen.has(el) || !isVisible(el) || isInsideAdOverlay(el)) {
        continue;
      }
      seen.add(el);

      const text = safeText(el, 64);
      const aria = `${el.getAttribute('aria-label') || ''} ${el.getAttribute('title') || ''}`;
      const clsId = `${el.id || ''} ${typeof el.className === 'string' ? el.className : ''} ${typeof raw.className === 'string' ? raw.className : ''}`;
      if (/pr[ée]c[ée]dent|prev(?:ious)?\b/i.test(text + ' ' + clsId)) {
        continue;
      }
      if (/t[ée]l[ée]charger|download|login|connecter/i.test(text)) {
        continue;
      }

      let score = 0;
      if (NEXT_TEXT_RE.test(text) || NEXT_TEXT_RE.test(aria)) {
        score += 60;
      }
      if (el.getAttribute('rel') === 'next') {
        score += 40;
      }
      if (/ctrl-net|next[-_]?ep|ep[-_]?next|btn[-_]?next|nextepisode/i.test(clsId)) {
        score += 40;
      }
      if (controlContainer && controlContainer.contains(el)) {
        score += 25;
      }
      if (el.matches('a[href], button')) {
        score += 10;
      }
      if (isControlDisabled(el)) {
        score -= 10;
      }

      if (score > bestScore) {
        bestScore = score;
        best = el;
      }
    }

    if (!best) {
      return null;
    }
    return {
      selector: buildResilientSelector(best),
      mode: 'button',
      source: 'auto',
      disabled: isControlDisabled(best),
      href: best.getAttribute?.('href') || best.href || '',
      detail: safeText(best, 40) || 'Suivant'
    };
  };

  const detectMirrorControl = () => {
    // 1. <select> based host switcher (e.g. #selectLecteurs)
    for (const sel of document.querySelectorAll('select')) {
      const meta = `${sel.id || ''} ${sel.name || ''} ${sel.className || ''}`;
      if (MIRROR_ATTR_RE.test(meta) && sel.options.length >= 1) {
        const mirrors = [...sel.options].map((opt, index) => ({
          index,
          text: (opt.textContent || '').trim(),
          hostKey: normalizeHostKey(opt)
        }));
        return {
          selector: buildResilientSelector(sel),
          mode: 'select',
          source: 'auto',
          mirrors,
          detail: mirrors[0]?.hostKey ? `${mirrors.length} lecteur(s) (${mirrors[0].hostKey})` : `${mirrors.length} lecteur(s)`
        };
      }
    }

    // 2. List based mirror selector (e.g. filmoflixi.best ul.player-list .lien-bis)
    const listSelectors = [
      'ul.player-list > li > div.lien-bis',
      'ul.player-list > li > div',
      '[class*="player-list"] li > div',
      '[class*="player-list"] li',
      '[class*="server-list"] li',
      '[data-embed]',
      '[data-server]'
    ];
    for (const sel of listSelectors) {
      const items = queryAllSafe(sel).filter(isVisible);
      if (items.length >= 1) {
        const mirrors = items.map((el, index) => ({
          index,
          text: safeText(el, 60),
          hostKey: normalizeHostKey(el)
        }));
        return {
          selector: sel,
          mode: 'list',
          source: 'auto',
          mirrors,
          detail: `${mirrors.length} miroir(s) (${mirrors.slice(0, 2).map(m => m.hostKey).join(', ')})`
        };
      }
    }

    // 3. Heuristic: sibling items referencing known hosts
    const groups = new Map();
    for (const el of document.querySelectorAll('li, button, a, div[onclick]')) {
      if (!isVisible(el) || isInsideAdOverlay(el)) {
        continue;
      }
      const txt = safeText(el, 60);
      if (txt && KNOWN_HOST_RE.test(txt)) {
        const p = el.parentElement;
        if (!p) {
          continue;
        }
        const arr = groups.get(p) || [];
        arr.push(el);
        groups.set(p, arr);
      }
    }
    let bestGroup = null;
    for (const [, arr] of groups) {
      if (arr.length >= 2 && (!bestGroup || arr.length > bestGroup.length)) {
        bestGroup = arr;
      }
    }
    if (bestGroup) {
      const selector = buildGroupSelector(bestGroup[0]);
      const mirrors = queryAllSafe(selector).map((el, index) => ({
        index,
        text: safeText(el, 60),
        hostKey: normalizeHostKey(el)
      }));
      return {
        selector,
        mode: 'list',
        source: 'auto',
        mirrors,
        detail: `${mirrors.length} miroir(s) (${mirrors.slice(0, 2).map(m => m.hostKey).join(', ')})`
      };
    }
    return null;
  };

  const KNOWN_PLAY_SELECTORS = [
    '.vjs-big-play-button',
    '.vjs-poster',
    '.jw-icon-display',
    '.jw-display-icon-container',
    '.jw-display-icon-display',
    '.plyr__control--overlaid',
    '.plyr__poster',
    'button[data-plyr="play"]',
    '.fp-play',
    '.fp-ui',
    '.art-state',
    '.dplayer-bezel-icon',
    '.fluid_initial_play',
    '#click_me',
    '.play-overlay',
    '.play-wrapper',
    '.play-button',
    '.play-btn',
    '.btn-play',
    '.play-icon',
    '[aria-label*="play" i]',
    '[title*="play" i]',
    'button[class*="play" i]',
    'div[class*="play" i]'
  ];

  const GENERIC_PLAY_SELECTORS = new Set([
    '[aria-label*="play" i]',
    '[title*="play" i]',
    'button[class*="play" i]',
    'div[class*="play" i]'
  ]);

  const findPlayButtonElement = (inIframe) => {
    let best = null;
    let bestScore = 0;

    for (const sel of KNOWN_PLAY_SELECTORS) {
      const isGeneric = GENERIC_PLAY_SELECTORS.has(sel);
      for (const el of queryAllDeep(sel)) {
        if (!isVisible(el) || isInsideAdOverlay(el) || isCaptchaElement(el)) {
          continue;
        }
        if (isGeneric) {
          const clsId = `${el.id || ''} ${typeof el.className === 'string' ? el.className : ''}`;
          const label = safeText(el, 24);
          if (!REAL_PLAY_CLASS_RE.test(clsId) && !/^play$|^lecture$/i.test(label)) {
            continue;
          }
          if (!inIframe && el.tagName === 'DIV' && el.querySelector?.('iframe')) {
            continue;
          }
        }
        const rect = el.getBoundingClientRect();
        if (rect.width > window.innerWidth * 0.95 && rect.height > window.innerHeight * 0.95 && el.tagName === 'DIV' && !sel.includes('poster') && sel !== '.fp-ui') {
          continue;
        }
        let score = inIframe ? 75 : 55;
        if (sel === '#click_me') {
          score = 65;
        }
        else if (/vjs-big|jw-icon|jw-display|plyr__control|art-state|fluid_initial|data-plyr/.test(sel)) {
          score = 95;
        }
        else if (/poster|fp-ui/.test(sel)) {
          score = 80;
        }
        if (/^play$|^lecture$/i.test(safeText(el, 20))) {
          score += 15;
        }
        if (score > bestScore) {
          bestScore = score;
          best = el;
        }
      }
    }

    // Visual centered play button heuristic (great for VOE & custom embed iframes)
    if (!best && inIframe && window.innerWidth >= 250 && window.innerHeight >= 150) {
      const cx = window.innerWidth / 2;
      const cy = window.innerHeight / 2;
      const centerEl = document.elementFromPoint(cx, cy);
      if (centerEl && !isInsideAdOverlay(centerEl) && !isCaptchaElement(centerEl)) {
        const clickable = snapClickableAncestor(centerEl);
        if (clickable && clickable !== document.body && clickable !== document.documentElement) {
          const text = safeText(clickable, 24);
          const hasSvg = Boolean(clickable.querySelector('svg, i[class*="play"], span[class*="play"]'));
          if (/^play$|^lecture$/i.test(text) || hasSvg || clickable.tagName === 'VIDEO' || clickable.tagName === 'BUTTON') {
            best = clickable;
            bestScore = 70;
          }
        }
      }
    }

    if (!best) {
      return null;
    }
    return {element: best, score: bestScore};
  };

  const detectPlayButton = (inIframe) => {
    const match = findPlayButtonElement(inIframe);
    if (!match) {
      return null;
    }
    const {element: best, score: bestScore} = match;
    const rect = best.getBoundingClientRect();
    return {
      selector: buildResilientSelector(best),
      mode: 'button',
      source: 'auto',
      inIframe,
      frameHostname: location.hostname,
      frameUrl: location.href,
      relX: Math.max(0.05, Math.min(0.95, (rect.left + rect.width / 2) / Math.max(1, window.innerWidth))),
      relY: Math.max(0.05, Math.min(0.95, (rect.top + rect.height / 2) / Math.max(1, window.innerHeight))),
      score: bestScore,
      tagName: best.tagName.toLowerCase(),
      detail: inIframe ? `Iframe (${location.hostname})` : (safeText(best, 24) || best.tagName.toLowerCase())
    };
  };

  const detectPlayerIframes = () => {
    const list = [];
    for (const ifr of document.querySelectorAll('iframe')) {
      if (!isVisible(ifr) || isCaptchaElement(ifr)) {
        continue;
      }
      const rect = ifr.getBoundingClientRect();
      if (rect.width >= 250 && rect.height >= 150) {
        list.push({
          src: ifr.getAttribute('src') || '',
          width: Math.round(rect.width),
          height: Math.round(rect.height)
        });
      }
    }
    return list;
  };

  const getVideoInfo = () => {
    const videos = queryAllDeep('video');
    return {
      count: videos.length,
      hasVideo: videos.length > 0,
      paused: videos.length ? videos.every(v => v.paused) : true
    };
  };

  const getMediaPlaybackState = () => {
    const videos = queryAllDeep('video');
    const playing = videos.some(v => !v.paused && !v.ended && (v.currentTime > 0 || v.readyState >= 2));
    const buffering = videos.some(v => !v.paused && !v.ended && v.readyState >= 1);
    const currentTime = videos.reduce((max, v) => Math.max(max, Number(v.currentTime) || 0), 0);
    return {
      isTop: window === window.top,
      hasVideo: videos.length > 0,
      playing,
      buffering,
      currentTime
    };
  };

  const detectDeadPlayer = () => {
    if (window === window.top) {
      return {dead: false, reason: ''};
    }
    if (detectCaptcha().detected) {
      return {dead: false, reason: ''};
    }
    if (queryAllDeep('video').length > 0) {
      return {dead: false, reason: ''};
    }
    if (detectPlayButton(true)) {
      return {dead: false, reason: ''};
    }
    const rawText = (document.body?.innerText || document.body?.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 600);
    if (!rawText) {
      return {dead: false, reason: ''};
    }
    const match = rawText.match(DEAD_PLAYER_RE);
    if (match) {
      return {dead: true, reason: match[0]};
    }
    return {dead: false, reason: ''};
  };

  const detectAllInFrame = () => {
    const isTop = window === window.top;
    const captcha = detectCaptcha();
    const videoInfo = getVideoInfo();

    const result = {
      isTop,
      href: location.href,
      hostname: location.hostname,
      width: window.innerWidth,
      height: window.innerHeight,
      captcha,
      hasVideo: videoInfo.hasVideo,
      play: detectPlayButton(!isTop)
    };

    if (isTop) {
      const seasonRes = detectSeasonControl();
      const episodeRes = detectEpisodeControl(seasonRes.element);
      const ctrlContainer = seasonRes.element?.closest('[class*="ctrl"], form') || episodeRes.element?.closest('[class*="ctrl"], form') || null;
      result.seriesTitle = extractCleanSeriesTitle();
      result.season = seasonRes.descriptor;
      result.episode = episodeRes.descriptor;
      result.go = detectGoButton(seasonRes.element, episodeRes.element);
      result.next = detectNextButton(ctrlContainer);
      result.mirror = detectMirrorControl();
      result.playerIframes = detectPlayerIframes();
    }

    return result;
  };

  const readState = (saved = {}) => {
    const isTop = window === window.top;
    const captcha = detectCaptcha();
    if (!isTop) {
      return {isTop: false, captcha, hasVideo: getVideoInfo().hasVideo};
    }

    const seasonAuto = detectSeasonControl();
    const episodeAuto = detectEpisodeControl(seasonAuto.element);

    // Resolve season list (only pin manual overrides; otherwise re-detect live)
    const seasonDesc = isManualDescriptor(saved.season) ? saved.season : seasonAuto.descriptor;
    let seasons = [];
    let currentSeasonIndex = 0;
    if (seasonDesc?.mode === 'select') {
      const sel = querySafe(seasonDesc.selector);
      if (sel && sel.tagName === 'SELECT') {
        seasons = readSelectOptions(sel);
        currentSeasonIndex = Math.max(0, sel.selectedIndex);
      }
    }
    else if (seasonDesc?.mode === 'list') {
      seasons = readListItems(seasonDesc.selector);
      currentSeasonIndex = Math.max(0, seasons.findIndex(o => o.selected));
    }

    // Resolve episode list (handles multi-select-per-season sites automatically)
    const epDesc = isManualDescriptor(saved.episode) ? saved.episode : episodeAuto.descriptor;
    let episodes = [];
    let currentEpisodeIndex = 0;
    if (epDesc?.mode === 'select') {
      const sel = resolveActiveEpisodeSelect(epDesc);
      if (sel && sel.tagName === 'SELECT') {
        episodes = readSelectOptions(sel);
        currentEpisodeIndex = Math.max(0, sel.selectedIndex);
      }
    }
    else if (epDesc?.mode === 'list') {
      episodes = readListItems(epDesc.selector);
      currentEpisodeIndex = Math.max(0, episodes.findIndex(o => o.selected));
    }

    // Resolve Next button (never reuse auto Ep1 selector; reject "Previous" collisions)
    const ctrlContainer = seasonAuto.element?.closest('[class*="ctrl"], form') || episodeAuto.element?.closest('[class*="ctrl"], form');
    let nextDesc = isManualDescriptor(saved.next) ? saved.next : detectNextButton(ctrlContainer);
    let nextEl = nextDesc?.selector ? querySafe(nextDesc.selector) : null;
    if (nextEl && isPreviousControl(nextEl)) {
      nextDesc = detectNextButton(ctrlContainer);
      nextEl = nextDesc?.selector ? querySafe(nextDesc.selector) : null;
    }
    const nextDisabled = !nextEl || !isVisible(nextEl) || isControlDisabled(nextEl);
    const nextHref = nextEl?.getAttribute?.('href') || nextEl?.href || '';

    // Resolve Mirror list
    const mirrorDesc = isManualDescriptor(saved.mirror) ? saved.mirror : detectMirrorControl();
    const mirrors = readMirrorsFromDescriptor(mirrorDesc);

    const playerIframes = detectPlayerIframes();
    const videoInfo = getVideoInfo();
    const videoSrcs = [...document.querySelectorAll('video')].map(v => v.currentSrc || v.src || '').join(',');

    return {
      isTop: true,
      href: location.href,
      title: document.title,
      seriesTitle: extractCleanSeriesTitle(),
      seasons,
      currentSeasonIndex,
      episodes,
      currentEpisodeIndex,
      nextEnabled: !nextDisabled,
      nextHref,
      mirrors,
      hasVideo: videoInfo.hasVideo,
      hasPlayerIframe: playerIframes.length > 0,
      playerIframeSrcs: playerIframes.map(i => i.src),
      captcha,
      // Exclude dropdown selectedIndex so changing a <select> never fakes a page transition
      domSignature: `${location.href}|t:${document.title}|i:${playerIframes.map(i => i.src).join(',')}|v:${videoSrcs}`
    };
  };

  const dispatchRealisticClick = (el, x, y) => {
    const rect = el.getBoundingClientRect?.() || {left: 0, top: 0, width: 0, height: 0};
    const clientX = typeof x === 'number' ? x : rect.left + rect.width / 2;
    const clientY = typeof y === 'number' ? y : rect.top + rect.height / 2;
    const opts = {
      bubbles: true,
      cancelable: true,
      view: window,
      clientX,
      clientY,
      button: 0
    };
    try {
      el.dispatchEvent(new PointerEvent('pointerdown', opts));
    }
    catch (e) {}
    el.dispatchEvent(new MouseEvent('mousedown', opts));
    try {
      el.dispatchEvent(new PointerEvent('pointerup', opts));
    }
    catch (e) {}
    el.dispatchEvent(new MouseEvent('mouseup', opts));

    const tag = el.tagName?.toUpperCase();
    const isSubmit = (tag === 'BUTTON' || tag === 'INPUT') && el.type === 'submit' && el.form;
    if (isSubmit) {
      if (typeof el.form.requestSubmit === 'function') {
        try {
          el.form.requestSubmit(el);
          return;
        }
        catch (e) {}
      }
      el.click?.();
      return;
    }

    if (typeof el.click === 'function' && tag !== 'SVG') {
      el.click();
    }
    else {
      el.dispatchEvent(new MouseEvent('click', opts));
    }
  };

  const highlightElement = descriptor => {
    if (!descriptor?.selector) {
      return {highlighted: false};
    }
    if (descriptor.inIframe && descriptor.frameHostname && descriptor.frameHostname !== location.hostname) {
      return {highlighted: false};
    }
    let el = querySafe(descriptor.selector);
    if (!el && descriptor.dynamicVisibleSelector) {
      el = queryAllSafe(descriptor.dynamicVisibleSelector).find(isVisible) || null;
    }
    if (!el) {
      return {highlighted: false};
    }
    el.scrollIntoView({behavior: 'smooth', block: 'center'});
    const rect = el.getBoundingClientRect();
    const box = document.createElement('div');
    box.style.cssText = [
      'position:fixed',
      `left:${Math.max(0, rect.left - 4)}px`,
      `top:${Math.max(0, rect.top - 4)}px`,
      `width:${Math.max(12, rect.width + 8)}px`,
      `height:${Math.max(12, rect.height + 8)}px`,
      'border:2px solid #38bdf8',
      'background:rgba(56,189,248,0.2)',
      'border-radius:6px',
      'pointer-events:none',
      'z-index:2147483647',
      'box-shadow:0 0 0 2px rgba(11,13,17,0.8), 0 0 18px rgba(56,189,248,0.4)'
    ].join(';');
    document.documentElement.appendChild(box);
    setTimeout(() => box.remove(), 2200);
    return {highlighted: true};
  };

  const selectSeason = async ({seasonDescriptor, seasonIndex, episodeDescriptor, goDescriptor, targetEpisodeIndex = 0}) => {
    if (window !== window.top) {
      return {ok: false};
    }
    const desc = isManualDescriptor(seasonDescriptor) ? seasonDescriptor : detectSeasonControl().descriptor;
    if (!desc?.selector) {
      return {ok: false, reason: 'NO_SEASON_SELECTOR'};
    }

    if (desc.mode === 'select') {
      const sel = querySafe(desc.selector);
      if (!sel || sel.tagName !== 'SELECT') {
        return {ok: false, reason: 'SEASON_SELECT_NOT_FOUND'};
      }
      if (seasonIndex < 0 || seasonIndex >= sel.options.length) {
        return {ok: false, reason: 'SEASON_INDEX_OUT_OF_RANGE'};
      }
      const chosenOpt = sel.options[seasonIndex];
      const seasonUrlHint = /^(?:\/|https?:\/\/)/i.test(chosenOpt.value) ? chosenOpt.value : '';

      sel.selectedIndex = seasonIndex;
      sel.value = chosenOpt.value;
      sel.dispatchEvent(new Event('input', {bubbles: true}));
      sel.dispatchEvent(new Event('change', {bubbles: true}));

      await new Promise(r => setTimeout(r, 350));

      let episodeUrlHint = '';
      const epSel = resolveActiveEpisodeSelect((isManualDescriptor(episodeDescriptor) ? episodeDescriptor : null) || detectEpisodeControl(sel).descriptor);
      if (epSel && epSel.tagName === 'SELECT' && epSel.options.length > 0) {
        const clamped = Math.max(0, Math.min(epSel.options.length - 1, targetEpisodeIndex));
        const epOpt = epSel.options[clamped];
        if (/^(?:\/|https?:\/\/)/i.test(epOpt.value)) {
          episodeUrlHint = epOpt.value;
        }
        epSel.selectedIndex = clamped;
        epSel.value = epOpt.value;
        epSel.dispatchEvent(new Event('input', {bubbles: true}));
        epSel.dispatchEvent(new Event('change', {bubbles: true}));
      }

      const goDesc = isManualDescriptor(goDescriptor) ? goDescriptor : detectGoButton(sel, epSel);
      const goEl = goDesc?.selector ? querySafe(goDesc.selector) : null;
      let usedGo = false;
      if (goEl && isVisible(goEl)) {
        usedGo = true;
        dispatchRealisticClick(goEl);
      }

      return {
        ok: true,
        usedGo,
        optionUrlHint: episodeUrlHint || seasonUrlHint
      };
    }

    const items = queryAllSafe(desc.selector);
    const target = items[seasonIndex];
    if (!target) {
      return {ok: false, reason: 'SEASON_ITEM_NOT_FOUND'};
    }
    const link = target.matches('a') ? target : target.querySelector('a');
    const href = link?.getAttribute('href') || '';
    dispatchRealisticClick(target);
    return {
      ok: true,
      usedGo: false,
      optionUrlHint: href
    };
  };

  const selectEpisode = async ({episodeDescriptor, episodeIndex, goDescriptor}) => {
    if (window !== window.top) {
      return {ok: false};
    }
    const desc = isManualDescriptor(episodeDescriptor) ? episodeDescriptor : detectEpisodeControl(null).descriptor;
    if (!desc?.selector) {
      return {ok: false, reason: 'NO_EPISODE_SELECTOR'};
    }

    if (desc.mode === 'select') {
      const sel = resolveActiveEpisodeSelect(desc);
      if (!sel || sel.tagName !== 'SELECT') {
        return {ok: false, reason: 'EPISODE_SELECT_NOT_FOUND'};
      }
      if (episodeIndex < 0 || episodeIndex >= sel.options.length) {
        return {ok: false, reason: 'EPISODE_INDEX_OUT_OF_RANGE'};
      }
      const opt = sel.options[episodeIndex];
      const optionUrlHint = /^(?:\/|https?:\/\/)/i.test(opt.value) ? opt.value : '';
      sel.selectedIndex = episodeIndex;
      sel.value = opt.value;
      sel.dispatchEvent(new Event('input', {bubbles: true}));
      sel.dispatchEvent(new Event('change', {bubbles: true}));

      await new Promise(r => setTimeout(r, 200));

      const goDesc = isManualDescriptor(goDescriptor) ? goDescriptor : detectGoButton(null, sel);
      const goEl = goDesc?.selector ? querySafe(goDesc.selector) : null;
      let usedGo = false;
      if (goEl && isVisible(goEl)) {
        usedGo = true;
        dispatchRealisticClick(goEl);
      }
      return {ok: true, usedGo, optionUrlHint};
    }

    const items = queryAllSafe(desc.selector);
    const target = items[episodeIndex];
    if (!target) {
      return {ok: false, reason: 'EPISODE_ITEM_NOT_FOUND'};
    }
    const link = target.matches('a') ? target : target.querySelector('a');
    const href = link?.getAttribute('href') || '';
    dispatchRealisticClick(target);
    return {ok: true, usedGo: false, optionUrlHint: href};
  };

  const clickNext = ({nextDescriptor} = {}) => {
    if (window !== window.top) {
      return {clicked: false};
    }
    let desc = isManualDescriptor(nextDescriptor) ? nextDescriptor : detectNextButton(null);
    let el = desc?.selector ? querySafe(desc.selector) : null;
    if (el && isPreviousControl(el)) {
      desc = detectNextButton(null);
      el = desc?.selector ? querySafe(desc.selector) : null;
    }
    if (!desc?.selector) {
      return {clicked: false, disabled: true, reason: 'NO_NEXT_SELECTOR'};
    }
    if (!el || !isVisible(el) || isControlDisabled(el)) {
      return {clicked: false, disabled: true, reason: 'NEXT_DISABLED'};
    }
    const href = el.getAttribute?.('href') || el.href || '';
    dispatchRealisticClick(el);
    return {clicked: true, href};
  };

  const selectMirror = ({mirrorDescriptor, preferredText = '', fallbackIndex = null} = {}) => {
    if (window !== window.top) {
      return {clicked: false};
    }
    const desc = isManualDescriptor(mirrorDescriptor) ? mirrorDescriptor : detectMirrorControl();
    if (!desc?.selector) {
      return {clicked: false, totalMirrors: 0};
    }
    const pref = String(preferredText || mirrorDescriptor?.preferredText || '').trim().toLowerCase();

    if (desc.mode === 'select') {
      const sel = querySafe(desc.selector);
      if (!sel || sel.tagName !== 'SELECT' || !sel.options.length) {
        return {clicked: false, totalMirrors: 0};
      }
      let idx = typeof fallbackIndex === 'number' ? fallbackIndex : -1;
      if (idx < 0 && pref) {
        idx = [...sel.options].findIndex(o => (o.textContent || '').toLowerCase().includes(pref));
      }
      if (idx < 0) {
        idx = 0;
      }
      if (idx >= sel.options.length) {
        return {clicked: false, totalMirrors: sel.options.length};
      }
      sel.selectedIndex = idx;
      sel.dispatchEvent(new Event('input', {bubbles: true}));
      sel.dispatchEvent(new Event('change', {bubbles: true}));
      return {
        clicked: true,
        mirrorLabel: (sel.options[idx].textContent || '').trim(),
        totalMirrors: sel.options.length,
        usedIndex: idx
      };
    }

    const items = queryAllSafe(desc.selector).filter(isVisible);
    if (!items.length) {
      return {clicked: false, totalMirrors: 0};
    }
    let idx = typeof fallbackIndex === 'number' ? fallbackIndex : -1;
    if (idx < 0 && pref) {
      idx = items.findIndex(el => {
        const hay = `${safeText(el, 80)} ${el.getAttribute('onclick') || ''} ${el.className || ''}`.toLowerCase();
        return hay.includes(pref);
      });
    }
    if (idx < 0) {
      idx = 0;
    }
    if (idx >= items.length) {
      return {clicked: false, totalMirrors: items.length};
    }
    const target = items[idx];
    target.scrollIntoView({behavior: 'auto', block: 'center'});
    dispatchRealisticClick(target);
    return {
      clicked: true,
      mirrorLabel: normalizeHostKey(target),
      totalMirrors: items.length,
      usedIndex: idx
    };
  };

  const triggerPlay = ({playDescriptor, allowCenterFallback = false, attempt = 1} = {}) => {
    const captcha = detectCaptcha();
    if (captcha.detected) {
      return {clicked: false, captcha: true, reason: captcha.reason, isTop: window === window.top};
    }

    const isTop = window === window.top;
    const videos = queryAllDeep('video');
    const alreadyPlaying = videos.some(v => !v.paused && !v.ended && (v.currentTime > 0 || v.readyState >= 2));

    if (!isTop) {
      const dead = detectDeadPlayer();
      if (dead.dead) {
        return {
          clicked: false,
          deadPlayer: true,
          reason: dead.reason,
          isTop,
          hasVideo: false,
          alreadyPlaying: false,
          frameHostname: location.hostname
        };
      }
    }

    if (alreadyPlaying) {
      return {
        clicked: false,
        alreadyPlaying: true,
        isTop,
        hasVideo: true,
        frameHostname: location.hostname
      };
    }

    // Direct HTML5 <video> play attempt (muted to satisfy autoplay policies)
    for (const v of videos) {
      if (v.paused) {
        v.muted = true;
        v.play?.().catch(() => {});
      }
    }

    const clickWithOverlayCheck = (targetEl, methodName) => {
      const rect = targetEl.getBoundingClientRect?.() || {left: 0, top: 0, width: 0, height: 0};
      const cx = rect.width > 0 ? Math.round(rect.left + rect.width / 2) : undefined;
      const cy = rect.height > 0 ? Math.round(rect.top + rect.height / 2) : undefined;

      if (!isTop && typeof cx === 'number' && typeof cy === 'number' && typeof document.elementFromPoint === 'function') {
        const topEl = document.elementFromPoint(cx, cy);
        if (topEl && topEl !== targetEl && !targetEl.contains?.(topEl) && !topEl.contains?.(targetEl)) {
          if (isCaptchaElement(topEl)) {
            return {
              clicked: false,
              captcha: true,
              isTop,
              hasVideo: videos.length > 0,
              alreadyPlaying: false,
              frameHostname: location.hostname
            };
          }
          if (isSafeOverlayTarget(topEl)) {
            dispatchRealisticClick(topEl, cx, cy);
            // If overlay vanished immediately on a later attempt, click the real target too
            if (attempt >= 2 && (!topEl.isConnected || !isVisible(topEl)) && isVisible(targetEl) && !isCaptchaElement(targetEl)) {
              dispatchRealisticClick(targetEl, cx, cy);
              return {
                clicked: true,
                method: methodName,
                overlayHit: false,
                isTop,
                hasVideo: videos.length > 0,
                alreadyPlaying: false,
                frameHostname: location.hostname
              };
            }
            return {
              clicked: true,
              method: 'overlay',
              overlayHit: true,
              isTop,
              hasVideo: videos.length > 0,
              alreadyPlaying: false,
              frameHostname: location.hostname
            };
          }
        }
      }

      dispatchRealisticClick(targetEl, cx, cy);
      return {
        clicked: true,
        method: methodName,
        overlayHit: false,
        isTop,
        hasVideo: videos.length > 0,
        alreadyPlaying: false,
        frameHostname: location.hostname
      };
    };

    // 1. Try explicit selector (respecting iframe flag when provided)
    if (playDescriptor?.selector) {
      const frameOk = playDescriptor.inIframe ?
        (!isTop && (!playDescriptor.frameHostname || playDescriptor.frameHostname === location.hostname)) :
        isTop;
      if (frameOk) {
        const el = querySafe(playDescriptor.selector);
        if (el && isVisible(el) && !isCaptchaElement(el) && !isInsideAdOverlay(el)) {
          return clickWithOverlayCheck(el, 'selector');
        }
      }
    }

    // 2. Auto-detected play button in this frame (direct element ref works inside open Shadow DOM too)
    const autoPlayMatch = findPlayButtonElement(!isTop);
    if (autoPlayMatch?.element) {
      const el = autoPlayMatch.element;
      if (isVisible(el) && !isCaptchaElement(el) && !isInsideAdOverlay(el)) {
        return clickWithOverlayCheck(el, 'auto');
      }
    }

    // 3. Relative coordinate fallback (only when manually picked for this iframe)
    if (playDescriptor?.inIframe && !isTop &&
      (!playDescriptor.frameHostname || playDescriptor.frameHostname === location.hostname) &&
      typeof playDescriptor.relX === 'number' && typeof playDescriptor.relY === 'number') {
      const x = Math.round(playDescriptor.relX * window.innerWidth);
      const y = Math.round(playDescriptor.relY * window.innerHeight);
      const target = document.elementFromPoint(x, y);
      if (target && isCaptchaElement(target)) {
        return {clicked: false, captcha: true, isTop, hasVideo: videos.length > 0, alreadyPlaying: false, frameHostname: location.hostname};
      }
      if (target && isSafeOverlayTarget(target)) {
        dispatchRealisticClick(target, x, y);
        return {clicked: true, method: 'coords', overlayHit: true, isTop, hasVideo: videos.length > 0, alreadyPlaying: false, frameHostname: location.hostname};
      }
    }

    // 4. Direct visible <video> click inside embed iframe
    if (!isTop && videos.length > 0) {
      const visibleVideo = videos.find(isVisible);
      if (visibleVideo && !isCaptchaElement(visibleVideo)) {
        return clickWithOverlayCheck(visibleVideo, 'video');
      }
    }

    // 5. Video embed iframe center click fallback (clears transparent click-shield gates)
    if (!isTop && (allowCenterFallback || attempt >= 1) && window.innerWidth >= 250 && window.innerHeight >= 150) {
      const x = Math.round(window.innerWidth / 2);
      const y = Math.round(window.innerHeight / 2);
      const target = document.elementFromPoint(x, y);
      if (target && isCaptchaElement(target)) {
        return {clicked: false, captcha: true, isTop, hasVideo: videos.length > 0, alreadyPlaying: false, frameHostname: location.hostname};
      }
      if (target && isSafeOverlayTarget(target)) {
        dispatchRealisticClick(target, x, y);
        return {clicked: true, method: 'center', overlayHit: true, isTop, hasVideo: videos.length > 0, alreadyPlaying: false, frameHostname: location.hostname};
      }
    }

    return {clicked: false, captcha: false, isTop, hasVideo: videos.length > 0, alreadyPlaying: false, frameHostname: location.hostname};
  };

  const pauseAndMuteMedia = () => {
    let count = 0;
    for (const el of queryAllDeep('video, audio')) {
      try {
        el.muted = true;
        el.pause();
        count += 1;
      }
      catch (e) {}
    }
    return {count};
  };

  const extractDirectMedia = () => {
    const urls = [];
    for (const el of queryAllDeep('video, source')) {
      const src = el.currentSrc || el.src || el.getAttribute('src') || '';
      if (src && /^https?:\/\//i.test(src)) {
        urls.push({
          url: src,
          initiator: location.href,
          timeStamp: Date.now(),
          source: 'video-tag'
        });
      }
    }
    return urls;
  };

  window.__dfwSeasonAgent = {
    isVisible,
    safeText,
    buildResilientSelector,
    buildGroupSelector,
    normalizeHostKey,
    detectCaptcha,
    detectDeadPlayer,
    getMediaPlaybackState,
    detectAllInFrame,
    readState,
    highlightElement,
    dispatchRealisticClick,
    selectSeason,
    selectEpisode,
    clickNext,
    selectMirror,
    triggerPlay,
    pauseAndMuteMedia,
    extractDirectMedia
  };
})();
