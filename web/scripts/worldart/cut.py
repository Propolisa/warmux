"""The artists' drawings (data-src/) -> web/art/vector/source/<path>.svg."""
import glob, gzip, hashlib, os, re, subprocess, tempfile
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
    ('map/birds', 'maps/birds(kablam_openclipart).svgz', {
        'sky_layer-0.jpg': '@0,0,2500,1500#^Ciel', 'sky_layer-1.png': '@0,0,2500,1500#^iles',
        'sky_layer-2.png': '@0,0,2500,1500#^Soleil', 'one_layer_sky.jpg': '@0,0,2500,1500#^(Ciel|iles|Soleil)',
        'map.png': '@0,0,2500,1500#^map', 'particule.png': ''}),
    ('map/champignon', 'maps/champignon.svgz', {'sky.jpg': '@0,0,2000,1500#^fond$', 'background.png': '@150.4,388.2,1626,1112#^iles$'}),
    ('map/country', 'maps/Country/BougnatLad.svgz', {'sky.jpg': '@0,0,2771,2000#^Ciel$', 'map.png': '@0,500,2770,1500#^Decors$'}),
    ('map/easterisland', 'maps/easterisland.svgz', {'sky.jpg': '@0,0,3000,2200#^sky$', 'map.png': '@227.7,466,2519,1734#^map$'}),
    ('map/halloween', 'maps/halloween.svgz', {'sky.jpg': '@0,0,2000,1500#^sky$', 'map.png': '@72.6,75.1,1860.7,1425.3#^map$'}),
    ('map/ninja', 'maps/ninja.svgz', {
        **{f'sky_layer-{i}.{"jpg" if i == 0 else "png"}': f'@0,0,2500,1500.17#^{n}' for i, n in enumerate(['ciel', 'back2', 'back1', 'jardin', 'soleil', 'nuages'])},
        'one_layer_sky.jpg': '@0,0,2500,1500.17#^(ciel|back|jardin|soleil|nuages)', 'map.png': '#^map', 'particule.png': ''}),
    ('map/arcaderoom', 'maps/arcaderoom.svgz', {'background.jpg': '@0,0,3800,1291#^ponizej$', 'map.png': '@14.7,62.2,3737,1291#^map$'}),
    ('map/frog', 'maps/frog.svgz', {'sky.jpg': '@-450.95,-784.98,4301.9,2184.98#^Sky$', 'map.png': '@0,0,3400,1400#^Map$'}),
    ('map/farm', 'maps/farm.svgz', {
        'sky_layer-0.jpg': '@0,0,4450,2400#^Sky', 'sky_layer-1.png': '@-39.65,-104.19,4598.42,2714.6#^Nuages',
        'sky_layer-2.png': '@0,0,4450,2400#^Montagnes fond', 'sky_layer-3.png': '@0,0,4450,2400#^Montagnes \\(',
        'one_layer_sky.jpg': '@0,0,4450,2400#^(Sky|Nuages|Montagnes)', 'map.png': '@602.2,1000.4,3350,1400#^Map', 'particule.png': ''}),
    ('map/goodandevil', 'maps/goodandevil.svgz', {'sky.jpg': '@0,0,2666.67,2000#^sky$', 'goodandevil.png': '@246.2,439.4,2104,1560#^map$'}),
    ('map/lonely_island', 'maps/lonelyisland.svgz', {'sky.jpg': '@-308.9,-774.5,3600,2000#^Background$', 'map.png': '@0,0,3000,1500#^Map$', 'wind_particules.png': '@-380.4,1600.4,49,49#^Wind'}),
    ('map/montagnes', 'maps/montagnes.svgz', {'sky.jpg': '@0,0,3000,2000#^sky$', 'map.png': '@0,0,3000,2000#^map$'}),
    ('map/snow', 'maps/snow.svgz', {'one_layer_sky.jpg': '@0,0,4450,2400#^Sky', 'map.png': '@577.6,577.8,3293.2,1822.1#^Map'}),
    ('map/chess', 'maps/chess.svgz', {
        'sky.jpg': '@0,0,997.14,448.56#^(arriere plan|fond|fond - objets|fond-1)$', 'sky0.png': '@0,0,997.14,448.56#^arriere plan$',
        'sky1.png': '@0,0,997.14,448.56#^(fond|fond - objets|fond-1)$', 'map.png': '@33.23,-2.23,997.21,448.69#^Map$'}),
    ('map/construction', 'maps/construction.svgz', {  # its sky and Sky0 are painted, not drawn there
        'sky1.png': '@9.52,-16.54,2183.86,1237.71#^Sky1$', 'sky2.png': '@15.43,-79.03,2183.84,1237.29#^Sky2$',
        'map.png': '@141.92,288.53,2035.68,879.17#^Map$'}),
    ('map/cheese', 'maps/emmental.svgz', {'sky.jpg': '@0,0,3000,2200#!@^g12335$'}),  # its cheese is another map's
    ('map/greehills', 'maps/greenhills.svgz', {'greenhills.png': '@120.1,0.05,2086.58,1700.74#!@^rect4944$'}),  # less its sky tint
    ('map/wildwestdv', 'maps/wildwestdv.svgz', {'map.png': '@137.09,236.51,2177.49,1263.53'}),
    ('map/qingqong', 'maps/qingqong.svgz', {'qingqong.png': '@236.04,238.14,2079.78,1462.22#@^g2404$'}),
    ('map/pumpkins', 'maps/pumpkins.svgz', {'sky.jpg': '@5.83,-74.88,2805.3,1502.46#@^g3144$', 'map.png': '@97.36,427.56,2669.13,1071.92#@^g2712$'}),
    ('map/aquarium', 'maps/aquarium.svgz', {'background.png': '@-421.14,-440.29,1806.79,1531.21#^(?!fond$)'}),  # the water is a picture
    ('map/prehistorik', 'maps/prehistorik.sk', {'fond.jpg': '@20,101.89,560,460#^Fond$',
                                                 'prehistorik.png': '@-9.32,125.82,640.4,430.78#^(Dinos|Terre|Fossiles)$'}),
    ('map/pirates', 'maps/Pirates/pirates_level.svgz', {'pirates.png': '@-223.1,-19.68,1997.44,1298.43#^'}),  # no layers
    ('map/oktopus', 'maps/oktopus.svgz', {'sky.jpg': '@0,0,2500,1600#^sky$', 'map.png': '@132.8,341.7,2265,1258#^map$', 'bulle.png': ''}),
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
        done = node('svg-cut.mjs', _svg_of(drawing) if named else drawing, os.path.join(ART, 'source', folder), *args).split()
        print(f'{folder}: {" ".join(done) or "nothing"} cut from {os.path.relpath(drawing, DRAWINGS)}', flush=True)


