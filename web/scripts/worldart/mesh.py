"""SVG -> WXM1 mesh: edges are geometry,
fills are paint parameters. Format: docs/ARCHITECTURE.md, "World art".

Input: the shapes svg-shapes.mjs reads out of an SVG, in paint order. Each
shape's fill and stroke (outlined) become regions: polygons in the original
image's pixels, clipped to its clip paths and to each frame's grid cell, with
the parts hidden under opaque regions painted later cut away; curves become
polylines within a tolerance (config.tolerance()), triangulated (constrained Delaunay). Each region
has one paint: a flat colour, a linear/radial gradient as parameters (the
renderer evaluates it per pixel), or a texture (a picture fill, or a blurred
shape rendered by resvg).
"""
import base64, io, math, struct
import numpy as np
import shapely
from shapely import affinity
from svgelements import Path, Move, Close, Line, QuadraticBezier, Arc
from PIL import Image, ImageDraw, ImageFilter

from .config import BLUR_SCALE, MAX_TEXTURE, MOTIF_TOL, ZOOM


# --- geometry -------------------------------------------------------------

def _cubic(p, tol):
    """Points of a cubic (4x2 array) after p[0], with the flattening error <= tol."""
    dd = max(np.hypot(*(p[0] - 2 * p[1] + p[2])), np.hypot(*(p[1] - 2 * p[2] + p[3])))
    n = max(1, math.ceil(math.sqrt(6 * dd / (8 * tol))))
    t = np.linspace(0, 1, n + 1)[1:, None]
    s = 1 - t
    return s ** 3 * p[0] + 3 * s * s * t * p[1] + 3 * s * t * t * p[2] + t ** 3 * p[3]


def flatten(d, tol):
    """Path data -> list of (points Nx2, closed) subpaths, in its own user space."""
    subs, pts, closed = [], [], False
    for seg in Path(d):
        if isinstance(seg, Move):
            if len(pts) > 1:
                subs.append((np.array(pts), closed))
            pts, closed = [(seg.end.x, seg.end.y)], False
        elif isinstance(seg, Close):
            closed = True
            if len(pts) > 1:
                subs.append((np.array(pts), True))
            pts = [pts[0]] if pts else []
        else:
            if not pts:
                pts = [(seg.start.x, seg.start.y)]
            if isinstance(seg, Line):
                pts.append((seg.end.x, seg.end.y))
            else:
                curves = seg.as_cubic_curves() if isinstance(seg, Arc) else [seg]
                for c in curves:
                    if isinstance(c, QuadraticBezier):
                        q = np.array([[c.start.x, c.start.y], [c.control.x, c.control.y], [c.end.x, c.end.y]])
                        c4 = np.array([q[0], q[0] + 2 / 3 * (q[1] - q[0]), q[2] + 2 / 3 * (q[1] - q[2]), q[2]])
                    else:
                        c4 = np.array([[c.start.x, c.start.y], [c.control1.x, c.control1.y],
                                       [c.control2.x, c.control2.y], [c.end.x, c.end.y]])
                    pts.extend(map(tuple, _cubic(c4, tol)))
            closed = False
    if len(pts) > 1 and not closed:
        subs.append((np.array(pts), False))
    return [(p, c) for p, c in subs if np.isfinite(p).all()]


def _polygonal(g):
    """The polygons of g, made valid (GEOS can return invalid results)."""
    if not g.is_valid:
        g = shapely.make_valid(g)
    parts = [q for p in shapely.get_parts(g) for q in shapely.get_parts(p)  # a collection can hold multipolygons
             if isinstance(q, shapely.Polygon) and not q.is_empty]
    return shapely.MultiPolygon(parts) if parts else shapely.Polygon()


def _winding(rings, pts):
    """Winding number of each point (Px2) with respect to the closed rings."""
    w = np.zeros(len(pts), int)
    x, y = pts[:, 0:1], pts[:, 1:2]
    for r in rings:
        a, b = r, np.roll(r, -1, axis=0)
        ax, ay, bx, by = a[:, 0], a[:, 1], b[:, 0], b[:, 1]
        cross = (bx - ax) * (y - ay) - (x - ax) * (by - ay)
        up = (ay <= y) & (by > y) & (cross > 0)
        down = (ay > y) & (by <= y) & (cross < 0)
        w += up.sum(1) - down.sum(1)
    return w


def fill_region(subpaths, rule):
    """The area a fill paints, as polygons, under the SVG fill rule."""
    rings = [p for p, _ in subpaths if len(p) >= 3]
    if not rings:
        return shapely.Polygon()
    if len(rings) == 1:
        return _polygonal(shapely.make_valid(shapely.Polygon(rings[0])))
    lines = shapely.unary_union([shapely.LinearRing(r) for r in rings])
    faces = list(shapely.get_parts(shapely.polygonize(shapely.get_parts(lines))))
    if not faces:
        return shapely.Polygon()
    reps = shapely.get_coordinates(shapely.point_on_surface(faces))
    w = _winding(rings, reps)
    keep = (w % 2 != 0) if rule == 'evenodd' else (w != 0)
    return _polygonal(shapely.union_all([f for f, k in zip(faces, keep) if k]))


def _dashes(g, dash, offset):
    """The dashes of a line (stroke-dasharray, -dashoffset in its units) as lines."""
    from shapely.ops import substring
    dash = [d for d in dash if d >= 0] * (2 if len(dash) % 2 else 1)
    if not dash or sum(dash) <= 0:
        return [g]
    period, n = sum(dash), g.length
    out, t, i = [], -(offset % period), 0
    while t < n:
        if i % 2 == 0 and t + dash[i % len(dash)] > 0:
            out.append(substring(g, max(t, 0), min(t + dash[i % len(dash)], n)))
        t += dash[i % len(dash)]
        i += 1
    return [d for d in out if d.length > 0 or d.geom_type == 'Point']


