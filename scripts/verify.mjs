import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

const rootDir = process.cwd();

const collectJsFiles = dir => {
  const results = [];
  if (!fs.existsSync(dir)) {
    return results;
  }
  for (const entry of fs.readdirSync(dir, {withFileTypes: true})) {
    const full = path.join(dir, entry.name);
    const rel = path.relative(rootDir, full).replaceAll('\\', '/');
    if (entry.isDirectory()) {
      if (rel === 'data/job/externals' || rel === 'dist' || rel === 'node_modules' || rel === '.git') {
        continue;
      }
      results.push(...collectJsFiles(full));
    }
    else if (entry.isFile() && entry.name.endsWith('.js')) {
      results.push(full);
    }
  }
  return results;
};

// 1. Syntax check all extension JS files
const jsFiles = [
  path.join(rootDir, 'worker.js'),
  path.join(rootDir, 'context.js'),
  ...collectJsFiles(path.join(rootDir, 'network')),
  ...collectJsFiles(path.join(rootDir, 'plugins')),
  ...collectJsFiles(path.join(rootDir, 'data/job'))
].filter(f => fs.existsSync(f));

for (const file of jsFiles) {
  const check = spawnSync(process.execPath, ['--check', file], {encoding: 'utf8'});
  if (check.status !== 0) {
    console.error(`SYNTAX FAIL: ${path.relative(rootDir, file)}\n${check.stderr}`);
    process.exit(1);
  }
}
console.log(`Syntax OK (${jsFiles.length} JS files)`);

// 2. Validate Chrome & Firefox manifests
const chromeManifest = JSON.parse(fs.readFileSync(path.join(rootDir, 'manifest.json'), 'utf8'));
const ffManifest = JSON.parse(fs.readFileSync(path.join(rootDir, 'manifest-firefox.json'), 'utf8'));

assert.equal(chromeManifest.manifest_version, 3, 'Chrome manifest_version must be 3');
assert.equal(ffManifest.manifest_version, 3, 'Firefox manifest_version must be 3');
assert.equal(chromeManifest.name, 'DFWDownloader', 'Chrome manifest name must be DFWDownloader');
assert.equal(ffManifest.name, 'DFWDownloader', 'Firefox manifest name must be DFWDownloader');
assert.equal(chromeManifest.version, ffManifest.version, 'Chrome and Firefox manifest versions must match');
assert.ok(fs.existsSync(path.join(rootDir, chromeManifest.background.service_worker)), 'Missing Chrome service_worker');

const PNG_MAGIC = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
for (const [label, manifest] of [['chrome', chromeManifest], ['firefox', ffManifest]]) {
  for (const [sz, iconRel] of Object.entries(manifest.icons || {})) {
    const iconPath = path.join(rootDir, iconRel);
    assert.ok(fs.existsSync(iconPath), `Missing ${label} ${sz}px icon: ${iconRel}`);
    const head = fs.readFileSync(iconPath).subarray(0, 8);
    assert.ok(head.equals(PNG_MAGIC), `Invalid PNG signature for ${iconRel}`);
  }
}

for (const script of ffManifest.background.scripts) {
  assert.ok(fs.existsSync(path.join(rootDir, script)), `Missing Firefox background script: ${script}`);
}
assert.ok(ffManifest.background.scripts.includes('plugins/season-pilot/core.js'), 'Firefox manifest missing season-pilot/core.js');
console.log(`Manifests OK (v${chromeManifest.version})`);

// 3. Validate data/job/index.html asset references and MV3 CSP rules
const htmlPath = path.join(rootDir, 'data/job/index.html');
const html = fs.readFileSync(htmlPath, 'utf8');
const htmlDir = path.dirname(htmlPath);

for (const m of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)) {
  const attrs = m[1];
  const body = m[2].trim();
  const srcMatch = attrs.match(/\bsrc\s*=\s*["']([^"']+)["']/i);
  if (srcMatch) {
    const target = srcMatch[1].startsWith('/') ? path.join(rootDir, srcMatch[1]) : path.join(htmlDir, srcMatch[1]);
    assert.ok(fs.existsSync(target), `Missing script in index.html: ${srcMatch[1]}`);
  }
  else {
    assert.equal(body, '', 'Unexpected inline <script> body in index.html');
  }
}
for (const m of html.matchAll(/<link\b[^>]*href\s*=\s*["']([^"']+)["']/gi)) {
  const href = m[1];
  const target = href.startsWith('/') ? path.join(rootDir, href) : path.join(htmlDir, href);
  assert.ok(fs.existsSync(target), `Missing stylesheet in index.html: ${href}`);
}
const inlineEventMatch = html.match(/\son[a-z]+\s*=/i);
assert.equal(inlineEventMatch, null, `Inline event handler found in index.html: ${inlineEventMatch?.[0]}`);
const startIdx = html.indexOf('id="sp-start"');
const controlsIdx = html.indexOf('id="sp-controls-grid"');
assert.ok(startIdx > -1 && controlsIdx > -1 && startIdx < controlsIdx, '#sp-start must appear above #sp-controls-grid');
console.log('HTML & CSP OK');

