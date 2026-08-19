// exporter.js — flatten page images and rebuild a new PDF via pdf-lib.
// Privacy guarantee: the original pdf.js PDFDocumentProxy is NEVER passed
// to pdf-lib. Only JPEG-encoded raster images (with redactions burned in)
// enter the output document. There is no surviving text layer.

window.exporter = (function () {

  // -------------------------------------------------------------------------
  // Helpers
  // -------------------------------------------------------------------------

  /**
   * Decode a base-64 string to a Uint8Array — used to feed JPEG bytes into
   * pdf-lib's embedJpg(). atob is the correct approach for binary data.
   * @param {string} b64
   * @returns {Uint8Array}
   */
  function base64ToUint8Array(b64) {
    const bin   = atob(b64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) {
      bytes[i] = bin.charCodeAt(i);
    }
    return bytes;
  }

  /**
   * Return the cached base canvas for a page, or render it now and cache it.
   * Ensures pages the user never navigated to still export correctly.
   * @param {object} state   appState
   * @param {number} pageNum 1-indexed
   * @returns {Promise<HTMLCanvasElement>}
   */
  async function getOrRenderBase(state, pageNum) {
    let canvas = state.pageCanvases.get(pageNum);
    if (!canvas) {
      canvas = await pdfRenderer.renderPage(
        state.pdfDocument, pageNum, state.renderScale,
        state.rotations ? (state.rotations.get(pageNum) ?? 0) : 0
      );
      state.pageCanvases.set(pageNum, canvas);
    }
    return canvas;
  }

  /**
   * Produce a scratch canvas with the page's base image drawn first, then
   * every committed redaction box burned in as a solid black fillRect —
   * fully opaque, no transparency. This is what gets JPEG-encoded and sent
   * to pdf-lib.
   * @param {object} state   appState
   * @param {number} pageNum 1-indexed
   * @returns {Promise<HTMLCanvasElement>}
   */
  async function buildRedactedCanvas(state, pageNum) {
    const base = await getOrRenderBase(state, pageNum);

    const scratch  = document.createElement('canvas');
    scratch.width  = base.width;
    scratch.height = base.height;
    const ctx      = scratch.getContext('2d');

    // 1. Lay down the rasterised page image.
    ctx.drawImage(base, 0, 0);

    // 2. Burn redaction boxes directly onto the same canvas surface.
    //    fillStyle must be fully opaque — no compositing, no transparency.
    const boxes = state.redactions.get(pageNum) ?? [];
    if (boxes.length > 0) {
      ctx.fillStyle = '#000000';
      for (const box of boxes) {
        ctx.fillRect(box.x, box.y, box.width, box.height);
      }
    }

    return scratch;
  }

  // -------------------------------------------------------------------------
  // Public API
  // -------------------------------------------------------------------------

  /**
   * Export the full document as a redacted PDF and return an object URL for
   * the resulting Blob.
   *
   * Output format: one image-per-page PDF. Page dimensions match the original
   * document's point dimensions (not canvas pixel dimensions), so the physical
   * page size is preserved.
   *
   * @param {object} state  window.appState
   * @returns {Promise<string>}  URL.createObjectURL(...) result
   */
  async function exportPDF(state, onProgress) {
    const pdfOut = await PDFLib.PDFDocument.create();

    for (let pageNum = 1; pageNum <= state.numPages; pageNum++) {
      // Notify caller before processing each page (drives the button label)
      if (typeof onProgress === 'function') onProgress(pageNum, state.numPages);
      // Build the redacted raster for this page.
      const scratch = await buildRedactedCanvas(state, pageNum);

      // JPEG-encode. Quality 0.92 balances sharpness around hard black edges
      // against file size — standard for image-only PDF output.
      const dataURL  = scratch.toDataURL('image/jpeg', 0.92);
      const b64      = dataURL.slice('data:image/jpeg;base64,'.length);
      const jpgBytes = base64ToUint8Array(b64);

      // Get the original page's point-space dimensions so the output PDF page
      // has the correct physical size. Canvas pixels / renderScale != points —
      // pdfRenderer.getPageInfo() is the authoritative source for this.
      const info = await pdfRenderer.getPageInfo(
        state.pdfDocument, pageNum,
        state.rotations ? (state.rotations.get(pageNum) ?? 0) : 0
      );

      let widthPts, heightPts;
      if (info.totalRotation === 90 || info.totalRotation === 270) {
        widthPts  = info.heightPts;   // landscape width  = portrait height
        heightPts = info.widthPts;    // landscape height = portrait width
      } else {
        widthPts  = info.widthPts;
        heightPts = info.heightPts;
      }

      // Embed and draw — ONLY JPEG bytes reach pdf-lib. No text, no fonts,
      // no vector paths from the original document survive into the output.
      const jpgImage = await pdfOut.embedJpg(jpgBytes);
      const page     = pdfOut.addPage([widthPts, heightPts]);
      page.drawImage(jpgImage, {
        x:      0,
        y:      0,
        width:  widthPts,
        height: heightPts,
      });
    }

    const pdfBytes = await pdfOut.save();
    const blob     = new Blob([pdfBytes], { type: 'application/pdf' });
    return URL.createObjectURL(blob);
  }

  return { exportPDF };
})();
