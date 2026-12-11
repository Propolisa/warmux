"""Drawings by hand for layers that are painted, not drawn (no vector source,
no shapes a designer would redraw): the edge is geometry, the paint the shipped
picture itself, or the gradient its pixels follow.

    python3 -m worldart.painted picture map/x/sky.jpg ...   a rect painted with the picture
    python3 -m worldart.painted picture:4 map/x/far.png     the same, for a layer exported blurred by
                                                            that many px (a depth cue; the mesh keeps
                                                            the picture lossless, the manifest the blur)
    python3 -m worldart.painted edge map/x/ground.png ...   its alpha outline, traced, painted with it
    python3 -m worldart.painted soft_edge map/x/fg.png ...  the outline of all it covers, clipping the
                                                            picture, whose own alpha makes the soft edge
    python3 -m worldart.painted ramp map/x/sky.jpg ...      a rect with the gradient its pixels follow
    python3 -m worldart.painted frames:59 map/x/strip.png   flat frames (of that pitch) whose alpha
                                                            fades: stacked outlines, one per alpha level
    python3 -m worldart.painted glow map/x/smoke.png        a soft sprite: tone shapes stacked per alpha
                                                            level under a 1 px blur

writes ART/overrides/<path>.svg.
"""
import os, re, sys
import numpy as np
from PIL import Image
from scipy.ndimage import binary_dilation

from .config import ART, DATA
from .draft import gradient
from .trace import colour, outline

Image.MAX_IMAGE_PIXELS = None


def _svg(w, h, defs, body, blur=0):
    return (f'<svg xmlns="http://www.w3.org/2000/svg" width="{w}" height="{h}" viewBox="0 0 {w} {h}"'
            + (f' data-blur="{blur:g}"' if blur else '') + '>'
            f'<defs>{defs}</defs>{body}</svg>\n')


def _pattern(name, w, h):
    return (f'<pattern id="p" patternUnits="userSpaceOnUse" width="{w}" height="{h}">'
            f'<image href="{name}" width="{w}" height="{h}"/></pattern>')


def picture(rel, img, blur=0):
    w, h = img.size
    return _svg(w, h, _pattern(os.path.basename(rel), w, h), f'<rect width="{w}" height="{h}" fill="url(#p)"/>', blur)


def edge(rel, img):
    """The outline of the pixels at least half opaque, specks of a pixel dropped."""
    w, h = img.size
    mask = np.asarray(img.convert('RGBA'))[..., 3] >= 128
    d = _d(mask, turd=1, alphamax=1.0, opttol=0.2, past_border=2)
    return _svg(w, h, _pattern(os.path.basename(rel), w, h), f'<path d="{d}" fill="url(#p)"/>')


def soft_edge(rel, img):
    """A layer whose edges are soft (a wide antialiased or blurred fringe, thin parts
    only partly opaque): the outline of every pixel it covers at all, a pixel out,
    clipping the picture itself, its own alpha kept (the fringe is the picture's)."""
    w, h = img.size
    mask = binary_dilation(np.asarray(img.convert('RGBA'))[..., 3] > 0)
    d = _d(mask, turd=1, alphamax=1.0, opttol=0.2, past_border=2)
    return _svg(w, h, f'<clipPath id="e"><path d="{d}"/></clipPath>',
                f'<image href="{os.path.basename(rel)}" width="{w}" height="{h}" clip-path="url(#e)"/>')


def _d(mask, **kw):
    d = outline(mask, **kw)
    return re.sub(r'-?\d+\.\d+', lambda m: f'{float(m.group()):.2f}'.rstrip('0').rstrip('.'), d)


LEVELS = [0.12, 0.3, 0.5, 0.7, 0.9, 1.0]


