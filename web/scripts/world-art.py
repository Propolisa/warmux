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
        python3 web/scripts/world-art.py --coverage [path-filter ...]   # what has no SVG yet
        python3 web/scripts/world-art.py [--work DIR] [--dry] [path-filter ...]
"""
import argparse, base64, fcntl, gzip, json, math, os, re, shutil, subprocess
import numpy as np
from PIL import Image

from worldart import check, inventory, mesh, sheets
from worldart.config import ACCEPTED, DATA, OUT, PREVIEW, ROOT, SHEET_WIDTH, ZOOM, tolerance
from worldart.cut import cut
from worldart.node import node


PICTURE = re.compile(r'(href=")([^"#:]+)(")')  # a picture by its file name, beside the shipped image


def as_exported(text):
    """An artists' drawing as their exporter drew it: of two gradient stops at offset 0
    the browser pads with the first, their exporter (cairo) with the second, which is
    what the shipped image shows (qingqong's tower face), so the first is dropped."""
    def stops(g):
        t = g.group(0)
        st = list(re.finditer(r'<stop\b[^>]*?(?:/>|>\s*</stop>)', t))
        off = []
        for x in st:
            m = re.search(r'offset="([^"]*)"', x.group(0))
            v = m.group(1) if m else '0'
            off.append(float(v[:-1]) / 100 if v.endswith('%') else float(v))
        if len(off) < 2 or off[0] > 0 or off[1] > 0:
            return t
        return t[:st[0].start()] + t[st[0].end():]
    return re.sub(r'<(linear|radial)Gradient\b[^>]*>.*?</\1Gradient>', stops, text, flags=re.S)


def with_pictures(svg, rel, out):
    """Copy of an SVG whose pictures (images it names by file name, from the
    shipped image's folder) are inlined, for the browser."""
    folder = os.path.dirname(os.path.join(DATA, rel))
    def inline(m):
        data = base64.b64encode(open(os.path.join(folder, m.group(2)), 'rb').read()).decode()
        kind = os.path.splitext(m.group(2))[1][1:].lower().replace('jpg', 'jpeg')
        return f'{m.group(1)}data:image/{kind};base64,{data}{m.group(3)}'
    os.makedirs(os.path.dirname(out), exist_ok=True)
    open(out, 'w').write(PICTURE.sub(inline, open(svg).read()))
    return out


def ship_svg(svg, rel, base):
    """The SVG into OUT, its pictures beside it as WebP."""
    folder = os.path.dirname(os.path.join(DATA, rel))
    def webp(m):
        name = os.path.splitext(m.group(2))[0] + '.webp'
        Image.open(os.path.join(folder, m.group(2))).save(os.path.join(os.path.dirname(os.path.join(OUT, base)), name), 'WEBP', quality=90, method=6)
        return m.group(1) + name + m.group(3)
    open(os.path.join(OUT, base + '.svg'), 'w').write(PICTURE.sub(webp, open(svg).read()))


def drawn(rel):
    """Whether an image needs an SVG: 1x1 placeholders (a part this character
    has not got) do not."""
    w, h = Image.open(os.path.join(DATA, rel)).size
    return w * h > 4


def coverage(filters):
    """Per folder: images without an SVG / images."""
    rels = [r for r in inventory.world_images() if (not filters or any(f in r for f in filters)) and drawn(r)]
    folders = sorted({os.path.dirname(r) for r in rels})
    for top in sorted({f.split('/')[0] for f in folders}):
        n = [r for r in rels if r.startswith(top + '/')]
        print(f'{top}: {sum(not inventory.svg_source(r) for r in n)} of {len(n)} without SVG')
        for f in folders:
            if f.split('/')[0] == top:
                m = [os.path.basename(r) for r in rels if os.path.dirname(r) == f and not inventory.svg_source(r)]
                if m:
                    print(f'  {f}: {len(m)}  ' + ' '.join(m))


def unship(base):
    """Remove what ship_svg and the mesh wrote for base from OUT."""
    svg = os.path.join(OUT, base + '.svg')
    for m in PICTURE.finditer(open(svg).read()):
        os.remove(os.path.join(os.path.dirname(svg), m.group(2)))
    os.remove(svg)
    os.remove(os.path.join(OUT, base + '.wxm'))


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
    ap.add_argument('--coverage', action='store_true', help='count the images without an SVG, by folder, then stop')
    ap.add_argument('filters', nargs='*', help='only images whose path contains one of these')
    args = ap.parse_args()
    if args.cut:
        return cut(args.filters)
    if args.coverage:
        return coverage(args.filters)
    work = args.work
    grids = inventory.frame_grids()
    accepted = json.load(open(ACCEPTED))

    # 1. the SVGs, through SVGO (what ships is what is checked)
    jobs, missing = [], []
    shutil.rmtree(os.path.join(work, 'raw'), ignore_errors=True)
    for rel in inventory.world_images():
        if args.filters and not any(f in rel for f in args.filters):
            continue
        if not drawn(rel):
            continue
        img = Image.open(os.path.join(DATA, rel))
        found = inventory.svg_source(rel)
        if not found:
            missing.append((rel, img.size))
            continue
        raw = os.path.join(work, 'raw', rel + '.svg')
        os.makedirs(os.path.dirname(raw), exist_ok=True)
        if found[0] == 'source':
            open(raw, 'w').write(as_exported(open(found[1]).read()))
        else:
            shutil.copy(found[1], raw)
        stem = os.path.join(work, 'render', rel)
        os.makedirs(os.path.dirname(stem), exist_ok=True)
        s = max(1, round(SHEET_WIDTH / max(img.size)))
        jobs.append(dict(rel=rel, img=img, kind=found[0], stem=stem, s=s, k=max(1, math.ceil(max(img.size) * s / PREVIEW)),
                         svg=os.path.join(work, 'svgo', rel + '.svg'), frames=inventory.frames_of(rel, img.size, grids),
                         crop=sheets.busiest(img, round(SHEET_WIDTH / ZOOM))))
    if jobs:
        subprocess.run(['npx', '-y', 'svgo', '-q', '-r', '-p', '2', '--multipass', '--config', os.path.join(ROOT, 'web', 'scripts', 'worldart', 'svgo.config.mjs'), '-f', os.path.join(work, 'raw'),
                        '-o', os.path.join(work, 'svgo')], check=True, cwd=ROOT)

    for j in jobs:
        j['view'] = with_pictures(j['svg'], j['rel'], os.path.join(work, 'view', j['rel'] + '.svg'))

    # 2. each SVG against the shipped image
    check.render_svgs([(j['view'], j['stem'] + '.1x.png', 1, None) for j in jobs]
                      + [(j['view'], j['stem'] + '.big.png', j['s'], None) for j in jobs]
                      + [(j['view'], j['stem'] + '.small.png', 1 / j['k'], None) for j in jobs if j['k'] > 1])
    for j in jobs:
        mine = Image.open(j['stem'] + '.1x.png')
        if j['kind'] == 'source':
            j['diff'] = check.major_differences(j['img'], mine)
            j['ok'] = not j['diff'].any()
            j['verdict'] = 'major difference: ' + (f'{j["diff"].mean() * 100:.0f}% of the area' if j['diff'].any() else 'none')
        else:
            j['ok'], shape, colour, blocks = check.close(j['img'], mine)
            j['diff'] = sheets.difference(j['img'], mine)
            solid, seams = check.solid_errors(j['img'], mine), check.seams(j['img'], mine)
            j['verdict'] = f'1x vs PNG: shape {shape:.3f} colour {colour * 100:.1f}%' + (f' coherent errors {blocks}' if blocks else '') \
                + (f' solid errors {solid} px' if solid else '') + (f' seams {seams} px' if seams else '')
            j['ok'] = j['ok'] and not solid and not seams
            why = next((accepted[r] for r in [j['rel']] + inventory.twins(j['rel']) if r in accepted), None)  # or its twin's
            if why and not solid and not seams:  # nothing accepted excuses a solid region of error or a seam
                j['ok'] = True
                j['verdict'] += f' (accepted: {why})'

    # 3. each mesh against its SVG, at the comparison pictures' size (1x hides the geometry of tiny images)
    docs = json.loads(node('svg-shapes.mjs', *[j['view'] for j in jobs])) if jobs else []
    for j, doc in zip(jobs, docs):
        m = mesh.build(doc, j['frames'], tolerance(*j['img'].size, j['rel']))
        j['wxm'], j['tris'], j['skipped'], j['blur'] = gzip.compress(m.encode(), 9, mtime=0), m.triangles(), doc['skipped'], doc.get('blur')
        w, h = j['img'].size
        data = gzip.decompress(j['wxm'])
        j['mesh'] = mesh.rasterize(data, w, h, j['s'])
        j['big'] = in_frames(Image.open(j['stem'] + '.big.png'), j['frames'], j['s'])
        j['mesh_ok'], shape, colour, _ = check.close(j['big'], j['mesh'], coherent=False)
        streaks = check.streaks(j['big'], j['mesh'])
        j['mesh_ok'] &= not streaks and not j['skipped']  # an element not drawn is content missing
        j['mesh_verdict'] = f'{j["tris"]} triangles; vs SVG: shape {shape:.3f} colour {colour * 100:.1f}%' + (f' streaks {streaks}' if streaks else '')
        j['close'] = mesh.rasterize(data, w, h, ZOOM, j['crop'])
        if j['k'] > 1:
            j['small'] = mesh.rasterize(data, w, h, 1 / j['k'])

    # 4. ship what passed; report
    manifest_path = os.path.join(OUT, 'manifest.json')
    manifest = json.load(open(manifest_path)) if os.path.exists(manifest_path) else {}
    changes = {}  # {image: its entry, or None: unshipped}, merged into the manifest as it is at the end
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
                    ship_svg(j['svg'], rel, base)
                    open(os.path.join(OUT, base + '.wxm'), 'wb').write(j['wxm'])
                    changes[rel] = {'svg': base + '.svg', 'mesh': base + '.wxm', **({'blur': j['blur']} if j['blur'] else {})}
                elif rel in manifest:
                    changes[rel] = None
                    unship(base)
            s, big, k = j['s'], j['big'], j['k']
            enlarge = lambda im: im.convert('RGBA').resize((im.width * s, im.height * s), Image.NEAREST)
            # a layer larger than PREVIEW (s is 1): the whole of it drawn at 1/k, then the busiest PREVIEW / 2
            # square at 1x; nothing on the pages is resampled
            box = sheets.busiest(j['img'], PREVIEW // 2) if k > 1 else None
            show = lambda im: im if box is None else im.crop((box[0], box[1], box[0] + box[2], box[1] + box[3]))
            at = '' if box is None else f' at {box[0]},{box[1]}'
            rows.append(sheets.row(f'{rel} ({j["kind"]}): {"pass" if ok else "FAIL"}; {j["verdict"]}; mesh {j["mesh_verdict"]}', [
                *([(Image.open(j['stem'] + '.small.png'), f'SVG 1/{k}'), (j['small'], f'mesh 1/{k}')] if k > 1 else []),
                (show(enlarge(j['img'])), f'original {s}x' + at),
                *([(show(sheets.highlight(big, j['diff'])), 'SVG, major differences red')] if j['kind'] == 'source' else
                  [(show(big), 'SVG'), (show(enlarge(j['diff'])), '1x vs PNG')]),
                (show(j['mesh']), 'mesh'), (show(sheets.difference(big, j['mesh'])), 'mesh vs SVG'),
                (j['close'], f'mesh {ZOOM}x (game max)')]))
        f.write(f'\n{len(missing)} images have no SVG yet ({sum(w * h for _, (w, h) in missing)} pixels):\n\n')
        f.writelines(f'- {rel} {w}x{h}\n' for rel, (w, h) in missing)
    if not args.dry:
        for rel, _ in missing:  # its SVG is gone
            if rel in manifest:
                changes[rel] = None
                unship(os.path.splitext(rel)[0])
        # other runs (other folders) may have shipped meanwhile: their entries kept
        with open(manifest_path, 'a+') as f:
            fcntl.flock(f, fcntl.LOCK_EX)
            f.seek(0)
            text = f.read()
            manifest = json.loads(text) if text.strip() else {}
            for rel, entry in changes.items():
                if entry is None:
                    manifest.pop(rel, None)
                else:
                    manifest[rel] = entry
            f.seek(0)
            f.truncate()
            json.dump(dict(sorted(manifest.items())), f, indent=0)
            f.write('\n')
    n = sum(j['ok'] and j['mesh_ok'] for j in jobs)
    print(f'{n}/{len(jobs)} pass, {len(missing)} without SVG; comparison pages:',
          *sheets.pages(rows, os.path.join(work, 'compare.png')))


if __name__ == '__main__':
    np.seterr(all='ignore')
    main()
