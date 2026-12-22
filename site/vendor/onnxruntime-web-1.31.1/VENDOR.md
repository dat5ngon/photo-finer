# onnxruntime-web 1.31.1

- Source: npm package `onnxruntime-web@1.31.1` from https://registry.npmjs.org/
- Package integrity: `sha512-5GeH+bWQ+HxM10z7erGlsWqryrwMbSvm/1tkIsKTT48g0fI19VXVVC435t4t7VsPdSQeS7NmuZPXrQ73k82URw==`
- License: MIT, Copyright (c) Microsoft Corporation (https://github.com/microsoft/onnxruntime/blob/main/LICENSE)
- Files: copied unchanged from `dist/`; `SHA256SUMS` lists their hashes.

| File | Used for |
| --- | --- |
| `ort.webgpu.min.mjs` + `ort-wasm-simd-threaded.asyncify.*` | Browsers with WebGPU |
| `ort.wasm.min.mjs` + `ort-wasm-simd-threaded.*` | WASM fallback |

To upgrade: add a new `onnxruntime-web-X.Y.Z/` folder, update `ORT_DIR` in `site/workers/ai.worker.js` and the precache list in `site/sw.js`, then delete this folder.