def frames(rel, img, pitch):
    """A strip of flat-coloured frames whose alpha fades (cross-fades of pixel
    art): per frame its colour, and its alpha as outlines stacked one per level,
    each level's opacity making up the alpha its pixels reach."""
    a = np.asarray(img.convert('RGBA'))
    h, w = a.shape[:2]
    al = a[..., 3] / 255
    th = [LEVELS[0] / 2] + [(p + q) / 2 for p, q in zip(LEVELS, LEVELS[1:])]
    body = []
    for s in range(0, w, pitch):
        f = a[:, s:s + pitch]
        if f[..., 3].max() == 0:
            continue
        c = np.median(f[f[..., 3] >= f[..., 3].max() - 5][:, :3], 0)
        prev = 0.0
        for lv, t in zip(LEVELS, th):
            m = np.zeros(al.shape, bool)
            m[:, s:s + pitch] = al[:, s:s + pitch] >= t
            if not m.any():
                break
            op, prev = (lv - prev) / (1 - prev), lv
            d = _d(m, turd=1, alphamax=0.0, opttol=0.2)
            if d:
                body.append(f'<path d="{d}" fill="{colour(c)}"' + ('' if op > 0.999 else f' fill-opacity="{op:.3f}"') + '/>')
    return _svg(w, h, '', ''.join(body))


def glow(rel, img, tones=3, levels=10, blur=1.0):
    """A soft sprite (smoke, glow, flakes): its pixels split in a few tones
    (k-means on colour, smoothed to shapes), each tone's area stacked as outlines
    one per alpha level (levels denser at the faint end), each in the median colour
    of its own band, the whole under a small blur."""
    from scipy import ndimage
    from scipy.cluster.vq import kmeans2
    a = np.asarray(img.convert('RGBA'))
    h, w = a.shape[:2]
    al = a[..., 3] / 255
    lv = [float(x) for x in np.linspace(0, 1, levels + 1)[1:] ** 1.5]
    th = [lv[0] / 2] + [(p + q) / 2 for p, q in zip(lv, lv[1:])] + [2]
    vis = al >= th[0]
    tone = np.full((h, w), -1)
    if tones > 1 and vis.sum() > tones:
        tone[vis] = kmeans2(a[..., :3][vis].astype(np.float32), tones, minit='++', seed=0)[1]
        votes = np.stack([ndimage.uniform_filter((tone == k).astype(float), 3) for k in range(tones)])
        tone = np.where(vis, votes.argmax(0), -1)
    else:
        tone[vis] = 0
    body, prev = [], 0.0
    for i, level in enumerate(lv):
        m = al >= th[i]
        if not m.any():
            break
        op, prev = (level - prev) / (1 - prev), level
        for k in range(max(tones, 1)):
            mk = m & (tone == k)
            if mk.sum() < 2:
                continue
            band = mk & (al < th[i + 1])
            c = np.median(a[band if band.sum() > 2 else mk][:, :3], 0)
            d = _d(mk, turd=1, alphamax=1.0, opttol=0.4)
            if d:
                body.append(f'<path d="{d}" fill="{colour(c)}"' + ('' if op > 0.999 else f' fill-opacity="{op:.3f}"') + '/>')
    defs = (f'<filter id="b" x="-20%" y="-20%" width="140%" height="140%"><feGaussianBlur stdDeviation="{blur}"/></filter>'
            if blur else '')
    return _svg(w, h, defs, ('<g filter="url(#b)">' if blur else '<g>') + ''.join(body) + '</g>')


def ramp(rel, img):
    w, h = img.size
    rgba = np.asarray(img.convert('RGBA'), np.float32) / 255
    g = gradient(rgba, rgba[..., 3] > 0.5)
    if g is None:
        raise SystemExit(f'{rel}: no gradient (its colours step): draw it')
    return _svg(w, h, g, f'<rect width="{w}" height="{h}" fill="url(#g)"/>')


if __name__ == '__main__':
    kind, rels = sys.argv[1], sys.argv[2:]
    if kind.startswith('frames:'):
        pitch, kind = int(kind[7:]), 'frames'
    if kind.startswith('picture:'):
        blur, kind = float(kind[8:]), 'picture_blurred'
    for rel in rels:
        out = os.path.join(ART, 'overrides', rel + '.svg')
        os.makedirs(os.path.dirname(out), exist_ok=True)
        make = (lambda r, im: frames(r, im, pitch)) if kind == 'frames' else (lambda r, im: picture(r, im, blur)) if kind == 'picture_blurred' else {'picture': picture, 'edge': edge, 'soft_edge': soft_edge, 'ramp': ramp, 'glow': glow}[kind]
        open(out, 'w').write(make(rel, Image.open(os.path.join(DATA, rel))))
        print(out)
