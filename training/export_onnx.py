"""Exports a checkpoint to ONNX with dynamic height and width, then checks it against PyTorch.

Usage: python export_onnx.py CHECKPOINT.pth OUT.onnx
"""

import argparse
import sys

import numpy as np
import onnx
import onnxruntime as ort
import torch

from model import load_model

OPSET = 17


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("checkpoint")
    parser.add_argument("output")
    parser.add_argument("--no-simplify", action="store_true", help="skip onnxsim even when it is installed")
    args = parser.parse_args()

    model = load_model(args.checkpoint)
    dummy = torch.rand(1, 3, 64, 64)
    torch.onnx.export(
        model,
        dummy,
        args.output,
        input_names=["input"],
        output_names=["output"],
        dynamic_axes={"input": {2: "height", 3: "width"}, "output": {2: "out_height", 3: "out_width"}},
        opset_version=OPSET,
        dynamo=False,
    )

    if not args.no_simplify:
        try:
            from onnxsim import simplify

            simplified, ok = simplify(onnx.load(args.output))
            if ok:
                onnx.save(simplified, args.output)
                print("onnxsim: simplified")
        except ImportError:
            print("onnxsim not installed; skipped")

    onnx.checker.check_model(onnx.load(args.output))

    # Compare at a size different from the export dummy to prove the dynamic axes work.
    sample = torch.rand(1, 3, 48, 80)
    with torch.no_grad():
        expected = model(sample).numpy()
    session = ort.InferenceSession(args.output, providers=["CPUExecutionProvider"])
    actual = session.run(None, {"input": sample.numpy()})[0]
    max_diff = float(np.abs(expected - actual).max())
    print(f"output shape {actual.shape}, max abs diff vs PyTorch {max_diff:.2e}")
    if actual.shape != (1, 3, 192, 320) or max_diff > 1e-3:
        sys.exit("ONNX output does not match PyTorch")


if __name__ == "__main__":
    main()
