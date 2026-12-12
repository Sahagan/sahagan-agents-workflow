"""Native-size architecture and registered lighting for the approved mezzanine."""
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw, ImageOps

from highrise_details import soft_pool

SIZE = (912, 432)
STAIR_ORIGIN = (530, 123)
STAIR_SIZE = (128, 139)
STAIR_RISE = 3
STAIR_CENTERS = (
    (47, 24), (49, 30), (52, 36), (56, 42), (60, 48), (65, 54), (70, 60),
    (71, 84), (67, 90), (63, 96), (58, 102), (52, 108), (46, 114), (39, 120),
)
STAIR_LANDING = ((73, 66), (75, 72), (74, 78))
# Screen-space path from upper threshold to lower floor, biased to a usable
# walking lane alongside the near rail. These coordinates are feet positions.
STAIR_PATH = tuple((x+18, y) for x, y in (
    (47, 18), *STAIR_CENTERS[:7], *STAIR_LANDING, *STAIR_CENTERS[7:], (34, 130),
))
SHAFT_ORIGIN = (790, 57)
CAB_X = 14
CAB_STOPS = {"lower": 159, "upper": 17}
CAB_FEET = (25, 61)
DOOR_ORIGINS = {"lower": (11, 160), "upper": (11, 18)}
DOOR_FPS = 8
DOOR_GIF_TIMING = (700, 120, 130, 700, 120, 130)
ART_DIR = Path(__file__).resolve().parent / "v19"
GREEN_WALL_PANEL_ANCHOR = (24, 55)

# Metadata supplements the existing list-format atlas contract.
DETAILS = {
    "stair_base": {"origin": list(STAIR_ORIGIN), "walkLine": STAIR_PATH,
                   "stepCount": len(STAIR_CENTERS), "risePerStep": STAIR_RISE,
                   "projectedStepPitch": 6, "landingWalkLine": [(x+18, y) for x, y in STAIR_LANDING]},
    "elevator_core_back": {"origin": list(SHAFT_ORIGIN), "doorOrigins": DOOR_ORIGINS},
    "elevator_cab": {"stopOffsets": {stop: (CAB_X, y) for stop, y in CAB_STOPS.items()},
                     "catFeet": CAB_FEET, "travelPx": CAB_STOPS["lower"]-CAB_STOPS["upper"]},
}


def blank(size):
    return Image.new("RGBA", size)


def lamination(draw, x0, x1, y, colors):
    for step, color in enumerate(colors):
        draw.line((x0, y+step, x1, y+step), fill=color)


def edge(draw, points, colors, *, axis="y"):
    for step, color in enumerate(colors):
        if axis == "y":
            points_at_depth = [(x, y+step) for x, y in points]
        else:
            points_at_depth = [(x+step, y) for x, y in points]
        draw.line(points_at_depth, fill=color)