def stroke_region(subpaths, width, cap, join, miter, tol, dash=None, dashoff=0):
    cap = {'butt': 'flat', 'square': 'square'}.get(cap, 'round')
    parts = []
    for p, closed in subpaths:
        g = shapely.LinearRing(p) if closed and len(p) >= 3 else shapely.LineString(p)
        if dash:
            r = width / 2
            parts += [d.buffer(r, cap_style=cap, join_style='round' if join == 'round' else 'mitre' if join == 'miter' else 'bevel',
                               mitre_limit=max(miter, 1)) for d in _dashes(shapely.LineString(g.coords), dash, dashoff)]
            continue
        r = width / 2  # round ends and joins: segments per quarter circle for the tolerance
        quad = max(2, math.ceil(math.pi / 2 / math.acos(max(-1.0, 1 - tol / r)))) if r > tol else 2
        parts.append(g.buffer(r, quad_segs=quad, cap_style=cap, join_style='round' if join == 'round' else 'bevel'))
        if join == 'miter':  # shapely cuts a long miter off at the limit; SVG bevels it
            parts += _miters(np.asarray(g.coords), closed, r, max(miter, 1))
    return _polygonal(shapely.union_all(parts))


def _miters(p, closed, r, limit):
    """The miter tips (beyond the bevel) of a polyline's joins, where SVG draws them."""
    # no zero-length segments, nor near-zero ones: a ring whose last point is its first
    # but for rounding gets a 1e-14 closing segment, whose noise direction loses the corner
    p = p[np.r_[True, np.linalg.norm(np.diff(p, axis=0), axis=1) > 1e-9]]
    if closed and len(p) > 2:
        p = np.vstack([p[-2], p]) if np.allclose(p[0], p[-1]) else np.vstack([p[-1], p, p[0]])
    out = []
    for a, b, c in zip(p, p[1:], p[2:]):
        u, v = (b - a) / np.linalg.norm(b - a), (c - b) / np.linalg.norm(c - b)
        turn = u[0] * v[1] - u[1] * v[0]
        half = math.acos(max(-1.0, min(1.0, float(u @ v)))) / 2  # half the turn
        if abs(turn) < 1e-12 or 1 / math.cos(half) > limit:
            continue
        n1, n2 = np.array([u[1], -u[0]]), np.array([v[1], -v[0]])  # the outer side's normals
        if turn < 0:
            n1, n2 = -n1, -n2
        tip = b + (n1 + n2) / np.linalg.norm(n1 + n2) * r / math.cos(half)
        out.append(shapely.Polygon([b, b + r * n1, tip, b + r * n2]))
    return out


def _transform(g, m):
    return affinity.affine_transform(g, [m[0], m[2], m[1], m[3], m[4], m[5]])


def _mul(p, q):
    return [p[0] * q[0] + p[2] * q[1], p[1] * q[0] + p[3] * q[1], p[0] * q[2] + p[2] * q[3], p[1] * q[2] + p[3] * q[3],
            p[0] * q[4] + p[2] * q[5] + p[4], p[1] * q[4] + p[3] * q[5] + p[5]]


def _scale(m):
    """Largest stretch of the matrix (to keep the flattening error in image pixels)."""
    return max(np.linalg.svd(np.array([[m[0], m[2]], [m[1], m[3]]]), compute_uv=False)[0], 1e-9)


def _inverse(m):
    a = np.linalg.inv(np.array([[m[0], m[2], m[4]], [m[1], m[3], m[5]], [0, 0, 1]]))
    return [a[0, 0], a[1, 0], a[0, 1], a[1, 1], a[0, 2], a[1, 2]]


def _apply(m, pts):
    return np.stack([m[0] * pts[:, 0] + m[2] * pts[:, 1] + m[4], m[1] * pts[:, 0] + m[3] * pts[:, 1] + m[5]], 1)


def region_px(d, m, kind, sh, tol):
    """A shape's fill (kind 'fill') or stroke area in image pixels, curves within tol."""
    subs = flatten(d, tol / _scale(m))
    if kind == 'fill':
        g = fill_region(subs, sh['rule'] if sh else 'nonzero')
    else:
        g = stroke_region(subs, sh['sw'], sh['cap'], sh['join'], sh['miter'], tol / _scale(m), sh.get('dash'), sh.get('dashoff', 0))
    return _transform(g, m)


def _clip_px(clip, tol):
    return shapely.union_all([region_px(s['d'], _mul(clip['m'], s['m']), 'fill', None, tol) for s in clip['shapes']])


# --- paints -------------------------------------------------------------------

def _rgba8(c, op):
    return [int(round(c[0])), int(round(c[1])), int(round(c[2])), int(round(min(1, max(0, c[3] * op)) * 255))]


def _webp(img, quality=90, lossless=False):
    """WebP bytes: lossless when asked, or when that is smaller (flat art: lossy WebP
    also halves the chroma, smearing a saturated colour into the dark one beside it).
    Lossy, the colours of the visible texels are first carried into the transparent
    ones (kept exactly): an edge does not take on the colour of the empty texels beyond it."""
    def save(im, **kw):
        buf = io.BytesIO()
        im.save(buf, 'WEBP', **kw)
        return buf.getvalue()
    exact = save(img, lossless=True, quality=100 if lossless else 60, method=6 if lossless else 4, exact=True)
    if lossless:
        return exact
    if img.mode == 'RGBA' and img.getextrema()[3][0] < 255:
        img = _bleed(img)
    lossy = save(img, quality=quality, method=6, exact=True)
    return exact if len(exact) <= len(lossy) else lossy


