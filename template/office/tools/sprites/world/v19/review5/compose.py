#!/usr/bin/env python3
"""Build the size previews, comparison, and numbered seating board."""

import sys
from dataclasses import dataclass
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont

sys.dont_write_bytecode = True
OUTPUT = Path(__file__).resolve().parent
ATLAS = OUTPUT.parent
sys.path.insert(0, str(ATLAS.parent))

import review_mezzanine as approved
from build_highrise import add_light, tint
from mezzanine_art import CAB_STOPS, GREEN_WALL_PANEL_ANCHOR, SHAFT_ORIGIN, STAIR_ORIGIN, STAIR_PATH


@dataclass(frozen=True)
class Layout:
    width: int
    height: int
    offices: int
    stair: int
    left_wing: int
    right_wing: int
    center: int
    hot_rows: tuple[int, ...]
    hot_desks: tuple[int, ...]
    lab_benches: tuple[int, ...]
    easels: tuple[int, ...]
    drafting: tuple[int, ...]
    supplies: tuple[int, ...]
    canvases: tuple[int, ...]
    shelves: tuple[int, ...]
    library_tables: tuple[int, ...]
    lounge_center: int
    lounge_offsets: tuple[int, ...]
    planter_offset: int
    planter_rows: tuple[int, int]
    planter_size: tuple[int, int]
    bench_offsets: tuple[int, ...]
    bench_y: int

    @property
    def lower(self):
        return self.height - 432

    @property
    def shaft(self):
        return self.width - 122


SMALL = Layout(
    width=724, height=432, offices=2, stair=393, left_wing=223, right_wing=490, center=338,
    hot_rows=(236,), hot_desks=(50, 107, 164), lab_benches=(85,),
    easels=(515,), drafting=(553,), supplies=(494,), canvases=(574,),
    shelves=(495, 549), library_tables=(519,), lounge_center=584, lounge_offsets=(70,),
    planter_offset=72, planter_rows=(272, 298), planter_size=(36, 20),
    bench_offsets=(78,), bench_y=337,
)
MEDIUM = Layout(
    width=912, height=432, offices=4, stair=530, left_wing=250, right_wing=643, center=448,
    hot_rows=(218, 258), hot_desks=(52, 111, 170), lab_benches=(53, 148),
    easels=(668,), drafting=(723,), supplies=(655,), canvases=(764,),
    shelves=(650, 704, 758), library_tables=(702,), lounge_center=768, lounge_offsets=(65, 105),
    planter_offset=82, planter_rows=(272, 300), planter_size=(46, 25),
    bench_offsets=(88,), bench_y=344,
)
LARGE = Layout(
    width=1312, height=472, offices=6, stair=808, left_wing=367, right_wing=925, center=645,
    hot_rows=(215, 254, 293), hot_desks=(52, 111, 170, 229, 288),
    lab_benches=(53, 152, 251), easels=(946, 1038, 1130), drafting=(985, 1077),
    supplies=(947, 1138), canvases=(992, 1094), shelves=(925, 979, 1033, 1087, 1141),
    library_tables=(944, 1035, 1126), lounge_center=1096, lounge_offsets=(68, 110, 152),
    planter_offset=92, planter_rows=(272, 316), planter_size=(54, 30),
    bench_offsets=(96, 183), bench_y=364,
)
LAYOUTS = {"S": SMALL, "M": MEDIUM, "L": LARGE}