// 4. Unit tests for SeasonUtils (orchestrator.js)
const orchestratorCode = fs.readFileSync(path.join(rootDir, 'data/job/season/orchestrator.js'), 'utf8');
const orchCtx = {
  self: {},
  window: {},
  document: {getElementById: () => null},
  chrome: {storage: {local: {get: async () => ({})}}},
  console,
  URL,
  Headers,
  Date,
  Set,
  Map,
  RegExp,
  Math,
  Number,
  String,
  Array,
  Object,
  Error,
  Promise,
  setTimeout,
  clearTimeout,
  setInterval,
  clearInterval
};
vm.createContext(orchCtx);
vm.runInContext(orchestratorCode, orchCtx);
const {SeasonUtils} = orchCtx.self;
assert.ok(SeasonUtils, 'SeasonUtils must be exported');

const sMaster = SeasonUtils.scoreStreamCandidate({url: 'https://cdn.example/video/master.m3u8', responseHeaders: []});
const sVariant = SeasonUtils.scoreStreamCandidate({url: 'https://cdn.example/video/720p.m3u8', responseHeaders: []});
const sDash = SeasonUtils.scoreStreamCandidate({url: 'https://cdn.example/video/manifest.mpd', responseHeaders: []});
const sBigMp4 = SeasonUtils.scoreStreamCandidate({
  url: 'https://cdn.example/movie.mp4',
  type: 'media',
  responseHeaders: [{name: 'content-type', value: 'video/mp4'}, {name: 'content-length', value: String(150 * 1024 * 1024)}]
});
const sTinyMp4 = SeasonUtils.scoreStreamCandidate({
  url: 'https://cdn.example/preroll.mp4',
  type: 'media',
  responseHeaders: [{name: 'content-type', value: 'video/mp4'}, {name: 'content-length', value: String(300 * 1024)}]
});
const sTs = SeasonUtils.scoreStreamCandidate({url: 'https://cdn.example/seg-1.ts', responseHeaders: [{name: 'content-length', value: String(900 * 1024)}]});
const sVtt = SeasonUtils.scoreStreamCandidate({url: 'https://cdn.example/sub_fr.vtt', responseHeaders: []});
const sAd = SeasonUtils.scoreStreamCandidate({url: 'https://googleads.g.doubleclick.net/vast/video.mp4', responseHeaders: []});
const sHtml = SeasonUtils.scoreStreamCandidate({url: 'https://example.com/page.html', responseHeaders: [{name: 'content-type', value: 'text/html'}]});
const sBlocked = SeasonUtils.scoreStreamCandidate(
  {url: 'https://blocked.test/master.m3u8', initiator: 'https://blocked.test', responseHeaders: []},
  () => ({value: true})
);

assert.ok(sMaster > sVariant, `Expected master (${sMaster}) > variant (${sVariant})`);
assert.ok(sVariant > sDash, `Expected variant (${sVariant}) > dash (${sDash})`);
assert.ok(sBigMp4 > sTinyMp4, `Expected big mp4 (${sBigMp4}) > tiny ad mp4 (${sTinyMp4})`);
assert.ok(sBigMp4 > sTs, `Expected big mp4 (${sBigMp4}) > raw ts (${sTs})`);
assert.equal(sVtt, -1);
assert.equal(sAd, -1);
assert.equal(sHtml, -1);
assert.equal(sBlocked, -1);