def _blurred_texture(items, area_px, sigma_px):
    """Blurred shapes [(shape, 'fill'|'stroke')] rendered together (resvg), as they
    paint over each other -> (WebP bytes, image px -> texel)."""
    import resvg_py
    x0, y0, x1, y1 = area_px.bounds
    # texels: BLUR_SCALE per pixel, fewer where the blur is wide (two per sigma), at most MAX_TEXTURE
    k = min(BLUR_SCALE, max(2 / sigma_px, 0.25), MAX_TEXTURE / max(x1 - x0, y1 - y0, 1))
    w, h = max(1, math.ceil((x1 - x0) * k)), max(1, math.ceil((y1 - y0) * k))
    defs, body = [], []
    for i, (sh, kind) in enumerate(items):
        p = sh[kind]
        if 'c' in p:
            fill, alpha = 'rgb({},{},{})'.format(*p['c'][:3]), p['c'][3]
        else:
            g = p
            tag = 'linearGradient' if g['g'] == 'linear' else 'radialGradient'
            names = ['x1', 'y1', 'x2', 'y2'] if g['g'] == 'linear' else ['cx', 'cy', 'r', 'fx', 'fy', 'fr']
            stops = ''.join(f'<stop offset="{s[0]}" stop-color="rgb({s[1]},{s[2]},{s[3]})" stop-opacity="{s[4]}"/>' for s in g['stops'])
            attrs = ' '.join(f'{n}="{v}"' for n, v in zip(names, g['v']))
            defs.append(f'<{tag} id="g{i}" gradientUnits="userSpaceOnUse" gradientTransform="matrix({" ".join(map(str, g["gm"]))})" '
                        f'spreadMethod="{["pad", "reflect", "repeat"][g["spread"]]}" {attrs}>{stops}</{tag}>')
            fill, alpha = f'url(#g{i})', 1
        paint = f'fill="{fill}" fill-opacity="{alpha}"' if kind == 'fill' else \
            f'fill="none" stroke="{fill}" stroke-opacity="{alpha}" stroke-width="{sh["sw"]}" stroke-linejoin="{sh["join"]}" stroke-linecap="{sh["cap"]}"'
        if sh['blur']:
            defs.append(f'<filter id="b{i}" x="-50%" y="-50%" width="200%" height="200%" filterUnits="objectBoundingBox">'
                        f'<feGaussianBlur stdDeviation="{sh["blur"]}"/></filter>')
        g = sh.get('group')
        if g and (not i or (items[i - 1][0].get('group') or {}).get('id') != g['id']):  # a blurred group opens
            defs.append(f'<filter id="g{i}b"><feGaussianBlur stdDeviation="{g["blur"]}"/></filter>')
            body.append(f'<g transform="matrix({" ".join(map(str, g["m"]))})" opacity="{g["op"]}" filter="url(#g{i}b)">')
        m, op = (_mul(_inverse(g['m']), sh['m']), sh['op'] / max(g['op'], 1e-9)) if g else (sh['m'], sh['op'])
        body.append(f'<g transform="matrix({" ".join(map(str, m))})" opacity="{op}">'
                    f'<path d="{sh["d"]}" fill-rule="{sh["rule"]}" {paint}{f' filter="url(#b{i})"' if sh['blur'] else ''}/></g>')
        if g and (i == len(items) - 1 or (items[i + 1][0].get('group') or {}).get('id') != g['id']):
            body.append('</g>')
    svg = (f'<svg xmlns="http://www.w3.org/2000/svg" width="{w}" height="{h}" viewBox="{x0} {y0} {w / k} {h / k}">'
           f'<defs>{"".join(defs)}</defs>{"".join(body)}</svg>')
    img = Image.open(io.BytesIO(bytes(resvg_py.svg_to_bytes(svg_string=svg)))).convert('RGBA')
    return _webp(img, 100), [k, 0, 0, k, -x0 * k, -y0 * k]  # few texels, smooth: lossy steps would show in dark tones


def _bleed(img):
    """img with the colours of its visible texels carried outwards into the fully
    transparent ones, its alpha kept."""
    a = np.asarray(img, np.float32) / 255
    seen = a[..., 3] > 0
    rgb = a[..., :3] * seen[..., None]
    w = seen.astype(np.float32)
    for r in (1, 2, 4, 8):  # grow the colours outward (a few texels: enough for the chroma)
        if w.min() == 1:
            break
        k = Image.fromarray((w * 255).astype(np.uint8)).filter(ImageFilter.BoxBlur(r))
        c = np.stack([np.asarray(Image.fromarray((rgb[..., i] * 255).astype(np.uint8)).filter(ImageFilter.BoxBlur(r)), np.float32)
                      for i in range(3)], 2)
        kw = np.asarray(k, np.float32)
        fill = (w == 0) & (kw > 0)
        rgb[fill] = c[fill] / kw[fill, None]
        w[fill] = 1
    return Image.fromarray(np.concatenate([np.clip(rgb * 255 + 0.5, 0, 255), a[..., 3:] * 255 + 0.5], 2).astype(np.uint8))


def _edge_from_mesh(img):
    """A picture whose outline the mesh draws (a layer painted with its own
    image, clipped by its traced edge): its texels made opaque and their colours
    carried outwards, so that the crisp mesh edge, not the picture's soft one,
    is what shows at any zoom."""
    if img.getextrema()[3][0] == 255:
        return img
    a = np.array(_bleed(img))
    a[..., 3] = 255
    return Image.fromarray(a)


