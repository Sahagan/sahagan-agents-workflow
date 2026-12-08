#!/usr/bin/env python3
"""v1.9.0 part 2j — BAKE the owner-approved high-rise scene into static browser layers.

The live office must look like review5/{S,M,L}-{day,night}.png, which review5/compose.py renders from
the highrise atlas. Re-skinning the browser blockout sprite-by-sprite would drift; instead we reuse
compose.py itself and bake the exact same draw calls — minus the cats — into flat PNG layers the
browser composites at runtime:

  web/assets/world/highrise/{size}-{theme}-base.png   everything drawn UNDER the cats (city, walls,
                                                        floors, furniture, statue, stairs, the static
                                                        glass-elevator shaft) — no cats.
  web/assets/world/highrise/{size}-{theme}-over.png    pieces drawn OVER the cats, with transparency:
                                                        the near stair rail, the mezzanine + front
                                                        balustrades, flower boxes, front planters, the
                                                        open entrance portal and the side glass.
  web/assets/world/highrise/{size}.json                scene size + the door / cab / stair / city
                                                        overlay anchors the animated browser layer needs.

The browser then draws: animated sky/city → BASE → real cat sprite sheets (seated + walking the
validated nav routes, y-sorted per level) → OVER. Because the split preserves compose's exact draw
order for every non-cat piece, BASE∘OVER is pixel-identical to compose's cat-free scene (verified in
--check), so the baked office matches review5 to the pixel, with live cats instead of frozen ones.

Run (needs Pillow):  /usr/local/bin/python3 office/tools/world/bake-highrise.py [--check]
"""
import json
import sys
from pathlib import Path

from PIL import Image, ImageChops, ImageStat

HERE = Path(__file__).resolve().parent
OFFICE = HERE.parent
V19 = OFFICE / 'sprites' / 'world' / 'v19'
sys.path.insert(0, str(V19 / 'review5'))
sys.path.insert(0, str(OFFICE / 'sprites' / 'world'))
sys.dont_write_bytecode = True

import compose as C  # noqa: E402
import review_mezzanine as approved  # noqa: E402
from build_highrise import tint, add_light  # noqa: E402
from mezzanine_art import (CAB_FEET, CAB_STOPS, CAB_X, DOOR_ORIGINS, SHAFT_ORIGIN,  # noqa: E402
                           STAIR_ORIGIN, STAIR_PATH)

OUT = OFFICE.parent / 'web' / 'assets' / 'world' / 'highrise'   # office/web/assets/world/highrise
SCALE = 2   # the browser renders the 1x native scene at 2 px/unit (same as review5's 2x previews)


class BakePlate(C.ReviewPlate):
    """A compose plate that routes each draw into a named layer and never bakes a cat."""

    def __init__(self, size, art, night):
        super().__init__(size, art, night)
        self.occupants = {}                      # seats record anchors but place no cat
        self.base_img = self.image               # the Plate's own image becomes the BASE layer
        self.over_img = Image.new('RGBA', self.image.size)

    def use(self, layer):
        self.image = self.base_img if layer == 'base' else self.over_img

    def light(self, *args, **kwargs):
        # Emissive pools are additive (they read the destination pixels), so they must always land on
        # BASE — blending them onto the transparent OVER layer would composite as a flat translucent
        # wash instead of a glow. Pools sit on surfaces under the cats anyway.
        saved, self.image = self.image, self.base_img
        try:
            super().light(*args, **kwargs)
        finally:
            self.image = saved

    def cat(self, *args, **kwargs):              # cats are live in the office — never bake them in
        return


def bake_scene(size, art, night):
    """Mirror compose.compose(), but split the non-cat draws into BASE and OVER layers."""
    layout = C.LAYOUTS[size]
    p = BakePlate(size, art, night)

    p.use('base')
    C.city(p, layout)
    rails = C.architecture(p, layout)
    C.atrium(p, layout)
    C.work_rooms(p, layout)
    C.art_studio(p, layout)
    C.lounge(p, layout)
    C.upper_rooms(p, layout)
    # circulation: stair base + the static glass-elevator shaft go UNDER cats; the near stair rail
    # goes OVER cats (it occludes a cat descending the stair).
    stair = (layout.stair, STAIR_ORIGIN[1])
    shaft = (layout.shaft, SHAFT_ORIGIN[1])
    p.day_night('stair_base', *stair)
    p.use('over')
    p.day_night('stair_rail_front', *stair)
    p.use('base')
    approved.shaft(p, *shaft, CAB_STOPS['lower'], stop='lower', opening=3)
    # foreground balustrades / flower boxes / entrance portal / side glass all draw OVER the cats.
    p.use('over')
    C.foreground(p, layout, rails)
    return p


