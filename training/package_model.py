"""Copies model files into site/models/VERSION/ and records them in site/models/manifest.json.

A published version folder never changes: the script refuses to overwrite one.

Usage: python package_model.py v3 --webgpu enhancer.fp16.onnx --wasm enhancer.fp32.onnx --notes "First fine-tune"
Optional variants, used by Smart Finer ("finer") and Smart Denoise Light ("light"):
    --variant finer finer.fp16.onnx finer.fp32.onnx --variant light light.fp16.onnx light.fp32.onnx
"""

import argparse
import hashlib
import json
import re
import shutil
import sys
from datetime import date
from pathlib import Path

SITE_MODELS = Path(__file__).resolve().parent.parent / "site" / "models"
MANIFEST = SITE_MODELS / "manifest.json"
MAX_LIVE_VERSIONS = 3
VARIANTS = ("finer", "light")


def sha256(path):
    digest = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            digest.update(chunk)
    return digest.hexdigest()


def add_files(version, target, stem, webgpu, wasm):
    files = {}
    for backend, source in (("webgpu", webgpu), ("wasm", wasm)):
        name = f"{stem}.{backend}.onnx"
        shutil.copyfile(source, target / name)
        files[backend] = {"path": f"{version}/{name}", "bytes": (target / name).stat().st_size, "sha256": sha256(target / name)}
    return files


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("version", help="folder name, such as v3")
    parser.add_argument("--webgpu", required=True, help="model file for WebGPU (fp16 or fp32)")
    parser.add_argument("--wasm", required=True, help="model file for the WASM fallback (int8 or fp32)")
    parser.add_argument("--variant", nargs=3, action="append", default=[], metavar=("NAME", "WEBGPU", "WASM"))
    parser.add_argument("--scale", type=int, default=4, help="upscale factor of the network")
    parser.add_argument("--notes", default="", help="one line shown in the app's version list")
    parser.add_argument("--no-current", action="store_true", help="add the version without making it the default")
    args = parser.parse_args()

    if not re.fullmatch(r"v\d+", args.version):
        sys.exit("version must look like v1, v2, ...")
    names = [v[0] for v in args.variant]
    if len(set(names)) != len(names) or not set(names) <= set(VARIANTS):
        sys.exit(f"variant names must be unique and one of: {', '.join(VARIANTS)}")
    missing = [p for p in [args.webgpu, args.wasm, *(f for v in args.variant for f in v[1:])] if not Path(p).is_file()]
    if missing:
        sys.exit(f"file not found: {', '.join(missing)}")
    target = SITE_MODELS / args.version
    if target.exists():
        sys.exit(f"{target} already exists; published versions never change. Use the next version number.")

    manifest = json.loads(MANIFEST.read_text(encoding="utf-8")) if MANIFEST.exists() else {"current": None, "versions": []}

    target.mkdir(parents=True)
    entry = {
        "id": args.version,
        "scale": args.scale,
        "released": date.today().isoformat(),
        "notes": args.notes,
        "files": add_files(args.version, target, "enhancer", args.webgpu, args.wasm),
    }
    if args.variant:
        entry["variants"] = {name: add_files(args.version, target, name, webgpu, wasm) for name, webgpu, wasm in args.variant}

    manifest["versions"] = [v for v in manifest["versions"] if v["id"] != args.version]
    manifest["versions"].insert(0, entry)
    if not args.no_current or manifest["current"] is None:
        manifest["current"] = args.version

    MANIFEST.write_text(json.dumps(manifest, indent=2) + "\n", encoding="utf-8", newline="\n")
    print(json.dumps(entry, indent=2))
    if len(manifest["versions"]) > MAX_LIVE_VERSIONS:
        oldest = manifest["versions"][-1]["id"]
        print(f"Note: {len(manifest['versions'])} versions are live. GitHub Pages has a 1 GB limit; consider removing {oldest}.")


if __name__ == "__main__":
    main()