def _masked(img, area):
    """img with only the pixels at least a pixel inside area (polygons in its pixels):
    those along the edge mix in the colour beyond it."""
    mask = Image.new('L', img.size)
    draw = ImageDraw.Draw(mask)
    for poly in sorted(shapely.get_parts(area), key=lambda g: -g.area):  # a part inside another's hole after it
        draw.polygon([tuple(c) for c in np.asarray(poly.exterior.coords) - 0.5], fill=255)
        for ring in poly.interiors:
            draw.polygon([tuple(c) for c in np.asarray(ring.coords) - 0.5], fill=0)
    inner = mask.filter(ImageFilter.MinFilter(3))
    a = np.array(img)
    a[..., 3] = np.minimum(a[..., 3], np.asarray(inner if inner.getbbox() else mask))
    return Image.fromarray(a)


def _solid(p):
    """A paint with no transparency (svg-shapes.mjs form)."""
    return ('c' in p and p['c'][3] >= 1) or ('stops' in p and all(st[4] >= 1 for st in p['stops']))


class Paints:
    """The paint table and the stops and textures it refers to (WXM1)."""

    def __init__(self, lossless=False):
        self.rows, self.stops, self.textures, self.index = [], [], [], {}
        self.lossless = lossless  # pictures as lossless WebP (a blurred layer: lossy steps show in its smooth ramps)

    def _add(self, row, stops, texture=None):
        if texture is not None:
            self.textures.append(texture)
            row[13] = len(self.textures) - 1
        row[2], row[3] = len(self.stops), len(stops)
        key = (tuple(row[:2] + row[4:]), tuple(map(tuple, stops)), texture)
        if key in self.index and texture is None:
            return self.index[key]
        self.stops.extend(stops)
        self.rows.append(row)
        self.index[key] = len(self.rows) - 1
        return self.index[key]

    def add(self, p, m, op, area=None):
        """A paint of svg-shapes.mjs, used in a shape whose user space maps to image px
        by m (over area, in image px) -> [(paint, the part of the image it is for: None
        = all, or a polygon in image px)]; a picture larger than MAX_TEXTURE is cut into
        tiles, one paint each."""
        row = [0.0] * 16
        if 'c' in p:
            return [(self._add(row, [[0.0] + _rgba8(p['c'], op)]), None)]
        if 'img' in p:
            return self._picture(p, m, op, area)
        q = _inverse(_mul(m, p['gm']))  # image px -> gradient space
        if p['g'] == 'linear':
            x1, y1, x2, y2 = p['v']
            dx, dy = x2 - x1, y2 - y1
            n = max(dx * dx + dy * dy, 1e-12)
            # u along (x1,y1)->(x2,y2) (0..1), v across, in the same units
            to_uv = [dx / n, -dy / n, dy / n, dx / n, -(x1 * dx + y1 * dy) / n, (x1 * dy - y1 * dx) / n]
            row[0] = 1
        else:
            cx, cy, r, fx, fy, fr = p['v']
            r = max(r, 1e-9)
            to_uv = [1 / r, 0, 0, 1 / r, -cx / r, -cy / r]
            row[0], row[10], row[11], row[12] = 2, (fx - cx) / r, (fy - cy) / r, fr / r
        row[1] = p.get('spread', 0)
        row[4:10] = _mul(to_uv, q)
        stops = [[s[0]] + _rgba8(s[1:], op) for s in p['stops']]
        offs = [s[0] for s in stops]
        if row[:2] == [1, 0] and area is not None and not area.is_empty and (offs[:2] == [0, 0] or offs[-2:] == [1, 1]):
            # a hard step at an end of a padded gradient: beyond the end the first (last) of the
            # stops there shows, which no clamped lookup can tell apart from the step, so the
            # gradient is stretched over the whole area and the stops moved in by as much
            a, b, c, d, e, f = row[4:10]
            x0, y0, x1, y1 = area.bounds
            us = [a * x + c * y + e for x in (x0, x1) for y in (y0, y1)]
            lo, hi = min(0, *us), max(1, *us)
            row[4:10] = [a / (hi - lo), b, c / (hi - lo), d, (e - lo) / (hi - lo), f]
            for st in stops:
                st[0] = (st[0] - lo) / (hi - lo)
        return [(self._add(row, stops), None)]

    def _picture(self, p, m, op, area=None):
        img = Image.open(io.BytesIO(base64.b64decode(p['img'].split(',', 1)[1]))).convert('RGBA')
        W, H = img.size
        pic = _mul(m, p['im'])  # unit square of the picture -> image px
        to_px = _mul([W, 0, 0, H, 0, 0], _inverse(pic))  # image px -> picture px
        bx0, by0, bx1, by1 = 0, 0, W, H
        if area is not None:  # a part of the picture (a region of a traced layer): only its own pixels,
            # so that no colour from beyond the region's mesh edge shows inside it
            a = _polygonal(shapely.intersection(_transform(area, to_px), shapely.box(0, 0, W, H)))
            if a.is_empty:
                return []
            if a.area < W * H * 0.999:
                img = _masked(img, a)
                x0, y0, x1, y1 = a.bounds
                bx0, by0, bx1, by1 = max(0, int(x0) - 2), max(0, int(y0) - 2), min(W, math.ceil(x1) + 2), min(H, math.ceil(y1) + 2)
        img = img.crop((bx0, by0, bx1, by1))
        if not (self.lossless or p.get('own')):  # a blurred layer's soft alpha, or an embedded
            img = _edge_from_mesh(img)          # picture's own, is its paint; a traced layer's edge is the mesh's
        step = MAX_TEXTURE - 2  # tiles carry a 1 px border copied from their neighbours
        out = []
        for ty in range(by0, by1, step):
            for tx in range(bx0, bx1, step):
                x0, y0, x1, y1 = max(bx0, tx - 1), max(by0, ty - 1), min(bx1, tx + step + 1), min(by1, ty + step + 1)
                row = [0.0] * 16
                row[0], row[4:10] = 3, _mul([1, 0, 0, 1, -x0, -y0], to_px)
                tile = img.crop((x0 - bx0, y0 - by0, x1 - bx0, y1 - by0))
                pi = self._add(row, [[0.0, 255, 255, 255, int(round(p['a'] * op * 255))]], _webp(tile, lossless=self.lossless))
                part = None
                if bx1 - bx0 > step or by1 - by0 > step:
                    box = shapely.box(tx / W, ty / H, min(bx1, tx + step) / W, min(by1, ty + step) / H)
                    part = _transform(box, pic)
                out.append((pi, part))
        return out

    def opaque(self, i):
        r = self.rows[i]
        return r[0] != 3 and all(s[4] == 255 for s in self.stops[int(r[2]):int(r[2] + r[3])])


