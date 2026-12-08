# Concept A mezzanine sprite layers

The review scene is 912 × 432 native pixels at M size. Sprite coordinates are local
pixels measured from the top-left unless given as scene coordinates. The scene renders
atlas crops from `highrise.json` and the approved 32 × 32 cat crops. Cat feet use
the manifest anchor `(16, 30)`.

Floor art is the first pass. Draw the slab, stairs, far stair rail, shaft back, and
cab interior under cats. Draw the near stair rail over cats on the stairs. For the
elevator, draw the cab interior, the rider, the traveling cab glass, static shaft
glass and frame, then the two landing doors. Draw the mezzanine and foreground
balustrades over their respective floor's cats. Blend emissive pools additively with
`lighter` and switch the fixture art with the same power state. The night-off
review keeps the exterior skyline lit. Match the floor, wall, and glass day/night
variants by their suffix. `x`, `y` and `xy` mark the repeat axes in the table.
Mirror the slab and rail corners or use the same finial at each end. Pair the
L-turn slab, rail, floor return and cove with the horizontal sections at their
shared 20 px inset. Keep the near rail and the stair base at the same origin.

## Stair

In the review, place both stair crops at `(530, 123)`. Top to bottom there
are two seven-step runs with a turn landing between steps 7 and 8. Each riser
contributes 3 px of height. Each tread advances 3 px in the projected
flight direction plus the 3 px projected riser for a 6 px center-to-center pitch
on the stepped runs. The full rise is 42 px.
The landing has one elevation. When moving up from the lower floor, add 3 px of
height per crossed riser and hold it across the landing. Reverse when descending.
The baked screen-space walk line below already includes that elevation. Use either
the projected line or compute elevation from the ground path once.

| Segment from the mezzanine | Local feet waypoints |
| --- | --- |
| Upper threshold | `(65, 18)` |
| Steps 1–7 | `((65, 24), (67, 30), (70, 36), (74, 42), (78, 48), (83, 54), (88, 60))` |
| Turn landing | `((91, 66), (93, 72), (92, 78))` |
| Steps 8–14 | `((89, 84), (85, 90), (81, 96), (76, 102), (70, 108), (64, 114), (57, 120))` |
| Lower approach | `(52, 130)` |

Linear interpolation between projected waypoints gives smooth travel. Footfalls can
snap to each tread waypoint without changing the overall route. The stair crossing
stays within the rails, with an 18 px bias toward the foreground rail. The lower
approach opens into the atrium by the right-hand flower planters.

## Elevator

The stationary shaft top-left in the review is `(790, 57)`. Cab top-left
stops relative to the shaft are `(14, 159)` on the lower floor and
`(14, 17)` on the mezzanine. Vertical travel is **142 px**.
The cat feet anchor and cab sprite anchor are both `(25, 61)` in cab-local
coordinates. The screen-space cat feet are `(829, 277)` below and `(829, 135)`
above. Use the same cab origin for the cab glass.

Landing-door origins relative to the shaft are `(11, 160)` and
`(11, 18)`. Doors have four registered frames at **8 fps**
with the original 125 ms design interval. Preview GIFs alternate 120 ms and
130 ms to represent 125 ms on a 10 ms time grid. Play frames 0–3 to open and
3–0 to close. Each door review GIF holds the
fully open and closed states for 700 ms. The ride GIF closes the occupied stop,
translates the cab and rider together with both doors closed, then opens the
arrival stop. A cat can transfer onto the cab at its feet anchor when parked and
fully open. The lower and mezzanine indicators use floor 1 and floor 2 in
their respective day, night, or off state.

## Atlas inventory

