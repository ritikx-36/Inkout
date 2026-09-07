// redactionTool.js — Phase 2: full selection/move/resize editor with undo/redo.
// State machine: idle → drawing | moving | resizing; selected sub-state.
// History is owned here — appState no longer carries a history array.

window.redactionTool = (function () {

  // -------------------------------------------------------------------------
  // Module state
  // -------------------------------------------------------------------------

  let _state    = null;  // appState reference
  let _canvas   = null;  // overlay HTMLCanvasElement
  let _onChange = null;  // callback({ count, selectedIdx }) → main.js

  // Interaction mode
  // 'idle'     — hover detection only, nothing selected
  // 'selected' — a box is selected, no drag in progress
  // 'drawing'  — pointer down on empty canvas, creating new box
  // 'moving'   — dragging a selected box
  // 'resizing' — dragging a resize handle
  let _mode = 'idle';

  let _selectedIdx  = -1;   // index in current page's box array; -1 = none
  let _hoveredIdx   = -1;   // hover highlight (idle/selected modes)
  let _activeHandle = null; // 'nw'|'n'|'ne'|'e'|'se'|'s'|'sw'|'w'
  let _touchMode    = false; // true when last pointer was touch (expands hit area)

  // Draw-mode gate (mobile). When false, touch drags fall through to the
  // browser so the PDF scrolls/pans — like the pencil toggle in Google Drive.
  // Mouse/pen always draw regardless, so desktop behaviour is unchanged.
  let _drawEnabled  = true;

  // Drag origin — snapshot of the start point + original box at drag start
  let _dragOrigin = null; // { pt: {x,y}, box: {x,y,width,height} }

  // Drawing new box
  let _drawStart = null; // {x, y} in canvas coords

  // Undo / redo — snapshot model
  // Each entry: { page: number, before: Box[], after: Box[] }
  let _undoStack = [];
  let _redoStack = [];

  const HANDLE_SIZE = 14;  // canvas px (displays as 7px at 2× scale)
  const MIN_BOX     =  8;  // minimum box dimension to prevent inversion
  const MIN_DRAW    =  4;  // minimum drag to commit a new box

  // -------------------------------------------------------------------------
  // Internal helpers
  // -------------------------------------------------------------------------

  function _boxes(pageNum) {
    if (!_state.redactions.has(pageNum)) _state.redactions.set(pageNum, []);
    return _state.redactions.get(pageNum);
  }

  function _copy(boxes) {
    return boxes.map(b => ({ ...b }));
  }

  /**
   * Commit a mutation to the undo stack and clear redo.
   * @param {number}  page
   * @param {Box[]}   before  deep copy taken BEFORE mutation
   * @param {Box[]}   after   deep copy taken AFTER mutation
   */
  function _commit(page, before, after) {
    _undoStack.push({ page, before, after });
    _redoStack = [];
    _notify();
  }

  function _notify(affectedPages) {
    if (!_onChange || !_state) return;
    const n = (_state.redactions.get(_state.currentPage) ?? []).length;
    _onChange({
      count: n,
      selectedIdx: _selectedIdx,
      affectedPages: affectedPages ?? [_state.currentPage],
    });
  }

  // -------------------------------------------------------------------------
  // Coordinate conversion
  // -------------------------------------------------------------------------

  function _toCanvas(e) {
    const r  = _canvas.getBoundingClientRect();
    const sx = _canvas.width  / r.width;
    const sy = _canvas.height / r.height;
    return { x: (e.clientX - r.left) * sx, y: (e.clientY - r.top) * sy };
  }

  function _inside(pt, box) {
    return pt.x >= box.x && pt.x <= box.x + box.width &&
           pt.y >= box.y && pt.y <= box.y + box.height;
  }

  // -------------------------------------------------------------------------
  // Resize handles
  // -------------------------------------------------------------------------

  const _CURSORS = {
    nw: 'nwse-resize', se: 'nwse-resize',
    ne: 'nesw-resize', sw: 'nesw-resize',
    n:  'ns-resize',   s:  'ns-resize',
    e:  'ew-resize',   w:  'ew-resize',
  };

  function _handles(box) {
    const s  = HANDLE_SIZE, hs = s / 2;
    const mx = box.x + box.width / 2, my = box.y + box.height / 2;
    const r  = box.x + box.width,     b  = box.y + box.height;
    return {
      nw: { x: box.x - hs, y: box.y - hs, w: s, h: s },
      n:  { x: mx - hs,    y: box.y - hs, w: s, h: s },
      ne: { x: r - hs,     y: box.y - hs, w: s, h: s },
      e:  { x: r - hs,     y: my - hs,    w: s, h: s },
      se: { x: r - hs,     y: b - hs,     w: s, h: s },
      s:  { x: mx - hs,    y: b - hs,     w: s, h: s },
      sw: { x: box.x - hs, y: b - hs,     w: s, h: s },
      w:  { x: box.x - hs, y: my - hs,    w: s, h: s },
    };
  }

  function _hitHandle(pt, box) {
    // Expand hit area for touch pointers so handles are easier to grab
    const expand = _touchMode ? 5 : 0;
    for (const [name, h] of Object.entries(_handles(box))) {
      if (pt.x >= h.x - expand && pt.x <= h.x + h.w + expand &&
          pt.y >= h.y - expand && pt.y <= h.y + h.h + expand) return name;
    }
    return null;
  }

  // -------------------------------------------------------------------------
  // Rendering
  // -------------------------------------------------------------------------

  function _drawHandles(ctx, box) {
    ctx.save();
    for (const h of Object.values(_handles(box))) {
      ctx.fillStyle   = 'rgba(247, 245, 239, 0.95)';
      ctx.fillRect(h.x, h.y, h.w, h.h);
      ctx.strokeStyle = '#8A1F11';
      ctx.lineWidth   = 1.5;
      ctx.strokeRect(h.x + 0.75, h.y + 0.75, h.w - 1.5, h.h - 1.5);
    }
    ctx.restore();
  }

  function _paint() {
    if (!_canvas || !_state) return;
    const ctx  = _canvas.getContext('2d');
    const page = _state.currentPage;
    ctx.clearRect(0, 0, _canvas.width, _canvas.height);

    const boxes = _state.redactions.get(page) ?? [];

    for (let i = 0; i < boxes.length; i++) {
      const b = boxes[i];

      // All boxes are solid black
      ctx.fillStyle = '#000000';
      ctx.fillRect(b.x, b.y, b.width, b.height);

      if (i === _selectedIdx) {
        // Selected: dashed white outline + 8 resize handles
        ctx.save();
        ctx.strokeStyle = 'rgba(247, 245, 239, 0.9)';
        ctx.lineWidth   = 2;
        ctx.setLineDash([6, 3]);
        ctx.strokeRect(b.x + 1, b.y + 1, b.width - 2, b.height - 2);
        ctx.restore();
        _drawHandles(ctx, b);

      } else if (i === _hoveredIdx) {
        // Hovered (unselected): subtle accent border
        ctx.save();
        ctx.strokeStyle = 'rgba(138, 31, 17, 0.7)';
        ctx.lineWidth   = 2;
        ctx.strokeRect(b.x + 1, b.y + 1, b.width - 2, b.height - 2);
        ctx.restore();
      }
    }
  }

  // -------------------------------------------------------------------------
  // Cursor management
  // -------------------------------------------------------------------------

  function _updateCursor(pt) {
    const boxes = _state.redactions.get(_state.currentPage) ?? [];
    let cursor  = 'crosshair';

    // Selected box — handles take priority, then body
    if (_selectedIdx >= 0 && _selectedIdx < boxes.length) {
      const handle = _hitHandle(pt, boxes[_selectedIdx]);
      if (handle)                        { cursor = _CURSORS[handle]; }
      else if (_inside(pt, boxes[_selectedIdx])) { cursor = 'move';  }
    }

    // Other boxes — show pointer affordance
    if (cursor === 'crosshair') {
      for (let i = boxes.length - 1; i >= 0; i--) {
        if (i === _selectedIdx) continue;
        if (_inside(pt, boxes[i])) { cursor = 'pointer'; break; }
      }
    }

    _canvas.style.cursor = cursor;
  }

  // -------------------------------------------------------------------------
  // Pointer event handlers
  // -------------------------------------------------------------------------

  function _onPointerDown(e) {
    if (e.button !== 0) return;

    // Touch with draw mode off: don't intercept — let the gesture scroll/pan
    // the PDF. Mouse and pen always draw so desktop is unaffected.
    if (e.pointerType === 'touch' && !_drawEnabled) return;

    e.preventDefault();
    _canvas.setPointerCapture(e.pointerId);
    _touchMode = (e.pointerType === 'touch');

    const pt    = _toCanvas(e);
    const page  = _state.currentPage;
    const boxes = _boxes(page);

    // 1. Handle on selected box → resize
    if (_selectedIdx >= 0 && _selectedIdx < boxes.length) {
      const handle = _hitHandle(pt, boxes[_selectedIdx]);
      if (handle) {
        _mode         = 'resizing';
        _activeHandle = handle;
        _dragOrigin   = { pt, box: { ...boxes[_selectedIdx] } };
        return;
      }
    }

    // 2. Any box body → select + start potential move
    for (let i = boxes.length - 1; i >= 0; i--) {
      if (_inside(pt, boxes[i])) {
        const wasSelected = _selectedIdx === i;
        _selectedIdx = i;
        _hoveredIdx  = -1;
        _mode        = 'moving';
        _dragOrigin  = { pt, box: { ...boxes[i] } };
        if (!wasSelected) { _paint(); _notify(); }
        return;
      }
    }

    // 3. Empty canvas → deselect + start drawing
    const hadSel = _selectedIdx >= 0;
    _selectedIdx = -1;
    _hoveredIdx  = -1;
    _mode        = 'drawing';
    _drawStart   = pt;
    if (hadSel) { _paint(); _notify(); }
  }

  function _onPointerMove(e) {
    const pt    = _toCanvas(e);
    const page  = _state.currentPage;
    const boxes = _boxes(page);

    // --- Active drag modes ---

    if (_mode === 'moving') {
      const box = boxes[_selectedIdx];
      if (!box) return;
      box.x = _dragOrigin.box.x + (pt.x - _dragOrigin.pt.x);
      box.y = _dragOrigin.box.y + (pt.y - _dragOrigin.pt.y);
      _paint();
      return;
    }

    if (_mode === 'resizing') {
      const box  = boxes[_selectedIdx];
      const orig = _dragOrigin.box;
      if (!box) return;

      const dx  = pt.x - _dragOrigin.pt.x;
      const dy  = pt.y - _dragOrigin.pt.y;
      const h   = _activeHandle;
      let x = orig.x, y = orig.y, w = orig.width, ht = orig.height;

      if (h.includes('e')) { w  = Math.max(MIN_BOX, orig.width  + dx); }
      if (h.includes('s')) { ht = Math.max(MIN_BOX, orig.height + dy); }
      if (h.includes('w')) {
        w = Math.max(MIN_BOX, orig.width  - dx);
        x = orig.x + orig.width  - w;
      }
      if (h.includes('n')) {
        ht = Math.max(MIN_BOX, orig.height - dy);
        y  = orig.y + orig.height - ht;
      }

      box.x = x; box.y = y; box.width = w; box.height = ht;
      _paint();
      return;
    }

    if (_mode === 'drawing') {
      _paint(); // repaint committed boxes
      const x = Math.min(_drawStart.x, pt.x);
      const y = Math.min(_drawStart.y, pt.y);
      const w = Math.abs(pt.x - _drawStart.x);
      const h = Math.abs(pt.y - _drawStart.y);
      if (w > 1 || h > 1) {
        const ctx = _canvas.getContext('2d');
        ctx.fillStyle = '#000000';
        ctx.fillRect(x, y, w, h);
      }
      return;
    }

    // --- Hover / cursor update (idle & selected modes) ---
    _updateCursor(pt);

    // Update hovered-box highlight (only for unselected boxes)
    let found = -1;
    for (let i = boxes.length - 1; i >= 0; i--) {
      if (i === _selectedIdx) continue;
      if (_inside(pt, boxes[i])) { found = i; break; }
    }
    if (found !== _hoveredIdx) {
      _hoveredIdx = found;
      _paint();
    }
  }

  function _onPointerUp(e) {
    const pt    = _toCanvas(e);
    const page  = _state.currentPage;
    const boxes = _boxes(page);
    _canvas.releasePointerCapture(e.pointerId);

    if (_mode === 'moving') {
      const box  = boxes[_selectedIdx];
      const orig = _dragOrigin?.box;
      if (box && orig && (box.x !== orig.x || box.y !== orig.y)) {
        // Commit the move
        const before = boxes.map((b, i) => i === _selectedIdx ? { ...orig } : { ...b });
        const after  = _copy(boxes);
        _commit(page, before, after);
      } else {
        _notify(); // selection may have changed even without move
      }
      _mode = 'selected';
      _paint();
      return;
    }

    if (_mode === 'resizing') {
      const box  = boxes[_selectedIdx];
      const orig = _dragOrigin?.box;
      if (box && orig) {
        const before = boxes.map((b, i) => i === _selectedIdx ? { ...orig } : { ...b });
        const after  = _copy(boxes);
        _commit(page, before, after);
      }
      _activeHandle = null;
      _mode         = 'selected';
      _paint();
      return;
    }

    if (_mode === 'drawing') {
      const x = Math.min(_drawStart.x, pt.x);
      const y = Math.min(_drawStart.y, pt.y);
      const w = Math.abs(pt.x - _drawStart.x);
      const h = Math.abs(pt.y - _drawStart.y);

      if (w >= MIN_DRAW && h >= MIN_DRAW) {
        const before = _copy(boxes);
        boxes.push({ x, y, width: w, height: h });
        _selectedIdx = boxes.length - 1;
        _mode        = 'selected';
        _commit(page, before, _copy(boxes));
      } else {
        // Misclick — just deselect
        _mode = 'idle';
        _paint();
        _notify();
      }
      return;
    }
  }

  // -------------------------------------------------------------------------
  // Public API
  // -------------------------------------------------------------------------

  /**
   * Initialise. Call once at startup.
   * @param {object}            state         window.appState
   * @param {HTMLCanvasElement} overlayCanvas #overlay-canvas element
   * @param {function}          onChange      ({ count, selectedIdx }) → void
   */
  function init(state, overlayCanvas, onChange) {
    _state    = state;
    _canvas   = overlayCanvas;
    _onChange = onChange ?? null;

    _canvas.addEventListener('pointerdown',   _onPointerDown);
    _canvas.addEventListener('pointermove',   _onPointerMove);
    _canvas.addEventListener('pointerup',     _onPointerUp);
    _canvas.addEventListener('pointercancel', () => {
      // Restore original box on interrupted drag
      if ((_mode === 'moving' || _mode === 'resizing') && _dragOrigin) {
        const box = (_boxes(_state.currentPage))[_selectedIdx];
        if (box) Object.assign(box, _dragOrigin.box);
      }
      _activeHandle = null;
      _mode         = _selectedIdx >= 0 ? 'selected' : 'idle';
      _paint();
    });
  }

  /**
   * Called by main.js on page navigation. Deselects and repaints.
   * @param {number} pageNum  1-indexed
   */
  function redrawOverlay(pageNum) {
    _selectedIdx  = -1;
    _hoveredIdx   = -1;
    _activeHandle = null;
    _mode         = 'idle';
    if (_canvas) _canvas.style.cursor = 'crosshair';
    _paint();
    _notify();
  }

  /** Undo the last action (any page, including bulk batches). */
  function undo() {
    if (!_undoStack.length) return false;
    const entry = _undoStack.pop();
    let affected;
    if (entry.batch) {
      affected = entry.items.map((it) => it.page);
      for (const it of entry.items) _state.redactions.set(it.page, _copy(it.before));
    } else {
      affected = [entry.page];
      _state.redactions.set(entry.page, _copy(entry.before));
    }
    _redoStack.push(entry);
    _selectedIdx = -1;
    _mode        = 'idle';
    _paint();
    _notify(affected);
    return true;
  }

  /** Redo the last undone action (any page, including bulk batches). */
  function redo() {
    if (!_redoStack.length) return false;
    const entry = _redoStack.pop();
    let affected;
    if (entry.batch) {
      affected = entry.items.map((it) => it.page);
      for (const it of entry.items) _state.redactions.set(it.page, _copy(it.after));
    } else {
      affected = [entry.page];
      _state.redactions.set(entry.page, _copy(entry.after));
    }
    _undoStack.push(entry);
    _selectedIdx = -1;
    _mode        = 'idle';
    _paint();
    _notify(affected);
    return true;
  }

  /**
   * Add many boxes across many pages as a single undoable batch — used by
   * the "Redact all matches" search workflow. One Ctrl/Cmd+Z reverts the
   * whole batch, not one box at a time.
   * @param {Map<number, Box[]>} pageBoxMap  page -> boxes to append
   * @returns {number} total boxes added
   */
  function addMatchBoxes(pageBoxMap) {
    const items = [];
    for (const [page, newBoxes] of pageBoxMap.entries()) {
      if (!newBoxes.length) continue;
      const before = _copy(_boxes(page));
      const after  = [..._copy(before), ...newBoxes.map((b) => ({ ...b }))];
      _state.redactions.set(page, after);
      items.push({ page, before, after });
    }
    if (!items.length) return 0;

    _undoStack.push({ batch: true, items });
    _redoStack = [];

    const affected = items.map((it) => it.page);
    if (affected.includes(_state.currentPage)) _paint();
    _notify(affected);

    return items.reduce((n, it) => n + (it.after.length - it.before.length), 0);
  }

  /**
   * Remove all redaction boxes on the given page (undoable).
   * @param {number} pageNum
   */
  function clearPage(pageNum) {
    const before = _copy(_boxes(pageNum));
    _state.redactions.set(pageNum, []);
    _selectedIdx = -1;
    _mode        = 'idle';
    _paint();
    // _commit() fires the single onChange notification. Resetting selection
    // state above, before calling it, means that one notification already
    // carries the correct final selectedIdx (-1) — no second, redundant
    // _notify() call reporting a stale mid-update value.
    if (before.length) _commit(pageNum, before, []);
    else _notify();
  }

  /** Delete the currently selected box (undoable). */
  function deleteSelected() {
    const page  = _state.currentPage;
    const boxes = _boxes(page);
    if (_selectedIdx < 0 || _selectedIdx >= boxes.length) return;
    const before = _copy(boxes);
    boxes.splice(_selectedIdx, 1);
    _selectedIdx = -1;
    _mode        = 'idle';
    _paint();
    // Same fix as clearPage(): reset selection first, then let _commit()'s
    // single notify report the already-correct final state.
    _commit(page, before, _copy(boxes));
  }

  /** Clear selection without deleting. */
  function deselect() {
    if (_selectedIdx < 0) return;
    _selectedIdx = -1;
    _mode        = 'idle';
    _paint();
    _notify();
  }

  /**
   * Nudge the selected box by (dx, dy) canvas pixels (undoable).
   * Used by arrow-key shortcuts in main.js.
   */
  function nudge(dx, dy) {
    const page  = _state.currentPage;
    const boxes = _boxes(page);
    if (_selectedIdx < 0 || _selectedIdx >= boxes.length) return;
    const before = _copy(boxes);
    boxes[_selectedIdx].x += dx;
    boxes[_selectedIdx].y += dy;
    _commit(page, before, _copy(boxes));
    _paint();
  }

  /**
   * Enable or disable drawing via touch. When disabled, finger drags fall
   * through so the PDF scrolls; mouse/pen drawing is never affected.
   * @param {boolean} on
   */
  function setDrawEnabled(on) {
    _drawEnabled = !!on;
    // Cancel any in-progress touch interaction when turning drawing off.
    if (!_drawEnabled && (_mode === 'drawing')) {
      _mode = _selectedIdx >= 0 ? 'selected' : 'idle';
      _paint();
    }
  }

  /** @returns {boolean} whether touch drawing is currently enabled */
  function isDrawEnabled() { return _drawEnabled; }

  return { init, redrawOverlay, undo, redo, clearPage, deleteSelected, deselect, nudge, addMatchBoxes, setDrawEnabled, isDrawEnabled };
})();
