"""Composite the round-four review from the same atlas rectangles the engine gets."""
import json
from PIL import Image, ImageDraw, ImageOps

from highrise_details import FIXTURES
from mezzanine_art import (CAB_FEET, CAB_STOPS, CAB_X, DOOR_FPS, DOOR_GIF_TIMING,
                           DOOR_ORIGINS, SHAFT_ORIGIN, SIZE, STAIR_CENTERS,
                           STAIR_ORIGIN, STAIR_PATH, STAIR_RISE)
from review_highrise import CARD, SUB, cat_frame, cat_source, enlarge, label, panel, save_gif

NEAREST = Image.Resampling.NEAREST


def unpack(output):
    entries = json.loads((output / "highrise.json").read_text(encoding="utf-8"))
    art, sheets = {}, {}
    for entry in entries:
        name, sheet, x, y, w, h, frames = (entry[k] for k in ("name", "sheet", "x", "y", "w", "h", "frames"))
        if sheet not in sheets:
            with Image.open(output / sheet) as image:
                sheets[sheet] = image.convert("RGBA")
        atlas = sheets[sheet]
        columns = entry.get("frameColumns", frames)
        if name in art or x+w*columns > atlas.width or y+h*((frames+columns-1)//columns) > atlas.height:
            raise ValueError(f"Invalid atlas entry for {name}")
        origins = ((x+column*w, y+row*h) for row, column in (divmod(i, columns) for i in range(frames)))
        art[name] = tuple(atlas.crop((sx, sy, sx+w, sy+h)) for sx, sy in origins)
    return entries, art


class Plate:
    def __init__(self, size, art, tint, add_light, night=False, powered=True):
        self.image = Image.new("RGBA", size)
        self.art, self.tint, self.add_light = art, tint, add_light
        self.night, self.powered = night, powered
        self.mode = "night" if night else "day"
        self.state = self.mode if powered else "off"
        self.switch = "on" if powered else "off"

    def sprite(self, name, x, y, *, frame=0, size=None, flip=False, flip_y=False, grade=None):
        stamp = self.art[name][frame]
        if size is not None:
            stamp = stamp.resize(size, NEAREST)
        if flip:
            stamp = ImageOps.mirror(stamp)
        if flip_y:
            stamp = ImageOps.flip(stamp)
        if grade is not None:
            stamp = self.tint(stamp, grade)
        self.image.alpha_composite(stamp, (x, y))

    def tile(self, name, box, *, grade=None, flip=False):
        image = self.art[name][0]
        if grade is not None:
            image = self.tint(image, grade)
        if flip:
            image = ImageOps.mirror(image)
        left, top, right, bottom = box
        for y in range(top, bottom, image.height):
            for x in range(left, right, image.width):
                frame = image.crop((0, 0, min(image.width, right-x), min(image.height, bottom-y)))
                self.image.alpha_composite(frame, (x, y))

    def day_night(self, name, x, y, **kwargs):
        self.sprite(f"{name}_{self.mode}", x, y, **kwargs)

    def light(self, name, x, y, level=1., size=None):
        image = self.art[name][0]
        if size is not None:
            image = image.resize(size, Image.Resampling.LANCZOS)
        self.add_light(self.image, image, (x, y), level)

    def bounce(self, name, x, y, level=.75, size=None):
        if self.powered:
            self.light(name, x, y, level*(1 if self.night else .38), size)

    def fixture(self, name, x, y, exposure=.78):
        image = self.art[f"{name}_{self.switch}"][0]
        dx, dy = FIXTURES[name].surface
        self.bounce(f"{name}_pool", x+dx, y+dy, exposure)
        self.sprite(f"{name}_{self.switch}", x-image.width//2, y-image.height+2)

    def cat(self, name, x, y, action="idle", phase=0, lit=True):
        sheet, rows = cat_source(name)
        image = cat_frame(sheet, rows, action, phase)
        if self.night:
            grade = (.84, .81, .92) if self.powered and lit else (.63, .65, .82)
            image = self.tint(image, grade)
            if action == "type" and self.powered:
                # The existing in-use monitor glow catches the upper paws and face.
                self.add_light(image, self.art["monitor_pool"][0], (16, 14), .23)
        self.image.alpha_composite(image, (x-16, y-30))

    @property
    def decor(self):
        if not self.night:
            return (1.02, 1.02, 1.01)
        return (.82, .77, .86) if self.powered else (.65, .64, .79)


def city(plate):
    mode = plate.mode
    plate.tile(f"skyline_{mode}", (0, 0, SIZE[0], 88))
    # The tall side windows show one continuous view down the side of the tower.
    for x, side in ((0, "left"), (SIZE[0]-76, "right")):
        plate.tile(f"wall_slate_{mode}", (x, 88, x+76, SIZE[1]))
        plate.sprite(f"skyline_{mode}_side", x, 0, size=(76, 132), flip=side == "right")
        plate.day_night(f"side_city_{side}", x, 0)
    plate.tile(f"window_pane_{mode}", (0, 0, SIZE[0], 75))
    for x in range(13, SIZE[0], 73):
        plate.day_night("window_mullion", x, 0)
    for y in (11, 61):
        plate.tile(f"window_transom_{mode}", (0, y, SIZE[0], y+9))


def floors(plate):
    mode = plate.mode
    plate.tile(f"mezz_marble_{mode}", (25, 151, 886, 432))
    plate.tile(f"wall_stone_{mode}", (244, 151, 656, 224))
    plate.tile(f"wall_walnut_{mode}", (54, 151, 244, 199))
    for box in ((34, 191, 250, 299), (34, 302, 250, 397)):
        plate.tile(f"mezz_carpet_{mode}", box)
        plate.tile(f"wall_slate_{mode}", (*box[:3], box[1]+42))
    for box in ((643, 184, 866, 302), (636, 297, 885, 397)):
        plate.tile(f"mezz_walnut_{mode}", box)
        plate.tile(f"wall_walnut_{mode}", (*box[:3], box[1]+44))
    plate.tile(f"mezz_walnut_{mode}", (68, 59, 861, 151))
    plate.tile(f"mezz_walnut_{mode}", (647, 133, 861, 170))
    plate.tile(f"wall_walnut_{mode}", (68, 59, 861, 114))
    for x in (78, 217, 356, 495):
        plate.tile(f"mezz_carpet_{mode}", (x+4, 105, x+123, 127))
    plate.tile(f"mezz_marble_{mode}", (68, 126, 547, 150))
    plate.tile(f"mezz_marble_{mode}", (666, 147, 861, 170))
    plate.day_night("mezz_landing_return", 613, 149)
    inlay_border(plate, 267, 225, 635, 378)


def inlay_border(plate, left, top, right, bottom):
    mode = plate.mode
    for y, flip_y in ((top, False), (bottom-7, True)):
        plate.tile(f"marble_inlay_straight_{mode}", (left+23, y, right-23, y+7))
        plate.day_night("marble_inlay_corner", left, y-16 if flip_y else y,
                        flip=True, flip_y=flip_y)
        plate.day_night("marble_inlay_corner", right-23, y-16 if flip_y else y, flip_y=flip_y)
    for x, flip in ((left-2, True), (right-5, False)):
        plate.tile(f"marble_inlay_vertical_{mode}", (x, top+23, x+7, bottom-23), flip=flip)
    # The entrance repeats the softer curved motif in the two corners around the portal.
    plate.day_night("marble_inlay_curve", 337, 364)
    plate.day_night("marble_inlay_curve", 535, 364, flip=True)


def structure(plate):
    mode = plate.mode
    plate.tile("slab_soffit", (69, 156, 550, 179))
    plate.tile("slab_soffit", (668, 176, 864, 199))
    for x, y, end in ((69, 149, 550), (666, 169, 861)):
        plate.tile(f"slab_edge_{mode}", (x, y, end, y+13))
        plate.tile(f"slab_cove_{plate.switch}", (x+2, y+13, end-2, y+20))
        for xx in range(x+20, end, 41):
            plate.bounce("slab_cove_pool", xx, y+20, .54)
    plate.day_night("slab_corner", 53, 149)
    plate.day_night("slab_turn", 613, 149)
    plate.sprite(f"slab_cove_turn_{plate.switch}", 613, 162)
    for x, y in ((53, 61), (866, 62)):
        plate.day_night("structural_column", x, y)
    for x in (211, 350, 489, 633):
        plate.day_night("room_post", x, 57)
    for x, y, end in ((34, 190, 250), (34, 297, 250), (642, 185, 795), (636, 296, 885)):
        plate.tile(f"slab_edge_{mode}", (x, y, end, y+7))
    for x, y in ((241, 195), (247, 298), (634, 190), (628, 297)):
        plate.day_night("room_post", x, y)
    if plate.powered:
        for x, y in ((290, 236), (395, 235), (510, 234), (598, 235), (743, 171), (184, 139)):
            plate.bounce("slab_cove_pool", x, y, .60, (132, 36))
    if not plate.night:
        for x, y in ((400, 149), (350, 270), (531, 312), (724, 153), (131, 134)):
            plate.light("window_bounce_pool", x, y, .53, (152, 48))


def upper_rooms(plate):
    grade = plate.decor
    beds = ("bed_blue", "bed_red", "bed_green", "bed_purple")
    for i, x in enumerate((76, 215, 354, 493)):
        plate.bounce("boss_lamp_pool", x+60, 91, .64, (112, 55))
        plate.bounce("boss_lamp_pool", x+67, 131, .50, (117, 28))
        plate.sprite("boss_bookshelf", x+4, 62, grade=grade)
        plate.sprite("boss_cat_picture", x+102, 65, size=(23, 21), grade=grade)
        plate.sprite("boss_plant", x+10, 100, size=(19, 23), grade=grade)
        plate.sprite("boss_chair", x+57, 81, grade=grade)
        if i == 0:
            plate.cat("angpao", x+70, 109)
        plate.day_night("boss_desk", x+38, 78,
                        grade=(.82, .82, .92) if not plate.powered else None)
        plate.fixture("boss_lamp", x+55, 106)
        plate.sprite(beds[i], x+103, 100, grade=grade)
    for x in (650, 704, 758):
        plate.sprite("library_bookshelf", x, 61, grade=grade)
    plate.sprite("library_ladder", 669, 84, grade=grade)
    plate.sprite("library_globe", 768, 89, size=(21, 25), grade=grade)
    plate.sprite("reading_table_unlit", 702, 102, grade=grade)
    plate.fixture("bankers_lamp", 725, 119)
    plate.cat("pool-siamese", 737, 142, "read", 4)


def lower_rooms(plate):
    grade = plate.decor
    plate.sprite("whiteboard_diagram", 44, 196, size=(37, 21), grade=grade)
    plate.sprite("server_rack", 214, 201, grade=grade)
    for x in (92, 169):
        plate.bounce("pendant_pool", x, 228, .74, (104, 63))
        plate.fixture("pendant", x, 222)
    for i, y in enumerate((218, 258)):
        for j, x in enumerate((52, 111, 170)):
            name = f"hot_desk_{plate.mode}" if plate.powered else "hot_desk_off"
            plate.sprite(name, x, y, size=(52, 36))
            if plate.powered:
                plate.bounce("monitor_pool", x+26, y+13, .86)
            if (i, j) == (0, 1):
                plate.cat("taifoon", x+26, y+36, "type", 3+i)
            else:
                plate.sprite("task_chair", x+14, y+20, size=(23, 19), grade=grade)
    for x in (53, 148):
        plate.sprite("qa_bench_unlit", x, 332, grade=grade)
        plate.fixture("lab_bench_light", x+15, 351, .45)
    for x in (84, 184):
        plate.fixture("pendant", x, 325)
    plate.cat("phayu", 129, 374, "lab", 3)
    plate.sprite("microscope", 185, 331, grade=grade)
    plate.sprite("test_tubes", 146, 347, grade=grade)
    for x in (75, 162, 210):
        plate.sprite("studio_stool", x, 370, size=(19, 18), grade=grade)
    plate.sprite("wall_swatch_chart", 725, 204, size=(35, 24), grade=grade)
    plate.bounce("easel_spotlight_pool", 686, 241, .67, (106, 63))
    plate.sprite("easel_painting", 670, 225, grade=grade)
    plate.sprite("drafting_table", 731, 236, grade=grade)
    plate.sprite("leaning_canvases", 753, 268, size=(25, 24), grade=grade)
    plate.fixture("easel_spotlight", 684, 231)
    plate.sprite("studio_stool", 713, 265, grade=grade)
    plate.cat("timsum", 726, 283, "paint", 3)
    plate.sprite("lounge_wall_art", 829, 301, grade=grade)
    plate.sprite("indigo_rug", 735, 346, size=(77, 51), grade=grade)
    plate.sprite("indigo_sofa", 737, 311, grade=grade)
    plate.cat("pool-mainecoon", 778, 347, "sit_sofa", 2)
    for x, y, name in ((650, 333, "blue"), (688, 333, "green"), (650, 365, "red"),
                       (688, 365, "purple"), (810, 333, "purple"), (847, 333, "blue"),
                       (810, 365, "green"), (847, 365, "red")):
        plate.sprite(f"bed_{name}", x, y, grade=grade)
        if x == 810 and y == 333:
            plate.cat("bonus", x+16, y+23, "sleep_bed", 2)
    for x in (725, 810):
        plate.fixture("floor_lamp", x, 342)
    plate.cat("pool-tuxedo", 769, 391, "walk_down", 5)
    for x, y in ((34, 272), (36, 365), (650, 239), (871, 315)):
        plate.sprite("boss_plant", x, y, size=(20, 27), grade=grade)


def atrium(plate):
    state = plate.state
    for x, y in ((264, 175), (306, 175), (483, 175), (523, 175)):
        plate.day_night("green_wall_panel", x, y)
    for x, y in ((255, 218), (526, 225), (581, 238), (324, 288), (479, 294),
                 (296, 262), (533, 268)):
        plate.day_night("flower_planter", x, y)
    for index, x in enumerate((320, 430, 516)):
        name = "chandelier_large" if index == 1 else "chandelier_small"
        y = 153 if index == 1 else 161
        plate.bounce(f"{name}_pool", x, y+45, .93)
        plate.bounce(f"{name}_pool", x, 320, .61, (110, 46))
        plate.bounce("atrium_reflection_pool", x-32, 284+7*index, .74 + .1*index)
        plate.sprite(f"{name}_{state}", x-plate.art[f"{name}_{state}"][0].width//2, y)
    for x, y in ((256, 205), (554, 207), (572, 239)):
        plate.bounce("atrium_sconce_pool", x, y, .77)
        plate.sprite(f"atrium_sconce_{state}", x-6, y-16)
    plate.sprite("statue_shadow", 370, 296)
    # The planter bays flank the plinth. Bench shadows sit on the marble.
    plate.day_night("flower_planter", 341, 290)
    plate.day_night("flower_planter", 473, 293)
    plate.sprite(f"angpao_statue_{plate.mode}", 382, 196,
                 grade=(.72, .72, .88) if not plate.powered else None)
    for x, y in ((322, 319), (418, 340), (493, 322)):
        plate.sprite("furniture_shadow", x-1, y+17)
        plate.sprite("atrium_bench", x, y, grade=plate.decor)
    for x in (418, 475):
        plate.bounce("statue_uplight_pool", x, 317, .61)
    plate.cat("pool-orange", 442, 359, "bench_sit", 3)


def shaft(plate, x, y, cab_y, *, stop=None, opening=0, phase=0):
    """Shaft origins and cat foot position are shared by the scene and GIFs."""
    cx = x+CAB_X
    cy = y+cab_y
    plate.day_night("elevator_core_back", x, y)
    plate.sprite(f"elevator_cab_{plate.state}", cx, cy)
    plate.cat("pool-khaomanee", cx+CAB_FEET[0], cy+CAB_FEET[1],
              "idle", phase, lit=plate.powered)
    plate.day_night("elevator_cab_glass", cx, cy)
    plate.day_night("elevator_core_front", x, y)
    for floor, level in enumerate(("lower", "upper"), start=1):
        dx, dy = DOOR_ORIGINS[level]
        plate.day_night(f"elevator_door_{level}", x+dx, y+dy,
                        frame=opening if stop == level else 0)
        plate.sprite(f"elevator_indicator_floor{floor}_{plate.state}", x+29, y+dy-11)
        plate.bounce("atrium_sconce_pool", x+39, y+dy+50, .49, (74, 45))
    if plate.powered:
        plate.bounce("slab_cove_pool", cx+24, cy+7, .36, (55, 21))


def foreground(plate):
    mode = plate.mode
    for x, y, end in ((68, 128, 546), (666, 148, 789)):
        plate.tile(f"balustrade_run_{mode}", (x, y, end, y+23))
        plate.day_night("balustrade_end", end-3, y)
    plate.day_night("balustrade_corner", 53, 128)
    plate.day_night("balustrade_turn", 613, 128)
    plate.day_night("balustrade_corner", 859, 148, flip=True)
    for x, end in ((13, 373), (526, 899)):
        plate.tile(f"balustrade_foreground_{mode}", (x, 387, end, 424))
        plate.day_night("balustrade_post", end-4, 387)
    for x in (61, 154, 246, 301, 551, 648, 735, 821):
        plate.day_night("flower_border_box", x, 401)
    plate.sprite(f"entrance_portal_{plate.state}", 406, 359)
    for x in (423, 475):
        plate.bounce("atrium_reflection_pool", x, 431, .66, (34, 61))
    for x in (390, 492):
        plate.sprite("boss_plant", x, 399, size=(23, 28), grade=plate.decor)
    plate.day_night("side_glass_left", 0, 0)
    plate.day_night("side_glass_right", SIZE[0]-76, 0)


def scene(art, tint, add_light, night, powered):
    plate = Plate(SIZE, art, tint, add_light, night, powered)
    city(plate)
    floors(plate)
    structure(plate)
    atrium(plate)
    lower_rooms(plate)
    upper_rooms(plate)
    plate.day_night("stair_base", *STAIR_ORIGIN)
    # Toward the camera along the near rail, with feet planted on the landing.
    x, y = STAIR_PATH[10]
    plate.cat("pool-cow", STAIR_ORIGIN[0]+x, STAIR_ORIGIN[1]+y, "walk_down", 2)
    plate.day_night("stair_rail_front", *STAIR_ORIGIN)
    shaft(plate, *SHAFT_ORIGIN, CAB_STOPS["lower"], stop="lower", opening=3, phase=2)
    foreground(plate)
    return plate.image


def statue_board(output, art, scenes):
    image, draw = panel((1416, 621), "Angpao statue",
                        "Seated gold Maine Coon / 128 x 128 px cell / anchor (64, 126)")
    for i, (mode, title) in enumerate((("day", "Day"), ("night", "Night"))):
        x = 20+i*200
        rect = (351, 180, 538, 370)
        image.alpha_composite(scenes[mode].crop(rect), (x, 99))
        label(draw, (x, 296), f"{title} atrium at 1x", 16)
        label(draw, (x, 346), f"{title} sprite at 1x", 16)
        draw.rectangle((x, 374, x+127, 501), fill=CARD)
        sprite = art[f"angpao_statue_{mode}"][0]
        image.alpha_composite(sprite, (x, 374))
        closeup = 438+i*484
        label(draw, (closeup, 77), f"{title} sprite at 4x", 16)
        bounds = sprite.getchannel("A").getbbox()
        enlarge(image, sprite.crop(bounds), closeup, 111, 4)
    image.convert("RGB").save(output / "STATUE.png")


def elevator_plate(art, tint, add_light, stop, frame, *, cab_y=None, phase=0):
    plate = Plate((124, 264), art, tint, add_light, night=True)
    plate.tile("mezz_marble_night", (0, 0, 124, 264))
    plate.tile("wall_stone_night", (0, 0, 124, 244))
    if cab_y is None:
        cab_y = CAB_STOPS[stop]
    shaft(plate, 23, 9, cab_y, stop=stop, opening=frame, phase=phase)
    return plate.image


def circulation_board(output, art, tint, add_light):
    image, draw = panel((1180, 579), "Stair and elevator",
                        "Mezzanine circulation at native resolution / exploded stair at 2x")
    base = art["stair_base_day"][0]
    rail = art["stair_rail_front_day"][0]
    for x, content, sample in ((22, "Stair base + walk line", base),
                               (302, "Near rail over cats", rail)):
        draw.rectangle((x, 103, x+255, 380), fill=CARD)
        enlarge(image, sample, x, 103, 2)
        label(draw, (x, 77), content, 17)
    for i, (x, y) in enumerate(STAIR_PATH):
        px, py = 22+x*2, 103+y*2
        draw.ellipse((px-2, py-2, px+2, py+2), fill="#62dfdf", outline="#26334a")
        if i in (0, 10, len(STAIR_PATH)-1):
            label(draw, (px+7, py-7), ("Upper" if i == 0 else "Lower" if i > 10 else "Landing"), 12)
    label(draw, (600, 77), "Cab at lower stop", 17)
    label(draw, (770, 77), "Cab at mezzanine", 17)
    for x, stop in ((600, "lower"), (770, "upper")):
        image.alpha_composite(elevator_plate(art, tint, add_light, stop, 3), (x, 103))
    label(draw, (934, 228), f"{CAB_STOPS['lower']-CAB_STOPS['upper']} px vertical travel", 17)
    label(draw, (934, 255), f"Cat feet in cab {CAB_FEET}", 15, SUB)
    label(draw, (22, 402), f"{len(STAIR_CENTERS)} steps / {STAIR_RISE} px rise per step / landing between steps 7 and 8",
          17)
    stair_plate = Plate(base.size, art, tint, add_light)
    stair_plate.tile("mezz_marble_day", (0, 0, *base.size))
    stair_plate.day_night("stair_base", 0, 0)
    stair_plate.cat("pool-cow", *STAIR_PATH[10], "walk_down", 2)
    stair_plate.day_night("stair_rail_front", 0, 0)
    image.alpha_composite(stair_plate.image, (23, 432))
    label(draw, (165, 494), "Assembled stair at 1x", 16)
    for row, stop in enumerate(("lower", "upper")):
        y = 432+row*73
        label(draw, (541, y+10), f"{stop.capitalize()} doors", 18)
        for frame in range(4):
            x = 680+frame*118
            draw.rectangle((x, y, x+55, y+64), fill=CARD)
            image.alpha_composite(art[f"elevator_door_{stop}_night"][frame], (x, y))
            label(draw, (x+64, y+23), f"{frame+1}", 16, SUB)
    image.convert("RGB").save(output / "STAIR-ELEVATOR.png")


def animations(output, art, tint, add_light):
    for stop in CAB_STOPS:
        frames = [elevator_plate(art, tint, add_light, stop, i) for i in (0, 1, 2, 3, 2, 1)]
        save_gif(frames, output / f"door-{stop}.gif", list(DOOR_GIF_TIMING))
    lower, upper = CAB_STOPS["lower"], CAB_STOPS["upper"]
    # Ease the moving cab through the same shared stop coordinates used above.
    def leg(start, end):
        t = [i/24 for i in range(1, 25)]
        return [round(start+(end-start)*v*v*(3-2*v)) for v in t]

    frames = []
    delays = []
    for stop, destination in (("lower", upper), ("upper", lower)):
        for pose, delay in ((3, 700), (2, 120), (1, 130), (0, 120)):
            frames.append(elevator_plate(art, tint, add_light, stop, pose))
            delays.append(delay)
        for y in leg(CAB_STOPS[stop], destination):
            frames.append(elevator_plate(art, tint, add_light, None, 0, cab_y=y))
            delays.append(60)
        arrived = "upper" if stop == "lower" else "lower"
        for pose, delay in ((1, 120), (2, 130)):
            frames.append(elevator_plate(art, tint, add_light, arrived, pose))
            delays.append(delay)
    save_gif(frames, output / "cab.gif", delays)


def write_layers(output, entries):
    travel = CAB_STOPS["lower"]-CAB_STOPS["upper"]
    guide = f"""# Concept A mezzanine sprite layers

The review scene is {SIZE[0]} × {SIZE[1]} native pixels at M size. Sprite coordinates are local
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

In the review, place both stair crops at `{STAIR_ORIGIN}`. Top to bottom there
are two seven-step runs with a turn landing between steps 7 and 8. Each riser
contributes {STAIR_RISE} px of height. Each tread advances 3 px in the projected
flight direction plus the 3 px projected riser for a 6 px center-to-center pitch
on the stepped runs. The full rise is {len(STAIR_CENTERS)*STAIR_RISE} px.
The landing has one elevation. When moving up from the lower floor, add 3 px of
height per crossed riser and hold it across the landing. Reverse when descending.
The baked screen-space walk line below already includes that elevation. Use either
the projected line or compute elevation from the ground path once.

| Segment from the mezzanine | Local feet waypoints |
| --- | --- |
| Upper threshold | `{STAIR_PATH[0]}` |
| Steps 1–7 | `{STAIR_PATH[1:8]}` |
| Turn landing | `{STAIR_PATH[8:11]}` |
| Steps 8–14 | `{STAIR_PATH[11:18]}` |
| Lower approach | `{STAIR_PATH[18]}` |

Linear interpolation between projected waypoints gives smooth travel. Footfalls can
snap to each tread waypoint without changing the overall route. The stair crossing
stays within the rails, with an 18 px bias toward the foreground rail. The lower
approach opens into the atrium by the right-hand flower planters.

## Elevator

The stationary shaft top-left in the review is `{SHAFT_ORIGIN}`. Cab top-left
stops relative to the shaft are `({CAB_X}, {CAB_STOPS['lower']})` on the lower floor and
`({CAB_X}, {CAB_STOPS['upper']})` on the mezzanine. Vertical travel is **{travel} px**.
The cat feet anchor and cab sprite anchor are both `{CAB_FEET}` in cab-local
coordinates. The screen-space cat feet are `(829, 277)` below and `(829, 135)`
above. Use the same cab origin for the cab glass.

Landing-door origins relative to the shaft are `{DOOR_ORIGINS['lower']}` and
`{DOOR_ORIGINS['upper']}`. Doors have four registered frames at **{DOOR_FPS} fps**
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
"""
    lines = []
    for e in entries:
        x, y = e["anchor"]["x"], e["anchor"]["y"]
        size, tile = f'{e["w"]} × {e["h"]}', e.get("tileAxis", "—")
        animation = f'{e["frames"]} at {e["fps"]} fps' if e["frames"] > 1 else "—"
        lines.append(f'| `{e["name"]}` | {e["sheet"]} | {size} | ({x}, {y}) | '
                     f'{e["layer"]} | {tile} | {animation} |')
    source = """
## Statue source

The built-in ImageGen tool produced the transparent statue artwork. The builder
uses [the registered master](../statue-source.png) to make both lighting variants.

> Generate a single transparent game sprite based on the central gold cat sculpture in reference B-night (third attached image), for the mezzanine office in the first two references. Isolated, full object with clean alpha, no floor shadow, no room, no extra props, no text. A seated chubby smiling Maine Coon cat, closed crescent eyes and a happy compact smile, large fluffy cheek tufts and sculpted chest ruff, neat suit lapels and long necktie, front paws together, curled tail visible to the right. Every part of the cat and suit is polished GOLD, only gold tones and dark gold relief. Seated on a low beveled octagonal black marble plinth with fine gold veining and gold trim. Straight-on front view with lightly elevated camera showing the plinth top. Match warm, hand-painted pixel-art game assets; clear silhouettes and controlled specular shapes for a final 128 by 128 pixels. Center on canvas, tight silhouette, full ears, full plinth. Broad sculptural planes, warm gold face and rich amber shadows.
"""
    (output / "LAYERS.md").write_text(guide+"\n".join(lines)+"\n"+source, encoding="utf-8")


def write_review(output, tint, add_light):
    entries, art = unpack(output)
    review = output / "review4"
    review.mkdir(exist_ok=True)
    scenes = {}
    for mode, night, powered in (("day", False, True), ("night", True, True),
                                 ("night-off", True, False)):
        plate = scene(art, tint, add_light, night, powered)
        scenes[mode] = plate
        plate.convert("RGB").save(review / f"SCENE-A-{mode.upper()}.png")
    statue_board(review, art, scenes)
    circulation_board(review, art, tint, add_light)
    animations(review, art, tint, add_light)
    write_layers(review, entries)
    print("review4: 3 M-size scenes, 2 detail boards, 3 elevator GIFs, LAYERS.md")
