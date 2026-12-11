"""The artists' drawings (data-src/) -> web/art/vector/source/<path>.svg."""
import glob, os
from PIL import Image
from .config import ART, DATA, DRAWINGS
from .inventory import world_images
from .node import node

# engine/data folder -> the drawings its images were exported from, and for an
# image whose export area is not stamped in its drawing, that area (svg-cut.mjs)
def drawings():
    teams = {
        # the beastie's horns: their frames' stamps name the other side; the black
        # one was exported smaller, from a larger area (found by matching)
        'beastie': {'hornoverright.png': '@56.063,18.562,18.875,16.875', 'black_hornoverright.png': '@158.658,18.504,22.353,20',
                    'hornunderleft.png': '@75.063,36.562,18.875,16.875', 'black_hornunderleft.png': '@179.815,36.562,18.875,16.875'},
        # hexley's black_back.png is its black hat (the black hat frame); tux's
        # sick head is stamped sick.png
        'hexley': {'black_back.png': '@126.765,51.512,26.975,28.975'},
        'tux': {'sick_head.png': '@12.117,188.794,30,23'}}
    out = [(f'body/{team}', f, teams.get(team, {})) for f in glob.glob(f'{DRAWINGS}/sd_characters/character_*.svgz')
           for team in [os.path.basename(f)[len('character_'):-len('.svgz')]]]
    out += [(folder, f'{DRAWINGS}/{f}', areas) for folder, f, areas in [
        ('body/all_skins_objects', 'sd_characters/clothes.svgz', {}), ('body/all_skins_objects', 'hula hoop.svg', {}),
        ('weapon/air_attack', 'weapons/air_attack.svgz', {}), ('weapon/air_attack', 'weapons/obus.svgz', {}),
        ('weapon/shotgun', 'weapons/buckshot.svgz', {}), ('weapon/skip_turn', 'weapons/skipturn.svgz', {}),
        ('object', 'objects/barrel.svgz', {}),
        ('object', 'allparachutes.svgz', {'bonus_box.png': '@0,142.51,260,102', 'medkit.png': '@0,256.27,260,102'}),
        ('weapon/parachute', 'allparachutes.svgz', {'parachute.png': '@4,59.76,252,71'}),
        ('weapon/flamethrower', 'objects/flamme.svgz', {'flame_bullet.png': '@39.52,8.19,16.97,20.41'}),
        # sprites drawn beside their weapon's icon, not stamped (areas found by
        # matching renders of the drawing's elements to the PNG)
        ('weapon/airhammer', 'weapons/airhammer.svgz', {'airhammer.png': '@-21.85,15.23,18,30'}),
        ('weapon/anvil', 'weapons/anvil.svgz', {'anvil.png': '@70.35,3.33,92.29,62.81', 'anvil_launcher.png': '@20.97,58.92,10.06,17.17'}),
        ('weapon/baseball', 'weapons/baseball.svgz', {'baseball.png': '@59.92,3.14,29.89,5.91'}),
        ('weapon/bazooka', 'weapons/missile.svgz', {'missile.png': '@-0.27,11.22,34.36,11.6'}),
        ('weapon/bounce_ball', 'weapons/bounce_ball_ico.svgz', {'bounce_ball.png': '@57.06,25.77,12.09,11.59'}),
        ('weapon/construct', 'weapons/construct.svgz', {'construct_icon_mini.png': '@4.52,1.78,41.36,29.2', 'construct_spr.png': '@1.63,32.9,44.94,13.51'}),
        ('weapon/gnu', 'weapons/gnu.svgz', {'gnu.png': '@-75.3,52.5,187.57,37.37'}),
        ('weapon/gun', 'weapons/gun.svgz', {'gun_bullet.png': '@32.06,6.34,5.91,3.89'}),
        ('weapon/m16', 'weapons/uzi.svgz', {'m16.png': '@60.67,-6.57,36.5,14.75'}),
        ('weapon/polecat', 'weapons/putois.svgz', {'polecat.png': '@2.7,78.3,51.42,24.66'}),
        ('weapon/shotgun', 'weapons/shotgun.svgz', {'shotgun.png': '@57.76,13.69,43.06,9.09'}),
        ('weapon/suicide', 'weapons/suicide.svgz', {'suicide.png': '@55.38,31.35,29.02,23.89'}),
        ('weapon/supertux', 'weapons/supertux.svgz', {'superman.png': '@46.34,35.75,45.8,37.27', 'supertux.png': '@53.16,7.64,37.51,22.46'}),
        ('weapon/syringe', 'weapons/syringe.svgz', {'syringe.png': '@6.15,-18.69,37.75,14.75'}),
        ('weapon/teleportation', 'weapons/teleportation.svgz', {'teleportation.png': '@57.76,6.46,23.77,23.79'}),
        # the drops, one under each liquid (their stamps name the wrong ones)
        ('water/radioactive', 'water.svgz', {'radioactive_drop.png': '@0,197.06,7.86,9.45'}),
        ('water/dirtywater', 'water.svgz', {'dirtywater_drop.png': '@0,334.84,7.86,9.45'}),
        ('water/chocolate', 'water.svgz', {'chocolate_drop.png': '@0,610.4,7.86,9.45'})]]
    return sorted(out)


# map folder -> the drawing its layers were drawn in and, per image, the area it
# was exported from (found by matching renders of the drawing's layers to the
# image) and the layers it shows; only the images named are cut
MAPS = [
    ('map/bankiz', 'maps/bankiz.svgz', {'sky.jpg': '@0,0,900,666.66663#^sky$', 'bankiz.png': '@59.6,146.6,780,520#^map$',
                                        'flocon.png': '@870.1,14.1,14.6,14.6#^wind'}),
]


def cut(filters=()):
    """One SVG per shipped image that a drawing has an export area of that
    image's size for, or whose page is that image (svg-cut.mjs); of a map's
    drawing, the images its recipe names. filters: only folders containing one."""
    world = set(world_images())
    recipes = [(f, d, a, False) for f, d, a in drawings()] + [(f, f'{DRAWINGS}/{d}', a, True) for f, d, a in MAPS]
    for folder, drawing, areas, named in recipes:
        if filters and not any(f in folder + '/' for f in filters):
            continue
        pngs = [p for p in sorted(glob.glob(f'{DATA}/{folder}/*.*')) if os.path.relpath(p, DATA) in world and _area(p) > 4
                and (os.path.basename(p) in areas if named else p.endswith('.png'))]
        args = [f'{os.path.basename(p)}={"x".join(map(str, Image.open(p).size))}{areas.get(os.path.basename(p), "")}' for p in pngs]
        done = node('svg-cut.mjs', drawing, os.path.join(ART, 'source', folder), *args).split()
        print(f'{folder}: {" ".join(done) or "nothing"} cut from {os.path.relpath(drawing, DRAWINGS)}', flush=True)


def _area(p):
    w, h = Image.open(p).size
    return w * h
