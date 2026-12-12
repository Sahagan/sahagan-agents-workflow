#!/usr/bin/env python3
"""Crop the v1.9 review atlases and build review images with Pillow and NumPy."""
import argparse
import json
from dataclasses import dataclass
from functools import cache
from math import ceil
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw, ImageFont, ImageOps

from review_highrise import cat_source, cat_frame

from highrise_details import (FIXTURES, atrium_ring, desks, fixture_art,
                              remove_fixture, skyline_after_dark, soft_pool)
from mezzanine_art import art_groups as mezzanine_art, entry_metadata, statue
from city_animation import CityLayer, art_groups as city_art
from review_city import write_review as write_city_review
from review_mezzanine import unpack, write_review as write_mezzanine_review

ROOT = Path(__file__).resolve().parent
SOURCE = ROOT / "source"
OUTPUT = ROOT / "v19"
REVIEW = OUTPUT / "review"
REVIEW3 = OUTPUT / "review3"
NEAREST = Image.Resampling.NEAREST
LANCZOS = Image.Resampling.LANCZOS


@dataclass(frozen=True)
class Sprite:
    name: str
    frames: tuple[Image.Image, ...]
    anchor: tuple[int, int]
    fps: int = 0


@cache
def source(name):
    with Image.open(SOURCE / f"{name}.png") as image:
        return image.convert("RGBA")


def crop(name, box, *, alpha_floor=10):
    atlas = source(name)
    left, top, right, bottom = box
    if not (0 <= left < right <= atlas.width and 0 <= top < bottom <= atlas.height):
        raise ValueError(f"{name} crop {box} is outside the {atlas.size} atlas")
    image = atlas.crop(box)
    alpha = np.asarray(image.getchannel("A")).copy()
    alpha[alpha < alpha_floor] = 0
    alpha[alpha >= 248] = 255
    box = Image.fromarray(alpha).getbbox()
    if box is None:
        raise ValueError(f"No foreground in {name} crop")
    image.putalpha(Image.fromarray(alpha))
    return image.crop(box)


