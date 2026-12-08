#!/usr/bin/env python3
"""r20 — import the approved art packs into web/assets (dev tool; excluded from the npm package).

  python3 office/tools/sprites/import_packs.py [--world DIR] [--cats DIR] [--cats-only]

Inputs (defaults: the build folders next to this script, where build_sheets.py / build_cats.py write):
  world/  sheets.json + the furniture sheets (tree, beds, boss, coding, art, lab_library, lounge, exterior,
          floors_walls, courtyard, …)            — built by world/build_sheets.py from world/source/
  cats/   cats.json + one 32×32 sheet per cat    — built by cats/build_cats.py from cats/source/

Outputs:
  web/assets/sprites/world.png        every furniture sheet packed into ONE atlas (one request, one texture)
  web/assets/sprites/<cat>.png        the built-in cats (replacing the old procedural sheets)
  web/assets/sprites/pool/<cat>.png   the persona pool cats
  web/assets/sprites/manifest.json    characters / pool animation rows from cats.json,
                                      "world" (sprite rects in the atlas, frames laid left → right, anchors),
                                      "interactions" (cats.json offsets / facing / foreground crops). fx stays.
"""
import argparse
import json
import shutil
from pathlib import Path

from PIL import Image

HERE = Path(__file__).resolve().parent
ASSETS = HERE.parent.parent / 'web' / 'assets'
SPRITES = ASSETS / 'sprites'
PAD = 2  # transparent gutter between packed sheets (no bleeding at fractional camera scales)
BUILTIN = ['angpao', 'phayu', 'taifoon', 'timsum', 'bonus']


def pack_world(src: Path):
    sprites = json.loads((src / 'sheets.json').read_text())
    names = sorted({s['sheet'] for s in sprites})
    imgs = {n: Image.open(src / n).convert('RGBA') for n in names}
    # shelf pack, tallest first, into a fixed-width atlas
    width = max(512, max(im.width for im in imgs.values()) + PAD)
    order = sorted(names, key=lambda n: (-imgs[n].height, n))
    place, x, y, shelf = {}, 0, 0, 0
    for n in order:
        im = imgs[n]
        if x + im.width > width:
            x, y, shelf = 0, y + shelf + PAD, 0
        place[n] = (x, y)
        x += im.width + PAD
        shelf = max(shelf, im.height)
    height = y + shelf
    atlas = Image.new('RGBA', (width, height), (0, 0, 0, 0))
    for n, (px, py) in place.items():
        atlas.paste(imgs[n], (px, py))
    out = {}
    for s in sprites:
        ox, oy = place[s['sheet']]
        e = {'x': s['x'] + ox, 'y': s['y'] + oy, 'w': s['w'], 'h': s['h'], 'ax': s['anchor']['x'], 'ay': s['anchor']['y']}
        if s.get('frames', 1) > 1:
            e.update(frames=s['frames'], fps=s['fps'], loop=bool(s.get('loop', True)))
        out[s['name']] = e
    atlas.save(SPRITES / 'world.png', optimize=True)
    return {'sheet': 'sprites/world.png', 'w': width, 'h': height, 'sprites': out}