ROOMS = {
    "Offices": "#f6ba82",
    "Library": "#e4d185",
    "Hot desks": "#a9d6ff",
    "QA lab": "#a2e5cd",
    "Art studio": "#f4a8cb",
    "Lounge": "#d8bfff",
    "Atrium": "#f6e3b9",
}
WORK_ROOMS = ("Offices", "Library", "Hot desks", "QA lab", "Art studio")
OCCUPANTS = {
    "S": {
        "office": {0: "angpao"}, "library": {0: "pool-siamese"}, "hot": {1: "taifoon"},
        "lab": {0: "phayu"}, "paint": {0: "timsum"}, "draft": {0: "bonus"},
        "bed": {2: "pool-orange"},
    },
    "M": {
        "office": {0: "angpao", 2: "pool-orange"}, "library": {0: "pool-siamese"},
        "hot": {1: "taifoon", 3: "pool-mainecoon", 5: "pool-cow"},
        "lab": {1: "phayu", 2: "pool-khaomanee"}, "paint": {0: "timsum"},
        "draft": {0: "bonus"}, "sofa": {1: "pool-tuxedo"},
    },
    "L": {
        "office": {0: "angpao", 2: "timsum", 5: "phayu"},
        "library": {0: "pool-siamese", 2: "pool-tuxedo"},
        "hot": {1: "taifoon", 4: "pool-cow", 5: "pool-khaomanee", 8: "pool-mainecoon", 12: "pool-tuxedo"},
        "lab": {0: "pool-khaomanee", 3: "bonus", 5: "pool-orange"},
        "paint": {0: "pool-cow", 1: "timsum", 2: "bonus"},
        "draft": {0: "phayu", 1: "taifoon"}, "bed": {1: "pool-siamese", 9: "pool-orange"},
        "sofa": {0: "pool-mainecoon"},
    },
}
POSES = {
    "office": ("read", 2), "office_bed": ("sleep_bed", 2), "library": ("read", 4),
    "hot": ("type", 2), "lab": ("lab", 3), "paint": ("paint", 2), "draft": ("read", 3),
    "bed": ("sleep_bed", 2), "sofa": ("sit_sofa", 2), "atrium": ("bench_sit", 3),
}


@dataclass(frozen=True)
class Seat:
    room: str
    kind: str
    index: int
    point: tuple[int, int]
    cat: str | None


class ReviewPlate(approved.Plate):
    def __init__(self, size, art, night):
        layout = LAYOUTS[size]
        super().__init__((layout.width, layout.height), art, tint, add_light, night)
        self.occupants = OCCUPANTS[size]
        self.seats = []

    def seat(self, room, kind, index, x, y):
        name = self.occupants.get(kind, {}).get(index)
        self.seats.append(Seat(room, kind, index, (x, y), name))
        if name is not None:
            self.cat(name, x, y, *POSES[kind])


def city(plate, layout):
    width, height = layout.width, layout.height
    mode = plate.mode
    plate.tile(f"skyline_{mode}", (0, 0, width, 88))
    for x, side in ((0, "left"), (width - 76, "right")):
        plate.tile(f"wall_slate_{mode}", (x, 88, x + 76, height))
        plate.sprite(f"skyline_{mode}_side", x, 0, size=(76, 132), flip=side == "right")
        plate.day_night(f"side_city_{side}", x, 0, size=(76, height))
    plate.tile(f"window_pane_{mode}", (0, 0, width, 75))
    for x in range(13, width, 73):
        plate.day_night("window_mullion", x, 0)
    for y in (11, 61):
        plate.tile(f"window_transom_{mode}", (0, y, width, y + 9))


def inlay(plate, left, right, center, height):
    mode = plate.mode
    top, bottom = 225, height - 54
    for y, flip_y in ((top, False), (bottom - 7, True)):
        plate.tile(f"marble_inlay_straight_{mode}", (left + 23, y, right - 23, y + 7))
        plate.day_night("marble_inlay_corner", left, y - 16 if flip_y else y,
                        flip=True, flip_y=flip_y)
        plate.day_night("marble_inlay_corner", right - 23, y - 16 if flip_y else y,
                        flip_y=flip_y)
    for x, flip in ((left - 2, True), (right - 5, False)):
        plate.tile(f"marble_inlay_vertical_{mode}", (x, top + 23, x + 7, bottom - 23), flip=flip)
    plate.day_night("marble_inlay_curve", center - 112, bottom - 14)
    plate.day_night("marble_inlay_curve", center + 86, bottom - 14, flip=True)


