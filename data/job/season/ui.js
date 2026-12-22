/**
    Season Pilot - UI controller for the Season / Auto tab
    License: MIT
*/

/* global args, tabId, SeasonOrchestrator, SeasonUtils */

{
  const ROLES = [
    {key: 'play', label: 'Bouton Play', required: true},
    {key: 'next', label: 'Épisode suivant', required: false},
    {key: 'season', label: 'Dropdown / Liste Saisons', required: false},
    {key: 'episode', label: 'Dropdown / Liste Épisodes', required: false},
    {key: 'go', label: 'Bouton Valider / GO', required: false},
    {key: 'mirror', label: 'Lecteur / Miroir', required: false}
  ];

  const STATUS_ICONS = {
    detecting: '…',
    downloading: '↓',
    done: '✓',
    skipped: '⏭',
    error: '✕',
    manual: '!',
    info: '•',
    warn: '!'
  };

  const els = {
    tabMedia: document.querySelector('#view-tabs [data-tab="media"]'),
    tabSeason: document.querySelector('#view-tabs [data-tab="season"]'),
    tabMediaCount: document.getElementById('tab-media-count'),
    tabSeasonDot: document.getElementById('tab-season-dot'),
    noTabNotice: document.getElementById('season-no-tab'),
    main: document.getElementById('season-main'),
    hostname: document.getElementById('sp-hostname'),
    captchaBadge: document.getElementById('sp-captcha-badge'),
    btnAutoDetect: document.getElementById('sp-autodetect'),
    btnResetProfile: document.getElementById('sp-reset-profile'),
    manualBanner: document.getElementById('season-manual-banner'),
    manualReason: document.getElementById('sp-manual-reason'),
    btnFocusTab: document.getElementById('sp-focus-tab'),
    btnManualResume: document.getElementById('sp-manual-resume'),
    btnManualSkip: document.getElementById('sp-manual-skip'),
    controlsDetails: document.getElementById('sp-controls-details'),
    controlsSummary: document.getElementById('sp-controls-summary'),
    btnIntroSeason: document.getElementById('intro-open-season'),
    controlsGrid: document.getElementById('sp-controls-grid'),
    seasonList: document.getElementById('sp-season-list'),
    btnSeasonCurrent: document.getElementById('sp-season-current'),
    btnSeasonAll: document.getElementById('sp-season-all'),
    btnSeasonNone: document.getElementById('sp-season-none'),
    seriesTitle: document.getElementById('sp-series-title'),
    filenameTemplate: document.getElementById('sp-filename-template'),
    startEp: document.getElementById('sp-start-ep'),
    endEp: document.getElementById('sp-end-ep'),
    concurrency: document.getElementById('sp-concurrency'),
    quality: document.getElementById('sp-quality'),
    filenamePreview: document.getElementById('sp-filename-preview'),
    subfolders: document.getElementById('sp-subfolders'),
    skipExisting: document.getElementById('sp-skip-existing'),
    closePopups: document.getElementById('sp-close-popups'),
    mirrorFallback: document.getElementById('sp-mirror-fallback'),
    cloudflareWaitSec: document.getElementById('sp-cloudflare-wait-sec'),
    timeoutSec: document.getElementById('sp-timeout-sec'),
    playRetries: document.getElementById('sp-play-retries'),
    delaySec: document.getElementById('sp-delay-sec'),
    maxEps: document.getElementById('sp-max-eps'),
    btnStart: document.getElementById('sp-start'),
    btnPause: document.getElementById('sp-pause'),
    btnSkip: document.getElementById('sp-skip'),
    btnStop: document.getElementById('sp-stop'),
    statusText: document.getElementById('sp-status-text'),
    globalLabel: document.getElementById('sp-global-label'),
    globalCounter: document.getElementById('sp-global-counter'),
    globalProgress: document.getElementById('sp-global-progress'),
    epLabel: document.getElementById('sp-ep-label'),
    epDetail: document.getElementById('sp-ep-detail'),
    epProgress: document.getElementById('sp-ep-progress'),
    activeDownloads: document.getElementById('sp-active-downloads'),
    log: document.getElementById('sp-log'),
    btnClearLog: document.getElementById('sp-clear-log')
  };

  let inspected = null;
  let inspectedOnce = false;
  let activePickerRole = null;
  let jobWindowId = null;
  let pendingPreset = null;
  const logRows = new Map();
  const activeRows = new Map(); // epId -> { row, nameEl, metaEl, barEl }
  let activeHeaderEl = null;

  const renderActiveDownloads = (items = [], limit = 5) => {
    if (!els.activeDownloads) {
      return;
    }
    if (!items.length) {
      activeRows.clear();
      activeHeaderEl = null;
      els.activeDownloads.textContent = '';
      els.activeDownloads.hidden = true;
      return;
    }
    els.activeDownloads.hidden = false;
    if (!activeHeaderEl) {
      activeHeaderEl = document.createElement('div');
      activeHeaderEl.className = 'sp-active-header';
      els.activeDownloads.prepend(activeHeaderEl);
    }
    activeHeaderEl.textContent = `Téléchargements actifs (${items.length}/${limit})`;

    const liveIds = new Set(items.map(it => it.id));
    for (const [id, entry] of activeRows.entries()) {
      if (!liveIds.has(id)) {
        entry.row.remove();
        activeRows.delete(id);
      }
    }

    for (const item of items) {
      let entry = activeRows.get(item.id);
      if (!entry) {
        const row = document.createElement('div');
        row.className = 'sp-active-item';

        const nameEl = document.createElement('span');
        nameEl.className = 'sp-active-name';

        const metaEl = document.createElement('span');
        metaEl.className = 'sp-active-meta';

        const barEl = document.createElement('progress');
        barEl.className = 'sp-active-bar';
        barEl.max = 100;
        barEl.value = 0;

        const cancelBtn = document.createElement('button');
        cancelBtn.type = 'button';
        cancelBtn.className = 'sp-active-cancel';
        cancelBtn.textContent = '✕';
        cancelBtn.title = 'Annuler ce téléchargement';
        cancelBtn.addEventListener('click', () => orchestrator.cancelDownload(item.id));

        row.appendChild(nameEl);
        row.appendChild(metaEl);
        row.appendChild(barEl);
        row.appendChild(cancelBtn);
        els.activeDownloads.appendChild(row);

        entry = {row, nameEl, metaEl, barEl};
        activeRows.set(item.id, entry);
      }
      entry.nameEl.textContent = item.muxed ? `${item.name} [V+A]` : item.name;
      entry.nameEl.title = item.name;
      entry.metaEl.textContent = item.detail || `${Math.round(item.percent || 0)}%`;
      entry.barEl.value = Math.max(0, Math.min(100, Number(item.percent) || 0));
    }
  };

  const stopBeforeUnload = e => {
    e.preventDefault();
    e.returnValue = 'Téléchargement de saison en cours...';
  };

  const setView = (view, persist = true) => {
    const isSeason = view === 'season';
    document.body.dataset.view = isSeason ? 'season' : 'media';
    els.tabMedia.setAttribute('aria-selected', String(!isSeason));
    els.tabSeason.setAttribute('aria-selected', String(isSeason));
    if (persist) {
      chrome.storage.local.set({'season-last-view': isSeason ? 'season' : 'media'});
    }
    if (isSeason && !inspectedOnce && tabId) {
      runInspect();
    }
  };

  els.tabMedia.addEventListener('click', () => setView('media'));
  els.tabSeason.addEventListener('click', () => setView('season'));
  els.btnIntroSeason?.addEventListener('click', () => setView('season'));

  // Sync detected media count badge on Media tab
  const syncMediaBadge = () => {
    const n = document.querySelectorAll('#hrefs .entry').length;
    els.tabMediaCount.textContent = String(n);
    els.tabMediaCount.hidden = n === 0;
  };
  const hrefsForm = document.getElementById('hrefs');
  if (hrefsForm) {
    new MutationObserver(syncMediaBadge).observe(hrefsForm, {childList: true});
    syncMediaBadge();
  }

  // Firefox OPFS subfolder support note
  if (typeof window.showSaveFilePicker === 'undefined') {
    els.subfolders.checked = false;
    els.subfolders.disabled = true;
    els.subfolders.closest('label').title = 'Sous-dossiers non supportés sur ce navigateur (OPFS)';
  }

  const updateFilenamePreview = () => {
    const format = document.getElementById('default-format')?.value || 'mkv';
    const selectedSeasonIdx = Number(els.seasonList.querySelector('input:checked')?.value ?? (inspected?.currentSeasonIndex || 0));
    const seasonObj = inspected?.seasons?.[selectedSeasonIdx];
    const seasonNum = SeasonUtils.extractNumber(seasonObj?.text, selectedSeasonIdx + 1);
    const epNum = Math.max(1, Number(els.startEp.value) || 1);
    const name = SeasonUtils.formatEpisodeFilename(els.filenameTemplate.value, {
      series: els.seriesTitle.value.trim() || inspected?.seriesTitle || 'Serie',
      seasonNum,
      episodeNum: epNum,
      seasonLabel: seasonObj?.text || `Saison ${seasonNum}`,
      episodeLabel: `Episode ${epNum}`,
      title: inspected?.title || 'Episode'
    });
    els.filenamePreview.textContent = `${name}.${format}`;
  };

  const renderControls = () => {
    els.controlsGrid.textContent = '';
    const selectors = inspected?.selectors || {};
    const foundCount = ROLES.filter(r => Boolean(selectors[r.key]?.selector)).length;
    const manualCount = ROLES.filter(r => selectors[r.key]?.source === 'manual').length;
    if (els.controlsSummary) {
      els.controlsSummary.textContent = manualCount > 0 ?
        `${foundCount}/${ROLES.length} (${manualCount} manuel)` :
        `${foundCount}/${ROLES.length} auto`;
      els.controlsSummary.className = manualCount > 0 ?
        'sp-pill sp-pill-manual' :
        (foundCount >= 2 ? 'sp-pill sp-pill-auto' : 'sp-pill sp-pill-warn');
    }
    if (els.controlsDetails && inspected && !selectors.season?.selector && !selectors.episode?.selector && !selectors.next?.selector) {
      els.controlsDetails.open = true;
    }

    for (const role of ROLES) {
      const desc = selectors[role.key];
      const row = document.createElement('div');
      row.className = 'sp-control-row';

      const labelWrap = document.createElement('div');
      labelWrap.className = 'sp-row-label';
      const nameSpan = document.createElement('span');
      nameSpan.textContent = role.label;
      labelWrap.appendChild(nameSpan);

      const pill = document.createElement('span');
      if (desc?.source === 'manual') {
        pill.className = 'sp-pill sp-pill-manual';
        pill.textContent = 'Manuel';
      }
      else if (desc?.selector) {
        pill.className = 'sp-pill sp-pill-auto';
        pill.textContent = 'Auto';
      }
      else {
        pill.className = 'sp-pill sp-pill-miss';
        pill.textContent = 'Non trouvé';
      }
      labelWrap.appendChild(pill);

      if (desc?.inIframe) {
        const ifPill = document.createElement('span');
        ifPill.className = 'sp-pill sp-pill-warn';
        ifPill.textContent = 'Iframe';
        labelWrap.appendChild(ifPill);
      }

      const meta = document.createElement('div');
      meta.className = 'sp-row-meta';
      meta.textContent = desc?.detail || desc?.selector || (role.required ? 'Recommandé : cliquez sur Choisir' : 'Optionnel');
      meta.title = desc?.selector || '';

      const actions = document.createElement('div');
      actions.className = 'sp-row-actions';

      const pickBtn = document.createElement('button');
      pickBtn.type = 'button';
      pickBtn.textContent = activePickerRole === role.key ? 'En cours…' : 'Choisir';
      pickBtn.title = `Cliquer sur "${role.label}" directement sur la page`;
      pickBtn.addEventListener('click', () => startPicker(role));

      const viewBtn = document.createElement('button');
      viewBtn.type = 'button';
      viewBtn.textContent = '👁';
      viewBtn.title = 'Mettre en surbrillance sur la page';
      viewBtn.disabled = !desc?.selector;
      viewBtn.addEventListener('click', async () => {
        if (!tabId || !desc?.selector) {
          return;
        }
        try {
          const tab = await chrome.tabs.get(tabId);
          await chrome.windows.update(tab.windowId, {focused: true});
          await chrome.tabs.update(tabId, {active: true});
        }
        catch (e) {}
        await orchestrator.highlightInTab(tabId, desc);
      });

      const clearBtn = document.createElement('button');
      clearBtn.type = 'button';
      clearBtn.textContent = '✕';
      clearBtn.title = 'Effacer la sélection manuelle';
      clearBtn.disabled = desc?.source !== 'manual';
      clearBtn.addEventListener('click', async () => {
        if (!inspected?.hostname) {
          return;
        }
        const profile = await orchestrator.loadProfile(inspected.hostname);
        if (profile.selectors) {
          delete profile.selectors[role.key];
          await orchestrator.saveProfile(inspected.hostname, {selectors: profile.selectors});
        }
        await runInspect();
      });

      actions.appendChild(pickBtn);
      actions.appendChild(viewBtn);
      actions.appendChild(clearBtn);

      row.appendChild(labelWrap);
      row.appendChild(meta);
      row.appendChild(actions);
      els.controlsGrid.appendChild(row);
    }
  };

  const renderSeasons = () => {
    els.seasonList.textContent = '';
    const seasons = inspected?.seasons || [];
    const currentIdx = inspected?.currentSeasonIndex || 0;

    if (seasons.length === 0) {
      const chip = document.createElement('label');
      chip.className = 'sp-season-chip';
      const cb = document.createElement('input');
      cb.type = 'checkbox';
      cb.value = '0';
      cb.checked = true;
      cb.dataset.hasControl = 'false';
      const span = document.createElement('span');
      span.textContent = 'Saison actuelle (aucun sélecteur)';
      chip.appendChild(cb);
      chip.appendChild(span);
      els.seasonList.appendChild(chip);
    }
    else {
      for (const s of seasons) {
        const chip = document.createElement('label');
        chip.className = 'sp-season-chip';
        const cb = document.createElement('input');
        cb.type = 'checkbox';
        cb.value = String(s.index);
        cb.checked = s.index === currentIdx;
        cb.dataset.hasControl = 'true';
        cb.addEventListener('change', updateFilenamePreview);
        const span = document.createElement('span');
        span.textContent = s.text || `Saison ${s.index + 1}`;
        chip.appendChild(cb);
        chip.appendChild(span);
        els.seasonList.appendChild(chip);
      }
    }
    updateFilenamePreview();
  };

  const upsertLogRow = (id, status, name, detail) => {
    let li = logRows.get(id);
    if (!li) {
      li = document.createElement('li');
      const icon = document.createElement('span');
      const title = document.createElement('span');
      const meta = document.createElement('span');
      meta.className = 'sp-log-detail';
      li.appendChild(icon);
      li.appendChild(title);
      li.appendChild(meta);
      logRows.set(id, li);
      els.log.prepend(li);
    }
    li.className = `status-${status}`;
    li.children[0].textContent = STATUS_ICONS[status] || '•';
    li.children[1].textContent = name;
    li.children[2].textContent = detail || '';
  };

  const setRunningUi = status => {
    const isRunning = status === 'running' || status === 'paused';
    els.btnStart.disabled = isRunning;
    els.btnPause.hidden = !isRunning;
    els.btnSkip.hidden = !isRunning;
    els.btnStop.hidden = !isRunning;
    els.tabSeasonDot.hidden = !isRunning;

    if (status === 'paused') {
      els.btnPause.textContent = 'Reprendre';
      els.statusText.textContent = 'En pause.';
      document.title = '[Pause] Téléchargement Saison';
    }
    else if (status === 'running') {
      els.btnPause.textContent = 'Pause';
      els.statusText.textContent = 'En cours...';
      addEventListener('beforeunload', stopBeforeUnload);
    }
    else {
      removeEventListener('beforeunload', stopBeforeUnload);
      els.manualBanner.hidden = true;
      renderActiveDownloads([], 0);
      if (status === 'done') {
        els.statusText.textContent = 'Terminé.';
        document.title = 'Téléchargement Saison terminé';
      }
      else if (status === 'stopped') {
        els.statusText.textContent = 'Arrêté.';
        document.title = 'Téléchargement Saison arrêté';
      }
      else if (status === 'error') {
        els.statusText.textContent = 'Erreur.';
      }
    }
  };

  const orchestrator = new SeasonOrchestrator(evt => {
    if (evt.type === 'state') {
      setRunningUi(evt.status);
      if (evt.error) {
        upsertLogRow(`err-${Date.now()}`, 'error', 'Erreur globale', evt.error);
      }
      if (evt.stats && (evt.status === 'done' || evt.status === 'stopped')) {
        upsertLogRow(
          `sum-${Date.now()}`,
          'info',
          `Résumé : ${evt.stats.completed} téléchargé(s), ${evt.stats.skipped} ignoré(s), ${evt.stats.failed} erreur(s)`,
          ''
        );
      }
    }
    else if (evt.type === 'status') {
      els.statusText.textContent = evt.text;
    }
    else if (evt.type === 'log') {
      upsertLogRow(`log-${Date.now()}-${Math.random()}`, evt.level || 'info', evt.text, '');
    }
    else if (evt.type === 'manual-required') {
      els.manualReason.textContent = evt.reason;
      els.manualBanner.hidden = false;
      els.statusText.textContent = 'En attente d’action manuelle...';
      document.title = '[Action requise] Téléchargement Saison';
    }
    else if (evt.type === 'manual-cleared') {
      els.manualBanner.hidden = true;
    }
    else if (evt.type === 'global-progress') {
      els.globalLabel.textContent = evt.label;
      els.globalCounter.textContent = evt.episodeTotal ?
        `Saison ${evt.seasonIndex}/${evt.seasonTotal} · Ep ${evt.episodeIndex}/${evt.episodeTotal}` :
        `Saison ${evt.seasonIndex}/${evt.seasonTotal} · Ep ${evt.episodeIndex}`;
      els.globalProgress.max = Math.max(1, evt.episodeTotal || 1);
      els.globalProgress.value = Math.min(els.globalProgress.max, evt.episodeIndex);
      document.title = `[S${evt.seasonIndex} E${evt.episodeIndex}] ${evt.label}`;
    }
    else if (evt.type === 'active-downloads') {
      renderActiveDownloads(evt.items || [], evt.limit || 5);
      if ((evt.items || []).length > 1) {
        document.title = `[${evt.items.length} actifs] DFWDownloader`;
      }
    }
    else if (evt.type === 'global-stats') {
      if (evt.stats) {
        els.statusText.textContent = `${evt.stats.completed} terminé(s) · ${evt.stats.skipped} ignoré(s) · ${evt.stats.failed} erreur(s)`;
      }
    }
    else if (evt.type === 'episode-update') {
      upsertLogRow(evt.id, evt.status, evt.name, evt.detail);
      if (evt.status === 'detecting' || evt.status === 'manual' || activeRows.size <= 1) {
        els.epLabel.textContent = evt.name;
        els.epDetail.textContent = evt.detail || '';
        if (typeof evt.percent === 'number') {
          els.epProgress.value = evt.percent;
        }
        else if (evt.status === 'detecting') {
          els.epProgress.value = 0;
        }
      }
    }
  });

  const runInspect = async () => {
    if (!tabId) {
      els.noTabNotice.hidden = false;
      els.main.hidden = true;
      return;
    }
    els.noTabNotice.hidden = true;
    els.main.hidden = false;
    inspectedOnce = true;
    els.btnAutoDetect.disabled = true;
    els.statusText.textContent = 'Analyse de la page...';
    try {
      inspected = await orchestrator.inspectTab(tabId);
      if (inspected.error) {
        els.statusText.textContent = inspected.error;
        return;
      }
      els.hostname.textContent = inspected.hostname || '-';
      els.captchaBadge.hidden = !inspected.captcha?.detected;
      if (inspected.captcha?.detected) {
        els.captchaBadge.title = inspected.captcha.reason;
      }
      if (!els.seriesTitle.value || els.seriesTitle.dataset.auto === 'true') {
        els.seriesTitle.value = inspected.seriesTitle || '';
        els.seriesTitle.dataset.auto = 'true';
      }
      if (inspected.savedProfile?.filenameTemplate &&
        inspected.savedProfile.filenameTemplate !== '{series} - S{S}E{E}' &&
        !els.filenameTemplate.dataset.dirty) {
        els.filenameTemplate.value = inspected.savedProfile.filenameTemplate;
      }
      if (typeof inspected.currentEpisodeIndex === 'number') {
        els.startEp.value = String(inspected.currentEpisodeIndex + 1);
      }
      renderControls();
      renderSeasons();
      if (pendingPreset) {
        applyPreset(pendingPreset);
        pendingPreset = null;
      }
      else {
        els.statusText.textContent = inspected.captcha?.detected ?
          'Anti-bot visible sur la page (à valider manuellement).' :
          'Prêt.';
      }
    }
    finally {
      els.btnAutoDetect.disabled = false;
    }
  };

  const applyPreset = preset => {
    if (!preset || typeof preset !== 'object') {
      return;
    }
    if (typeof preset.seriesTitle === 'string' && preset.seriesTitle.trim()) {
      els.seriesTitle.value = preset.seriesTitle.trim();
      els.seriesTitle.dataset.auto = 'false';
    }
    if (typeof preset.filenameTemplate === 'string' && preset.filenameTemplate.trim()) {
      els.filenameTemplate.value = preset.filenameTemplate.trim();
      els.filenameTemplate.dataset.dirty = 'true';
    }
    if (Number.isFinite(preset.startEpisode) && preset.startEpisode >= 1) {
      els.startEp.value = String(Math.floor(preset.startEpisode));
    }
    if (Number.isFinite(preset.endEpisode) && preset.endEpisode >= 0) {
      els.endEp.value = String(Math.floor(preset.endEpisode));
    }
    if (Number.isFinite(preset.maxEpisodes) && preset.maxEpisodes >= 0) {
      els.maxEps.value = String(Math.floor(preset.maxEpisodes));
    }
    if (Number.isFinite(preset.concurrency) && els.concurrency) {
      const clamped = Math.max(1, Math.min(8, Math.floor(preset.concurrency)));
      els.concurrency.value = String(clamped);
    }
    if (preset.quality === 'highest' || preset.quality === 'lowest') {
      els.quality.value = preset.quality;
    }
    if (typeof preset.useSubfolders === 'boolean' && !els.subfolders.disabled) {
      els.subfolders.checked = preset.useSubfolders;
    }
    if (typeof preset.skipExisting === 'boolean') {
      els.skipExisting.checked = preset.skipExisting;
    }
    if (typeof preset.closePopups === 'boolean') {
      els.closePopups.checked = preset.closePopups;
    }
    if (typeof preset.mirrorFallback === 'boolean') {
      els.mirrorFallback.checked = preset.mirrorFallback;
    }
    if (preset.seasons === 'all') {
      for (const cb of els.seasonList.querySelectorAll('input[type="checkbox"]')) {
        cb.checked = true;
      }
    }
    else if (Array.isArray(preset.seasons) && preset.seasons.length) {
      const wanted = new Set(preset.seasons.map(v => Number(v)));
      for (const cb of els.seasonList.querySelectorAll('input[type="checkbox"]')) {
        const idx = Number(cb.value);
        const seasonObj = inspected?.seasons?.[idx];
        const seasonNum = SeasonUtils.extractNumber(seasonObj?.text, idx + 1);
        cb.checked = wanted.has(idx) || wanted.has(seasonNum);
      }
    }
    updateFilenamePreview();
    els.statusText.textContent = 'Préréglages MCP appliqués — cliquez sur « Choisir dossier & Démarrer ».';
  };

  const stopPickerAllFrames = async () => {
    if (!tabId) {
      return;
    }
    try {
      await chrome.scripting.executeScript({
        target: {tabId, allFrames: true},
        func: () => window.__dfwSeasonPicker?.stop?.()
      });
    }
    catch (e) {}
  };

  const startPicker = async role => {
    if (!tabId) {
      return;
    }
    activePickerRole = role.key;
    renderControls();

    try {
      const win = await chrome.windows.getCurrent();
      jobWindowId = win.id;
      await chrome.scripting.executeScript({
        target: {tabId, allFrames: true},
        files: ['/data/job/season/page-agent.js', '/data/job/season/picker.js']
      });
      await chrome.scripting.executeScript({
        target: {tabId, allFrames: true},
        func: payload => window.__dfwSeasonPicker?.start?.(payload),
        args: [{role: role.key, roleLabel: role.label}]
      });
      const tab = await chrome.tabs.get(tabId);
      await chrome.windows.update(tab.windowId, {focused: true});
      await chrome.tabs.update(tabId, {active: true});
      els.statusText.textContent = `Cliquez sur « ${role.label} » dans l'onglet...`;
    }
    catch (e) {
      activePickerRole = null;
      renderControls();
      els.statusText.textContent = 'Impossible d’injecter le picker : ' + (e?.message || e);
    }
  };

  chrome.runtime.onMessage.addListener((msg, sender) => {
    if (!msg || sender.tab?.id !== tabId) {
      return;
    }
    if (msg.method === 'season-picker-result' && msg.role && msg.descriptor) {
      activePickerRole = null;
      stopPickerAllFrames();
      (async () => {
        if (inspected?.hostname) {
          const profile = await orchestrator.loadProfile(inspected.hostname);
          const selectors = {...(profile.selectors || {}), [msg.role]: msg.descriptor};
          await orchestrator.saveProfile(inspected.hostname, {selectors});
        }
        if (jobWindowId != null) {
          chrome.windows.update(jobWindowId, {focused: true}).catch(() => {});
        }
        await runInspect();
      })();
    }
    else if (msg.method === 'season-picker-cancel') {
      activePickerRole = null;
      stopPickerAllFrames();
      renderControls();
      els.statusText.textContent = 'Sélection annulée.';
      if (jobWindowId != null) {
        chrome.windows.update(jobWindowId, {focused: true}).catch(() => {});
      }
    }
  });

  // Event bindings
  els.btnAutoDetect.addEventListener('click', runInspect);
  els.btnResetProfile.addEventListener('click', async () => {
    if (!inspected?.hostname) {
      return;
    }
    await orchestrator.resetProfile(inspected.hostname);
    els.seriesTitle.dataset.auto = 'true';
    delete els.filenameTemplate.dataset.dirty;
    await runInspect();
  });

  els.btnSeasonCurrent.addEventListener('click', () => {
    const cur = String(inspected?.currentSeasonIndex || 0);
    for (const cb of els.seasonList.querySelectorAll('input[type="checkbox"]')) {
      cb.checked = cb.value === cur;
    }
    updateFilenamePreview();
  });
  els.btnSeasonAll.addEventListener('click', () => {
    for (const cb of els.seasonList.querySelectorAll('input[type="checkbox"]')) {
      cb.checked = true;
    }
    updateFilenamePreview();
  });
  els.btnSeasonNone.addEventListener('click', () => {
    for (const cb of els.seasonList.querySelectorAll('input[type="checkbox"]')) {
      cb.checked = false;
    }
    updateFilenamePreview();
  });

  els.seriesTitle.addEventListener('input', () => {
    els.seriesTitle.dataset.auto = 'false';
    updateFilenamePreview();
  });
  els.filenameTemplate.addEventListener('input', () => {
    els.filenameTemplate.dataset.dirty = 'true';
    updateFilenamePreview();
  });
  els.startEp.addEventListener('input', updateFilenamePreview);
  document.getElementById('default-format')?.addEventListener('change', updateFilenamePreview);

  els.btnFocusTab.addEventListener('click', async () => {
    if (!tabId) {
      return;
    }
    try {
      const tab = await chrome.tabs.get(tabId);
      await chrome.windows.update(tab.windowId, {focused: true});
      await chrome.tabs.update(tabId, {active: true});
    }
    catch (e) {}
  });
  els.btnManualResume.addEventListener('click', () => orchestrator.resume());
  els.btnManualSkip.addEventListener('click', () => orchestrator.skipCurrentEpisode());
  els.btnPause.addEventListener('click', () => {
    if (orchestrator.paused) {
      orchestrator.resume();
    }
    else {
      orchestrator.pause();
    }
  });
  els.btnSkip.addEventListener('click', () => orchestrator.skipCurrentEpisode());
  els.btnStop.addEventListener('click', () => orchestrator.stop());
  els.btnClearLog.addEventListener('click', () => {
    logRows.clear();
    els.log.textContent = '';
  });

  els.btnStart.addEventListener('click', async () => {
    if (!tabId) {
      els.statusText.textContent = 'Aucun onglet source associé.';
      return;
    }
    const checked = [...els.seasonList.querySelectorAll('input[type="checkbox"]:checked')];
    if (checked.length === 0) {
      els.statusText.textContent = 'Sélectionnez au moins une saison.';
      return;
    }

    // Must call showDirectoryPicker synchronously inside the click gesture
    let dirHandle = null;
    try {
      dirHandle = await window.showDirectoryPicker({mode: 'readwrite'});
    }
    catch (e) {
      els.statusText.textContent = 'Sélection du dossier annulée.';
      return;
    }

    const selectedSeasons = checked.map(cb => {
      const idx = Number(cb.value);
      const found = inspected?.seasons?.find(s => s.index === idx);
      return {
        index: idx,
        text: found?.text || `Saison ${idx + 1}`,
        hasControl: cb.dataset.hasControl === 'true'
      };
    }).sort((a, b) => a.index - b.index);

    const seriesTitle = els.seriesTitle.value.trim() || inspected?.seriesTitle || 'Serie';
    const filenameTemplate = els.filenameTemplate.value.trim() || SeasonUtils.DEFAULT_FILENAME_TEMPLATE || '{series.dot}.s{s}.e{e}';

    if (inspected?.hostname) {
      await orchestrator.saveProfile(inspected.hostname, {
        seriesTitle,
        filenameTemplate
      });
    }

    const startEpisodeIndex = Math.max(0, (Number(els.startEp.value) || 1) - 1);
    const endRaw = Number(els.endEp.value) || 0;
    const endEpisodeIndex = endRaw > 0 ? Math.max(startEpisodeIndex, endRaw - 1) : null;

    orchestrator.start({
      tabId,
      dirHandle,
      selectedSeasons,
      startEpisodeIndex,
      endEpisodeIndex,
      maxEpisodes: Math.max(0, Number(els.maxEps.value) || 0),
      seriesTitle,
      filenameTemplate,
      useSubfolders: els.subfolders.checked,
      skipExisting: els.skipExisting.checked,
      quality: els.quality.value,
      closePopups: els.closePopups.checked,
      mirrorFallback: els.mirrorFallback.checked,
      cloudflareWaitSec: Math.max(5, Number(els.cloudflareWaitSec?.value) || 15),
      playRetries: Math.max(1, Number(els.playRetries.value) || 6),
      streamTimeoutSec: Math.max(5, Number(els.timeoutSec.value) || 30),
      delayBetweenEpisodesSec: Math.max(0, Number(els.delaySec.value) || 0),
      concurrency: Math.max(1, Math.min(8, Math.floor(Number(els.concurrency?.value) || 5))),
      selectors: inspected?.selectors || {}
    });
  });

  // Restore saved global UI prefs
  chrome.storage.local.get({
    'season-quality': 'highest',
    'season-subfolders': true,
    'season-skip-existing': true,
    'season-concurrency': 5,
    'season-last-view': 'media'
  }).then(prefs => {
    els.quality.value = prefs['season-quality'];
    if (els.concurrency) {
      els.concurrency.value = String(Math.max(1, Math.min(8, Math.floor(Number(prefs['season-concurrency']) || 5))));
    }
    if (!els.subfolders.disabled) {
      els.subfolders.checked = prefs['season-subfolders'];
    }
    els.skipExisting.checked = prefs['season-skip-existing'];
    if (args.get('view') !== 'season' && prefs['season-last-view'] === 'season') {
      setView('season', false);
    }
  });
  els.quality.addEventListener('change', () => chrome.storage.local.set({'season-quality': els.quality.value}));
  els.concurrency?.addEventListener('change', () => {
    const val = Math.max(1, Math.min(8, Math.floor(Number(els.concurrency.value) || 5)));
    els.concurrency.value = String(val);
    chrome.storage.local.set({'season-concurrency': val});
  });
  els.subfolders.addEventListener('change', () => chrome.storage.local.set({'season-subfolders': els.subfolders.checked}));
  els.skipExisting.addEventListener('change', () => chrome.storage.local.set({'season-skip-existing': els.skipExisting.checked}));

  // Auto-open Season tab when requested via ?view=season (and load optional MCP preset)
  if (args.get('view') === 'season') {
    if (args.get('preset') === 'true' && tabId) {
      chrome.runtime.sendMessage({
        method: 'get-season-preset',
        tabId
      }, preset => {
        if (chrome.runtime.lastError) {
          setView('season');
          return;
        }
        pendingPreset = preset || null;
        if (inspected && pendingPreset) {
          applyPreset(pendingPreset);
          pendingPreset = null;
        }
        setView('season');
      });
    }
    else {
      setView('season');
    }
  }
}