# --- regions -> triangles --------------------------------------------------------

def triangulate(poly, tol):
    """Triangles (Tx3x2) of a polygonal geometry, simplified within tol / 2."""
    poly = shapely.simplify(poly, tol / 2, preserve_topology=True)
    if poly.is_empty:
        return np.zeros((0, 3, 2))
    tris = shapely.get_parts(shapely.constrained_delaunay_triangles(poly))
    if not len(tris):
        return np.zeros((0, 3, 2))
    return shapely.get_coordinates(tris).reshape(-1, 4, 2)[:, :3]


def _motifs(doc, frames, tol):
    """The <use>s drawn as instances of a motif: {use id: (motif key, the use's matrix)}, the
    motifs {key: (its shapes in the motif's space, the largest stretch of its uses)}, and the
    ids of all uses whose shapes repeat (instances or not: drawn within MOTIF_TOL). A use
    is one when another draws the same shapes (the outermost such in a nest of uses) and it
    needs nothing a motif cannot carry: no blur, no pictures, and clips from outside it hold
    all of it (its own go with it). One frame only (a sheet's cells cut what crosses them)."""
    if len(frames) != 1:
        return {}, {}, set()
    by_use, chain = {}, {}
    for sh in doc['shapes']:
        for u in sh.get('use') or []:
            by_use.setdefault(u['id'], []).append(sh)
            chain[u['id']] = u
    clip_px = {}

    def holds(clip, box):
        k = repr(clip)
        if k not in clip_px:
            clip_px[k] = _clip_px(clip, tol)
        return clip_px[k].contains(box)

    keyed, count, repeats = {}, {}, {}
    for uid, shs in by_use.items():
        u = chain[uid]
        if any(sh['blur'] or sh['group'] or 'img' in (sh['fill'] or {}) or 'img' in (sh['stroke'] or {}) for sh in shs):
            continue
        inv = _inverse(u['m'])
        loc = lambda m: [round(v, 6) + 0.0 for v in _mul(inv, m)]
        # its own clips go with it, into its space; those from outside must hold all of it
        local = [dict(sh, m=loc(sh['m']), clips=[dict(c, m=loc(c['m'])) for c in sh['clips'][u['clips']:]], use=None) for sh in shs]
        key = repr([(sh['d'], sh['m'], sh['fill'], sh['stroke'], sh['sw'], sh['join'], sh['cap'], sh['miter'], sh['rule'],
                     round(sh['op'], 4), sh['dash'], sh['dashoff'], sh['clips'], round((sh.get('og') or {}).get('op', 1), 4)) for sh in local])
        count[key] = count.get(key, 0) + 1
        repeats[uid] = key
        if u['clips']:
            pts = [_apply(sh['m'], q) for sh in shs for q, _ in flatten(sh['d'], 1 / _scale(sh['m']))]
            if not pts:
                continue
            pts = np.concatenate(pts)
            pad = 2 + max((sh['sw'] or 0) * _scale(sh['m']) for sh in shs)  # strokes, and the curves' leeway
            box = shapely.box(*(pts.min(0) - pad), *(pts.max(0) + pad))
            if not all(holds(c, box) for c in shs[0]['clips']):
                continue
        keyed[uid] = (key, u['m'], local)
    uses, motifs = {}, {}
    for sh in doc['shapes']:  # the outermost repeated one of each shape's uses
        for u in sh.get('use') or []:
            if u['id'] in keyed and count[keyed[u['id']][0]] > 1:
                if u['id'] not in uses:
                    key, m, local = keyed[u['id']]
                    uses[u['id']] = (key, m)
                    motifs[key] = (local, max(motifs.get(key, (None, 0))[1], _scale(m)))
                break
    return uses, motifs, {uid for uid, key in repeats.items() if count[key] > 1}


