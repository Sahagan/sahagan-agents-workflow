# High-rise art round 2

## Cat audit

Before drawing, I made full contact sheets from the installed v1.8 PNGs for all
11 cats. I reviewed every frame in all 25 baseline rows, including the
left-facing result the renderer gets by mirroring the right-facing art.

| Rows reviewed | Baseline defect | Round-two change |
| --- | --- | --- |
| `walk_down`, `walk_up`, `walk_side` | The lower five pixels shifted as one band, which slid supporting feet and occasionally detached a toe. Switching side poses moved the face, shoulders and tail together. Several short-haired cats faced sideways on the down row. Some back poses read diagonally. | Four paw phases now use alternating contacts, passing and lifting over eight frames. The stance moves one pixel against travel per frame. Each direction uses a fixed head profile with a one-pixel body bob. |
| Mirrored left | A reflection reverses the white mouth corner on Taifoon and Timsum, the cow's marking and Khao Manee’s visible iris. | The explicit left-facing rows preserve the asymmetric markings and Khao Manee’s opposite iris. The gait retains the mirrored timing. |
| `carry_side`, `deliver` | The pale carry prop read inconsistently against the light pool coats. The handoff swapped between a walking cutout and an upright pose and raised columns that intersected the face. | Draw the paper over the coat with a dark edge and a short ink line. Carry it at the front in every direction. Extend and lower the hand on the same profile during the six-frame handoff. |
| `type`, `read` | Typing faced the viewer and squeezed or sheared the entire head around a keyboard baked into the cat. Reading jumped between head sizes and two widely separated page poses. | Type toward the room’s keyboard and monitors with alternating paw taps and a cool edge light. Read with a stationary book spine and a page that crosses it over four beats. |
| `bench_sit`, `idle`, `sit_sofa` | The bench shared an idle head squeeze and had no distinct tail action. | Keep the idle and sofa silhouettes planted for blinks. Give the bench pose a seated body and a swaying tail. |
| `sleep_bed`, `sleep`, `doze_desk` | Whole-image height changes raised the muzzle with the breathing back. The bed pose needed to read inside the round rim. | Animate the back locally, with closed eyes and a stable contact line. Draw the bed's rim in front of the sleeping cat in the furniture review. |
| `paint`, `lab`, `drink`, `perch` | Paint sheared columns around the brush. Lab looked like a crouch without a visible inspection tool. Cup and perch poses bobbed with the whole body. | Pivot the paintbrush in the paw. Keep the lab position fixed and animate a magnifier over a clipboard. Hold the cup and perch contact points. |
| `think`, `talk`, `raise_paw`, `eureka`, `celebrate`, `error` | Swapping front, wave and cheer cutouts changed head size and ear placement mid-gesture. | Keep one registered seated pose per cat and move the paws, mouth and effects independently. |
| `exhausted`, `stretch` | Several unrelated full-body poses flashed during the transition. | Lower the seated upper body toward the planted paws for exhaustion. Extend and ease back from one supported stretch silhouette. |
| Pool coat checks | Recolored toe and dark-leg bands exposed cut edges most clearly on tuxedo, cow and Siamese. Warm props sometimes merged with orange and cream coats. | Rebuild paw colors from the cast palette, including white socks and seal points. Separate the paper, book and clipboard edge from the coat. Retain tabby markings, cow patches and the Maine Coon’s tufted silhouette. |

At review scale, the walking clip moves each root one native pixel per beat and
returns to the start of the track after one cycle. All action materials render
at the original 32 x 32 px with anchor (16, 30). The four source atlases were
already in the checkout. The archive was left intact.

## Cat manifest handoff

| Physical row | Name | Use |
| --- | --- | --- |
| 8 | `carry_report_side` | Right-facing paper delivery. The public alias `carry_side` resolves to this same row. |
| 25 | `walk_left` | Native left profile. Draw with horizontal flipping disabled. |
| 26 | `carry_report_down` | Front-facing paper delivery. |
| 27 | `carry_report_up` | Back-facing paper delivery. The page peeks out ahead of the shoulders. |
| 28 | `carry_report_left` | Native left-facing paper delivery. Draw with horizontal flipping disabled. |

