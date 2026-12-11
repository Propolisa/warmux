#!/usr/bin/env python3
"""One-off offline step (NOT run in CI): the images the game world draws
(characters, map layers, weapons, objects, water) as vector art, in
web/public/hd/world/, named after their path under engine/data:
  <path>.svg     the art as SVG, in the original image's pixels (a sprite sheet:
                 one SVG, its frames in their grid cells);
  <path>.wxm     the same as a mesh for the renderer: edges as triangles, fills
                 as paint parameters (format: docs/ARCHITECTURE.md, "World art");
  manifest.json  {"<path with its extension>": {"svg": ..., "mesh": ...}} for
                 every image whose vector art passed the checks.

Each image's SVG is, in this order (worldart/inventory.py):
  web/art/vector/overrides/<path>.svg  drawn by hand after the shipped image
                                        (see the README there);
  web/art/vector/source/<path>.svg     the artists' own drawing, cut out of
                                        data-src/ by --cut: the source of truth.
Images with neither stay pixels; report.md lists them with their sizes.
Checks (worldart/check.py, thresholds in worldart/config.py): an artists'
drawing against the shipped image for major differences only (a part missing
or extra, another silhouette, a large area in another colour); a drawing made
by hand against it pixel for pixel at 1x; each mesh against its SVG for looking
the same. Comparison pages and report.md go to --work: per image the original
enlarged, the SVG and the mesh drawn at that size, where they differ, and the
mesh as the game shows it at its largest zoom.

Usage:  pip install shapely svgelements resvg-py pillow numpy   (node: playwright; npx svgo)
        python3 web/scripts/world-art.py --cut     # data-src/ -> web/art/vector/source
        python3 web/scripts/world-art.py [--work DIR] [--dry] [path-filter ...]
"""
import argparse, gzip, json, os, shutil, subprocess
import numpy as np
from PIL import Image

from worldart import check, inventory, mesh, sheets
from worldart.config import ACCEPTED, DATA, OUT, ROOT, SHEET_WIDTH, ZOOM, tolerance
from worldart.cut import cut
from worldart.node import node


def in_frames(im, frames, s):
    """im (drawn at s x the original's size) with what lies outside the frames'
    grid cells cleared: the game never shows it, and the mesh leaves it out."""
    keep = Image.new('L', im.size)
    for x, y, w, h in frames:
        keep.paste(255, (x * s, y * s, (x + w) * s, (y + h) * s))
    out = Image.new('RGBA', im.size)
    out.paste(im.convert('RGBA'), mask=keep)
    return out


