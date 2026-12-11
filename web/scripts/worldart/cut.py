"""The artists' drawings (data-src/) -> web/art/vector/source/<path>.svg."""
import glob, os
from PIL import Image
from .config import ART, DATA, DRAWINGS
from .node import node

# engine/data folder -> the drawing its images were exported from
def drawings():
    out = {f'body/{os.path.basename(f)[len("character_"):-len(".svgz")]}': f
           for f in glob.glob(f'{DRAWINGS}/sd_characters/character_*.svgz')}
    out['body/all_skins_objects'] = f'{DRAWINGS}/sd_characters/clothes.svgz'
    return dict(sorted(out.items()))


def cut():
    """One SVG per shipped image that a drawing has an export area of that
    image's size for (svg-cut.mjs)."""
    for folder, drawing in drawings().items():
        pngs = [p for p in sorted(glob.glob(f'{DATA}/{folder}/*.png')) if _area(p) > 4]
        sizes = [f'{os.path.basename(p)}={"x".join(map(str, Image.open(p).size))}' for p in pngs]
        done = node('svg-cut.mjs', drawing, os.path.join(ART, 'source', folder), *sizes).split()
        print(f'{folder}: {len(done)}/{len(pngs)} cut from {os.path.relpath(drawing, os.path.dirname(DRAWINGS))}', flush=True)


def _area(p):
    w, h = Image.open(p).size
    return w * h
