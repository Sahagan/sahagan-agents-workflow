#!/usr/bin/env python3
"""v1.9.0 — proof renders for the high-rise world (release gate).

Reuses the owner-approved composer (review5/compose.py) with EVERY station occupied, so the six
scene PNGs prove that cats land exactly on the approved furniture for S/M/L, day and night. Then it
overlays the walk graph (web/layouts/highrise-*.js, dumped to /tmp/nav_dump.json by gen-highrise) on
each day scene to prove the circulation routes.

Run:
  node office/tools/world/gen-highrise.mjs            # refresh the layouts + /tmp/nav_dump.json
  /usr/local/bin/python3 office/tools/sprites/world/v19/review7/render_proof.py
"""
import json
import sys
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont

OUT = Path(__file__).resolve().parent              # .../v19/review7
V19 = OUT.parent
sys.path.insert(0, str(V19 / 'review5'))
sys.path.insert(0, str(V19.parent))                # tools/sprites/world (compose deps)
sys.dont_write_bytecode = True

import compose as C                                 # noqa: E402
import review_mezzanine as approved                 # noqa: E402

CATS = ['angpao', 'phayu', 'taifoon', 'timsum', 'bonus', 'pool-cow', 'pool-orange',
        'pool-tuxedo', 'pool-khaomanee', 'pool-siamese', 'pool-mainecoon']
KINDS = ['office', 'office_bed', 'library', 'hot', 'lab', 'paint', 'draft', 'bed', 'sofa', 'atrium']


def fill_every_seat():
    """Occupy every seat so the render proves all facility-use positions, not just a sample."""
    i = 0
    full = {}
    for size in ('S', 'M', 'L'):
        full[size] = {}
        for kind in KINDS:
            full[size][kind] = {}
            for idx in range(60):                   # more than any kind's seat count; extras ignored
                full[size][kind][idx] = CATS[i % len(CATS)]
                i += 1
    return full


def scenes():
    _, art = approved.unpack(V19)
    C.OCCUPANTS = fill_every_seat()
    for size in ('S', 'M', 'L'):
        for night in (False, True):
            plate = C.compose(size, art, night)
            img = plate.image.convert('RGB')
            img = img.resize((img.width * 2, img.height * 2), approved.NEAREST)
            name = f"{size}-{'night' if night else 'day'}.png"
            img.save(OUT / name)
            print(f"{name}  {img.width}×{img.height}  {len(plate.seats)} seats all occupied")
            if not night:
                yield size, plate.image.convert('RGB')


PATH_COLORS = ['#ff5252', '#ffd740', '#40c4ff', '#b2ff59', '#ff80ab', '#ffab40']


def overlay_routes(size, day_img, nav):
    scale = 2
    img = day_img.resize((day_img.width * scale, day_img.height * scale), approved.NEAREST)
    # dim so the graph reads clearly
    dim = Image.new('RGB', img.size, '#0b1120')
    img = Image.blend(img, dim, 0.5)
    d = ImageDraw.Draw(img, 'RGBA')

    def sc(x, y):
        return x * scale, y * scale

    # walkable floor (faint green) — the positive space a cat may stand on
    for r in nav['walkable']:
        x, y = sc(r['x'], r['y'])
        d.rectangle((x, y, x + r['w'] * scale, y + r['h'] * scale), fill=(90, 230, 160, 28))

    # blockers a route must never cross (furniture + structural); walls omitted for clarity
    for b in nav['blockers']:
        if b.get('kind') == 'wall':
            continue
        x, y = sc(b['x'], b['y'])
        d.rectangle((x, y, x + b['w'] * scale, y + b['h'] * scale),
                    outline=(255, 90, 90, 150), fill=(255, 90, 90, 36), width=1)

    # highlighted example journeys entrance -> station (simplified / string-pulled polylines)
    font = ImageFont.load_default(15)
    for i, ex in enumerate(nav['examples']):
        col = PATH_COLORS[i % len(PATH_COLORS)]
        pts = [sc(p[0], p[1]) for p in ex['pts']]
        for j in range(1, len(pts)):
            d.line((*pts[j - 1], *pts[j]), fill=col, width=3)
        for px, py in pts:
            d.ellipse((px - 2, py - 2, px + 2, py + 2), fill=col)
        last = pts[-1]
        d.ellipse((last[0] - 4, last[1] - 4, last[0] + 4, last[1] + 4), fill=col, outline='#0b1120')
        d.text((14, 14 + i * 18), f"-> {ex['group']} ({ex['id']})", fill=col, font=font)

    # station dots (green = level 0, magenta = level 1 mezzanine)
    for s in nav['slots']:
        x, y = sc(s['x'], s['y'])
        col = '#ff79e1' if s['level'] == 1 else '#7CFC00'
        d.ellipse((x - 3, y - 3, x + 3, y + 3), fill=col, outline='#0b1120')

    # entrance + transit markers
    for key, label, col in (('entrance', 'ENTRANCE', '#ffffff'),
                            ('stair_lo', 'stair', '#ff7fb0'), ('elev_lo', 'lift', '#b58cff')):
        n = nav['marks'].get(key)
        if n:
            x, y = sc(n['x'], n['y'])
            d.ellipse((x - 5, y - 5, x + 5, y + 5), outline=col, width=2)
            d.text((x + 7, y - 7), label, fill=col, font=font)

    img.save(OUT / f"ROUTES-{size}.png")
    print(f"ROUTES-{size}.png  {img.width}×{img.height}  {len(nav['slots'])} stations, "
          f"{len(nav['examples'])} example journeys")


def main():
    nav_all = json.loads(Path('/tmp/nav_dump.json').read_text())
    for size, day in scenes():
        overlay_routes(size, day, nav_all[size.lower()])


if __name__ == '__main__':
    main()
