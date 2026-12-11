"""Everything the world-art pipeline can be tuned by, in one place."""
import os

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), '..', '..', '..'))
DATA = os.path.join(ROOT, 'engine', 'data')  # the shipped images
DRAWINGS = os.path.join(ROOT, 'data-src')  # the artists' drawings
ART = os.path.join(ROOT, 'web', 'art', 'vector')  # source/ (cut from DRAWINGS) and overrides/ (by hand)
OUT = os.path.join(ROOT, 'web', 'public', 'hd', 'world')  # what the game loads
HERE = os.path.dirname(os.path.abspath(__file__))
# {image path: why}: drawings by hand that miss the 1x check on purpose (decided, see ART/README.md)
ACCEPTED = os.path.join(ART, 'accepted.json')

# Images the game world draws: everything under these engine/data folders but
# map previews and the HUD's weapon icons.
WORLD = ['body', 'map', 'weapon', 'object', 'water']

# The largest zoom the game shows the world at, in screen pixels per original
# pixel: the view's 2x zoom on a screen of up to 3.5 device pixels per CSS pixel.
# Curves and close-ups are judged there.
ZOOM = 7
BLUR_SCALE = 2  # mesh: texture pixels per original pixel for blurred shapes (soft anyway)
MAX_TEXTURE = 2048  # mesh: largest texture side (low-end GPUs); larger pictures are cut into tiles

# A mesh must look like its SVG, and a drawing by hand like its shipped image at
# 1x: coverage matching to SHAPE and mean colour difference at most COLOUR; at
# 1x also no coherent error: no 2x2 pixels all off by more than BLOCK (check.compare(),
# edges may sit half a pixel off; an edge's error is 1 px wide, a wrong area's is not).
SHAPE = 0.97
COLOUR = 0.02
BLOCK = 0.1
SOLID = 10  # check.solid_errors(): a region of error this many pixels across fails, accepted or not
# ... and a mesh no group of at least STREAK pixels where its SVG is flat and it is off
# by FLAT more than around it (a line across a fill) or by more than FILL (a lost fill):
# check.streaks().
FLAT = 0.05
FILL = 0.25
STREAK = 20
SEAM = 12  # check.seams(): a straight line of error this long inside a flat fill, standing
SEAM_ERR = 0.08  # this much above the error around it, is a seam (an image's own edge pixels vary less)
# The SVGs (the artists' drawings, the source of truth, and drawings made by
# hand after the shipped image) are checked for major differences from the
# shipped image only (check.major_differences()): coverage off by more than 40 % or
# colour by more than 25 % after a blur of 1/40 of the image, over an area at
# least MAJOR of the image across.
MAJOR = 0.1

SHEET_WIDTH = 240  # comparison pictures: originals enlarged to about this width


MOTIF_TOL = 0.25  # mesh: curve tolerance (image px) of a motif an SVG repeats (<use>s of the same shapes)


# Triangle budget: a layer's mesh should stay under TRIANGLES. A map layer over it at the
# usual tolerance gets a coarser one of its own (the least of 0.05, 0.07, 0.1 px that fits,
# found by scripts/worldart/budget.py), never above MAX_LAYER_TOL; one still over at that
# is marked here and decided by hand. Repeated motifs are coarser anyway (MOTIF_TOL).
TRIANGLES = 60000
MAX_LAYER_TOL = 0.1
LAYER_TOL = {  # triangles at the usual tolerance -> at the layer's own
    'map/arcaderoom/map.png': 0.1,  # 133370 -> 85197, still over
    'map/chess/map.png': 0.1,  # 105160 -> 68039, still over
    'map/construction/map.png': 0.1,  # 86784 -> 58978
    'map/farm/map.png': 0.1,  # 117768 -> 91431, still over
    'map/frog/map.png': 0.1,  # 109979 -> 80135, still over
    'map/hell/hell.png': 0.07,  # 79639 -> 54598
    'map/pirates/pirates.png': 0.1,  # 120922 -> 75017, still over
}


def tolerance(w, h, rel=None):
    """Mesh: curves become polylines within a quarter of a screen pixel when a w x h
    image is shown at ZOOM, or SHEET_WIDTH wide if that is larger (small sprites
    are judged close up); a layer in LAYER_TOL, its own."""
    return LAYER_TOL.get(rel) or 0.25 / max(ZOOM, SHEET_WIDTH / max(w, h))


SHEET_HEIGHT = 1550  # comparison pages: at most this tall
PREVIEW = 600  # comparison pages: larger images (map layers) shown at a fraction, whole
