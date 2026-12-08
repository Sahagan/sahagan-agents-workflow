"""Registered day/night artwork and independently switchable high-rise fixtures."""
from dataclasses import dataclass
from random import Random

import numpy as np
from PIL import Image, ImageDraw, ImageFilter


@dataclass(frozen=True)
class Fixture:
    size: tuple
    radius: tuple
    color: tuple
    surface: tuple


AMBER = (255, 162, 66)
WHITE = (255, 216, 158)
CYAN = (86, 216, 255)
FIXTURES = {
    "pendant": Fixture((26, 25), (52, 30), AMBER, (0, 29)),
    "ceiling_downlight": Fixture((22, 16), (57, 34), WHITE, (0, 31)),
    "desk_lamp": Fixture((17, 22), (29, 19), AMBER, (3, 4)),
    "boss_lamp": Fixture((22, 28), (35, 22), AMBER, (2, 5)),
    "floor_lamp": Fixture((23, 39), (46, 29), AMBER, (-2, 4)),
    "bankers_lamp": Fixture((24, 18), (34, 22), WHITE, (3, 4)),
    "lab_bench_light": Fixture((31, 19), (46, 23), CYAN, (5, 4)),
    "easel_spotlight": Fixture((23, 24), (37, 26), WHITE, (5, 16)),
}
INK = "#231b26"
BRASS = "#775038"
GILT = "#bd8b49"
GILT_LIT = "#efd084"
STEEL = "#344251"
STEEL_LIT = "#637987"


def poly(draw, points, fill, edge=INK):
    draw.polygon(points, fill=fill)
    if edge:
        draw.line((*points, points[0]), fill=edge)


def soft_pool(radius, color, peak=144, *, falloff=2.6, beam=None):
    """Straight RGBA, zero at the edge. The RGB is for additive blending."""
    rx, ry = radius
    y, x = np.mgrid[-ry:ry+1, -rx:rx+1]
    coverage = np.maximum(0, 1-(x/rx)**2-(y/ry)**2)**falloff
    if beam:
        source_x, source_y = beam
        depth = np.maximum(0, y-source_y)
        width = 3 + depth*.48
        cone = np.exp(-((x-source_x)/width)**4)
        cone *= np.clip(depth/5, 0, 1)**2 * np.clip((8-y)/20, 0, 1)**2
        cone *= np.clip((rx-np.abs(x))/8, 0, 1)**2 * np.clip((y+ry)/4, 0, 1)**2
        coverage += (1-coverage)*.72*cone
    pixels = np.empty((*coverage.shape, 4), dtype=np.uint8)
    pixels[:, :, :3] = color
    pixels[:, :, 3] = np.rint(peak*coverage)
    return Image.fromarray(pixels)