assert.equal(SeasonUtils.extractNumber('Saison 4'), 4);
assert.equal(SeasonUtils.extractNumber('Episode 19'), 19);
assert.equal(SeasonUtils.extractNumber('Ép. 03 - Titre'), 3);
assert.equal(
  SeasonUtils.formatEpisodeFilename('{series} - S{S}E{E}', {
    series: "L'Attaque des Titans: Part/2?",
    seasonNum: 1,
    episodeNum: 19
  }),
  "L'Attaque des Titans_ Part_2_ - S01E19"
);
assert.equal(SeasonUtils.DEFAULT_FILENAME_TEMPLATE, '{series.dot}.s{s}.e{e}');
assert.equal(
  SeasonUtils.formatEpisodeFilename(SeasonUtils.DEFAULT_FILENAME_TEMPLATE, {
    series: 'Dexter Resurection',
    seasonNum: 2,
    episodeNum: 10
  }),
  'Dexter.Resurection.s2.e10'
);
assert.equal(
  SeasonUtils.formatEpisodeFilename('{series.dot}.s{s}.e{e}', {
    series: 'Dexter: Resurrection',
    seasonNum: 2,
    episodeNum: 10
  }),
  'Dexter.Resurrection.s2.e10'
);
assert.equal(
  SeasonUtils.formatEpisodeFilename('{series}.s{s}.e{e}', {
    series: "L'Attaque des Titans",
    seasonNum: 1,
    episodeNum: 1
  }),
  'L.Attaque.des.Titans.s1.e1'
);

// 5. Mock DOM heuristics test for page-agent.js (filmoflixi.best-like structure)
const pageAgentCode = fs.readFileSync(path.join(rootDir, 'data/job/season/page-agent.js'), 'utf8');

class MockEl {
  constructor({tagName = 'DIV', id = '', className = '', name = '', textContent = '', attrs = {}, options = [], visible = true, rect = {left: 10, top: 10, width: 120, height: 32}, children = [], parentElement = null} = {}) {
    this.nodeType = 1;
    this.tagName = tagName.toUpperCase();
    this.id = id;
    this.className = className;
    this.name = name;
    this._text = textContent;
    this.attrs = {...attrs};
    if (name) {
      this.attrs.name = name;
    }
    this.options = options;
    this.selectedIndex = options.findIndex(o => o.selected);
    if (this.selectedIndex < 0) {
      this.selectedIndex = 0;
    }
    this._visible = visible;
    this._rect = rect;
    this.children = children;
    this.parentElement = parentElement;
    this.isConnected = true;
    this.classList = {
      _set: new Set(className.split(/\s+/).filter(Boolean)),
      contains(c) {
        return this._set.has(c);
      },
      get length() {
        return this._set.size;
      },
      [Symbol.iterator]() {
        return this._set[Symbol.iterator]();
      }
    };
    for (const c of children) {
      c.parentElement = this;
    }
  }
  get textContent() {
    return this._text || this.children.map(c => c.textContent).join(' ');
  }
  get innerText() {
    return this.textContent;
  }
  get firstElementChild() {
    return this.children[0] || null;
  }
  getAttribute(k) {
    return k in this.attrs ? this.attrs[k] : null;
  }
  getBoundingClientRect() {
    return this._rect;
  }
  matches(sel) {
    return sel.split(',').some(part => {
      const s = part.trim();
      if (!s) {
        return false;
      }
      if (s === '#xf-captcha-visible') {
        return this.id === 'xf-captcha-visible';
      }
      if (s === '#nav-season-select') {
        return this.id === 'nav-season-select';
      }
      if (s === '#click_me') {
        return this.id === 'click_me';
      }
      if (s === 'a') {
        return this.tagName === 'A';
      }
      if (s === 'a[href]') {
        return this.tagName === 'A' && Boolean(this.attrs.href);
      }
      if (s === 'button') {
        return this.tagName === 'BUTTON';
      }
      if (s === 'select') {
        return this.tagName === 'SELECT';
      }
      if (s === 'iframe') {
        return this.tagName === 'IFRAME';
      }
      if (s === '.ctrl-net') {
        return this.classList.contains('ctrl-net');
      }
      if (s === '.lien-bis') {
        return this.classList.contains('lien-bis');
      }
      if (s === '.open') {
        return this.classList.contains('open');
      }
      if (s.startsWith('#')) {
        return this.id === s.slice(1);
      }
      if (s.includes('[href]')) {
        return this.tagName === 'A' && Boolean(this.attrs.href);
      }
      if (s === 'a, button, input[type="submit"], input[type="button"], [role="button"], [onclick]') {
        return ['A', 'BUTTON'].includes(this.tagName) || Boolean(this.attrs.onclick);
      }
      if (s === '[onclick], a[href]') {
        return Boolean(this.attrs.onclick) || (this.tagName === 'A' && Boolean(this.attrs.href));
      }
      return false;
    });
  }
  closest(sel) {
    let cur = this;
    while (cur) {
      if (sel === 'form' && cur.tagName === 'FORM') {
        return cur;
      }
      if (sel.includes('ctrl') && /ctrl/.test(cur.className)) {
        return cur;
      }
      if (cur.matches(sel)) {
        return cur;
      }
      cur = cur.parentElement;
    }
    return null;
  }
  contains(other) {
    let cur = other;
    while (cur) {
      if (cur === this) {
        return true;
      }
      cur = cur.parentElement;
    }
    return false;
  }
  querySelectorAll(sel) {
    const out = [];
    const walk = el => {
      for (const c of el.children) {
        if (sel === 'select' && c.tagName === 'SELECT') out.push(c);
        else if (sel === 'iframe' && c.tagName === 'IFRAME') out.push(c);
        else if (sel === 'video' && c.tagName === 'VIDEO') out.push(c);
        else if (sel === 'button, input[type="submit"], input[type="button"]' && c.tagName === 'BUTTON') out.push(c);
        else if (sel.includes('ctrl-net') && !sel.includes(':has(') && (c.classList.contains('ctrl-net') || c.tagName === 'A')) out.push(c);
        else if (sel === 'a:has(.ctrl-net)' && c.tagName === 'A' && c.querySelectorAll('.ctrl-net').length > 0) out.push(c);
        else if (sel === '.ctrl-net' && c.classList.contains('ctrl-net')) out.push(c);
        else if (sel === 'ul.player-list > li > div.lien-bis' && c.classList.contains('lien-bis')) out.push(c);
        else if (sel === '#click_me' && c.id === 'click_me') out.push(c);
        else if (sel === '#xf-captcha-visible' && c.id === 'xf-captcha-visible') out.push(c);
        else if (sel === '#nav-season-select' && c.id === 'nav-season-select') out.push(c);
        else if (sel === '#nav-episode-1' && c.id === 'nav-episode-1') out.push(c);
        else if (sel === '#nav-episode-2' && c.id === 'nav-episode-2') out.push(c);
        else if (sel === 'a' && c.tagName === 'A') out.push(c);
        else if (sel === 'select.nav-episode-select.open, select.nav-episode-select' && c.tagName === 'SELECT' && c.classList.contains('nav-episode-select')) out.push(c);
        else if (sel.startsWith('#') && c.id === sel.slice(1)) out.push(c);
        walk(c);
      }
    };
    walk(this);
    return out;
  }
  querySelector(sel) {
    return this.querySelectorAll(sel)[0] || null;
  }
}