def build(doc, frames, tol, paints=None, regions_only=False):
    """svg-shapes.mjs output of one SVG, the image's frames [(x, y, w, h)], the
    curve tolerance in image pixels -> Mesh. Repeated <use>s become instances of
    one motif (in paint order, see Mesh)."""
    paints = paints or Paints(lossless=bool(doc.get('blur')))
    regions = []  # (area in image px, paint[, (see-through group, opaque in it)]) in paint order; (None, (motif, matrix)): an instance
    uses, motifs, repeated = ({}, {}, set()) if regions_only else _motifs(doc, frames, tol)
    order = {k: i for i, k in enumerate(motifs)}
    placed = set()
    run = []  # blurred shapes in a row under the same clips: one texture, its outline their hulls'
    seen = shapely.union_all([shapely.box(x, y, x + w, y + h) for x, y, w, h in frames])

    def flush():
        if not run:
            return
        hull = _polygonal(shapely.intersection(shapely.union_all([shapely.convex_hull(a) for _, _, a, _ in run]), seen))
        clip = run[0][0]['clip']
        a = hull if clip is None else _polygonal(shapely.intersection(hull, clip))
        if not a.is_empty:
            data, uv = _blurred_texture([(sh, kind) for sh, kind, _, _ in run], a, min(s for *_, s in run))
            row = [0.0] * 16
            row[0], row[4:10] = 3, uv
            regions.append((a, paints._add(row, [[0.0, 255, 255, 255, 255]], data)))
        run.clear()

    for sh in doc['shapes']:
        u = next((u for u in sh.get('use') or [] if u['id'] in uses), None)
        if u:
            if u['id'] not in placed:
                placed.add(u['id'])
                flush()
                key, um = uses[u['id']]
                regions.append((None, (order[key], um)))
            continue
        tol_s = max(tol, MOTIF_TOL) if any(u['id'] in repeated for u in sh.get('use') or []) else tol
        m = sh['m']
        clip = None
        for c in sh['clips']:
            r = _clip_px(c, tol)
            clip = r if clip is None else shapely.intersection(clip, r)
        stroked = sh['stroke'] and sh['sw'] and region_px(sh['d'], m, 'stroke', sh, tol_s)
        for kind in ('fill', 'stroke'):
            p = sh[kind]
            if not p or (kind == 'stroke' and not sh['sw']):
                continue
            area = stroked if kind == 'stroke' else region_px(sh['d'], m, kind, sh, tol_s)
            if kind == 'fill' and stroked and sh['op'] < 1 and _solid(sh['stroke']):
                area = _polygonal(shapely.difference(area, stroked))  # the shape is see-through as a whole: under its stroke only the stroke shows
            g = sh.get('group')
            sigma = max(sh.get('blur', 0) * _scale(m), g['blur'] * _scale(g['m']) if g else 0)
            if sigma > tol and not area.is_empty:
                if run and run[0][0]['clips'] != sh['clips']:
                    flush()
                run.append((dict(sh, clip=clip), kind, area.buffer(3 * sigma, quad_segs=4), sigma))
                continue
            flush()
            if clip is not None:
                area = _polygonal(shapely.intersection(area, clip))
            parts = paints.add(p, m, sh['op'], area)
            og = sh.get('og')
            og = og and (og['id'], abs(sh['op'] - og['op']) < 1e-6 and _solid(p))
            for pi, part in parts:
                a = area if part is None else _polygonal(shapely.intersection(area, part))
                if not a.is_empty:
                    regions.append((a, pi, og))
    flush()
    if regions_only:
        return regions
    big = [(-1e7, -1e7, 2e7, 2e7)]
    mt = max(tol, MOTIF_TOL)
    motif_regions = [(build({'shapes': shs}, big, mt / k, paints, True), mt / k) for shs, k in motifs.values()]
    return Mesh(frames, regions, paints, tol, motif_regions)


class Mesh:
    """Per frame, in paint order: (Tx3x2 triangles, paint) and ('use', motif, matrix), an
    instance of motifs[motif] (its own [(triangles, paint)] in the motif's space). Hidden parts
    of the frame's triangles are cut away; instances are not cut, nor is anything under them."""

    def __init__(self, frames, regions, paints, tol, motifs=()):
        self.frames, self.paints = frames, paints
        self.parts = [self._parts(regions, shapely.box(x, y, x + w, y + h), tol) for x, y, w, h in frames]
        big = shapely.box(-1e7, -1e7, 1e7, 1e7)
        self.motifs = [self._parts(r, big, t) for r, t in motifs]

    def _parts(self, regions, cell, tol):
        paints = self.paints
        cover = shapely.Polygon()  # opaque regions above
        group, gcover = None, shapely.Polygon()  # a see-through group drawn as one layer: its regions above opaque in it
        segments = []  # top down: lists of (triangles, paint), the instances between them
        solid, out = {}, []  # this segment's opaque paint -> its visible parts; see-through (triangles, paint), top down

        def close():
            # The visible parts of opaque paints are disjoint (each cut by all opaque ones above) and
            # nothing see-through below them shows through: one region per paint, drawn first in its
            # segment (between instances), merges abutting fills of a colour; the same picture.
            merged = []
            for pi, parts in solid.items():
                t = triangulate(_polygonal(shapely.union_all(parts)), tol)
                if len(t):
                    merged.append((t, pi))
            segments.append(merged + out[::-1])
            solid.clear()
            out.clear()

        for area, pi, *og in reversed(regions):
            og = og[0] if og else None
            if (og and og[0]) != group:
                group, gcover = og and og[0], shapely.Polygon()
            if area is None:
                close()
                segments.append([('use',) + pi])
                continue
            if not area.is_valid:  # a self-touching region GEOS cannot cut
                area = _polygonal(shapely.make_valid(area))
            a = shapely.intersection(area, cell)
            if not cover.is_empty:
                a = shapely.difference(a, cover)
            if not gcover.is_empty:
                a = shapely.difference(a, gcover)
            # no part smaller than a screen pixel at the largest zoom (slivers of shapes the cell cuts)
            parts = [p for p in shapely.get_parts(_polygonal(a)) if p.area >= 1 / ZOOM ** 2]
            if not parts:
                continue
            a = shapely.MultiPolygon(parts)
            if og and og[1]:
                gcover = _polygonal(shapely.union(gcover, a))
            if paints.opaque(pi):
                solid.setdefault(pi, []).append(a)
                cover = _polygonal(shapely.union(cover, a))  # GEOS can return nested shells
                continue
            t = triangulate(a, tol)
            if len(t):
                out.append((t, pi))
        close()
        return [e for seg in reversed(segments) for e in seg]

    def triangles(self):
        return sum(len(e[0]) for f in self.parts + self.motifs for e in f if not isinstance(e[0], str))

    def encode(self):
        """WXM1 bytes (see docs/ARCHITECTURE.md), with an INST block when there are instances."""
        pos, paint, idx, table, inst = [], [], [], [], []
        v = i = 0

        def put(part):
            nonlocal v, i
            for t, pi in part:
                p = t.reshape(-1, 2)
                key = np.round(p * 1024).astype(np.int64)
                _, first, inv = np.unique(key, axis=0, return_index=True, return_inverse=True)
                pos.append(p[first]); paint.append(np.full(len(first), pi, '<u2'))
                idx.append(inv.reshape(-1) + v)
                v += len(first); i += inv.size

        for fi, ((x, y, w, h), part) in enumerate(zip(self.frames, self.parts)):
            i0 = i
            for e in part:
                if isinstance(e[0], str):
                    inst.append((fi, e[1], i - i0, e[2]))
                else:
                    put([e])
            table.append(struct.pack('<2I4f', i0, i - i0, x, y, x + w, y + h))
        motifs = []
        for part in self.motifs:
            i0 = i
            put(part)
            pts = np.concatenate([t.reshape(-1, 2) for t, _ in part]) if part else np.zeros((1, 2))
            motifs.append(struct.pack('<2I4f', i0, i - i0, *pts.min(0), *pts.max(0)))
        P = self.paints
        pos = np.concatenate(pos).astype('<f4') if pos else np.zeros((0, 2), '<f4')
        paint = np.concatenate(paint) if paint else np.zeros(0, '<u2')
        idx = np.concatenate(idx).astype('<u4') if idx else np.zeros(0, '<u4')
        pad = lambda b: b + b'\0' * (-len(b) % 4)
        out = [struct.pack('<4s6I', b'WXM1', len(self.frames), len(P.rows), len(P.stops), len(pos), len(idx), len(P.textures)),
               b''.join(table), np.array(P.rows, '<f4').tobytes(),
               b''.join(struct.pack('<f4B', s[0], *s[1:]) for s in P.stops),
               pos.tobytes(), pad(paint.tobytes()), idx.tobytes()]
        out += [pad(struct.pack('<I', len(t)) + t) for t in P.textures]
        if inst:  # extension blocks: u32 tag, u32 version, u32 body length, the body
            body = struct.pack('<2I', len(motifs), len(inst)) + b''.join(motifs) + b''.join(
                struct.pack('<3I6f', f, mo, at, *m) for f, mo, at, m in inst)
            out.append(struct.pack('<4s2I', b'INST', 1, len(body)) + body)
        return b''.join(out)