def panel_texture(kind):
    width, height = 64, 32
    y, x = np.mgrid[:height, :width]
    rng = np.random.default_rng({"walnut": 7, "carpet": 14, "marble": 27}[kind])
    noise = rng.normal(0, 1.7, (height, width))
    if kind == "walnut":
        plank = y//8
        tone = (np.array([4, -5, 1, -3])[plank] + np.sin(x*.41+y*.9)*1.8
                + np.sin(y*2.7 + np.sin(x*.17))*2.8 + noise)
        tone[y % 8 == 0] -= 13
        tone[(x + 13*plank) % 32 == 0] -= 5
        color = (126, 78, 48)
    elif kind == "carpet":
        tone = noise + 2*(x % 2) + 2*(y % 2) + (x//8+y//8) % 2 * 3
        color = (72, 77, 101)
    else:
        veins = np.abs(np.sin((x*.66+y*1.5+np.sin(x*.23)*2.5)*.34))
        tone = 2*np.cos(x*.16+y*.24) - 11*np.exp(-veins*13) + noise
        tone[(x + y//16*32) % 32 == 0] -= 11
        tone[y % 16 == 0] -= 11
        color = (202, 179, 157)
    pixels = np.clip(np.asarray(color)+tone[:, :, None], 0, 255).astype("uint8")
    # Keep wrap texels paired so even partial repeats have no abrupt exposure seam.
    pixels[:, -1] = pixels[:, 0]
    pixels[-1] = pixels[0]
    return Image.fromarray(pixels).convert("RGBA")


def inlay(kind):
    size, points = {
        "straight": ((64, 7), [(0, 2), (63, 2)]),
        "vertical": ((7, 32), [(2, 0), (2, 31)]),
        "corner": ((23, 23), [(0, 2), (13, 2), (20, 9), (20, 22)]),
        "curve": ((41, 27), [(0, 2), (8, 2), (14, 3), (20, 6), (27, 11),
                              (33, 17), (37, 24), (40, 24)]),
    }[kind]
    art = blank(size)
    draw = ImageDraw.Draw(art)
    draw.line(points, fill="#775430", width=5, joint="curve")
    draw.line([(x, y+1) for x, y in points], fill="#ac7b40", width=3, joint="curve")
    draw.line(points, fill="#f1cf88", joint="curve")
    return art


def wall_panels(style):
    art = blank((96, 60))
    draw = ImageDraw.Draw(art)
    base, groove, inset, edging = {
        "walnut": ("#694330", "#36252a", "#825535", "#a56c40"),
        "stone": ("#8d7164", "#68524e", "#9d8175", "#ae8e7b"),
        "slate": ("#444859", "#303243", "#555b6b", "#666777"),
    }[style]
    draw.rectangle((0, 0, 95, 59), fill=base)
    for x in range(0, 96, 24):
        draw.rectangle((x+1, 8, x+23, 52), outline=groove)
        draw.line((x+3, 9, x+22, 9, x+22, 51), fill=inset)
    if style == "walnut":
        rng = np.random.default_rng(10)
        for x in rng.integers(2, 95, 56):
            y = int(rng.integers(12, 45))
            draw.line((int(x), y, int(x), y+int(rng.integers(1, 7))), fill="#70492f")
    lamination(draw, 0, 95, 0, (groove, inset, edging, base, groove))
    lamination(draw, 0, 95, 55, (groove, edging, inset, base, groove))
    return art


GIRDER = ("#e2bc7d", "#9d673d", "#6e492f", "#20232d", "#26303e", "#334657",
          "#303b48", "#272b38", "#171b2a", "#181720", "#543624", "#ab7544", "#3f2924")
BRASS = ("#6c4328", "#ffdc88", "#c28d46", "#765035")
GLASS = (140, 192, 206, 44)


def slab(kind):
    width, height, points = {
        "edge": (64, 13, [(0, 0), (63, 0)]),
        "corner": (27, 29, [(0, 15), (15, 0), (26, 0)]),
        "turn": (53, 33, [(0, 0), (8, 0), (38, 20), (52, 20)]),
    }[kind]
    art = blank((width, height))
    edge(ImageDraw.Draw(art), points, GIRDER)
    return art


def soffit():
    art = blank((64, 23))
    draw = ImageDraw.Draw(art)
    for y in range(23):
        draw.line((0, y, 63, y), fill=(30, 20, 31, round(206*(1-y/23)**1.45)))
    return art


def railing(kind):
    width, height, points, posts = {
        "run": (32, 23, [(0, 1), (31, 1)], [0]),
        "corner": (27, 39, [(0, 16), (15, 1), (26, 1)], [0, 1]),
        "turn": (53, 44, [(0, 1), (8, 1), (38, 21), (52, 21)], [0, 2]),
        "foreground": (32, 37, [(0, 1), (31, 1)], [0]),
    }[kind]
    art = blank((width, height))
    draw = ImageDraw.Draw(art)
    for (x, y), (xx, yy) in zip(points, points[1:]):
        draw.polygon(((x, y+3), (xx, yy+3), (xx, yy+19), (x, y+19)), fill=GLASS)
        draw.line((x+1, y+7, xx-1, yy+7), fill=(220, 236, 218, 52))
    edge(draw, [(x, y+17) for x, y in points], ("#49332c", "#dbac67", "#203644"))
    edge(draw, points, BRASS)
    for i in posts:
        x, y = points[i]
        brass_post(draw, x, y, end=19)
    if kind == "foreground":
        lamination(draw, 0, 31, 21, ("#e5a554", "#784727", "#382629", "#684530"))
        draw.rectangle((0, 25, 31, 35), fill="#533524")
        draw.rectangle((2, 26, 29, 33), fill="#754729", outline="#a66b37")
        draw.line((4, 28, 27, 28), fill="#945e36")
        lamination(draw, 0, 31, 34, ("#ab733e", "#3a2823", "#17212f"))
    return art


def brass_post(draw, x, y, end=19):
    draw.line((x, y+1, x, y+end), fill="#4c3129", width=3)
    draw.line((x, y+1, x, y+end-1), fill="#c18d4c")
    draw.line((x-1, y+2, x-1, y+end-2), fill="#f1c982")
    draw.ellipse((x-2, y-1, x+2, y+2), fill="#d1a361", outline="#65452a")
    draw.point((x-1, y), fill="#ffe5a4")
    draw.line((x-2, y+end, x+2, y+end), fill="#775032")


def column(height):
    art = blank((17, height))
    draw = ImageDraw.Draw(art)
    metal = ("#151e2c", "#2d475a", "#557084", "#587785", "#344d60", "#253546",
             "#203040", "#283849", "#2d4254", "#243141", "#152330", "#101922",
             "#0b1725")
    edge(draw, [(2, 3), (2, height-4)], metal, axis="x")
    for y in (0, height-8):
        draw.polygon(((0, y+2), (4, y), (15, y), (16, y+3), (16, y+7),
                      (0, y+7)), fill="#293c4c", outline="#152635")
        lamination(draw, 2, 14, y+2, ("#627b85", "#3c5460", "#203345", "#223140"))
    draw.line((4, 8, 4, height-9), fill="#547081")
    return art


def windows():
    pane = blank((78, 73))
    draw = ImageDraw.Draw(pane)
    draw.rectangle((0, 0, 77, 72), fill=(113, 172, 218, 21))
    draw.polygon(((1, 8), (32, 0), (44, 0), (1, 29)), fill=(182, 229, 249, 27))
    draw.line((1, 32, 50, 2), fill=(221, 242, 251, 20))
    draw.line((1, 69, 77, 69), fill=(32, 54, 72, 75))
    mullion = blank((9, 75))
    edge(ImageDraw.Draw(mullion), [(0, 0), (0, 74)],
         ("#142333", "#4d6f88", "#6292ad", "#27475f", "#233747", "#17293a", "#101f30",
          "#2d485a", "#101c2c"), axis="x")
    beam = blank((64, 9))
    edge(ImageDraw.Draw(beam), [(0, 0), (63, 0)],
         ("#152639", "#446077", "#6b90a2", "#3d556a", "#263a4f", "#1a2c40",
          "#162438", "#243952", "#182331"))
    side = blank((76, 420))
    draw = ImageDraw.Draw(side)
    draw.polygon(((0, 0), (54, 0), (73, 45), (10, 419), (0, 419)),
                 fill=(73, 148, 206, 47))
    for y, x in ((65, 68), (142, 59), (227, 43), (318, 28), (392, 15)):
        edge(draw, [(0, y+31), (x, y)], ("#234357", "#587885", "#23394c", "#142b3e"))
        draw.polygon(((0, y+11), (x-2, y-16), (x-4, y-11), (0, y+20)),
                     fill=(131, 212, 236, 48))
    edge(draw, [(70, 38), (7, 418)], ("#162d40", "#4b778e", "#6d91a2", "#335164",
                                      "#1a2f43", "#142637"), axis="x")
    edge(draw, [(0, 0), (0, 419)], ("#112031", "#274660", "#5f849b", "#28495b"), axis="x")
    return {"window_pane": pane, "window_mullion": mullion, "window_transom": beam,
            "side_glass_left": side, "side_glass_right": ImageOps.mirror(side)}


def city_sides(state):
    # Isolate the city immediately outside the approved side walls. The mask
    # tapers with the room silhouette and stays outside the rooms and floors.
    with Image.open(ART_DIR / "concept2" / f"A-{state}.png") as source:
        reference = source.convert("RGBA")
    width = 138
    left = reference.crop((0, 0, width, reference.height))
    right = ImageOps.mirror(reference.crop((reference.width-width, 0, reference.width, reference.height)))
    sides = {}
    boundary = ((73, 0), (73, 46), (56, 56), (40, 126), (30, 182),
                (21, 245), (12, 310), (6, 367), (3, 410), (3, 431))
    for name, crop in (("left", left), ("right", right)):
        wedge = crop.resize((76, 432), Image.Resampling.LANCZOS)
        mask = Image.new("L", wedge.size)
        ImageDraw.Draw(mask).polygon(((0, 0), *boundary, (0, 431)), fill=255)
        wedge.putalpha(mask)
        sides[f"side_city_{name}_{state}"] = wedge if name == "left" else ImageOps.mirror(wedge)
    return sides


def cove(on, turn=False):
    art = blank((53, 27) if turn else (64, 7))
    palette = ("#5f3c2e", "#cf8137", "#fcd383", "#ffe4a4", "#985b32", "#513a30", "#352832")
    if not on:
        palette = ("#4a332c", "#70513d", "#826747", "#997b56", "#624b3e", "#423138", "#312732")
    points = [(0, 0), (8, 0), (38, 20), (52, 20)] if turn else [(0, 0), (63, 0)]
    edge(ImageDraw.Draw(art), points, palette)
    return art


def stair():
    base = blank(STAIR_SIZE)
    front = blank(STAIR_SIZE)
    draw = ImageDraw.Draw(base)
    bands = ((47, 17), *STAIR_CENTERS[:7], *STAIR_LANDING, *STAIR_CENTERS[7:], (34, 130))
    left = [(x-31, y) for x, y in bands]
    right = [(x+31, y) for x, y in bands]
    draw.polygon([*left, *((x+4, y+5) for x, y in right[::-1])], fill="#48342e")
    for i, ((x, y), (xx, yy)) in enumerate(zip(bands, bands[1:])):
        draw.polygon(((x-31, y), (x+31, y), (xx+31, yy), (xx-31, yy)),
                     fill="#ceb49b" if i % 2 == 0 else "#c6ac97")
        draw.line((x-29, y, x+30, y), fill="#f9dfb9")
        if i in (7, 8, 9):
            continue
        draw.line((xx-29, yy-2, xx+29, yy-2), fill="#e5c4a4")
        draw.line((xx-29, yy-1, xx+29, yy-1), fill="#9b7660")
        draw.point((xx+12+i%6, yy-3), fill="#e0c8b2")
    edge(draw, left, ("#775744", "#af804c", "#ddad71"), axis="x")
    edge(draw, [(x-2, y) for x, y in right], ("#ddad71", "#af804c", "#805738"), axis="x")
    for side, pen in ((left, draw), (right, ImageDraw.Draw(front))):
        rail_line = [(x, max(1, y-18)) for x, y in side]
        for i in (0, 3, 6, 9, 12, 15, 18):
            x, y = rail_line[i]
            brass_post(pen, x, y, end=17)
            if i in (0, 9, 18):
                pen.rectangle((x-3, y+11, x+3, y+18), fill="#a17040", outline="#633e2d")
                pen.line((x-2, y+12, x-2, y+17), fill="#e3aa60")
        edge(pen, rail_line, BRASS)
    return base, front


def core():
    back = blank((78, 246))
    front = blank(back.size)
    draw = ImageDraw.Draw(back)
    draw.rectangle((6, 10, 71, 234), fill=(20, 47, 63, 164), outline="#31546d")
    draw.polygon(((8, 9), (14, 2), (67, 2), (75, 9), (68, 18), (8, 18)),
                 fill="#385970", outline="#152536")
    draw.polygon(((18, 4), (62, 4), (67, 8), (13, 8)), fill="#91aebb")
    for x in (17, 60):
        edge(draw, [(x, 15), (x, 232)], ("#121f29", "#b28e61", "#536777", "#526980"), axis="x")
    for y in (83, 151, 225):
        lamination(draw, 6, 71, y, ("#7598a3", "#486378", "#23374d", "#192b3d"))
    draw = ImageDraw.Draw(front)
    for x in (4, 68):
        edge(draw, [(x, 10), (x, 234)], ("#112339", "#4e687b", "#668796", "#2d485b",
                                          "#24384e", "#1a2b3a"), axis="x")
    for y in (13, 88, 151, 227):
        lamination(draw, 4, 73, y, ("#728695", "#394c5d", "#222e3e", "#334c60"))
    for y in (94, 125):
        draw.polygon(((10, y+19), (67, y), (67, y+6), (10, y+25)),
                     fill=(137, 217, 238, 32))
    draw.line((63, 91, 63, 149), fill=(163, 231, 246, 72))
    draw.polygon(((0, 236), (74, 236), (77, 242), (1, 245)),
                 fill="#263848", outline="#142233")
    draw.line((2, 237, 72, 237), fill="#9d8f72")
    return back, front


def cab(powered):
    art = blank((49, 65))
    glass = blank(art.size)
    draw = ImageDraw.Draw(art)
    draw.rectangle((0, 0, 48, 64), fill="#232a39", outline="#131d2c")
    for y in range(7, 57):
        if powered:
            color = (max(81, 211-2*y), max(59, 149-y), 60+int(y*.22))
        else:
            color = (51+y//7, 61+y//7, 76+y//7)
        draw.line((4, y, 44, y), fill=color)
    draw.rectangle((8, 10, 40, 48), outline="#85704f" if powered else "#56667c")
    draw.line((4, 48, 44, 48), fill="#d69d52" if powered else "#6b6c75", width=2)
    draw.polygon(((4, 53), (44, 53), (47, 61), (1, 61)),
                 fill="#d3a478" if powered else "#657080")
    lamination(draw, 2, 46, 2, ("#547288", "#33465c", "#8c673e", "#ffc570" if powered else "#786955"))
    lamination(draw, 1, 47, 62, ("#d7b37b", "#513c2b", "#132838"))
    draw = ImageDraw.Draw(glass)
    draw.polygon(((2, 20), (45, 6), (45, 11), (2, 25)), fill=(187, 226, 224, 38))
    draw.line((2, 19, 45, 5), fill=(218, 237, 222, 44))
    draw.line((2, 51, 46, 51), fill=(200, 178, 120, 98))
    draw.line((2, 62, 46, 62), fill="#bf945f")
    draw.line((1, 6, 1, 62), fill=(124, 164, 180, 183))
    draw.line((47, 6, 47, 62), fill=(124, 164, 180, 173))
    return art, glass


def doors(night):
    frames = []
    for opening in (0, 7, 15, 22):
        art = blank((56, 65))
        draw = ImageDraw.Draw(art)
        trim = ("#352a27", "#604533", "#d09a5c", "#795333", "#34291f") if night else (
            "#473529", "#946739", "#e6bd78", "#b1814d", "#5b4534")
        for x in (1, 50):
            edge(draw, [(x, 2), (x, 63)], trim, axis="x")
        lamination(draw, 1, 54, 0, (*trim, "#c49867", "#382d2b"))
        lamination(draw, 1, 54, 63, ("#c8a77d", "#47362d"))
        for i in range(22-opening):
            color = (160+3*(i % 6), 103+3*(i % 5), 49+2*(i % 4)) if night else (
                193+4*(i % 6), 141+3*(i % 5), 79+2*(i % 4))
            xx = 6+i
            draw.line((xx, 7, xx, 62), fill=color)
            draw.line((55-xx, 7, 55-xx, 62), fill=color)
        span = 22-opening
        if span:
            draw.line((5+span, 7, 5+span, 62), fill="#ffe0a6" if not night else "#dd9b56")
            draw.line((50-span, 7, 50-span, 62), fill="#603827")
            for y in (8, 59):
                draw.line((6, y, 5+span, y), fill=trim[2])
                draw.line((50-span, y, 49, y), fill=trim[2])
        frames.append(art)
    return tuple(frames)


def indicator(floor, state):
    image = blank((20, 10))
    draw = ImageDraw.Draw(image)
    draw.rounded_rectangle((0, 0, 19, 9), radius=2, fill="#28232a", outline="#9a6b41")
    draw.rectangle((3, 2, 16, 7), fill="#432a2b" if state == "night" else "#454048")
    color = {"day": "#ffdc94", "night": "#ff9d56", "off": "#65534c"}[state]
    digit = ((9, 4), (10, 3), (10, 7)) if floor == 1 else (
        (9, 3), (11, 3), (11, 4), (9, 6), (9, 7), (11, 7))
    draw.line(digit, fill=color)
    return image


def chandelier(small, state):
    # Stepped crystal baskets rendered at their actual sprite resolution.
    w, h = (41, 37) if small else (65, 53)
    image = blank((w, h))
    draw = ImageDraw.Draw(image)
    mid = w//2
    brass = "#ad7636" if state == "off" else "#e0a046"
    cut = "#684935" if state == "off" else "#9d5832"
    glint = {"day": "#ffefb5", "night": "#fff6c8", "off": "#9e8474"}[state]
    draw.ellipse((mid-4, 0, mid+4, 4), fill=brass, outline=cut)
    draw.line((mid, 3, mid, h//3), fill=cut, width=3)
    draw.line((mid, 3, mid, h//3), fill=brass)
    draw.arc((mid-w//3, 7, mid+w//3, h//2+8), 188, 351, fill=brass, width=2)
    y = h//2-2
    for margin, top in ((2, y), (w//7, y+h//5), (w//3, y+h//3)):
        height = max(6, h//5)
        draw.rounded_rectangle((margin, top, w-margin-1, top+height),
                               radius=height//2, fill=cut, outline="#4e3328")
        draw.ellipse((margin, top-3, w-margin-1, top+4), fill=brass, outline=cut)
        draw.arc((margin, top-3, w-margin-1, top+4), 170, 350, fill=glint)
        for j, x in enumerate(range(margin+3, w-margin-2, 3)):
            depth = round(height*(.52+.35*(1-abs(mid-x)/max(1, mid-margin))))
            draw.line((x, top+3, x, top+depth), fill=glint if j % 3 else brass)
        draw.arc((margin+1, top+2, w-margin-2, top+height-1), 8, 172, fill=brass)
    draw.ellipse((mid-2, h-5, mid+2, h-2), fill=brass, outline=cut)
    return image


def sconce(state):
    art = blank((13, 26))
    draw = ImageDraw.Draw(art)
    draw.rounded_rectangle((2, 1, 10, 23), radius=3, fill="#6b442c", outline="#362a2a")
    draw.rectangle((4, 5, 8, 19), fill={"day": "#ffe0a0", "night": "#fff4ba", "off": "#8a7269"}[state])
    draw.line((4, 4, 4, 20), fill="#d59a4b")
    draw.line((8, 4, 8, 20), fill="#a77042")
    for y in (2, 20):
        lamination(draw, 3, 9, y, ("#ffc981", "#9c6434", "#65442e"))
    return art


def flower_border_box():
    w, h = 59, 19
    art = blank((w, h))
    draw = ImageDraw.Draw(art)
    rng = np.random.default_rng(46)
    draw.ellipse((0, h-16, w-1, h-1), fill=(38, 26, 31, 95))
    draw.rounded_rectangle((0, h-16, w-1, h-4), radius=3, fill="#82512f", outline="#452e25")
    draw.line((2, h-11, w-3, h-11), fill="#c99155")
    draw.line((4, h-8, w-4, h-8), fill="#67442d")
    limit = h-10
    leaves = ("#283624", "#3f5529", "#5d6b2a", "#68792c", "#8b9239", "#b2a84e", "#69833b")
    for _ in range(w*h//17):
        x = int(rng.integers(2, w-2))
        crown = int(5*abs(x-w/2)/(w/2))
        y = int(rng.integers(2+crown, limit))
        radius = int(rng.integers(2, 5))
        color = leaves[int(rng.integers(0, len(leaves)))]
        draw.ellipse((x-radius, y-1, x+radius-2, y+2), fill=color)
        if radius >= 4 and y < limit-3:
            draw.point((x+1, y), fill="#c2b768")
    for x in range(10, w-5, 11):
        y = int(rng.integers(max(5, limit-15), limit-3))
        draw.ellipse((x-3, y-2, x+2, y+3), fill="#a79b61")
        for dx, dy in ((0, 0), (2, 1), (-2, 0), (0, -2), (-1, 2)):
            draw.ellipse((x+dx-1, y+dy-1, x+dx+1, y+dy+1), fill="#efe8b0")
        draw.point((x, y), fill="#dfae4d")
    return art


def greenery(name):
    with Image.open(ART_DIR.parent / "source" / "greens" / f"{name}.png") as image:
        return image.convert("RGBA")


def shadow(w, h, peak=124):
    return soft_pool((w//2, h//2), (44, 26, 37), peak=peak, falloff=2.4)


def statue(night):
    with Image.open(ART_DIR / "statue-source.png") as master:
        sprite = master.convert("RGBA").resize((128, 128), Image.Resampling.LANCZOS)
    pixels = np.array(sprite)
    pixels[pixels[:, :, 3] < 10] = 0
    pixels[pixels[:, :, 3] > 249, 3] = 255
    pixels[-1] = 0
    if night:
        y, x = np.mgrid[:128, :128]
        downlight = np.exp(-((x-60)/48)**2-((y-39)/43)**2)
        bounce = np.exp(-((x-62)/50)**2-((y-105)/13)**2)
        pixels[:, :, :3] = np.clip(
            pixels[:, :, :3]*(.88, .79, .73) + downlight[:, :, None]*(26, 15, 1)
            + bounce[:, :, None]*(11, 13, 19), 0, 255).astype("uint8")
    return Image.fromarray(pixels)


def art_groups(prop, tint):
    floors = {}
    for material, grade in (("walnut", (.65, .61, .70)), ("carpet", (.58, .63, .84)),
                            ("marble", (.64, .64, .77))):
        day = panel_texture(material)
        floors[f"mezz_{material}_day"] = day
        floors[f"mezz_{material}_night"] = tint(day, grade)
    for name in ("straight", "vertical", "corner", "curve"):
        day = inlay(name)
        floors[f"marble_inlay_{name}_day"] = day
        floors[f"marble_inlay_{name}_night"] = tint(day, (.70, .67, .79))
    architecture = {}
    for state, grade in (("day", (1, 1, 1)), ("night", (.69, .69, .85))):
        for name, image in {
            **{f"slab_{kind}": slab(kind) for kind in ("edge", "corner", "turn")},
            **{f"balustrade_{kind}": railing(kind) for kind in ("run", "corner", "turn", "foreground")},
            "balustrade_post": post_sprite(),
            "balustrade_end": post_sprite(finial=True),
            "structural_column": column(178),
            "room_post": column(75),
            **windows(),
            **{f"wall_{kind}": wall_panels(kind) for kind in ("walnut", "stone", "slate")},
        }.items():
            architecture[f"{name}_{state}"] = tint(image, grade)
        floor = floors[f"mezz_marble_{state}"]
        art = blank((53, 21))
        art.paste(floor.crop((0, 0, 53, 21)))
        mask = Image.new("L", art.size)
        ImageDraw.Draw(mask).polygon(((0, 0), (8, 0), (38, 20), (52, 20), (52, 0)), fill=255)
        art.putalpha(mask)
        floors[f"mezz_landing_return_{state}"] = art
    architecture["slab_soffit"] = soffit()
    base, front = stair()
    circulation = {
        "stair_base_day": base, "stair_rail_front_day": front,
        "stair_base_night": tint(base, (.77, .73, .83)),
        "stair_rail_front_night": tint(front, (.83, .75, .75)),
    }
    core_back, core_front = core()
    for state, grade in (("day", (1, 1, 1)), ("night", (.65, .75, .93))):
        circulation[f"elevator_core_back_{state}"] = tint(core_back, grade)
        circulation[f"elevator_core_front_{state}"] = tint(core_front, grade)
        for stop in CAB_STOPS:
            circulation[f"elevator_door_{stop}_{state}"] = doors(state == "night")
    for state in ("day", "night", "off"):
        cab_back, cab_glass = cab(state != "off")
        circulation[f"elevator_cab_{state}"] = (tint(cab_back, (.92, .92, .99))
                                                if state == "night" else cab_back)
        if state != "off":
            circulation[f"elevator_cab_glass_{state}"] = cab_glass
        for floor in (1, 2):
            circulation[f"elevator_indicator_floor{floor}_{state}"] = indicator(floor, state)
    lighting = {
        "slab_cove_on": cove(True), "slab_cove_off": cove(False),
        "slab_cove_turn_on": cove(True, turn=True), "slab_cove_turn_off": cove(False, turn=True),
        "slab_cove_pool": soft_pool((31, 9), (255, 146, 53), peak=105, falloff=2.3),
        "chandelier_large_pool": soft_pool((75, 44), (255, 178, 75), peak=101),
        "chandelier_small_pool": soft_pool((45, 34), (255, 176, 83), peak=92),
        "atrium_sconce_pool": soft_pool((24, 30), (255, 165, 82), peak=118),
        "window_bounce_pool": soft_pool((75, 21), (164, 204, 255), peak=77),
        "atrium_reflection_pool": soft_pool((12, 43), (255, 160, 71), peak=104, falloff=2.3),
    }
    for state in ("day", "night", "off"):
        lighting[f"chandelier_large_{state}"] = chandelier(False, state)
        lighting[f"chandelier_small_{state}"] = chandelier(True, state)
        lighting[f"atrium_sconce_{state}"] = sconce(state)
    flower_planter = greenery("flower_planter_day")
    border_box = flower_border_box()
    dressing = {
        "furniture_shadow": shadow(58, 20), "statue_shadow": shadow(136, 36),
        "flower_planter_day": flower_planter,
        "flower_planter_night": tint(flower_planter, (.79, .74, .74)),
        "green_wall_panel_day": greenery("green_wall_panel_day"),
        "green_wall_panel_night": greenery("green_wall_panel_night"),
        "flower_border_box_day": border_box,
        "flower_border_box_night": tint(border_box, (.76, .77, .81)),
    }
    props = {name: prop(name) for name in (
        "boss_bookshelf", "boss_chair", "boss_cat_picture", "boss_plant",
        "bed_blue", "bed_red", "bed_green", "bed_purple", "basket_padded",
        "library_bookshelf", "library_ladder", "library_globe",
        "whiteboard_diagram", "server_rack", "microscope", "test_tubes", "studio_stool",
        "easel_painting", "drafting_table", "leaning_canvases", "wall_swatch_chart",
        "indigo_rug", "indigo_sofa", "lounge_wall_art",
    )}
    exterior = {name: image for state in ("day", "night") for name, image in city_sides(state).items()}
    return {"mezzanine_floors": floors, "mezzanine_structure": architecture,
            "mezzanine_circulation": circulation, "mezzanine_lighting": lighting,
            "mezzanine_dressing": dressing, "mezzanine_furniture": props,
            "mezzanine_city_sides": exterior}


def post_sprite(finial=False):
    image = blank((7, 23))
    draw = ImageDraw.Draw(image)
    brass_post(draw, 3, 1, end=20)
    if finial:
        draw.ellipse((0, 1, 6, 6), fill="#dba55b", outline="#6d4930")
        draw.point((2, 2), fill="#fff0b7")
    return image


def entry_metadata(entry, group):
    name = entry["name"]
    stem = name.rsplit("_", 1)[0] if name.endswith(("_day", "_night", "_off")) else name
    layer, tile = "under-cat", None
    if group in ("mezzanine_floors", "highrise_floors") and not name.startswith("wall_cap"):
        layer = "floor"
    if name.endswith("_pool") or name.startswith("desk_light_") or name == "downlight_halo":
        layer = "emissive"
    if name.startswith(("balustrade_", "side_glass_", "entrance_portal_", "stair_rail_front_", "elevator_core_front_",
                        "elevator_cab_glass_")) or name.startswith(("elevator_door_lower_", "elevator_door_upper_")):
        layer = "over-cat"
    if stem in ("mezz_walnut", "mezz_carpet", "mezz_marble", "polished_concrete", "light_oak",
                "woven_carpet"):
        tile = "xy"
    elif stem in ("slab_edge", "slab_soffit", "slab_cove", "balustrade_run", "balustrade_foreground",
                  "window_pane", "window_transom", "marble_inlay_straight", "wall_walnut",
                  "wall_stone", "wall_slate") or name.startswith("skyline_"):
        tile = "x"
    elif stem in ("window_mullion", "marble_inlay_vertical"):
        tile = "y"
    entry.update(layer=layer, tileable=tile is not None)
    if tile:
        entry["tileAxis"] = tile
    if layer == "emissive":
        entry["blend"] = "lighter"
    if group.startswith("mezzanine_") and layer != "emissive":
        entry["anchor"] = {"x": 0, "y": 0}
        if stem == "elevator_cab":
            entry["anchor"] = dict(zip(("x", "y"), CAB_FEET))
        elif stem == "green_wall_panel":
            entry["anchor"] = dict(zip(("x", "y"), GREEN_WALL_PANEL_ANCHOR))
    if stem in DETAILS:
        entry.update(DETAILS[stem])
