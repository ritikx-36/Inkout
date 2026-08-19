// pdfRenderer.js — file loading + page-to-canvas rendering.
// Pure rendering concern: does NOT touch redaction state, does NOT know
// about the overlay canvas. Everything here is client-side pdf.js only —
// no fetch/XHR of the user's document, ever.

window.pdfRenderer = (function () {
  // Vendored locally under js/vendor/ (same version as js/vendor/pdf.min.js)
  // — no CDN request, so the worker loads even fully offline.
  pdfjsLib.GlobalWorkerOptions.workerSrc = 'js/vendor/pdf.worker.min.js';

  /**
   * Load a PDF from an ArrayBuffer (already read from a File — never a URL).
   * @param {ArrayBuffer} arrayBuffer
   * @returns {Promise<PDFDocumentProxy>}
   */
  async function loadFile(arrayBuffer) {
    const loadingTask = pdfjsLib.getDocument({ data: arrayBuffer });
    return loadingTask.promise; // rejects on corrupt/encrypted/non-PDF input
  }

  /**
   * Render a single page to an off-screen canvas at the given scale.
   * Handles page rotation so what's rendered matches what the user
   * would see in a normal PDF viewer.
   * @param {PDFDocumentProxy} pdfDoc
   * @param {number} pageNum 1-indexed
   * @param {number} scale e.g. 2.0 — backing-resolution multiplier
   * @returns {Promise<HTMLCanvasElement>}
   */
  async function renderPage(pdfDoc, pageNum, scale, userRotation = 0) {
    const page = await pdfDoc.getPage(pageNum);
    const totalRotation = (page.rotate + (userRotation || 0)) % 360;
    const viewport = page.getViewport({ scale, rotation: totalRotation });

    const canvas = document.createElement('canvas');
    canvas.width = Math.ceil(viewport.width);
    canvas.height = Math.ceil(viewport.height);

    const ctx = canvas.getContext('2d');
    await page.render({ canvasContext: ctx, viewport }).promise;

    return canvas;
  }

  /**
   * Point-space (unrotated, unscaled) dimensions of a page, plus its
   * rotation. Needed later at export time to size the output PDF page
   * correctly — canvas pixel size at a given render scale is NOT the
   * page's physical size.
   * @param {PDFDocumentProxy} pdfDoc
   * @param {number} pageNum 1-indexed
   * @returns {Promise<{widthPts: number, heightPts: number, rotation: number}>}
   */
  async function getPageInfo(pdfDoc, pageNum, userRotation = 0) {
    const page = await pdfDoc.getPage(pageNum);
    const unrotatedViewport = page.getViewport({ scale: 1, rotation: 0 });
    const totalRotation = (page.rotate + (userRotation || 0)) % 360;
    return {
      widthPts:      unrotatedViewport.width,
      heightPts:     unrotatedViewport.height,
      totalRotation,   // combined PDF-native + user rotation
    };
  }

  return { loadFile, renderPage, getPageInfo };
})();