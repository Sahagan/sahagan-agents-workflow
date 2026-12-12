#!/usr/bin/env python3
"""v1.9.0 — dump the APPROVED highrise layout (seats + furniture footprints + circulation)
straight out of the owner-approved art composer (tools/sprites/world/v19/review5/compose.py).

compose.py is the single source of truth: it draws SEATS.png / M-day.png from the atlas, so its
seat anchors ARE the approved facility-use positions. This script re-reads those exact anchors and
emits tools/world/highrise-approved.json. gen-highrise.mjs then transforms that fixture into the
web layout schema, so the layout the browser draws can never drift from the approved art.

Run (needs Pillow):
  /usr/local/bin/python3 office/tools/world/dump-highrise-approved.py
"""
import json
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
OFFICE = HERE.parent
V19 = OFFICE / 'sprites' / 'world' / 'v19'
sys.path.insert(0, str(V19 / 'review5'))
sys.path.insert(0, str(OFFICE / 'sprites' / 'world'))
sys.dont_write_bytecode = True

import compose as C  # noqa: E402
import review_mezzanine as approved  # noqa: E402
from mezzanine_art import CAB_X, CAB_FEET, CAB_STOPS, STAIR_PATH  # noqa: E402

# kind (compose seat kind) -> web room group + activity pose + facing + level
KIND = {
    'atrium':     dict(group='atrium',  activity='bench_sit', facing='up',    level=0),
    'hot':        dict(group='hotdesk', activity='type',      facing='front', level=0),
    'lab':        dict(group='qa',      activity='lab',       facing='front', level=0),
    'paint':      dict(group='art',     activity='paint',     facing='left',  level=0),
    'draft':      dict(group='art',     activity='read',      facing='front', level=0),
    'library':    dict(group='library', activity='read',      facing='front', level=1),
    'office':     dict(group='office',  activity='type',      facing='front', level=1),  # v1.9.2: the boss types (v1.8)
    'office_bed': dict(group='bed',     activity='sleep_bed', facing='front', level=1),
    'bed':        dict(group='lounge',  activity='sleep_bed', facing='front', level=0),
    'sofa':       dict(group='lounge',  activity='sit_sofa',  facing='front', level=0),
}
PREFIX = {'atrium': 'at', 'hotdesk': 'hd', 'qa': 'qa', 'art': 'ar',
          'library': 'lb', 'office': 'of', 'bed': 'bd', 'lounge': 'lo'}

# Furniture footprint for a seat, derived 1:1 from the compose/review draw calls.
# Returns (sprite, top-left x, y, w, h) in scene pixels, given the seat anchor (sx, sy).