| Sprite | Sheet | Native size | Anchor | Draw layer | Tile axis | Animation |
| --- | --- | --- | --- | --- | --- | --- |
| `skyline_day` | skyline_day.png | 576 × 88 | (288, 87) | under-cat | x | — |
| `skyline_day_side` | skyline_day.png | 144 × 88 | (72, 87) | under-cat | x | — |
| `skyline_night` | skyline_night.png | 576 × 88 | (288, 87) | under-cat | x | — |
| `skyline_night_side` | skyline_night.png | 144 × 88 | (72, 87) | under-cat | x | — |
| `glass_panel_day` | curtain_wall.png | 96 × 76 | (48, 74) | under-cat | — | — |
| `glass_mullion` | curtain_wall.png | 12 × 76 | (6, 74) | under-cat | — | — |
| `glass_corner` | curtain_wall.png | 24 × 72 | (12, 70) | under-cat | — | — |
| `glass_sill` | curtain_wall.png | 96 × 16 | (48, 14) | under-cat | — | — |
| `glass_top_rail` | curtain_wall.png | 96 × 12 | (48, 10) | under-cat | — | — |
| `glass_panel_night` | curtain_wall.png | 96 × 76 | (48, 74) | under-cat | — | — |
| `elevator_door` | elevator.png | 72 × 72 | (36, 70) | under-cat | — | 4 at 8 fps |
| `elevator_indicator_day` | elevator.png | 28 × 20 | (14, 18) | under-cat | — | — |
| `elevator_indicator_night` | elevator.png | 28 × 20 | (14, 18) | under-cat | — | — |
| `elevator_lobby_sign` | elevator.png | 20 × 26 | (10, 24) | under-cat | — | — |
| `polished_concrete` | highrise_floors.png | 32 × 32 | (16, 31) | floor | xy | — |
| `light_oak` | highrise_floors.png | 32 × 32 | (16, 31) | floor | xy | — |
| `woven_carpet` | highrise_floors.png | 32 × 32 | (16, 31) | floor | xy | — |
| `wall_cap_horizontal` | highrise_floors.png | 64 × 16 | (32, 14) | under-cat | — | — |
| `wall_cap_vertical` | highrise_floors.png | 12 × 48 | (6, 46) | under-cat | — | — |
| `wall_cap_corner` | highrise_floors.png | 16 × 16 | (8, 14) | under-cat | — | — |
| `hot_desk_night` | night_desk.png | 52 × 44 | (26, 41) | under-cat | — | — |
| `boss_desk_night` | night_desk.png | 72 × 58 | (36, 56) | under-cat | — | — |
| `task_chair` | night_desk.png | 28 × 34 | (14, 32) | under-cat | — | — |
| `task_lamp_night` | night_desk.png | 24 × 28 | (12, 26) | under-cat | — | — |
| `hot_desk_day` | night_desk.png | 52 × 44 | (26, 41) | under-cat | — | — |
| `boss_desk_day` | night_desk.png | 72 × 58 | (36, 56) | under-cat | — | — |
| `desk_light_amber` | night_desk.png | 72 × 40 | (36, 20) | emissive | — | — |
| `desk_light_cyan` | night_desk.png | 72 × 40 | (36, 20) | emissive | — | — |
| `hot_desk_off` | night_desk.png | 52 × 44 | (26, 41) | under-cat | — | — |
| `reading_table_unlit` | work_furniture.png | 64 × 38 | (32, 36) | under-cat | — | — |
| `qa_bench_unlit` | work_furniture.png | 80 × 42 | (40, 40) | under-cat | — | — |
| `monitor_pool` | work_furniture.png | 47 × 31 | (23, 15) | emissive | — | — |
| `atrium_planter` | atrium.png | 92 × 110 | (46, 108) | under-cat | — | — |
| `atrium_bench` | atrium.png | 56 × 30 | (28, 28) | under-cat | — | — |
| `atrium_plant_teal` | atrium.png | 38 × 52 | (19, 50) | under-cat | — | — |
| `atrium_plant_bronze` | atrium.png | 36 × 58 | (18, 56) | under-cat | — | — |
| `ceiling_downlight` | atrium.png | 22 × 16 | (11, 14) | under-cat | — | — |
| `downlight_halo` | atrium.png | 76 × 48 | (38, 24) | emissive | — | — |
| `atrium_planter_empty` | atrium.png | 128 × 128 | (64, 126) | under-cat | — | — |
| `angpao_statue_day` | atrium.png | 128 × 128 | (64, 126) | under-cat | — | — |
| `angpao_statue_night` | atrium.png | 128 × 128 | (64, 126) | under-cat | — | — |
| `statue_uplight_pool` | atrium.png | 45 × 29 | (22, 14) | emissive | — | — |
| `pendant_off` | room_lights.png | 26 × 25 | (13, 23) | under-cat | — | — |
| `pendant_on` | room_lights.png | 26 × 25 | (13, 23) | under-cat | — | — |
| `pendant_pool` | room_lights.png | 105 × 61 | (52, 30) | emissive | — | — |
| `ceiling_downlight_off` | room_lights.png | 22 × 16 | (11, 14) | under-cat | — | — |
| `ceiling_downlight_on` | room_lights.png | 22 × 16 | (11, 14) | under-cat | — | — |
| `ceiling_downlight_pool` | room_lights.png | 115 × 69 | (57, 34) | emissive | — | — |
| `desk_lamp_off` | room_lights.png | 17 × 22 | (8, 20) | under-cat | — | — |
| `desk_lamp_on` | room_lights.png | 17 × 22 | (8, 20) | under-cat | — | — |
| `desk_lamp_pool` | room_lights.png | 59 × 39 | (29, 19) | emissive | — | — |
| `boss_lamp_off` | room_lights.png | 22 × 28 | (11, 26) | under-cat | — | — |
| `boss_lamp_on` | room_lights.png | 22 × 28 | (11, 26) | under-cat | — | — |
| `boss_lamp_pool` | room_lights.png | 71 × 45 | (35, 22) | emissive | — | — |
| `floor_lamp_off` | room_lights.png | 23 × 39 | (11, 37) | under-cat | — | — |
| `floor_lamp_on` | room_lights.png | 23 × 39 | (11, 37) | under-cat | — | — |
| `floor_lamp_pool` | room_lights.png | 93 × 59 | (46, 29) | emissive | — | — |
| `bankers_lamp_off` | room_lights.png | 24 × 18 | (12, 16) | under-cat | — | — |
| `bankers_lamp_on` | room_lights.png | 24 × 18 | (12, 16) | under-cat | — | — |
| `bankers_lamp_pool` | room_lights.png | 69 × 45 | (34, 22) | emissive | — | — |
| `lab_bench_light_off` | room_lights.png | 31 × 19 | (15, 17) | under-cat | — | — |
| `lab_bench_light_on` | room_lights.png | 31 × 19 | (15, 17) | under-cat | — | — |
| `lab_bench_light_pool` | room_lights.png | 93 × 47 | (46, 23) | emissive | — | — |
| `easel_spotlight_off` | room_lights.png | 23 × 24 | (11, 22) | under-cat | — | — |
| `easel_spotlight_on` | room_lights.png | 23 × 24 | (11, 22) | under-cat | — | — |
| `easel_spotlight_pool` | room_lights.png | 75 × 53 | (37, 26) | emissive | — | — |
| `mezz_walnut_day` | mezzanine_floors.png | 64 × 32 | (0, 0) | floor | xy | — |
| `mezz_walnut_night` | mezzanine_floors.png | 64 × 32 | (0, 0) | floor | xy | — |
| `mezz_carpet_day` | mezzanine_floors.png | 64 × 32 | (0, 0) | floor | xy | — |
| `mezz_carpet_night` | mezzanine_floors.png | 64 × 32 | (0, 0) | floor | xy | — |
| `mezz_marble_day` | mezzanine_floors.png | 64 × 32 | (0, 0) | floor | xy | — |
| `mezz_marble_night` | mezzanine_floors.png | 64 × 32 | (0, 0) | floor | xy | — |
| `marble_inlay_straight_day` | mezzanine_floors.png | 64 × 7 | (0, 0) | floor | x | — |
| `marble_inlay_straight_night` | mezzanine_floors.png | 64 × 7 | (0, 0) | floor | x | — |
| `marble_inlay_vertical_day` | mezzanine_floors.png | 7 × 32 | (0, 0) | floor | y | — |
| `marble_inlay_vertical_night` | mezzanine_floors.png | 7 × 32 | (0, 0) | floor | y | — |
| `marble_inlay_corner_day` | mezzanine_floors.png | 23 × 23 | (0, 0) | floor | — | — |
| `marble_inlay_corner_night` | mezzanine_floors.png | 23 × 23 | (0, 0) | floor | — | — |
| `marble_inlay_curve_day` | mezzanine_floors.png | 41 × 27 | (0, 0) | floor | — | — |
| `marble_inlay_curve_night` | mezzanine_floors.png | 41 × 27 | (0, 0) | floor | — | — |
| `mezz_landing_return_day` | mezzanine_floors.png | 53 × 21 | (0, 0) | floor | — | — |
| `mezz_landing_return_night` | mezzanine_floors.png | 53 × 21 | (0, 0) | floor | — | — |
| `slab_edge_day` | mezzanine_structure.png | 64 × 13 | (0, 0) | under-cat | x | — |
| `slab_corner_day` | mezzanine_structure.png | 27 × 29 | (0, 0) | under-cat | — | — |
| `slab_turn_day` | mezzanine_structure.png | 53 × 33 | (0, 0) | under-cat | — | — |
| `balustrade_run_day` | mezzanine_structure.png | 32 × 23 | (0, 0) | over-cat | x | — |
| `balustrade_corner_day` | mezzanine_structure.png | 27 × 39 | (0, 0) | over-cat | — | — |
| `balustrade_turn_day` | mezzanine_structure.png | 53 × 44 | (0, 0) | over-cat | — | — |
| `balustrade_foreground_day` | mezzanine_structure.png | 32 × 37 | (0, 0) | over-cat | x | — |
| `balustrade_post_day` | mezzanine_structure.png | 7 × 23 | (0, 0) | over-cat | — | — |
| `balustrade_end_day` | mezzanine_structure.png | 7 × 23 | (0, 0) | over-cat | — | — |
| `structural_column_day` | mezzanine_structure.png | 17 × 178 | (0, 0) | under-cat | — | — |
| `room_post_day` | mezzanine_structure.png | 17 × 75 | (0, 0) | under-cat | — | — |
| `window_pane_day` | mezzanine_structure.png | 78 × 73 | (0, 0) | under-cat | x | — |
| `window_mullion_day` | mezzanine_structure.png | 9 × 75 | (0, 0) | under-cat | y | — |
| `window_transom_day` | mezzanine_structure.png | 64 × 9 | (0, 0) | under-cat | x | — |
| `side_glass_left_day` | mezzanine_structure.png | 76 × 420 | (0, 0) | over-cat | — | — |
| `side_glass_right_day` | mezzanine_structure.png | 76 × 420 | (0, 0) | over-cat | — | — |
| `wall_walnut_day` | mezzanine_structure.png | 96 × 60 | (0, 0) | under-cat | x | — |
| `wall_stone_day` | mezzanine_structure.png | 96 × 60 | (0, 0) | under-cat | x | — |
| `wall_slate_day` | mezzanine_structure.png | 96 × 60 | (0, 0) | under-cat | x | — |
| `slab_edge_night` | mezzanine_structure.png | 64 × 13 | (0, 0) | under-cat | x | — |
| `slab_corner_night` | mezzanine_structure.png | 27 × 29 | (0, 0) | under-cat | — | — |
| `slab_turn_night` | mezzanine_structure.png | 53 × 33 | (0, 0) | under-cat | — | — |
| `balustrade_run_night` | mezzanine_structure.png | 32 × 23 | (0, 0) | over-cat | x | — |
| `balustrade_corner_night` | mezzanine_structure.png | 27 × 39 | (0, 0) | over-cat | — | — |
| `balustrade_turn_night` | mezzanine_structure.png | 53 × 44 | (0, 0) | over-cat | — | — |
| `balustrade_foreground_night` | mezzanine_structure.png | 32 × 37 | (0, 0) | over-cat | x | — |
| `balustrade_post_night` | mezzanine_structure.png | 7 × 23 | (0, 0) | over-cat | — | — |
| `balustrade_end_night` | mezzanine_structure.png | 7 × 23 | (0, 0) | over-cat | — | — |
| `structural_column_night` | mezzanine_structure.png | 17 × 178 | (0, 0) | under-cat | — | — |
| `room_post_night` | mezzanine_structure.png | 17 × 75 | (0, 0) | under-cat | — | — |
| `window_pane_night` | mezzanine_structure.png | 78 × 73 | (0, 0) | under-cat | x | — |
| `window_mullion_night` | mezzanine_structure.png | 9 × 75 | (0, 0) | under-cat | y | — |
| `window_transom_night` | mezzanine_structure.png | 64 × 9 | (0, 0) | under-cat | x | — |
| `side_glass_left_night` | mezzanine_structure.png | 76 × 420 | (0, 0) | over-cat | — | — |
| `side_glass_right_night` | mezzanine_structure.png | 76 × 420 | (0, 0) | over-cat | — | — |
| `wall_walnut_night` | mezzanine_structure.png | 96 × 60 | (0, 0) | under-cat | x | — |
| `wall_stone_night` | mezzanine_structure.png | 96 × 60 | (0, 0) | under-cat | x | — |
| `wall_slate_night` | mezzanine_structure.png | 96 × 60 | (0, 0) | under-cat | x | — |
| `slab_soffit` | mezzanine_structure.png | 64 × 23 | (0, 0) | under-cat | x | — |
| `stair_base_day` | mezzanine_circulation.png | 128 × 139 | (0, 0) | under-cat | — | — |
| `stair_rail_front_day` | mezzanine_circulation.png | 128 × 139 | (0, 0) | over-cat | — | — |
| `stair_base_night` | mezzanine_circulation.png | 128 × 139 | (0, 0) | under-cat | — | — |
| `stair_rail_front_night` | mezzanine_circulation.png | 128 × 139 | (0, 0) | over-cat | — | — |
| `elevator_core_back_day` | mezzanine_circulation.png | 78 × 246 | (0, 0) | under-cat | — | — |
| `elevator_core_front_day` | mezzanine_circulation.png | 78 × 246 | (0, 0) | over-cat | — | — |
| `elevator_door_lower_day` | mezzanine_circulation.png | 56 × 65 | (0, 0) | over-cat | — | 4 at 8 fps |
| `elevator_door_upper_day` | mezzanine_circulation.png | 56 × 65 | (0, 0) | over-cat | — | 4 at 8 fps |
| `elevator_core_back_night` | mezzanine_circulation.png | 78 × 246 | (0, 0) | under-cat | — | — |
| `elevator_core_front_night` | mezzanine_circulation.png | 78 × 246 | (0, 0) | over-cat | — | — |
| `elevator_door_lower_night` | mezzanine_circulation.png | 56 × 65 | (0, 0) | over-cat | — | 4 at 8 fps |
| `elevator_door_upper_night` | mezzanine_circulation.png | 56 × 65 | (0, 0) | over-cat | — | 4 at 8 fps |
| `elevator_cab_day` | mezzanine_circulation.png | 49 × 65 | (25, 61) | under-cat | — | — |
| `elevator_cab_glass_day` | mezzanine_circulation.png | 49 × 65 | (0, 0) | over-cat | — | — |
| `elevator_indicator_floor1_day` | mezzanine_circulation.png | 20 × 10 | (0, 0) | under-cat | — | — |
| `elevator_indicator_floor2_day` | mezzanine_circulation.png | 20 × 10 | (0, 0) | under-cat | — | — |
| `elevator_cab_night` | mezzanine_circulation.png | 49 × 65 | (25, 61) | under-cat | — | — |
| `elevator_cab_glass_night` | mezzanine_circulation.png | 49 × 65 | (0, 0) | over-cat | — | — |
| `elevator_indicator_floor1_night` | mezzanine_circulation.png | 20 × 10 | (0, 0) | under-cat | — | — |
| `elevator_indicator_floor2_night` | mezzanine_circulation.png | 20 × 10 | (0, 0) | under-cat | — | — |
| `elevator_cab_off` | mezzanine_circulation.png | 49 × 65 | (25, 61) | under-cat | — | — |
| `elevator_indicator_floor1_off` | mezzanine_circulation.png | 20 × 10 | (0, 0) | under-cat | — | — |
| `elevator_indicator_floor2_off` | mezzanine_circulation.png | 20 × 10 | (0, 0) | under-cat | — | — |
| `slab_cove_on` | mezzanine_lighting.png | 64 × 7 | (0, 0) | under-cat | — | — |
| `slab_cove_off` | mezzanine_lighting.png | 64 × 7 | (0, 0) | under-cat | x | — |
| `slab_cove_turn_on` | mezzanine_lighting.png | 53 × 27 | (0, 0) | under-cat | — | — |
| `slab_cove_turn_off` | mezzanine_lighting.png | 53 × 27 | (0, 0) | under-cat | — | — |
| `slab_cove_pool` | mezzanine_lighting.png | 63 × 19 | (31, 9) | emissive | — | — |
| `chandelier_large_pool` | mezzanine_lighting.png | 151 × 89 | (75, 44) | emissive | — | — |
| `chandelier_small_pool` | mezzanine_lighting.png | 91 × 69 | (45, 34) | emissive | — | — |
| `atrium_sconce_pool` | mezzanine_lighting.png | 49 × 61 | (24, 30) | emissive | — | — |
| `window_bounce_pool` | mezzanine_lighting.png | 151 × 43 | (75, 21) | emissive | — | — |
| `atrium_reflection_pool` | mezzanine_lighting.png | 25 × 87 | (12, 43) | emissive | — | — |
| `chandelier_large_day` | mezzanine_lighting.png | 65 × 53 | (0, 0) | under-cat | — | — |
| `chandelier_small_day` | mezzanine_lighting.png | 41 × 37 | (0, 0) | under-cat | — | — |
| `atrium_sconce_day` | mezzanine_lighting.png | 13 × 26 | (0, 0) | under-cat | — | — |
| `chandelier_large_night` | mezzanine_lighting.png | 65 × 53 | (0, 0) | under-cat | — | — |
| `chandelier_small_night` | mezzanine_lighting.png | 41 × 37 | (0, 0) | under-cat | — | — |
| `atrium_sconce_night` | mezzanine_lighting.png | 13 × 26 | (0, 0) | under-cat | — | — |
| `chandelier_large_off` | mezzanine_lighting.png | 65 × 53 | (0, 0) | under-cat | — | — |
| `chandelier_small_off` | mezzanine_lighting.png | 41 × 37 | (0, 0) | under-cat | — | — |
| `atrium_sconce_off` | mezzanine_lighting.png | 13 × 26 | (0, 0) | under-cat | — | — |
| `furniture_shadow` | mezzanine_dressing.png | 59 × 21 | (0, 0) | under-cat | — | — |
| `statue_shadow` | mezzanine_dressing.png | 137 × 37 | (0, 0) | under-cat | — | — |
| `flower_planter_day` | mezzanine_dressing.png | 58 × 32 | (0, 0) | under-cat | — | — |
| `flower_planter_night` | mezzanine_dressing.png | 58 × 32 | (0, 0) | under-cat | — | — |
| `green_wall_panel_day` | mezzanine_dressing.png | 48 × 56 | (24, 55) | under-cat | — | — |
| `green_wall_panel_night` | mezzanine_dressing.png | 48 × 56 | (24, 55) | under-cat | — | — |
| `flower_border_box_day` | mezzanine_dressing.png | 59 × 19 | (0, 0) | under-cat | — | — |
| `flower_border_box_night` | mezzanine_dressing.png | 59 × 19 | (0, 0) | under-cat | — | — |
| `entrance_portal_day` | mezzanine_dressing.png | 85 × 70 | (0, 0) | over-cat | — | — |
| `entrance_portal_night` | mezzanine_dressing.png | 85 × 70 | (0, 0) | over-cat | — | — |
| `entrance_portal_off` | mezzanine_dressing.png | 85 × 70 | (0, 0) | over-cat | — | — |
| `boss_bookshelf` | mezzanine_furniture.png | 34 × 48 | (0, 0) | under-cat | — | — |
| `boss_chair` | mezzanine_furniture.png | 26 × 32 | (0, 0) | under-cat | — | — |
| `boss_cat_picture` | mezzanine_furniture.png | 24 × 22 | (0, 0) | under-cat | — | — |
| `boss_plant` | mezzanine_furniture.png | 24 × 30 | (0, 0) | under-cat | — | — |
| `bed_blue` | mezzanine_furniture.png | 32 × 32 | (0, 0) | under-cat | — | — |
| `bed_red` | mezzanine_furniture.png | 32 × 32 | (0, 0) | under-cat | — | — |
| `bed_green` | mezzanine_furniture.png | 32 × 32 | (0, 0) | under-cat | — | — |
| `bed_purple` | mezzanine_furniture.png | 32 × 32 | (0, 0) | under-cat | — | — |
| `basket_padded` | mezzanine_furniture.png | 32 × 32 | (0, 0) | under-cat | — | — |
| `library_bookshelf` | mezzanine_furniture.png | 54 × 50 | (0, 0) | under-cat | — | — |
| `library_ladder` | mezzanine_furniture.png | 19 × 45 | (0, 0) | under-cat | — | — |
| `library_globe` | mezzanine_furniture.png | 26 × 31 | (0, 0) | under-cat | — | — |
| `whiteboard_diagram` | mezzanine_furniture.png | 50 × 27 | (0, 0) | under-cat | — | — |
| `server_rack` | mezzanine_furniture.png | 24 × 42 | (0, 0) | under-cat | — | — |
| `microscope` | mezzanine_furniture.png | 23 × 27 | (0, 0) | under-cat | — | — |
| `test_tubes` | mezzanine_furniture.png | 24 × 22 | (0, 0) | under-cat | — | — |
| `studio_stool` | mezzanine_furniture.png | 24 × 24 | (0, 0) | under-cat | — | — |
| `easel_painting` | mezzanine_furniture.png | 36 × 48 | (0, 0) | under-cat | — | — |
| `drafting_table` | mezzanine_furniture.png | 46 × 40 | (0, 0) | under-cat | — | — |
| `leaning_canvases` | mezzanine_furniture.png | 35 × 36 | (0, 0) | under-cat | — | — |
| `wall_swatch_chart` | mezzanine_furniture.png | 42 × 32 | (0, 0) | under-cat | — | — |
| `indigo_rug` | mezzanine_furniture.png | 72 × 54 | (0, 0) | under-cat | — | — |
| `indigo_sofa` | mezzanine_furniture.png | 72 × 40 | (0, 0) | under-cat | — | — |
| `lounge_wall_art` | mezzanine_furniture.png | 25 × 22 | (0, 0) | under-cat | — | — |
| `side_city_left_day` | mezzanine_city_sides.png | 76 × 432 | (0, 0) | under-cat | — | — |
| `side_city_right_day` | mezzanine_city_sides.png | 76 × 432 | (0, 0) | under-cat | — | — |
| `side_city_left_night` | mezzanine_city_sides.png | 76 × 432 | (0, 0) | under-cat | — | — |
| `side_city_right_night` | mezzanine_city_sides.png | 76 × 432 | (0, 0) | under-cat | — | — |
| `city_sky_day` | city_day_sky.png | 576 × 88 | (288, 87) | sky | x | — |
| `city_clouds_day` | city_day_sky.png | 576 × 88 | (288, 87) | sky | x | — |
| `city_birds_day` | city_day_sky.png | 576 × 88 | (288, 87) | sky | — | 8 at 1 fps |
| `city_foreground_day` | city_day_sky.png | 576 × 88 | (288, 87) | city_overlay | x | — |
| `city_cars_day` | city_day_overlays.png | 576 × 88 | (288, 87) | city_overlay | — | 24 at 6 fps |
| `city_ferry_day` | city_day_overlays.png | 576 × 88 | (288, 87) | city_overlay | — | 24 at 3 fps |
| `city_train_day` | city_day_overlays.png | 576 × 88 | (288, 87) | city_overlay | — | 8 at 2 fps |
| `city_glints_day` | city_day_overlays.png | 576 × 88 | (288, 87) | city_overlay | — | 8 at 2 fps |
| `city_sky_night` | city_night_sky.png | 576 × 88 | (288, 87) | sky | x | — |
| `city_clouds_night` | city_night_sky.png | 576 × 88 | (288, 87) | sky | x | — |
| `city_moon_night` | city_night_sky.png | 576 × 88 | (288, 87) | sky | — | — |
| `city_stars_night` | city_night_sky.png | 576 × 88 | (288, 87) | sky | — | 16 at 2 fps |
| `city_aircraft_night` | city_night_sky.png | 576 × 88 | (288, 87) | sky | — | 32 at 4 fps |
| `city_foreground_night` | city_night_sky.png | 576 × 88 | (288, 87) | city_overlay | x | — |
| `city_windows_night` | city_night_overlays.png | 576 × 88 | (288, 87) | city_overlay | — | 8 at 1 fps |
| `city_neon_night` | city_night_overlays.png | 576 × 88 | (288, 87) | city_overlay | — | 8 at 2 fps |
| `city_beacons_night` | city_night_overlays.png | 576 × 88 | (288, 87) | city_overlay | — | 8 at 4 fps |
| `city_trails_night` | city_night_overlays.png | 576 × 88 | (288, 87) | city_overlay | — | 24 at 6 fps |
| `city_reflections_night` | city_night_overlays.png | 576 × 88 | (288, 87) | city_overlay | — | 16 at 4 fps |
| `city_sky_day_side` | city_side.png | 144 × 88 | (72, 87) | sky | x | — |
| `city_clouds_day_side` | city_side.png | 144 × 88 | (72, 87) | sky | x | — |
| `city_birds_day_side` | city_side.png | 144 × 88 | (72, 87) | sky | — | 8 at 1 fps |
| `city_foreground_day_side` | city_side.png | 144 × 88 | (72, 87) | city_overlay | x | — |
| `city_glints_day_side` | city_side.png | 144 × 88 | (72, 87) | city_overlay | — | 8 at 2 fps |
| `city_sky_night_side` | city_side.png | 144 × 88 | (72, 87) | sky | x | — |
| `city_clouds_night_side` | city_side.png | 144 × 88 | (72, 87) | sky | x | — |
| `city_stars_night_side` | city_side.png | 144 × 88 | (72, 87) | sky | — | 16 at 2 fps |
| `city_aircraft_night_side` | city_side.png | 144 × 88 | (72, 87) | sky | — | 32 at 4 fps |
| `city_foreground_night_side` | city_side.png | 144 × 88 | (72, 87) | city_overlay | x | — |
| `city_windows_night_side` | city_side.png | 144 × 88 | (72, 87) | city_overlay | — | 8 at 1 fps |
| `city_neon_night_side` | city_side.png | 144 × 88 | (72, 87) | city_overlay | — | 8 at 2 fps |

## Statue source

The built-in ImageGen tool produced the transparent statue artwork. The builder
uses [the registered master](../statue-source.png) to make both lighting variants.

> Generate a single transparent game sprite based on the central gold cat sculpture in reference B-night (third attached image), for the mezzanine office in the first two references. Isolated, full object with clean alpha, no floor shadow, no room, no extra props, no text. A seated chubby smiling Maine Coon cat, closed crescent eyes and a happy compact smile, large fluffy cheek tufts and sculpted chest ruff, neat suit lapels and long necktie, front paws together, curled tail visible to the right. Every part of the cat and suit is polished GOLD, only gold tones and dark gold relief. Seated on a low beveled octagonal black marble plinth with fine gold veining and gold trim. Straight-on front view with lightly elevated camera showing the plinth top. Match warm, hand-painted pixel-art game assets; clear silhouettes and controlled specular shapes for a final 128 by 128 pixels. Center on canvas, tight silhouette, full ears, full plinth. Broad sculptural planes, warm gold face and rich amber shadows.