There are 29 physical rows and 30 animation names per cat. All other legacy row
numbers and names retain their slots. The sheets are 256 x 928. Walk, carry,
`type`, `bench_sit`, `sleep_bed`, `read`, `paint` and `lab` have eight frames.
`sleep`, `doze_desk` and `drink` also have eight. `raise_paw` and `error` use four,
and `deliver` and `eureka` use six. The existing interaction descriptors still
describe the installed furniture. `WORK-POSES.png` uses separate high-rise review
placements from `review_highrise.py`.

## Room lighting and statue

Use `<fixture>_off` or `<fixture>_on` at the same anchor. In the on state, place
the pool at the fixture anchor plus `poolOffset`. `highrise.json` records these
values and the tint for each sprite. The dimensions below are horizontal and
vertical radii in native pixels. The pools use straight RGBA with zero alpha on
all four edges, for additive blending with the floor or the furniture surface.
The room previews show overlapping pools. The hot desk also has a separate
`monitor_pool`.

| Fixture | Off | On | Pool | Color | Radius |
| --- | --- | --- | --- | --- | --- |
| Pendant | `pendant_off` | `pendant_on` | `pendant_pool` | Warm amber | 52 x 30 |
| Ceiling downlight | `ceiling_downlight_off` | `ceiling_downlight_on` | `ceiling_downlight_pool` | Neutral white | 57 x 34 |
| Desk lamp | `desk_lamp_off` | `desk_lamp_on` | `desk_lamp_pool` | Warm amber | 29 x 19 |
| Boss lamp | `boss_lamp_off` | `boss_lamp_on` | `boss_lamp_pool` | Warm amber | 35 x 22 |
| Floor lamp | `floor_lamp_off` | `floor_lamp_on` | `floor_lamp_pool` | Warm amber | 46 x 29 |
| Banker's lamp | `bankers_lamp_off` | `bankers_lamp_on` | `bankers_lamp_pool` | Neutral white | 34 x 22 |
| Lab bench light | `lab_bench_light_off` | `lab_bench_light_on` | `lab_bench_light_pool` | Cool cyan | 46 x 23 |
| Easel spotlight | `easel_spotlight_off` | `easel_spotlight_on` | `easel_spotlight_pool` | Neutral white | 37 x 26 |

The hot desks and boss desks use lamp-free day and night shells. Use
`reading_table_unlit` and `qa_bench_unlit` to place the separate library and lab
fixtures. The night atlas retains the round-one desk halos and the
`task_lamp_night` crop for existing references.

Layer `angpao_statue_day` or `angpao_statue_night` over `atrium_planter_empty`.
All three have a 128 x 128 tile with shared anchor (64, 126). The night statue
shading includes bronze uplight and a cool rim. The review places
`statue_uplight_pool` at ring-local positions (44, 102) and (84, 102).
The original `atrium_planter` tree composite remains in the atlas for round-one
references. The elevator uses the existing four 72 x 72 opening frames at 8 fps,
played back in reverse to close. Its cabin lighting is part of the door art.

The full and side night skylines use the same pixel coordinates, crops and seam
treatment as the day city. The night pass grades the day layer and adds windows,
neon, traffic, the moon and river highlights in place. The panel for each time of
day uses the same glazing alpha and mullion silhouette.

## Review and runtime

The round-two atlas and room compositions are under `world/v19/`. The runtime
cat sheets are under `web/assets/sprites/`. The room switches, elevator triggers,
directional row selection and high-rise furniture anchors are runtime integration
items. The all-off scene shows the room fixture switch state at night.

`node --test test/r20-art.test.mjs` checks all 29 physical rows, the
`carry_side` alias, the eight-frame loops and the unchanged frame/anchor
contract, followed by the existing world, draw order, motion, UI and packaging
checks.
