"""Comparison pictures: per image, the original enlarged next to the vector
art; and pages of them for review (at most SHEET_HEIGHT tall)."""
import os
import numpy as np
from PIL import Image, ImageDraw
from .config import SHEET_HEIGHT

BACK = (110, 150, 190, 255)  # mid-tone, so dark outlines and white highlights both show


def busiest(img, size):
    """(x, y, w, h): the size x size window of the image with the most edges (for close-ups)."""
    a = np.asarray(img.convert('RGBA'), np.float32)
    e = np.abs(np.diff(a, axis=0))[:, :-1].sum(2) + np.abs(np.diff(a, axis=1))[:-1].sum(2)
    if not e.size:  # a strip one pixel wide
        return 0, 0, min(size, img.width), min(size, img.height)
    cw, ch = min(size, e.shape[1]), min(size, e.shape[0])
    c = np.pad(e.cumsum(0).cumsum(1), ((1, 0), (1, 0)))
    win = c[ch:, cw:] - c[:-ch, cw:] - c[ch:, :-cw] + c[:-ch, :-cw]
    y, x = np.unravel_index(np.argmax(win), win.shape)
    return int(x), int(y), min(size, img.width), min(size, img.height)


def highlight(im, mask):
    """im with the mask's area tinted red."""
    a = np.array(im.convert('RGBA'))
    m = np.asarray(Image.fromarray(mask.astype(np.uint8) * 255).resize(im.size)) > 0
    a[m] = (a[m] * 0.4 + np.array([255, 0, 0, 255]) * 0.6).astype(np.uint8)
    return Image.fromarray(a)


def difference(a, b):
    """Where two same-size pictures differ, in red: clear (equal) to opaque
    (premultiplied RGBA off by 25 % or more), as a picture of their size."""
    pa, pb = (np.asarray(im.convert('RGBA'), np.float32) / 255 for im in (a, b))
    pa, pb = (np.concatenate([p[..., :3] * p[..., 3:], p[..., 3:]], 2) for p in (pa, pb))
    v = np.minimum(1, np.abs(pa - pb).max(2) * 4) * 255
    out = np.zeros(v.shape + (4,), np.uint8)
    out[..., 0], out[..., 3] = 255, v
    return Image.fromarray(out)


LABEL = 90  # narrowest panel: room for its label


def _pad(im, w):
    out = Image.new('RGBA', (w, im.height))
    out.alpha_composite(im)
    return out


def row(title, panels):
    """One labelled row: panels [(image, label)] side by side, each as it is (vector
    art must be drawn at its panel's size, never resampled)."""
    ims = [im.convert('RGBA') for im, _ in panels]
    ims = [i if i.width >= LABEL else _pad(i, LABEL) for i in ims]
    h = max(i.height for i in ims)
    out = Image.new('RGBA', (sum(i.width + 10 for i in ims) + 10, h + 34), BACK)
    d = ImageDraw.Draw(out)
    d.text((10, 2), title, fill=(255, 255, 210))
    x = 10
    for im, (_, label) in zip(ims, panels):
        tag = Image.new('RGBA', (im.width + 8, 14), BACK)  # clipped to the panel, so labels never overlap
        ImageDraw.Draw(tag).text((0, 0), label, fill='white')
        out.alpha_composite(tag, (x, 16))
        out.alpha_composite(im, (x, 30))
        x += im.width + 10
    return out


def pages(rows, path):
    """Stacks rows into pages path-1.png, path-2.png ...; returns their paths."""
    out, page, height = [], [], 0
    for r in rows + [None]:
        if r is None or (page and height + r.height > SHEET_HEIGHT):
            if page:
                sheet = Image.new('RGBA', (max(p.width for p in page), height), BACK)
                y = 0
                for p in page:
                    sheet.alpha_composite(p, (0, y))
                    y += p.height
                name = f'{os.path.splitext(path)[0]}-{len(out) + 1}.png'  # the suffix only: a folder may hold '.png'
                sheet.convert('RGB').save(name)
                out.append(name)
            page, height = [], 0
        if r is not None:
            page.append(r)
            height += r.height
    return out
