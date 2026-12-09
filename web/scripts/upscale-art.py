#!/usr/bin/env python3
"""One-off offline step (NOT run in CI): remaster the low-res menu art the web
GUI shows large into web/public/hd/, mirroring engine/data relative paths.

Model: Real-ESRGAN x4plus_anime_6B (BSD-3, xinntao/Real-ESRGAN), ONNX export from
  https://huggingface.co/RekluzLabs/realesrgan_anime6b.onnx
  (realesrgan_anime6b.onnx, sha256 45bd5493...1625a667), run with onnxruntime on CPU.
Every image is upscaled 4x by the model, then (if a smaller target scale is
listed below) Lanczos-downsampled to that scale. Alpha is upscaled by running the
alpha channel through the model as a grey image (as Real-ESRGAN's own
inference script does). Opaque photos/backgrounds -> WebP q88, everything
with alpha -> optimized PNG. Images containing small text (help_*) are left out
(the model mangles glyphs).

Usage:  pip install onnxruntime pillow numpy
        python3 web/scripts/upscale-art.py path/to/realesrgan_anime6b.onnx
Takes ~10 min on 4 CPU cores.
"""
import glob, os, sys
import numpy as np
import onnxruntime as ort
from PIL import Image

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), '..', '..'))
DATA = os.path.join(ROOT, 'engine', 'data')
OUT = os.path.join(ROOT, 'web', 'public', 'hd')

# (path relative to engine/data, final scale, output format)
JOBS = [(f'menu/{n}', 2, 'webp') for n in
        ['background.jpg', 'background_main.jpg', 'background_loading.jpg', 'background_network.jpg']]
JOBS += [(f'menu/i_{n}.png', 4, 'png') for n in
         ['play', 'network', 'options', 'help', 'credits', 'quit', 'backtobattle']]
JOBS += [(f'menu/player_local_{n}.png', 4, 'png') for n in ['human', 'ai', 'ai_dumb', 'ai_strong']]
JOBS += [('menu/podium.png', 4, 'png'), ('icon/warmux_128x128.png', 2, 'png'),
         ('../../logo.png', 4, 'png'), ('map/random_map.jpg', 3, 'webp')]
JOBS += [(os.path.relpath(p, DATA), 3, 'webp') for p in sorted(glob.glob(f'{DATA}/map/*/preview.*'))]
JOBS += [(os.path.relpath(p, DATA), 4, 'png') for p in sorted(glob.glob(f'{DATA}/team/*/flag64.png'))]

TILE, PAD = 192, 16


def sr(sess, rgb):
    """rgb: HxWx3 float32 0..1 -> 4H x 4W x 3, tiled to bound memory."""
    h, w, _ = rgb.shape
    out = np.zeros((h * 4, w * 4, 3), np.float32)
    for y in range(0, h, TILE):
        for x in range(0, w, TILE):
            y0, x0 = max(y - PAD, 0), max(x - PAD, 0)
            y1, x1 = min(y + TILE + PAD, h), min(x + TILE + PAD, w)
            t = rgb[y0:y1, x0:x1].transpose(2, 0, 1)[None]
            r = sess.run(None, {'input': np.ascontiguousarray(t)})[0][0].transpose(1, 2, 0)
            ty, tx = (y - y0) * 4, (x - x0) * 4
            th, tw = min(TILE, h - y) * 4, min(TILE, w - x) * 4
            out[y * 4:y * 4 + th, x * 4:x * 4 + tw] = r[ty:ty + th, tx:tx + tw]
    return np.clip(out, 0, 1)


def upscale(sess, im):
    has_alpha = im.mode in ('RGBA', 'LA', 'PA') or (im.mode == 'P' and 'transparency' in im.info)
    im = im.convert('RGBA' if has_alpha else 'RGB')
    a = np.asarray(im, np.float32) / 255
    rgb = sr(sess, a[..., :3])
    if has_alpha:
        al = sr(sess, np.repeat(a[..., 3:4], 3, axis=2)).mean(axis=2, keepdims=True)
        rgb = np.concatenate([rgb, al], axis=2)
    return Image.fromarray((rgb * 255 + 0.5).astype(np.uint8), 'RGBA' if has_alpha else 'RGB')


def main():
    model = sys.argv[1] if len(sys.argv) > 1 else 'realesrgan_anime6b.onnx'
    opts = ort.SessionOptions(); opts.intra_op_num_threads = os.cpu_count()
    sess = ort.InferenceSession(model, opts, providers=['CPUExecutionProvider'])
    only = sys.argv[2:]  # optional filter substrings
    for rel, scale, fmt in JOBS:
        if only and not any(s in rel for s in only):
            continue
        src = os.path.normpath(os.path.join(DATA, rel))
        if not os.path.exists(src):
            continue
        orig = Image.open(src)
        big = upscale(sess, orig)
        if scale != 4:
            big = big.resize((orig.width * scale, orig.height * scale), Image.LANCZOS)
        dest = os.path.join(OUT, os.path.splitext(os.path.normpath(rel))[0] + '.' + fmt)
        os.makedirs(os.path.dirname(dest), exist_ok=True)
        if fmt == 'webp':
            big.save(dest, 'WEBP', quality=88, method=6)
        else:
            big.save(dest, 'PNG', optimize=True)
        print(f'{rel} {orig.size} -> {big.size} {os.path.getsize(dest) // 1024} KB', flush=True)


if __name__ == '__main__':
    main()
