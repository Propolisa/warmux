#!/usr/bin/env python3
"""One-off offline step (NOT run in CI): remaster the low-res menu art the web
GUI shows large into web/public/hd/, mirroring engine/data relative paths.

Model: Real-ESRGAN x4plus_anime_6B (BSD-3, xinntao/Real-ESRGAN), ONNX export from
  https://huggingface.co/RekluzLabs/realesrgan_anime6b.onnx
  (realesrgan_anime6b.onnx, sha256 45bd5493...1625a667), run with onnxruntime on CPU.
Every image is upscaled 4x by the model, then (if a smaller target scale is
listed below) Lanczos-downsampled to that scale. Alpha is upscaled by running the
alpha channel through the model as a grey image (as Real-ESRGAN's own
inference script does); the model and Lanczos leave a faint haze (alpha 1-16) over
the original's transparent areas, which clean() clears. Opaque photos/backgrounds -> WebP q88, everything
with alpha -> optimized PNG (the small menu icons -> WebP, see below). Images containing small text (help_*) are
left out (see KEPT); i_network and the tiny player_* icons use Lanczos (see CLASSICAL).

Usage:  pip install onnxruntime pillow numpy
        python3 web/scripts/upscale-art.py path/to/realesrgan_anime6b.onnx [name-filter...]
        python3 web/scripts/upscale-art.py --sheet     # contact sheet -> docs/screenshots/art-sheet*.png
        python3 web/scripts/upscale-art.py --compare   # before/after -> docs/screenshots/art-upscale-compare.png
Takes a few minutes on 4 CPU cores.
"""
import glob, os, re, sys
import numpy as np
import onnxruntime as ort
from PIL import Image

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), '..', '..'))
DATA = os.path.join(ROOT, 'engine', 'data')
OUT = os.path.join(ROOT, 'web', 'public', 'hd')

# (path relative to engine/data, final scale, output format)
JOBS = [(f'menu/{n}', 2, 'webp') for n in
        ['background.jpg', 'background_main.jpg', 'background_loading.jpg', 'background_network.jpg']]
JOBS += [(f'menu/i_{n}.png', 4, 'png') for n in
         ['play', 'network', 'options', 'help', 'credits', 'quit', 'backtobattle', 'replay']]
JOBS += [('menu/podium.png', 4, 'png'), ('icon/warmux_128x128.png', 2, 'png'),
         ('../../logo.png', 4, 'png'), ('map/random_map.jpg', 3, 'webp')]
# Map previews: the file each config.xml names (preview.jpg for most).
JOBS += [(f'map/{os.path.basename(os.path.dirname(c))}/{f}', 3, 'webp') for c in sorted(glob.glob(f'{DATA}/map/*/config.xml'))
         for f in re.findall(r'name="preview" file="([^"]+)"', open(c).read())]
JOBS += [(os.path.relpath(p, DATA), 4, 'png') for p in sorted(glob.glob(f'{DATA}/team/*/flag64.png'))]
# Weapon icons (48 px): the Game tab's weapon settings, the HUD and the weapons menu show them larger.
JOBS += [(os.path.relpath(p, DATA), 3, 'webp') for p in sorted(glob.glob(f'{DATA}/weapon/*/*_ico.png'))]
# The player kinds (38 x 30, team boxes): Lanczos (see CLASSICAL), at their own size (see WRAP).
PLAYERS = [f'menu/player_{w}_{k}.png' for w in ['local', 'remote'] for k in ['human', 'ai', 'ai_dumb', 'ai_strong']]
JOBS += [(p, 4, 'webp') for p in PLAYERS]
# The original touch bar, whose buttons the touch controls show: its pictures on
# their own, without the bar's translucent white (see UNPANEL).
JOBS += [('interface/not_skin/background_control_interface.png', 3, 'webp')]
UNPANEL = {'interface/not_skin/background_control_interface.png': 340}  # x of an empty column of the bar
# Buttons and icons with no vector original (the others: vector-icons.mjs).
JOBS += [(f'menu/{n}.png', 4, 'webp') for n in
         ['save', 'warning', 'refresh', 'add_custom_team', 'del_custom_team', 'display_energy', 'display_name', 'multisky',
          'fullscreen', 'sound_effects_enable', 'left-right_mouse', 'scroll_on_border', 'ico_maps']]
