"""Shared data helpers for train.py and eval.py.

Pairs live in a folder with two subfolders and matching file names (extensions may differ):
    pairs/inputs/IMG_0001.jpg   the original photo
    pairs/targets/IMG_0001.jpg  the edit we consider ideal, same size as the original
Clean photos for synthetic pairs sit in any folder tree.
"""

import hashlib
from pathlib import Path

import numpy as np
from PIL import Image, ImageOps

IMAGE_TYPES = {".jpg", ".jpeg", ".png", ".webp", ".tif", ".tiff"}
HOLDOUT_PERCENT = 10


def list_images(folder):
    return sorted(p for p in Path(folder).rglob("*") if p.suffix.lower() in IMAGE_TYPES)


def is_holdout(stem):
    """Fixed 10% test split by name hash: stable when pairs are added later, and no files move."""
    return int(hashlib.sha1(stem.encode("utf-8")).hexdigest(), 16) % 100 < HOLDOUT_PERCENT


def list_pairs(root, holdout):
    """Returns [(stem, input_path, target_path)] for the training split (holdout=False) or the test split (True)."""
    root = Path(root)
    targets = {p.stem: p for p in list_images(root / "targets")}
    pairs = []
    for source in list_images(root / "inputs"):
        target = targets.get(source.stem)
        if target is not None and is_holdout(source.stem) == holdout:
            pairs.append((source.stem, source, target))
    return pairs


def load_rgb(path):
    """Loads a photo upright (EXIF orientation applied) as RGB."""
    with Image.open(path) as img:
        return ImageOps.exif_transpose(img).convert("RGB")


def to_array(img):
    """PIL RGB -> float32 HWC in 0..1."""
    return np.asarray(img, dtype=np.float32) / 255.0


def to_image(arr):
    """float HWC or CHW in 0..1 -> PIL RGB."""
    if arr.ndim == 3 and arr.shape[0] == 3 and arr.shape[2] != 3:
        arr = arr.transpose(1, 2, 0)
    return Image.fromarray((np.clip(arr, 0, 1) * 255 + 0.5).astype(np.uint8))


def psnr(a, b):
    mse = float(np.mean((np.clip(a, 0, 1) - np.clip(b, 0, 1)) ** 2))
    return float("inf") if mse == 0 else 10 * np.log10(1.0 / mse)
