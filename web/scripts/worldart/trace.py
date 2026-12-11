"""The shipped pixels traced into SVG path data (drawings made by hand start from
it): potrace's smooth curves and corners, in the image's pixels."""
import io, os, subprocess, tempfile
import numpy as np
from PIL import Image
from svgelements import SVG, Path


def outline(mask, turd=2, alphamax=1.0, opttol=0.4, past_border=0):
    """A boolean mask -> path data (absolute, cubic Beziers and lines) of its
    outline, holes included (nonzero), in pixel units (pixel (x, y) is the square
    x..x+1, y..y+1). turd: specks up to this many pixels are dropped; alphamax:
    corner threshold (0 = all corners, 1.33 = none); opttol: curve merging.
    past_border: what touches the image border goes on this many pixels past it,
    so the curves cannot round it off short of the border (a half-covered seam)."""
    P = past_border
    if P:
        mask = np.pad(mask, P, mode='edge')
    with tempfile.TemporaryDirectory() as d:
        Image.fromarray(np.where(mask, 0, 255).astype(np.uint8)).convert('1').save(os.path.join(d, 'm.pbm'))
        subprocess.run(['potrace', '-s', '--flat', '-t', str(turd), '-a', str(alphamax), '-O', str(opttol), '-u', '100',
                        '-o', os.path.join(d, 'm.svg'), os.path.join(d, 'm.pbm')], check=True)
        text = open(os.path.join(d, 'm.svg')).read().replace('pt"', '"')  # its pt are pixels
    svg = SVG.parse(io.StringIO(text), reify=True)
    paths = [e for e in svg.elements() if isinstance(e, Path)]
    if P:
        paths = [Path(p * f'translate({-P},{-P})').reify() for p in paths]
    return ' '.join(p.d() for p in paths if len(p))


def nearest(img, palette):
    """Index of the nearest palette colour (RGB tuples) per pixel."""
    a = np.asarray(img.convert('RGB'), np.float32)
    return np.argmin([np.square(a - c).sum(2) for c in np.asarray(palette, np.float32)], 0)


def colour(c):
    return '#%02x%02x%02x' % tuple(int(v) for v in c[:3])
