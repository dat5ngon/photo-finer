"""Mixes two checkpoints of the same network, the way Real-ESRGAN sets its denoise strength.

Usage: python blend.py STRONG.pth WEAK.pth OUT.pth --strength 0.5
strength 1 gives STRONG (removes the most noise), 0 gives WEAK (keeps the most detail).
"""

import argparse

import torch

from model import load_model


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("strong")
    parser.add_argument("weak")
    parser.add_argument("output")
    parser.add_argument("--strength", type=float, required=True)
    args = parser.parse_args()
    if not 0 <= args.strength <= 1:
        parser.error("--strength must be between 0 and 1")

    strong = load_model(args.strong).state_dict()
    weak = load_model(args.weak).state_dict()
    torch.save({"params": {k: args.strength * strong[k] + (1 - args.strength) * weak[k] for k in strong}}, args.output)
    print(f"wrote {args.output} at strength {args.strength}")


if __name__ == "__main__":
    main()
