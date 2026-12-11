"""The curve tolerance a map layer needs to fit the triangle budget (config.TRIANGLES):
the least of STEPS that does, MAX_LAYER_TOL if none does (that layer to be decided by
hand). Reads the view SVGs of a world-art.py run (--work DIR), prints LAYER_TOL entries.

    python3 -m worldart.budget DIR map/farm/map.png ...
"""
import json, os, sys
from PIL import Image

from . import inventory, mesh
from .config import DATA, MAX_LAYER_TOL, TRIANGLES, tolerance
from .node import node

STEPS = [0.05, 0.07, MAX_LAYER_TOL]


def main():
    work, rels = sys.argv[1], sys.argv[2:]
    docs = json.loads(node('svg-shapes.mjs', *[os.path.join(work, 'view', r + '.svg') for r in rels]))
    grids = inventory.frame_grids()
    for rel, doc in zip(rels, docs):
        size = Image.open(os.path.join(DATA, rel)).size
        frames = inventory.frames_of(rel, size, grids)
        n0 = mesh.build(doc, frames, tolerance(*size)).triangles()
        if n0 <= TRIANGLES:
            print(f'# {rel}: {n0} triangles at the usual tolerance', flush=True)
            continue
        for t in STEPS:
            n = mesh.build(doc, frames, t).triangles()
            if n <= TRIANGLES or t == STEPS[-1]:
                print(f"    '{rel}': {t},  # {n0} -> {n} triangles" + ('' if n <= TRIANGLES else ', still over'), flush=True)
                break


if __name__ == '__main__':
    main()