def furn_for(kind, sx, sy, layout, peer=None):
    if kind == 'hot':
        return ('hot_desk_day', sx - 26, sy - 34, 52, 36)
    if kind == 'office':
        return ('boss_desk_day', sx - 34, sy - 28, 72, 58)
    if kind == 'office_bed':
        return ('bed_blue', sx - 16, sy - 24, 32, 32)
    if kind == 'library':
        return ('reading_table_unlit', sx - 32, sy - 36, 64, 38)
    if kind == 'paint':
        return ('easel_painting', sx - 25, sy - 46, 36, 48)
    if kind == 'draft':
        return ('drafting_table', sx - 23, sy - 42, 46, 40)
    if kind == 'bed':
        return ('bed_blue', sx - 16, sy - 23, 32, 32)
    if kind == 'atrium':
        bw = 42 if layout is C.SMALL else 50
        return ('atrium_bench', sx - bw // 2, sy - 13, bw, 23)
    if kind == 'lab':
        # two stools (+29,+45) and (+52,+45) from the bench top-left; use the left seat.
        left = min(sx, peer) if peer is not None else sx
        return ('qa_bench_unlit', left - 29, sy - 45, 80, 42)
    if kind == 'sofa':
        mid = (sx + peer) / 2 if peer is not None else sx
        return ('indigo_sofa', int(mid) - 36, sy - 32, 72, 40)
    raise ValueError(kind)


def build(size):
    layout = C.LAYOUTS[size]
    _, art = approved.unpack(V19)
    plate = C.compose(size, art, False)      # day scene → authoritative seat anchors
    seats = plate.seats

    # pair up the two-seat furniture (qa bench, sofa) so footprints are shared, not duplicated.
    peers = {}
    for kind in ('lab', 'sofa'):
        group = [s for s in seats if s.kind == kind]
        for i in range(0, len(group) - 1, 2):
            peers[(group[i].kind, group[i].index)] = group[i + 1].point[0]
            peers[(group[i + 1].kind, group[i + 1].index)] = group[i].point[0]

    out_seats, furn_index, furn_list = [], {}, []
    counters = {}
    # order groups so slot numbers read the way LAYOUT-RULES describes.
    order = {'office': 0, 'office_bed': 1, 'library': 2, 'hot': 3, 'lab': 4,
             'paint': 5, 'draft': 6, 'sofa': 7, 'bed': 8, 'atrium': 9}
    for s in sorted(seats, key=lambda s: (order[s.kind], s.point[1], s.point[0])):
        meta = KIND[s.kind]
        sx, sy = s.point
        fx, fy, fw, fh = furn_for(s.kind, sx, sy, layout, peers.get((s.kind, s.index)))[1:]
        sprite = furn_for(s.kind, sx, sy, layout, peers.get((s.kind, s.index)))[0]
        fkey = (sprite, fx, fy)
        if fkey not in furn_index:
            furn_index[fkey] = f"f{len(furn_list)}"
            furn_list.append(dict(id=furn_index[fkey], sprite=sprite, room=meta['group'],
                                  x=fx, y=fy, w=fw, h=fh, level=meta['level']))
        grp = meta['group']
        counters[grp] = counters.get(grp, 0) + 1
        out_seats.append(dict(
            id=f"{PREFIX[grp]}{counters[grp]:02d}", group=grp, activity=meta['activity'],
            facing=meta['facing'], level=meta['level'], x=sx, y=sy,
            furniture=furn_index[fkey]))

    # ---- circulation geometry (per-size, from compose Layout + mezzanine_art constants) ----
    stair_x, stair_y = layout.stair, 123
    stair_wp = [[stair_x + lx, stair_y + ly] for lx, ly in STAIR_PATH]
    shaft_x, shaft_y = layout.shaft, 57
    elev = dict(
        shaft=[shaft_x, shaft_y],
        lowerFeet=[shaft_x + CAB_X + CAB_FEET[0], shaft_y + CAB_STOPS['lower'] + CAB_FEET[1]],
        upperFeet=[shaft_x + CAB_X + CAB_FEET[0], shaft_y + CAB_STOPS['upper'] + CAB_FEET[1]],
        travel=CAB_STOPS['lower'] - CAB_STOPS['upper'])
    # entrance elevator portal: compose open_entrance(center-42, H-73); cat walks in at (center, H-3)
    entrance = dict(portal=[layout.center - 42, layout.height - 73],
                    feet=[layout.center, layout.height - 3])
    # อั่งเปา's desk = first office desk (bay 0); report is delivered here.
    boss = next(s for s in out_seats if s['group'] == 'office')

    # ---- structural blockers: what a walking cat must NEVER cross. These are the room walls,
    # the side-glass façade, the gold statue + plinth, the flower planters, the stair base, the
    # glass-elevator core, the atrium back wall below the mezzanine, and the front/mezzanine
    # railings. gen-highrise.mjs ADDS every level-0/1 furniture footprint to this set, so the
    # walk-graph validator treats furniture as a blocker for through-traffic too — a cat reaches a
    # desk/bed only on the final `use` step (which is exempt), never by walking across other desks.
    cx = layout.center
    lw, rw = layout.left_wing, layout.right_wing
    lower = layout.lower
    statue_y = 196 + lower // 4
    H, W = layout.height, layout.width
    front = H - 35
    end = W - 51
    B = []
    def block(bid, x, y, w, h, kind, level=0):
        B.append(dict(id=bid, x=int(x), y=int(y), w=int(w), h=int(h), kind=kind, level=level))

    # outer structure + side-glass façade (the glass walls a cat may never walk out through)
    block('wall_left',  0, 0, 13, H, 'wall', 'both')
    block('wall_right', W - 13, 0, 13, H, 'wall', 'both')
    block('facade_left',  13, 150, 39, H - 196, 'facade', 'both')   # left glass column (room floor ≥ ~x52)
    block('facade_right', W - 20, 150, 20, H - 196, 'facade', 'both')
    # atrium back wall (wall_stone, below the mezzanine slab) — the void above the atrium floor
    block('atrium_backwall', lw - 6, 150, (rw + 13) - (lw - 6), 74, 'wall', 0)
    # gold statue (plinth + the seated body above it) — the central island traffic loops around
    block('statue_plinth', cx - 44, statue_y + 84, 88, 48, 'plinth', 0)
    block('statue_body',   cx - 42, statue_y + 30, 84, 54, 'statue', 0)
    # the two rows of central flower planters that flank the plinth (rear + front)
    for i, py in enumerate((252, 292 + lower // 4)):
        block(f'planter_c{i}', cx - 52, py, 104, 16, 'planter', 0)
    # stair base on the lower-floor marble below the mezzanine (crossed only via the stair edge)
    block('stair_base', stair_x + 6, 196, 120, 62, 'stair', 0)
    # glass-elevator core on the right (boarded/left only via the elevator edge)
    block('shaft', shaft_x + 8, 150, 62, 155, 'shaft', 0)
    # interior room-divider walls. Each wing is drawn as two stacked shelves at different depths —
    # hot desks over the QA lab on the left, the art studio over the lounge on the right — separated
    # by the QA/lounge back wall a walking cat may NEVER step across. These divider walls sit BELOW
    # the upper shelf's front aisle (the packed hot desks/easels are approached along the ledge line
    # just above the seam), so they block the interior shortcut without sealing those seats off. The
    # only way between shelves stays the atrium-side lane (each wing floor's overlap with the atrium
    # plaza), which the SPLIT_GAP in the walkable rectangles below keeps as the room's one opening.
    # compose() draws the QA back wall at y=302+lower and the lounge back wall at y=297+lower; the
    # divider blocker is dropped a touch to clear the ledge aisle at y≈300 after cat inflation.
    seam_l, seam_r = 307 + lower, 307 + lower   # divider top, below each upper shelf's ledge aisle
    block('divider_left',  46, seam_l, (lw - 44) - 46, 36, 'wall', 0)
    block('divider_right', rw + 44, seam_r, (W - 24) - (rw + 44), 36, 'wall', 0)
    # front balustrade run (cats stay behind it; the entrance gap is left open)
    block('rail_front_l', 13, H - 45, (cx - 76) - 13, 40, 'rail', 0)
    block('rail_front_r', cx + 77, H - 45, (W - 13) - (cx + 77), 40, 'rail', 0)
    # mezzanine front railing (level 1 cats walk behind it, above the double-height void)
    block('rail_mezz', 60, 170, end - 60, H, 'void', 1)

    # ---- walkable floor rectangles: the positive space a cat may stand on. Generous on purpose —
    # the blockers above carve out everything a cat must avoid; these just keep routes inside the
    # building (never out through the glass or over the mezzanine void).
    plaza_bottom = H - 48
    walk = []
    def wrect(x, y, w, h, level):
        walk.append(dict(x=int(x), y=int(y), w=int(w), h=int(h), level=level))
    # Each wing floor is SPLIT into an upper shelf and a lower shelf with a non-walkable SPLIT_GAP at
    # the drawn seam, so a cat can never travel straight across the two shelves inside the wing. The
    # atrium plaza rect spans the full height through the lane (each wing's inner overlap), so the two
    # shelves stay connected ONLY through that lane — the room's drawn opening. upper_top/lower_top are
    # the hot-desk-carpet bottom (299+lower) ± the gap; the ledge aisle the packed desks need (y≈300)
    # stays on the upper shelf.
    gap_top, gap_bot = 301 + lower, 307 + lower                          # non-walkable seam band
    wrect(46, 186, lw + 20 - 46, gap_top - 186, 0)                      # left wing UPPER shelf (hot desks)
    wrect(46, gap_bot, lw + 20 - 46, plaza_bottom - gap_bot, 0)          # left wing LOWER shelf (QA lab)
    wrect(rw - 20, 186, (W - 24) - (rw - 20), gap_top - 186, 0)         # right wing UPPER shelf (art studio)
    wrect(rw - 20, gap_bot, (W - 24) - (rw - 20), plaza_bottom - gap_bot, 0)  # right wing LOWER shelf (lounge)
    wrect(lw - 24, 222, (rw + 24) - (lw - 24), plaza_bottom - 222, 0)   # atrium plaza + side lanes (bridges shelves)
    wrect(cx - 40, plaza_bottom - 6, 80, (H - 4) - (plaza_bottom - 6), 0)  # entrance stub (balustrade gap)
    wrect(54, 134, end - 54, 20, 1)                                     # mezzanine walkway (level 1)

    return dict(
        size=size, W=W, H=H, tile=16, center=cx,
        left_wing=lw, right_wing=rw, stair_x=stair_x, shaft_x=shaft_x, lower=lower,
        front=front, mezz_walk_y=144,
        seats=out_seats, furniture=furn_list, blockers=B, walkable=walk,
        mezzanine=dict(stair=dict(origin=[stair_x, stair_y], waypoints=stair_wp), elevator=elev),
        entrance=entrance, door=[layout.center, layout.height],
        bossDeskSlot=boss['id'],
        atrium=dict(statue=[cx - 34, statue_y + 90, 68, 40], center=cx))


def main():
    data = {size: build(size) for size in ('S', 'M', 'L')}
    out = HERE / 'highrise-approved.json'
    out.write_text(json.dumps(data, indent=1) + '\n')
    for size in ('S', 'M', 'L'):
        d = data[size]
        print(f"{size}: {len(d['seats'])} seats, {len(d['furniture'])} furniture, "
              f"shaft@{d['mezzanine']['elevator']['shaft']}, stair@{d['mezzanine']['stair']['origin']}")


if __name__ == '__main__':
    main()