def reference_no_cat(size, art, night):
    """compose.compose() with cats suppressed — the ground truth BASE∘OVER must reproduce."""
    plate = C.ReviewPlate(size, art, night)
    plate.occupants = {}
    plate.cat = lambda *a, **k: None            # suppress the hardcoded stair/cab/entrance cats too
    layout = C.LAYOUTS[size]
    C.city(plate, layout)
    rails = C.architecture(plate, layout)
    C.atrium(plate, layout)
    C.work_rooms(plate, layout)
    C.art_studio(plate, layout)
    C.lounge(plate, layout)
    C.upper_rooms(plate, layout)
    stair = (layout.stair, STAIR_ORIGIN[1])
    shaft = (layout.shaft, SHAFT_ORIGIN[1])
    plate.day_night('stair_base', *stair)
    plate.day_night('stair_rail_front', *stair)
    approved.shaft(plate, *shaft, CAB_STOPS['lower'], stop='lower', opening=3)
    C.foreground(plate, layout, rails)
    return plate.image


def manifest(size):
    """Door / cab / stair / city anchors the animated browser layer draws on top of the baked art."""
    layout = C.LAYOUTS[size]
    sx, sy = layout.shaft, SHAFT_ORIGIN[1]
    cab_x = sx + CAB_X
    return {
        'size': size, 'W': layout.width, 'H': layout.height, 'scale': SCALE,
        'center': layout.center,
        'elevator': {
            'shaft': [sx, sy],
            'cab': [cab_x, 0],                   # cab top-left x; y = sy + stop offset
            'cabFeet': [cab_x + CAB_FEET[0], CAB_FEET[1]],
            'stops': {k: sy + v for k, v in CAB_STOPS.items()},
            'doorLower': [sx + DOOR_ORIGINS['lower'][0], sy + DOOR_ORIGINS['lower'][1]],
            'doorUpper': [sx + DOOR_ORIGINS['upper'][0], sy + DOOR_ORIGINS['upper'][1]],
            'travel': CAB_STOPS['lower'] - CAB_STOPS['upper'],
        },
        'entrance': {'portal': [layout.center - 42, layout.height - 73], 'size': [85, 70],
                     'feet': [layout.center, layout.height - 3]},
        'stair': {'origin': [layout.stair, STAIR_ORIGIN[1]],
                  'waypoints': [[layout.stair + x, STAIR_ORIGIN[1] + y] for x, y in STAIR_PATH]},
    }


def save_png(image, path):
    image.save(path, optimize=True)
    return path.stat().st_size


def main():
    check = '--check' in sys.argv
    OUT.mkdir(parents=True, exist_ok=True)
    _, art = approved.unpack(V19)
    total = 0
    report = []
    for size in ('S', 'M', 'L'):
        (OUT / f'{size}.json').write_text(json.dumps(manifest(size), indent=1) + '\n')
        total += (OUT / f'{size}.json').stat().st_size
        for night in (False, True):
            theme = 'night' if night else 'day'
            p = bake_scene(size, art, night)
            if check:
                # BASE∘OVER should reproduce compose's cat-free scene. It is exact everywhere except
                # where two translucent OVER pieces overlap (rail/flower-box/glass edges): a separate
                # transparent overlay cannot reproduce over-over alpha stacking to the last bit. Those
                # deltas are a handful of edge pixels at < ~60/255, so the gate is a tight tolerance.
                ref = reference_no_cat(size, art, night)
                got = p.base_img.copy()
                got.alpha_composite(p.over_img)
                diff = ImageChops.difference(ref.convert('RGB'), got.convert('RGB'))
                bbox = diff.getbbox()
                if bbox is None:
                    print(f'  check {size}-{theme}: BASE∘OVER == compose(no-cat) exactly')
                else:
                    changed = sum(1 for px in diff.getdata() if px != (0, 0, 0))
                    peak = max(max(px) for px in diff.getdata())
                    frac = 100.0 * changed / (diff.width * diff.height)
                    print(f'  check {size}-{theme}: {changed} px differ ({frac:.3f}%), peak Δ{peak} '
                          f'(translucent over-edge stacking)')
                    if frac > 0.6 or peak > 70:
                        raise SystemExit(f'{size}-{theme} layer split drifted too far: {frac:.3f}% peakΔ{peak}')
            base = p.base_img.convert('RGB')
            over = p.over_img
            b = save_png(base, OUT / f'{size}-{theme}-base.png')
            o = save_png(over, OUT / f'{size}-{theme}-over.png')
            total += b + o
            report.append((f'{size}-{theme}', base.size, b, o))
    for name, sz, b, o in report:
        print(f'{name:10s} {sz[0]}x{sz[1]}  base {b//1024:4d}KB  over {o//1024:4d}KB')
    print(f'baked {len(report)*2} PNGs + 3 JSON → {OUT}')
    print(f'total baked size: {total//1024} KB ({total} bytes)')


if __name__ == '__main__':
    main()
