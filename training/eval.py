"""Scores a candidate ONNX model against the live one on the held-out test set.

Usage:
    python eval.py --pairs DATA/pairs --live ../site/models/v1/enhancer.wasm.onnx --candidate out/enhancer.fp32.onnx --out eval/v2
Uses the held-out pairs (common.is_holdout); with --clean and no held-out pairs, uses seeded degradations of held-out clean photos.
Writes report.md, scores.json and side-by-side images (bicubic | live | candidate | target).
Exit code 0 when the candidate beats the live model (higher mean PSNR, and lower mean LPIPS when lpips is installed), else 2.
"""

import argparse
import json
import random
import sys
from pathlib import Path

import numpy as np
import onnxruntime as ort
from PIL import Image

from common import is_holdout, list_images, list_pairs, load_rgb, psnr, to_array, to_image
from degrade import degrade

SCALE = 4


def fit(img, max_side):
    k = min(1.0, max_side / max(img.size))
    w = max(SCALE, int(img.width * k) // SCALE * SCALE)
    h = max(SCALE, int(img.height * k) // SCALE * SCALE)
    return img.resize((w, h), Image.BICUBIC) if (w, h) != img.size else img


def test_set(pairs_dir, clean_dir, max_side):
    """Yields (name, low_res, target) PIL images."""
    found = False
    if pairs_dir:
        for stem, source, target in list_pairs(pairs_dir, holdout=True):
            found = True
            original = fit(load_rgb(source), max_side)
            edit = load_rgb(target).resize(original.size, Image.BICUBIC)
            yield stem, original.resize((original.width // SCALE, original.height // SCALE), Image.BICUBIC), edit
    if not found and clean_dir:
        rng = random.Random(1234)
        for path in list_images(clean_dir):
            if is_holdout(path.stem):
                hr = fit(load_rgb(path), max_side)
                yield path.stem, degrade(hr, SCALE, rng), hr


def run(session, lr):
    x = to_array(lr).transpose(2, 0, 1)[None]
    return session.run(None, {session.get_inputs()[0].name: x})[0][0].transpose(1, 2, 0)


def lpips_scorer():
    try:
        import lpips
        import torch
    except ImportError:
        return None
    net = lpips.LPIPS(net="alex", verbose=False)

    def score(a, b):
        ta = torch.from_numpy(np.clip(a, 0, 1).transpose(2, 0, 1)[None] * 2 - 1).float()
        tb = torch.from_numpy(np.clip(b, 0, 1).transpose(2, 0, 1)[None] * 2 - 1).float()
        with torch.no_grad():
            return float(net(ta, tb).item())

    return score


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--pairs")
    parser.add_argument("--clean")
    parser.add_argument("--live", required=True)
    parser.add_argument("--candidate", required=True)
    parser.add_argument("--out", required=True)
    parser.add_argument("--max-side", type=int, default=1024, help="targets are reduced to this size to keep CPU runs short")
    parser.add_argument("--side-by-side", type=int, default=20, help="how many comparison images to save")
    args = parser.parse_args()

    out = Path(args.out)
    out.mkdir(parents=True, exist_ok=True)
    providers = ["CUDAExecutionProvider", "CPUExecutionProvider"] if "CUDAExecutionProvider" in ort.get_available_providers() else ["CPUExecutionProvider"]
    live = ort.InferenceSession(args.live, providers=providers)
    candidate = ort.InferenceSession(args.candidate, providers=providers)
    lp = lpips_scorer()

    rows = []
    for index, (name, lr, target) in enumerate(test_set(args.pairs, args.clean, args.max_side)):
        hr = to_array(target)
        bicubic = to_array(lr.resize(target.size, Image.BICUBIC))
        live_out = run(live, lr)
        cand_out = run(candidate, lr)
        row = {"name": name, "bicubic_psnr": psnr(bicubic, hr), "live_psnr": psnr(live_out, hr), "candidate_psnr": psnr(cand_out, hr)}
        if lp:
            row["live_lpips"] = lp(live_out, hr)
            row["candidate_lpips"] = lp(cand_out, hr)
        rows.append(row)
        if index < args.side_by_side:
            panels = [to_image(bicubic), to_image(live_out), to_image(cand_out), target]
            strip = Image.new("RGB", (target.width * 4, target.height))
            for i, panel in enumerate(panels):
                strip.paste(panel, (i * target.width, 0))
            strip.save(out / f"{index:03d}-{name}.jpg", quality=92)
        print(f"{name}: bicubic {row['bicubic_psnr']:.2f}  live {row['live_psnr']:.2f}  candidate {row['candidate_psnr']:.2f} dB")

    if not rows:
        sys.exit("no held-out images found: check --pairs or --clean")

    def mean(key):
        return float(np.mean([r[key] for r in rows])) if key in rows[0] else None

    summary = {k: mean(k) for k in ("bicubic_psnr", "live_psnr", "candidate_psnr", "live_lpips", "candidate_lpips")}
    better_psnr = summary["candidate_psnr"] > summary["live_psnr"]
    better_lpips = summary["candidate_lpips"] < summary["live_lpips"] if lp else True
    verdict = better_psnr and better_lpips
    (out / "scores.json").write_text(json.dumps({"summary": summary, "rows": rows, "candidate_wins": verdict}, indent=2), encoding="utf-8", newline="\n")

    lines = [
        "# Evaluation",
        "",
        f"Live: `{args.live}`  ",
        f"Candidate: `{args.candidate}`  ",
        f"Test images: {len(rows)} held out (never trained on)",
        "",
        "| Metric | Bicubic | Live | Candidate |",
        "| --- | --- | --- | --- |",
        f"| PSNR (dB, higher is better) | {summary['bicubic_psnr']:.2f} | {summary['live_psnr']:.2f} | {summary['candidate_psnr']:.2f} |",
    ]
    if lp:
        lines.append(f"| LPIPS (lower is better) | | {summary['live_lpips']:.4f} | {summary['candidate_lpips']:.4f} |")
    lines += [
        "",
        f"Candidate beats live on the metrics: **{'yes' if verdict else 'no'}**",
        "",
        "Release rule: also review at least 20 side-by-side images (bicubic | live | candidate | target) before releasing.",
    ]
    (out / "report.md").write_text("\n".join(lines) + "\n", encoding="utf-8", newline="\n")
    print("\n".join(lines))
    sys.exit(0 if verdict else 2)


if __name__ == "__main__":
    main()
