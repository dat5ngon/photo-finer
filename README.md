# Photo enhancer

Browser-only photo enhancer. Photos never leave the device. Plan: `ideas/Client-side photo enhancer plan.md`.

## Status

- Phase 1 (core editor): WebGL2 adjustments (exposure, contrast, saturation, sharpen, denoise), live preview, before/after compare.
- Phase 2 (batch and save): add many photos or a whole folder, apply the same settings to all, process them in parallel Web Workers, and save each result to a chosen folder as it finishes (Chrome, Edge, Opera desktop) or download everything as one ZIP (other browsers).
- Phase 3 (AI Enhance v1): 2x or 4x upscaling with the Real-ESRGAN compact model through ONNX Runtime Web, on WebGPU when available and WASM otherwise; model version picker with rollback; Service Worker for offline use and model caching.
- Phase 4 (fine-tuning tools): training, evaluation with the release gate, quantization, packaging and a Colab notebook in `training/`. Smoke-tested on CPU; the first real fine-tune (model v2) needs our photo pairs.
- Phase 5 (feedback loop, ratings only): Good and Bad buttons on AI results, sent to a Cloudflare Worker in `feedback/`. Off until the Worker is deployed and `site/config.json` names it. Photo uploads wait for Legal review, as the plan says.

## Run locally

```powershell
python serve.py 8080
```

Then open http://localhost:8080. `serve.py` serves `site/` with the right MIME types; Python's plain `http.server` sends `.mjs` as `text/plain` on Windows, which breaks ONNX Runtime. Add `--mock-feedback` to turn ratings on against a local stand-in that prints each rating.

## Layout

- `site/app.js`: UI, photo list, preview and batch flow.
- `site/gl/renderer.js` and `site/shaders/`: the WebGL2 pipeline.
- `site/lib/process.js`: decode, adjust and encode one photo at full size; shared by workers and the main thread.
- `site/lib/runner.js`: worker pool (cores - 1, at most 4, at most 2 on phones), with a main-thread fallback where workers cannot use WebGL2.
- `site/lib/save.js`: folder saving (File System Access API, folder remembered in IndexedDB) and ZIP download.
- `site/lib/zip.js`, `site/lib/crc32.js`: a small store-only ZIP writer, used instead of JSZip because JPEG and WebP gain nothing from deflate and it avoids a dependency.
- `site/lib/ai.js`, `site/workers/ai.worker.js`: AI Enhance. One worker, one photo at a time, fixed-size padded tiles (256 px on WebGPU, 192 px on WASM) so WebGPU compiles its shaders once.
- `site/models/`: published model versions and `manifest.json` (see `site/models/README.md`).
- `site/vendor/`: pinned third-party files (see each folder's `VENDOR.md`).
- `site/sw.js`: Service Worker. Network first for app files, cache first for versioned vendor and model files, and COOP/COEP headers so WASM can use threads (GitHub Pages cannot set headers).
- `site/lib/feedback.js`, `site/config.json`: ratings; `feedbackUrl` empty means off.
- `training/`: model tooling, never published. See `training/README.md`.
- `feedback/`: the ratings Worker, never published by Pages. See `feedback/README.md`.

## AI Enhance notes

- Measured on an Intel Gen12 integrated GPU (WebGPU, fp16): 4x of a 1 MP photo takes about 14 s, so the plan's 10 s target needs a faster GPU. WASM with 4 threads: about 25 s per megapixel.
- Output is capped at 48 MP on desktop and 16 MP on phones; larger photos are reduced before upscaling, and the app says so.
- int8 quantization lost too much quality (28.5 dB PSNR against fp32), so the WASM path uses fp32.
- The page's CSP does not allow WASM; ONNX Runtime runs only inside the AI worker.

## Other notes

- Preview renders a screen-sized copy; export renders the full image. Sharpen and denoise work in pixels, so the preview shows them weaker than the export on large photos.
- Folder saving never overwrites: a second run writes `name-enhanced-1.jpg` and so on.
- ZIP mode keeps all results in memory until the batch ends; archives split at 1.5 GB.
- Limits: 500 photos per list, 200 MB per file. HEIC and RAW files cannot be decoded by most browsers.
- To turn the Service Worker's cross-origin isolation off, set `ISOLATE = false` in `site/sw.js`.
