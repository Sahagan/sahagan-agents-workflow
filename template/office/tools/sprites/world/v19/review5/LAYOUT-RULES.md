# Office layout · v1.9.0 revision 2

Owner review pending. Use native pixels measured from the top-left of each scene. The six previews, SIZES and SEATS show nearest-neighbor 2× renders. GREENS shows the atrium sprites at 1× and 4×. Sprite positions below are atlas cell top-lefts unless marked as centers or anchors. A seated cat's draw origin is its anchor minus `(16, 30)` for a 32 × 32 frame. Day and night use the same coordinates and seat assignments.

## Atrium

The front elevator and statue share the same axis. Leave the 28 px approach between the brass marks clear, split the route around the plinth, and connect both sides with the front and rear cross aisles. The rear aisle turns toward the existing side stair. Use the last point of the existing stair path as the lower threshold.

| Native geometry | S | M | L |
| --- | --- | --- | --- |
| Scene size | 724 × 432 | 912 × 432 | 1312 × 472 |
| Center axis X | 338 | 448 | 645 |
| Front elevator origin | (296, 359) | (406, 359) | (603, 399) |
| Statue origin | (274, 196) | (384, 196) | (581, 206) |
| Stair origin | (393, 123) | (530, 123) | (808, 123) |
| Lower stair threshold | (445, 253) | (582, 253) | (860, 253) |
| Rear cross aisle Y | 265 | 265 | 265 |
| Outer loop centerlines X | 241, 436 | 320, 576 | 481, 809 |
| Front cross aisle Y | 329 | 334 | 355 |
| Back-wall topiary base anchors X at Y = 230 | 268, 408 | 329, 371, 525, 567 | 482, 524, 766, 808 |
| Planter centers X, measured along each row | 266, 410 | 366, 530 | 553, 737 |
| Planter top Y, rear and front | 272, 298 | 272, 300 | 272, 316 |
| Planter size | 36 × 20 | 46 × 25 | 54 × 30 |
| Bench centers X | 260, 416 | 360, 536 | 462, 549, 741, 828 |
| Bench top Y and sprite width × height | 337, 42 × 23 | 344, 50 × 23 | 364, 50 × 23 |

- Place each 48 × 56 back-wall topiary by its `(24, 55)` planter base anchor. Draw the chandeliers in front of the foliage.
- Use four copies of the same flower planter. Mirror the right-hand sprites. Across the axis the center pitches are 144, 164, and 184 px. Between rows the pitches are 26, 28, and 44 px. Leave the stair apron and the front aisle clear of pots.
- Keep one cat perch per bench, centered at `(bench center X, bench top Y + 13)`. The seat faces upstage toward the statue. The preview assembles the rear view from the existing bench's slats and legs in `inward_bench()`.
- In L, center the flush marble medallion at `(645, 318)`. The outer ring is 332 × 122 px. Its four accent diamonds sit on the horizontal and vertical axes. The two mirrored bench pairs leave the center aisle open. All inlay pixels are walkable.
- Treat the statue's plinth and the planter boxes as the floor footprints. The statue silhouette and leaves project upward over the floor in screen space.

## Workstations

| Station origin | S | M | L |
| --- | --- | --- | --- |
| Office bay | X = 76 + 139i, i = 0–1 | X = 76 + 139i, i = 0–3 | X = 76 + 139i, i = 0–5 |
| Library tables, Y = 102 | X = 519 | X = 702 | X = 944, 1035, 1126 |
| Hot-desk columns | X = 50, 107, 164 | X = 52, 111, 170 | X = 52, 111, 170, 229, 288 |
| Hot-desk rows | Y = 236 | Y = 218, 258 | Y = 215, 254, 293 |
| QA benches | (85, 326) | X = 53, 148 at Y = 326 | X = 53, 152, 251 at Y = 366 |
| Easels | (515, 228) | (668, 228) | X = 946, 1038, 1130 at Y = 241 |
| Drafting tables | (553, 235) | (723, 235) | X = 985, 1077 at Y = 248 |
| Art supply shelves, Y = 194 | X = 494 | X = 655 | X = 947, 1138 |
| Canvas stacks, Y = 208 | X = 574 | X = 764 | X = 992, 1094 |

