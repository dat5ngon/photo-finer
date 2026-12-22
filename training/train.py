"""Fine-tunes the compact Real-ESRGAN model on our photo pairs and/or synthetic degradations.

Usage:
    python train.py --base weights/realesr-general-x4v3.pth --pairs DATA/pairs --clean DATA/clean --out runs/v2
Writes runs/v2/best.pth (best held-out PSNR), last.pth and periodic ckpt_STEP.pth.
The 10% held-out split (common.is_holdout) is never trained on.
"""

import argparse
import json
import math
import random
import time
from pathlib import Path

import numpy as np
import torch
from PIL import Image
from torch import nn
from torch.nn import functional as F
from torch.utils.data import ConcatDataset, DataLoader, Dataset

from common import is_holdout, list_images, list_pairs, load_rgb, psnr, to_array
from degrade import degrade
from model import load_model

SCALE = 4


def to_tensor(img):
    return torch.from_numpy(to_array(img).transpose(2, 0, 1).copy())


def random_crop_box(width, height, patch, rng):
    x = rng.randrange(0, (width - patch) // SCALE + 1) * SCALE
    y = rng.randrange(0, (height - patch) // SCALE + 1) * SCALE
    return (x, y, x + patch, y + patch)


def ensure_min_size(img, patch):
    if min(img.size) >= patch:
        return img
    k = patch / min(img.size)
    return img.resize((math.ceil(img.width * k), math.ceil(img.height * k)), Image.BICUBIC)


def augment(lr, hr, rng):
    """Same random flip and rotation for both tensors (CHW)."""
    if rng.random() < 0.5:
        lr, hr = lr.flip(-1), hr.flip(-1)
    if rng.random() < 0.5:
        lr, hr = lr.flip(-2), hr.flip(-2)
    k = rng.randrange(4)
    return torch.rot90(lr, k, (1, 2)), torch.rot90(hr, k, (1, 2))


class PairPatches(Dataset):
    """Original -> ideal edit. Input is the original's patch at 1/4 size; target is the edit's patch."""

    def __init__(self, pairs, patch):
        self.pairs = pairs
        self.patch = patch

    def __len__(self):
        return len(self.pairs)

    def __getitem__(self, index):
        rng = random.Random()
        _, source, target = self.pairs[index]
        original = ensure_min_size(load_rgb(source), self.patch)
        edit = load_rgb(target)
        if edit.size != original.size:
            edit = edit.resize(original.size, Image.BICUBIC)
        box = random_crop_box(original.width, original.height, self.patch, rng)
        lr = original.crop(box).resize((self.patch // SCALE,) * 2, Image.BICUBIC)
        return augment(to_tensor(lr), to_tensor(edit.crop(box)), rng)


class SyntheticPatches(Dataset):
    """Clean photo -> itself, with the input degraded (blur, downscale, noise, JPEG)."""

    def __init__(self, files, patch, repeat):
        self.files = files
        self.patch = patch
        self.repeat = repeat

    def __len__(self):
        return len(self.files) * self.repeat

    def __getitem__(self, index):
        rng = random.Random()
        img = ensure_min_size(load_rgb(self.files[index % len(self.files)]), self.patch)
        hr = img.crop(random_crop_box(img.width, img.height, self.patch, rng))
        return augment(to_tensor(degrade(hr, SCALE, rng)), to_tensor(hr), rng)


class PerceptualLoss(nn.Module):
    """L1 between VGG19 features (the Real-ESRGAN layer set: conv1_2 ... conv5_4)."""

    LAYERS = {2: 0.1, 7: 0.1, 16: 1.0, 25: 1.0, 34: 1.0}

    def __init__(self, pretrained=True):
        super().__init__()
        from torchvision.models import VGG19_Weights, vgg19

        features = vgg19(weights=VGG19_Weights.IMAGENET1K_V1 if pretrained else None).features[: max(self.LAYERS) + 1]
        for param in features.parameters():
            param.requires_grad_(False)
        self.features = features.eval()
        self.register_buffer("mean", torch.tensor([0.485, 0.456, 0.406]).view(1, 3, 1, 1))
        self.register_buffer("std", torch.tensor([0.229, 0.224, 0.225]).view(1, 3, 1, 1))

    def forward(self, x, y):
        x = (x - self.mean) / self.std
        y = (y - self.mean) / self.std
        loss = 0.0
        for i, layer in enumerate(self.features):
            x, y = layer(x), layer(y)
            if i in self.LAYERS:
                loss = loss + self.LAYERS[i] * F.l1_loss(x, y)
        return loss


def validation_set(pairs_dir, clean_dir, patch, limit=16):
    """Fixed held-out patches: center crops of test pairs, else seeded degradations of held-out clean photos."""
    samples = []
    if pairs_dir:
        for _, source, target in list_pairs(pairs_dir, holdout=True)[:limit]:
            original = ensure_min_size(load_rgb(source), patch)
            edit = load_rgb(target).resize(original.size, Image.BICUBIC)
            x = (original.width - patch) // 2 // SCALE * SCALE
            y = (original.height - patch) // 2 // SCALE * SCALE
            box = (x, y, x + patch, y + patch)
            samples.append((to_tensor(original.crop(box).resize((patch // SCALE,) * 2, Image.BICUBIC)), to_tensor(edit.crop(box))))
    if not samples and clean_dir:
        rng = random.Random(1234)
        for path in [p for p in list_images(clean_dir) if is_holdout(p.stem)][:limit]:
            img = ensure_min_size(load_rgb(path), patch)
            x = (img.width - patch) // 2 // SCALE * SCALE
            y = (img.height - patch) // 2 // SCALE * SCALE
            hr = img.crop((x, y, x + patch, y + patch))
            samples.append((to_tensor(degrade(hr, SCALE, rng)), to_tensor(hr)))
    return samples


@torch.no_grad()
def validate(model, samples, device):
    model.eval()
    scores = [psnr(model(lr[None].to(device)).clamp(0, 1)[0].cpu().numpy(), hr.numpy()) for lr, hr in samples]
    model.train()
    return float(np.mean(scores)) if scores else float("nan")


def endless(loader):
    while True:
        yield from loader


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--base", required=True, help="starting weights (.pth)")
    parser.add_argument("--pairs", help="folder with inputs/ and targets/")
    parser.add_argument("--clean", help="folder of clean photos for synthetic pairs")
    parser.add_argument("--synthetic-repeat", type=int, default=4, help="samples per clean photo per epoch")
    parser.add_argument("--out", required=True)
    parser.add_argument("--steps", type=int, default=10000)
    parser.add_argument("--lr", type=float, default=1e-4)
    parser.add_argument("--batch", type=int, default=12)
    parser.add_argument("--patch", type=int, default=256, help="target patch size; input patches are 1/4")
    parser.add_argument("--perceptual", type=float, default=1.0, help="perceptual loss weight; 0 turns it off")
    parser.add_argument("--no-vgg-weights", action="store_true", help="random VGG weights, only for smoke tests")
    parser.add_argument("--workers", type=int, default=2)
    parser.add_argument("--log-every", type=int, default=50)
    parser.add_argument("--val-every", type=int, default=500)
    parser.add_argument("--save-every", type=int, default=2000)
    args = parser.parse_args()

    if args.patch % SCALE:
        raise SystemExit(f"--patch must be a multiple of {SCALE}")
    datasets = []
    if args.pairs:
        pairs = list_pairs(args.pairs, holdout=False)
        print(f"pairs: {len(pairs)} for training, {len(list_pairs(args.pairs, holdout=True))} held out")
        if pairs:
            datasets.append(PairPatches(pairs, args.patch))
    if args.clean:
        clean = [p for p in list_images(args.clean) if not is_holdout(p.stem)]
        print(f"clean photos: {len(clean)} for synthetic pairs")
        if clean:
            datasets.append(SyntheticPatches(clean, args.patch, args.synthetic_repeat))
    if not datasets:
        raise SystemExit("no training data: give --pairs and/or --clean with images in them")

    device = "cuda" if torch.cuda.is_available() else "cpu"
    out = Path(args.out)
    out.mkdir(parents=True, exist_ok=True)
    (out / "args.json").write_text(json.dumps(vars(args), indent=2), encoding="utf-8")

    model = load_model(args.base, device).train()
    perceptual = PerceptualLoss(pretrained=not args.no_vgg_weights).to(device) if args.perceptual > 0 else None
    optimizer = torch.optim.Adam(model.parameters(), lr=args.lr, betas=(0.9, 0.99))
    scheduler = torch.optim.lr_scheduler.CosineAnnealingLR(optimizer, T_max=args.steps, eta_min=args.lr * 0.1)
    use_amp = device == "cuda"
    scaler = torch.amp.GradScaler("cuda", enabled=use_amp)

    loader = DataLoader(
        ConcatDataset(datasets),
        batch_size=args.batch,
        shuffle=True,
        num_workers=args.workers,
        drop_last=len(ConcatDataset(datasets)) >= args.batch,
        persistent_workers=args.workers > 0,
    )
    batches = endless(loader)
    val_samples = validation_set(args.pairs, args.clean, args.patch)
    best = validate(model, val_samples, device)
    print(f"device {device}; base model held-out PSNR {best:.2f} dB on {len(val_samples)} patches")

    started = time.time()
    for step in range(1, args.steps + 1):
        lr_img, hr_img = (t.to(device, non_blocking=True) for t in next(batches))
        with torch.autocast(device_type="cuda", dtype=torch.float16, enabled=use_amp):
            output = model(lr_img)
            loss = F.l1_loss(output, hr_img)
            if perceptual is not None:
                loss = loss + args.perceptual * perceptual(output.float(), hr_img)
        optimizer.zero_grad(set_to_none=True)
        scaler.scale(loss).backward()
        scaler.step(optimizer)
        scaler.update()
        scheduler.step()

        if step % args.log_every == 0 or step == args.steps:
            rate = step / (time.time() - started)
            print(f"step {step}/{args.steps}  loss {loss.item():.4f}  lr {scheduler.get_last_lr()[0]:.2e}  {rate:.2f} it/s")
        if val_samples and (step % args.val_every == 0 or step == args.steps):
            score = validate(model, val_samples, device)
            print(f"step {step}: held-out PSNR {score:.2f} dB (best {best:.2f})")
            if score > best:
                best = score
                torch.save({"params": model.state_dict(), "step": step, "val_psnr": score}, out / "best.pth")
        if step % args.save_every == 0:
            torch.save({"params": model.state_dict(), "step": step}, out / f"ckpt_{step}.pth")

    torch.save({"params": model.state_dict(), "step": args.steps}, out / "last.pth")
    if val_samples and not (out / "best.pth").exists():
        print("No step beat the base model on the held-out patches; best.pth not written. Check the data before releasing.")
    print(f"done in {(time.time() - started) / 60:.1f} min; checkpoints in {out}")


if __name__ == "__main__":
    main()