# --- reading back (the check draws the mesh the way the renderer will) -----------

def decode(data):
    """WXM1 bytes -> dict of numpy arrays (an independent reader of the format)."""
    _, nf, npaint, nstop, nv, ni, nt = struct.unpack_from('<4s6I', data)
    o = 28
    frames = [struct.unpack_from('<2I4f', data, o + 24 * k) for k in range(nf)]
    o += 24 * nf
    paints = np.frombuffer(data, '<f4', npaint * 16, o).reshape(-1, 16); o += 64 * npaint
    stops = [struct.unpack_from('<f4B', data, o + 8 * k) for k in range(nstop)]; o += 8 * nstop
    pos = np.frombuffer(data, '<f4', nv * 2, o).reshape(-1, 2); o += 8 * nv
    paint = np.frombuffer(data, '<u2', nv, o); o += (2 * nv + 3) // 4 * 4
    idx = np.frombuffer(data, '<u4', ni, o); o += 4 * ni
    textures = []
    for _ in range(nt):
        n = struct.unpack_from('<I', data, o)[0]
        textures.append(np.asarray(Image.open(io.BytesIO(data[o + 4:o + 4 + n])).convert('RGBA'), np.float32) / 255)
        o += (4 + n + 3) // 4 * 4
    motifs, inst = [], []
    while o + 12 <= len(data):  # extension blocks; unknown ones skipped
        tag, version, n = struct.unpack_from('<4s2I', data, o)
        if tag == b'INST' and version == 1:
            nm, nn = struct.unpack_from('<2I', data, o + 12)
            motifs = [struct.unpack_from('<2I4f', data, o + 20 + 24 * k) for k in range(nm)]
            q = o + 20 + 24 * nm
            inst = [(*struct.unpack_from('<3I', data, q + 36 * k), struct.unpack_from('<6f', data, q + 36 * k + 12)) for k in range(nn)]
        o += 12 + (n + 3) // 4 * 4
    return dict(frames=frames, paints=paints, stops=stops, pos=pos, paint=paint, idx=idx, textures=textures,
                motifs=motifs, inst=inst)