def pack_highrise(src: Path):
    """Pack v19 highrise sprites from highrise.json into a separate highrise.png atlas."""
    manifest_path = src / 'highrise.json'
    sprites = json.loads(manifest_path.read_text())
    # Collect unique source PNG files
    names = sorted({s['sheet'] for s in sprites})
    imgs = {n: Image.open(src / n).convert('RGBA') for n in names}
    # Shelf pack (same algorithm as pack_world)
    width = max(1024, max(im.width for im in imgs.values()) + PAD)
    order = sorted(names, key=lambda n: (-imgs[n].height, n))
    place, x, y, shelf = {}, 0, 0, 0
    for n in order:
        im = imgs[n]
        if x + im.width > width:
            x, y, shelf = 0, y + shelf + PAD, 0
        place[n] = (x, y)
        x += im.width + PAD
        shelf = max(shelf, im.height)
    height = y + shelf
    atlas = Image.new('RGBA', (width, height), (0, 0, 0, 0))
    for n, (px, py) in place.items():
        atlas.paste(imgs[n], (px, py))
    out = {}
    for s in sprites:
        ox, oy = place[s['sheet']]
        e = {
            'x': s['x'] + ox, 'y': s['y'] + oy, 'w': s['w'], 'h': s['h'],
            'ax': s['anchor']['x'], 'ay': s['anchor']['y'],
            'layer': s.get('layer', 'under-cat'),
        }
        if s.get('tileable'):
            e['tileable'] = True
            if s.get('tileAxis'):
                e['tileAxis'] = s['tileAxis']
        if s.get('frames', 1) > 1:
            e.update(frames=s['frames'], fps=s['fps'], loop=bool(s.get('loop', True)))
        out[s['name']] = e
    atlas.save(SPRITES / 'highrise.png', optimize=True)
    return {'sheet': 'sprites/highrise.png', 'w': width, 'h': height, 'sprites': out}


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--world', type=Path, default=HERE / 'world')
    ap.add_argument('--cats', type=Path, default=HERE / 'cats')
    ap.add_argument('--cats-only', action='store_true', help='Update cats and leave the installed world atlas in place')
    ap.add_argument('--highrise', type=Path, default=HERE / 'world' / 'v19',
                    help='Path to v19 highrise sprite directory (contains highrise.json)')
    a = ap.parse_args()

    man_path = SPRITES / 'manifest.json'
    man = json.loads(man_path.read_text())
    cats = json.loads((a.cats / 'cats.json').read_text())

    (SPRITES / 'pool').mkdir(parents=True, exist_ok=True)
    chars = {}
    for cid, c in cats['characters'].items():
        shutil.copyfile(a.cats / c['file'], SPRITES / f'{cid}.png')
        chars[cid] = {'sheet': f'sprites/{cid}.png', 'anims': c['anims']}
        # v1.9.2: keep hand-added extra strips (e.g. angpao.extras.boss_type → sprites/angpao-boss-type.png)
        extras = man.get('characters', {}).get(cid, {}).get('extras')
        if extras:
            chars[cid]['extras'] = extras
    pool = {}
    for pid, c in cats['pool'].items():
        shutil.copyfile(a.cats / c['file'], SPRITES / 'pool' / f'{pid}.png')
        pool[pid] = {'sheet': f'sprites/pool/{pid}.png', 'anims': c['anims']}
    missing = [b for b in BUILTIN if b not in chars]
    if missing:
        raise SystemExit(f'cats.json lacks built-in cats: {missing}')

    man['frame'] = cats['frame']
    man['anchor'] = cats['anchor']
    man['characters'] = chars
    man['pool'] = pool
    man.pop('tiles', None)  # the r6 procedural tile sheet: nothing draws it any more
    if not a.cats_only:
        man['world'] = pack_world(a.world)
        # v1.9.0: pack highrise sprites into a separate atlas (highrise.png)
        hr_manifest = a.highrise / 'highrise.json'
        if hr_manifest.exists():
            man['highrise'] = pack_highrise(a.highrise)
        else:
            print(f'[warn] highrise.json not found at {hr_manifest}, skipping highrise pack')
    man['interactions'] = cats['interactions']
    man_path.write_text(json.dumps(man, indent=2) + '\n')

    total = sum(p.stat().st_size for p in SPRITES.rglob('*.png') if 'custom' not in p.parts)
    hr_info = (f" · highrise atlas {man['highrise']['w']}×{man['highrise']['h']} · "
               f"{len(man['highrise']['sprites'])} sprites") if 'highrise' in man else ''
    print(f"world atlas {man['world']['w']}×{man['world']['h']} · {len(man['world']['sprites'])} sprites · "
          f"{len(chars)} cats + {len(pool)} pool{hr_info} · sprite PNG bytes {total}")


if __name__ == '__main__':
    main()
