# InkOut

Redact PDFs right in your browser. No upload, no server, nothing hiding under the black box.

Try it: **https://ritikx-36.github.io/Inkout/**

## Why I built it this way

Most "redact" tools just draw a black rectangle over the text and call it done. But the text is still sitting there underneath — select it, copy-paste it, run `pdftotext` on it, whatever, and it comes right back out. That's not redaction, that's a sticker over a window.

So InkOut does something different: it rasterizes every page into an image, burns the redaction boxes into the actual pixels, and rebuilds the PDF from those images from scratch. There's no text layer left anywhere in the output — not just under the boxes, the whole page. I didn't just assume this works either — I checked the output against Poppler, MuPDF, pikepdf, and OCR before I trusted it. The full accounting is in `privacy.html`.

## What it can do

- Draw, move, and resize boxes over whatever needs hiding, with undo/redo as far back as you want
- Search for text and auto-detect emails, phone numbers, and Aadhaar numbers (the Aadhaar check actually validates the real checksum, not just "yep, 12 digits") — then redact everything it found in one pass
- Rotate pages, zoom, go fullscreen, and keyboard shortcuts if you're into that, plus dark mode if the light theme bugs you
- Works completely offline once you've loaded it once, and installs like a real app (PWA)
- Works on phones too — draw redactions with your finger, not just a mouse
- Tells you the file size, page count, and how long the export took, and lets you rename the download before you save it
- Keeps a tiny local log of what you've redacted (just the filename and some stats) so you have a record — never the actual file

## Privacy

Your file never leaves your device. There's no backend, no analytics, no CDN — the fonts and the PDF libraries are all served from this same origin, so the page makes zero third-party requests.

Don't take my word for it: open your browser's DevTools Network tab while you use it, or just turn off Wi-Fi. It keeps working, because there was never a network call carrying your document in the first place. `privacy.html` lists every single file the page loads and why.

## Running it yourself

It's just a static site — nothing to build, nothing to install. One catch: don't double-click `index.html`, because the offline/service-worker features need to be served over HTTP. Start any static server from the project folder:

```bash
python3 -m http.server 8000
```

Then open `http://localhost:8000`.

## How it's laid out

```
index.html, privacy.html   the two pages
manifest.json, sw.js       makes it installable + offline
css/, fonts/, icons/       styling, self-hosted fonts, icons
js/
  pdfRenderer.js           loads the file and draws pages (pdf.js)
  redactionTool.js         the boxes — drawing, moving, resizing, undo
  exporter.js              flattens everything, rebuilds the PDF (pdf-lib)
  textSearch.js            finds text, matches patterns
  main.js                  the glue — state, screens, all the UI wiring
  vendor/                  pdf.js and pdf-lib sitting locally, no CDN needed
```

## Browsers

Nothing exotic — pointer events, IntersectionObserver, service workers, normal modern JS. Works on any recent Chrome, Firefox, or Safari, on desktop and mobile. There was one CSS feature (`:has()`) that could've broken older browsers, so I did that bit with a JS class toggle instead.

## Tech

Plain HTML, CSS, and JavaScript — no framework, no build step. The only dependencies are [pdf.js](https://mozilla.github.io/pdf.js/) for rendering and [pdf-lib](https://pdf-lib.js.org/) for writing the output PDF, both vendored locally under `js/vendor/`.

## License

MIT — see the [LICENSE](LICENSE) file.