def _paint_at(mesh, pi, x, y):
    """Straight RGBA (0..1) of paint pi at image points (x, y)."""
    r = mesh['paints'][pi]
    kind, spread, s0, ns = int(r[0]), int(r[1]), int(r[2]), int(r[3])
    a, b, c, d, e, f = r[4:10]
    st = np.array(mesh['stops'][s0:s0 + ns], np.float32)
    col = st[:, 1:] / 255
    if kind == 0:
        return np.repeat(col[:1], len(x), 0)
    u, v = a * x + c * y + e, b * x + d * y + f
    if kind == 3:
        tex = mesh['textures'][int(r[13])]
        th, tw = tex.shape[:2]
        px = np.clip(u - 0.5, 0, tw - 1); py = np.clip(v - 0.5, 0, th - 1)
        x0, y0 = np.floor(px).astype(int), np.floor(py).astype(int)
        x1, y1 = np.minimum(x0 + 1, tw - 1), np.minimum(y0 + 1, th - 1)
        fx, fy = (px - x0)[:, None], (py - y0)[:, None]
        pm = np.concatenate([tex[..., :3] * tex[..., 3:], tex[..., 3:]], 2)
        s = (pm[y0, x0] * (1 - fx) + pm[y0, x1] * fx) * (1 - fy) + (pm[y1, x0] * (1 - fx) + pm[y1, x1] * fx) * fy
        out = np.concatenate([s[:, :3] / np.maximum(s[:, 3:], 1e-6), s[:, 3:]], 1)
        out[:, 3] *= col[0, 3]
        return out
    if kind == 1:
        t = u
    else:
        fx, fy, fr = r[10], r[11], r[12]
        qx, qy = u - fx, v - fy
        A = fx * fx + fy * fy - (1 - fr) ** 2
        B = qx * fx + qy * fy - fr * (1 - fr)
        C = qx * qx + qy * qy - fr * fr
        t = (-B - np.sqrt(np.maximum(B * B - A * C, 0))) / A if abs(A) > 1e-9 else -C / (2 * B + 1e-12)
    t = np.clip(t, 0, 1) if spread == 0 else (t % 1 if spread == 2 else 1 - np.abs(t % 2 - 1))
    return np.stack([np.interp(t, st[:, 0], col[:, k]) for k in range(4)], 1)


def _covered(t, W, H):
    """The pixels (xs, ys) of a W x H grid whose centres triangle t (3x2) covers, by the
    GPU's rule: a centre on an edge belongs to the triangle on one side only (top-left),
    so triangles sharing an edge never both draw it."""
    lo = np.maximum(np.floor(t.min(0) - 0.5).astype(int), 0)
    hi = np.minimum(np.ceil(t.max(0) + 0.5).astype(int), [W, H])
    if (hi <= lo).any():
        return np.zeros(0, int), np.zeros(0, int)
    if (t[1, 0] - t[0, 0]) * (t[2, 1] - t[0, 1]) - (t[1, 1] - t[0, 1]) * (t[2, 0] - t[0, 0]) < 0:
        t = t[::-1]  # one winding: the inside on the left of each edge, y down
    ys, xs = np.mgrid[lo[1]:hi[1], lo[0]:hi[0]]
    px, py = xs + 0.5, ys + 0.5
    inside = np.ones(xs.shape, bool)
    for (ax, ay), (bx, by) in zip(t, np.roll(t, -1, 0)):
        e = (bx - ax) * (py - ay) - (by - ay) * (px - ax)
        top_left = (ay == by and bx > ax) or by < ay
        inside &= (e > 0) | ((e == 0) & top_left)
    return xs[inside], ys[inside]


def rasterize(data, w, h, scale=1, crop=None):
    """Draws WXM1 bytes: an RGBA image of the original's size (or crop [x y w h])
    x scale, antialiased by supersampling (less for big images, to bound memory)."""
    mesh = decode(data)
    x0, y0, cw, ch = crop or (0, 0, w, h)
    W, H = round(cw * scale), round(ch * scale)
    ss = max(1, min(4, 4096 // max(W, H)))
    k = scale * ss
    acc = np.zeros((H * ss, W * ss, 4), np.float32)
    pos, paint = mesh['pos'], mesh['paint']
    tris_all = mesh['idx'].reshape(-1, 3).astype(np.int64)

    def draw(first, count, m=None):
        """Indices [first, first + count): one region at a time (encode() gives each its own block
        of vertices, in paint order): the pixels its triangles cover, its paint evaluated there
        (for an instance, at the motif's own point: the paint moves with it), composited over."""
        tris = tris_all[first // 3:(first + count) // 3]
        if not len(tris):
            return
        inv = None if m is None else _inverse(m)
        seen = np.maximum.accumulate(tris.max(1))
        starts = np.nonzero(tris.min(1) > np.r_[-1, seen[:-1]])[0]
        for a, b in zip(starts, list(starts[1:]) + [len(tris)]):
            p = pos[tris[a:b]]
            if m is not None:
                p = _apply(m, p.reshape(-1, 2)).reshape(p.shape)
            cover = [_covered(t, W * ss, H * ss) for t in (p - [x0, y0]) * k]
            ix = np.concatenate([c[0] for c in cover])
            iy = np.concatenate([c[1] for c in cover])
            if not len(ix):
                continue
            q = np.stack([(ix + 0.5) / k + x0, (iy + 0.5) / k + y0], 1)
            if inv is not None:
                q = _apply(inv, q)
            rgba = _paint_at(mesh, int(paint[tris[a, 0]]), q[:, 0], q[:, 1])
            src = np.concatenate([rgba[:, :3] * rgba[:, 3:], rgba[:, 3:]], 1)
            acc[iy, ix] = src + acc[iy, ix] * (1 - src[:, 3:])

    # each frame's indices, with its instances drawn where their `at` puts them
    for fi, (first, count, *_) in enumerate(mesh['frames']):
        done = 0
        for f, mo, at, m in mesh['inst']:
            if f != fi:
                continue
            draw(first + done, at - done)
            done = at
            draw(mesh['motifs'][mo][0], mesh['motifs'][mo][1], m)
        draw(first + done, count - done)
    pm = acc.reshape(H, ss, W, ss, 4).mean((1, 3))
    a = pm[..., 3:]
    rgb = np.where(a > 0, pm[..., :3] / np.maximum(a, 1e-6), 0)
    return Image.fromarray((np.concatenate([rgb, a], 2) * 255 + 0.5).clip(0, 255).astype(np.uint8), 'RGBA')
