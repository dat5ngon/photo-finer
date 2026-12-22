"""SRVGGNetCompact, the network behind realesr-general-x4v3.

Same layer layout as Real-ESRGAN (BSD-3-Clause, Xintao Wang), so its weights load unchanged.
Defined here to avoid the basicsr dependency, which often breaks with new torchvision releases.
"""

import torch
from torch import nn
from torch.nn import functional as F


class SRVGGNetCompact(nn.Module):
    def __init__(self, num_in_ch=3, num_out_ch=3, num_feat=64, num_conv=32, upscale=4):
        super().__init__()
        self.upscale = upscale
        self.body = nn.ModuleList()
        self.body.append(nn.Conv2d(num_in_ch, num_feat, 3, 1, 1))
        self.body.append(nn.PReLU(num_parameters=num_feat))
        for _ in range(num_conv):
            self.body.append(nn.Conv2d(num_feat, num_feat, 3, 1, 1))
            self.body.append(nn.PReLU(num_parameters=num_feat))
        self.body.append(nn.Conv2d(num_feat, num_out_ch * upscale * upscale, 3, 1, 1))
        self.upsampler = nn.PixelShuffle(upscale)

    def forward(self, x):
        out = x
        for layer in self.body:
            out = layer(out)
        out = self.upsampler(out)
        # The network learns the residual over a nearest-neighbour upscale.
        return out + F.interpolate(x, scale_factor=self.upscale, mode="nearest")


def load_model(checkpoint_path, device="cpu"):
    """Loads a Real-ESRGAN release .pth or a checkpoint saved by train.py."""
    model = SRVGGNetCompact()
    state = torch.load(checkpoint_path, map_location=device, weights_only=True)
    for key in ("params_ema", "params", "model"):
        if isinstance(state, dict) and key in state:
            state = state[key]
            break
    model.load_state_dict(state, strict=True)
    return model.eval().to(device)