const seasonSelect = new MockEl({
  tagName: 'SELECT',
  id: 'nav-season-select',
  options: [
    {value: '1', textContent: 'Saison 1', selected: true},
    {value: '2', textContent: 'Saison 2', selected: false}
  ]
});
const epSelect1 = new MockEl({
  tagName: 'SELECT',
  id: 'nav-episode-1',
  name: 'episode',
  className: 'nav-episode-select open',
  visible: true,
  options: [
    {value: '/serie/8003/1-saison/1-episode.html', textContent: 'Episode 1', selected: true},
    {value: '/serie/8003/1-saison/2-episode.html', textContent: 'Episode 2', selected: false}
  ]
});
const epSelect2 = new MockEl({
  tagName: 'SELECT',
  id: 'nav-episode-2',
  name: 'episode',
  className: 'nav-episode-select',
  visible: false,
  options: [
    {value: '/serie/8003/2-saison/1-episode.html', textContent: 'Episode 1', selected: true},
    {value: '/serie/8003/2-saison/2-episode.html', textContent: 'Episode 2', selected: false}
  ]
});
const goBtn = new MockEl({tagName: 'BUTTON', textContent: 'GO', attrs: {type: 'submit'}});
const formEl = new MockEl({tagName: 'FORM', children: [seasonSelect, epSelect1, epSelect2, goBtn]});
const nextInner = new MockEl({tagName: 'DIV', className: 'ctrl-net yes-active', textContent: 'Épisode suivant'});
const nextLink = new MockEl({tagName: 'A', attrs: {href: '/serie/8003/1-saison/2-episode.html'}, children: [nextInner]});
const ctrlRow = new MockEl({tagName: 'DIV', className: 'full-ser-ctrl fx-row', children: [formEl, nextLink]});
const mirror1 = new MockEl({tagName: 'DIV', className: 'lien-bis fx-row', textContent: 'Lien 1 : voe', attrs: {onclick: "getxfield(this,'65214','voe_vf','serial')"}});
const playerList = new MockEl({tagName: 'UL', className: 'player-list', children: [mirror1]});
const playOverlay = new MockEl({tagName: 'SPAN', id: 'click_me', textContent: ''});
const adOverlay = new MockEl({tagName: 'DIV', id: 'playerOver', textContent: 'Se connecter pour regarder en 1080p', children: [new MockEl({tagName: 'A', className: 'play-btn', textContent: 'Se connecter'})]});
const captchaBox = new MockEl({tagName: 'DIV', id: 'xf-captcha-visible', visible: false});
const h1 = new MockEl({tagName: 'H1', textContent: "L'Attaque des Titans Saison 1 Episode 1 VF Streaming"});
const body = new MockEl({tagName: 'BODY', children: [h1, playOverlay, adOverlay, ctrlRow, playerList, captchaBox]});

