// main.js — screen transitions, app state, and UI wiring for InkOut.
// pdfRenderer.js/redactionTool.js/exporter.js/textSearch.js do the actual
// PDF work; this file just orchestrates them and owns the DOM.

(function () {

  /* ==========================================================================
     ThemeManager — light / dark mode with localStorage + system pref
     ========================================================================== */
  const ThemeManager = (function () {
    const KEY  = 'inkout-theme';
    const html = document.documentElement;
    const btn  = document.getElementById('btn-theme');

    function _set(theme) {
      html.setAttribute('data-theme', theme);
      localStorage.setItem(KEY, theme);
    }

    function init() {
      const stored = localStorage.getItem(KEY);
      const system = window.matchMedia('(prefers-color-scheme: dark)').matches;
      if (!stored) _set(system ? 'dark' : 'light');
      if (btn) btn.addEventListener('click', () =>
        _set(html.getAttribute('data-theme') === 'dark' ? 'light' : 'dark')
      );
      window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', (e) => {
        if (!localStorage.getItem(KEY)) _set(e.matches ? 'dark' : 'light');
      });
    }

    return { init };
  })();

  /** "1234567" -> "1.2 MB". Binary (1024-based), matches OS file browsers. */
  function formatBytes(bytes) {
    if (bytes < 1024) return `${bytes}\u00a0B`;
    const units = ['KB', 'MB', 'GB'];
    let n = bytes / 1024, i = 0;
    while (n >= 1024 && i < units.length - 1) { n /= 1024; i++; }
    return `${n < 10 ? n.toFixed(1) : Math.round(n)}\u00a0${units[i]}`;
  }

  /* ==========================================================================
     Toast — bottom-right notification stack
     ========================================================================== */
  const Toast = (function () {
    const container = document.getElementById('toast-container');

    // Escapes user-influenced text (e.g. file names, pdf.js error messages)
    // before it's placed via innerHTML, so a crafted file name like
    // "<img src=x onerror=...>.pdf" can't execute script in the page.
    function _escapeHtml(str) {
      return String(str)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
    }

    function show(message, type, duration) {
      type     = type     ?? 'info';
      duration = duration ?? (type === 'error' ? 5000 : 3200);

      const el = document.createElement('div');
      el.className = `toast toast--${type}`;
      el.setAttribute('role', 'status');
      el.innerHTML = `
        <span class="toast-dot" aria-hidden="true"></span>
        <span class="toast-message">${_escapeHtml(message)}</span>
        <button class="toast-close" aria-label="Dismiss">\u00d7</button>
        ${duration > 0 ? '<div class="toast-progress"></div>' : ''}
      `;
      container.appendChild(el);

      function dismiss() {
        if (!el.parentNode) return;
        el.classList.remove('is-visible');
        setTimeout(() => { if (el.parentNode) el.remove(); }, 350);
      }

      el.querySelector('.toast-close').addEventListener('click', dismiss);

      requestAnimationFrame(() => {
        el.classList.add('is-visible');
        if (duration > 0) {
          const bar = el.querySelector('.toast-progress');
          if (bar) {
            bar.style.width = '100%';
            bar.style.transition = 'none';
            requestAnimationFrame(() => {
              bar.style.transition = `width ${duration}ms linear`;
              bar.style.width = '0%';
            });
          }
          setTimeout(dismiss, duration);
        }
      });

      return dismiss;
    }

    return {
      show,
      success: (msg, dur) => show(msg, 'success', dur),
      error:   (msg, dur) => show(msg, 'error',   dur),
      info:    (msg, dur) => show(msg, 'info',     dur),
    };
  })();

  /* ==========================================================================
     Modal — promise-based confirmation dialog
     ========================================================================== */
  const Modal = (function () {
    let _idSeq = 0;

    function show({ title, body, actions }) {
      return new Promise((resolve) => {
        const titleId = `modal-title-${++_idSeq}`;
        const bodyId  = `modal-body-${_idSeq}`;
        const triggerEl = document.activeElement; // to restore focus on close

        const overlay = document.createElement('div');
        overlay.className = 'modal-overlay';
        overlay.setAttribute('role', 'dialog');
        overlay.setAttribute('aria-modal', 'true');
        overlay.setAttribute('aria-labelledby', titleId);
        overlay.setAttribute('aria-describedby', bodyId);
        overlay.innerHTML = `
          <div class="modal-card">
            <h3 class="modal-title" id="${titleId}">${title}</h3>
            <p class="modal-body" id="${bodyId}">${body}</p>
            <div class="modal-actions">
              ${actions.map((a, i) =>
                `<button class="tool-btn ${a.variant ? 'tool-btn--' + a.variant : ''}"
                         data-idx="${i}">${a.label}</button>`
              ).join('')}
            </div>
          </div>
        `;
        document.body.appendChild(overlay);

        function close(value) {
          overlay.classList.remove('is-visible');
          const cleanup = () => { if (overlay.parentNode) overlay.remove(); };
          overlay.addEventListener('transitionend', cleanup, { once: true });
          setTimeout(cleanup, 500);
          document.removeEventListener('keydown', onKey);
          // restore focus to whatever opened the modal
          if (triggerEl && typeof triggerEl.focus === 'function') triggerEl.focus();
          resolve(value);
        }

        requestAnimationFrame(() => requestAnimationFrame(() =>
          overlay.classList.add('is-visible')
        ));

        overlay.querySelectorAll('[data-idx]').forEach((btn) =>
          btn.addEventListener('click', () =>
            close(actions[parseInt(btn.dataset.idx, 10)].value)
          )
        );
        overlay.addEventListener('click', (e) => { if (e.target === overlay) close(null); });

        function onKey(e) {
          if (e.key === 'Escape') { e.preventDefault(); close(null); return; }

          // Tab focus trap: a modal dialog must not let Tab/Shift+Tab
          // escape into the page behind it. The only focusable elements
          // in this modal are its action buttons, so cycle within them.
          if (e.key === 'Tab') {
            const focusable = [...overlay.querySelectorAll('[data-idx]')];
            if (!focusable.length) return;
            const first = focusable[0];
            const last  = focusable[focusable.length - 1];
            if (e.shiftKey && document.activeElement === first) {
              e.preventDefault(); last.focus();
            } else if (!e.shiftKey && document.activeElement === last) {
              e.preventDefault(); first.focus();
            }
          }
        }
        document.addEventListener('keydown', onKey);

        requestAnimationFrame(() => {
          const first = overlay.querySelector('[data-idx]');
          if (first) first.focus();
        });
      });
    }

    return { show };
  })();

  /* ==========================================================================
     RecentActivity — history of past redactions, metadata only. Never the
     file, never its content, never redaction positions. See privacy.html.
     ========================================================================== */
  const RecentActivity = (function () {
    const KEY         = 'inkout-recent-activity';
    const MAX_ENTRIES = 10;
    const panel    = document.getElementById('recent-panel');
    const listEl   = document.getElementById('recent-list');
    const btnClear = document.getElementById('btn-recent-clear');

    function _load() {
      try {
        const raw = localStorage.getItem(KEY);
        const parsed = raw ? JSON.parse(raw) : [];
        return Array.isArray(parsed) ? parsed : [];
      } catch (e) {
        return []; // corrupt/blocked storage — fail quiet, feature is non-critical
      }
    }

    function _save(entries) {
      try { localStorage.setItem(KEY, JSON.stringify(entries)); }
      catch (e) { /* storage full/unavailable — non-critical, ignore */ }
    }

    function _relTime(ts) {
      const s = Math.round((Date.now() - ts) / 1000);
      if (s < 60) return 'just now';
      const m = Math.round(s / 60);
      if (m < 60) return `${m}\u00a0min ago`;
      const h = Math.round(m / 60);
      if (h < 24) return `${h}\u00a0hr${h === 1 ? '' : 's'} ago`;
      const d = Math.round(h / 24);
      if (d < 30) return `${d}\u00a0day${d === 1 ? '' : 's'} ago`;
      return new Date(ts).toLocaleDateString();
    }

    function render() {
      const entries = _load();
      if (!entries.length) { panel.classList.add('hidden'); return; }
      panel.classList.remove('hidden');
      listEl.innerHTML = '';

      for (const e of entries) {
        const li = document.createElement('li');
        li.className = 'recent-item';

        const nameEl = document.createElement('span');
        nameEl.className = 'recent-item-name';
        nameEl.textContent = e.fileName || 'Untitled.pdf';

        const bits = [];
        if (typeof e.numPages === 'number') bits.push(`${e.numPages}\u00a0page${e.numPages === 1 ? '' : 's'}`);
        if (typeof e.fileSize === 'number') bits.push(formatBytes(e.fileSize));
        if (typeof e.redactionCount === 'number') bits.push(`${e.redactionCount}\u00a0redaction${e.redactionCount === 1 ? '' : 's'}`);
        if (typeof e.at === 'number') bits.push(_relTime(e.at));

        const metaEl = document.createElement('span');
        metaEl.className = 'recent-item-meta';
        metaEl.textContent = bits.join(' \u00b7 ');

        li.appendChild(nameEl);
        li.appendChild(metaEl);
        listEl.appendChild(li);
      }
    }

    /** Record one completed export. Only ever stores metadata (see header). */
    function record({ fileName, fileSize, numPages, redactionCount }) {
      const entries = _load();
      entries.unshift({ fileName, fileSize, numPages, redactionCount, at: Date.now() });
      _save(entries.slice(0, MAX_ENTRIES));
      render();
    }

    btnClear.addEventListener('click', async () => {
      const ok = await Modal.show({
        title: 'Clear recent activity?',
        body: 'This only clears the list of file names and stats shown here \u2014 it never touches an actual file, since none is ever stored.',
        actions: [
          { label: 'Clear', variant: 'warn', value: true },
          { label: 'Cancel', value: false },
        ],
      });
      if (ok) { _save([]); render(); }
    });

    return { record, render };
  })();

  /* ==========================================================================
     App state
     ========================================================================== */
  const appState = {
    fileName:      null,
    pdfDocument:   null,
    numPages:      0,
    currentPage:   1,
    // HiDPI: cap at 3× to avoid enormous canvas buffers on 4K displays
    renderScale:   Math.min(window.devicePixelRatio || 1, 3),
    pageCanvases:  new Map(),   // pageNum → full-res HTMLCanvasElement
    thumbCanvases: new Map(),   // pageNum → thumbnail HTMLCanvasElement
    redactions:    new Map(),   // pageNum → Array<Box>
    rotations:     new Map(),   // pageNum → extra rotation 0|90|180|270
    zoomLevel:     100,
    hasUnexportedChanges: false, // drives the beforeunload warning below
  };

  /* ==========================================================================
     ZoomManager — CSS-only zoom; no canvas re-render on zoom change
     ========================================================================== */
  const ZoomManager = (function () {
    const STEPS = [50, 75, 100, 125, 150, 200];

    // Apply the current zoom level to the canvases by setting CSS width/height.
    // getBoundingClientRect() in redactionTool._toCanvas() auto-adjusts, so
    // hit-detection needs zero changes.
    function _apply() {
      const pdfCanvas = document.getElementById('pdf-canvas');
      const overlay   = document.getElementById('overlay-canvas');
      if (!pdfCanvas || !pdfCanvas.width || !pdfCanvas.height) return;

      const z  = appState.zoomLevel;
      const rs = appState.renderScale;
      const dW = Math.round((pdfCanvas.width  / rs) * z / 100);
      const dH = Math.round((pdfCanvas.height / rs) * z / 100);

      pdfCanvas.style.width  = dW + 'px';
      pdfCanvas.style.height = dH + 'px';
      if (overlay) {
        overlay.style.width  = dW + 'px';
        overlay.style.height = dH + 'px';
      }

      const lbl = document.getElementById('zoom-label');
      if (lbl) lbl.textContent = z + '%';

      const btnIn  = document.getElementById('btn-zoom-in');
      const btnOut = document.getElementById('btn-zoom-out');
      if (btnIn)  btnIn.disabled  = z >= STEPS[STEPS.length - 1];
      if (btnOut) btnOut.disabled = z <= STEPS[0];
    }

    function set(z) {
      appState.zoomLevel = Math.max(25, Math.min(400, z));
      _apply();
    }

    function zoomIn() {
      const next = STEPS.find(s => s > appState.zoomLevel);
      if (next !== undefined) set(next);
    }

    function zoomOut() {
      const prev = [...STEPS].reverse().find(s => s < appState.zoomLevel);
      if (prev !== undefined) set(prev);
    }

    // Fit: choose zoom so canvas natural width fills the scroll area width.
    function fit() {
      const scroll    = document.getElementById('canvas-scroll');
      const pdfCanvas = document.getElementById('pdf-canvas');
      if (!scroll || !pdfCanvas || !pdfCanvas.width) { set(100); return; }

      const stagePad  = 32;    // 2 × 16px canvas-stage padding
      const availW    = scroll.clientWidth  - stagePad;
      const naturalW  = pdfCanvas.width / appState.renderScale;
      const z = Math.max(25, Math.min(400, Math.round((availW / naturalW) * 100)));
      set(z);
    }

    function init() {
      const bi = document.getElementById('btn-zoom-in');
      const bo = document.getElementById('btn-zoom-out');
      const bf = document.getElementById('btn-zoom-fit');
      if (bi) bi.addEventListener('click', zoomIn);
      if (bo) bo.addEventListener('click', zoomOut);
      if (bf) bf.addEventListener('click', fit);
    }

    return { init, set, zoomIn, zoomOut, fit, apply: _apply };
  })();

  /* ==========================================================================
     ThumbManager — lazy thumbnail strip (IntersectionObserver)
     ========================================================================== */
  const ThumbManager = (function () {
    let _items    = new Map(); // pageNum → { el, canvas, badge }
    let _observer = null;

    function _buildDOM(numPages) {
      const strip = document.getElementById('thumb-strip');
      strip.innerHTML = '';
      _items.clear();
      appState.thumbCanvases.clear();

      for (let p = 1; p <= numPages; p++) {
        const item = document.createElement('div');
        item.className = 'thumb-item';
        item.dataset.page = String(p);
        item.setAttribute('role', 'listitem');
        item.setAttribute('tabindex', '0');
        item.setAttribute('aria-label', `Go to page ${p}`);

        const wrap   = document.createElement('div');
        wrap.className = 'thumb-canvas-wrap';

        const canvas = document.createElement('canvas');
        canvas.className = 'thumb-canvas';

        const badge = document.createElement('span');
        badge.className = 'thumb-badge';

        const num = document.createElement('span');
        num.className = 'thumb-num';
        num.textContent = String(p);

        wrap.appendChild(canvas);
        wrap.appendChild(badge);
        item.appendChild(wrap);
        item.appendChild(num);
        strip.appendChild(item);

        _items.set(p, { el: item, canvas, badge });

        const go = () => navigateToPage(p);
        item.addEventListener('click', go);
        item.addEventListener('keydown', (e) => {
          if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); go(); }
        });
      }
    }

    async function _renderThumb(pageNum) {
      if (!appState.pdfDocument) return;
      // Render at ~quarter size; still HiDPI for crispness
      const thumbScale = Math.max(0.2, 0.25 * appState.renderScale);
      try {
        const base = await pdfRenderer.renderPage(
          appState.pdfDocument, pageNum, thumbScale,
          appState.rotations.get(pageNum) ?? 0
        );
        appState.thumbCanvases.set(pageNum, base);

        const entry = _items.get(pageNum);
        if (!entry) return;
        const { canvas } = entry;
        canvas.width  = base.width;
        canvas.height = base.height;
        canvas.getContext('2d').drawImage(base, 0, 0);
      } catch (err) {
        console.warn(`Thumbnail render failed for page ${pageNum}:`, err);
      }
    }

    function init(numPages) {
      if (_observer) _observer.disconnect();
      _buildDOM(numPages);

      const strip = document.getElementById('thumb-strip');
      _observer = new IntersectionObserver(
        (entries) => {
          entries.forEach((entry) => {
            if (!entry.isIntersecting) return;
            // The observed element is the .thumb-canvas inside .thumb-item[data-page]
            const item = entry.target.closest('[data-page]');
            const p    = parseInt(item?.dataset.page ?? '0', 10);
            if (p > 0 && !appState.thumbCanvases.has(p)) {
              _renderThumb(p);
            }
            _observer.unobserve(entry.target);
          });
        },
        { root: strip, rootMargin: '120px', threshold: 0 }
      );

      _items.forEach(({ canvas }) => _observer.observe(canvas));
    }

    function setActive(pageNum) {
      _items.forEach(({ el }, p) => el.classList.toggle('is-active', p === pageNum));
      const item = _items.get(pageNum);
      if (item) item.el.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    }

    function updateBadge(pageNum, count) {
      const item = _items.get(pageNum);
      if (!item) return;
      item.badge.textContent = count > 0 ? String(count) : '';
      item.badge.classList.toggle('is-visible', count > 0);
    }

    async function refreshPage(pageNum) {
      appState.thumbCanvases.delete(pageNum);
      await _renderThumb(pageNum);
    }

    return { init, setActive, updateBadge, refreshPage };
  })();

  /* ==========================================================================
     SearchManager — text search, pattern detection (email/phone/Aadhaar),
     and bulk "redact all matches". Uses textSearch.js for the actual
     pdf.js extraction/matching; this is just the panel UI + wiring into
     redactionTool's bulk API.
     ========================================================================== */
  const SearchManager = (function () {
    const panel        = document.getElementById('search-panel');
    const btnOpenEl     = document.getElementById('btn-search');
    const btnClose      = document.getElementById('btn-search-close');
    const form          = document.getElementById('search-form');
    const input         = document.getElementById('search-input');
    const regexToggle   = document.getElementById('search-regex-toggle');
    const patternChips  = document.querySelectorAll('.pattern-chip');
    const statusEl      = document.getElementById('search-status');
    const resultsEl     = document.getElementById('search-results');
    const selectAllEl   = document.getElementById('search-select-all');
    const btnRedact     = document.getElementById('btn-redact-matches');

    let _groups  = []; // [{ page, matches: [{text, box}], checked }]
    let _running = false;

    function open() {
      if (!appState.pdfDocument) { Toast.info('Load a PDF first'); return; }
      panel.classList.remove('hidden');
      input.focus();
    }
    function close() {
      panel.classList.add('hidden');
      btnOpenEl.focus(); // restore focus rather than dropping it to <body>
    }
    function toggle() { panel.classList.contains('hidden') ? open() : close(); }

    // Keeps the visual "is-active" state and the aria-pressed attribute in
    // sync in one place — screen readers announce a toggle button's pressed
    // state via aria-pressed, not via a CSS class they can't see.
    function _setActiveChip(activeChip) {
      patternChips.forEach((c) => {
        const isActive = c === activeChip;
        c.classList.toggle('is-active', isActive);
        c.setAttribute('aria-pressed', String(isActive));
      });
    }

    function reset() {
      _groups = [];
      resultsEl.innerHTML = '';
      statusEl.textContent = '';
      input.value = '';
      _setActiveChip(null);
      btnRedact.disabled = true;
      selectAllEl.checked = false;
    }

    function _updateRedactButton() {
      const checked = _groups.filter((g) => g.checked);
      const n = checked.reduce((s, g) => s + g.matches.length, 0);
      btnRedact.disabled  = checked.length === 0;
      btnRedact.textContent = checked.length
        ? `Redact ${n}\u00a0match${n === 1 ? '' : 'es'} \u2192`
        : 'Redact selected \u2192';
    }

    function _updateSelectAllState() {
      selectAllEl.checked = _groups.length > 0 && _groups.every((g) => g.checked);
    }

    function _renderResults() {
      resultsEl.innerHTML = '';
      if (!_groups.length) { _updateRedactButton(); return; }

      for (const g of _groups) {
        const row = document.createElement('div');
        row.className = 'search-result-group';

        const header = document.createElement('label');
        header.className = 'search-result-header';

        const matchWord = `match${g.matches.length === 1 ? '' : 'es'}`;

        const cb = document.createElement('input');
        cb.type = 'checkbox';
        cb.checked = g.checked;
        cb.setAttribute('aria-label', `Include page ${g.page} (${g.matches.length} ${matchWord}) in redaction`);
        cb.addEventListener('change', () => {
          g.checked = cb.checked;
          _updateRedactButton();
          _updateSelectAllState();
        });
        header.appendChild(cb);

        const label = document.createElement('span');
        label.textContent = `Page\u00a0${g.page} \u2014 ${g.matches.length}\u00a0${matchWord}`;
        header.appendChild(label);
        row.appendChild(header);

        // A real <button>, not a click handler on a plain <div> — reachable
        // by Tab, activatable with Enter/Space, and announced correctly by
        // screen readers. Nesting it alongside (not inside) the checkbox's
        // <label> avoids the nested-interactive-control problem a single
        // "whole row is clickable" div would create.
        const shown = g.matches.slice(0, 3).map((m) => m.text).join(',  ');
        const previewText = shown + (g.matches.length > 3 ? ',  \u2026' : '');
        const preview = document.createElement('button');
        preview.type = 'button';
        preview.className = 'search-result-preview';
        preview.textContent = previewText;
        preview.setAttribute('aria-label', `Go to page ${g.page}: ${previewText}`);
        preview.addEventListener('click', () => navigateToPage(g.page));
        row.appendChild(preview);

        resultsEl.appendChild(row);
      }
      _updateRedactButton();
      _updateSelectAllState();
    }

    selectAllEl.addEventListener('change', () => {
      _groups.forEach((g) => { g.checked = selectAllEl.checked; });
      _renderResults();
    });

    async function _runSearch(opts, noneLabel) {
      if (!appState.pdfDocument || _running) return;
      _running = true;
      resultsEl.innerHTML = '';
      btnRedact.disabled = true;
      statusEl.textContent = 'Searching\u2026';

      try {
        const { matches, error } = await textSearch.searchDocument(
          appState, opts,
          (cur, tot) => { statusEl.textContent = `Searching\u2026 page ${cur}\u00a0/\u00a0${tot}`; }
        );

        if (error) { statusEl.textContent = error; _groups = []; _renderResults(); return; }

        const byPage = new Map();
        for (const m of matches) {
          if (!byPage.has(m.page)) byPage.set(m.page, []);
          byPage.get(m.page).push(m);
        }
        _groups = [...byPage.entries()]
          .sort((a, b) => a[0] - b[0])
          .map(([page, ms]) => ({ page, matches: ms, checked: true }));

        const total = matches.length;
        statusEl.textContent = total
          ? `Found ${total}\u00a0match${total === 1 ? '' : 'es'} on ${_groups.length}\u00a0page${_groups.length === 1 ? '' : 's'}`
          : `No ${noneLabel || 'matches'} found.`;
        _renderResults();
      } catch (err) {
        console.error('Search failed:', err);
        statusEl.textContent = 'Search failed \u2014 see browser console for details.';
      } finally {
        _running = false;
      }
    }

    patternChips.forEach((chip) => {
      chip.setAttribute('aria-pressed', 'false');
      chip.addEventListener('click', () => {
        _setActiveChip(chip);
        input.value = '';
        const key   = chip.dataset.pattern;
        const label = textSearch.PATTERNS[key]?.label ?? key;
        _runSearch({ patternKey: key }, label.toLowerCase() + ' matches');
      });
    });

    form.addEventListener('submit', (e) => {
      e.preventDefault();
      _setActiveChip(null);
      const q = input.value.trim();
      if (!q) { Toast.info('Type something to search for'); return; }
      _runSearch({ query: q, isRegex: regexToggle.checked }, 'matches');
    });

    // On the panel itself, not just the input, so Escape works from any
    // control inside it (checkboxes, regex toggle, etc), not just the text box
    panel.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') { e.preventDefault(); close(); }
    });

    btnRedact.addEventListener('click', async () => {
      const checked = _groups.filter((g) => g.checked);
      if (!checked.length) return;
      const total = checked.reduce((s, g) => s + g.matches.length, 0);

      const ok = await Modal.show({
        title: `Redact ${total}\u00a0match${total === 1 ? '' : 'es'}?`,
        body: `This adds a redaction box over every selected match across ${checked.length}\u00a0page${checked.length === 1 ? '' : 's'}. You can undo the whole thing as one action with\u00a0Z.`,
        actions: [
          { label: `Redact ${total}`, variant: 'accent', value: true },
          { label: 'Cancel', value: false },
        ],
      });
      if (!ok) return;

      const pageBoxMap = new Map();
      for (const g of checked) {
        pageBoxMap.set(g.page, g.matches.map((m) => ({ ...m.box })));
      }
      const added = redactionTool.addMatchBoxes(pageBoxMap);

      Toast.success(`Redacted ${added}\u00a0match${added === 1 ? '' : 'es'} across ${checked.length}\u00a0page${checked.length === 1 ? '' : 's'}`);
      close();
    });

    btnOpenEl.addEventListener('click', toggle);
    btnClose.addEventListener('click', close);

    return { open, close, toggle, reset };
  })();

  /* ==========================================================================
     Screen management — with enter animation
     ========================================================================== */
  const screens = {
    upload: document.getElementById('screen-upload'),
    editor: document.getElementById('screen-editor'),
    export: document.getElementById('screen-export'),
  };

  function showScreen(name) {
    Object.entries(screens).forEach(([key, el]) => {
      if (key === name) {
        el.classList.remove('hidden');
        el.classList.remove('is-entering');
        void el.offsetWidth;
        el.classList.add('is-entering');
      } else {
        el.classList.add('hidden');
      }
    });
    // Drives the editor-fills-viewport layout (see css/style.css). Using a
    // JS-toggled class instead of the CSS :has() selector keeps this
    // working on older browsers that predate :has() support (Firefox <121,
    // Safari <15.4) without changing anything visually.
    document.body.classList.toggle('is-editor-screen', name === 'editor');
  }

  /* ==========================================================================
     Upload screen
     ========================================================================== */
  const dropzone    = document.getElementById('dropzone');
  const fileInput   = document.getElementById('file-input');
  const uploadError = document.getElementById('upload-error');
  const _dzIcon     = dropzone.querySelector('.dropzone-icon');
  const _dzText     = dropzone.querySelector('.dropzone-text');
  const _dzSub      = dropzone.querySelector('.dropzone-sub');

  function showUploadError(msg) {
    uploadError.textContent = msg;
    uploadError.classList.remove('hidden');
  }
  function clearUploadError() {
    uploadError.classList.add('hidden');
    uploadError.textContent = '';
  }
  function setDropzoneLoading(on) {
    dropzone.classList.toggle('is-loading', on);
    if (_dzIcon) _dzIcon.style.display = on ? 'none' : '';
    _dzText.textContent = on ? 'Loading PDF\u2026' : 'Drop a PDF here, or click to choose one';
    _dzSub.textContent  = on
      ? 'Please wait \u2014 this stays on your device'
      : 'Stays on this device. Nothing is uploaded.';
  }

  dropzone.addEventListener('click', () => fileInput.click());
  dropzone.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); fileInput.click(); }
  });

  // Block browser's default drag-to-open-file behaviour
  document.addEventListener('dragover', (e) => e.preventDefault());
  document.addEventListener('drop',     (e) => e.preventDefault());

  let _dragCounter = 0;
  dropzone.addEventListener('dragenter', (e) => {
    e.preventDefault(); e.stopPropagation();
    if (++_dragCounter === 1) dropzone.classList.add('is-over');
  });
  dropzone.addEventListener('dragleave', (e) => {
    e.preventDefault(); e.stopPropagation();
    if (--_dragCounter <= 0) { _dragCounter = 0; dropzone.classList.remove('is-over'); }
  });
  dropzone.addEventListener('dragover', (e) => e.preventDefault());
  dropzone.addEventListener('drop', (e) => {
    e.preventDefault(); e.stopPropagation();
    _dragCounter = 0;
    dropzone.classList.remove('is-over');
    if (e.dataTransfer.files.length) handleFile(e.dataTransfer.files[0]);
  });

  fileInput.addEventListener('change', () => {
    if (fileInput.files.length) handleFile(fileInput.files[0]);
    fileInput.value = '';
  });

  function _hasRedactions() {
    for (const boxes of appState.redactions.values()) {
      if (boxes.length > 0) return true;
    }
    return false;
  }

  const fileInfoBar   = document.getElementById('toolbar-fileinfo');
  const fileInfoName  = document.getElementById('fileinfo-name');
  const fileInfoSize  = document.getElementById('fileinfo-size');
  const fileInfoPages = document.getElementById('fileinfo-pages');

  /** Populate the toolbar's file-info strip (name · size · page count). */
  function updateFileInfo() {
    if (!appState.fileName) { fileInfoBar.setAttribute('aria-hidden', 'true'); return; }
    fileInfoName.textContent  = appState.fileName;
    fileInfoName.title        = appState.fileName; // full name on hover if truncated
    fileInfoSize.textContent  = formatBytes(appState.fileSize ?? 0);
    fileInfoPages.textContent = `${appState.numPages}\u00a0page${appState.numPages === 1 ? '' : 's'}`;
    fileInfoBar.removeAttribute('aria-hidden');
  }

  async function handleFile(file) {
    clearUploadError();

    if (file.type !== 'application/pdf') {
      showUploadError('That doesn\u2019t look like a PDF. Choose a .pdf file.');
      return;
    }

    if (appState.pdfDocument && _hasRedactions()) {
      const ok = await Modal.show({
        title: 'Discard current work?',
        body: 'You have unsaved redactions. Loading a new file will discard them permanently.',
        actions: [
          { label: 'Discard \u0026 continue', variant: 'warn', value: true },
          { label: 'Cancel', value: false },
        ],
      });
      if (!ok) return;
    }

    setDropzoneLoading(true);
    const loadStart = performance.now();
    try {
      const arrayBuffer = await file.arrayBuffer();
      const pdfDoc      = await pdfRenderer.loadFile(arrayBuffer);

      appState.fileName    = file.name;
      appState.fileSize    = file.size;
      appState.pdfDocument = pdfDoc;
      appState.numPages    = pdfDoc.numPages;
      appState.currentPage = 1;
      appState.pageCanvases.clear();
      appState.thumbCanvases.clear();
      appState.redactions.clear();
      appState.rotations.clear();
      appState.hasUnexportedChanges = false;
      textSearch.invalidateAll();
      SearchManager.reset();
      _firstRender = true;

      setDropzoneLoading(false);
      showScreen('editor');

      // Build thumbnail strip, then render the first page
      ThumbManager.init(pdfDoc.numPages);
      await renderCurrentPage();

      updateFileInfo();
      const loadMs = Math.round(performance.now() - loadStart);
      Toast.success(`Loaded ${pdfDoc.numPages} page${pdfDoc.numPages === 1 ? '' : 's'} in ${loadMs}\u00a0ms`, 2400);
    } catch (err) {
      console.error('Failed to load PDF:', err);
      setDropzoneLoading(false);
      if (err.name === 'PasswordException')
        showUploadError('This PDF is password-protected. Remove the password and try again.');
      else if (err.name === 'InvalidPDFException')
        showUploadError('That file isn\u2019t a valid PDF.');
      else {
        const d = err?.message ? ` (${err.message})` : '';
        showUploadError(`Couldn\u2019t open that file \u2014 it may be corrupted.${d}`);
      }
    }
  }

  /* ==========================================================================
     Editor — rendering
     ========================================================================== */
  const pdfCanvas      = document.getElementById('pdf-canvas');
  const canvasFrame    = document.getElementById('canvas-frame');
  const pageInput      = document.getElementById('page-input');
  const totalPageNumEl = document.getElementById('total-page-num');
  const btnPrevPage    = document.getElementById('btn-prev-page');
  const btnNextPage    = document.getElementById('btn-next-page');

  let _firstRender = true;

  async function renderCurrentPage() {
    const pageNum = appState.currentPage;
    canvasFrame.classList.add('is-loading');

    let base = appState.pageCanvases.get(pageNum);
    if (!base) {
      base = await pdfRenderer.renderPage(
        appState.pdfDocument, pageNum, appState.renderScale,
        appState.rotations.get(pageNum) ?? 0
      );
      appState.pageCanvases.set(pageNum, base);
    }

    pdfCanvas.width  = base.width;
    pdfCanvas.height = base.height;
    pdfCanvas.getContext('2d').drawImage(base, 0, 0);

    const overlay  = document.getElementById('overlay-canvas');
    overlay.width  = base.width;
    overlay.height = base.height;
    redactionTool.redrawOverlay(pageNum);

    canvasFrame.classList.remove('is-loading');
    updatePageIndicator();

    // First load: fit the canvas to the available scroll-area width.
    // Subsequent navigations: preserve the user's chosen zoom level.
    if (_firstRender) {
      _firstRender = false;
      // Two rAF ticks ensure the scroll area has its final CSS layout size
      requestAnimationFrame(() => requestAnimationFrame(() => ZoomManager.fit()));
    } else {
      ZoomManager.apply();
    }

    ThumbManager.setActive(pageNum);
  }

  function updatePageIndicator() {
    pageInput.value            = appState.currentPage;
    pageInput.max              = appState.numPages;
    totalPageNumEl.textContent = appState.numPages;
    btnPrevPage.disabled       = appState.currentPage <= 1;
    btnNextPage.disabled       = appState.currentPage >= appState.numPages;
  }

  /* ==========================================================================
     Navigation — single entry point used by thumbnails, pager, and arrows
     ========================================================================== */
  async function navigateToPage(pageNum) {
    const clamped = Math.max(1, Math.min(pageNum, appState.numPages));
    if (clamped === appState.currentPage && appState.pageCanvases.has(clamped)) return;
    appState.currentPage = clamped;
    await renderCurrentPage();
  }

  pageInput.addEventListener('change', async () => {
    const val = parseInt(pageInput.value, 10);
    if (!isNaN(val)) await navigateToPage(val);
    pageInput.value = appState.currentPage;
  });
  pageInput.addEventListener('blur', () => { pageInput.value = appState.currentPage; });

  btnPrevPage.addEventListener('click', () => navigateToPage(appState.currentPage - 1));
  btnNextPage.addEventListener('click', () => navigateToPage(appState.currentPage + 1));

  /* ==========================================================================
     Selection / status bar (driven by redactionTool.onChange callback)
     ========================================================================== */
  const selectionBar   = document.getElementById('selection-bar');
  const selectionLabel = document.getElementById('selection-label');
  const redactionCount = document.getElementById('redaction-count');

  let _selectedIdx = -1;

  function onRedactionStateChange({ count, selectedIdx, affectedPages }) {
    _selectedIdx = selectedIdx;

    if (redactionCount) {
      redactionCount.textContent = count === 0
        ? ''
        : `${count}\u202fredaction${count === 1 ? '' : 's'}`;
    }
    if (selectionBar && selectionLabel) {
      if (selectedIdx >= 0) {
        selectionLabel.textContent = `Redaction\u00a0#${selectedIdx + 1}\u00a0selected`;
        selectionBar.classList.remove('hidden');
      } else {
        selectionBar.classList.add('hidden');
      }
    }

    // Update thumbnail badges for every page this change actually touched
    // — not just the currently-open page. A bulk "redact all matches" or a
    // global undo/redo can affect pages you're not looking at right now.
    const pages = affectedPages ?? [appState.currentPage];
    for (const p of pages) {
      const c = (appState.redactions.get(p) ?? []).length;
      ThumbManager.updateBadge(p, c);
    }

    appState.hasUnexportedChanges = _hasRedactions();
  }

  /* ==========================================================================
     Export with progress bar
     ========================================================================== */
  const btnExport           = document.getElementById('btn-export');
  const downloadLink        = document.getElementById('download-link');
  const progressWrap        = document.getElementById('export-progress');
  const progressFill        = document.getElementById('export-progress-fill');
  const exportStatsEl       = document.getElementById('export-stats');
  const exportFilenameInput = document.getElementById('export-filename');

  /** Strip path separators and filesystem-unsafe characters from a
   *  user-typed filename; falls back to "redacted" if nothing usable
   *  is left, so the download link's filename is never blank/invalid. */
  function _sanitizeFilename(name) {
    const cleaned = name.replace(/[\/\\:*?"<>|]/g, '').replace(/\s+/g, ' ').trim();
    return cleaned || 'redacted';
  }

  // Renaming is purely cosmetic — it only ever updates the <a download>
  // attribute against the already-built Blob URL. It never re-runs the
  // export or touches the PDF itself, so it's instant either way.
  exportFilenameInput.addEventListener('input', () => {
    downloadLink.download = _sanitizeFilename(exportFilenameInput.value) + '.pdf';
  });

  btnExport.addEventListener('click', async () => {
    const orig = btnExport.textContent.trim();
    btnExport.textContent = 'Exporting\u2026';
    btnExport.disabled    = true;
    progressWrap.classList.add('is-active');
    progressFill.style.width = '2%';

    const exportStart = performance.now();
    try {
      const url = await exporter.exportPDF(appState, (cur, tot) => {
        btnExport.textContent    = `Exporting\u2026 ${cur}\u202f/\u202f${tot}`;
        progressFill.style.width = `${Math.round((cur / tot) * 100)}%`;
      });

      progressFill.style.width = '100%';
      const exportMs = Math.round(performance.now() - exportStart);

      const baseName = appState.fileName
        ? appState.fileName.replace(/\.pdf$/i, '') + '_redacted'
        : 'redacted';
      const name = baseName + '.pdf';
      downloadLink.href     = url;
      downloadLink.download = name;
      exportFilenameInput.value = baseName;

      let totalRedactions = 0;
      for (const boxes of appState.redactions.values()) totalRedactions += boxes.length;

      exportStatsEl.textContent =
        `${appState.numPages}\u00a0page${appState.numPages === 1 ? '' : 's'} \u00b7 ` +
        `${totalRedactions}\u00a0redaction${totalRedactions === 1 ? '' : 's'} \u00b7 ` +
        `exported in ${exportMs}\u00a0ms`;

      RecentActivity.record({
        fileName:       appState.fileName,
        fileSize:       appState.fileSize,
        numPages:       appState.numPages,
        redactionCount: totalRedactions,
      });
      appState.hasUnexportedChanges = false;

      setTimeout(() => {
        showScreen('export');
        Toast.success(`${name} is ready to download`);
      }, 350);
    } catch (err) {
      console.error('Export failed:', err);
      Toast.error('Export failed \u2014 check the browser console for details.');
    } finally {
      btnExport.textContent = orig;
      btnExport.disabled    = false;
      setTimeout(() => {
        progressWrap.classList.remove('is-active');
        progressFill.style.width = '0%';
      }, 500);
    }
  });

  document.getElementById('btn-back-to-editor').addEventListener('click', () => showScreen('editor'));
  document.getElementById('btn-back-upload').addEventListener('click',    () => showScreen('upload'));

  /* ==========================================================================
     Rotation — +90° per click, guards redactions with a Modal
     ========================================================================== */
  async function rotatePage() {
    const page  = appState.currentPage;
    const count = (appState.redactions.get(page) ?? []).length;

    if (count > 0) {
      const ok = await Modal.show({
        title: 'Clear redactions on this page?',
        body: `Rotating changes the coordinate system, so the ${count} existing redaction${count !== 1 ? 's' : ''} on page\u00a0${page} would be misaligned and will be removed.`,
        actions: [
          { label: 'Rotate \u0026 clear', variant: 'warn', value: true },
          { label: 'Cancel', value: false },
        ],
      });
      if (!ok) return;
      appState.redactions.set(page, []);
    }

    const cur = appState.rotations.get(page) ?? 0;
    appState.rotations.set(page, (cur + 90) % 360);
    appState.pageCanvases.delete(page);    // invalidate cached render
    textSearch.invalidatePage(page);       // text positions depend on rotation too
    await renderCurrentPage();
    ThumbManager.refreshPage(page);
    Toast.info(`Page\u00a0${page} rotated ${((cur + 90) % 360)}\u00b0`);
  }

  document.getElementById('btn-rotate').addEventListener('click', rotatePage);

  /* ==========================================================================
     Fullscreen
     ========================================================================== */
  function toggleFullscreen() {
    const el = document.getElementById('screen-editor');
    if (!document.fullscreenElement) {
      el.requestFullscreen().catch(() =>
        Toast.info('Fullscreen not available in this browser')
      );
    } else {
      document.exitFullscreen();
    }
  }

  document.addEventListener('fullscreenchange', () => {
    const isFS = !!document.fullscreenElement;
    const btn  = document.getElementById('btn-fullscreen');
    if (btn) {
      // ⛶ = enter fullscreen glyph (U+26F6);  ⊠ = exit (U+22A0)
      btn.textContent = isFS ? '\u22a0' : '\u26f6';
      btn.setAttribute('title',       isFS ? 'Exit fullscreen (F)' : 'Enter fullscreen (F)');
      btn.setAttribute('aria-label',  isFS ? 'Exit fullscreen'     : 'Enter fullscreen');
    }
    // After the fullscreen reflow, recalculate fit zoom
    setTimeout(() => ZoomManager.fit(), 60);
  });

  document.getElementById('btn-fullscreen').addEventListener('click', toggleFullscreen);

  /* ==========================================================================
     Draw mode (pencil) — mobile scroll/draw toggle

     Like the pencil in Google Drive's PDF viewer: when off, finger drags
     scroll the document; when on, they draw redaction boxes (scrolling is
     locked). A mouse/pen always draws, so this only changes touch behaviour.
     Defaults off on touch devices (so the PDF scrolls first) and on
     everywhere else.
     ========================================================================== */
  const DrawMode = (function () {
    const btn = document.getElementById('btn-draw-mode');
    // Coarse pointer with no hover ≈ phone/tablet. Start in scroll mode there.
    const isTouchFirst =
      window.matchMedia && window.matchMedia('(pointer: coarse)').matches;
    let _on = !isTouchFirst;

    function apply() {
      redactionTool.setDrawEnabled(_on);
      document.body.classList.toggle('is-draw-mode', _on);
      if (btn) {
        btn.classList.toggle('is-active', _on);
        btn.setAttribute('aria-pressed', String(_on));
        btn.setAttribute(
          'title',
          _on ? 'Draw mode on — drag to redact. Tap to allow scrolling.'
              : 'Draw mode off — drag to scroll. Tap to redact by drawing.'
        );
      }
    }

    function toggle() {
      _on = !_on;
      apply();
      Toast.info(_on ? 'Draw mode on — drag to redact' : 'Draw mode off — drag to scroll');
    }

    if (btn) btn.addEventListener('click', toggle);
    apply();
    return { toggle, isOn: () => _on };
  })();

  /* ==========================================================================
     Edit toolbar buttons
     ========================================================================== */
  document.getElementById('btn-undo').addEventListener('click', () => {
    if (!redactionTool.undo()) Toast.info('Nothing to undo');
  });
  document.getElementById('btn-redo').addEventListener('click', () => {
    if (!redactionTool.redo()) Toast.info('Nothing to redo');
  });
  document.getElementById('btn-clear').addEventListener('click', async () => {
    const page  = appState.currentPage;
    const count = (appState.redactions.get(page) ?? []).length;
    if (count === 0) { Toast.info('Nothing to clear on this page'); return; }
    if (count >= 3) {
      const ok = await Modal.show({
        title: 'Clear all redactions?',
        body: `Remove all ${count} redaction${count !== 1 ? 's' : ''} on page\u00a0${page}? You can undo with Z.`,
        actions: [
          { label: `Clear ${count}`, variant: 'warn', value: true },
          { label: 'Cancel', value: false },
        ],
      });
      if (!ok) return;
    }
    redactionTool.clearPage(page);
  });

  document.getElementById('btn-delete-selected').addEventListener('click', () =>
    redactionTool.deleteSelected()
  );

  /* ==========================================================================
     Keyboard shortcuts — editor screen only
     ========================================================================== */
  const NUDGE      = 2;
  const NUDGE_FAST = 20;

  document.addEventListener('keydown', (e) => {
    if (screens.editor.classList.contains('hidden')) return;
    if (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA') return;

    const hasSel = _selectedIdx >= 0;
    const isMod  = e.metaKey || e.ctrlKey;
    const step   = e.shiftKey ? NUDGE_FAST : NUDGE;

    switch (e.key) {

      // Undo (Z) / Redo (⇧Z) — pass through to browser when modifier held
      case 'z': case 'Z':
        if (isMod) break;
        e.preventDefault();
        if (e.shiftKey) { if (!redactionTool.redo()) Toast.info('Nothing to redo'); }
        else            { if (!redactionTool.undo()) Toast.info('Nothing to undo'); }
        break;

      // Redo (Ctrl/Cmd+Y)
      case 'y': case 'Y':
        if (isMod) { e.preventDefault(); if (!redactionTool.redo()) Toast.info('Nothing to redo'); }
        break;

      // Clear page — pass through when modifier held (e.g. Cmd+C = copy)
      case 'c': case 'C':
        if (isMod) break;
        e.preventDefault();
        redactionTool.clearPage(appState.currentPage);
        break;

      // Delete selected
      case 'Delete': case 'Backspace':
        if (hasSel) { e.preventDefault(); redactionTool.deleteSelected(); }
        break;

      // Deselect
      case 'Escape':
        e.preventDefault();
        redactionTool.deselect();
        break;

      // Zoom in/out
      case '+': case '=':
        if (!isMod) { e.preventDefault(); ZoomManager.zoomIn(); }
        break;

      case '-': case '_':
        if (!isMod) { e.preventDefault(); ZoomManager.zoomOut(); }
        break;

      case '0':
        if (!isMod) { e.preventDefault(); ZoomManager.fit(); }
        break;

      // Fullscreen
      case 'f': case 'F':
        if (!isMod) { e.preventDefault(); toggleFullscreen(); }
        break;

      // Rotate
      case 'r': case 'R':
        if (!isMod) { e.preventDefault(); rotatePage(); }
        break;

      // Search & detect panel
      case 's': case 'S':
        if (!isMod) { e.preventDefault(); SearchManager.toggle(); }
        break;

      // Arrow keys: nudge selected box or navigate pages
      case 'ArrowLeft':
        e.preventDefault();
        if (hasSel) redactionTool.nudge(-step, 0);
        else navigateToPage(appState.currentPage - 1);
        break;

      case 'ArrowRight':
        e.preventDefault();
        if (hasSel) redactionTool.nudge(step, 0);
        else navigateToPage(appState.currentPage + 1);
        break;

      case 'ArrowUp':
        e.preventDefault();
        if (hasSel) redactionTool.nudge(0, -step);
        break;

      case 'ArrowDown':
        e.preventDefault();
        if (hasSel) redactionTool.nudge(0, step);
        break;
    }
  });

  /* ==========================================================================
     Init
     ========================================================================== */
  ThemeManager.init();
  ZoomManager.init();
  RecentActivity.render();
  redactionTool.init(
    appState,
    document.getElementById('overlay-canvas'),
    onRedactionStateChange
  );
  window.appState = appState;
  showScreen('upload');

  // Warn on close if there's unexported work, but never persist the PDF or
  // redactions themselves — that would leave a sensitive document sitting
  // on disk indefinitely, which defeats the whole point of this app.
  window.addEventListener('beforeunload', (e) => {
    if (appState.pdfDocument && appState.hasUnexportedChanges) {
      e.preventDefault();
      e.returnValue = ''; // required by Chrome to show the native confirmation
    }
  });

})();