def architecture(plate, layout):
    mode = plate.mode
    left, right, end = layout.left_wing, layout.right_wing, layout.width - 51
    lower, front = layout.lower, layout.height - 35
    turn = layout.stair + 83
    rail_sections = ((68, 128, layout.stair + 18), (turn + 53, 148, layout.shaft - 1))
    office_origins = range(76, 76 + 139 * layout.offices, 139)

    plate.tile(f"mezz_marble_{mode}", (25, 151, end + 25, layout.height))
    plate.tile(f"wall_stone_{mode}", (left - 6, 151, right + 13, 224))
    plate.tile(f"wall_walnut_{mode}", (54, 151, left, 199))
    for top, bottom in ((191, 299 + lower), (302 + lower, front)):
        plate.tile(f"mezz_carpet_{mode}", (34, top, left, bottom))
        plate.tile(f"wall_slate_{mode}", (34, top, left, top + 42))
    for top, bottom in ((184, 302 + lower), (297 + lower, front)):
        plate.tile(f"mezz_walnut_{mode}", (right, top, end + 25, bottom))
        plate.tile(f"wall_walnut_{mode}", (right, top, end + 25, top + 44))
    plate.tile(f"mezz_walnut_{mode}", (68, 59, end, 151))
    plate.tile(f"mezz_walnut_{mode}", (turn + 35, 133, end, 170))
    plate.tile(f"wall_walnut_{mode}", (68, 59, end, 114))
    for x in office_origins:
        plate.tile(f"mezz_carpet_{mode}", (x + 6, 105, x + 125, 127))
    plate.tile(f"mezz_marble_{mode}", (68, 126, layout.stair + 19, 150))
    plate.tile(f"mezz_marble_{mode}", (turn + 53, 147, end, 170))
    plate.day_night("mezz_landing_return", turn, 149)
    inlay(plate, left + 13, right - 8, layout.center, layout.height)

    for x, rail_y, stop in rail_sections:
        y = rail_y + 21
        stop = end if rail_y == 148 else stop + 2
        plate.tile("slab_soffit", (x + 1, y + 7, stop + 2, y + 30))
        plate.tile(f"slab_edge_{mode}", (x + 1, y, stop, y + 13))
        plate.tile(f"slab_cove_{plate.switch}", (x + 3, y + 13, stop - 2, y + 20))
        for xx in range(x + 21, stop, 41):
            plate.bounce("slab_cove_pool", xx, y + 20, .54)
    plate.day_night("slab_corner", 53, 149)
    plate.day_night("slab_turn", turn, 149)
    plate.sprite(f"slab_cove_turn_{plate.switch}", turn, 162)
    for x, y in ((53, 61), (end + 5, 62)):
        plate.day_night("structural_column", x, y)
    for x in [x + 135 for x in office_origins] + [turn + 20]:
        plate.day_night("room_post", x, 57)
    for x, y, stop in ((34, 190, left), (34, 297 + lower, left),
                       (right, 185, layout.shaft + 5), (right, 296 + lower, end + 24)):
        plate.tile(f"slab_edge_{mode}", (x, y, stop, y + 7))
    for x, y in ((left - 9, 195), (left - 3, 298 + lower),
                 (right - 9, 190), (right - 8, 297 + lower)):
        plate.day_night("room_post", x, y)
    for x in range(left + 37, right, 108):
        plate.bounce("slab_cove_pool", x, 236, .60, (132, 36))
    for x, y in ((turn + 99, 171), (184, 139)):
        plate.bounce("slab_cove_pool", x, y, .60, (132, 36))
    if not plate.night:
        for x, y in ((layout.center - 46, 149), (layout.center - 88, 270),
                     (layout.center + 94, 312), (turn + 97, 153)):
            plate.light("window_bounce_pool", x, y, .53, (152, 48))

    return rail_sections