const domWindow = {
  innerWidth: 1280,
  innerHeight: 720,
  document: {
    body,
    documentElement: body,
    title: "L'Attaque des Titans Saison 1 Episode 1 | Filmoflix",
    querySelectorAll: sel => body.querySelectorAll(sel),
    querySelector: sel => body.querySelector(sel),
    elementFromPoint: () => null
  },
  location: {
    href: 'https://filmoflixi.best/serie/action-s/8003-lattaque-des-titans/1-saison/1-episode.html',
    hostname: 'filmoflixi.best',
    pathname: '/serie/action-s/8003-lattaque-des-titans/1-saison/1-episode.html'
  },
  getComputedStyle: el => ({display: el._visible ? 'block' : 'none', visibility: 'visible', opacity: '1'}),
  CSS: {escape: s => s},
  URL,
  RegExp,
  Set,
  Map,
  Math,
  Number,
  String,
  Array,
  Object,
  parseFloat,
  setTimeout,
  clearTimeout
};
domWindow.window = domWindow;
domWindow.top = domWindow;
vm.createContext(domWindow);
vm.runInContext(pageAgentCode, domWindow);

const detected = domWindow.__dfwSeasonAgent.detectAllInFrame();
assert.equal(detected.season.selector, '#nav-season-select');
assert.equal(detected.episode.selector, '#nav-episode-1');
assert.ok(detected.episode.dynamicVisibleSelector);
assert.equal(detected.go.detail, 'GO');
assert.equal(detected.next.href, '/serie/8003/1-saison/2-episode.html');
assert.equal(detected.mirror.mirrors[0].hostKey, 'voe');
assert.equal(detected.play.selector, '#click_me');
assert.equal(detected.captcha.detected, false);
assert.equal(detected.seriesTitle, "L'Attaque des Titans");

captchaBox._visible = true;
assert.equal(domWindow.__dfwSeasonAgent.detectCaptcha().detected, true);

epSelect1._visible = false;
epSelect2._visible = true;
const stateAfterSwitch = domWindow.__dfwSeasonAgent.readState({
  season: {selector: '#nav-season-select', mode: 'select'},
  episode: {selector: '#nav-episode-1', mode: 'select', dynamicVisibleSelector: detected.episode.dynamicVisibleSelector}
});
assert.equal(stateAfterSwitch.episodes[0].value, '/serie/8003/2-saison/1-episode.html');

// Regression: domSignature must NOT change when only dropdown selectedIndex changes
const sigBeforeDropdown = domWindow.__dfwSeasonAgent.readState({
  season: {selector: '#nav-season-select', mode: 'select', source: 'manual'}
}).domSignature;
seasonSelect.selectedIndex = 1;
const sigAfterDropdown = domWindow.__dfwSeasonAgent.readState({
  season: {selector: '#nav-season-select', mode: 'select', source: 'manual'}
}).domSignature;
assert.equal(sigBeforeDropdown, sigAfterDropdown, 'Changing dropdown selectedIndex must not fake a page transition');
seasonSelect.selectedIndex = 0;

// Regression: on Episode 2+, "Épisode précédent" becomes the first <a> inside .full-ser-ctrl;
// readState with an auto-detected Ep1 selector MUST still pick "Épisode suivant".
const prevInnerActive = new MockEl({tagName: 'DIV', className: 'ctrl-prev yes-active', textContent: 'Épisode précédent'});
const prevLink = new MockEl({tagName: 'A', attrs: {href: '/serie/8003/1-saison/1-episode.html'}, children: [prevInnerActive]});
nextLink.attrs.href = '/serie/8003/1-saison/3-episode.html';
ctrlRow.children = [prevLink, formEl, nextLink];
prevLink.parentElement = ctrlRow;
const ep2State = domWindow.__dfwSeasonAgent.readState({
  next: {selector: 'div.full-ser-ctrl.fx-row > a', mode: 'button', source: 'auto'}
});
assert.equal(ep2State.nextHref, '/serie/8003/1-saison/3-episode.html', 'Must pick Épisode suivant, never Épisode précédent');

