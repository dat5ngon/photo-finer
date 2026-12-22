# Photo enhancer

Browser-only photo enhancer. Photos never leave the device. Plan: `ideas/Client-side photo enhancer plan.md`.

## Status

Phase 1 (core editor): single photo, WebGL2 adjustments (exposure, contrast, saturation, sharpen, denoise), live preview, full-resolution download as JPEG or WebP.

## Run locally

```powershell
python -m http.server 8080 --directory site
```

Then open http://localhost:8080. A local server is needed because the app uses ES modules.

## Layout

- `site/` is published to GitHub Pages by `.github/workflows/deploy-pages.yml`.
- `site/gl/renderer.js` holds the WebGL2 pipeline; `site/shaders/` holds the GLSL source.
- `training/` and `data/` (later phases) are never published.

## Notes

- Preview renders a screen-sized copy; export renders the full image. Sharpen and denoise work in pixels, so the preview shows them weaker than the export on large photos.
- Images larger than the GPU's max texture size are downscaled on export, and the app says so.