def upper_rooms(plate, layout):
    grade = plate.decor
    colors = ("blue", "red", "green", "purple")
    for i in range(layout.offices):
        x = 76 + 139 * i
        plate.bounce("boss_lamp_pool", x + 60, 91, .64, (112, 55))
        plate.bounce("boss_lamp_pool", x + 67, 131, .50, (117, 28))
        plate.sprite("boss_bookshelf", x + 4, 62, grade=grade)
        plate.sprite("boss_cat_picture", x + 102, 65, size=(23, 21), grade=grade)
        plate.sprite("boss_plant", x + 10, 100, size=(19, 23), grade=grade)
        # The boss desk atlas cell already includes the chair behind the desktop.
        plate.day_night("boss_desk", x + 38, 78)
        plate.seat("Offices", "office", i, x + 72, 106)
        plate.fixture("boss_lamp", x + 55, 106)
        plate.sprite(f"bed_{colors[i % len(colors)]}", x + 103, 100, grade=grade)
        plate.seat("Offices", "office_bed", i, x + 119, 124)

    if layout is SMALL:
        plate.sprite("lounge_wall_art", 373, 68, grade=grade)
        plate.sprite("boss_plant", 376, 98, size=(21, 25), grade=grade)

    for x in layout.shelves:
        plate.sprite("library_bookshelf", x, 61, grade=grade)
    for x in layout.shelves[::3]:
        plate.sprite("library_ladder", x + 12, 84, grade=grade)
    plate.sprite("library_globe", layout.shelves[-1] + 25, 89, size=(21, 25), grade=grade)
    for i, x in enumerate(layout.library_tables):
        plate.sprite("reading_table_unlit", x, 102, grade=grade)
        plate.fixture("bankers_lamp", x + 20, 119)
        plate.sprite("task_chair", x + 21, 122, size=(22, 22), grade=grade)
        plate.seat("Library", "library", i, x + 32, 138)


def work_rooms(plate, layout):
    grade = plate.decor
    plate.sprite("whiteboard_diagram", 44, 196, size=(37, 21), grade=grade)
    plate.sprite("server_rack", layout.left_wing - 36, 197, grade=grade)
    pendants = (78, 172) if layout is SMALL else tuple(x + 26 for x in layout.hot_desks[::2])
    for x in pendants:
        plate.bounce("pendant_pool", x, 223, .74, (104, 63))
        plate.fixture("pendant", x, 217)
    for row, y in enumerate(layout.hot_rows):
        for col, x in enumerate(layout.hot_desks):
            plate.day_night("hot_desk", x, y, size=(52, 36))
            plate.bounce("monitor_pool", x + 26, y + 13, .86)
            plate.sprite("task_chair", x + 15, y + 21, size=(22, 18), grade=grade)
            plate.seat("Hot desks", "hot", row * len(layout.hot_desks) + col, x + 26, y + 34)

    y = 326 + layout.lower
    for i, x in enumerate(layout.lab_benches):
        plate.sprite("qa_bench_unlit", x, y, grade=grade)
        plate.fixture("lab_bench_light", x + 15, y + 19, .45)
        plate.fixture("pendant", x + 38, y - 4)
        plate.sprite("test_tubes", x + 3, y + 1, size=(18, 17), grade=grade)
        plate.sprite("microscope", x + 57, y - 2, size=(17, 20), grade=grade)
        for j, dx in enumerate((29, 52)):
            plate.sprite("studio_stool", x + dx - 9, y + 38, size=(18, 18), grade=grade)
            plate.seat("QA lab", "lab", 2 * i + j, x + dx, y + 45)

    for x, y in ((34, 271), (36, 365 + layout.lower)):
        plate.sprite("boss_plant", x, y, size=(20, 27), grade=grade)


def art_studio(plate, layout):
    grade = plate.decor
    for x in layout.supplies:
        plate.sprite("boss_bookshelf", x, 194, size=(29, 39), grade=grade)
    for x in layout.canvases:
        plate.sprite("leaning_canvases", x, 208, size=(23, 24), grade=grade)
    for x in layout.drafting:
        plate.sprite("wall_swatch_chart", x + 10, 194, size=(24, 17), grade=grade)

    y = 228 if layout is not LARGE else 241
    for i, x in enumerate(layout.easels):
        plate.bounce("easel_spotlight_pool", x + 16, y + 16, .67, (106, 63))
        plate.sprite("easel_painting", x, y, grade=grade)
        plate.fixture("easel_spotlight", x + 14, y + 6)
        plate.sprite("studio_stool", x + 16, y + 40, size=(18, 18), grade=grade)
        plate.seat("Art studio", "paint", i, x + 25, y + 46)

    for i, x in enumerate(layout.drafting):
        plate.sprite("drafting_table", x, y + 7, grade=grade)
        plate.sprite("task_chair", x + 12, y + 33, size=(22, 22), grade=grade)
        plate.seat("Art studio", "draft", i, x + 23, y + 49)


def mirrored(center, offsets):
    return [center - dx for dx in reversed(offsets)] + [center + dx for dx in offsets]