def _svg_of(drawing):
    """A drawing svg-cut can read: a Sketch (.sk) one converted (sk2svg), cached by content."""
    if not drawing.endswith('.sk'):
        return _text_as_paths(drawing)
    from .sk2svg import convert
    data = open(drawing, 'rb').read()
    out = os.path.join(tempfile.gettempdir(), 'worldart-sk', hashlib.sha1(data + open(__file__.replace('cut.py', 'sk2svg.py'), 'rb').read()).hexdigest()[:16] + '.svg')
    if not os.path.exists(out):
        os.makedirs(os.path.dirname(out), exist_ok=True)
        open(out, 'w').write(convert(data.decode('latin-1')))
    return out


def _text_as_paths(drawing):
    """The drawing with its text (sign lettering, clock numerals) turned into
    glyph outlines by Inkscape, with the fonts at hand (svg-cut drops the text
    elements left, as notes): a copy, cached by content; the drawing itself if
    it has none."""
    data = open(drawing, 'rb').read()
    if not re.search(rb'<(text|flowRoot)\b', gzip.decompress(data) if data[:2] == b'\x1f\x8b' else data):
        return drawing
    out = os.path.join(tempfile.gettempdir(), 'worldart-text', hashlib.sha1(data).hexdigest()[:16] + '.svg')
    if not os.path.exists(out):
        os.makedirs(os.path.dirname(out), exist_ok=True)
        subprocess.run(['inkscape', '--export-text-to-path', '--export-type=svg', f'--export-filename={out}', drawing],
                       check=True, capture_output=True)
    return out


def _area(p):
    w, h = Image.open(p).size
    return w * h