# Off-centre in their button or ring: padded so that their optical centre (halfway
# between the opaque art's bounding-box centre and its centroid) is the image's.
CENTRE = {'menu/save.png', 'menu/scroll_on_border.png', 'menu/left-right_mouse.png'}
# Pictures the menus show at their own size (in the rings of spin buttons and
# check boxes): the WebP goes inside an SVG of the original's size (.svg).
WRAP = {f'menu/{n}.png' for n in ['display_energy', 'display_name', 'multisky', 'fullscreen',
                                   'sound_effects_enable', 'left-right_mouse', 'scroll_on_border']} | set(PLAYERS)

# GUI images deliberately left at original resolution (text-heavy: the model
# mangles glyphs and the WEB GUI recreates text in CSS anyway).
KEPT = ['menu/help_shortkeys.png', 'menu/help_touch_interface.png']
# Files where the model changed the character (thick black outline round the
# globe, altered penguin eyes; the player kinds, too tiny: it invents or erases
# their eyes): classical Lanczos + light unsharp mask instead.
CLASSICAL = {'menu/i_network.png'} | set(PLAYERS)
SHOTS = os.path.join(ROOT, 'docs', 'screenshots')

TILE, PAD = 192, 16


def sr(sess, rgb):
    """rgb: HxWx3 float32 0..1 -> 4H x 4W x 3, tiled to bound memory."""
    h, w, _ = rgb.shape
    out = np.zeros((h * 4, w * 4, 3), np.float32)
    for y in range(0, h, TILE):
        for x in range(0, w, TILE):
            y0, x0 = max(y - PAD, 0), max(x - PAD, 0)
            y1, x1 = min(y + TILE + PAD, h), min(x + TILE + PAD, w)
            t = rgb[y0:y1, x0:x1].transpose(2, 0, 1)[None]
            r = sess.run(None, {'input': np.ascontiguousarray(t)})[0][0].transpose(1, 2, 0)
            ty, tx = (y - y0) * 4, (x - x0) * 4
            th, tw = min(TILE, h - y) * 4, min(TILE, w - x) * 4
            out[y * 4:y * 4 + th, x * 4:x * 4 + tw] = r[ty:ty + th, tx:tx + tw]
    return np.clip(out, 0, 1)


def upscale(sess, im):
    has_alpha = im.mode in ('RGBA', 'LA', 'PA') or (im.mode == 'P' and 'transparency' in im.info)
    im = im.convert('RGBA' if has_alpha else 'RGB')
    a = np.asarray(im, np.float32) / 255
    rgb = sr(sess, a[..., :3])
    if has_alpha:
        al = sr(sess, np.repeat(a[..., 3:4], 3, axis=2)).mean(axis=2, keepdims=True)
        rgb = np.concatenate([rgb, al], axis=2)
    return Image.fromarray((rgb * 255 + 0.5).astype(np.uint8), 'RGBA' if has_alpha else 'RGB')


def clean(big, orig):
    """Fully transparent wherever the original is, more than a pixel away from its art."""
    a = np.asarray(orig.convert('RGBA'))[..., 3]
    if a.min() == 255:
        return big
    from PIL import ImageFilter
    near = Image.fromarray(a).filter(ImageFilter.MaxFilter(3)).resize(big.size, Image.NEAREST)
    out = np.array(big.convert('RGBA'))
    out[np.asarray(near) == 0] = 0
    return Image.fromarray(out)


def unpanel(im, x):
    """Takes the translucent white panel out from under the art: each row's panel
    alpha p is read in column x, and art (aF, F) over it composited back out of
    P = aF + p (1 - aF), P C = aF F + (1 - aF) p 255."""
    a = np.asarray(im.convert('RGBA'), np.float32) / 255
    p = a[:, x:x + 1, 3:4]
    af = np.clip((a[..., 3:4] - p) / (1 - p + 1e-6), 0, 1)
    af[af < 0.02] = 0  # rounding of the panel's own alpha
    f = np.clip((a[..., :3] * a[..., 3:4] - (1 - af) * p) / np.maximum(af, 1e-6), 0, 1)
    return Image.fromarray((np.concatenate([f, af], axis=2) * 255 + 0.5).astype(np.uint8), 'RGBA')