assert.ok(orchestratorCode.includes('waitForCaptchaAutoClear'), 'orchestrator.js must define waitForCaptchaAutoClear');
assert.ok(orchestratorCode.includes('waitForPlayerOrCaptcha'), 'orchestrator.js must define waitForPlayerOrCaptcha');
console.log('Season Pilot logic tests OK');

// 5.5 Binary Muxer tests (MPEG-TS + MPEG-TS, MPEG-TS + ADTS AAC, fMP4 merge, sibling URL pairing, scoring)
const muxerCode = fs.readFileSync(path.join(rootDir, 'data/job/muxer.js'), 'utf8');
const muxCtx = {
  self: {},
  URL,
  Headers,
  DataView,
  Uint8Array,
  Uint32Array,
  Set,
  Map,
  Math,
  Number,
  String,
  Array,
  Object,
  Error,
  Promise,
  Buffer,
  console,
  setTimeout,
  clearTimeout
};
vm.createContext(muxCtx);
vm.runInContext(muxerCode, muxCtx);
const {StreamMuxer} = muxCtx.self;
assert.ok(StreamMuxer, 'StreamMuxer must be exported');

// Scoring priority: master > combined v+a > video-only > audio-only
const scMaster = SeasonUtils.scoreStreamCandidate({url: 'https://cdn.example/s1/master.m3u8', responseHeaders: []});
const scCombo = SeasonUtils.scoreStreamCandidate({url: 'https://cdn.example/s1/index-v1-a1.m3u8', responseHeaders: []});
const scVideo = SeasonUtils.scoreStreamCandidate({url: 'https://cdn.example/s1/index-v1.m3u8', responseHeaders: []});
const scAudio = SeasonUtils.scoreStreamCandidate({url: 'https://cdn.example/s1/index-a1.m3u8', responseHeaders: []});
assert.ok(scMaster > scCombo, `Expected master (${scMaster}) > combo (${scCombo})`);
assert.ok(scCombo > scVideo, `Expected combo (${scCombo}) > video-only (${scVideo})`);
assert.ok(scVideo > scAudio, `Expected video-only (${scVideo}) > audio-only (${scAudio})`);

// Sibling URL pairing
assert.equal(
  StreamMuxer.findPairedAudioUrl(
    'https://cdn.example/hls/index-v1.m3u8?tok=1',
    ['https://cdn.example/hls/index-v1.m3u8?tok=1', 'https://cdn.example/hls/index-a1.m3u8?tok=1']
  ),
  'https://cdn.example/hls/index-a1.m3u8?tok=1'
);

// Helper to build a valid single-track MPEG-TS buffer (PAT + PMT + PES on PID 0x0100)
const makeSampleTs = (streamType, streamId, ptsVal) => {
  const pkt = (pid, pusi, payload, cc) => {
    const out = new Uint8Array(188);
    out.fill(0xff);
    out[0] = 0x47;
    out[1] = (pusi ? 0x40 : 0x00) | ((pid >> 8) & 0x1f);
    out[2] = pid & 0xff;
    out[3] = 0x10 | (cc & 0x0f);
    out.set(payload.subarray(0, Math.min(184, payload.length)), 4);
    return out;
  };
  const patBody = new Uint8Array([0x00, 0xb0, 0x0d, 0x00, 0x01, 0xc1, 0x00, 0x00, 0x00, 0x01, 0xf0, 0x00]);
  const patCrc = StreamMuxer.mpeg2Crc32(patBody);
  const patPay = new Uint8Array(1 + patBody.length + 4);
  patPay[0] = 0x00;
  patPay.set(patBody, 1);
  new DataView(patPay.buffer).setUint32(1 + patBody.length, patCrc, false);

  const pmtBody = new Uint8Array([
    0x02, 0xb0, 0x12, 0x00, 0x01, 0xc1, 0x00, 0x00,
    0xe1, 0x00, 0xf0, 0x00,
    streamType, 0xe1, 0x00, 0xf0, 0x00
  ]);
  const pmtCrc = StreamMuxer.mpeg2Crc32(pmtBody);
  const pmtPay = new Uint8Array(1 + pmtBody.length + 4);
  pmtPay[0] = 0x00;
  pmtPay.set(pmtBody, 1);
  new DataView(pmtPay.buffer).setUint32(1 + pmtBody.length, pmtCrc, false);

  const pes = new Uint8Array(40);
  pes[0] = 0x00; pes[1] = 0x00; pes[2] = 0x01; pes[3] = streamId;
  pes[6] = 0x80; pes[7] = 0x80; pes[8] = 0x05;
  pes[9] = 0x21 | (((ptsVal >>> 30) & 0x07) << 1);
  pes[10] = (ptsVal >>> 22) & 0xff;
  pes[11] = (((ptsVal >>> 15) & 0x7f) << 1) | 0x01;
  pes[12] = (ptsVal >>> 7) & 0xff;
  pes[13] = ((ptsVal & 0x7f) << 1) | 0x01;
  pes.fill(0xab, 14);

  const merged = new Uint8Array(188 * 3);
  merged.set(pkt(0x0000, true, patPay, 0), 0);
  merged.set(pkt(0x1000, true, pmtPay, 0), 188);
  merged.set(pkt(0x0100, true, pes, 0), 376);
  return merged;
};

