"""Drawings by hand for layers that are painted, not drawn (no vector source,
no shapes a designer would redraw): the edge is geometry, the paint the shipped
picture itself, or the gradient its pixels follow.

    python3 -m worldart.painted picture map/x/sky.jpg ...   a rect painted with the picture
    python3 -m worldart.painted edge map/x/ground.png ...   its alpha outline, traced, painted with it
    python3 -m worldart.painted ramp map/x/sky.jpg ...      a rect with the gradient its pixels follow

writes ART/overrides/<path>.svg.
"""
import os, re, sys
import numpy as np
from PIL import Image

from .config import ART, DATA
from .draft import gradient
from .trace import outline

Image.MAX_IMAGE_PIXELS = None


def _svg(w, h, defs, body):
    return (f'<svg xmlns="http://www.w3.org/2000/svg" width="{w}" height="{h}" viewBox="0 0 {w} {h}">'
            f'<defs>{defs}</defs>{body}</svg>\n')


def _pattern(name, w, h):
    return (f'<pattern id="p" patternUnits="userSpaceOnUse" width="{w}" height="{h}">'
            f'<image href="{name}" width="{w}" height="{h}"/></pattern>')


def picture(rel, img):
    w, h = img.size
    return _svg(w, h, _pattern(os.path.basename(rel), w, h), f'<rect width="{w}" height="{h}" fill="url(#p)"/>')


def edge(rel, img):
    """The outline of the pixels at least half opaque; specks smaller than about
    a millionth of the picture dropped."""
    w, h = img.size
    mask = np.asarray(img.convert('RGBA'))[..., 3] >= 128
    d = outline(mask, turd=max(2, w * h // 2_000_000), alphamax=1.0, opttol=0.4)
    d = re.sub(r'-?\d+\.\d+', lambda m: f'{float(m.group()):.2f}'.rstrip('0').rstrip('.'), d)
    return _svg(w, h, _pattern(os.path.basename(rel), w, h), f'<path d="{d}" fill="url(#p)"/>')


def ramp(rel, img):
    w, h = img.size
    rgba = np.asarray(img.convert('RGBA'), np.float32) / 255
    g = gradient(rgba, rgba[..., 3] > 0.5)
    if g is None:
        raise SystemExit(f'{rel}: no gradient (its colours step): draw it')
    return _svg(w, h, g, f'<rect width="{w}" height="{h}" fill="url(#g)"/>')


if __name__ == '__main__':
    kind, rels = sys.argv[1], sys.argv[2:]
    for rel in rels:
        out = os.path.join(ART, 'overrides', rel + '.svg')
        os.makedirs(os.path.dirname(out), exist_ok=True)
        open(out, 'w').write({'picture': picture, 'edge': edge, 'ramp': ramp}[kind](rel, Image.open(os.path.join(DATA, rel))))
        print(out)