def lounge(plate, layout):
    center, y = layout.lounge_center, 309 + layout.lower
    grade = plate.decor
    plate.sprite("lounge_wall_art", center + 52, y - 8, grade=grade)
    plate.sprite("indigo_rug", center - 38, y + 36, size=(76, 40), grade=grade)
    plate.sprite("indigo_sofa", center - 36, y, grade=grade)
    for i, dx in enumerate((-16, 16)):
        plate.seat("Lounge", "sofa", i, center + dx, y + 32)
    colors = (("blue", "green", "purple"), ("red", "purple", "blue"))
    bed_centers = mirrored(center, layout.lounge_offsets)
    for row, row_colors in enumerate(colors):
        bed_y = y + 7 + row * 36
        for col, x in enumerate(bed_centers):
            color = row_colors[min(col, len(bed_centers) - 1 - col)]
            plate.sprite(f"bed_{color}", x - 16, bed_y, grade=grade)
            plate.seat("Lounge", "bed", row * len(bed_centers) + col, x, bed_y + 23)
    for dx in (-46, 46):
        plate.fixture("floor_lamp", center + dx, y + 27)
    plant_y = y - 12 if layout is MEDIUM else y + 5
    plate.sprite("boss_plant", layout.width - 41, plant_y, size=(20, 27), grade=grade)


def floor_motif(plate, layout):
    center, height = layout.center, layout.height
    landing_y = 265
    # Brass thresholds pick out the entrance axis and its connection to the side stair.
    colors = ("#695044", "#8d6d4e", "#ab875c") if plate.night else ("#9f7d56", "#c7a273", "#e4c49a")
    draw = ImageDraw.Draw(plate.image)
    for dx in (-14, 14):
        for step in range(6):
            sy = height - 81 - 4 * step
            draw.line((center + dx - 2, sy, center + dx + 2, sy), fill=colors[1])
    # A flush brass band marks the turn from the statue axis to the stair mouth.
    foot_dx, foot_dy = STAIR_PATH[-1]
    end_x, end_y = layout.stair + foot_dx, STAIR_ORIGIN[1] + foot_dy
    points = ((center - 14, landing_y), (end_x - 12, landing_y), (end_x, end_y))
    for dy, color in ((0, colors[0]), (1, colors[2])):
        draw.line([(x, y + dy) for x, y in points], fill=color)

    if layout is LARGE:
        # The medallion is a flush inlay. The outer ring remains walkable.
        mid_y = 318
        for rx, ry, color in ((166, 61, colors[0]), (164, 59, colors[2]), (156, 55, colors[1]),
                              (128, 45, colors[1]), (124, 43, colors[2])):
            draw.ellipse((center - rx, mid_y - ry, center + rx, mid_y + ry), outline=color)
        for dx in (-143, 143):
            x = center + dx
            draw.polygon(((x - 10, mid_y), (x, mid_y - 5), (x + 10, mid_y), (x, mid_y + 5)),
                         fill=colors[0], outline=colors[2])
        for dy in (-49, 49):
            yy = mid_y + dy
            draw.polygon(((center - 13, yy), (center, yy - 4), (center + 13, yy), (center, yy + 4)),
                         fill=colors[0], outline=colors[2])


def inward_bench(plate, x, y, width):
    # A back view made from the atlas bench: show the seat above the rear slats.
    source = plate.art["atrium_bench"][0]
    image = Image.new("RGBA", source.size)
    image.alpha_composite(source.crop((0, 17, 56, 29)), (0, 17))
    image.alpha_composite(source.crop((1, 11, 55, 16)), (1, 1))
    image.alpha_composite(source.crop((0, 4, 56, 17)), (0, 5))
    image = image.resize((width, 23), approved.NEAREST)
    plate.image.alpha_composite(plate.tint(image, plate.decor), (x, y))