// TS + TS (both originally PID 0x0100 -> must remap audio to 0x0101)
const vTs = makeSampleTs(0x1b, 0xe0, 90000);
const aTs = makeSampleTs(0x0f, 0xc0, 90000);
const tsMuxer = new StreamMuxer.MpegTsMuxer();
const muxedTs = tsMuxer.muxChunk(vTs, [aTs]);
assert.equal(muxedTs.length % 188, 0, 'Muxed TS length must be a multiple of 188');
for (let i = 0; i < muxedTs.length; i += 188) {
  assert.equal(muxedTs[i], 0x47, `Missing TS sync byte at offset ${i}`);
}
const outInfo = StreamMuxer.parseTsInfo(muxedTs);
assert.ok(outInfo, 'Muxed TS PAT/PMT must parse cleanly');
assert.ok(outInfo.streams.some(s => s.streamType === 0x1b && s.pid === 0x0100), 'Muxed PMT must declare H.264 video on PID 0x0100');
assert.ok(outInfo.streams.some(s => s.streamType === 0x0f && s.pid === 0x0101), 'Muxed PMT must declare AAC audio on PID 0x0101');
// Verify PAT & PMT MPEG-2 CRC-32 == 0 when computed over section including CRC
const patSecLen = ((muxedTs[6] & 0x0f) << 8) | muxedTs[7];
assert.equal(StreamMuxer.mpeg2Crc32(muxedTs, 5, 5 + 3 + patSecLen), 0, 'Output PAT CRC-32 invalid');
const pmtSecLen = ((muxedTs[188 + 6] & 0x0f) << 8) | muxedTs[188 + 7];
assert.equal(StreamMuxer.mpeg2Crc32(muxedTs, 188 + 5, 188 + 5 + 3 + pmtSecLen), 0, 'Output PMT CRC-32 invalid');
// Verify continuity counters & presence of both PIDs
const seenCc = new Map();
const pidCounts = new Map();
for (let i = 0; i < muxedTs.length; i += 188) {
  const pid = ((muxedTs[i + 1] & 0x1f) << 8) | muxedTs[i + 2];
  const cc = muxedTs[i + 3] & 0x0f;
  pidCounts.set(pid, (pidCounts.get(pid) || 0) + 1);
  if (seenCc.has(pid)) {
    assert.equal(cc, (seenCc.get(pid) + 1) & 0x0f, `Continuity counter discontinuity on PID ${pid}`);
  }
  seenCc.set(pid, cc);
}
assert.ok((pidCounts.get(0x0100) || 0) > 0 && (pidCounts.get(0x0101) || 0) > 0, 'Both video & audio PIDs must be present');

// TS + Raw ADTS AAC (with Apple ID3 timestamp)
const adtsFrame = new Uint8Array(16);
adtsFrame[0] = 0xff; adtsFrame[1] = 0xf1; adtsFrame[2] = 0x4c; // 48kHz AAC-LC
adtsFrame[3] = 0x80; adtsFrame[4] = 0x02; adtsFrame[5] = 0x1f; // length = 16
adtsFrame[6] = 0xfc;
const tsAdts = new StreamMuxer.MpegTsMuxer().muxChunk(vTs, [adtsFrame]);
const adtsInfo = StreamMuxer.parseTsInfo(tsAdts);
assert.ok(adtsInfo.streams.some(s => s.streamType === 0x0f && s.pid === 0x0101), 'ADTS AAC must mux to PID 0x0101');

