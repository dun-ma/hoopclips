"""Rebuild the optional printed-score models from synthetic typography."""
import argparse
import base64
import hashlib
import json
from pathlib import Path
import urllib.request

import matplotlib
import numpy as np
from PIL import Image, ImageDraw, ImageFont
from scipy.ndimage import gaussian_filter
import torch
from torch import nn

EXTRA_FONTS = {
    "anton/Anton-Regular.ttf": "a4ba3a92350ebb031da0cb47630ac49eb265082ca1bc0450442f4a83ab947cab",
    "archivoblack/ArchivoBlack-Regular.ttf": "dd9a89a019b4849f66ab75455fe7bdf931311042cbb0f0f97acc061539703180",
    "barlow/Barlow-ExtraBold.ttf": "5234d91030e1bb89525cbaccc4386892c3fe005a0582c705264ce3572d96a1a1",
    "barlowcondensed/BarlowCondensed-Black.ttf": "e74b750df582c608f35db467b711b2b60d2217618e85e60b72b42dfd00446cab",
}
BASE_FONTS = ["DejaVuSans-Bold", "DejaVuSans", "DejaVuSansMono-Bold",
              "DejaVuSerif-Bold", "DejaVuSans-BoldOblique"]
BILINEAR = Image.Resampling.BILINEAR


def font_paths(cache_dir):
    cache_dir.mkdir(parents=True, exist_ok=True)
    paths = []
    for relative, digest in EXTRA_FONTS.items():
        target = cache_dir / Path(relative).name
        if not target.exists():
            url = "https://raw.githubusercontent.com/google/fonts/main/ofl/" + relative
            with urllib.request.urlopen(url, timeout=30) as response:
                data = response.read()
        else:
            data = target.read_bytes()
        if hashlib.sha256(data).hexdigest() != digest:
            raise RuntimeError(f"Unexpected font revision: {target.name}")
        if not target.exists():
            target.write_bytes(data)
        paths.append(target)
    base = Path(matplotlib.get_data_path()) / "fonts" / "ttf"
    return [base / (name + ".ttf") for name in BASE_FONTS], sorted(paths)


def make_samples(fonts, extended):
    rng = np.random.default_rng(23)
    strokes = 3 if extended else 2
    atlas = {}
    for number in range(151):
        for index, font in enumerate(fonts):
            for stroke in range(strokes):
                canvas = Image.new("L", (135, 64))
                ImageDraw.Draw(canvas).text((4, 0), str(number), font=font, fill=255,
                                            stroke_width=stroke, stroke_fill=255)
                atlas[number, index, stroke] = canvas.crop(canvas.getbbox())

    count = 86000 if extended else 57000
    pixels = np.empty((count, 16, 32), dtype=np.uint8)
    labels = np.empty((count, 3), dtype=np.int64)
    for row in range(count):
        number = int(rng.integers(151))
        index = int(rng.integers(len(fonts)))
        source = atlas[number, index, int(rng.integers(strokes))]
        height = int(rng.integers(8, 24))
        width = max(4, int(height * source.width / source.height * rng.uniform(.78, 1.24)))
        padded = Image.new("L", (width + 8, height + 8))
        padded.paste(source.resize((width, height), BILINEAR), (4, 4))
        image = np.asarray(padded).astype(np.float32)
        if extended:
            sx, sy = rng.uniform(.1, 2.), rng.uniform(.1, 1.45)
        else:
            sx, sy = rng.uniform(.1, 1.55, 2)
        image = gaussian_filter(image, (sy, sx))
        if extended:
            scanlines = np.cos(np.arange(image.shape[0])[:, None] * np.pi)
            image = image * (1 + rng.uniform(-.03, .03) * scanlines)
        image += rng.normal(0, rng.uniform(0, 9), image.shape)
        image = np.clip(image, 0, 255)
        peak = np.percentile(image[3:height + 5, 3:width + 5], 94)
        ys, xs = np.where(image > peak * rng.uniform(.35, .64))
        offsets = [-1, 0, 0, 0, 1]
        left = max(0, min(xs) + int(rng.choice(offsets)))
        right = min(image.shape[1], max(xs) + 1 + int(rng.choice(offsets)))
        top = max(0, min(ys) + int(rng.choice(offsets)))
        bottom = min(image.shape[0], max(ys) + 1 + int(rng.choice(offsets)))
        glyphs = image[top:bottom, left:right]
        glyphs = np.uint8(np.clip((glyphs - rng.uniform(-14, 20)) /
                                   (peak + rng.uniform(-12, 12)) * 255, 0, 255))
        if extended:
            glyphs = np.uint8(255 * (glyphs.astype(np.float32) / 255) ** rng.uniform(.55, 1.6))
        pixels[row] = np.asarray(Image.fromarray(glyphs).resize((32, 16), BILINEAR))
        labels[row] = [number // 100, number // 10 % 10 if number >= 10 else 10, number % 10]
    return torch.tensor(pixels.reshape(count, -1), dtype=torch.float32) / 255, torch.tensor(labels)


def train(paths, extended):
    torch.manual_seed(29)
    torch.set_num_threads(4)
    inputs, labels = make_samples([ImageFont.truetype(str(p), 47) for p in paths], extended)
    model = nn.Sequential(nn.Linear(512, 128), nn.ReLU(), nn.Linear(128, 64),
                          nn.ReLU(), nn.Linear(64, 23))
    optimizer = torch.optim.AdamW(model.parameters(), lr=.002)
    for epoch in range(30 if extended else 24):
        for batch in torch.randperm(len(inputs) - 3000).split(320):
            logits = model(inputs[batch])
            targets = labels[batch]
            heads = (logits[:, :2], logits[:, 2:13], logits[:, 13:])
            loss = sum(nn.functional.cross_entropy(head, targets[:, i]) for i, head in enumerate(heads))
            optimizer.zero_grad()
            loss.backward()
            optimizer.step()
        if epoch == (19 if extended else 15):
            optimizer.param_groups[0]["lr"] = .00075

    with torch.no_grad():
        logits = model(inputs[-3000:])
        predicted = torch.stack([head.argmax(1) for head in
                                 (logits[:, :2], logits[:, 2:13], logits[:, 13:])], dim=1)
        print(f"Held-out synthetic numeral accuracy: {(predicted == labels[-3000:]).all(1).float().mean():.4f}")
    layers = []
    for layer in (model[0], model[2], model[4]):
        weights = layer.weight.detach().numpy()
        scale = float(np.max(abs(weights)) / 126)
        quantized = np.round(weights / scale).astype("int8")
        encoded = base64.b64encode(quantized.tobytes()).decode()
        layers.append([layer.in_features, layer.out_features, scale, encoded,
                       layer.bias.detach().numpy().round(6).tolist()])
    return layers


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--font-dir", type=Path, required=True,
                        help="cache for the four checksum-verified Google Fonts")
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    base, extra = font_paths(args.font_dir)
    models = [train(base, False), train(base + extra, True)]
    prefix = "// Quantized MLPs trained on synthetic printed numerals. Loaded only for low-confidence archival footage.\nexport default "
    args.output.write_text(prefix + json.dumps(models, separators=(",", ":")) + ";\n")