| Seat | Placement relative to its station | In-use pose |
| --- | --- | --- |
| Office desk | Place the desk at `(bay X + 38, 78)`. Use its built-in chair behind the desktop. Anchor at `(+34, +28)` from the desk. The cat looks down at papers. | `read` |
| Office bed | Place at `(bay X + 103, 100)` with anchor `(+16, +24)` from the bed cell. | `sleep_bed` |
| Library chair | Center on the table. Put a 22 × 22 chair at `(+21, +20)` and anchor at `(+32, +36)`. The cat reads at the table edge. | `read` |
| Hot-desk chair | Center on the monitor and keyboard. Render the desk at 52 × 36. Put a 22 × 18 chair at `(+15, +21)` and anchor at `(+26, +34)`. The cat faces the monitor. | `type` |
| QA stools | Two stations under the two displays, 23 px apart. Put 18 × 18 stools at `(+20, +38)` and `(+43, +38)` with anchors `(+29, +45)` and `(+52, +45)`. Tubes go on the left and the microscope goes on the right. | `lab` |
| Easel stool | One 18 × 18 stool at `(+16, +40)`. Anchor at `(+25, +46)`. The seat is within the easel's width, 7 px to the right of the canvas center so the left-facing cat can reach it with the brush. | `paint` |
| Drafting chair | One 22 × 22 chair at `(+12, +26)` from the drafting table. Anchor at `(+23, +42)` so the cat can review a drawing at the front edge of the table. | `read` |

Keep the hot-desk column pitches at 57 px in S and 59 px in M/L. Desk rows are 40 px apart in M and 39 px apart in L. QA benches are 95 px apart in M and 99 px apart in L. Library tables in L are 91 px apart. The art studio has one easel and one drafting station in S/M, and three easels alternating with two drafting stations in L. Leave the floor south of the studio seats open for access from the atrium. Keep supplies and stacked canvases against the back wall.

## Lounge

The centerline is X = 584, 768, or 1096 for S, M, or L. Place the sofa at `(center X - 36, Y)` with Y = 309 in S/M and 349 in L. The two cushions have cat anchors at `(center X ± 16, Y + 32)` and use `sit_sofa`. Center the 76 × 40 rug on the same X at `Y + 36`.

Lay out both rows with the same offset pattern around the rug. The 32 × 32 bed cells start at `Y + 7` and `Y + 43`, a 36 px pitch. Center the bed cells at X offsets of ±70 in S, ±65 and ±105 in M, and ±68, ±110, and ±152 in L. Anchor `sleep_bed` at the bed center X and top Y + 23. Use the mirrored colors from the preview and keep the rug approaches clear along each side.

## Seat counts and markers

The board starts at 01 for each size. Number office bays left to right, chair then bed in each bay. Use left-to-right order within each library or QA row, and back-to-front order for hot-desk rows. In the studio number the easels first, then the drafting tables, left to right within each type. In the lounge number the sofa cushions first, then the back and front bed rows.

| Room | S | M | L |
| --- | --- | --- | --- |
| Offices | 4 (2 desk chairs, 2 beds) | 8 (4 desk chairs, 4 beds) | 12 (6 desk chairs, 6 beds) |
| Library | 1 | 1 | 3 |
| Hot desks | 3 | 6 | 15 |
| QA lab | 2 | 4 | 6 |
| Art studio | 2 (1 easel, 1 drafting) | 2 (1 easel, 1 drafting) | 5 (3 easels, 2 drafting) |
| Lounge | 6 (2 cushions, 4 beds) | 10 (2 cushions, 8 beds) | 14 (2 cushions, 12 beds) |
| Atrium | 2 | 2 | 4 |
| **Total seats** | **20** | **33** | **59** |
| **Occupied work seats** | **6 of 10** | **10 of 17** | **18 of 35** |
