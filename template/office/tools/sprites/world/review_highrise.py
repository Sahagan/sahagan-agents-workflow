"""Build the round-two owner review from the packed art and shipped cat sheets."""
import json
from functools import cache
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont

from highrise_details import FIXTURES

CAT_DIR = Path(__file__).resolve().parents[3] / "web" / "assets" / "sprites"
NEAREST = Image.Resampling.NEAREST
BG = "#151d2b"
CARD = "#27334a"
TEXT = "#f4e4cf"
SUB = "#a8bbd4"


@cache
def cat_manifest():
    return json.loads((CAT_DIR / "manifest.json").read_text())


@cache
def cat_source(name):
    manifest = cat_manifest()
    entry = (manifest["characters"] | manifest["pool"])[name]
    with Image.open(CAT_DIR.parent / entry["sheet"]) as sheet:
        return sheet.convert("RGBA"), entry["anims"]


def cat_frame(sheet, rows, action, phase):
    row = rows[action]
    x, y = phase % row["frames"] * 32, row["row"] * 32
    return sheet.crop((x, y, x+32, y+32))


def cat_ids():
    manifest = cat_manifest()
    return tuple(manifest["characters"] | manifest["pool"])


def label(draw, xy, content, size=16, color=TEXT):
    draw.text(xy, content, fill=color, font=ImageFont.load_default(size))


def panel(size, title, detail):
    canvas = Image.new("RGBA", size, BG)
    draw = ImageDraw.Draw(canvas)
    label(draw, (22, 13), title, 27)
    label(draw, (23, 49), detail, 15, SUB)
    return canvas, draw


def enlarge(canvas, sprite, x, y, scale=2):
    canvas.alpha_composite(sprite.resize((sprite.width*scale, sprite.height*scale), NEAREST), (x, y))