def fit(image, size):
    image = ImageOps.contain(image, (size[0]-2, size[1]-2), LANCZOS)
    base = Image.new("RGBA", size)
    base.alpha_composite(image, ((base.width-image.width)//2, base.height-image.height-1))
    return base


def cutouts(source_name, specs):
    return {
        name: fit(crop(source_name, box, alpha_floor=alpha_floor), size)
        for name, size, box, alpha_floor in specs
    }


def flush_edges(image, amount, *, both_axes=False):
    """Blend the two edges toward a common seam, without blurring the interior."""
    pixels = np.array(image).astype(float)
    axes = (0, 1) if both_axes else (1,)
    for axis in axes:
        columns = np.swapaxes(pixels, 0, axis)
        left, right = columns[:amount].copy(), columns[-amount:][::-1].copy()
        weights = np.linspace(.5, 0, amount)[:, None, None]
        columns[:amount] = left*(1-weights) + right*weights
        columns[-amount:] = (right*(1-weights) + left*weights)[::-1]
    return Image.fromarray(np.rint(pixels).astype(np.uint8))


def skylines(size):
    name = "skyline_day"
    image = crop(name, (0, 0, *source(name).size), alpha_floor=200)
    # Grade the finished day grid in place. Extract the same side crop
    # from both states and use identical wrap seams.
    image = image.crop((3, 3, image.width-3, image.height-3)).convert("RGB")
    day = flush_edges(image.resize(size, LANCZOS), 20).convert("RGBA")
    night = flush_edges(skyline_after_dark(day), 10)
    strips = {}
    for name, strip in (("skyline_day", day), ("skyline_night", night)):
        side = strip.crop((size[0]//3, 0, size[0]//3+144, size[1]))
        if not np.array_equal(np.asarray(strip)[:, 0], np.asarray(strip)[:, -1]):
            raise ValueError(f"{name} cannot repeat seamlessly")
        strips[name] = {name: strip, f"{name}_side": flush_edges(side, 12)}
    return strips


def swatch(box):
    image = source("highrise_floors").crop(box).convert("RGB")
    return flush_edges(image.resize((32, 32), LANCZOS), 3, both_axes=True).convert("RGBA")


def glow(sheet, box, size):
    image = crop(sheet, box, alpha_floor=8)
    # Zero the alpha at the borders while preserving the generated light profile.
    result = image.resize((size[0]-4, size[1]-4), LANCZOS)
    base = Image.new("RGBA", size)
    base.alpha_composite(result, (2, 2))
    return base


def hot_desk_at_night(day, powered=True):
    image = tint(day, (.68, .72, .83))
    d = ImageDraw.Draw(image)
    if not powered:
        for left, right in ((13, 23), (28, 38)):
            d.rectangle((left, 5, right, 13), fill="#152438")
            d.line((left, 5, right, 5), fill="#263b50")
        return image
    for x, bright, dim in ((15, "#64dacf", "#328c93"), (30, "#72d5ff", "#4b78aa")):
        d.line((x, 6, x+6, 6), fill=bright)
        d.line((x+1, 8, x+3, 8), fill=dim)
        d.line((x+5, 8, x+8, 8), fill=dim)
        d.line((x+2, 10, x+7, 10), fill=bright)
        d.line((x+1, 12, x+4, 12), fill=dim)
    return image


def load_art():
    groups = skylines((576, 88))
    groups["curtain_wall"] = cutouts("curtain_wall", (
        ("glass_panel_day", (96, 76), (53, 115, 518, 470), 13),
        ("glass_mullion", (12, 76), (1225, 110, 1330, 480), 20),
        ("glass_corner", (24, 72), (205, 550, 374, 950), 20),
        ("glass_sill", (96, 16), (552, 690, 1015, 812), 20),
        ("glass_top_rail", (96, 12), (1040, 695, 1516, 792), 20),
    ))
    glass = groups["curtain_wall"]["glass_panel_day"]
    groups["curtain_wall"]["glass_panel_night"] = tint(glass, (.52, .65, .91))
    groups["elevator"] = elevator()
    groups["highrise_floors"] = {
        "polished_concrete": swatch((85, 110, 480, 500)),
        "light_oak": swatch((580, 110, 966, 495)),
        "woven_carpet": swatch((1054, 109, 1445, 500)),
        **cutouts("highrise_floors", (
            ("wall_cap_horizontal", (64, 16), (54, 710, 552, 891), 20),
            ("wall_cap_vertical", (12, 48), (708, 614, 832, 951), 20),
            ("wall_cap_corner", (16, 16), (1118, 672, 1345, 925), 20),
        )),
    }
    day_desks = cutouts("day_desk", (
        ("hot_desk_day", (52, 44), (86, 184, 558, 594), 18),
        ("boss_desk_day", (72, 58), (598, 145, 1160, 573), 18),
    ))
    hot, boss = desks(day_desks["hot_desk_day"], day_desks["boss_desk_day"])
    groups["night_desk"] = {
        "hot_desk_night": hot_desk_at_night(hot),
        "boss_desk_night": tint(boss, (.71, .71, .84)),
        **cutouts("night_desk", (
            ("task_chair", (28, 34), (1224, 210, 1459, 552), 18),
            ("task_lamp_night", (24, 28), (1220, 646, 1448, 934), 18),
        )),
        "hot_desk_day": hot,
        "boss_desk_day": boss,
        "desk_light_amber": glow("night_desk", (32, 615, 576, 964), (72, 40)),
        "desk_light_cyan": glow("night_desk", (577, 615, 1120, 964), (72, 40)),
        "hot_desk_off": hot_desk_at_night(hot, powered=False),
    }
    groups["work_furniture"] = {
        "reading_table_unlit": remove_fixture(approved_prop("reading_table"), "reading_table"),
        "qa_bench_unlit": remove_fixture(approved_prop("qa_bench"), "qa_bench"),
        "monitor_pool": soft_pool((23, 15), (67, 212, 255), peak=184, falloff=2.2),
    }
    groups["atrium"] = {
        **cutouts("atrium", (
            ("atrium_planter", (92, 110), (87, 35, 440, 465), 15),
            ("atrium_bench", (56, 30), (570, 177, 967, 414), 16),
            ("atrium_plant_teal", (38, 52), (1103, 34, 1440, 462), 15),
            ("atrium_plant_bronze", (36, 58), (115, 548, 407, 978), 15),
            ("ceiling_downlight", (22, 16), (665, 665, 882, 834), 20),
        )),
        "downlight_halo": glow("atrium", (1029, 566, 1522, 953), (76, 48)),
        "atrium_planter_empty": atrium_ring(),
        "angpao_statue_day": statue(False),
        "angpao_statue_night": statue(True),
        "statue_uplight_pool": soft_pool((22, 14), (255, 188, 82), peak=192, falloff=2.2),
    }
    groups["room_lights"] = fixture_art()
    groups.update(mezzanine_art(approved_prop, tint))
    portal = groups["elevator"]["elevator_door"][0].resize((85, 70), NEAREST)
    groups["mezzanine_dressing"].update(
        entrance_portal_day=portal,
        entrance_portal_night=tint(portal, (.93, .91, .97)),
        entrance_portal_off=tint(portal, (.44, .48, .65)),
    )
    return groups


def sprite(name, art):
    animated = isinstance(art, tuple)
    frames = art if animated else (art,)
    box = frames[0].getchannel("A").getbbox()
    size = frames[0].size
    if box is None or any(frame.size != size or not frame.getchannel("A").getbbox()
                          for frame in frames):
        raise ValueError(f"Invalid frame data for {name}")
    anchor = (size[0]//2, box[3]-1)
    if name.startswith("desk_light") or name == "downlight_halo" or name.endswith("_pool"):
        anchor = (size[0]//2, size[1]//2)
    if name.startswith("angpao_statue") or name == "atrium_planter_empty":
        anchor = (64, 126)
    if (fixture := name.rsplit("_", 1)[0]) in FIXTURES and name.endswith(("_on", "_off")):
        anchor = (size[0]//2, size[1]-2)
    return Sprite(name, frames, anchor, fps=8 if animated else 0)


def pack(groups, *, city_only=False):
    entries = []
    art = {}
    for group, sprites in groups.items():
        resources = []
        for name, image in sprites.items():
            if isinstance(image, CityLayer):
                w, h = image.frames[0].size
                if any(frame.size != (w, h) for frame in image.frames):
                    raise ValueError(f"Unregistered city frames for {name}")
                item = Sprite(name, image.frames, (w//2, h-1), image.fps)
                columns = min(len(item.frames), 1728//w)
            else:
                item = sprite(name, image)
                columns = len(item.frames)
            resources.append((item, columns))
        # Keep legacy runs horizontal. The full-width city frames use row-major grids.
        strips = [(item.frames[0].width*columns, item.frames[0].height*ceil(len(item.frames)/columns))
                  for item, columns in resources]
        # Start a new column before large architecture rows exceed a 2048 px texture.
        positions = []
        x, y, column_width, width, height = 1, 1, 0, 0, 0
        for w, h in strips:
            if y+h+1 > 2048:
                x += column_width+2
                y, column_width = 1, 0
            positions.append((x, y))
            column_width = max(column_width, w)
            width, height = max(width, x+w+1), max(height, y+h+1)
            y += h+2
        sheet = Image.new("RGBA", (width, height))
        sheet_name = f"{group}.png"
        for (resource, columns), (x, y) in zip(resources, positions):
            frames = resource.frames
            w, h = frames[0].size
            for index, frame in enumerate(frames):
                row, column = divmod(index, columns)
                sheet.paste(frame, (x+column*w, y+row*h))
            entry = dict(sheet=sheet_name, name=resource.name, x=x, y=y, w=w, h=h,
                         frames=len(frames), fps=resource.fps, loop=False,
                         anchor=dict(zip(("x", "y"), resource.anchor)))
            if group == "room_lights":
                fixture, state = resource.name.rsplit("_", 1)
                spec = FIXTURES[fixture]
                entry.update(fixture=fixture, state=state, overlay=f"{fixture}_pool",
                             radius=list(spec.radius), poolOffset=list(spec.surface), color=list(spec.color))
                if state == "pool":
                    entry["blend"] = "lighter"
            entry_metadata(entry, group)
            city = sprites[resource.name]
            if isinstance(city, CityLayer):
                entry.update(layer=city.layer, loop=len(frames) > 1 or city.scroll != 0,
                             reducedMotionFrame=city.still, tileable=bool(city.role or city.scroll))
                if entry["tileable"]:
                    entry["tileAxis"] = "x"
                if city.role:
                    entry["role"] = city.role
                if city.scroll:
                    entry["scroll"] = city.scroll
                if len(frames) > columns:
                    entry["frameColumns"] = columns
            entries.append(entry)
            art[resource.name] = frames
        sheet.save(OUTPUT / sheet_name)
        print(f"{sheet_name}: {len(resources)} sprites, {sum(len(s.frames) for s, _ in resources)} frames, {width}x{height}")
    manifest = OUTPUT / "highrise.json"
    if city_only:
        existing = json.loads(manifest.read_text(encoding="utf-8"))
        entries = [entry for entry in existing if not entry["sheet"].startswith("city_")] + entries
    manifest.write_text(json.dumps(entries, indent=2)+"\n", encoding="utf-8")
    return art


def check_art(groups):
    statue_day = groups["atrium"]["angpao_statue_day"].getchannel("A")
    statue_night = groups["atrium"]["angpao_statue_night"].getchannel("A")
    if statue_day.tobytes() != statue_night.tobytes():
        raise ValueError("Day and night statue silhouettes differ")
    pools = {name: image for group in groups.values() for name, image in group.items()
             if name.endswith("_pool")}
    for name, image in pools.items():
        alpha = np.asarray(image.getchannel("A"))
        w, h = image.size
        if alpha[[0, -1], :].any() or alpha[:, [0, -1]].any() or alpha[h//2, w//2] == 0:
            raise ValueError(f"Invalid additive falloff for {name}")
    print(f"Art checks passed: registered statue and eight fixtures, {len(pools)} additive pools, "
          "seamless day/night skyline strips")


def elevator():
    frames = [fit(crop("elevator", box, alpha_floor=20), (72, 72))
              for box in ((51, 135, 404, 500), (460, 135, 810, 500),
                          (864, 135, 1213, 500), (1263, 135, 1624, 500))]
    # Keep the enclosure, header and lanterns pixel-identical through the animation.
    # Only the rect inside the doorway comes from the corresponding source frame.
    interior = (14, 13, 58, 70)
    registered = [frames[0]]
    for frame in frames[1:]:
        base = frames[0].copy()
        base.paste(frame.crop(interior), interior[:2])
        registered.append(base)
    return {
        "elevator_door": tuple(registered),
        **cutouts("elevator", (
            ("elevator_indicator_day", (28, 20), (285, 662, 500, 830), 20),
            ("elevator_indicator_night", (28, 20), (727, 663, 957, 830), 20),
            ("elevator_lobby_sign", (20, 26), (1187, 628, 1367, 861), 20),
        )),
    }


@cache
def approved():
    return {entry["name"]: entry
            for entry in json.loads((ROOT / "sheets.json").read_text(encoding="utf-8"))}


@cache
def approved_prop(name):
    entry = approved()[name]
    x, y, w, h = (entry[key] for key in ("x", "y", "w", "h"))
    with Image.open(ROOT / entry["sheet"]) as sheet:
        return sheet.convert("RGBA").crop((x, y, x+w, y+h))


def tint(image, rgb):
    pixels = np.asarray(image).copy()
    pixels[:, :, :3] = np.clip(np.rint(pixels[:, :, :3]*rgb), 0, 255)
    return Image.fromarray(pixels)


def add_light(scene, sprite, center, strength):
    x, y = center[0]-sprite.width//2, center[1]-sprite.height//2
    left, top = max(0, x), max(0, y)
    right, bottom = min(scene.width, x+sprite.width), min(scene.height, y+sprite.height)
    if left >= right or top >= bottom:
        return
    pixels = np.asarray(scene.crop((left, top, right, bottom))).copy()
    light = np.asarray(sprite.crop((left-x, top-y, right-x, bottom-y)), dtype=float)
    intensity = light[:, :, 3:4] * (strength/255)
    pixels[:, :, :3] = np.clip(pixels[:, :, :3] + light[:, :, :3]*intensity, 0, 255)
    scene.paste(Image.fromarray(pixels), (left, top))


def preview(art, night, powered=True):
    scene = Image.new("RGBA", (640, 360))
    mode = "night" if night else "day"

    def get(name, frame=0):
        return art[name][frame] if name in art else approved_prop(name)

    def put(name, x, y, *, frame=0, size=None, flip=False, grade=None):
        image = get(name, frame)
        if size:
            image = image.resize(size, NEAREST)
        if flip:
            image = ImageOps.mirror(image)
        if grade:
            image = tint(image, grade)
        scene.alpha_composite(image, (x, y))

    def tile(name, box, grade=None):
        tile_image = get(name)
        if grade:
            tile_image = tint(tile_image, grade)
        left, top, right, bottom = box
        w, h = tile_image.size
        for y in range(top, bottom, h):
            for x in range(left, right, w):
                scene.alpha_composite(tile_image.crop((0, 0, min(w, right-x), min(h, bottom-y))),
                                      (x, y))

    def light(name, x, y, strength, size=None):
        image = get(name)
        if size:
            image = image.resize(size, LANCZOS)
        add_light(scene, image, (x, y), strength)

    def partition(x, y, length, vertical=False):
        name = "wall_cap_vertical" if vertical else "wall_cap_horizontal"
        trim = get(name)
        if vertical:
            trim = trim.transpose(Image.Transpose.TRANSPOSE)
        # Stretch the long center and keep the two finished ends at their scale.
        end = 5
        rail = Image.new("RGBA", (length, trim.height))
        rail.paste(trim.crop((0, 0, end, trim.height)), (0, 0))
        middle = trim.crop((end, 0, trim.width-end, trim.height))
        rail.paste(middle.resize((length-2*end, trim.height), NEAREST), (end, 0))
        rail.paste(trim.crop((trim.width-end, 0, trim.width, trim.height)), (length-end, 0))
        if vertical:
            rail = rail.transpose(Image.Transpose.TRANSPOSE)
        scene.alpha_composite(rail, (x, y))

    def cat(name, x, y, action="idle", phase=0, mirror=False):
        sheet, rows = cat_source(name)
        image = cat_frame(sheet, rows, action, phase)
        if night:
            image = tint(image, (.78, .77, .90))
            if powered and action == "type":
                # Put cyan light on the head and upper paws as well as the desk.
                add_light(image, get("monitor_pool"), (16, 15), .29)
        scene.alpha_composite(ImageOps.mirror(image) if mirror else image, (x, y))

    def pool(name, x, y, strength, *, near=False):
        if powered:
            dx, dy = FIXTURES[name].surface
            exposure = strength * (1 if night else .49)
            light(f"{name}_pool", x+dx, y+dy, exposure,
                  (47, 26) if near else None)

    def fixture(name, x, y):
        state = "on" if powered else "off"
        image = get(f"{name}_{state}")
        put(f"{name}_{state}", x-image.width//2, y-image.height+2)

    def wall(x, y, w, grade):
        tile("light_oak", (x, y, x+w, y+27), grade)
        d = ImageDraw.Draw(scene)
        d.line((x, y, x+w-1, y), fill="#766052" if not night else "#493948")
        d.line((x, y+26, x+w-1, y+26), fill="#886b56" if not night else "#4c3a47")
        for tx in range(x+7, x+w-2, 9):
            d.line((tx, y+2, tx, y+25), fill="#765544" if not night else "#4d3a43")

    def shadow(x, y, w, h):
        stamp = Image.new("RGBA", (w, h))
        ImageDraw.Draw(stamp).ellipse((0, 0, w-1, h-1), fill=(22, 16, 31, 68))
        scene.alpha_composite(stamp, (x, y))

    # One view down the side avoids repeating the sky below the horizon.
    side = get(f"skyline_{mode}_side").resize((589, 360), LANCZOS)
    scene.alpha_composite(side.crop((120, 0, 160, 360)), (0, 0))
    scene.alpha_composite(side.crop((410, 0, 450, 360)), (600, 0))
    strip = get(f"skyline_{mode}").resize((576, 76), LANCZOS)
    sky = strip.crop((0, 0, strip.width, 1)).resize((strip.width, 5), NEAREST)
    backdrop = Image.new("RGBA", (640, 93))
    for x in (0, strip.width):
        backdrop.alpha_composite(strip, (x, 5))
        backdrop.alpha_composite(sky, (x, 0))
    scene.alpha_composite(backdrop.crop((15, 0, 625, 93)), (15, 0))
    for x in range(10, 630, 78):
        put(f"glass_panel_{mode}", x, 0, size=(80, 82))
    for x in (9, 614):
        put("glass_corner", x, 2)
        for y in (75, 153, 231, 309):
            put("glass_mullion", x+3, y, size=(11, 80))

    concrete_grade = (.42, .45, .63) if night else (1.06, 1.05, 1.03)
    oak_grade = (.55, .51, .66) if night else (1.13, 1.12, 1.10)
    carpet_grade = (.63, .68, .94) if night else (1.25, 1.26, 1.40)
    tile("polished_concrete", (26, 77, 614, 360), concrete_grade)
    for box in ((26, 79, 614, 150), (410, 173, 614, 272), (410, 271, 614, 346)):
        tile("light_oak", box, oak_grade)
    for box in ((26, 173, 236, 272), (26, 271, 236, 346)):
        tile("woven_carpet", box, carpet_grade)
    tile("woven_carpet", (267, 311, 373, 360), carpet_grade)
    for x in range(23, 611, 74):
        put("glass_sill", x, 71, size=(78, 11))
    if not night:
        # A broad reflection from the wall of glass glazes the pale lobby floor.
        light("ceiling_downlight_pool", 320, 149, .26, (440, 52))
    for x in (18, 610):
        for y in (75, 143, 211, 279):
            put("glass_mullion", x, y, size=(12, 84))

    wall_grade = (.48, .49, .65) if night else (.91, .80, .73)
    wall(26, 79, 588, wall_grade)
    wall(26, 173, 210, wall_grade)
    wall(410, 173, 204, wall_grade)
    wall(410, 273, 204, wall_grade)
    wall(26, 273, 210, (.37, .44, .61) if night else (.72, .78, .89))
    wood_trim = (.82, .76, .88) if night else (1.06, 1.02, .97)
    fabric_grade = (.78, .80, .98) if night else (1.14, 1.12, 1.19)
    green_grade = (.76, .85, .93) if night else (1.03, 1.11, 1.00)

    for room in range(4):
        x = 26+147*room
        if night and powered:
            light("boss_lamp_pool", x+58, 104, .48, (116, 51))
            light("boss_lamp_pool", x+58, 137, .46, (171, 39))
        pool("boss_lamp", x+56, 119, .53)
        shadow(x+33, 130, 79, 13)
        put("boss_bookshelf", x+9, 79, size=(27, 37), grade=wood_trim)
        put("atrium_plant_bronze", x+5, 117, size=(17, 24), grade=green_grade)
        frame = ImageDraw.Draw(scene)
        frame.rectangle((x+118, 85, x+132, 96), fill="#513429", outline="#ab7449")
        frame.rectangle((x+120, 87, x+130, 94), fill="#ba8f6f")
        frame.polygon(((x+122, 92), (x+122, 88), (x+124, 90), (x+127, 90),
                       (x+129, 88), (x+129, 92), (x+128, 94), (x+123, 94)), fill="#57414a")
        put(f"boss_desk_{mode}", x+39, 83)
        put(("bed_blue", "bed_red", "bed_green", "bed_purple")[room], x+108, 115, grade=fabric_grade)
        pool("boss_lamp", x+56, 113, .67, near=True)
        fixture("boss_lamp", x+56, 114)
        if room > 0:
            partition(x-4, 76, 77, vertical=True)
        put("partition_horizontal", x+5, 143, size=(40, 12))
        put("partition_horizontal", x+98, 143, size=(45, 12))
    cat("angpao", 91, 115)
    cat("bonus", 377, 116, mirror=True)

    partition(26, 166, 210)
    partition(404, 166, 210)
    for x, length in ((26, 143), (194, 41), (404, 114), (544, 70)):
        partition(x, 263, length)
    for x in (226, 400):
        for y, length in ((170, 47), (243, 28), (298, 48)):
            partition(x, y, length, vertical=True)
    partition(504, 172, 71, vertical=True)

    for x in (71, 128, 185, 444, 565):
        pool("pendant", x, 185, .69)
        fixture("pendant", x, 185)
    for x in (76, 146, 199):
        pool("lab_bench_light", x, 306, .32)
    pool("easel_spotlight", 435, 201, .48)
    pool("bankers_lamp", 567, 233, .42)
    if night and powered:
        light("floor_lamp_pool", 570, 282, .38, (116, 66))
        light("floor_lamp_pool", 575, 323, .33, (136, 39))
    pool("floor_lamp", 568, 305, .65)

    put("whiteboard_diagram", 29, 175, size=(34, 17), grade=wood_trim)
    put("server_rack", 205, 183, size=(22, 34))
    desk = f"hot_desk_{mode}" if powered else "hot_desk_day"
    desk_grade = (.68, .72, .83) if night and not powered else None
    for row, y in enumerate((190, 222)):
        for col, x in enumerate((36, 93, 150)):
            shadow(x+1, y+32, 49, 5)
            put(desk, x, y, size=(50, 35), grade=desk_grade)
            pool("desk_lamp", x+7, y+19, .62, near=True)
            if powered:
                light("monitor_pool", x+26, y+17, .72 if night else .13)
            fixture("desk_lamp", x+8, y+19)
            if (row, col) in ((0, 2), (1, 0)):
                cat("taifoon" if row == 0 else "timsum", x+9, y+5, "type", row+2)
            else:
                put("task_chair", x+15, y+20, size=(20, 19), grade=fabric_grade)
    put("qa_bench_unlit", 40, 282, size=(94, 47), grade=wood_trim)
    put("qa_bench_unlit", 129, 282, size=(91, 47), grade=wood_trim)
    for x in (58, 155):
        pool("lab_bench_light", x, 304, .48, near=True)
        fixture("lab_bench_light", x, 303)
    put("microscope", 183, 281, size=(18, 22))
    cat("phayu", 123, 306, "lab", 3)

    put("atrium_plant_teal", 483, 176, size=(19, 26), grade=green_grade)
    put("easel_painting", 415, 188, grade=wood_trim)
    put("drafting_table", 457, 209, grade=wood_trim)
    put("wall_swatch_chart", 457, 175, size=(33, 19), grade=wood_trim)
    pool("easel_spotlight", 424, 195, .45, near=True)
    fixture("easel_spotlight", 424, 195)
    cat("timsum", 440, 202, "paint", 3)
    put("library_bookshelf", 530, 175, size=(66, 43), grade=wood_trim)
    put("library_ladder", 535, 183, size=(16, 37), grade=wood_trim)
    put("reading_table_unlit", 534, 214, grade=wood_trim)
    pool("bankers_lamp", 551, 228, .52, near=True)
    fixture("bankers_lamp", 551, 228)
    cat("angpao", 563, 218, "read", 4)
    put("indigo_rug", 479, 285, size=(73, 61), grade=fabric_grade)
    put("indigo_sofa", 480, 277, grade=fabric_grade)
    put("atrium_plant_teal", 597, 273, size=(20, 29), grade=green_grade)
    fixture("floor_lamp", 568, 305)
    for name, x, y in (("bed_blue", 418, 279), ("bed_red", 418, 313),
                       ("bed_green", 448, 313), ("bed_purple", 577, 311)):
        shadow(x+2, y+19, 30, 11)
        put(name, x, y, grade=fabric_grade)
        if name == "bed_red":
            cat("bonus", x+1, y-4, "sleep_bed", 2)
    cat("bonus", 523, 283, "sit_sofa", mirror=True)

    for x, y in ((259, 179), (382, 179), (267, 257), (372, 257), (320, 306)):
        pool("ceiling_downlight", x, y, .54)
    for x in (259, 382):
        fixture("ceiling_downlight", x, 179)
    put("atrium_plant_teal", 232, 180, size=(31, 42), grade=green_grade)
    put("atrium_plant_bronze", 383, 180, size=(31, 47), grade=green_grade)
    shadow(258, 222, 124, 56)
    put("atrium_planter_empty", 256, 151, grade=green_grade if not night else (.73, .72, .89))
    put(f"angpao_statue_{mode if powered else 'day'}", 256, 151,
        grade=(.52, .56, .74) if night and not powered else None)
    if powered:
        for x in (300, 340):
            light("statue_uplight_pool", x, 253, .58 if night else .14)
    put("atrium_bench", 242, 244, size=(40, 22), grade=wood_trim)
    put("atrium_bench", 358, 244, size=(40, 22), grade=wood_trim)
    cat("taifoon", 365, 225, "bench_sit", 3)
    put("atrium_plant_bronze", 253, 302, size=(28, 44), grade=green_grade)
    put("atrium_plant_teal", 359, 303, size=(28, 41), grade=green_grade)
    put("elevator_door", 284, 281, frame=3 if night else 0)
    put(f"elevator_indicator_{mode}", 306, 275)
    put("elevator_lobby_sign", 363, 281, size=(15, 20))
    return scene


def write_previews(art):
    for mode, night, powered in (("DAY", False, True), ("NIGHT", True, True),
                                 ("NIGHT-OFF", True, False)):
        image = preview(art, night, powered)
        image.resize((1280, 720), NEAREST).save(REVIEW3 / f"SCENE-{mode}.png")
        print(f"review3/SCENE-{mode}.png: 1280×720")


def heading(draw, title, detail):
    draw.text((29, 19), title, fill="#faf3e5", font=ImageFont.load_default(26))
    draw.text((30, 53), detail, fill="#c0c8d8", font=ImageFont.load_default(15))


def write_door_review(art):
    frames = art["elevator_door"]
    # The same ground and neutral skirt let the door movement read at 2x.
    plates = []
    for frame in frames:
        plate = Image.new("RGBA", (204, 195), "#242d43")
        floor = art["polished_concrete"][0].resize((64, 64), NEAREST)
        for x in range(0, 204, 64):
            plate.alpha_composite(floor, (x, 154))
        door = frame.resize((144, 144), NEAREST)
        plate.alpha_composite(door, (30, 14))
        plates.append(plate)
    panel = Image.new("RGBA", (910, 404), "#151c2b")
    draw = ImageDraw.Draw(panel)
    heading(draw, "Elevator door", "Opening sequence · 72 x 72 native pixels · 8 fps")
    for i, label in enumerate(("Closed", "Opening", "Opening wider", "Open")):
        x = 25 + 218*i
        panel.alpha_composite(plates[i], (x, 84))
        draw.text((x+4, 291), label, font=ImageFont.load_default(16), fill="#faf3e5")
    for x, name, label in ((30, "elevator_indicator_day", "Day indicator"),
                           (256, "elevator_indicator_night", "Night indicator"),
                           (484, "elevator_lobby_sign", "Lobby sign")):
        art_sample = art[name][0]
        sample = art_sample.resize((2*art_sample.width, 2*art_sample.height), NEAREST)
        panel.alpha_composite(sample, (x, 329))
        draw.text((x+67, 344), label, font=ImageFont.load_default(16), fill="#c0c8d8")
    panel.convert("RGB").save(REVIEW / "DOOR-ANIM.png")
    order = [0, 1, 2, 3, 2, 1]
    gif = [plates[i].convert("RGB") for i in order]
    gif[0].save(REVIEW / "door.gif", save_all=True, append_images=gif[1:],
                duration=[700, 125, 125, 700, 125, 125], loop=0, disposal=2)
    print("review/DOOR-ANIM.png and review/door.gif: 4 opening frames, reverse to close")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--city-only", action="store_true", help="Build only the city animation sheets and review6")
    args = parser.parse_args()
    if args.city_only:
        _, approved_art = unpack(OUTPUT)
        day, night = (approved_art[f"skyline_{mode}"][0] for mode in ("day", "night"))
    else:
        groups = load_art()
        check_art(groups)
        day, night = (groups[f"skyline_{mode}"][f"skyline_{mode}"] for mode in ("day", "night"))
    cleaned_night = flush_edges(skyline_after_dark(day, traffic=False, stars=False, moon=False), 10)
    city = city_art(day, night, cleaned_night, flush_edges)
    if args.city_only:
        pack(city, city_only=True)
        write_city_review(OUTPUT, city)
        return
    groups.update(city)
    art = pack(groups)
    write_mezzanine_review(OUTPUT, tint, add_light)
    write_city_review(OUTPUT, city)
    print(f"highrise.json: {len(art)} entries across {len(groups)} review sheets")


if __name__ == "__main__":
    main()
