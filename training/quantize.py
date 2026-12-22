"""Makes the browser variants of an fp32 ONNX model and reports how far each drifts from it.

- fp16 with fp32 inputs and outputs, for WebGPU.
- int8 (static, QDQ, calibrated on photo patches), for the WASM fallback.

Usage: python quantize.py MODEL.onnx OUT_DIR [--calib DIR_OF_PHOTOS]
Writes OUT_DIR/enhancer.fp16.onnx and OUT_DIR/enhancer.int8.onnx and prints PSNR of each against fp32.
"""

import argparse
import random
from pathlib import Path

import numpy as np
import onnx
import onnxruntime as ort
from onnxconverter_common import float16
from onnxruntime.quantization import CalibrationDataReader, QuantFormat, QuantType, quantize_static
from PIL import Image

PATCH = 64
CALIB_PATCHES = 32
IMAGE_TYPES = {".jpg", ".jpeg", ".png", ".webp"}


def photo_patches(folder, count, seed=0):
    rng = random.Random(seed)
    files = sorted(p for p in Path(folder).rglob("*") if p.suffix.lower() in IMAGE_TYPES) if folder else []
    patches = []
    for i in range(count):
        if files:
            img = Image.open(files[i % len(files)]).convert("RGB")
            x = rng.randint(0, max(0, img.width - PATCH))
            y = rng.randint(0, max(0, img.height - PATCH))
            arr = np.asarray(img.crop((x, y, x + PATCH, y + PATCH)), dtype=np.float32) / 255.0
        else:
            # Smooth random fields: closer to photo statistics than white noise.
            base = np.random.default_rng(seed + i).random((8, 8, 3), dtype=np.float32)
            arr = np.asarray(Image.fromarray((base * 255).astype(np.uint8)).resize((PATCH, PATCH), Image.BICUBIC), dtype=np.float32) / 255.0
        patches.append(arr.transpose(2, 0, 1)[None])
    return patches


class PatchReader(CalibrationDataReader):
    def __init__(self, patches):
        self._iter = iter([{"input": p} for p in patches])

    def get_next(self):
        return next(self._iter, None)


def psnr(a, b):
    mse = float(np.mean((np.clip(a, 0, 1) - np.clip(b, 0, 1)) ** 2))
    return float("inf") if mse == 0 else 10 * np.log10(1.0 / mse)


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("model")
    parser.add_argument("out_dir")
    parser.add_argument("--calib", help="folder of photos for int8 calibration and the drift check")
    args = parser.parse_args()

    out = Path(args.out_dir)
    out.mkdir(parents=True, exist_ok=True)
    fp16_path = out / "enhancer.fp16.onnx"
    int8_path = out / "enhancer.int8.onnx"

    fp16 = float16.convert_float_to_float16(onnx.load(args.model), keep_io_types=True)
    onnx.save(fp16, fp16_path)

    quantize_static(
        args.model,
        int8_path,
        PatchReader(photo_patches(args.calib, CALIB_PATCHES)),
        quant_format=QuantFormat.QDQ,
        activation_type=QuantType.QUInt8,
        weight_type=QuantType.QInt8,
        per_channel=True,
    )

    test = photo_patches(args.calib, 4, seed=99)
    ref = ort.InferenceSession(args.model, providers=["CPUExecutionProvider"])
    for path in (fp16_path, int8_path):
        session = ort.InferenceSession(str(path), providers=["CPUExecutionProvider"])
        scores = [psnr(ref.run(None, {"input": p})[0], session.run(None, {"input": p})[0]) for p in test]
        size_mb = path.stat().st_size / 1e6
        print(f"{path.name}: {size_mb:.1f} MB, PSNR vs fp32 {min(scores):.1f} dB (worst of {len(scores)})")
    print("Rule of thumb: below 35 dB the difference can be visible; ship fp32 for that backend instead.")


if __name__ == "__main__":
    main()
