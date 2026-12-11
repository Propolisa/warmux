"""Which images the world draws, their frames, and where each one's SVG comes from."""
import functools, glob, os, re
from PIL import Image
from .config import ART, DATA, WORLD


def world_images():
    """Paths (under engine/data) of the images the game world draws."""
    out = []
    for top in WORLD:
        for p in sorted(glob.glob(f'{DATA}/{top}/**/*.*', recursive=True)):
            rel = os.path.relpath(p, DATA)
            name = os.path.basename(rel)
            if re.search(r'\.(png|jpe?g)$', name) and not name.startswith('preview') and not name.endswith('_ico.png') \
                    and (top != 'map' or name in _map_layers(os.path.dirname(p))):
                out.append(rel)
    return out


def _map_layers(folder):
    """The images a map's config.xml names, but its preview (map/random_map.jpg,
    in no map's folder, is the menu's)."""
    try:
        text = open(os.path.join(folder, 'config.xml'), encoding='utf-8', errors='replace').read()
    except FileNotFoundError:
        return set()
    text = re.sub(r'<!--.*?-->', '', text, flags=re.S)
    return {f for n, f in re.findall(r'<surface\s+name="([^"]*)"\s+file="([^"]+)"', text) if n != 'preview'} \
        | set(re.findall(r'<image\s+file="([^"]+)"', text))


def frame_grids():
    """{image path: [(x, y, w, h)]} from the sprite <grid>s in the XML files
    (body/*.xml apply to every team's folder)."""
    grids = {}
    teams = [os.path.relpath(d, DATA) for d in sorted(glob.glob(f'{DATA}/body/*/'))]
    for xml in glob.glob(f'{DATA}/**/*.xml', recursive=True):
        text = re.sub(r'<!--.*?-->', '', open(xml, encoding='utf-8', errors='replace').read(), flags=re.S)
        base = os.path.relpath(os.path.dirname(xml), DATA)
        for m in re.finditer(r'<image\s+file="([^"]+)"\s*>\s*<grid\s([^>]*)/?>', text):
            a = dict(re.findall(r'(\w+)="([^"]*)"', m.group(2)))
            px, py = map(int, a.get('pos', '0,0').split(','))
            w, h = map(int, a['size'].split(','))
            cols, rows = map(int, a.get('array', '1,1').split(','))
            cells = [(px + c * w, py + r * h, w, h) for r in range(rows) for c in range(cols)]
            for b in teams if base == 'body' else [base, '.']:
                rel = os.path.normpath(os.path.join(b, m.group(1)))
                if os.path.exists(os.path.join(DATA, rel)):
                    grids.setdefault(rel, cells)
    return grids


def frames_of(rel, size, grids):
    """The image's frames: its grid cells that fit, or the whole image."""
    w, h = size
    cells = [c for c in grids.get(rel, []) if c[0] + c[2] <= w and c[1] + c[3] <= h]
    return cells or [(0, 0, w, h)]


def svg_source(rel):
    """('overrides' | 'source', path) of the committed SVG for an image, or None
    (it stays pixels). A drawing made by hand wins over the artists' one, and an
    image's own drawing over that of an image with the same pixels (black_pupil
    and pupil, a missile two weapons fire)."""
    for r in [rel] + _twins().get(rel, []):
        for kind in ('overrides', 'source'):
            p = os.path.join(ART, kind, r + '.svg')
            if os.path.exists(p):
                return kind, p
    return None


def twins(rel):
    """The other images with the same pixels as rel (drawn by the same SVG)."""
    return _twins().get(rel, [])


@functools.cache
def _twins():
    """{image: the other images with the same pixels}"""
    by_size, out = {}, {}
    for rel in world_images():
        by_size.setdefault(Image.open(os.path.join(DATA, rel)).size, []).append(rel)
    for same in by_size.values():
        by_pixels = {}
        for rel in same if len(same) > 1 else []:
            by_pixels.setdefault(Image.open(os.path.join(DATA, rel)).convert('RGBA').tobytes(), []).append(rel)
        for group in by_pixels.values():
            for rel in group:
                out[rel] = [r for r in group if r != rel]
    return out