def registered_light(name, on):
    w, h = FIXTURES[name].size
    image = Image.new("RGBA", (w, h))
    d = ImageDraw.Draw(image)
    glass = "#fff0bd" if on else "#6d625c"
    warm = "#ffc468" if on else "#a58557"
    reflected = GILT_LIT if on else GILT
    if name in ("pendant", "ceiling_downlight"):
        x, top = w//2, 10 if name == "pendant" else 3
        if name == "pendant":
            d.rectangle((x-1, 0, x+1, top+3), fill=INK)
            d.line((x, 0, x, top+3), fill=STEEL_LIT)
        d.ellipse((2, top+3, w-3, h-3), fill=STEEL, outline=INK)
        d.arc((3, top+3, w-4, h-3), 188, 320, fill=STEEL_LIT)
        d.ellipse((4, h-9, w-5, h-4), fill=warm, outline=INK)
        d.line((7, h-6, w-8, h-6), fill=glass)
        if on:
            d.line((x-4, h-5, x+3, h-5), fill="#fff9df")
    elif name in ("desk_lamp", "easel_spotlight"):
        x = 4
        d.ellipse((1, h-6, 11, h-2), fill=BRASS, outline=INK)
        d.line((3, h-4, 9, h-4), fill=reflected)
        elbow = (x+2, 5 if name == "desk_lamp" else 3)
        joint = (w-6, 6)
        d.line((x+1, h-5, *elbow, *joint), fill=INK, width=4)
        d.line((x+1, h-6, *elbow, *joint), fill=GILT, width=2)
        d.point(elbow, reflected)
        poly(d, [(w-8, 5), (w-4, 4), (w-2, 7), (w-2, 12),
                 (w-10, 14), (w-11, 11)], STEEL if name == "easel_spotlight" else BRASS)
        d.line((w-9, 7, w-5, 6, w-3, 8), fill=STEEL_LIT if name == "easel_spotlight" else GILT)
        d.line((w-9, 12, w-3, 10), fill=glass)
    elif name in ("boss_lamp", "floor_lamp"):
        x = w//2
        d.ellipse((x-7, h-7, x+7, h-2), fill=BRASS, outline=INK)
        d.line((x-5, h-4, x+5, h-4), fill=reflected)
        d.rectangle((x-2, 11, x+2, h-5), fill=BRASS, outline=INK)
        d.line((x, 11, x, h-6), fill=reflected)
        d.point((x, 1), reflected)
        poly(d, [(x-4, 3), (x+4, 3), (x+8, 13), (x+7, 15),
                 (x-7, 15), (x-8, 13)], warm)
        d.polygon([(x-2, 4), (x+2, 4), (x+5, 13), (x-5, 13)], fill=glass)
        d.line((x, 4, x, 13), fill="#fff9de" if on else "#b8976a")
        d.line((x-6, 14, x+6, 14), fill=reflected)
        if name == "floor_lamp":
            d.line((x+5, 15, x+5, 21), fill=GILT)
            d.point((x+5, 22), reflected)
    elif name == "bankers_lamp":
        d.ellipse((4, 13, 19, 17), fill=BRASS, outline=INK)
        d.line((7, 15, 16, 15), fill=reflected)
        d.rectangle((10, 7, 13, 14), fill=GILT, outline=INK)
        poly(d, [(4, 3), (19, 3), (22, 8), (21, 10), (2, 10), (1, 8)],
             "#4d8950" if on else "#315449")
        d.line((5, 4, 18, 4), fill="#85ab60" if on else "#5b7765")
        d.line((4, 9, 19, 9), fill=glass)
        d.line((18, 10, 18, 14), fill=GILT)
    elif name == "lab_bench_light":
        d.rectangle((1, 14, 10, 17), fill=STEEL, outline=INK)
        d.line((3, 15, 8, 15), fill=STEEL_LIT)
        d.line((5, 14, 5, 6, 10, 3), fill=INK, width=4)
        d.line((5, 13, 5, 6, 10, 3), fill=STEEL_LIT, width=2)
        poly(d, [(8, 3), (27, 3), (29, 5), (29, 9), (9, 9), (7, 7)], STEEL)
        d.line((10, 4, 26, 4), fill=STEEL_LIT)
        d.line((10, 8, 27, 8), fill="#a5f1ff" if on else "#6b8390")
        d.line((13, 7, 24, 7), fill="#dbfaff" if on else "#485b73")
    return image


def fixture_art():
    emission = {
        "pendant": (220, (0, -31)), "ceiling_downlight": (194, None),
        "desk_lamp": (216, None), "boss_lamp": (232, None),
        "floor_lamp": (215, None), "bankers_lamp": (202, None),
        "lab_bench_light": (191, None), "easel_spotlight": (203, (2, -25)),
    }
    art = {}
    for name, spec in FIXTURES.items():
        off = registered_light(name, False)
        on = registered_light(name, True)
        if off.getchannel("A").tobytes() != on.getchannel("A").tobytes():
            raise ValueError(f"Fixture changes silhouette when toggled: {name}")
        art[f"{name}_off"] = off
        art[f"{name}_on"] = on
        peak, beam = emission[name]
        art[f"{name}_pool"] = soft_pool(spec.radius, spec.color, peak, falloff=2.1, beam=beam)
    return art


def skyline_moon_mask(size):
    moon = Image.new("L", size)
    ImageDraw.Draw(moon).ellipse((484, 15, 494, 25), fill=255)
    return moon


