"""The artists' drawings (data-src/) -> web/art/vector/source/<path>.svg."""
import glob, os
from PIL import Image
from .config import ART, DATA, DRAWINGS
from .inventory import world_images
from .node import node

# engine/data folder -> the drawings its images were exported from, and for an
# image whose export area is not stamped in its drawing, that area (svg-cut.mjs)
def drawings():
    out = [(f'body/{os.path.basename(f)[len("character_"):-len(".svgz")]}', f, {})
           for f in glob.glob(f'{DRAWINGS}/sd_characters/character_*.svgz')]
    out += [(folder, f'{DRAWINGS}/{f}', areas) for folder, f, areas in [
        ('body/all_skins_objects', 'sd_characters/clothes.svgz', {}), ('body/all_skins_objects', 'hula hoop.svg', {}),
        ('weapon/air_attack', 'weapons/air_attack.svgz', {}), ('weapon/air_attack', 'weapons/obus.svgz', {}),
        ('weapon/baseball', 'weapons/baseball.svgz', {}), ('weapon/gun', 'weapons/gun.svgz', {}),
        ('weapon/shotgun', 'weapons/buckshot.svgz', {}), ('weapon/skip_turn', 'weapons/skipturn.svgz', {}),
        ('object', 'objects/barrel.svgz', {}),
        # the drops, one under each liquid (their stamps name the wrong ones)
        ('water/radioactive', 'water.svgz', {'radioactive_drop.png': '@0,197.06,7.86,9.45'}),
        ('water/dirtywater', 'water.svgz', {'dirtywater_drop.png': '@0,334.84,7.86,9.45'}),
        ('water/chocolate', 'water.svgz', {'chocolate_drop.png': '@0,610.4,7.86,9.45'})]]
    return sorted(out)


def cut():
    """One SVG per shipped image that a drawing has an export area of that
    image's size for, or whose page is that image (svg-cut.mjs)."""
    world = set(world_images())
    for folder, drawing, areas in drawings():
        pngs = [p for p in sorted(glob.glob(f'{DATA}/{folder}/*.png')) if os.path.relpath(p, DATA) in world and _area(p) > 4]
        args = [f'{os.path.basename(p)}={"x".join(map(str, Image.open(p).size))}{areas.get(os.path.basename(p), "")}' for p in pngs]
        done = node('svg-cut.mjs', drawing, os.path.join(ART, 'source', folder), *args).split()
        print(f'{folder}: {" ".join(done) or "nothing"} cut from {os.path.relpath(drawing, DRAWINGS)}', flush=True)


def _area(p):
    w, h = Image.open(p).size
    return w * h
