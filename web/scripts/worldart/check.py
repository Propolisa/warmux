"""Does the vector art look like the shipped image?"""
import numpy as np
from scipy import ndimage
from PIL import Image, ImageFilter
from .config import BLOCK, COLOUR, FILL, FLAT, MAJOR, SEAM, SEAM_ERR, SHAPE, SOLID, STREAK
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


def streaks(orig, mine):
    """The number of groups of STREAK or more pixels (8-connected), inside areas flat in
    orig (no edge within a pixel), that are off: a line across a fill (more than FLAT
    above the error around it) or a fill lost or changed (off by more than FILL).
    Edges may move a little, and a soft shading shift is the colour check's business."""
    o, t = _premultiplied(orig), _premultiplied(mine)
    lo, hi = _window(o, np.min), _window(o, np.max)
    err = np.maximum(0, np.maximum((o + lo) / 2 - t, t - (o + hi) / 2)).max(2)
    flat = (hi - lo).max(2) < 0.02
    flat[[0, -1], :] = flat[:, [0, -1]] = False  # the browser resamples a picture's outermost pixels
    n = 0
    for bad in (err - ndimage.median_filter(err, 9) > FLAT, err > FILL):
        lab, k = ndimage.label(bad & flat, np.ones((3, 3)))
        n += int((np.bincount(lab.ravel())[1:] >= STREAK).sum()) if k else 0
    return n


def close(orig, mine, coherent=True):
    """(ok, shape, colour, blocks); coherent: also no 2x2 block of error (at 1x,
    where a pixel is a feature; not for enlarged pictures)."""
    shape, colour, blocks = compare(orig, mine)
    return shape >= SHAPE and colour <= COLOUR and not (coherent and blocks), shape, colour, blocks


def solid_errors(orig, mine):
    """Pixels in solid regions of error (SOLID x SOLID or more, all off by more than
    BLOCK): a shape lost, a band missing, a flat fill where the original ramps. Edges
    and specks do not make one; nothing accepted excuses one."""
    o, t = _premultiplied(orig), _premultiplied(mine)
    lo, hi = (o + _window(o, np.min)) / 2, (o + _window(o, np.max)) / 2
    e = np.maximum(0, np.maximum(lo - t, t - hi)).max(2) > BLOCK
    return int(ndimage.binary_opening(e, np.ones((SOLID, SOLID))).sum())


def seams(orig, mine):
    """Pixels on seams: thin straight lines (SEAM or more pixels long, across or along)
    inside a fill that is flat in orig, standing SEAM_ERR above the error around them: two
    fills that abut without overlap, or a cut or tile edge showing the background
    through. A seam is never antialiasing; nothing accepted excuses one."""
    o, t = _premultiplied(orig), _premultiplied(mine)
    lo, hi = _window(o, np.min), _window(o, np.max)
    err = np.maximum(0, np.maximum((o + lo) / 2 - t, t - (o + hi) / 2)).max(2)
    flat = ndimage.minimum_filter((hi - lo).max(2) < 0.02, 3) & (o[..., 3] > 0.98)
    line = (err - ndimage.median_filter(err, 9) > SEAM_ERR) & flat
    line[[0, -1], :] = line[:, [0, -1]] = False  # the browser resamples a picture's outermost pixels
    return int((ndimage.binary_opening(line, np.ones((SEAM, 1))) |
                ndimage.binary_opening(line, np.ones((1, SEAM)))).sum())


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
    return ndimage.maximum_filter(ndimage.minimum_filter(bad, k, mode='nearest'), k, mode='nearest')
