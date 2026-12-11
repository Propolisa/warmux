"""Does the vector art look like the shipped image?"""
import numpy as np
from PIL import Image, ImageFilter
from .config import BLOCK, COLOUR, MAJOR, SHAPE
from .node import node_json


def render_svgs(jobs):
    """[(svg, png, scale, crop [x y w h] or None)] -> PNGs drawn by the browser."""
    node_json('svg-render.mjs', [dict(svg=s, out=o, scale=k, crop=c) for s, o, k, c in jobs])


def _premultiplied(im):
    a = np.asarray(im.convert('RGBA'), np.float32) / 255
    return np.concatenate([a[..., :3] * a[..., 3:], a[..., 3:]], 2)


def _window(a, f):
    p = np.pad(a, [(1, 1), (1, 1), (0, 0)], mode='edge')
    return f(np.lib.stride_tricks.sliding_window_view(p, (3, 3), axis=(0, 1)), axis=(-2, -1))


def compare(orig, mine):
    """(shape, colour, blocks): the share of the coverage that matches (1 = all), and the
    mean colour difference where either is visible (premultiplied, 0..1). Each
    pixel may lie anywhere between the original's and its neighbours' (an edge
    half a pixel off is not an error)."""
    o, t = _premultiplied(orig), _premultiplied(mine)
    lo, hi = (o + _window(o, np.min)) / 2, (o + _window(o, np.max)) / 2
    err = np.maximum(0, np.maximum(lo - t, t - hi))
    cover = np.maximum(o[..., 3], t[..., 3])
    shape = 1 - err[..., 3].sum() / max(cover.sum(), 1e-6)
    seen = cover > 0.05
    colour = err[..., :3].mean(2)[seen].mean() if seen.any() else 0.0
    e = err.max(2)  # a coherent error: 2x2 pixels all off beyond the tolerance (an edge is 1 px wide)
    blocks = int((np.minimum.reduce([e[:-1, :-1], e[1:, :-1], e[:-1, 1:], e[1:, 1:]]) > BLOCK).sum())
    return float(shape), float(colour), blocks


def close(orig, mine, coherent=True):
    """(ok, shape, colour, blocks); coherent: also no 2x2 block of error (at 1x,
    where a pixel is a feature; not for enlarged pictures)."""
    shape, colour, blocks = compare(orig, mine)
    return shape >= SHAPE and colour <= COLOUR and not (coherent and blocks), shape, colour, blocks


def major_differences(orig, mine):
    """Where an artists' drawing differs from the shipped image in a way that
    matters (a part missing or extra, another silhouette, a large area in
    another colour), as a mask; outlines, shading and touch-ups made to the
    PNG after export fade out in the blur and do not count."""
    w, h = orig.size
    r = max(1.0, min(w, h) / 40)

    def soft(im):
        p = Image.fromarray((_premultiplied(im) * 255).astype(np.uint8), 'RGBA').filter(ImageFilter.GaussianBlur(r))
        return np.asarray(p, np.float32) / 255
    o, t = soft(orig), soft(mine)
    bad = (np.abs(o[..., 3] - t[..., 3]) > 0.4) | (np.abs(o[..., :3] - t[..., :3]).mean(2) > 0.25)
    k = max(3, int(min(w, h) * MAJOR) | 1)  # an opening keeps only areas at least k pixels across
    m = Image.fromarray(bad.astype(np.uint8) * 255).filter(ImageFilter.MinFilter(k)).filter(ImageFilter.MaxFilter(k))
    return np.asarray(m) > 0
