# Photo enhancer

Browser-only photo enhancer. Photos never leave the device. Plan: `ideas/Client-side photo enhancer plan.md`.

## Status

- Phase 1 (core editor): WebGL2 adjustments (exposure, contrast, saturation, sharpen, denoise), live preview, before/after compare.
- Phase 2 (batch and save): add many photos or a whole folder, apply the same settings to all, process them in parallel Web Workers, and save each result to a chosen folder as it finishes (Chrome, Edge, Opera desktop) or download everything as one ZIP (other browsers).

## Run locally

```powershell
python -m http.server 8080 --directory site
```

Then open http://localhost:8080. A local server is needed because the app uses ES modules and module workers.

## Layout

- `site/app.js`: UI, photo list, preview and batch flow.
- `site/gl/renderer.js` and `site/shaders/`: the WebGL2 pipeline.
- `site/lib/process.js`: decode, adjust and encode one photo at full size; shared by workers and the main thread.
- `site/lib/runner.js`: worker pool (cores - 1, at most 4, at most 2 on phones), with a main-thread fallback where workers cannot use WebGL2.
- `site/lib/save.js`: folder saving (File System Access API, folder remembered in IndexedDB) and ZIP download.
- `site/lib/zip.js`, `site/lib/crc32.js`: a small store-only ZIP writer, used instead of JSZip because JPEG and WebP gain nothing from deflate and it avoids a dependency.
- `site/` is published to GitHub Pages by `.github/workflows/deploy-pages.yml`; `training/` and `data/` (later phases) are never published.

## Notes

- Preview renders a screen-sized copy; export renders the full image. Sharpen and denoise work in pixels, so the preview shows them weaker than the export on large photos.
- Photos larger than the GPU's texture limit, or than about 16.7 MP when the browser refuses a bigger canvas, are downscaled on export, and the status line says so.
- Folder saving never overwrites: a second run writes `name-enhanced-1.jpg` and so on.
- ZIP mode keeps all results in memory until the batch ends; archives split at 1.5 GB.
- Limits: 500 photos per list, 200 MB per file. HEIC and RAW files cannot be decoded by most browsers.
