# High-rise v1.9.0 — stations, routes & proof renders

Single source of truth: the owner-approved composer `review5/compose.py` draws `SEATS.png` / `M-day.png`
from the `highrise.json` atlas, so **its seat anchors ARE the approved facility-use positions**.
`tools/world/dump-highrise-approved.py` re-reads those exact anchors into
`tools/world/highrise-approved.json`; `tools/world/gen-highrise.mjs` transforms that fixture into the
web layouts (`web/layouts/highrise-{s,m,l}.js`) and the walk graph. The browser layout therefore cannot
drift from the art. Regenerate with:

```
/usr/local/bin/python3 office/tools/world/dump-highrise-approved.py   # needs Pillow
node office/tools/world/gen-highrise.mjs
```

## Stations per size (= approved seat counts, LAYOUT-RULES.md)

| Room | S | M | L | Level | Facility-use pose |
|------|---|---|---|-------|-------------------|
| Offices (boss desk) | 2 | 4 | 6 | 1 (mezzanine) | `read` |
| Office beds | 2 | 4 | 6 | 1 | `sleep_bed` |
| Library tables | 1 | 1 | 3 | 1 | `read` |
| Hot desks | 3 | 6 | 15 | 0 | `type` |
| QA benches | 2 | 4 | 6 | 0 | `lab` |
| Art studio (easel + drafting) | 2 | 2 | 5 | 0 | `paint` / `read` |
| Lounge (sofa + beds) | 6 | 10 | 14 | 0 | `sit_sofa` / `sleep_bed` |
| Atrium benches | 2 | 2 | 4 | 0 | `bench_sit` |
| **Total seats** | **20** | **33** | **59** | | |

อั่งเปา's desk (report delivery target) = office bay 0 = slot `of01` in every size.

## Circulation model (rebuilt — validated floor grid)

The walk graph is no longer a hand-seeded spine (which cut through the statue plinth, entered rooms from
outside the glass, and crossed furniture). `highrise-nav.js` builds it **on demand**:

- **Walkable area** = the `walkable` rectangles dumped from the art (left wing, right wing, atrium plaza,
  entrance stub, mezzanine walkway). **Blockers** a walked edge must never cross = the full set:
  every furniture footprint, the statue body + plinth, the flower planters, the stair base, the glass-
  elevator core, the atrium back wall, the front + mezzanine railings, and the side-glass façade.
- The graph is an **8-px floor grid**: a cell is a node iff its centre is inside a walkable rect and
  outside every blocker inflated by a cat-clearance margin (so routes keep off furniture and hug the
  aisle centres). Seats attach to the nearest grid node *reachable from the entrance* via a final `use`
  step (the only step allowed onto furniture). Result: cats **loop around the statue**, enter rooms from
  the atrium side, and reach seats via the aisle in front of their furniture.
- **Level changes go only through the stairs or the glass elevator.** The 14-step stair (landing between
  steps 7–8, 3 px rise/step); the glass elevator cab travels 142 px. Shafts: S `(602,57)`, M `(790,57)`,
  L `(1190,57)`.
- **Walk rows** come from each step's dominant axis → `walk_up/down/left/side`; the carry trip to
  อั่งเปา's desk uses `carry_report_*`.

## Route-test summary (`test/r26-highrise-routes.test.mjs`, 56 tests, all pass)

For S, M and L:
- ✅ EVERY station reachable from the entrance elevator, and can return to อั่งเปา's desk (`of01`).
- ✅ **EVERY walked edge (entrance→station→boss), sampled every 2 px, stays inside the walkable area and
  outside every blocker** — the strengthened gate (furniture, planters, plinth, walls, railings, façade).
- ✅ Negative control: a segment through the statue/plinth samples as *not clear* (the sampler catches it).
- ✅ Mezzanine (level-1) stations change level ONLY via a `stair`/`elevator` edge; the stair AND the glass
  elevator each **independently** reach the whole mezzanine; removing both makes it unreachable.
- ✅ Every walked step maps to a real cat sprite row (incl. `walk_left`, `carry_report_*`).

## Proof renders (this folder)

`review7/render_proof.py` reuses the approved composer with **every seat occupied**, then overlays the
graph.  `review7/LIVE-*.png` are the **live browser** captures (see below).

- `{S,M,L}-{day,night}.png` — full scene, all 20 / 33 / 59 stations occupied.
- `ROUTES-{S,M,L}.png` — the day scene dimmed, with the **walkable floor** (faint green), the **blocker
  set** (red), station dots (green = floor 0, magenta = mezzanine), and six string-pulled
  entrance→station journeys.

```
node office/tools/world/gen-highrise.mjs      # also writes /tmp/nav_dump.json for the overlay
/usr/local/bin/python3 office/tools/sprites/world/v19/review7/render_proof.py
```

## Live renderer (this folder, `LIVE-*.png`)

`web/highrise-live.js` + `web/highrise.html` draw the two-level scene live and animate cats along the
validated routes. Captured headless in Chrome:

- `LIVE-{S,M,L}-{day,night}.png` — the live world (structural blockout) at each size, day and night.
- `WALK-STAIR-SEQ.png` — 6 frames: a cat climbs the stair from the lower floor to the mezzanine.
- `ELEVATOR-CAB-SEQ.png` — 8 frames: the glass elevator cab carries a cat up the shaft between levels.

```
"/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" --headless=new \
  --screenshot=LIVE-M-day.png --window-size=1860,900 \
  "file://…/web/highrise.html?size=m&theme=day&seek=2500"
```

## Status

- ✅ Atlas built (`web/assets/sprites/highrise.png`, 1732×13016, 233 sprites) + manifest `highrise` entry.
- ✅ Layouts regenerated from the approved art; station placement == `SEATS.png` (verified by render).
- ✅ Walk graph rebuilt on a validated floor grid; 56 route tests (2-px sampler + negative controls), green.
- ✅ Six scene renders + three route overlays, re-rendered and inspected.
- ✅ **Live two-level browser renderer** (`web/highrise-live.js`): owner draw order, cats y-sorted per
  level, 14-step stair, glass-elevator cab transport, entrance-door FSM, city + night room pools —
  verified headless in Chrome (`LIVE-*.png`, `WALK-STAIR-SEQ.png`, `ELEVATOR-CAB-SEQ.png`).
- ⏳ **Remaining:** skin the flat-colour blockout with the `highrise.png` atlas sprites so it matches
  `review5/*.png` pixel-for-pixel, and wire `O.HighriseLive` into `office.js`/`applyWorld` as the default
  S/M/L engine (today it is a standalone preview page — the live office is unaffected).
