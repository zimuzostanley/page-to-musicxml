# Page to MusicXML

Open a PDF or photo, choose the pages and save a standard MusicXML file. The scanner runs in the browser. It has no backend, accounts, analytics or score uploads. Browser storage keeps the reader and models where allowed. A first scan needs about 190 MB. Phones and tablets use a CPU worker for recognition so that WebGPU does not compete with screen rendering. Desktop browsers can use WebGPU with a WebAssembly fallback.

For a multi-page PDF the scanner stores each recognized page temporarily in browser storage. Reopening the same PDF and page range can resume an interrupted read. Successful scans clear their checkpoints. Leftover pages expire after 24 hours and are removed on the next multi-page scan. If the browser refuses storage, recognition can continue in memory.

Check the result against the original. Printed piano scores work best. The reader can miss entire staves, handwriting, tuplets, accidentals and fingerings, and infer a wrong meter. A consistent length does not guarantee a correct bar.

## When the reader finds no music

A page with no staff or no pitches gets one contrast-adjusted retry with the same initialized reader. A successful pitched result always takes priority. Network and storage errors do not trigger image processing.

For a single-page document, if neither pass finds a staff, a second worker checks for simple rows of stemmed rhythm notation. It looks for noteheads, attached stems, beams, detached dots and barlines. It requires at least one internal barline, three attacks per bar and equal bar totals. It can decline a playable exercise, and matching totals cannot prove the reading is right. Separate flags, rests, tuplets, mixed notation and handwritten meter digits are outside its scope.

This fallback writes unpitched MusicXML with a hidden meter inferred from duration totals. It never supplies note names. Check the rhythm and meter before practising. The page remains local.

## Run locally

Use Node 22 and Python 3.10 or newer.

    npm ci
    npm run prepare-assets
    npm run build
    python3 -m http.server 8000 --bind 127.0.0.1 --directory dist

Open http://127.0.0.1:8000/ in a current browser. For the browser tests, install Chromium with `npx playwright install chromium` then run `npm test`. To deploy, serve dist over HTTPS with JavaScript MIME types for mjs and application/wasm for wasm. No files from other directories are required.

## Converting a file from another site

The independent file converter at convert.html accepts one browser File per frame. Use convert.html#cpu to require CPU recognition or convert.html#gpu to allow WebGPU on mobile too. GPU selection retains the reader’s CPU fallback and iOS memory limits. Both use the same offline cache. On load, post the PDF or image to the frame at its exact origin with one transferred MessagePort. The port acknowledges receipt with null and returns a MusicXML File or a DOMException. Remove the frame after conversion or to cancel. It accepts no URLs, callbacks or authentication. The progress display includes a link to the software's source. Allow scripts, same-origin storage for the converter, and new tabs for the source link. Use a separate origin for sandboxing.

## Software and models

The scanner is released under AGPL-3.0-only, without warranty. See LICENSE and public/credits.html. Reader components from [Partsong](https://github.com/pzfreo/partsong/tree/ad4b9d18d42b0acee138fc570c3e33f0074ac517) © 2026 Betwixt Limited and [homr-rs](https://github.com/pzfreo/homr-rs/tree/99ae47b221c7222003f075657e817d1882c7073b) are unmodified. Uses homr (https://github.com/liebharc/homr), licensed under AGPL-3.0.

homr model weights by the homr contributors, https://github.com/liebharc/homr, licensed under [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/). Models are served unchanged.

scripts/assets.json pins URLs and SHA-256 digests. The build includes the scanner and reader source archives in dist/sources. The reader source includes Cargo manifests, locks and the Partsong build script. To rebuild the WebAssembly, follow the toolchain versions at the top of partsong/scripts/build-omr.sh, create partsong/omr and run that script. Cargo resolves homr-rs at the pinned revision. Its source is included in the sibling homr-rs directory. Keep public/reader-notices.txt in sync with the Cargo lock and decoder notice when updating the reader. The PDF reader here uses Mozilla PDF.js. The Partsong PDF binary is not distributed.
