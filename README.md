# Photo Finer

Browser-only photo enhancer. Photos stay on the device unless the user saves them to Safe Place (their own Google Drive). Plan: `ideas/Client-side photo enhancer plan.md`.

## Status

- Phase 1 (core editor): WebGL2 adjustments (exposure, contrast, saturation, sharpen, denoise), live preview, before/after compare.
- Phase 2 (batch and save): add many photos or a whole folder, adjust each one or use one photo's settings on all, process them in parallel Web Workers, and save each result to a chosen folder as it finishes (Chrome, Edge, Opera desktop) or download everything as one ZIP (other browsers, and all phones).
- Safe Place: finished photos can go to the user's Google Drive through [Safe Place](https://dat5ngon.github.io/safe-place/), with a gallery to view, save and delete them, and a Sync button for styles and the author name.
- Phase 3 (AI Enhance v1): 2x or 4x upscaling with the Real-ESRGAN compact model through ONNX Runtime Web, on WebGPU when available and WASM otherwise; model version picker with rollback; Service Worker for offline use and model caching.
- AI modes (model v2): Smart Finer and Smart Denoise (Light or Strong) at the same size, Upscale 2x or 4x, an AI strength slider, and a quick try-out on a spot of the photo with a time estimate.
- Editing UI: on computers and tablets Process, the photo list and one tab per tool on the right, with undo, compare and zoom at the top right; on phones a photo-editor screen with the photo on top and one tool at a time below it (Adjust, Filters, Crop, Frame, AI), and a main page that lists the chosen photos to open, remove or add to. Undo and redo, arrows or swiping to change photos, thumbnails, 100% zoom that matches the saved file pixel for pixel, Saved or Changed status, and Undo after Clear.
- Crop, turn and straighten: per photo, with fixed shapes or free, and changeable at any time.
- Auto, styles and frames: Auto picks the sliders for each photo by measuring it, slider settings can be saved as named styles and applied with one tap, and a frame can go around the photo: white, black or instant photo, or one made for camera details (info bar, museum card, film), with an optional caption (title, location, author, camera, lens, settings, date).
- Phase 4 (fine-tuning tools): training, evaluation with the release gate, quantization, packaging and a Colab notebook in `training/`. Smoke-tested on CPU; the first real fine-tune (model v3) needs our photo pairs.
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
- `site/lib/crop.js`: crop, turn and straighten math. `site/lib/crop-box.js`: the crop zone's handles. `site/lib/ruler.js`: the ruler on phones. `site/lib/history.js`: undo and redo.
- `site/lib/auto.js`: Auto's measurements and rules. `site/lib/styles.js`: saved styles. `site/lib/frame.js`: frame sizes and placement. `site/lib/caption.js`: text on the frame. `site/lib/exif.js`: reads author and camera details from JPEG files.
- `site/lib/runner.js`: worker pool (cores - 1, at most 4, at most 2 on phones), with a main-thread fallback where workers cannot use WebGL2.
- `site/lib/save.js`: folder saving (File System Access API, folder remembered in IndexedDB), ZIP download and Safe Place uploads.
- `site/lib/share.js`: finished photos for the share menu, in groups that fit.
- `site/drive.html`, `site/lib/safe-place.js`: the connection to Safe Place. `site/lib/gallery.js`: the gallery. `site/lib/sync.js`: merging styles and the author name.
- `site/lib/prefs.js`: small remembered choices in localStorage, safe when the browser blocks it.
- `site/app.webmanifest`, `site/icons/`: name and icon for Add to Home Screen.
- `site/lib/store.js`: the one IndexedDB store, used by the page and the AI worker.
- `site/lib/zip.js`, `site/lib/crc32.js`: a small store-only ZIP writer, used instead of JSZip because JPEG and WebP gain nothing from deflate and it avoids a dependency.
- `site/lib/ai.js`, `site/workers/ai.worker.js`: AI Enhance. One worker, one photo at a time, fixed-size padded tiles (256 px on WebGPU, 192 px on WASM, 128 px with ONNX Runtime on phones) so WebGPU compiles its shaders once.
- `site/lib/tile.js`, `site/lib/view.js`: pixel math for AI tiles and the 100% view; tests in `site-tests/`, run with `node --test site-tests/*.test.mjs` (the deployment runs them too, and stops when one fails).
- `site/lib/gpu-model.js`: our own WebGPU version of the model, used on iPhone and iPad (see the notes). `site/gpu-test.html` is a test page, not linked from the app, that times it on a phone.
- `site/lib/thumbs.js`: thumbnails, made one at a time as they scroll into view.
- `site/models/`: published model versions and `manifest.json` (see `site/models/README.md`).
- `site/vendor/`: pinned third-party files (see each folder's `VENDOR.md`).
- `site/lib/offline.js`: Download for offline use: stores the runtime and model files that every AI mode needs on this device (about 37 MB on an iPhone, 30 to 43 MB elsewhere). Update its file list when `site/vendor/` changes; a test compares the two.
- `site/sw.js`: Service Worker. Network first for app files, or the stored copy when the network takes more than 3 seconds for the page or 10 for a file; cache first for versioned vendor and model files, and COOP/COEP headers so WASM can use threads (GitHub Pages cannot set headers). Only the CPU path uses them: on the GPU they gained nothing and leaked memory at every worker restart.
- `site/lib/feedback.js`, `site/config.json`: ratings; `feedbackUrl` empty means off.
- `training/`: model tooling, never published. See `training/README.md`.
- `feedback/`: the ratings Worker, never published by Pages. See `feedback/README.md`.

## AI Enhance notes

- Every mode runs the 4x network, then shrinks to the chosen size, so the same-size modes take as long as 4x: about 14 s per megapixel on the GPU below.
- Smart Finer uses the detail-keeping weights plus a light sharpen. Smart Denoise uses a half blend (Light) or the main model (Strong). `AI_MODES` in `site/lib/ai.js` holds the settings; `training/README.md` has the measurements.
- A version without variants (v1, or a new fine-tune) runs Smart Finer on its main model and turns Denoise Light off.
- Measured on an Intel Gen12 integrated GPU (WebGPU, fp16): 4x of a 1 MP photo takes about 14 s, so the plan's 10 s target needs a faster GPU. WASM with 4 threads: about 25 s per megapixel.
- Output is capped at 48 MP on desktop and about 12 MP on phones; larger photos are reduced before AI, and the app says so.
- iPhone and iPad process one photo at a time, with or without AI. Measured in Edge with four 24 MP photos and AI off: about 1.0 GB extra at the peak instead of 1.4 to 1.6 GB, for about 1 s more.
- Phones use less memory for AI, because Safari reloaded the page after AI runs: smaller tiles, one photo at a time, photos reduced before the sliders run, and the model unloaded before each result is encoded. Measured in Edge with a 24 MP photo (browser included): peak 1.9 GB down to 1.2 GB, and 1.2 GB down to 0.7 GB at the finish.
- int8 quantization lost too much quality (28.5 dB PSNR against fp32), so the WASM path uses fp32.
- The page's CSP does not allow WASM; ONNX Runtime runs only inside the AI worker.

## Other notes

- Crop, turn and straighten happen in the same shader pass as the sliders, so they need no extra copy of the photo. A crop or quarter turn copies whole pixels, so every pixel that stays is exact; straightening blends neighboring pixels and zooms in just enough to leave no empty corner. The order is crop, sliders, AI, frame. A crop belongs to its photo and is not part of a style.
- Undo covers sliders, styles, frame and its texts, AI choices, crops and titles, up to 100 steps. It does not cover adding or removing photos, file format or where to save.
- On phones the photo list, export settings, Safe Place and the frame's texts sit in dialogs. `arrange` in `site/app.js` moves those parts of the panel there and back, so each control exists once. The dials and rulers drive the same range inputs that computers show.
- Auto uses no AI model: brightness percentiles and color strength from a 256 px copy, noise and edge sharpness from five full-size crops (about 30 ms for 12 MP on a laptop). The limits were tuned on eight Kodak photos, darkened, flattened, blurred and with added noise. It cannot recognize scenes, so night, sunset or snow photos may need a manual touch. Browsers shrink photos differently, so the values can differ slightly between them.
- Sliders, filter, crop and title belong to one photo (`item.look`, `item.edit` and `item.title` in `site/app.js`); the frame, AI and export settings are for all. A photo nobody edited keeps its original look. Use on all photos copies the selected photo's sliders and filter to the others, in one undo step.
- With Auto on, a photo gets values measured from it, also when Auto is used on all photos; moving a slider turns it off for that photo and keeps the values on screen. With an AI mode on, Auto leaves Sharpen and Denoise at 0.
- Styles hold the five slider values only, in this browser's localStorage, and in Safe Place after a Sync. Safari may delete them after seven days of use without a visit to the site.
- A frame adds canvas around the photo before its only encode: the photo's pixels are identical with and without it. The border thickness is a percentage of the photo's shorter side, remembered for each kind of frame until the page closes; info bars start at 0, with no border. At the thickness a frame starts with, it grows the image by at most a third, so a 12 MP photo stays under Safari's 16.7 MP canvas limit. With a thicker border (or a larger photo) the photo may be reduced there, and AI results on phones are kept smaller to leave room. The 100% view leaves the frame out.
- Frame text: ticked fields left empty come from each photo's EXIF data (JPEG only), typed text replaces it for all photos, and the title belongs to one photo. The app does not read the GPS position; a place name is typed by hand. Saved files carry no EXIF data themselves, as before. The author name is remembered in this browser. The frames for camera details tick camera, lens, settings and date by themselves; an info bar is left out for photos without any text. The frame, its width and the ticks are remembered on this device; typed texts are not, except for the author name.
- The fitted preview renders a screen-sized copy, so Sharpen and Denoise look weaker there than in the saved file. The 100% view uses the full-size photo and the export shader; it holds the decoded photo in memory (about 48 MB for 12 MP) until you leave it.
- See-through parts of PNG and WebP photos become white, as JPEG has no transparency.
- Preview gestures: double-click or double-tap zooms, a drag or the arrow keys move the zoomed photo, Escape leaves it, and a single click tries AI there when a mode is on.
- Safe Place: `drive.html` is a hidden frame that runs `../safe-place/bridge.js` (published by the safe-place repository, so that one has to be deployed first). Other apps embed Safe Place's own page, but browsers refuse that inside our cross-origin isolated page. Only `drive.html` may contact Google (see its CSP). The user signs in on Safe Place; Photo Finer reads that sign-in for each request, and it lasts about an hour. Only Google accounts listed as test users of the Safe Place project can sign in.
- Photos go to `SafePlace/photo-finer/`, one file each, at most 20 MB. "Replace photos with the same name" is on by default; photos of one run never replace each other. Saved names start with the camera model when the photo's EXIF data has it (JPEG only), as cameras number their photos alike; this applies to every way of saving. A photo that cannot be uploaded stays in the app, to save here or upload again.
- The gallery makes its small copies itself, the first time a photo is shown, and keeps them in `SafePlace/photo-finer-thumbs/`. Save downloads the photo, or opens the share menu on iPhone and iPad. Delete moves the photo to the Google Drive trash.
- Sync merges `SafePlace/photo-finer/settings.json` with this device: the newest change of each style wins, deletions included. It runs only when the button is used.
- Folder saving never overwrites: a second run writes `name-enhanced-1.jpg` and so on.
- After saving to a folder, View saved photos opens the browser's file window there, and the picked photo in a new tab. A page cannot open a File Explorer or Finder window.
- Share appears after a run where the browser can share files (not in Firefox on a computer). It sends the photos themselves, never a ZIP, in groups of at most 10 photos or 50 MB, which is Chrome's limit. Photos that are saved already stay in page memory for it until the next run; when they add up to more than 150 MB, Share is not offered.
- Safari, and every browser on iPhone and iPad: nothing downloads by itself. The app keeps the finished bytes in page memory until they are saved and the next run starts, plus a copy in IndexedDB that survives a page reload (deleted after sharing, on Discard, or at the next run), and shows a Save button; on iPhone and iPad it opens the share sheet, with a plain download as the alternative. This avoids Safari's "WebKitBlobResource error 1", seen after AI runs; the exact cause is not confirmed. The AI worker is shut down after each batch there to free memory. See `site/lib/device.js`.
- iPhone and iPad run AI in our own WebGPU shaders (`site/lib/gpu-model.js`), which read the same ONNX files. ONNX Runtime's GPU build needs Asyncify, and Safari on iOS 26 runs out of memory while optimizing that file (https://bugs.webkit.org/show_bug.cgi?id=304810, https://github.com/microsoft/onnxruntime/issues/26827): an iPhone SE 2022 crashed at the same point every time. On that iPhone our version took 2.0 minutes for a 12.3 MP photo, against about 18 minutes per photo on the CPU. Its results match the CPU's (48 dB PSNR or more in every mode).
- ONNX Runtime on the CPU is the fallback there: without WebGPU, when a section fails twice on the GPU, or when the page crashed during the last GPU run. It lasts for one photo, then the GPU gets another try; after two failures the CPU stays until the next visit. The status line says why. The CPU engine falls back to one thread when four fail to load or a run with them is cut off, and the page refreshes once on the first visit so that threads are available.
- Runs on iPhone and iPad continue after a page reload (`site/lib/resume.js`). Without AI, the photo that was being processed starts again. With AI, each photo is processed in sections of at most about 1.5 MP, stored in IndexedDB as raw pixels; the unfinished photos and settings are stored too. A reload then costs at most one section, and the result is byte-identical to an uninterrupted run on the same engine. All of it is deleted when the run ends, is discarded, or a new one starts. The status line then says where and how the run stopped.
- Running the AI at half size was 4x faster but made clean and soft photos worse than no AI (25.4 and 26.0 dB PSNR for Finer).
- The screen is kept awake while photos are processed, where the browser allows it.
- Process runs only photos without a finished result for the current settings; when all are done the button says Process again. Results not saved yet stay available next to the new ones. On phones the save screen replaces the tools after a run. It closes once the results are saved or with Edit more, and the tick at the top opens it again.
- ZIP mode keeps all results in memory until the batch ends; archives split at 1.5 GB.
- Limits: 500 photos per list, 200 MB per file. HEIC and RAW files cannot be decoded by most browsers; for HEIC the app says so.
- To turn the Service Worker's cross-origin isolation off, set `ISOLATE = false` in `site/sw.js`.