def atrium(plate, layout):
    left, center = layout.left_wing, layout.center
    floor_motif(plate, layout)
    offsets = (70,) if layout is SMALL else (77, 119)
    if layout is LARGE:
        offsets = (121, 163)
    anchor_x, anchor_y = GREEN_WALL_PANEL_ANCHOR
    for x in mirrored(center, offsets):
        plate.day_night("green_wall_panel", x - anchor_x, 230 - anchor_y)
    for i, x in enumerate((center - offsets[-1], center, center + offsets[-1])):
        name = "chandelier_large" if i == 1 else "chandelier_small"
        y = 153 if i == 1 else 161
        fixture = f"{name}_{plate.state}"
        plate.bounce(f"{name}_pool", x, y + 45, .93)
        plate.bounce(f"{name}_pool", x, 320, .61, (110, 46))
        plate.bounce("atrium_reflection_pool", x - 32, 285 + 7 * (i == 1), .83)
        plate.sprite(fixture, x - plate.art[fixture][0].width // 2, y)
    for x, y in ((left + 8, 205), (layout.stair + 24, 207), (layout.stair + 42, 239)):
        plate.bounce("atrium_sconce_pool", x, y, .77)
        plate.sprite(f"atrium_sconce_{plate.state}", x - 6, y - 16)

    w, h = layout.planter_size
    for y in layout.planter_rows:
        for x in mirrored(center, (layout.planter_offset,)):
            plate.day_night("flower_planter", x - w // 2, y, size=(w, h),
                            flip=x > center)

    statue_y = 196 + layout.lower // 4
    plate.sprite("statue_shadow", center - 68, statue_y + 100)
    plate.day_night("angpao_statue", center - 64, statue_y)
    for dx in (-29, 29):
        plate.bounce("statue_uplight_pool", center + dx, statue_y + 121, .61)

    bench_width = 42 if layout is SMALL else 50
    for i, x in enumerate(mirrored(center, layout.bench_offsets)):
        y = layout.bench_y
        inward_bench(plate, x - bench_width // 2, y, bench_width)
        plate.seat("Atrium", "atrium", i, x, y + 13)


def open_entrance(plate, x, y):
    # Match the portal's approved size and night grade using the open door frame.
    grade = (.93, .91, .97) if plate.night else None
    plate.sprite("elevator_door", x, y, frame=3, size=(85, 70), grade=grade)
    for xx in (x + 17, x + 69):
        plate.bounce("atrium_reflection_pool", xx, y + 72, .66, (34, 61))
    plate.cat("pool-tuxedo", x + 42, y + 70, "walk_down")


def foreground(plate, layout, rail_sections):
    mode, width, height = plate.mode, layout.width, layout.height
    for x, y, stop in rail_sections:
        plate.tile(f"balustrade_run_{mode}", (x, y, stop, y + 23))
        plate.day_night("balustrade_end", stop - 3, y)
    plate.day_night("balustrade_corner", 53, 128)
    plate.day_night("balustrade_turn", layout.stair + 83, 128)
    plate.day_night("balustrade_corner", width - 53, 148, flip=True)
    center, rail_y = layout.center, height - 45
    for x, stop in ((13, center - 76), (center + 77, width - 13)):
        plate.tile(f"balustrade_foreground_{mode}", (x, rail_y, stop, rail_y + 37))
        plate.day_night("balustrade_post", stop - 4, rail_y)
        for box_x in range(x + 40, stop - 55, 92):
            plate.day_night("flower_border_box", box_x, height - 31)
    open_entrance(plate, center - 42, height - 73)
    for x in (center - 59, center + 43):
        plate.sprite("boss_plant", x, height - 33, size=(23, 28), grade=plate.decor)
    plate.day_night("side_glass_left", 0, 0, size=(76, height - 12))
    plate.day_night("side_glass_right", width - 76, 0, size=(76, height - 12))


def circulation(plate, stair, shaft):
    plate.day_night("stair_base", *stair)
    x, y = STAIR_PATH[10]
    plate.cat("pool-cow", stair[0] + x, stair[1] + y, "walk_down")
    plate.day_night("stair_rail_front", *stair)
    approved.shaft(plate, *shaft, CAB_STOPS["lower"], stop="lower", opening=3)


def compose(size, art, night):
    layout = LAYOUTS[size]
    plate = ReviewPlate(size, art, night)
    city(plate, layout)
    rails = architecture(plate, layout)
    atrium(plate, layout)
    work_rooms(plate, layout)
    art_studio(plate, layout)
    lounge(plate, layout)
    upper_rooms(plate, layout)
    circulation(plate, (layout.stair, STAIR_ORIGIN[1]), (layout.shaft, SHAFT_ORIGIN[1]))
    foreground(plate, layout, rails)
    return plate


def comparison(day_images):
    margin, gutter, header = 24, 22, 64
    height = max(image.height for image in day_images.values())
    width = sum(image.width for image in day_images.values()) + margin * 2 + gutter * 2
    board = Image.new("RGB", (width, height + header + margin), "#151d2b")
    draw = ImageDraw.Draw(board)
    font = ImageFont.load_default(30)
    x = margin
    for size, image in day_images.items():
        draw.text((x, header - 13), size, anchor="lb", fill="#faf3e5", font=font)
        board.paste(image, (x, header))
        x += image.width + gutter
    return board


def seat_board(day_images, seats_by_size):
    margin, header, gap = 24, 86, 22
    width = max(image.width for image in day_images.values()) + 2 * margin
    height = sum(image.height + header for image in day_images.values()) + 2 * margin + 2 * gap
    board = Image.new("RGB", (width, height), "#151d2b")
    draw = ImageDraw.Draw(board)
    title, key, number = (ImageFont.load_default(size) for size in (30, 18, 15))
    y = margin
    for size, image in day_images.items():
        seats = seats_by_size[size]
        working = sum(seat.cat is not None and seat.kind != "office_bed" and seat.room in WORK_ROOMS
                      for seat in seats)
        draw.text((margin, y), f"{size}  /  {len(seats)} seats  /  {working} cats at work", fill="#faf3e5", font=title)
        board.paste(image, (margin, y + header))
        label_x, first = margin, 1
        for room, color in ROOMS.items():
            group = [seat for seat in seats if seat.room == room]
            last = first + len(group) - 1
            span = f"{first:02}" if first == last else f"{first:02}-{last:02}"
            label = f"{span}  {room}"
            draw.text((label_x, y + 44), label, fill=color, font=key)
            label_x += int(draw.textlength(label, font=key)) + 26
            for i, seat in enumerate(group, first):
                sx, sy = seat.point
                px, py = margin + 2 * sx, y + header + 2 * sy
                mx, my = px + 18, py + 12
                draw.line((px, py, mx, my), fill="#171c26", width=4)
                draw.line((px, py, mx, my), fill=color, width=2)
                draw.ellipse((px - 2, py - 2, px + 2, py + 2), fill=color)
                draw.rounded_rectangle((mx - 12, my - 10, mx + 12, my + 10), 5,
                                       fill="#171c26", outline=color, width=2)
                draw.text((mx, my), f"{i:02}", fill=color, font=number, anchor="mm")
            first = last + 1
        y += header + image.height + gap
    return board


def main():
    _, art = approved.unpack(ATLAS)
    day_images, seats_by_size = {}, {}
    expected = {"S": (20, 6), "M": (33, 10), "L": (59, 18)}
    for size in LAYOUTS:
        for night in (False, True):
            plate = compose(size, art, night)
            seats = plate.seats
            assigned = {(seat.kind, seat.index) for seat in seats if seat.cat is not None}
            placements = {(kind, i) for kind, table in plate.occupants.items() for i in table}
            working = sum(seat.cat is not None and seat.kind != "office_bed" and seat.room in WORK_ROOMS
                          for seat in seats)
            if (len(seats), working) != expected[size] or assigned != placements:
                raise ValueError(f"{size} has an unexpected seat count or occupant assignment")
            if len({seat.point for seat in seats}) != len(seats):
                raise ValueError(f"{size} has overlapping seat anchors")
            if night and seats != seats_by_size[size]:
                raise ValueError(f"{size} night seating differs from the day layout")
            image = plate.image.convert("RGB")
            image = image.resize((image.width * 2, image.height * 2), approved.NEAREST)
            image.save(OUTPUT / f"{size}-{plate.mode}.png")
            if not night:
                day_images[size] = image
                seats_by_size[size] = seats
            print(f"{size}-{plate.mode}.png  {image.width} × {image.height}  {len(seats)} seats / {working} cats at work")
    comparison(day_images).save(OUTPUT / "SIZES.png")
    seat_board(day_images, seats_by_size).save(OUTPUT / "SEATS.png")


if __name__ == "__main__":
    main()