def save_gif(frames, path, duration):
    # Share one palette across all frames so antialiased labels do not shimmer.
    samples = Image.new("RGB", (frames[0].width, frames[0].height*3))
    for i, index in enumerate((0, len(frames)//4, len(frames)//2)):
        samples.paste(frames[index], (0, i*frames[0].height))
    palette = samples.quantize(colors=256)
    indexed = [frame.convert("RGB").quantize(palette=palette, dither=Image.Dither.NONE) for frame in frames]
    indexed[0].save(path, save_all=True, append_images=indexed[1:], duration=duration, loop=0)


def reviews_cats(output):
    for cat in cat_ids():
        sheet, info = cat_source(cat)
        # carry_side is a compatibility alias for the paper row.
        rows = [(name, row) for name, row in info.items() if name != "carry_side"]
        columns, w, h = 6, 143, 95
        canvas, draw = panel((926, 86+5*h), cat,
                             f"{len(rows)} animation rows    /    32 px cells at 2x    /    idle ground line")
        slots = []
        for i, (name, row) in enumerate(rows):
            x, y = 20+i%columns*(w+6), 80+i//columns*h
            draw.rectangle((x, y, x+w, y+h-5), fill=CARD)
            draw.line((x+39, y+64, x+101, y+64), fill="#647388")
            label(draw, (x+7, y+h-29), name, 13)
            label(draw, (x+7, y+5), str(row["frames"]), 12, SUB)
            slots.append((x+39, y+5, name, row))
        frames = []
        for tick in range(72):
            frame = canvas.copy()
            for x, y, name, row in slots:
                step = tick*row["fps"]//20
                index = step % row["frames"] if row["loop"] else min(step, row["frames"]-1)
                enlarge(frame, cat_frame(sheet, info, name, index), x, y)
            frames.append(frame)
        save_gif(frames, output / f"CAT-{cat}.gif", 50)
    print(f"review2/CAT-*.gif: {len(cat_ids())} cats, every physical row")


def review_walk(output):
    cats = cat_ids()
    directions = (("walk_down", "Down", 0, 1), ("walk_up", "Up", 0, -1),
                  ("walk_side", "Right", 1, 0), ("walk_left", "Left", -1, 0))
    w, h = 91, 103
    canvas, draw = panel((100+len(cats)*w+20, 104+len(directions)*h), "Walk cycles",
                         "8 frames at 8 fps / root advances one native pixel each frame / dashed track marks the midpoint")
    for i, cat in enumerate(cats):
        label(draw, (104+i*w, 79), cat.removeprefix("pool-"), 13)
    tiles = []
    for j, (action, title, dx, dy) in enumerate(directions):
        y = 106+j*h
        label(draw, (24, y+37), title, 19)
        for i, cat in enumerate(cats):
            x = 99+i*w
            draw.rectangle((x, y, x+w-4, y+h-7), fill=CARD)
            for xx in range(x+6, x+w-8, 6):
                draw.point((xx, y+78), fill="#67788e")
            for yy in range(y+12, y+h-15, 6):
                draw.point((x+43, yy), fill="#67788e")
            tiles.append((x+11, y+18, cat, action, dx, dy))
    frames = []
    for phase in range(8):
        frame = canvas.copy()
        for x, y, cat, action, dx, dy in tiles:
            sheet, info = cat_source(cat)
            enlarge(frame, cat_frame(sheet, info, action, phase),
                    x+2*(phase-3)*dx, y+2*(phase-3)*dy)
        label(ImageDraw.Draw(frame), (25, 79), f"{phase+1} / 8", 13, SUB)
        frames.append(frame)
    save_gif(frames, output / "WALK-ALL.gif", [130, 120]*4)


# These are native coordinates inside the cards. Each cat draw point is the
# top-left of its 32 px tile, so add (16,30) for its planted anchor.
WORK = (
    ("type", "Computer desk", "hot_desk_day", (29, 23), (38, 28), 2, "polished_concrete"),
    ("bench_sit", "Atrium bench", "atrium_bench", (27, 41), (38, 26), 3, "polished_concrete"),
    ("sleep_bed", "Lounge bed", "bed_blue", (39, 35), (39, 28), 3, "light_oak"),
    ("read", "Library table", "reading_table_unlit", (23, 26), (44, 28), 4, "light_oak"),
    ("paint", "Art studio", "easel_painting", (23, 26), (43, 34), 2, "light_oak"),
    ("lab", "QA bench", "qa_bench_unlit", (14, 23), (36, 29), 3, "woven_carpet"),
)


def repeat(canvas, texture, start_y):
    for y in range(start_y, canvas.height, texture.height):
        for x in range(0, canvas.width, texture.width):
            canvas.alpha_composite(texture, (x, y))


def review_work(art, output, prop):
    def get(name):
        return art[name][0] if name in art else prop(name)

    cats = cat_ids()
    w, h = 221, 152
    canvas, draw = panel((120+len(WORK)*w+6, 107+len(cats)*h),
                         "The office at work and rest",
                         "Every cat on matching furniture at 2x / representative frame from each 8-frame loop")
    for i, (action, title, *_rest) in enumerate(WORK):
        label(draw, (122+i*w, 78), title, 17)
    for j, cat in enumerate(cats):
        label(draw, (12, 115+j*h+65), cat, 13)
        sheet, info = cat_source(cat)
        for i, (action, _, furniture, origin, cat_pos, phase, floor) in enumerate(WORK):
            tile = Image.new("RGBA", (108, 73), "#39445b")
            repeat(tile, get(floor), 36)
            image = get(furniture)
            if action == "type":
                chair = get("task_chair").resize((20, 18), NEAREST)
                tile.alpha_composite(chair, (44, 49))
            tile.alpha_composite(image, origin)
            if action in ("read", "paint", "lab"):
                stool = get("studio_stool").resize((17, 15), NEAREST)
                tile.alpha_composite(stool, (cat_pos[0]+7, cat_pos[1]+22))
            tile.alpha_composite(cat_frame(sheet, info, action, phase), cat_pos)
            if action == "sleep_bed":
                lip = (3, 23, image.width-3, image.height)
                tile.alpha_composite(image.crop(lip), (origin[0]+lip[0], origin[1]+lip[1]))
            if action == "lab":
                tile.alpha_composite(get("microscope"), (68, 21))
            enlarge(canvas, tile, 120+i*w, 110+j*h)
    canvas.convert("RGB").save(output / "WORK-POSES.png")


def review_statue(art, output, scene):
    canvas, draw = panel((1284, 538), "Angpao statue",
                         "Polished solid gold on a dark marble plinth · 128 x 128 sprite · anchor (64, 126)")
    for j, (name, night) in enumerate((("Day", False), ("Night", True))):
        x = 21+j*352
        shot = scene(art, night).crop((236, 148, 404, 315))
        enlarge(canvas, shot, x, 77)
        label(draw, (x+3, 422), f"{name} atrium", 16)
        tile = Image.new("RGBA", (66, 104), CARD if not night else "#20273b")
        statue = art[f"angpao_statue_{name.lower()}"][0]
        tile.alpha_composite(statue.crop((33, 5, 99, 109)))
        closeup_x = 725+j*277
        enlarge(canvas, tile, closeup_x, 77, scale=4)
        label(draw, (closeup_x+3, 503), f"{name} sprite · 4x", 16)
    canvas.convert("RGB").save(output / "STATUE.png")


def review_lights(art, output, add_light):
    canvas, draw = panel((1200, 823), "Switchable room lighting",
                         "Warm surface bounce, pendant and spotlight cones, and cool cyan bench lighting.")
    for i, (name, spec) in enumerate(FIXTURES.items()):
        x, y = 20+i%2*592, 84+i//2*182
        title = name.replace("bankers", "banker’s").replace("_", " ").capitalize()
        label(draw, (x, y), title, 18)
        rx, ry = spec.radius
        label(draw, (x+277, y+1), f"Pool radius {rx} x {ry} px", 14, SUB)
        for j, (night, on) in enumerate(((False, False), (False, True), (True, False), (True, True))):
            tile = Image.new("RGBA", (139, 116), "#615066" if night else "#bd9b7e")
            floor = art["polished_concrete"][0]
            repeat(tile, floor, 55)
            if night:
                dark = Image.new("RGBA", tile.size, (16, 22, 48, 155))
                tile.alpha_composite(dark)
            sprite = art[f"{name}_{'on' if on else 'off'}"][0]
            center = (69, 48 if name in ("pendant", "ceiling_downlight") else 58)
            if on:
                dx, dy = spec.surface
                add_light(tile, art[f"{name}_pool"][0], (center[0]+dx, center[1]+dy), .75 if night else .5)
            tile.alpha_composite(sprite, (center[0]-sprite.width//2, center[1]-sprite.height+2))
            xx = x+j*143
            canvas.alpha_composite(tile, (xx, y+29))
            label(draw, (xx+2, y+151), f"{'Night' if night else 'Day'} / {'on' if on else 'off'}", 13)
    canvas.convert("RGB").save(output / "LIGHTS.png")


def review_skyline(art, output):
    day, night = (art[f"skyline_{state}"][0] for state in ("day", "night"))
    canvas, draw = panel((1198, 717), "One city through the day",
                         "The same pixel grid across both endpoints and the 50% cross-fade")
    for i, (title, image) in enumerate((("Day", day), ("50% cross-fade", Image.blend(day, night, .5)),
                                       ("Night", night))):
        y = 82+i*208
        label(draw, (22, y), title, 15)
        enlarge(canvas, image, 22, y+25)
    canvas.convert("RGB").save(output / "SKYLINE-DAY-NIGHT.png")


def write_reviews(art, output, scene, prop, add_light):
    review_statue(art, output, scene)
    review_lights(art, output, add_light)
    review_skyline(art, output)
    review_work(art, output, prop)
    review_walk(output)
    reviews_cats(output)
    print("review2: STATUE.png, LIGHTS.png, SKYLINE-DAY-NIGHT.png, WORK-POSES.png, WALK-ALL.gif")
