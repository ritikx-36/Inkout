// textSearch.js — Phase 7: text extraction + pattern-based sensitive-data
// detection, entirely client-side. Reuses the exact viewport math
// pdfRenderer.js uses for rendering, so a match's box lands in the same
// canvas-pixel coordinate space as redactionTool.js's Box model — a match
// can be handed straight to redactionTool without any extra conversion.
//
// Privacy note: this module only ever reads text via pdf.js's
// getTextContent() (already loaded fully client-side, same as rendering).
// No text, query, or match is ever sent anywhere — search runs entirely
// in memory, same as every other module in this app.

window.textSearch = (function () {

  // -------------------------------------------------------------------------
  // Per-page text item cache — mirrors appState.pageCanvases' lazy-cache
  // pattern, but owned by this module so other code doesn't need to know
  // this cache exists. Keyed by pageNum; invalidated on rotate / new file.
  // -------------------------------------------------------------------------
  let _cache = new Map(); // pageNum -> Array<{str, x, y, width, height}>

  function invalidatePage(pageNum) { _cache.delete(pageNum); }
  function invalidateAll()          { _cache.clear(); }

  /**
   * Extract every text run on a page, with its bounding box already
   * converted into the SAME canvas-pixel space (top-left origin) that
   * pdfRenderer.renderPage() renders into and redactionTool.js's Box
   * model uses. This is the one piece of math that has to be exactly
   * right — get it wrong and every downstream match is mis-positioned.
   * @param {object} state    appState
   * @param {number} pageNum  1-indexed
   * @returns {Promise<Array<{str:string,x:number,y:number,width:number,height:number}>>}
   */
  async function getPageItems(state, pageNum) {
    if (_cache.has(pageNum)) return _cache.get(pageNum);

    const page = await state.pdfDocument.getPage(pageNum);
    const rotation = (page.rotate + (state.rotations.get(pageNum) ?? 0)) % 360;
    const viewport = page.getViewport({ scale: state.renderScale, rotation });
    const textContent = await page.getTextContent();

    const items = [];
    for (const item of textContent.items) {
      if (!item.str) continue;

      // Combine the text run's own transform with the page viewport
      // transform — this is the same combination pdf.js's own text-layer
      // builder uses to position selectable text over a rendered page.
      const tx = pdfjsLib.Util.transform(viewport.transform, item.transform);
      const fontHeight = Math.hypot(tx[2], tx[3]);

      // item.width is in the text run's own (unscaled) space; recover the
      // same scale factor the transform applied to the horizontal basis
      // vector so width ends up in canvas pixels too.
      const baseLen = Math.hypot(item.transform[0], item.transform[1]) || 1;
      const scaleX  = Math.hypot(tx[0], tx[1]) / baseLen;
      const width   = item.width * scaleX;

      // tx[4],tx[5] is the text baseline's start point; the visible glyph
      // box sits above the baseline, so subtract the font height to get
      // the top-left corner our Box model expects.
      items.push({ str: item.str, x: tx[4], y: tx[5] - fontHeight, width, height: fontHeight });
    }

    _cache.set(pageNum, items);
    return items;
  }

  /**
   * Concatenate a page's text items into one searchable string, with a
   * map from each character index back to which item (and offset within
   * that item) produced it. This is what lets a match span more than one
   * text run (e.g. a phrase that pdf.js happened to split into two runs)
   * while still resolving back to real on-page coordinates.
   */
  async function _pageFullText(state, pageNum) {
    const items = await getPageItems(state, pageNum);
    let full = '';
    const map = []; // map[charIndex] = { itemIdx, offsetInItem } | null (separator)
    items.forEach((it, idx) => {
      for (let i = 0; i < it.str.length; i++) {
        full += it.str[i];
        map.push({ itemIdx: idx, offsetInItem: i });
      }
      full += ' ';
      map.push(null);
    });
    return { full, map, items };
  }

  /**
   * Turn a [start,end) character range in a page's full text back into a
   * single bounding rectangle in canvas-pixel space. When the range spans
   * multiple text items, unions their rects.
   *
   * Character-level position within an item is only approximate (linear
   * interpolation across the item's total advance width — pdf.js doesn't
   * expose true per-glyph widths for a non-monospace font without a much
   * heavier font-metrics lookup). To guarantee a match's first/last
   * character is never clipped, we pad outward by roughly one average
   * character width on each side rather than trying to be pixel-tight.
   * Over-covering a sliver of surrounding whitespace is an acceptable
   * trade; clipping a digit or letter of the redacted content is not.
   */
  function _rectForRange(items, map, start, end) {
    const spanned = new Map(); // itemIdx -> { min, max } offset within item
    for (let i = start; i < end; i++) {
      const m = map[i];
      if (!m) continue;
      const cur = spanned.get(m.itemIdx) ?? { min: m.offsetInItem, max: m.offsetInItem };
      cur.min = Math.min(cur.min, m.offsetInItem);
      cur.max = Math.max(cur.max, m.offsetInItem);
      spanned.set(m.itemIdx, cur);
    }

    let rx0 = Infinity, ry0 = Infinity, rx1 = -Infinity, ry1 = -Infinity;
    for (const [itemIdx, { min, max }] of spanned) {
      const it  = items[itemIdx];
      const len = it.str.length || 1;
      const avgCharW = it.width / len;

      let x0 = it.x + it.width * (min / len)       - avgCharW * 1.0;
      let x1 = it.x + it.width * ((max + 1) / len) + avgCharW * 0.5;
      const padY = it.height * 0.08;

      rx0 = Math.min(rx0, x0);
      rx1 = Math.max(rx1, x1);
      ry0 = Math.min(ry0, it.y - padY);
      ry1 = Math.max(ry1, it.y + it.height + padY);
    }

    return { x: rx0, y: ry0, width: rx1 - rx0, height: ry1 - ry0 };
  }

  // -------------------------------------------------------------------------
  // Verhoeff checksum — used to filter Aadhaar-shaped numbers down to
  // numbers that are actually valid Aadhaar checksums, cutting down on
  // false positives from random 12-digit numbers (invoice IDs, etc).
  // Standard Verhoeff algorithm tables.
  // -------------------------------------------------------------------------
  const _V_D = [
    [0,1,2,3,4,5,6,7,8,9],[1,2,3,4,0,6,7,8,9,5],[2,3,4,0,1,7,8,9,5,6],
    [3,4,0,1,2,8,9,5,6,7],[4,0,1,2,3,9,5,6,7,8],[5,9,8,7,6,0,4,3,2,1],
    [6,5,9,8,7,1,0,4,3,2],[7,6,5,9,8,2,1,0,4,3],[8,7,6,5,9,3,2,1,0,4],
    [9,8,7,6,5,4,3,2,1,0],
  ];
  const _V_P = [
    [0,1,2,3,4,5,6,7,8,9],[1,5,7,6,2,8,3,0,9,4],[5,8,0,3,7,9,6,1,4,2],
    [8,9,1,6,0,4,3,5,2,7],[9,4,5,3,1,2,6,8,7,0],[4,2,8,6,5,7,3,9,0,1],
    [2,7,9,3,8,0,6,4,1,5],[7,0,4,6,9,1,3,2,5,8],
  ];

  function verhoeffValid(numStr) {
    const digits = numStr.replace(/\D/g, '').split('').reverse().map(Number);
    if (digits.length !== 12) return false;
    let c = 0;
    for (let i = 0; i < digits.length; i++) c = _V_D[c][_V_P[i % 8][digits[i]]];
    return c === 0;
  }

  // -------------------------------------------------------------------------
  // Built-in pattern library
  // -------------------------------------------------------------------------
  const PATTERNS = {
    email: {
      label: 'Email address',
      regex: () => /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g,
    },
    phone: {
      label: 'Phone number',
      // Covers bare 10-digit Indian mobile numbers (6-9 start, optional
      // +91/0 prefix) and common separated formats like 987-654-3210 or
      // (987) 654-3210. Intentionally conservative to limit false
      // positives on generic long numbers (invoice/order IDs etc).
      regex: () => /(?:\+?91[\s-]?)?[6-9]\d{9}\b|\b\(?\d{3}\)?[\s.-]\d{3}[\s.-]\d{4}\b/g,
    },
    aadhaar: {
      label: 'Aadhaar number',
      regex: () => /\b[2-9]\d{3}[\s-]?\d{4}[\s-]?\d{4}\b/g,
      // Extra filter beyond the regex: Aadhaar numbers carry a Verhoeff
      // checksum digit, so validate the match actually is one instead of
      // just "12 digits shaped like one" (order numbers, phone chains, etc).
      validate: verhoeffValid,
    },
  };

  /**
   * Run one search (built-in pattern or free-text/regex query) over a
   * single page and return every match with its on-page box.
   * @param {object} state
   * @param {number} pageNum
   * @param {{patternKey?:string, query?:string, isRegex?:boolean, caseSensitive?:boolean}} opts
   */
  async function searchPage(state, pageNum, opts) {
    const { full, map, items } = await _pageFullText(state, pageNum);
    if (!full.trim()) return { matches: [] };

    let regex, validate = null;
    if (opts.patternKey && PATTERNS[opts.patternKey]) {
      regex    = PATTERNS[opts.patternKey].regex();
      validate = PATTERNS[opts.patternKey].validate ?? null;
    } else if (opts.isRegex) {
      try {
        regex = new RegExp(opts.query, opts.caseSensitive ? 'g' : 'gi');
      } catch (e) {
        return { error: `Invalid regular expression: ${e.message}` };
      }
    } else {
      if (!opts.query || !opts.query.trim()) return { matches: [] };
      const escaped = opts.query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      regex = new RegExp(escaped, opts.caseSensitive ? 'g' : 'gi');
    }

    const matches = [];
    let m;
    let guard = 0; // safety valve against pathological zero-width regexes
    while ((m = regex.exec(full)) !== null && guard++ < 5000) {
      if (m[0].length === 0) { regex.lastIndex++; continue; }
      if (validate && !validate(m[0])) continue;
      const rect = _rectForRange(items, map, m.index, m.index + m[0].length);
      if (isFinite(rect.x) && rect.width > 0) {
        matches.push({ page: pageNum, text: m[0], box: rect });
      }
    }
    return { matches };
  }

  /**
   * Run a search across the whole document, page by page.
   * @param {object}   state
   * @param {object}   opts        see searchPage
   * @param {function} [onProgress]  (pageNum, totalPages) => void
   */
  async function searchDocument(state, opts, onProgress) {
    const all = [];
    for (let p = 1; p <= state.numPages; p++) {
      const { matches, error } = await searchPage(state, p, opts);
      if (error) return { error };
      all.push(...matches);
      if (onProgress) onProgress(p, state.numPages);
    }
    return { matches: all };
  }

  return {
    getPageItems,
    searchPage,
    searchDocument,
    invalidatePage,
    invalidateAll,
    verhoeffValid,
    PATTERNS,
  };
})();
