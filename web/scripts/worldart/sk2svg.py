"""An artists' drawing in Sketch/Skencil's own format (data-src/maps/*.sk) as an
Inkscape-like SVG, for svg-cut.mjs: its layers as layer groups (labelled), its
objects with their fill, outline, gradients, groups, mask groups (the first object
masks the others and is drawn too) and blends (the steps interpolated).

    python3 -m worldart.sk2svg drawing.sk > drawing.svg

Skencil's page is y-up in pt: the SVG flips it on the A4 page (595.28 x 841.89).
"""
import ast, math, re, sys

PAGE_W, PAGE_H = 595.276, 841.89


def _num(v):
    return f'{v:.4f}'.rstrip('0').rstrip('.')


def _rgb(c):
    return '#%02x%02x%02x' % tuple(max(0, min(255, round(v * 255))) for v in c)


class _Style:
    def __init__(self):
        self.fill, self.grad, self.gdir, self.stroke, self.width, self.join, self.cap = None, None, None, (0, 0, 0), 0.0, 0, 0


def _args(text):
    text = text.strip()
    return ast.literal_eval('(' + text + ',)') if text else ()


class _Doc:
    def __init__(self):
        self.out, self.defs, self.n = [], [], 0
        self.style = _Style()
        self.stack = []  # open containers: [kind, children list, extra]
        self.layers = []

    def _id(self, p):
        self.n += 1
        return f'{p}{self.n}'

    # an object: (path data, style, bbox) -> SVG text, made when its container closes
    def _emit(self, d, bbox):
        st, self.style = self.style, _Style()
        obj = {'d': d, 'st': st, 'bbox': bbox}
        self.stack[-1][1].append(obj)

    def _paint(self, obj):
        st, (x0, y0, x1, y1) = obj['st'], obj['bbox']
        attrs = []
        if st.grad is not None:
            gid = self._id('g')
            stops = ''.join(f'<stop offset="{_num(p)}" stop-color="{_rgb(c)}"/>' for p, c in st.grad)
            kind, a, b, border = st.gdir
            if kind == 'l':  # direction (a, b) in y-up; the ramp spans the bbox along it, from its head
                dx, dy = a, -b
                n = math.hypot(dx, dy) or 1
                dx, dy = dx / n, dy / n
                cx, cy, w, h = (x0 + x1) / 2, (y0 + y1) / 2, x1 - x0, y1 - y0
                half = (abs(dx) * w + abs(dy) * h) / 2 * (1 - border)
                self.defs.append(f'<linearGradient id="{gid}" gradientUnits="userSpaceOnUse" x1="{_num(cx + dx * half)}" y1="{_num(cy + dy * half)}" '
                                 f'x2="{_num(cx - dx * half)}" y2="{_num(cy - dy * half)}">{stops}</linearGradient>')
            else:  # radial: centre at (a, b) of the bbox (y-up), to the farthest corner
                cx, cy = x0 + a * (x1 - x0), y1 - b * (y1 - y0)
                r = max(math.hypot(cx - x, cy - y) for x in (x0, x1) for y in (y0, y1)) * (1 - border)
                self.defs.append(f'<radialGradient id="{gid}" gradientUnits="userSpaceOnUse" cx="{_num(cx)}" cy="{_num(cy)}" r="{_num(r)}">{stops}</radialGradient>')
            attrs.append(f'fill="url(#{gid})"')
        else:
            attrs.append(f'fill="{_rgb(st.fill)}"' if st.fill is not None else 'fill="none"')
        if st.stroke is not None and st.width > 0:
            attrs.append(f'stroke="{_rgb(st.stroke)}" stroke-width="{_num(st.width)}" stroke-linejoin="{["miter", "round", "bevel"][st.join]}" '
                         f'stroke-linecap="{["butt", "butt", "round", "square"][st.cap]}"')
        return ' '.join(attrs)

    def _svg(self, obj):
        if 'kind' not in obj:
            return f'<path d="{obj["d"]}" fill-rule="evenodd" {self._paint(obj)}/>'
        kind, kids = obj['kind'], obj['kids']
        if kind == 'M' and kids:  # mask group: the first object clips the rest, and is drawn
            cid = self._id('m')
            self.defs.append(f'<clipPath id="{cid}"><path d="{kids[0]["d"]}" clip-rule="evenodd"/></clipPath>')
            return self._svg(kids[0]) + f'<g clip-path="url(#{cid})">' + ''.join(self._svg(k) for k in kids[1:]) + '</g>'
        if kind == 'B' and len(kids) == 2 and 'd' in kids[0] and 'd' in kids[1]:
            return self._blend(kids[0], kids[1], obj['steps'])
        return '<g>' + ''.join(self._svg(k) for k in kids) + '</g>'

    def _blend(self, a, b, steps):
        na = [float(v) for v in re.findall(r'-?[\d.]+(?:e-?\d+)?', a['d'])]
        nb = [float(v) for v in re.findall(r'-?[\d.]+(?:e-?\d+)?', b['d'])]
        out = [self._svg(a)]
        if len(na) == len(nb) and re.sub(r'[-\d.e]+', '', a['d']) == re.sub(r'[-\d.e]+', '', b['d']):
            letters = re.split(r'-?[\d.]+(?:e-?\d+)?', a['d'])
            for i in range(1, steps + 1):
                t = i / (steps + 1)
                vals = [p + (q - p) * t for p, q in zip(na, nb)]
                d = ''.join(l + (_num(v) if k < len(vals) else '') for k, (l, v) in enumerate(zip(letters, vals + [0])))
                sa, sb = a['st'], b['st']
                st = _Style()
                st.fill = None if sa.fill is None or sb.fill is None else tuple(p + (q - p) * t for p, q in zip(sa.fill, sb.fill))
                st.stroke = None if sa.stroke is None or sb.stroke is None else tuple(p + (q - p) * t for p, q in zip(sa.stroke, sb.stroke))
                st.width, st.join, st.cap = sa.width + (sb.width - sa.width) * t, sa.join, sa.cap
                out.append(self._svg({'d': d, 'st': st, 'bbox': a['bbox']}))
        out.append(self._svg(b))
        return ''.join(out)

    def run(self, text):
        path, sub, pts = [], [], []
        layer = None
        for line in text.splitlines():
            m = re.match(r'^(\w+)\((.*)\)\s*$', line)
            if not m:
                continue
            cmd, a = m.group(1), m.group(2)
            if path and cmd not in ('bs', 'bc', 'bn', 'bC'):  # the path before is complete
                self._flush_path(path, pts)
                path, pts = [], []
            if cmd in ('layer', 'guidelayer'):
                self._close_all()
                args = _args(a)
                layer = {'kind': 'layer', 'kids': [], 'name': args[0], 'visible': bool(args[1]) and cmd == 'layer'}
                self.layers.append(layer)
                self.stack = [['layer', layer['kids'], None]]
            elif cmd == 'fp':
                args = _args(a)
                if args:
                    self.style.fill, self.style.grad = args[0], None
                else:  # the gradient given just before
                    self.style.fill = None
            elif cmd == 'fe':
                self.style.fill, self.style.grad = None, None
            elif cmd == 'gl':
                self.style.grad = _args(a)[0]
            elif cmd == 'pgl':
                self.style.gdir = ('l', *_args(a))
            elif cmd == 'pgr':
                self.style.gdir = ('r', *_args(a))
            elif cmd == 'lp':
                self.style.stroke = _args(a)[0]
            elif cmd == 'le':
                self.style.stroke = None
            elif cmd == 'lw':
                self.style.width = float(_args(a)[0])
            elif cmd == 'lj':
                self.style.join = int(_args(a)[0])
            elif cmd == 'lc':
                self.style.cap = int(_args(a)[0])
            elif cmd in ('r', 'e'):
                t = _args(a)
                A, B, C, D, E, F = t[:6]
                f = lambda x, y: (A * x + C * y + E, PAGE_H - (B * x + D * y + F))
                if cmd == 'r':
                    q = [f(0, 0), f(1, 0), f(1, 1), f(0, 1)]
                    d = 'M' + 'L'.join(f'{_num(x)},{_num(y)}' for x, y in q) + 'Z'
                else:  # the unit circle, four cubic arcs
                    k = 0.5522847498
                    seg = [((1, k), (k, 1), (0, 1)), ((-k, 1), (-1, k), (-1, 0)), ((-1, -k), (-k, -1), (0, -1)), ((k, -1), (1, -k), (1, 0))]
                    x, y = f(1, 0)
                    d = f'M{_num(x)},{_num(y)}' + ''.join('C' + ' '.join(f'{_num(p[0])},{_num(p[1])}' for p in (f(*c) for c in s)) for s in seg) + 'Z'
                    q = [f(math.cos(i / 8 * math.pi), math.sin(i / 8 * math.pi)) for i in range(16)]
                xs, ys = [p[0] for p in q], [p[1] for p in q]
                self._emit(d, (min(xs), min(ys), max(xs), max(ys)))
            elif cmd == 'b':
                path, sub, pts = [], [], []
                self._path_style, self.style = self.style, _Style()
            elif cmd in ('bs', 'bc'):
                v = _args(a)
                if cmd == 'bs':
                    x, y = v[0], PAGE_H - v[1]
                    sub.append(('M' if not sub else 'L') + f'{_num(x)},{_num(y)}')
                    pts.append((x, y))
                else:
                    c = [(v[i], PAGE_H - v[i + 1]) for i in (0, 2, 4)]
                    if not sub:
                        sub.append(f'M{_num(c[0][0])},{_num(c[0][1])}')
                    sub.append('C' + ' '.join(f'{_num(x)},{_num(y)}' for x, y in c))
                    pts.extend(c)
                if not path or path[-1] is not sub:
                    path.append(sub)
            elif cmd == 'bn':
                sub = []
            elif cmd == 'bC':
                sub.append('Z')
            elif cmd in ('G', 'M', 'B'):
                grp = {'kind': cmd, 'kids': [], 'steps': 0}
                self.stack[-1][1].append(grp)
                self.stack.append([cmd, grp['kids'], grp])
                self.style = _Style()
            elif cmd == 'Bi':
                self.stack[-1][2]['steps'] = int(_args(a)[0])
            elif cmd in ('G_', 'M_', 'B_'):
                self.stack.pop()
        if path:
            self._flush_path(path, pts)
        self._close_all()
        body = ''.join(f'<g inkscape:groupmode="layer" inkscape:label="{l["name"]}"' + ('' if l['visible'] else ' style="display:none"') + '>'
                       + ''.join(self._svg(k) for k in l['kids']) + '</g>' for l in self.layers)
        return (f'<svg xmlns="http://www.w3.org/2000/svg" xmlns:inkscape="http://www.inkscape.org/namespaces/inkscape" '
                f'width="{PAGE_W}" height="{PAGE_H}" viewBox="0 0 {PAGE_W} {PAGE_H}"><defs>{"".join(self.defs)}</defs>{body}</svg>\n')

    def _flush_path(self, path, pts):
        if path and pts:
            xs, ys = [p[0] for p in pts], [p[1] for p in pts]
            pending, self.style = self.style, self._path_style
            self._emit(''.join(''.join(s) for s in path), (min(xs), min(ys), max(xs), max(ys)))
            self.style = pending

    def _close_all(self):
        self.stack = self.stack[:1]


def convert(text):
    return _Doc().run(text)


if __name__ == '__main__':
    sys.stdout.write(convert(open(sys.argv[1]).read()))
