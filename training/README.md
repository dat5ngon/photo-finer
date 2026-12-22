# Training tools

Never published: GitHub Pages deploys only `site/`.

## Setup (local, CPU)

```powershell
python -m venv training\.venv
training\.venv\Scripts\python -m pip install torch --index-url https://download.pytorch.org/whl/cpu
training\.venv\Scripts\python -m pip install onnx onnxruntime onnxsim onnxconverter-common numpy pillow
```

## Release a model version

```powershell
cd training
.venv\Scripts\python export_onnx.py weights\model.pth out\enhancer.fp32.onnx
.venv\Scripts\python quantize.py out\enhancer.fp32.onnx out --calib path\to\photos
.venv\Scripts\python package_model.py v2 --webgpu out\enhancer.fp16.onnx --wasm out\enhancer.fp32.onnx --notes "What changed"
```

- `export_onnx.py` checks the ONNX output against PyTorch at a second size, so the dynamic height and width are proven.
- `quantize.py` prints PSNR of each variant against fp32. Below about 35 dB, ship fp32 for that backend.
- `package_model.py` copies the files into `site/models/vN/` and updates `manifest.json` with sizes and SHA-256 hashes. It refuses to overwrite a published version.

Base weights for v1: `realesr-general-x4v3.pth` from https://github.com/xinntao/Real-ESRGAN/releases/tag/v0.2.5.0 (BSD-3-Clause), saved to `weights/` (git-ignored).