// fMP4 init merge & fragment track_ID rewrite
const box = (type, body) => {
  const b = new Uint8Array(8 + body.length);
  new DataView(b.buffer).setUint32(0, b.length, false);
  for (let i = 0; i < 4; i += 1) b[4 + i] = type.charCodeAt(i);
  b.set(body, 8);
  return b;
};
const cat = arr => {
  const out = new Uint8Array(arr.reduce((s, a) => s + a.length, 0));
  let o = 0;
  for (const a of arr) { out.set(a, o); o += a.length; }
  return out;
};
const makeInit = origId => {
  const ftyp = box('ftyp', new Uint8Array([0x69, 0x73, 0x6f, 0x6d, 0, 0, 0, 0]));
  const mvhdBody = new Uint8Array(100);
  new DataView(mvhdBody.buffer).setUint32(96, origId + 1, false);
  const tkhdBody = new Uint8Array(84);
  new DataView(tkhdBody.buffer).setUint32(12, origId, false);
  const trexBody = new Uint8Array(24);
  new DataView(trexBody.buffer).setUint32(4, origId, false);
  const moov = box('moov', cat([box('mvhd', mvhdBody), box('trak', box('tkhd', tkhdBody)), box('mvex', box('trex', trexBody))]));
  return cat([ftyp, moov]);
};
const mergedInit = StreamMuxer.Fmp4Muxer.mergeInitSegments(makeInit(1), makeInit(1));
const mBoxes = StreamMuxer.Fmp4Muxer.parseBoxes(mergedInit);
const moovBox = mBoxes.find(b => b.type === 'moov');
assert.ok(moovBox, 'Merged fMP4 must contain moov');
const moovKids = StreamMuxer.Fmp4Muxer.parseBoxes(mergedInit, moovBox.start + 8, moovBox.end);
const traks = moovKids.filter(b => b.type === 'trak');
assert.equal(traks.length, 2, 'Merged moov must contain 2 traks');
const dvInit = new DataView(mergedInit.buffer);
assert.equal(dvInit.getUint32(traks[0].start + 8 + 8 + 12, false), 1, 'Video trak ID must be 1');
assert.equal(dvInit.getUint32(traks[1].start + 8 + 8 + 12, false), 2, 'Audio trak ID must be 2');

const tfhdBody = new Uint8Array(8);
new DataView(tfhdBody.buffer).setUint32(4, 1, false);
const frag = box('moof', box('traf', box('tfhd', tfhdBody)));
const rewritten = StreamMuxer.Fmp4Muxer.rewriteFragmentTrackId(frag, 2);
assert.equal(new DataView(rewritten.buffer).getUint32(28, false), 2, 'Rewritten tfhd track_ID must be 2');

console.log('Muxer binary tests OK (TS+TS, TS+ADTS, fMP4, pairing, scoring)');

// 6. Validate MCP schema, handlers, and documentation
const mcpSchema = JSON.parse(fs.readFileSync(path.join(rootDir, 'mcp/mcp.json'), 'utf8'));
const mcpOutput = JSON.parse(fs.readFileSync(path.join(rootDir, 'mcp/mcp.output'), 'utf8'));
assert.equal(mcpSchema.jsonrpc, '2.0');
assert.equal(mcpOutput.jsonrpc, '2.0');
const tools = mcpSchema.result?.tools || [];
const expectedTools = [
  'find_media',
  'download_media',
  'inspect_season_page',
  'manage_season_profile',
  'open_season_downloader',
  'pilot_season_page'
];
assert.deepEqual(tools.map(t => t.name), expectedTools, 'mcp.json tools mismatch');

const workerSrc = fs.readFileSync(path.join(rootDir, 'worker.js'), 'utf8');
const seasonCoreSrc = fs.readFileSync(path.join(rootDir, 'plugins/season-pilot/core.js'), 'utf8');
const mcpReadme = fs.readFileSync(path.join(rootDir, 'mcp/README.md'), 'utf8');
const rootReadme = fs.readFileSync(path.join(rootDir, 'README.md'), 'utf8');

for (const tool of tools) {
  const cmd = tool.inputSchema?.properties?.cmd?.enum?.[0];
  assert.ok(cmd, `Missing cmd enum for tool ${tool.name}`);
  assert.ok(
    workerSrc.includes(`'${cmd}'`) || seasonCoreSrc.includes(`'${cmd}'`),
    `MCP command '${cmd}' is not handled in worker.js or plugins/season-pilot/core.js`
  );
  assert.ok(mcpReadme.includes(tool.name), `mcp/README.md missing tool ${tool.name}`);
  assert.ok(mcpReadme.includes(cmd), `mcp/README.md missing cmd ${cmd}`);
}
assert.ok(rootReadme.includes('mcp/README.md'), 'README.md must link to mcp/README.md');
assert.ok(rootReadme.includes('mcp/mcp.json'), 'README.md must link to mcp/mcp.json');
console.log(`MCP schema, handlers & docs OK (${tools.length} tools)`);

console.log('ALL VERIFICATION CHECKS PASSED');
