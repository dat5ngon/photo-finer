"""Synthetic degradations: turn a clean photo into the soft, noisy, compressed low-res input the model must restore.

Usage (preview): python degrade.py CLEAN_DIR OUT_DIR [--count 8]
"""

import argparse
import io
import random
from pathlib import Path

import numpy as np
from PIL import Image, ImageFilter

from common import list_images, load_rgb

RESAMPLERS = [Image.BICUBIC, Image.BILINEAR, Image.BOX, Image.LANCZOS]


def degrade(hr, scale=4, rng=random):
    """hr: PIL RGB whose sides are multiples of scale. Returns the low-res PIL RGB, size hr.size / scale."""
    img = hr
    if rng.random() < 0.7:
        img = img.filter(ImageFilter.GaussianBlur(rng.uniform(0.2, 2.0)))
    img = img.resize((hr.width // scale, hr.height // scale), rng.choice(RESAMPLERS))
    if rng.random() < 0.6:
        arr = np.asarray(img, dtype=np.float32)
        sigma = rng.uniform(1, 12)
        if rng.random() < 0.5:
            noise = np.random.default_rng(rng.randrange(1 << 30)).normal(0, sigma, arr.shape[:2])[..., None]
        else:
            noise = np.random.default_rng(rng.randrange(1 << 30)).normal(0, sigma, arr.shape)
        img = Image.fromarray(np.clip(arr + noise, 0, 255).astype(np.uint8))
    if rng.random() < 0.8:
        buffer = io.BytesIO()
        img.save(buffer, "JPEG", quality=rng.randint(30, 95))
        buffer.seek(0)
        img = Image.open(buffer).convert("RGB")
    return img


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("clean_dir")
    parser.add_argument("out_dir")
    parser.add_argument("--count", type=int, default=8)
    args = parser.parse_args()

    out = Path(args.out_dir)
    out.mkdir(parents=True, exist_ok=True)
    rng = random.Random(0)
    for path in list_images(args.clean_dir)[: args.count]:
        hr = load_rgb(path)
        hr = hr.crop((0, 0, hr.width - hr.width % 4, hr.height - hr.height % 4))
        lr = degrade(hr, rng=rng)
        lr.resize(hr.size, Image.NEAREST).save(out / f"{path.stem}-degraded.png")
        print(f"{path.name}: {hr.size} -> {lr.size}")


if __name__ == "__main__":
    main()