def skyline_moon(size):
    mask = skyline_moon_mask(size)
    image = Image.new("RGBA", size, "#6879b9")
    image.putalpha(mask.filter(ImageFilter.GaussianBlur(4)))
    image.paste("#f4eac6", mask=mask)
    ImageDraw.Draw(image).arc((485, 16, 493, 24), 345, 120, fill="#e2c89f")
    return image


def skyline_after_dark(day, *, traffic=True, stars=True, moon=True):
    """Light the facades, road and river on the finished 576 × 88 day grid."""
    original = np.asarray(day).astype(float)
    height, width = original.shape[:2]
    y, x = np.mgrid[:height, :width]
    rgb = original[:, :, :3]
    r, g, b = (rgb[:, :, i] for i in range(3))
    luminance = r*.24 + g*.52 + b*.24
    sky = np.clip((42-y)/15, 0, 1)
    horizon = np.exp(-((y-41)/14)**2)
    dusk = np.stack((3 + luminance*.19 + horizon*18 - sky*10,
                     10 + luminance*.22 + horizon*16 - sky*16,
                     29 + luminance*.35 + horizon*30 - sky*20), axis=2)
    dusk += (rgb-luminance[:, :, None]) * (.16+.17*(1-sky[:, :, None]))
    # Let the existing water color carry the blue reflected sky and river haze.
    water = np.clip((b-g-9)/28, 0, 1) * ((x >= 343) & (x <= 498) & (y >= 54))
    dusk += water[:, :, None]*np.array((1, 12, 23))
    downtown = np.exp(-(((x-366)/48)**2+((y-46)/17)**2))
    dusk += downtown[:, :, None]*np.array((19, 8, 25))

    points = Image.new("RGB", day.size)
    d = ImageDraw.Draw(points)
    rng = Random(19)
    # Inset window grids, assigned to the visible vertical face of each building.
    # Rows nearest the horizon are kept finer and dimmer than the foreground.
    facades = (
        (5, 40, 26, 63, 3, 4), (35, 49, 43, 67, 3, 3), (53, 54, 60, 63, 2, 3),
        (66, 51, 79, 66, 3, 3), (87, 54, 94, 68, 3, 3), (100, 77, 104, 88, 2, 3),
        (66, 79, 91, 88, 4, 3), (109, 48, 117, 63, 3, 3), (122, 57, 130, 75, 3, 3),
        (133, 51, 140, 65, 3, 3), (140, 68, 147, 79, 2, 3), (151, 54, 157, 68, 2, 3),
        (161, 56, 167, 72, 2, 3), (167, 70, 190, 88, 4, 4), (192, 69, 205, 86, 3, 4),
        (194, 54, 202, 64, 3, 3), (205, 58, 212, 72, 3, 3), (220, 54, 228, 72, 3, 3),
        (234, 54, 239, 64, 2, 3), (244, 60, 252, 73, 3, 3), (254, 53, 259, 63, 2, 3),
        (257, 72, 286, 86, 4, 4), (287, 67, 300, 81, 3, 3), (300, 76, 320, 88, 4, 3),
        (306, 47, 312, 57, 2, 3), (315, 51, 320, 59, 2, 3), (316, 63, 324, 74, 2, 3),
        (325, 47, 330, 55, 2, 3), (334, 43, 338, 57, 2, 3), (340, 49, 344, 56, 2, 3),
        (349, 33, 355, 51, 2, 3), (358, 40, 362, 53, 2, 3), (364, 33, 369, 53, 2, 3),
        (374, 37, 380, 52, 2, 3), (385, 46, 391, 55, 2, 3), (394, 46, 400, 54, 2, 3),
        (402, 46, 407, 56, 2, 3), (413, 50, 418, 57, 2, 3), (421, 49, 426, 58, 2, 3),
        (432, 47, 442, 62, 3, 3), (449, 50, 455, 65, 2, 3), (456, 50, 463, 64, 2, 3),
        (468, 53, 476, 65, 2, 3), (479, 58, 496, 69, 3, 3), (491, 50, 496, 60, 2, 3),
        (501, 51, 506, 62, 2, 3), (511, 55, 517, 70, 2, 3), (522, 63, 531, 72, 2, 3),
        (531, 67, 558, 87, 4, 4), (561, 51, 567, 66, 2, 3),
    )
    colors = ("#ffca77", "#f2a758", "#ffe5a8", "#75dcff", "#b6edff", "#ceb2ff")
    for left, top, right, bottom, step_x, step_y in facades:
        for row in range(top, bottom, step_y):
            for col in range(left, right, step_x):
                if rng.random() < .37:
                    continue
                color = rng.choice(colors)
                d.point((col, row), color)
                if row >= 66 and step_x >= 3 and rng.random() < .45:
                    d.point((col+1, row), color)
    # Tiny shop and waterfront lights follow the banks and city blocks.
    for left, right, top, bottom in ((23, 324, 51, 76), (331, 399, 50, 59),
                                     (401, 574, 49, 63)):
        for col in range(left, right, 2):
            row = rng.randrange(top, bottom)
            if r[row, col] > g[row, col]*.93 and b[row, col] < g[row, col]*1.22:
                d.point((col, row), rng.choice(("#ba835c", "#c3a874", "#6c99bf")))

    # Existing rooflines and the downtown observation tower.
    for path, color in (
        ((348, 33, 353, 33, 353, 38), "#ff65c6"),
        ((332, 44, 335, 43, 338, 44), "#76e2ff"),
        ((364, 27, 368, 27), "#fba6fa"),
        ((365, 29, 366, 29, 366, 39), "#8bd6fd"),
        ((374, 34, 378, 34, 378, 41), "#84ddff"),
        ((355, 46, 355, 50), "#ff8bdf"),
        ((433, 46, 438, 46, 438, 48), "#a391fd"),
        ((5, 39, 13, 39), "#89d9ff"),
        ((531, 66, 542, 66), "#77baff"),
    ):
        d.line(path, fill=color)
    for beacon in ((365, 20), (352, 31), (377, 33), (43, 39), (562, 41)):
        d.point(beacon, "#ff806a")

    # Bridge lights span the narrow upstream reach. The near expressway sweeps
    # out toward the right and carries separate headlight and taillight streaks.
    d.line((350, 58, 364, 57, 379, 57, 391, 56), fill="#8c7d8e")
    for col in range(351, 392, 3):
        d.point((col, 57 if col >= 363 else 58), "#ffc889")
    d.line((392, 58, 387, 60, 392, 63, 405, 66, 423, 67, 446, 69, 470, 71, 493, 73),
           fill="#85516e")
    d.line((392, 57, 390, 60, 397, 63, 408, 65, 424, 66, 447, 68, 471, 70, 495, 72),
           fill="#6e719c")
    if traffic:
        for path in ((390, 58, 390, 60, 395, 62), (400, 64, 411, 66), (416, 66, 429, 67),
                     (437, 68, 451, 69), (461, 70, 472, 71), (481, 72, 493, 73)):
            d.line(path, fill="#ff785e")
        for path in ((392, 58, 391, 60, 395, 61), (403, 64, 413, 65), (428, 66, 440, 67),
                     (446, 68, 458, 69), (473, 70, 489, 71)):
            d.line(path, fill="#fff0d8")
    # Give the viaduct a few warm sources on its piers.
    for col, row in ((397, 65), (409, 68), (423, 70), (437, 71), (453, 73), (470, 74)):
        d.point((col, row), "#cb9368")

    # Broken horizontal ripples sit beneath the bridge and beside the viaduct.
    for col, row, color in ((353, 60, "#9e6f62"), (357, 59, "#bc976e"),
                            (362, 61, "#d5a66d"), (368, 59, "#748fbe"), (374, 59, "#a782b9"),
                            (378, 60, "#bf88a4"), (384, 60, "#a890b8"),
                            (399, 66, "#b898a3"), (414, 67, "#669fc8"), (433, 71, "#84a9d3"),
                            (446, 72, "#806caa"), (460, 74, "#bd828d"), (474, 76, "#a47985"),
                            (483, 75, "#99a5c6")):
        for offset in range(1, 5):
            yy = row+offset
            shift = rng.choice((-2, -1, 0, 1))
            d.line((col+shift, yy, col+shift+rng.randrange(1, 4), yy), fill=color)

    # Blur a copy of the emission and restore the hard pixel cores over the halo.
    for radius, strength in ((5.5, .85), (1.4, .43)):
        dusk += np.asarray(points.filter(ImageFilter.GaussianBlur(radius)))*strength
    result = Image.fromarray(np.uint8(np.clip(dusk, 0, 255)))
    core_mask = Image.fromarray(np.max(np.asarray(points), axis=2)).point(lambda value: min(255, value*2))
    result.paste(points, mask=core_mask)

    if stars:
        sky_lights = ImageDraw.Draw(result)
        for _ in range(81):
            col, row = rng.randrange(12, 565), rng.randrange(2, 30)
            if (col-489)**2+(row-20)**2 > 156 and luminance[row, col] < 209:
                sky_lights.point((col, row), rng.choice(("#667eb0", "#8197c3", "#b7cbe4")))
    if moon:
        result = Image.alpha_composite(result.convert("RGBA"), skyline_moon(day.size))
    result.putalpha(day.getchannel("A"))
    return result


