# Training tools

Never published: GitHub Pages deploys only `site/`. Training photos never go into Git.

## Files

| File | Does |
| --- | --- |
| `finetune.ipynb` | Colab notebook: the whole flow below on a free GPU |
| `model.py` | SRVGGNetCompact (Real-ESRGAN compact) without the basicsr dependency |
| `common.py` | Pair listing, the fixed 10% held-out split, image helpers |
| `degrade.py` | Synthetic degradations (blur, downscale, noise, JPEG) |
| `train.py` | Fine-tuning with L1 + VGG perceptual loss; keeps the best held-out checkpoint |
| `eval.py` | Live vs candidate on held-out photos: PSNR, LPIPS if installed, side-by-side images |
| `export_onnx.py` | Checkpoint to ONNX, checked against PyTorch |
| `quantize.py` | fp16 and int8 variants, with drift from fp32 |
| `package_model.py` | Copies a version into `site/models/vN/` and updates `manifest.json` |

## Data layout

```text
photo-enhancer-data/            private Google Drive folder or private Hugging Face dataset
  pairs/inputs/IMG_0001.jpg     original photo
  pairs/targets/IMG_0001.jpg    ideal edit, same name and size
  clean/...                     clean photos for synthetic pairs (optional)
```

The held-out test set is every name whose SHA-1 falls in the first 10% (`common.is_holdout`). No files move, and adding photos never shifts an existing photo between train and test.

## Release flow

1. Train: in Colab run `finetune.ipynb`, or locally with a GPU:
   `python train.py --base weights/realesr-general-x4v3.pth --pairs DATA/pairs --clean DATA/clean --out runs/v2`
2. Export: `python export_onnx.py runs/v2/best.pth out/enhancer.fp32.onnx`
3. Evaluate: `python eval.py --pairs DATA/pairs --live ../site/models/v1/enhancer.wasm.onnx --candidate out/enhancer.fp32.onnx --out runs/v2/eval`
   Exit code 0 means the candidate beat the live model on the metrics. Then review at least 20 side-by-side images.
4. Quantize: `python quantize.py out/enhancer.fp32.onnx out --calib DATA/clean`, then rerun step 3 on `out/enhancer.fp16.onnx`.
5. Package: `python package_model.py v2 --webgpu out/enhancer.fp16.onnx --wasm out/enhancer.fp32.onnx --notes "What changed"`
6. Open a pull request with `site/models/`. Merging to `main` deploys Pages.

Release rule from the plan: ship only when the candidate beats the live version on the test set and on a visual review of at least 20 photos.

## Local setup (CPU)

```powershell
python -m venv training\.venv
training\.venv\Scripts\python -m pip install torch==2.16.0 torchvision==0.29.2 --index-url https://download.pytorch.org/whl/cpu
training\.venv\Scripts\python -m pip install -r training\requirements.txt
```

Base weights for v1: `realesr-general-x4v3.pth` from https://github.com/xinntao/Real-ESRGAN/releases/tag/v0.2.5.0 (BSD-3-Clause), saved to `weights/` (git-ignored). SHA-256 `8dc7edb9ac80ccdc30c3a5dca6616509367f05fbc184ad95b731f05bece96292`.

## Tested

A CPU smoke test (40 generated pairs, 20 steps, 64 px patches) ran train, export, eval and the release gate end to end. No real fine-tune has run yet: that needs our photo pairs.
