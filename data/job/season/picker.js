/**
    Season Pilot - Cross-frame interactive Element Picker (Shadow DOM)
    Trusted Types safe: no innerHTML usage.
    License: MIT
*/

(() => {
  if (window.__dfwSeasonPicker) {
    return;
  }

  let active = null;

  const snapTargetForRole = (raw, role) => {
    if (!raw || raw.nodeType !== 1) {
      return null;
    }
    if (role === 'season' || role === 'episode') {
      const sel = raw.closest('select');
      if (sel) {
        return sel;
      }
      return raw.closest('a, button, li') || raw;
    }
    if (role === 'next' || role === 'go') {
      let cur = raw;
      let depth = 0;
      while (cur && cur.nodeType === 1 && depth < 5) {
        if (cur.matches('a, button, input[type="submit"], input[type="button"], [role="button"], [onclick]')) {
          return cur;
        }
        cur = cur.parentElement;
        depth += 1;
      }
      return raw;
    }
    if (role === 'mirror') {
      const sel = raw.closest('select');
      if (sel) {
        return sel;
      }
      return raw.closest('div[onclick], li[onclick], .lien-bis, li, button, a') || raw;
    }
    return raw;
  };

  const stop = () => {
    if (!active) {
      return;
    }
    const {host, handlers} = active;
    window.removeEventListener('mousemove', handlers.move, true);
    window.removeEventListener('pointerdown', handlers.block, true);
    window.removeEventListener('mousedown', handlers.block, true);
    window.removeEventListener('mouseup', handlers.block, true);
    window.removeEventListener('click', handlers.click, true);
    window.removeEventListener('keydown', handlers.keydown, true);
    host.remove();
    active = null;
  };

  const start = ({role, roleLabel}) => {
    stop();

    const agent = window.__dfwSeasonAgent;
    const host = document.createElement('div');
    host.style.cssText = 'all:initial;position:fixed;inset:0;pointer-events:none;z-index:2147483647;';
    const shadow = host.attachShadow({mode: 'open'});

    const box = document.createElement('div');
    box.style.cssText = [
      'position:fixed',
      'left:0',
      'top:0',
      'width:0',
      'height:0',
      'border:2px solid #38bdf8',
      'background:rgba(56,189,248,0.18)',
      'border-radius:6px',
      'pointer-events:none',
      'box-sizing:border-box',
      'display:none',
      'box-shadow:0 0 0 1px rgba(11,13,17,0.85), 0 0 16px rgba(56,189,248,0.35)'
    ].join(';');

    const tip = document.createElement('div');
    tip.style.cssText = [
      'position:fixed',
      'left:0',
      'top:0',
      'background:#0b0d11',
      'color:#f1f5f9',
      'font:12px/1.3 ui-monospace,SFMono-Regular,Menlo,Consolas,monospace',
      'padding:4px 8px',
      'border-radius:6px',
      'border:1px solid rgba(56,189,248,0.35)',
      'pointer-events:none',
      'white-space:nowrap',
      'max-width:340px',
      'overflow:hidden',
      'text-overflow:ellipsis',
      'display:none',
      'box-shadow:0 4px 12px rgba(0,0,0,0.35)'
    ].join(';');

    shadow.appendChild(box);
    shadow.appendChild(tip);

    let banner = null;
    if (window === window.top) {
      banner = document.createElement('div');
      banner.style.cssText = [
        'position:fixed',
        'top:14px',
        'left:50%',
        'transform:translateX(-50%)',
        'background:#0b0d11',
        'color:#f1f5f9',
        'font:600 13px/1.3 system-ui,-apple-system,sans-serif',
        'padding:9px 14px',
        'border-radius:999px',
        'display:flex',
        'align-items:center',
        'gap:10px',
        'pointer-events:auto',
        'box-shadow:0 12px 32px rgba(0,0,0,0.5)',
        'border:1px solid rgba(56,189,248,0.45)'
      ].join(';');

      const label = document.createElement('span');
      label.textContent = `Sélectionnez : ${roleLabel || role} — Cliquez sur l'élément (Échap pour annuler)`;

      const cancelBtn = document.createElement('button');
      cancelBtn.type = 'button';
      cancelBtn.textContent = 'Annuler';
      cancelBtn.style.cssText = [
        'background:#f43f5e',
        'color:#fff',
        'border:none',
        'border-radius:999px',
        'padding:4px 10px',
        'font:600 12px system-ui,sans-serif',
        'cursor:pointer'
      ].join(';');
      cancelBtn.addEventListener('click', e => {
        e.preventDefault();
        e.stopPropagation();
        stop();
        chrome.runtime.sendMessage({method: 'season-picker-cancel'}).catch(() => {});
      });

      banner.appendChild(label);
      banner.appendChild(cancelBtn);
      shadow.appendChild(banner);
    }

    document.documentElement.appendChild(host);

    const isInsideBanner = target => banner && (target === host || banner.contains(target));

    const describeEl = el => {
      const tag = el.tagName.toLowerCase();
      const id = el.id ? `#${el.id}` : '';
      const cls = el.classList?.length ? '.' + [...el.classList].slice(0, 2).join('.') : '';
      const txt = agent?.safeText ? agent.safeText(el, 28) : (el.textContent || '').trim().slice(0, 28);
      return `<${tag}${id}${cls}>${txt ? ` "${txt}"` : ''}`;
    };

    const handlers = {
      move(e) {
        const raw = document.elementFromPoint(e.clientX, e.clientY);
        if (!raw || isInsideBanner(raw)) {
          box.style.display = 'none';
          tip.style.display = 'none';
          return;
        }
        const el = snapTargetForRole(raw, role);
        if (!el) {
          return;
        }
        const rect = el.getBoundingClientRect();
        box.style.display = 'block';
        box.style.left = `${rect.left}px`;
        box.style.top = `${rect.top}px`;
        box.style.width = `${rect.width}px`;
        box.style.height = `${rect.height}px`;

        tip.style.display = 'block';
        tip.textContent = describeEl(el);
        const tipTop = rect.top > 28 ? rect.top - 26 : Math.min(window.innerHeight - 26, rect.bottom + 6);
        tip.style.left = `${Math.max(4, Math.min(window.innerWidth - 260, rect.left))}px`;
        tip.style.top = `${Math.max(4, tipTop)}px`;
      },

      block(e) {
        if (isInsideBanner(e.target)) {
          return;
        }
        e.preventDefault();
        e.stopPropagation();
        e.stopImmediatePropagation();
      },

      click(e) {
        if (isInsideBanner(e.target)) {
          return;
        }
        e.preventDefault();
        e.stopPropagation();
        e.stopImmediatePropagation();

        const raw = document.elementFromPoint(e.clientX, e.clientY) || e.target;
        const el = snapTargetForRole(raw, role);
        if (!el) {
          return;
        }

        const isTop = window === window.top;
        let descriptor = {
          selector: agent?.buildResilientSelector ? agent.buildResilientSelector(el) : el.tagName.toLowerCase(),
          mode: 'button',
          source: 'manual',
          inIframe: !isTop,
          frameHostname: location.hostname,
          frameUrl: location.href,
          detail: describeEl(el)
        };

        if (role === 'season' || role === 'episode') {
          if (el.tagName === 'SELECT') {
            descriptor.mode = 'select';
            descriptor.detail = `${el.options.length} option(s) (${descriptor.selector})`;
          }
          else {
            descriptor.mode = 'list';
            descriptor.selector = agent?.buildGroupSelector ? agent.buildGroupSelector(el) : descriptor.selector;
            descriptor.detail = `Liste (${descriptor.selector})`;
          }
        }
        else if (role === 'mirror') {
          if (el.tagName === 'SELECT') {
            descriptor.mode = 'select';
            const selectedOpt = el.options[el.selectedIndex];
            descriptor.preferredText = agent?.normalizeHostKey ? agent.normalizeHostKey(selectedOpt) : '';
          }
          else {
            descriptor.mode = 'list';
            descriptor.selector = agent?.buildGroupSelector ? agent.buildGroupSelector(el) : descriptor.selector;
            descriptor.preferredText = agent?.normalizeHostKey ? agent.normalizeHostKey(el) : '';
          }
          descriptor.detail = descriptor.preferredText ? `Préféré : ${descriptor.preferredText}` : descriptor.selector;
        }
        else if (role === 'play') {
          descriptor.relX = Math.max(0.01, Math.min(0.99, e.clientX / Math.max(1, window.innerWidth)));
          descriptor.relY = Math.max(0.01, Math.min(0.99, e.clientY / Math.max(1, window.innerHeight)));
          descriptor.detail = isTop ? descriptor.selector : `Iframe (${location.hostname})`;
        }

        stop();
        chrome.runtime.sendMessage({
          method: 'season-picker-result',
          role,
          descriptor
        }).catch(() => {});
      },

      keydown(e) {
        if (e.key === 'Escape') {
          e.preventDefault();
          e.stopPropagation();
          stop();
          chrome.runtime.sendMessage({method: 'season-picker-cancel'}).catch(() => {});
        }
      }
    };

    window.addEventListener('mousemove', handlers.move, true);
    window.addEventListener('pointerdown', handlers.block, true);
    window.addEventListener('mousedown', handlers.block, true);
    window.addEventListener('mouseup', handlers.block, true);
    window.addEventListener('click', handlers.click, true);
    window.addEventListener('keydown', handlers.keydown, true);

    active = {host, handlers};
  };

  window.__dfwSeasonPicker = {start, stop};
})();