def octagon(cx, cy, rx, ry):
    return [(cx-rx//2, cy-ry), (cx+rx//2, cy-ry),
            (cx+rx, cy-ry//2), (cx+rx, cy+ry//2),
            (cx+rx//2, cy+ry), (cx-rx//2, cy+ry),
            (cx-rx, cy+ry//2), (cx-rx, cy-ry//2)]


def stone_tier(draw, top, depth, colors):
    lower = [(x, y+depth) for x, y in top]
    for index, fill in zip((2, 3, 4, 5, 6), colors[1:]):
        j = (index+1)%8
        poly(draw, (top[index], top[j], lower[j], lower[index]), fill)
    poly(draw, top, colors[0])


def atrium_ring():
    image = Image.new("RGBA", (128, 128))
    d = ImageDraw.Draw(image)
    rim = octagon(64, 90, 58, 29)
    stone_tier(d, rim, 8, ("#9b7d5b", "#574652", "#78646a", "#9c8374", "#72616b", "#554757"))
    d.line(rim[2:8], fill="#e9c38c", width=2)
    inset = octagon(64, 90, 53, 25)
    poly(d, inset, "#34452e")
    bed = octagon(64, 89, 49, 21)
    poly(d, bed, "#203c33", "#634c39")
    rng = Random(17)
    for _ in range(265):
        x, y = rng.randint(16, 112), rng.randint(68, 109)
        if abs(x-64)/64 + abs(y-89)/32 > .85 or (42 < x < 86 and 77 < y < 99):
            continue
        w = rng.randint(2, 5)
        fill = rng.choice(("#263e35", "#364c31", "#486132", "#566d33", "#62773c", "#798747"))
        d.polygon(((x, y), (x-w, y-2), (x-w, y-4), (x-2, y-3), (x, y-1),
                   (x+w, y-3), (x+w-1, y-1)), fill=fill)
        if (x+y)%3 == 0:
            d.point((x-2, y-2), "#899455")
    for i, (x, y) in enumerate(((27, 80), (32, 84), (39, 77), (25, 91),
                                (33, 103), (43, 106), (51, 104), (57, 110), (76, 105),
                                (91, 104), (99, 97), (107, 83), (95, 78), (85, 72))):
        d.line((x, y+2, x+1, y+4), fill="#89974c")
        d.ellipse((x-2, y-1, x+2, y+1), fill="#f2e3b4" if i%3 else "#d7ab4e")
        d.line((x, y-2, x, y+2), fill="#fff2c9" if i%3 else "#efcc66")
        d.point((x, y), "#e29748")
    for x, y in ((29, 98), (97, 90), (41, 70), (83, 101)):
        poly(d, ((x-4, y), (x-2, y-3), (x+2, y-4), (x+5, y-1),
                 (x+3, y+2), (x-2, y+2)), "#8f8074", "#5d5551")
        d.line((x-2, y-2, x+2, y-3), fill="#b7a48c")
    for x in (44, 84):
        d.ellipse((x-4, 100, x+4, 104), fill="#302b2d", outline="#c6a475")
        d.line((x-2, 102, x+2, 102), fill="#917d66")
    return image


def angpao_statue(night):
    """Polished cast gold above a dark marble plinth, on the planter anchor."""
    sprite = Image.new("RGBA", (128, 128))
    d = ImageDraw.Draw(sprite)
    stone = (("#3a3441", "#1c1a2b", "#292536", "#423647", "#30283a", "#211c2a"),
             ("#504150", "#232032", "#352e41", "#4d4050", "#383041", "#272032"),
             ("#584753", "#282132", "#413545", "#544652", "#3f3344", "#302631")) if night else (
             ("#454955", "#252532", "#343544", "#464653", "#383a49", "#2b2a38"),
             ("#595c66", "#343542", "#444756", "#545561", "#454755", "#363745"),
             ("#69707a", "#414453", "#525866", "#666875", "#525565", "#3e424f"))
    for (cy, rx, ry, depth), colors in zip(((89, 25, 12, 6), (84, 20, 9, 9),
                                           (81, 21, 9, 3)), stone):
        stone_tier(d, octagon(64, cy, rx, ry), depth, colors)
    vein = "#77606a" if night else "#848797"
    d.line((42, 95, 45, 96, 48, 95, 52, 97, 57, 98, 60, 98), fill=vein)
    d.line((75, 100, 79, 98, 82, 98, 86, 96), fill=vein)
    d.line((48, 86, 54, 90, 71, 90, 80, 87), fill=stone[2][0])

    # Value steps are shared by the face, tail and clothing. On the night
    # casting, upward-facing planes cool toward bronze while lower edges catch light.
    ink, recess, shade, bronze, gold, lit, shine, glint = (
        ("#542009", "#74300d", "#9c440f", "#be5f12", "#e79522", "#ffd157", "#ffed93", "#fff7c1")
        if night else
        ("#63320f", "#864412", "#ae6015", "#cc821e", "#f4b72e", "#ffd953", "#fff18b", "#fffbd1"))
    d.rectangle((56, 92, 72, 98), fill=bronze, outline=ink)
    d.line((57, 93, 71, 93), fill=shine)
    d.rectangle((58, 94, 70, 96), fill=gold)
    d.line((59, 97, 70, 97), fill=recess)

    # Shoes, curled tail and short tailored jacket.
    poly(d, [(76, 69), (85, 68), (89, 63), (89, 56), (91, 54),
             (95, 59), (96, 64), (93, 71), (88, 76), (78, 79)], bronze, ink)
    poly(d, [(80, 73), (89, 70), (92, 65), (93, 59), (94, 61), (94, 66),
             (90, 72), (87, 74), (80, 76)], lit, None)
    d.line((84, 74, 89, 72, 92, 69), fill=shine)
    poly(d, [(48, 71), (79, 71), (79, 78), (83, 82), (80, 84),
             (69, 84), (64, 81), (59, 84), (48, 84), (45, 81)], shade, ink)
    d.line((48, 81, 52, 79, 60, 80), fill=lit, width=2)
    d.line((69, 81, 75, 79, 80, 81), fill=gold, width=2)
    poly(d, [(50, 43), (77, 43), (84, 51), (87, 61), (86, 70), (83, 74),
             (79, 72), (77, 78), (67, 78), (64, 75), (61, 78), (49, 78),
             (47, 72), (43, 74), (39, 69), (40, 58), (43, 50)], bronze, ink)
    poly(d, [(46, 51), (51, 49), (50, 59), (46, 66), (47, 70), (43, 72),
             (41, 68), (42, 60)], gold, None)
    poly(d, [(51, 59), (57, 63), (62, 74), (59, 76), (51, 76), (49, 72)], gold, None)
    poly(d, [(74, 56), (81, 52), (84, 58), (83, 64), (85, 69), (83, 72),
             (79, 70), (77, 76), (68, 76), (66, 72)], shade, None)
    poly(d, [(54, 46), (73, 46), (72, 53), (64, 67), (56, 54)], shine, recess)
    poly(d, [(62, 51), (66, 51), (68, 55), (66, 58), (67, 63), (64, 67),
             (61, 63), (62, 57), (60, 55)], bronze, shade)
    d.line((62, 55, 64, 54, 65, 55), fill=lit)
    d.line((64, 58, 63, 63), fill=gold)
    poly(d, [(53, 46), (60, 53), (64, 65), (53, 58), (53, 55), (49, 54)], lit, shade)
    poly(d, [(74, 46), (68, 53), (65, 65), (75, 58), (75, 55), (79, 53)], gold, shade)
    d.line((52, 53, 55, 52, 59, 58), fill=shine)
    d.line((76, 55, 72, 58, 69, 61), fill=lit)
    d.line((75, 62, 80, 61), fill=recess)
    d.line((75, 61, 79, 60), fill=shine)
    d.line((43, 64, 42, 68, 44, 71), fill=shine if night else lit)
    d.line((80, 67, 83, 70), fill=lit)
    d.line((51, 74, 57, 75, 59, 74), fill=shine if night else gold)
    for y in (68, 73):
        d.point((64, y), shine)
        d.point((65, y+1), recess)

    # Wide cheeks, an inset muzzle and a carved smile with shut eyes.
    poly(d, [(42, 24), (42, 18), (44, 12), (47, 8), (51, 10), (56, 15),
             (61, 14), (69, 14), (74, 15), (80, 9), (83, 11), (86, 17),
             (86, 23), (90, 28), (88, 32), (92, 36), (89, 39), (91, 42),
             (86, 43), (87, 46), (79, 47), (77, 50), (70, 50), (65, 54),
             (59, 52), (54, 53), (50, 49), (44, 49), (46, 45), (38, 44),
             (40, 40), (36, 37), (39, 33), (37, 30)], bronze, ink)
    poly(d, [(43, 25), (44, 17), (47, 11), (51, 12), (56, 17), (63, 16),
             (72, 16), (76, 18), (80, 14), (83, 16), (84, 23), (88, 28),
             (84, 32), (87, 36), (85, 40), (80, 44), (73, 47), (65, 48),
             (58, 48), (49, 45), (44, 41), (40, 36), (43, 31), (40, 30)], gold, None)
    poly(d, [(46, 14), (48, 12), (53, 17), (45, 22)], shade, None)
    d.line((46, 17, 48, 14, 51, 17), fill=lit)
    poly(d, [(81, 13), (84, 17), (84, 22), (77, 18)], shade, None)
    d.line((80, 17, 82, 15, 83, 18), fill=lit)
    poly(d, [(45, 24), (50, 20), (57, 18), (65, 17), (73, 18), (78, 21),
             (75, 24), (66, 23), (62, 26), (57, 24), (50, 27), (45, 29)], lit, None)
    d.line((48, 24, 51, 22, 57, 20, 62, 20), fill=shine if night else glint)
    d.line((65, 20, 70, 20, 74, 21), fill=shine)
    poly(d, [(41, 33), (47, 31), (51, 34), (57, 34), (61, 32), (67, 32),
             (72, 34), (79, 34), (83, 32), (88, 36), (85, 40), (80, 41),
             (78, 45), (71, 48), (65, 50), (56, 48), (50, 45), (44, 44),
             (45, 40), (40, 38)], lit, None)
    poly(d, [(53, 37), (58, 34), (64, 34), (71, 34), (76, 37), (75, 42),
             (70, 45), (63, 46), (56, 44)], shine, None)
    for x in (53, 74):
        d.line((x-4, 29, x-2, 27, x+1, 27, x+4, 30), fill=recess, width=2)
        d.line((x-3, 31, x, 29, x+3, 31), fill=shine)
    poly(d, [(61, 34), (66, 34), (67, 35), (64, 38), (63, 38), (60, 35)], shade, recess)
    d.line((61, 34, 65, 34), fill=glint)
    d.line((64, 38, 64, 39), fill=recess)
    poly(d, [(57, 39), (60, 41), (63, 41), (64, 40), (66, 41), (69, 41),
             (72, 39), (70, 43), (66, 45), (62, 45), (59, 43)], bronze, recess)
    d.line((61, 44, 65, 45, 68, 44), fill=gold)
    d.line((45, 37, 48, 36, 51, 36), fill=glint)
    d.line((47, 41, 51, 40, 54, 40), fill=glint if night else shine)
    d.line((77, 36, 82, 37), fill=shine)
    d.line((77, 40, 82, 41), fill=glint if night else shine)
    d.line((51, 46, 55, 48, 59, 48, 62, 50), fill=shine if night else gold)
    d.line((67, 50, 72, 47, 76, 47, 79, 44), fill=shine if night else gold)
    d.line((82, 26, 85, 28, 83, 29), fill=lit)
    d.line((43, 30, 45, 28, 48, 28), fill=shine)
    d.line((49, 20, 49, 24), fill=glint)
    d.line((47, 22, 51, 22), fill=glint)
    d.point((54, 19), glint)
    d.point((77, 59), glint)
    d.point((91, 67), glint)
    if night:
        d.line((48, 39, 48, 43), fill=glint)
        d.line((46, 41, 50, 41), fill=glint)
        d.line((55, 72, 55, 76), fill=glint)
        d.line((53, 74, 57, 74), fill=glint)
    return sprite


def wood_top(draw, x, y, w, d):
    """Routed oak lip and engraved grain, shared across the new desks."""
    poly(draw, [(x+2, y), (x+w-3, y), (x+w-1, y+3), (x+w-1, y+d),
                (x, y+d), (x, y+3)], "#aa7045")
    draw.line((x+2, y+1, x+w-3, y+1), fill="#d79a61")
    draw.line((x+1, y+d-2, x+w-2, y+d-2), fill="#e1a569")
    draw.line((x+1, y+d-1, x+w-2, y+d-1), fill="#89513a")
    rng = Random(w*d)
    for _ in range(w//2):
        xx, yy = rng.randint(x+2, x+w-4), rng.randint(y+2, y+d-3)
        draw.line((xx, yy, min(xx+rng.randrange(1, 6), x+w-3), yy),
                  fill=rng.choice(("#bb804f", "#98603d", "#bc865b")))


def desks(hot, boss):
    """Furniture shells with monitors and keyboard. Their lamps are separate."""
    hot_shell = Image.new("RGBA", hot.size)
    d = ImageDraw.Draw(hot_shell)
    for x in (4, 41):
        d.rectangle((x, 25, x+5, 41), fill="#6a4135", outline=INK)
        d.line((x+1, 27, x+1, 39), fill="#ad6b47")
    d.rectangle((6, 22, 44, 30), fill="#704533", outline=INK)
    wood_top(d, 2, 16, 48, 11)
    # Use the original screens and keycaps over the new unobstructed desk.
    hot_shell.alpha_composite(hot.crop((15, 1, 46, 17)), (12, 1))
    d.rectangle((17, 19, 33, 23), fill="#43525b", outline=INK)
    for y in (20, 21):
        for x in range(19, 32, 2):
            d.point((x, y), fill="#9c9faa")
    d.line((21, 22, 29, 22), fill="#83c6cf")
    d.ellipse((35, 19, 38, 22), fill="#252c3a", outline=INK)
    d.point((36, 20), fill="#a5b5ba")
    poly(d, [(42, 18), (47, 18), (46, 22), (43, 22)], "#ccb8a4")
    d.point((44, 19), fill="#714934")

    boss_shell = boss.copy()
    d = ImageDraw.Draw(boss_shell)
    boss_shell.paste((0, 0, 0, 0), (6, 0, 27, 24))
    # Grain underneath the former baked lamp. Preserve the desk's original
    # leg, trim, stationery and monitor art on the opposite side.
    for y in range(22, 34):
        for x in range(6, 29):
            sample = boss.getpixel((29+(x%3), y))
            if sample[3]:
                d.point((x, y), fill=sample)
    return hot_shell, boss_shell


def remove_fixture(prop, name):
    image = prop.copy()
    d = ImageDraw.Draw(image)
    if name == "reading_table":
        image.paste((0, 0, 0, 0), (0, 0, image.width, 13))
        d.line((6, 13, image.width-9, 13), fill="#4d3029")
        d.line((8, 14, image.width-11, 14), fill="#b26d44")
        for y in range(13, 17):
            d.line((9, y, 49, y), fill=("#6c3e31", "#a66439", "#c2804a", "#a9663a")[y-13])
    elif name == "qa_bench":
        image.paste((0, 0, 0, 0), (1, 0, 16, 15))
        d.line((4, 14, 16, 14), fill="#293348")
        d.line((6, 15, 17, 15), fill="#748091")
        d.line((7, 16, 16, 16), fill="#465268")
    return image
