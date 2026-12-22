# Models

`manifest.json` lists the published versions; the app loads `current` unless the user picked another in the Model list.

- Each `vN/` folder is immutable once published. `training/package_model.py` refuses to overwrite one.
- `enhancer.webgpu.onnx` is fp16 with fp32 inputs and outputs. `enhancer.wasm.onnx` is fp32 and also serves WebGPU devices without the `shader-f16` feature.
- The app checks each file's size and SHA-256 against the manifest before loading it.
- Keep at most 3 versions live (GitHub Pages 1 GB limit). Removing a version from the manifest makes the Service Worker drop its cached files.

## v2

The v1 model unchanged (`enhancer.*`), plus two variants from the same release (BSD-3-Clause):

- `finer.*`: `realesr-general-wdn-x4v3`, which keeps more detail and noise. Source weights SHA-256: `1641f8c4464b9f097c9fdda5589273713f67cf59f3d909e0bd688f0cee269dca`.
- `light.*`: an even blend of the two sets of weights, made by `training/blend.py`.

The app downloads a variant only when its mode is used.

## v1

Unchanged `realesr-general-x4v3` from Real-ESRGAN v0.2.5.0 (BSD-3-Clause, Copyright (c) 2021 Xintao Wang), exported to ONNX by `training/export_onnx.py`. Source weights SHA-256: `8dc7edb9ac80ccdc30c3a5dca6616509367f05fbc184ad95b731f05bece96292`.