def centre(im):
    a = np.asarray(im)[..., 3] >= 128
    ys, xs = np.nonzero(a)
    c = [((v.min() + v.max() + 1) / 2 + v.mean() + 0.5) / 2 for v in (xs, ys)]
    d = [round(2 * (ci - n / 2)) for ci, n in zip(c, im.size)]  # > 0: pad after, < 0: pad before
    out = Image.new('RGBA', (im.width + abs(d[0]), im.height + abs(d[1])))
    out.paste(im, (max(0, -d[0]), max(0, -d[1])))
    return out


def _font(size):
    from PIL import ImageFont
    try:
        return ImageFont.truetype(os.path.join(DATA, 'font', 'Ubuntu-R.ttf'), size)
    except OSError:
        return ImageFont.load_default()


def _checker(w, h, s=8):
    c = Image.new('RGB', (w, h), (255, 255, 255))
    from PIL import ImageDraw
    d = ImageDraw.Draw(c)
    for y in range(0, h, s):
        for x in range((y // s % 2) * s, w, 2 * s):
            d.rectangle([x, y, x + s - 1, y + s - 1], fill=(204, 204, 204))
    return c


def sheet():
    """Labelled contact sheet of every GUI image (HD outputs + originals kept)."""
    from PIL import ImageDraw
    groups = {'menu': [], 'interface': [], 'icon': [], 'logo': [], 'flags': [], 'map previews': []}
    files = sorted(glob.glob(f'{OUT}/**/*.*', recursive=True))
    files += [os.path.join(DATA, k) for k in KEPT]
    for f in files:
        rel = os.path.relpath(f, OUT if f.startswith(OUT) else DATA)
        top = rel.split(os.sep)[0]
        g = {'team': 'flags', 'map': 'map previews'}.get(top, top if top in groups else 'logo')
        label = rel + ('' if f.startswith(OUT) else ' (orig)')
        groups[g].append((f, label))
    CELL, CAP, GAP, W = 256, 30, 12, 4 * 256 + 5 * 12
    font, hfont = _font(13), _font(22)
    pages, page, y = [], None, 0

    def new_page():
        nonlocal page, y
        page = Image.new('RGB', (W, 4000), (40, 40, 48)); y = GAP
        pages.append(page)
    new_page()
    for g, items in groups.items():
        if not items:
            continue
        rows = (len(items) + 3) // 4
        if y + 34 + (CELL + CAP + GAP) > 4000:
            new_page()
        ImageDraw.Draw(page).text((GAP, y), f'{g} ({len(items)})', font=hfont, fill='white'); y += 34
        for r in range(rows):
            if y + CELL + CAP + GAP > 4000:
                new_page()
            for c, (f, label) in enumerate(items[r * 4:r * 4 + 4]):
                im = Image.open(f); dims = f'{im.width}x{im.height}'
                im = im.convert('RGBA'); im.thumbnail((CELL, CELL), Image.LANCZOS)
                x = GAP + c * (CELL + GAP)
                bg = _checker(CELL, CELL); bg.paste(im, ((CELL - im.width) // 2, (CELL - im.height) // 2), im)
                page.paste(bg, (x, y))
                ImageDraw.Draw(page).text((x, y + CELL + 3), f'{label}  {dims}', font=font, fill=(230, 230, 230))
            y += CELL + CAP + GAP
    out = []
    for i, p in enumerate(pages):
        # crop unused bottom of each page
        bbox_y = 4000 if p is not pages[-1] else y
        name = 'art-sheet.png' if len(pages) == 1 else f'art-sheet-{i + 1}.png'
        os.makedirs(SHOTS, exist_ok=True)
        p.crop((0, 0, W, bbox_y)).quantize(256, method=Image.Quantize.MEDIANCUT).save(os.path.join(SHOTS, name), optimize=True)
        out.append(name)
    print('sheet:', ', '.join(out))


def compare():
    """Side-by-side before (nearest/bicubic-enlarged original) / after."""
    from PIL import ImageDraw
    pairs = [('menu/background_main.jpg', 'menu/background_main.webp', (860, 40, 1020, 160)),
             ('menu/i_play.png', 'menu/i_play.png', None),
             ('team/gnu/flag64.png', 'team/gnu/flag64.png', None),
             ('map/aquarium/preview.jpg', 'map/aquarium/preview.webp', (80, 60, 208, 156))]
    S, rows, font = 400, [], _font(18)
    for src, dst, box in pairs:
        a = Image.open(os.path.join(DATA, src)).convert('RGBA'); b = Image.open(os.path.join(OUT, dst)).convert('RGBA')
        if box:  # crop the same region from both
            k = b.width / a.width
            a = a.crop(box); b = b.crop(tuple(int(v * k) for v in box))
        a = a.resize((S, S * a.height // a.width), Image.BICUBIC); b = b.resize(a.size, Image.LANCZOS)
        row = Image.new('RGB', (2 * S + 30, a.height + 30), (40, 40, 48))
        for i, im in enumerate((a, b)):
            bg = _checker(*im.size); bg.paste(im, (0, 0), im); row.paste(bg, (10 + i * (S + 10), 25))
        d = ImageDraw.Draw(row)
        d.text((10, 3), f'{src}  original (bicubic)', font=font, fill='white')
        d.text((20 + S, 3), 'Real-ESRGAN anime_6B', font=font, fill='white')
        rows.append(row)
    c = Image.new('RGB', (rows[0].width, sum(r.height for r in rows)), (40, 40, 48)); y = 0
    for r in rows:
        c.paste(r, (0, y)); y += r.height
    os.makedirs(SHOTS, exist_ok=True)
    c.save(os.path.join(SHOTS, 'art-upscale-compare.png'), optimize=True)
    print('compare saved')


def main():
    if '--sheet' in sys.argv:
        return sheet()
    if '--compare' in sys.argv:
        return compare()
    model = sys.argv[1] if len(sys.argv) > 1 else 'realesrgan_anime6b.onnx'
    opts = ort.SessionOptions(); opts.intra_op_num_threads = os.cpu_count()
    sess = ort.InferenceSession(model, opts, providers=['CPUExecutionProvider'])
    only = sys.argv[2:]  # optional filter substrings
    for rel, scale, fmt in JOBS:
        if only and not any(s in rel for s in only):
            continue
        src = os.path.normpath(os.path.join(DATA, rel))
        if not os.path.exists(src):
            continue
        orig = Image.open(src)
        if rel in UNPANEL:
            orig = unpanel(orig, UNPANEL[rel])
        if rel in CLASSICAL:
            from PIL import ImageFilter
            big = orig.convert('RGBA').resize((orig.width * 4, orig.height * 4), Image.LANCZOS)
            big = big.filter(ImageFilter.UnsharpMask(radius=2, percent=60, threshold=2))
        else:
            big = upscale(sess, orig)
        if scale != 4:
            big = big.resize((orig.width * scale, orig.height * scale), Image.LANCZOS)
        big = clean(big, orig)
        if rel in CENTRE:
            big = centre(big)
        # repo-root logo.png -> hd/logo.png; everything else mirrors engine/data
        dest = os.path.join(OUT, os.path.splitext(os.path.normpath(rel).lstrip('./'))[0] + '.' + fmt)
        os.makedirs(os.path.dirname(dest), exist_ok=True)
        if rel in WRAP:
            import base64, io
            buf = io.BytesIO(); big.save(buf, 'WEBP', quality=88, method=6)
            dest = dest[:-4] + 'svg'
            with open(dest, 'w') as f:
                f.write(f'<svg xmlns="http://www.w3.org/2000/svg" width="{big.width / scale:g}" height="{big.height / scale:g}">'
                        f'<image href="data:image/webp;base64,{base64.b64encode(buf.getvalue()).decode()}" width="100%" height="100%"/></svg>')
        elif fmt == 'webp':
            big.save(dest, 'WEBP', quality=88, method=6)
        else:
            big.save(dest, 'PNG', optimize=True)
        print(f'{rel} {orig.size} -> {big.size} {os.path.getsize(dest) // 1024} KB', flush=True)


if __name__ == '__main__':
    main()
