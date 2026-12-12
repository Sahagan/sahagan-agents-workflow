#!/usr/bin/env python3
"""v1.9.0 part 2l — owner's-lanes + wall-COLLIDER proof renders (2026-12-08).

The owner drew the routes himself (collision_routes_0{1,2,3}.png = S/M/L) and asked for axis-aligned LANES
plus walls the cats COLLIDE with. This script proves the result against his drawings:

  COLLIDERS-{S,M,L}.png  the day scene with every collider drawn RED, the trunk LANES cyan, the per-seat
                         SPURS yellow, and the lane OPENINGS (a lane passing between two colliders) ringed.
  COMPARE-{S,M,L}.png    the owner's drawing beside the freshly-rendered ROUTES overlay, same height.

Reads /tmp/nav_dump.json (lanes/spurs/blockers/walkable dumped by gen-highrise) and the review7 day scenes +
ROUTES overlays. Run after:  node office/tools/world/gen-highrise.mjs  &&  review7/render_proof.py
  /usr/local/bin/python3 office/tools/sprites/world/v19/review8-owner/render_collide.py
"""
import json
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont

HERE = Path(__file__).resolve().parent             # .../v19/review8-owner
REVIEW7 = HERE.parent / 'review7'
OWNER = {'S': HERE / 'collision_routes_01.png', 'M': HERE / 'collision_routes_02.png', 'L': HERE / 'collision_routes_03.png'}
SCALE = 2                                          # review7 day scenes are rendered at native ×2

WALL_KINDS = {'wall', 'facade', 'rail', 'void'}    # the structural COLLIDERS the owner marked red


def sc(x, y):
    return x * SCALE, y * SCALE


def colliders(size, nav):
    base = Image.open(REVIEW7 / f'{size}-day.png').convert('RGB')
    dim = Image.blend(base, Image.new('RGB', base.size, '#0b1120'), 0.55)
    d = ImageDraw.Draw(dim, 'RGBA')
    font = ImageFont.load_default(15)

    # walkable floor (faint green) — where a cat may stand
    for r in nav['walkable']:
        x, y = sc(r['x'], r['y'])
        d.rectangle((x, y, x + r['w'] * SCALE, y + r['h'] * SCALE), fill=(90, 230, 160, 22))

    # EVERY collider in RED. Large structural shells (façade, back wall, long rails) are drawn OUTLINE-ONLY so
    # they don't flood the frame; compact colliders (furniture, dividers, statue, planters, stair, shaft) get a
    # light fill. The level-1 'void' (the balustrade restriction, not a visible wall) is skipped.
    for b in nav['blockers']:
        if b.get('kind') == 'void':
            continue
        x, y = sc(b['x'], b['y'])
        x2, y2 = x + b['w'] * SCALE, y + b['h'] * SCALE
        wall = b.get('kind') in WALL_KINDS
        big = (b['w'] * b['h']) > 7000
        d.rectangle((x, y, x2, y2),
                    outline=(255, 70, 70, 240) if wall else (255, 150, 120, 170),
                    fill=None if big else ((255, 40, 40, 70) if wall else (255, 120, 90, 34)),
                    width=3 if big else (2 if wall else 1))

    # trunk LANES in cyan (the owner's corridors), per-seat SPURS in yellow
    for lane in nav.get('lanes', []):
        x1, y1, x2, y2 = lane[0], lane[1], lane[2], lane[3]
        d.line((*sc(x1, y1), *sc(x2, y2)), fill=(64, 220, 255, 235), width=3)
    for sp in nav.get('spurs', []):
        x1, y1, x2, y2 = sp['seg'][0], sp['seg'][1], sp['seg'][2], sp['seg'][3]
        d.line((*sc(x1, y1), *sc(x2, y2)), fill=(255, 214, 64, 210), width=2)

    # OPENINGS: ring a lane endpoint that sits in a gap flanked by two colliders (a drawn doorway)
    def blocked(px, py):
        for b in nav['blockers']:
            if b.get('kind') in WALL_KINDS and b['x'] - 6 <= px <= b['x'] + b['w'] + 6 and b['y'] - 6 <= py <= b['y'] + b['h'] + 6:
                return True
        return False
    for lane in nav.get('lanes', []):
        for (px, py) in ((lane[0], lane[1]), (lane[2], lane[3])):
            if blocked(px - 10, py) or blocked(px + 10, py) or blocked(px, py - 10) or blocked(px, py + 10):
                cx, cy = sc(px, py)
                d.ellipse((cx - 7, cy - 7, cx + 7, cy + 7), outline=(130, 255, 160, 255), width=2)

    # seat dots (green level 0, magenta mezzanine)
    for s in nav['slots']:
        x, y = sc(s['x'], s['y'])
        col = (255, 121, 225) if s['level'] == 1 else (124, 252, 0)
        d.ellipse((x - 3, y - 3, x + 3, y + 3), fill=col, outline=(11, 17, 32))

    d.text((14, 14), 'RED = wall colliders · CYAN = trunk lanes · YELLOW = seat spurs · RING = opening',
           fill=(235, 240, 255), font=font)
    out = HERE / f'COLLIDERS-{size}.png'
    dim.save(out)
    print(f'{out.name}  {dim.width}×{dim.height}  {len(nav["blockers"])} colliders, {len(nav.get("lanes", []))} lanes, {len(nav.get("spurs", []))} spurs')


def compare(size):
    owner = Image.open(OWNER[size]).convert('RGB')
    routes = Image.open(REVIEW7 / f'ROUTES-{size}.png').convert('RGB')
    h = max(owner.height, routes.height)

    def fit(im):
        w = int(im.width * h / im.height)
        return im.resize((w, h), Image.LANCZOS)
    a, b = fit(owner), fit(routes)
    gap = 12
    canvas = Image.new('RGB', (a.width + gap + b.width, h + 30), '#0b1120')
    canvas.paste(a, (0, 30))
    canvas.paste(b, (a.width + gap, 30))
    d = ImageDraw.Draw(canvas)
    font = ImageFont.load_default(17)
    d.text((8, 7), f'OWNER DREW  (collision_routes — {size})', fill=(255, 210, 120), font=font)
    d.text((a.width + gap + 8, 7), f'RENDERED  (axis-aligned lanes — {size})', fill=(120, 220, 255), font=font)
    out = HERE / f'COMPARE-{size}.png'
    canvas.save(out)
    print(f'{out.name}  {canvas.width}×{canvas.height}')


def main():
    nav_all = json.loads(Path('/tmp/nav_dump.json').read_text())
    for size in ('S', 'M', 'L'):
        colliders(size, nav_all[size.lower()])
        compare(size)


if __name__ == '__main__':
    main()
