# InkOut

Redacts PDFs in your browser. No upload, no server, nothing hiding under the black box.

## Why I built it this way

Most "redact" tools just draw a black rectangle over the text and call it done. But the text is still there underneath — select it, copy-paste it, run `pdftotext` on it, whatever, and it comes right back out. That's not redaction, that's a sticker over a window.

So InkOut does something different: it rasterizes every page into an image, burns the redaction boxes into the actual pixels, and rebuilds the PDF from those images from scratch. There's no text layer left anywhere in the output — not just in the boxes, the whole page. I didn't just assume this works either — I checked it against Poppler, MuPDF, pikepdf, and OCR before I trusted it. Details are in `privacy.html` if you want to see exactly what it does and doesn't do.

## What it can do

- Draw, move, resize boxes over whatever needs hiding, undo/redo as much as you want
- Search for text and auto-detect emails, phone numbers, and Aadhaar numbers (the Aadhaar check actually validates the real checksum, not just "yep, 12 digits") — then redact everything it found in one go
- Rotate pages, zoom, go fullscreen, keyboard shortcuts if you're into that, dark mode if the light theme bugs you
- Works completely offline once you've loaded it once, and you can install it like a real app
- Tells you the file size, page count, how long the export took, and lets you rename the download before you save it
- Keeps a tiny local log of what you've redacted (just the filename and some stats) so you have a record — never the actual file

## Running it yourself

It's just a static site, nothing to build or install. One thing though — don't just double-click `index.html`, the offline stuff needs an actual server:

\`\`\`bash
python3 -m http.server 8000
\`\`\`

then go to `localhost:8000`.

## How it's laid out

\`\`\`
index.html, privacy.html   the two pages
manifest.json, sw.js       makes it installable + offline
css/, fonts/, icons/       styling, self-hosted fonts, icons
js/
  pdfRenderer.js           loads the file and draws pages (pdf.js)
  redactionTool.js         the boxes — drawing, moving, undo
  exporter.js              flattens everything, rebuilds the PDF (pdf-lib)
  textSearch.js            finds text, matches patterns
  main.js                  the glue — state, screens, all the UI wiring
  vendor/                  pdf.js and pdf-lib sitting locally, no CDN needed
\`\`\`

## Browsers

Nothing weird here — pointer events, IntersectionObserver, service workers, normal modern JS. Should just work on any recent Chrome, Firefox, or Safari. There was one CSS thing (`:has()`) that could've been a problem on older browsers, so I just did it with a JS class toggle instead.

## License

MIT. See the `LICENSE` file.