def main():
    ap = argparse.ArgumentParser(description=__doc__.split('\n')[0])
    ap.add_argument('--cut', action='store_true', help="cut the artists' drawings into web/art/vector/source, then stop")
    ap.add_argument('--work', default='/tmp/world-art')
    ap.add_argument('--dry', action='store_true', help='check only; leave web/public alone')
    ap.add_argument('filters', nargs='*', help='only images whose path contains one of these')
    args = ap.parse_args()
    if args.cut:
        return cut()
    work = args.work
    grids = inventory.frame_grids()
    accepted = json.load(open(ACCEPTED))

    # 1. the SVGs, through SVGO (what ships is what is checked)
    jobs, missing = [], []
    shutil.rmtree(os.path.join(work, 'raw'), ignore_errors=True)
    for rel in inventory.world_images():
        if args.filters and not any(f in rel for f in args.filters):
            continue
        img = Image.open(os.path.join(DATA, rel))
        if img.width * img.height <= 4:  # 1x1 placeholders: a part this character has not got
            continue
        found = inventory.svg_source(rel)
        if not found:
            missing.append((rel, img.size))
            continue
        raw = os.path.join(work, 'raw', rel + '.svg')
        os.makedirs(os.path.dirname(raw), exist_ok=True)
        shutil.copy(found[1], raw)
        stem = os.path.join(work, 'render', rel)
        os.makedirs(os.path.dirname(stem), exist_ok=True)
        jobs.append(dict(rel=rel, img=img, kind=found[0], stem=stem, s=max(1, round(SHEET_WIDTH / max(img.size))),
                         svg=os.path.join(work, 'svgo', rel + '.svg'), frames=inventory.frames_of(rel, img.size, grids),
                         crop=sheets.busiest(img, round(SHEET_WIDTH / ZOOM))))
    if jobs:
        subprocess.run(['npx', '-y', 'svgo', '-q', '-r', '-p', '2', '--multipass', '-f', os.path.join(work, 'raw'),
                        '-o', os.path.join(work, 'svgo')], check=True, cwd=ROOT)

    # 2. each SVG against the shipped image
    check.render_svgs([(j['svg'], j['stem'] + '.1x.png', 1, None) for j in jobs]
                      + [(j['svg'], j['stem'] + '.big.png', j['s'], None) for j in jobs])
    for j in jobs:
        mine = Image.open(j['stem'] + '.1x.png')
        if j['kind'] == 'source':
            j['diff'] = check.major_differences(j['img'], mine)
            j['ok'] = not j['diff'].any()
            j['verdict'] = 'major difference: ' + (f'{j["diff"].mean() * 100:.0f}% of the area' if j['diff'].any() else 'none')
        else:
            j['ok'], shape, colour = check.close(j['img'], mine)
            j['diff'] = sheets.difference(j['img'], mine)
            j['verdict'] = f'1x vs PNG: shape {shape:.3f} colour {colour * 100:.1f}%'
            if not j['ok'] and j['rel'] in accepted:
                j['ok'] = True
                j['verdict'] += f' (accepted: {accepted[j["rel"]]})'

    # 3. each mesh against its SVG, at the comparison pictures' size (1x hides the geometry of tiny images)
    docs = json.loads(node('svg-shapes.mjs', *[j['svg'] for j in jobs])) if jobs else []
    for j, doc in zip(jobs, docs):
        m = mesh.build(doc, j['frames'], tolerance(*j['img'].size))
        j['wxm'], j['tris'], j['skipped'] = gzip.compress(m.encode(), 9, mtime=0), m.triangles(), doc['skipped']
        w, h = j['img'].size
        data = gzip.decompress(j['wxm'])
        j['mesh'] = mesh.rasterize(data, w, h, j['s'])
        j['big'] = in_frames(Image.open(j['stem'] + '.big.png'), j['frames'], j['s'])
        j['mesh_ok'], shape, colour = check.close(j['big'], j['mesh'])
        j['mesh_verdict'] = f'{j["tris"]} triangles; vs SVG: shape {shape:.3f} colour {colour * 100:.1f}%'
        j['close'] = mesh.rasterize(data, w, h, ZOOM, j['crop'])

    # 4. ship what passed; report
    manifest_path = os.path.join(OUT, 'manifest.json')
    manifest = json.load(open(manifest_path)) if os.path.exists(manifest_path) else {}
    rows = []
    with open(os.path.join(work, 'report.md'), 'w') as f:
        f.write('| image | SVG | vs shipped image | mesh | SVG gzip KB | mesh gzip KB | original KB |\n|---|---|---|---|---|---|---|\n')
        for j in jobs:
            rel, ok = j['rel'], j['ok'] and j['mesh_ok']
            base = os.path.splitext(rel)[0]
            svg_gz = len(gzip.compress(open(j['svg'], 'rb').read(), 9))
            f.write(f'| {rel} | {j["kind"]} | {j["verdict"]} | {j["mesh_verdict"]} | {svg_gz / 1024:.1f} | '
                    f'{len(j["wxm"]) / 1024:.1f} | {os.path.getsize(os.path.join(DATA, rel)) / 1024:.1f} |\n')
            print(f'{rel:45s} {j["kind"]:9s} {"PASS" if ok else "FAIL"}  {j["verdict"]}; mesh: {j["mesh_verdict"]}'
                  + (f'; not drawn: {j["skipped"]}' if j['skipped'] else ''), flush=True)
            if not args.dry:
                if ok:
                    os.makedirs(os.path.dirname(os.path.join(OUT, base)), exist_ok=True)
                    shutil.copy(j['svg'], os.path.join(OUT, base + '.svg'))
                    open(os.path.join(OUT, base + '.wxm'), 'wb').write(j['wxm'])
                    manifest[rel] = {'svg': base + '.svg', 'mesh': base + '.wxm'}
                elif manifest.pop(rel, None):
                    for ext in ('.svg', '.wxm'):
                        os.remove(os.path.join(OUT, base + ext))
            s, big = j['s'], j['big']
            enlarge = lambda im: im.convert('RGBA').resize((im.width * s, im.height * s), Image.NEAREST)
            rows.append(sheets.row(f'{rel} ({j["kind"]}): {"pass" if ok else "FAIL"}; {j["verdict"]}; mesh {j["mesh_verdict"]}', [
                (enlarge(j['img']), f'original {s}x'),
                *([(sheets.highlight(big, j['diff']), f'SVG {s}x, major differences red')] if j['kind'] == 'source' else
                  [(big, f'SVG {s}x'), (enlarge(j['diff']), f'1x vs PNG {s}x')]),
                (j['mesh'], f'mesh {s}x'), (sheets.difference(big, j['mesh']), 'mesh vs SVG'),
                (j['close'], f'mesh {ZOOM}x (game max)')]))
        f.write(f'\n{len(missing)} images have no SVG yet ({sum(w * h for _, (w, h) in missing)} pixels):\n\n')
        f.writelines(f'- {rel} {w}x{h}\n' for rel, (w, h) in missing)
    if not args.dry:
        with open(manifest_path, 'w') as f:
            json.dump(dict(sorted(manifest.items())), f, indent=0)
            f.write('\n')
    n = sum(j['ok'] and j['mesh_ok'] for j in jobs)
    print(f'{n}/{len(jobs)} pass, {len(missing)} without SVG; comparison pages:',
          *sheets.pages(rows, os.path.join(work, 'compare.png')))


if __name__ == '__main__':
    np.seterr(all='ignore')
    main()
