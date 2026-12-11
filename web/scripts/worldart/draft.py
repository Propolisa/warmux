"""Where a drawing made by hand starts: the shipped image traced into a few flat
shapes, and the gradient its pixels follow where they ramp.

    python3 -m worldart.draft <png> [--tones N] > draft.svg
    python3 -m worldart.draft <png> --gradient

The draft's silhouette is the alpha, its tones the image's N main colours
(k-means of its visible pixels) nested as toon bands on it. Each mask is
enlarged smoothly before tracing (a pixel's edge is a sample, not a corner),
so the trace places tips, corners and extremes; the drawing reduces it to the
shapes a designer would draw and styles it.
"""
import argparse, re
import numpy as np
from PIL import Image, ImageFilter
from svgelements import Matrix, Path

from .trace import colour, outline

K = 8  # enlargement before tracing
SMOOTH = 0.5  # blur of the enlarged mask, in pixels: a step of one pixel is sampling, not shape
TOLERANCE = 6 / 255  # a gradient's stops: the profile kept within this
LUM = np.array([0.3, 0.59, 0.11])


def _trace(mask):
    """mask (h x w, 0..1) -> path data in image pixels."""
    h, w = mask.shape
    big = Image.fromarray((mask * 255).astype(np.uint8)).resize((w * K, h * K), Image.BICUBIC) \
        .filter(ImageFilter.GaussianBlur(K * SMOOTH))
    d = outline(np.asarray(big) >= 128, turd=K * K // 4, alphamax=1.1, opttol=1.0)
    d = (Path(d) * Matrix(f'scale({1 / K})')).d() if d else ''
    return re.sub(r'-?\d+\.\d+', lambda m: f'{float(m.group()):.2f}'.rstrip('0').rstrip('.'), d)


def _tones(rgba, n):
    """[(rgb, mask)]: the body (the most common of the n main colours) on the
    silhouette, then each other tone as a band nested on it: a lighter one covers
    the pixels at least that light, a darker one those at most that dark."""
    seen = rgba[..., 3] > 0.5
    px = rgba[..., :3][seen]
    if n <= 1 or len(px) < n:
        return [(px.mean(0), rgba[..., 3])]
    c = np.sort(px @ LUM)[np.linspace(0, len(px) - 1, n).astype(int)]
    c = np.array([px[np.argmin(np.abs(px @ LUM - v))] for v in c])
    for _ in range(30):
        lab = np.argmin(((px[:, None] - c[None]) ** 2).sum(2), 1)
        c = np.array([px[lab == i].mean(0) if (lab == i).any() else c[i] for i in range(n)])
    base = max(range(n), key=lambda i: (lab == i).sum())
    lum = np.full(seen.shape, np.nan)
    lum[seen] = c[lab] @ LUM
    out = [(c[base], rgba[..., 3])]
    for i in sorted(range(n), key=lambda i: abs((c[i] - c[base]) @ LUM)):
        if i != base and (lab == i).any():
            t = c[i] @ LUM
            out.append((c[i], np.nan_to_num(lum >= t if t > c[base] @ LUM else lum <= t).astype(float)))
    return out


def draft(png, tones=3):
    rgba = np.asarray(Image.open(png).convert('RGBA'), np.float32) / 255
    h, w = rgba.shape[:2]
    layers = [f'<path d="{d}" fill="{colour(np.round(c * 255))}"/>' for c, m in _tones(rgba, tones) if (d := _trace(m))]
    return (f'<svg xmlns="http://www.w3.org/2000/svg" width="{w}" height="{h}" viewBox="0 0 {w} {h}">\n'
            + '\n'.join(layers) + '\n</svg>\n')


def _simplify(t, cols, tol):
    """Indices of the fewest samples whose piecewise-linear profile keeps cols within tol."""
    keep = {0, len(t) - 1}
    while True:
        k = sorted(keep)
        worst, at = tol, None
        for a, b in zip(k, k[1:]):
            if b - a > 1:
                f = (t[a + 1:b] - t[a]) / max(t[b] - t[a], 1e-9)
                e = np.abs(cols[a + 1:b] - (cols[a] + f[:, None] * (cols[b] - cols[a]))).max(1)
                if e.max() > worst:
                    worst, at = e.max(), a + 1 + int(e.argmax())
        if at is None:
            return k
        keep.add(at)


def gradient(rgba, mask, gid='g', linear=False, tolerance=TOLERANCE):
    """The <linearGradient> or <radialGradient> (user space) that the region's
    pixels follow, or None where they do not ramp over more than 2 px (steps and
    antialiasing: toon bands). Type by the smaller least-squares error of a
    quadratic profile, direction from the luminance's slope, centre by fit;
    stops the fewest that keep the profile (mean colour per half pixel) within
    tolerance (TOLERANCE; a coarser one keeps a 2D fade's ramp from
    following its noise as stripes). linear: a linear one only (a ramp whose fit a radial one only
    flatters)."""
    from scipy.optimize import minimize
    ys, xs = np.nonzero(mask)
    p = np.stack([xs + 0.5, ys + 0.5], 1)
    c = rgba[ys, xs, :3]
    lum = c @ LUM
    if len(p) < 6 or np.ptp(lum) < 3 * TOLERANCE:
        return None
    fit = lambda t: float(np.linalg.lstsq(np.c_[np.ones(len(t)), t, t * t], lum, rcond=None)[1].sum())
    g = np.linalg.lstsq(np.c_[np.ones(len(p)), p - p.mean(0)], lum, rcond=None)[0][1:]  # centred: a constant axis gets no weight
    u = g / (np.hypot(*g) or 1)
    along = p @ u
    ctr = minimize(lambda q: fit(np.hypot(*(p - q).T)), p[np.argmax(lum)], method='Nelder-Mead').x
    radial = not linear and (np.ptp(p, 0) > 2).all() and (p.min(0) - 1 <= ctr).all() and (ctr <= p.max(0) + 1).all() \
        and fit(np.hypot(*(p - ctr).T)) < 0.7 * fit(along)  # clearly better, its centre on the region
    t = np.hypot(*(p - ctr).T) if radial else along - along.min()
    half = np.floor(t * 2)
    bins = np.unique(half)
    tb = np.array([t[half == b].mean() for b in bins])
    prof = np.array([c[half == b].mean(0) for b in bins])
    k = _simplify(tb, prof, tolerance)
    # a ramp: two stops more than 2 px apart whose colours differ (bands step within a pixel)
    if not any(tb[b] - tb[a] > 2 and np.abs(prof[b] - prof[a]).max() > 2 * tolerance for a, b in zip(k, k[1:])):
        return None
    span = t.max()
    stops = ''.join(f'<stop offset="{tb[i] / span:.3g}" stop-color="{colour(np.round(prof[i] * 255))}"/>' for i in k)
    if radial:
        return f'<radialGradient id="{gid}" cx="{ctr[0]:.2f}" cy="{ctr[1]:.2f}" r="{span:.2f}" gradientUnits="userSpaceOnUse">{stops}</radialGradient>'
    foot = p.mean(0) - u * (p.mean(0) @ u)  # the axis through the region's centre
    (x1, y1), (x2, y2) = foot + u * along.min(), foot + u * along.max()
    return f'<linearGradient id="{gid}" x1="{x1:.2f}" y1="{y1:.2f}" x2="{x2:.2f}" y2="{y2:.2f}" gradientUnits="userSpaceOnUse">{stops}</linearGradient>'


if __name__ == '__main__':
    ap = argparse.ArgumentParser(description=__doc__.split('\n')[0])
    ap.add_argument('png')
    ap.add_argument('--tones', type=int, default=3)
    ap.add_argument('--gradient', action='store_true', help='print the gradient the visible pixels follow, if any')
    a = ap.parse_args()
    if a.gradient:
        rgba = np.asarray(Image.open(a.png).convert('RGBA'), np.float32) / 255
        print(gradient(rgba, rgba[..., 3] > 0.5) or 'none: the colours step or vary by 2 px or less (toon bands)')
    else:
        print(draft(a.png, a.tones), end='')
