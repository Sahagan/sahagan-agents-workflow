#!/usr/bin/env python3
"""Build Agent Office v1.8.0 atlases and review images from the generated source art.

Run with Python 3, Pillow and NumPy. All coordinates are native sprite pixels.
"""
import json
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw, ImageFilter, ImageFont, ImageOps

ROOT = Path(__file__).resolve().parent
SOURCE = ROOT / "source"
NN = Image.Resampling.NEAREST
INK = (19, 17, 37, 255)
NIGHT = "#101831"
REGISTRY = {}
ATLASES = {}
SOURCES = {}


def rgba(w, h):
    return Image.new("RGBA", (w, h))


def load(name):
    if name not in SOURCES:
        SOURCES[name] = Image.open(SOURCE / (name + ".png")).convert("RGBA")
    return SOURCES[name]


def crop_cell(sheet, index, cols, rows):
    image = load(sheet)
    col, row = index % cols, index // cols
    x, y = image.size
    cell = image.crop((round(col*x/cols), round(row*y/rows),
                       round((col+1)*x/cols), round((row+1)*y/rows)))
    if sheet == "coding":
        # The generated coding atlas has a neutral semitransparent halo outside its ink.
        px = np.asarray(cell)
        a = px[:, :, 3]
        light = px[:, :, :3].min(axis=2)
        chroma = px[:, :, :3].max(axis=2)-light
        external = (a < 233) | ((light > 131) & (chroma < 39))
        flood = ImageOps.expand(Image.fromarray((~external).astype(np.uint8)*255), 1)
        ImageDraw.floodfill(flood, (0, 0), 127)
        mask = np.where(np.asarray(flood)[1:-1, 1:-1] == 127, 0, a)
        cell.putalpha(Image.fromarray(mask))
    return cell


def cut(image):
    """Use fully opaque foreground pixels and discard detached specks outside the art."""
    pixels = np.asarray(image)
    a = pixels[:, :, 3]
    border = np.concatenate([a[0], a[-1], a[:, 0], a[:, -1]])
    if np.median(border) >= 159:
        rgb = pixels[:, :, :3].astype(np.int16)
        light = rgb.min(axis=2)
        chroma = rgb.max(axis=2)-light
        background = (light > 128) & (chroma < 47)
        flood = ImageOps.expand(Image.fromarray((~background).astype(np.uint8)*255), 1)
        ImageDraw.floodfill(flood, (0, 0), 127)
        bg = np.asarray(flood)[1:-1, 1:-1] == 127
        a = np.where(bg, 0, a)
    threshold = 159 if np.median(border) >= 159 else 210
    alpha = Image.fromarray(np.where(a >= threshold, 255, 0).astype(np.uint8))
    # Use the primary silhouette to exclude art crossing a neighboring cell boundary.
    mask = alpha.copy()
    mask.thumbnail((160, 160), NN)
    components = []
    while mask.getbbox():
        left, top, right, _ = mask.getbbox()
        x = next(x for x in range(left, right) if mask.getpixel((x, top)))
        ImageDraw.floodfill(mask, (x, top), 128)
        mark = mask.point(lambda v: 255 if v == 128 else 0)
        box = mark.getbbox()
        if box:
            components.append((mark.histogram()[255], box))
        mask.paste(0, mask=mark)
    if components:
        size, box = max(components)
        if size > 5:
            factor = (alpha.width/mask.width, alpha.height/mask.height)
            left, top, right, bottom = box
            guard = 3
            bounds = (max(0, round((left-guard)*factor[0])),
                      max(0, round((top-guard)*factor[1])),
                      min(alpha.width, round((right+guard)*factor[0])),
                      min(alpha.height, round((bottom+guard)*factor[1])))
            limited = Image.new("L", alpha.size)
            limited.paste(alpha.crop(bounds), bounds[:2])
            alpha = limited
    image = image.copy()
    image.putalpha(alpha)
    box = alpha.getbbox()
    if not box:
        raise ValueError("Empty source cutout")
    return image.crop(box)


def outline(image, diagonals=False):
    mask = image.getchannel("A")
    if diagonals:
        mask = mask.filter(ImageFilter.MaxFilter(3))
    else:
        a = np.asarray(mask)
        pad = np.pad(a, 1)
        h, w = a.shape
        mask = Image.fromarray(np.maximum.reduce([
            a, pad[:-2, 1:w+1], pad[2:, 1:w+1], pad[1:h+1, :-2], pad[1:h+1, 2:]
        ]))
    base = Image.new("RGBA", image.size, INK)
    base.putalpha(mask)
    base.alpha_composite(image)
    return base


def fit(image, w, h, *, stretch=False, margin=2, stroke=True):
    image = cut(image)
    if stretch:
        image = image.resize((w-2*margin, h-2*margin), NN)
    else:
        image = ImageOps.contain(image, (w-2*margin, h-2*margin), NN)
    canvas = rgba(w, h)
    canvas.alpha_composite(image, ((w-image.width)//2, h-margin-image.height))
    return outline(canvas) if stroke else canvas


def asset(sheet, name, image, fps=0, anchor=None, loop=None):
    frames = [image] if isinstance(image, Image.Image) else image
    w, h = frames[0].size
    assert all(frame.size == (w, h) for frame in frames)
    if anchor is None:
        anchor = (w//2, frames[0].getbbox()[3]-1)
    REGISTRY.setdefault(sheet, []).append(
        (name, frames, fps, fps > 0 if loop is None else loop, anchor)
    )


def atlas_asset(sheet, index, cols, rows, name, w, h, **kwargs):
    image = fit(crop_cell(sheet, index, cols, rows), w, h, **kwargs)
    asset(sheet, name, image)
    return image


def glow(w, h, center, spread, levels, color, rounded=True):
    yy, xx = np.indices((h, w))
    fx, fy = np.abs(xx-center[0])/spread[0], np.abs(yy-center[1])/spread[1]
    distance = np.hypot(fx, fy) if rounded else (fx**5 + fy**5)**.2
    steps = np.ceil(np.maximum(0, 1-distance) * len(levels)).astype(int)
    arr = np.zeros((h, w, 4), np.uint8)
    arr[:, :, :3] = color
    arr[:, :, 3] = np.take([0, *levels], steps)
    return Image.fromarray(arr)


def quantize_rgba(image, max_colors=48, reserved=()):
    # Reserve exact emissive alpha steps. Keep each solid silhouette strictly binary.
    arr = np.asarray(image).copy()
    alpha = arr[:, :, 3]
    solid = alpha == 255
    partial = (alpha > 0) & (alpha < 255)
    arr[alpha == 0] = 0
    specials = len(np.unique(arr[partial], axis=0))
    if solid.any():
        colors = max_colors - specials - 1
        rgb = arr[solid, :3]
        # Bucket by hue before quantizing so small violet or green accents survive.
        ink = np.all(rgb == np.array(INK[:3], dtype=np.uint8), axis=1)
        hsv_sample = np.asarray(Image.fromarray(rgb[None, :, :]).convert("HSV"))[0]
        hue, sat, light = hsv_sample.T.astype(int)
        hue_groups = np.digitize(hue, [11, 27, 43, 62, 110, 142, 174, 201, 234, 249])
        groups = np.where((sat < 45) | (light < 33), 11, hue_groups)
        labels, frequencies = np.unique(groups[~ink], return_counts=True)
        capacity = colors-1-len(reserved)
        allocation = np.ones(len(labels), dtype=int)
        weights = np.sqrt(frequencies)
        for _ in range(capacity-len(labels)):
            allocation[np.argmax(weights/(allocation+1))] += 1
        palette = [INK[:3], *reserved]
        for label, limit in zip(labels, allocation):
            mask = (~ink) & (groups == label)
            block = rgb[mask]
            width = min(512, len(block))
            pad = (-len(block)) % width
            sample = np.pad(block, ((0, pad), (0, 0)), mode="edge").reshape(-1, width, 3)
            q = Image.fromarray(sample).quantize(colors=int(limit), method=Image.Quantize.MEDIANCUT,
                                                   dither=Image.Dither.NONE).convert("RGB")
            palette.extend(color for _, color in q.getcolors(256))
        choices = np.asarray(palette, dtype=np.int32)
        mapped = np.empty_like(rgb)
        for start in range(0, len(rgb), 8192):
            stop = start+8192
            block = rgb[start:stop].astype(np.int32)
            differences = block[:, None, :] - choices[None, :, :]
            squared = differences*differences
            distances = squared[:, :, 0]*3 + squared[:, :, 1]*5 + squared[:, :, 2]*2
            mapped[start:stop] = choices[distances.argmin(axis=1)]
        arr[solid, :3] = mapped
    output = Image.fromarray(arr)
    assert len(output.getcolors(max_colors)) <= max_colors
    return output


def pack():
    manifest = []
    for sheet, entries in REGISTRY.items():
        if sheet in ("tree", "tree_small"):
            width = entries[0][1][0].width*len(entries[0][1])
        elif sheet == "floors_walls":
            width = 144
        else:
            width = min(384, sum(frames[0].width*len(frames)+2 for _, frames, *_ in entries))
        x = y = row_height = used_width = 0
        placed = []
        for name, frames, fps, loop, (ax, ay) in entries:
            w, h = frames[0].size
            strip = w*len(frames)
            if x and x+strip > width:
                x, y, row_height = 0, y+row_height+2, 0
            manifest.append(dict(sheet=sheet+".png", name=name, x=x, y=y, w=w, h=h,
                                 frames=len(frames), fps=fps, loop=loop, anchor=dict(x=ax, y=ay)))
            placed.extend((frame, x+w*i, y) for i, frame in enumerate(frames))
            used_width = max(used_width, x+strip)
            x += strip+2
            row_height = max(row_height, h)
        atlas = rgba(used_width, y+row_height)
        for frame, px, py in placed:
            atlas.alpha_composite(frame, (px, py))
        fixed = set()
        if sheet == "exterior":
            for _, frames, *_ in entries[:2]:
                fixed.update(color[:3] for _, color in frames[0].getcolors(6))
        atlas = quantize_rgba(atlas, reserved=sorted(fixed))
        atlas.save(ROOT / (sheet+".png"), optimize=True)
        ATLASES[sheet+".png"] = atlas
    (ROOT / "sheets.json").write_text(json.dumps(manifest, indent=2)+"\n")
    return manifest


def get_frame(sprite, index=0):
    x = sprite["x"] + sprite["w"]*index
    y = sprite["y"]
    return ATLASES[sprite["sheet"]].crop((x, y, x+sprite["w"], y+sprite["h"]))


def bed_sprites():
    sheet = "beds"
    names = ("bed_blue", "bed_red", "bed_green", "bed_purple",
             "basket_low", "basket_padded", "bed_bunk", "cat_tree")
    for i, name in enumerate(names):
        w, h = ((32, 48), (48, 64))[i-6] if i >= 6 else (32, 32)
        atlas_asset(sheet, i, 4, 2, name, w, h)


def partition(w, h, kind, reference):
    im = rgba(w, h)
    d = ImageDraw.Draw(im)
    dark = "#21182e"
    palette = reference.getcolors(1024) or []
    pick = lambda pred, fallback: next(
        (rgb for _, rgb in sorted(palette, reverse=True) if rgb[3] == 255 and pred(*rgb[:3])), fallback
    )
    gold = pick(lambda r,g,b: r > 147 and g > 85 and r > b*1.7, "#c78b41")
    wood = pick(lambda r,g,b: 65 < r < 139 and r > g*1.25 and r > b*1.1, "#7a4632")
    glass = "#45547c"
    sheen = "#68739a"

    def panel(box, vertical=False):
        x1, y1, x2, y2 = box
        d.rectangle(box, fill=wood, outline=dark)
        d.rectangle((x1+2, y1+2, x2-2, y2-2), fill=glass)
        if vertical:
            d.line((x1+1, y1+1, x1+1, y2-1), fill=gold)
            for y in (y1+5, y1+15, y1+25):
                d.line((x1+2, y+3, x2-2, y), fill=sheen)
        else:
            d.line((x1+1, y1+1, x2-1, y1+1), fill=gold)
            for x in (x1+6, x1+14, x1+23):
                d.line((x-2, y2-2, x+3, y1+3), fill=sheen)
            for x in (x1+1, (x1+x2)//2, x2-1):
                d.line((x, y1+1, x, y2-1), fill=gold if x != x2-1 else wood)

    if kind == "horizontal":
        panel((0, 3, w-1, 13))
    if kind == "vertical":
        panel((5, 0, 12, h-1), True)
    if kind == "corner":
        panel((5, 10, 12, h-1), True)
        panel((5, 3, w-1, 13))
        d.rectangle((5, 3, 7, 15), fill=gold, outline=dark)
    if kind == "door":
        panel((0, 0, w-1, 14))
        d.rectangle((4, 2, 27, 14), outline=dark, fill=wood)
        d.rectangle((6, 3, 25, 11), fill=glass)
        d.line((8, 10, 14, 4), fill=sheen)
        d.point((23, 8), fill="#ffe39b")
        d.line((1, 14, 30, 14), fill=gold)
    return im


def boss_sprites():
    sheet = "boss"
    atlas_asset(sheet, 0, 3, 2, "boss_desk", 64, 32, stretch=True)
    atlas_asset(sheet, 1, 3, 2, "boss_chair", 26, 32)
    reference = fit(crop_cell(sheet, 5, 3, 2), 32, 16)
    for kind, w, h in (("horizontal", 32, 16), ("vertical", 16, 32),
                       ("corner", 32, 16), ("door", 32, 16)):
        asset(sheet, "partition_"+kind, partition(w, h, kind, reference), anchor=(0, 0))
    atlas_asset(sheet, 2, 3, 2, "boss_bookshelf", 34, 48)
    atlas_asset(sheet, 3, 3, 2, "boss_plant", 24, 30)
    atlas_asset(sheet, 4, 3, 2, "boss_cat_picture", 24, 22)
    frames = [glow(40, 32, (20, 14), (19, 14), levels, (255, 173, 67))
              for levels in [(9, 21, 37, 56), (11, 27, 49, 71)]]
    asset(sheet, "desk_lamp_glow", frames, 3, (20, 14))


def monitor_scroll(desk, state, screen_boxes):
    screens = [("#0d2333", "#38d87e", "#228e72"),
               ("#101d39", "#61cff6", "#2b79be")]
    if state:
        screens = [("#24182b", "#ffb65f", "#b35269"),
                   ("#151c34", "#78e6d7", "#3b8bd9")]
    frames = []
    for phase in range(3):
        frame = desk.copy()
        d = ImageDraw.Draw(frame)
        for i, ((x1, y1, x2, y2), (background, bright, dim)) in enumerate(zip(screen_boxes, screens)):
            d.rectangle((x1, y1, x2, y2), fill=background)
            spans = [x2-x1, 2, x2-x1-1, 1, 3]
            for row in range(1, y2-y1, 2):
                pos = (phase+i+row//2) % len(spans)
                length = min(x2-x1, spans[pos])
                indent = min(1, (pos+state)%2)
                d.line((x1+indent, y1+row, min(x2, x1+length), y1+row),
                       fill=bright if pos%2 == 0 else dim)
            d.point((min(x2, x1+phase), y2), fill=dim)
        frames.append(frame)
    return frames


def server_blink(server):
    pixels = np.asarray(server).copy()
    r, g, b, a = pixels.transpose((2, 0, 1)).astype(int)
    ys, xs = np.where((g > r+20) & (g > b+20) & (g > 70) & (a == 255))
    palette = [(80, 148, 32, 255), (160, 227, 63, 255),
               (36, 74, 46, 255), (251, 182, 50, 255)]
    frames = []
    for phase in range(3):
        expanded = pixels.copy()
        for y, x in zip(ys, xs):
            light = (x//2+y//2+phase)%4
            expanded[y, x] = palette[light]
        frames.append(Image.fromarray(expanded))
    return frames


def easel_paint(easel):
    frames = []
    for phase in range(3):
        frame = easel.copy()
        d = ImageDraw.Draw(frame)
        d.rectangle((8, 15, 27, 28), fill=("#f8ccad", "#efb7ae", "#d9a6c6")[phase])
        d.polygon([(8, 25), (13, 19), (17, 24), (21, 18), (27, 25), (27, 28), (8, 28)],
                  fill=("#b692ac", "#916ca6", "#66588d")[phase])
        if phase >= 1:
            d.line([(18, 22), (21, 18), (24, 22)], fill="#fae1d2")
            d.line([(11, 21), (13, 19), (15, 21)], fill="#ffe9cd")
            d.polygon([(8, 28), (12, 25), (18, 27), (22, 25), (27, 27), (27, 28)],
                      fill="#514e85")
        if phase == 2:
            d.rectangle((11, 16, 12, 17), fill="#fff0b7")
            d.line((15, 28, 22, 28), fill="#efa486")
            d.point((25, 23), fill="#f6ad86")
        frames.append(frame)
    return frames


def lab_graph(bench):
    frames = []
    waveform = [0, 0, 1, 0, -3, 5, -2, 0, 0, 1, -2, 3, 0, 0, 0, 0]
    for phase in range(3):
        frame = bench.copy()
        d = ImageDraw.Draw(frame)
        d.rectangle((26, 5, 43, 14), fill="#11282a")
        for x in (27, 31, 35, 39, 43):
            d.line((x, 5, x, 14), fill="#203b3c")
        d.line((26, 10, 43, 10), fill="#25433c")
        points = [(x, 10-waveform[(x-26+phase*3)%len(waveform)]) for x in range(26, 44)]
        d.line(points, fill="#a5e744")
        d.point(points[-1], fill="#fff58c")
        frames.append(frame)
    return frames


def coding_sprites():
    sheet = "coding"
    desk = fit(load("coding_desk"), 32, 32, stretch=True)
    for state in range(2):
        frames = monitor_scroll(desk, state, ((5, 5, 13, 10), (18, 5, 26, 10)))
        asset(sheet, ("dual_desk_code", "dual_desk_review")[state], frames, 4)
    for i, direction in enumerate(("south", "north", "west"), 1):
        chair = atlas_asset(sheet, i, 4, 2, "office_chair_"+direction, 24, 28)
    asset(sheet, "office_chair_east", ImageOps.mirror(chair))
    atlas_asset(sheet, 4, 4, 2, "whiteboard_diagram", 50, 27)
    server = fit(crop_cell(sheet, 5, 4, 2), 24, 42)
    frames = server_blink(server)
    asset(sheet, "server_rack", frames, 3)
    atlas_asset(sheet, 6, 4, 2, "water_cooler", 20, 38)
    atlas_asset(sheet, 7, 4, 2, "ceiling_pendant", 26, 28)


def art_sprites():
    sheet = "art"
    easel = atlas_asset(sheet, 0, 3, 2, "easel_blank", 36, 48)
    asset(sheet, "easel_painting", easel_paint(easel), 2, loop=False)
    for i, name, w, h in [
        (1, "drafting_table", 46, 40), (2, "brush_palette_table", 38, 38),
        (3, "wall_swatch_chart", 42, 32), (4, "leaning_canvases", 35, 36),
        (5, "studio_stool", 24, 24)
    ]:
        atlas_asset(sheet, i, 3, 2, name, w, h)


def lab_sprites():
    sheet = "lab_library"
    bench = fit(crop_cell(sheet, 0, 4, 2), 80, 42, stretch=True)
    asset(sheet, "qa_bench", lab_graph(bench), 4)
    for i, name, w, h in [
        (1, "microscope", 23, 27), (2, "test_tubes", 24, 22),
        (3, "library_ladder", 19, 45), (4, "library_bookshelf", 54, 50),
        (5, "reading_table", 64, 38), (6, "library_globe", 26, 31)
    ]:
        atlas_asset(sheet, i, 4, 2, name, w, h, stretch=i in (4, 5))


def lounge_sprites():
    sheet = "lounge"
    for i, name, w, h in [
        (0, "indigo_sofa", 72, 40), (1, "indigo_rug", 72, 54),
        (2, "coffee_table", 38, 25), (3, "floor_lamp", 23, 43),
        (4, "lounge_wall_art", 25, 22), (5, "lounge_plant_large", 28, 34),
        (6, "lounge_plant_small", 21, 24)
    ]:
        atlas_asset(sheet, i, 4, 2, name, w, h, stretch=i in (0, 1, 2))


def tile(sample, reference, amounts):
    # Fold the generated texture over both axes, giving identical opposing edges.
    patch = cut(sample)
    x, y = patch.size
    patch = patch.crop((x//9, y//9, x-x//9, y-y//9)).convert("RGB").resize((8, 8), NN)
    values = np.asarray(patch).astype(float)
    avg = np.mean(values, axis=(0, 1))
    values = np.clip(np.array(reference) + (values-avg)*np.array(amounts), 0, 255).astype(np.uint8)
    block = Image.fromarray(values).convert("RGBA")
    out = rgba(16, 16)
    out.paste(block, (0, 0))
    out.paste(ImageOps.mirror(block), (8, 0))
    out.paste(ImageOps.flip(block), (0, 8))
    out.paste(ImageOps.flip(ImageOps.mirror(block)), (8, 8))
    return out


def terrain_tile(sheet, index, color, amounts):
    image = tile(crop_cell(sheet, index, 4, 3), color, amounts)
    return image.convert("RGB").quantize(colors=3, dither=Image.Dither.NONE).convert("RGBA")


def exterior_sprites():
    sheet = "exterior"
    asset(sheet, "night_grass", terrain_tile(sheet, 10, (20, 41, 52), (.15, .19, .20)), anchor=(0, 0))
    asset(sheet, "garden_path", terrain_tile(sheet, 11, (63, 67, 87), (.43, .40, .38)), anchor=(0, 0))
    for i, name, w, h in [
        (0, "flower_hydrangea", 34, 30), (1, "flower_daisies", 34, 30),
        (2, "flower_rose", 34, 30), (3, "night_tree", 76, 84),
        (4, "night_shrub", 40, 28), (5, "jade_shrub", 32, 37)
    ]:
        atlas_asset(sheet, i, 4, 3, name, w, h)
    atlas_asset(sheet, 6, 4, 3, "street_lamp", 20, 46)
    frames = [glow(44, 44, (22, 19), (22, 22), levels, (255, 173, 67)) for levels in
              [(5, 9, 14, 20, 39, 64), (5, 9, 14, 28, 51, 78),
               (5, 9, 20, 39, 64, 94), (5, 9, 20, 28, 51, 78)]]
    asset(sheet, "street_lamp_glow", frames, 5, (22, 19))
    frames = []
    for i, (x, y) in enumerate([(3, 4), (4, 3), (5, 4), (4, 5)]):
        frame = rgba(8, 8)
        d = ImageDraw.Draw(frame)
        dark = (241, 174, 61, 77)
        for dx, dy in [(-1, 0), (1, 0), (0, -1), (0, 1)][:i+1]:
            d.point((x+dx, y+dy), fill=dark)
        d.point((x, y), fill=(255, 224, 125, 255))
        frames.append(frame)
    asset(sheet, "fireflies", frames, 5, (4, 4))
    moon = fit(crop_cell(sheet, 7, 4, 3), 36, 36, stroke=False)
    asset(sheet, "moon", moon, anchor=(18, 18))
    spill = glow(68, 36, (33, 17), (34, 18), (5, 9, 14, 20, 28, 39, 51, 64), (255, 173, 67), rounded=False)
    asset(sheet, "window_light_spill", spill, anchor=(33, 17))
    atlas_asset(sheet, 8, 4, 3, "entrance_door_mat", 64, 56, stretch=True)
    atlas_asset(sheet, 9, 4, 3, "amber_window", 64, 28, stretch=True)


def courtyard_sprites():
    bench = rgba(40, 20)
    d = ImageDraw.Draw(bench)
    for x in (6, 30):
        d.rectangle((x, 4, x+3, 19), fill="#644253", outline=INK)
        d.point((x+1, 18), "#b78269")
    d.rounded_rectangle((3, 1, 36, 11), radius=2, fill="#885343", outline=INK)
    d.line((5, 3, 34, 3), "#d18c57")
    d.line((4, 6, 35, 6), "#643b42")
    d.line((5, 7, 34, 7), "#b36d51")
    d.polygon([(4, 10), (35, 10), (38, 13), (38, 16), (1, 16), (1, 13)],
              fill="#ac674b", outline=INK)
    d.line((4, 12, 35, 12), "#e3a268")
    d.line((2, 14, 37, 14), "#643b42")
    d.line((2, 15, 37, 15), "#b36d51")
    asset("courtyard", "courtyard_bench", bench)


def floors_sprites():
    sheet = "floors_walls"
    names = ("corporate_carpet", "warm_wood_floor", "art_wood_floor", "lounge_brick_wall",
             "interior_wall_top", "interior_wall_side", "interior_wall_corner",
             "courtyard_stone", "glass_wall")
    colors = [(36, 48, 91), (95, 57, 51), (109, 62, 49), (68, 42, 57),
              (56, 54, 88), (53, 49, 76), (57, 54, 86), (64, 66, 100), (45, 61, 92)]
    for i, (name, color) in enumerate(zip(names, colors)):
        sample = crop_cell(sheet, i, 3, 3)
        frame = tile(sample, color, (.5, .48, .50))
        asset(sheet, name, architectural_detail(frame, name), anchor=(0, 0))


def architectural_detail(frame, name):
    d = ImageDraw.Draw(frame)
    if name in {"warm_wood_floor", "art_wood_floor", "lounge_brick_wall", "courtyard_stone"}:
        base = np.asarray(frame)[4:12, 4:12, :3].mean(axis=(0, 1))
        shade = lambda scale: tuple((base*scale).astype(int)) + (255,)
        height = 4 if name == "lounge_brick_wall" else (8 if name != "courtyard_stone" else 16)
        for row, y in enumerate(range(0, 16, height)):
            d.line((0, y, 15, y), fill=shade(.72))
            d.line((0, y+1, 15, y+1), fill=shade(1.14))
            seam = (8*row+6) % 16
            d.line((seam, y+2, seam, y+height-1), fill=shade(.78))
    elif name.startswith("interior_wall"):
        d = ImageDraw.Draw(frame)
        if name == "interior_wall_top":
            d.rectangle((0, 0, 15, 2), fill="#15192f")
            d.line((0, 3, 15, 3), fill="#8d86b2")
            d.rectangle((0, 11, 15, 14), fill="#262439")
            d.line((0, 15, 15, 15), fill="#111326")
        elif name == "interior_wall_side":
            d.rectangle((0, 0, 2, 15), fill="#17172f")
            d.line((3, 0, 3, 15), fill="#8d86b2")
            d.rectangle((10, 0, 14, 15), fill="#25243a")
            d.line((15, 0, 15, 15), fill="#131326")
        else:
            frame = rgba(16, 16)
            d = ImageDraw.Draw(frame)
            d.polygon([(0, 0), (15, 0), (15, 9), (9, 9), (9, 15), (0, 15)],
                      outline="#17172f", fill="#505478")
            d.line([(3, 15), (3, 3), (15, 3)], fill="#8d86b2")
    elif name == "glass_wall":
        d.rectangle((0, 0, 15, 15), outline="#39283c")
        d.line((0, 1, 15, 1), fill="#98674d")
        d.line((2, 12, 11, 3), fill="#657f9d")
    return frame


def font(size, mono=False, bold=False):
    path = ("/System/Library/Fonts/Menlo.ttc" if mono else
            "/System/Library/Fonts/Avenir Next.ttc")
    try:
        return ImageFont.truetype(path, size, index=0 if not bold else (1 if mono else 4))
    except OSError:
        return ImageFont.load_default(size)


def contact_sheet(manifest):
    width = 1620
    batches = []
    top = 110
    for sheet in ATLASES:
        entries = [s for s in manifest if s["sheet"] == sheet]
        contents = []
        x, row_h = 24, 0
        start, y = top, top+42
        for sprite in entries:
            repeat = sprite["frames"]
            block_w = max(184, 2 * sprite["w"] * repeat + 24)
            block_h = 2 * sprite["h"] + 58
            if x+block_w > width-20:
                x, y, row_h = 24, y+row_h+8, 0
            contents.append((sprite, x, y, block_w, block_h))
            x += block_w+8
            row_h = max(row_h, block_h)
        top = y+row_h+27
        batches.append((sheet, start, contents))
    board = Image.new("RGBA", (width, top+12), NIGHT)
    d = ImageDraw.Draw(board)
    d.text((25, 19), "Agent Office", fill="#f7e3c6", font=font(39, bold=True))
    d.text((27, 71), f"V1.8.0  /  ASSET REVIEW  /  {len(manifest)} SPRITES  /  2× NATIVE",
           fill="#e5a668", font=font(16, mono=True))
    for sheet, start, items in batches:
        d.line((24, start, width-24, start), fill="#434662")
        d.text((26, start+11), sheet.upper(), fill="#f4b879", font=font(16, mono=True))
        for sprite, x, y, w, h in items:
            d.rounded_rectangle((x, y, x+w-1, y+h-1), 5, fill="#18213c", outline="#343b58")
            for index in range(sprite["frames"]):
                im = get_frame(sprite, index)
                im = im.resize((im.width*2, im.height*2), NN)
                board.alpha_composite(im, (x+10+index*im.width, y+10))
            d.text((x+10, y+h-40), sprite["name"], font=font(12, mono=True), fill="#f3e3da")
            frame_label = f'   {sprite["frames"]}f / {sprite["fps"]} fps' if sprite["fps"] else ""
            d.text((x+10, y+h-22), f'{sprite["w"]}×{sprite["h"]}{frame_label}',
                   font=font(11, mono=True), fill="#aeb9d9")
    board.convert("RGB").save(ROOT / "PREVIEW.png", optimize=True)


def preview_scene(manifest):
    sprites = {s["name"]: s for s in manifest}
    scene = rgba(768, 416)

    def put(name, x, y, index=0, top_left=False):
        s = sprites[name]
        if not top_left:
            x, y = x-s["anchor"]["x"], y-s["anchor"]["y"]
        scene.alpha_composite(get_frame(s, index), (x, y))

    def tiled(name, box):
        x, y, w, h = box
        area = rgba(w, h)
        patch = get_frame(sprites[name])
        for py in range(0, h, patch.height):
            for px in range(0, w, patch.width):
                area.paste(patch, (px, py))
        scene.alpha_composite(area, (x, y))

    for name, box in [
        ("night_grass", (0, 0, 768, 416)), ("garden_path", (351, 330, 66, 86)),
        ("warm_wood_floor", (43, 29, 682, 85)), ("courtyard_stone", (43, 112, 682, 225)),
        ("corporate_carpet", (43, 124, 244, 119)), ("corporate_carpet", (43, 251, 244, 91)),
        ("art_wood_floor", (481, 124, 244, 107)), ("warm_wood_floor", (481, 238, 244, 104)),
        ("lounge_brick_wall", (43, 335, 682, 35)),
        ("lounge_brick_wall", (43, 28, 682, 15)),
        ("interior_wall_top", (36, 22, 696, 12)), ("interior_wall_top", (44, 116, 240, 10)),
        ("interior_wall_top", (484, 116, 240, 10)), ("interior_wall_top", (44, 240, 241, 10)),
        ("interior_wall_top", (484, 230, 240, 10)), ("interior_wall_top", (39, 333, 310, 9)),
        ("interior_wall_top", (420, 333, 309, 9)),
        ("interior_wall_side", (36, 31, 9, 307)), ("interior_wall_side", (724, 31, 9, 307)),
        ("interior_wall_side", (376, 31, 10, 70)),
        ("interior_wall_side", (279, 121, 9, 92)), ("interior_wall_side", (480, 121, 9, 82)),
        ("interior_wall_side", (279, 244, 9, 91)), ("interior_wall_side", (480, 240, 9, 95)),
    ]:
        tiled(name, box)

    for centers, tint, height in [
        ([(217, 80), (551, 80), (554, 273), (602, 173)], (255, 151, 60), 74),
        ([(307, 165), (461, 165), (307, 282), (461, 282)], (255, 155, 63), 88),
        ([(25, 113), (743, 113), (332, 385), (438, 385), (383, 368)], (255, 157, 61), 94),
        ([(80, 161), (203, 161), (136, 284)], (89, 142, 255), 84)
    ]:
        light = glow(108, height, (54, height//2), (53, height//2),
                     (3, 6, 10, 14, 20, 28, 35, 42, 49, 56, 63), tint)
        for cx, cy in centers:
            scene.alpha_composite(light, (cx-54, cy-height//2))

    d = ImageDraw.Draw(scene)
    planter = [(345, 190), (420, 190), (451, 210), (451, 267), (422, 287),
               (344, 287), (316, 268), (316, 211)]
    d.polygon([(x, y+5) for x, y in planter], fill="#321f35", outline="#18172c")
    d.polygon(planter, fill="#965c46", outline="#24172c")
    d.polygon([(350, 195), (417, 195), (446, 213), (446, 263), (420, 282),
               (346, 282), (321, 265), (321, 213)], fill="#153c33", outline="#ce9360")

    for x in (49, 81, 113, 145, 177, 209, 241, 273, 305, 337, 391, 423, 455, 487, 519, 551, 583, 615, 647, 679):
        put("partition_door" if x in (209, 519) else "partition_horizontal", x, 96, top_left=True)
    for x in (79, 155, 232, 520, 597, 674):
        put("window_light_spill", x, 363)
        put("amber_window", x, 363)
    put("entrance_door_mat", 384, 379)

    for name, x, y in [
        ("boss_bookshelf", 75, 82), ("boss_bookshelf", 414, 82),
        ("boss_plant", 121, 94), ("boss_plant", 456, 92),
        ("boss_cat_picture", 315, 58), ("boss_cat_picture", 659, 57),
        ("boss_chair", 219, 68), ("boss_chair", 553, 68),
        ("boss_desk", 217, 89), ("boss_desk", 551, 89),
        ("bed_blue", 330, 92), ("bed_red", 676, 91),
        ("whiteboard_diagram", 148, 154), ("server_rack", 241, 174), ("water_cooler", 265, 180),
        ("ceiling_pendant", 70, 152), ("ceiling_pendant", 206, 151),
        ("dual_desk_code", 86, 190), ("dual_desk_review", 174, 190),
        ("dual_desk_code", 86, 223), ("dual_desk_review", 174, 223),
        ("office_chair_north", 86, 200), ("office_chair_north", 174, 200),
        ("office_chair_north", 86, 235), ("office_chair_north", 174, 235),
        ("qa_bench", 101, 311), ("microscope", 147, 299), ("test_tubes", 167, 302),
        ("studio_stool", 96, 329), ("library_bookshelf", 231, 310),
        ("library_ladder", 252, 317), ("library_globe", 207, 289),
        ("wall_swatch_chart", 565, 158), ("ceiling_pendant", 674, 150),
        ("easel_painting", 524, 210), ("studio_stool", 552, 222),
        ("brush_palette_table", 590, 203), ("drafting_table", 649, 211),
        ("leaning_canvases", 693, 220),
        ("indigo_rug", 609, 332), ("indigo_sofa", 608, 287), ("coffee_table", 611, 322),
        ("floor_lamp", 556, 286), ("lounge_wall_art", 681, 265), ("lounge_plant_small", 702, 274),
        ("bed_blue", 522, 297), ("bed_purple", 695, 302),
        ("bed_red", 522, 328), ("bed_green", 695, 329),
        ("flower_daisies", 346, 275), ("flower_hydrangea", 421, 276),
        ("flower_rose", 331, 258), ("flower_daisies", 438, 260),
        ("courtyard_tree_small", 384, 268),
        ("courtyard_bench", 384, 312),
        ("jade_shrub", 305, 315), ("jade_shrub", 463, 315),
        ("fireflies", 303, 350), ("fireflies", 471, 369), ("fireflies", 744, 300),
    ]:
        put(name, x, y, 1 if name == "easel_painting" else 0)
    for x, y in [(202, 65), (536, 65)]:
        put("desk_lamp_glow", x, y)
    for x, y in [(307, 180), (461, 180), (307, 299), (461, 299), (331, 398),
                 (437, 398), (25, 137), (743, 137)]:
        put("street_lamp_glow", x, y-33, 2)
        put("street_lamp", x, y)
    for i, x in enumerate([53, 86, 118, 150, 183, 215, 247, 279, 310, 458, 490,
                            522, 554, 586, 618, 650, 681, 713]):
        name = ("flower_daisies", "flower_hydrangea", "jade_shrub", "flower_rose")[i%4]
        put(name, x, 384+(i%3)*3)
    for name, x, y in [
        ("night_tree", 14, 94), ("night_tree", 757, 91),
        ("night_shrub", 15, 204), ("jade_shrub", 752, 209),
        ("night_tree", 12, 408), ("night_tree", 759, 415),
        ("night_shrub", 196, 420), ("night_shrub", 577, 417),
        ("flower_daisies", 271, 409), ("flower_hydrangea", 507, 409)
    ]:
        put(name, x, y)
    # The top strip reads as open night sky beyond the rear boundary.
    d = ImageDraw.Draw(scene)
    d.rectangle((0, 0, 767, 13), fill="#0b1c36")
    for x, y in [(63, 6), (109, 12), (169, 5), (235, 13), (294, 9), (333, 5),
                 (405, 14), (474, 8), (542, 5), (582, 14), (647, 5), (695, 11)]:
        d.point((x, y), fill="#9ca5ce")
    put("moon", 19, 18)
    scene.convert("RGB").save(ROOT / "preview-scene.png", optimize=True)


def tree_sprites():
    base = fit(load("tree"), 128, 128, margin=4, stroke=False)
    pixels = np.asarray(base)
    yy, xx = np.indices(pixels.shape[:2])
    canopy = np.clip((77-yy)/24, 0, 1)
    lantern_h = np.clip((18-np.abs(yy-91))/8, 0, 1)
    lantern_l = np.clip((17-np.abs(xx-34))/6, 0, 1)
    lantern_r = np.clip((17-np.abs(xx-94))/6, 0, 1)
    frames = []
    for phase in [0, .63, 1, .33, -.68, -1]:
        # The trunk and roots start below the canopy transform and between both lamp masks.
        # A small shear moves the leaves, while a different picking offset swings each lamp.
        row_wave = .75 + .25*np.cos(yy/9)
        spread = 1.0 - np.abs(xx-64)/192
        dx = np.rint(phase*(3*canopy*row_wave*spread +
                           2.2*lantern_h*lantern_l - 2.2*lantern_h*lantern_r)).astype(int)
        dy = np.rint(phase*canopy*(xx-64)/49).astype(int)
        shifted = pixels[np.clip(yy-dy, 0, 127), np.clip(xx-dx, 0, 127)]
        frames.append(Image.fromarray(shifted))
    asset("tree", "courtyard_tree", [outline(f) for f in frames], 5, (64, 124))
    asset("tree_small", "courtyard_tree_small",
          [outline(f.resize((96, 96), NN)) for f in frames], 5, (48, 93))


def validate(manifest):
    seen = set()
    for sprite in manifest:
        name = sprite["name"]
        assert name not in seen, name
        seen.add(name)
        w, h, count = sprite["w"], sprite["h"], sprite["frames"]
        assert 0 <= sprite["anchor"]["x"] < w and 0 <= sprite["anchor"]["y"] < h, name
        assert sprite["x"] + w*count <= ATLASES[sprite["sheet"]].width, name
        assert sprite["y"] + h <= ATLASES[sprite["sheet"]].height, name
        frames = [get_frame(sprite, i) for i in range(count)]
        assert all(f.getchannel("A").getbbox() for f in frames), name
        if count > 1:
            assert len({f.tobytes() for f in frames}) == count, name
        if ("glow" not in name and "spill" not in name and name != "fireflies"):
            masks = [f.getchannel("A") for f in frames]
            assert all(set(np.unique(np.asarray(mask))) <= {0, 255} for mask in masks), name
            if name.startswith("courtyard_tree"):
                roots = [f.crop((0, round(h*.85), w, h)).tobytes() for f in frames]
                assert len(set(roots)) == 1, name
            elif count > 1:
                assert len({mask.tobytes() for mask in masks}) == 1, name
    for name, is_horizontal, is_vertical in [
        ("night_grass", True, True), ("garden_path", True, True),
        ("corporate_carpet", True, True), ("warm_wood_floor", True, False),
        ("art_wood_floor", True, False), ("lounge_brick_wall", True, False),
        ("courtyard_stone", True, False), ("interior_wall_top", True, False),
        ("interior_wall_side", False, True)
    ]:
        tile_image = np.asarray(get_frame(next(s for s in manifest if s["name"] == name)))
        assert not is_horizontal or np.array_equal(tile_image[:, 0], tile_image[:, -1]), name
        assert not is_vertical or np.array_equal(tile_image[0], tile_image[-1]), name
    print(f"{len(manifest)} sprites, {sum(s['frames'] for s in manifest)} total frames")


def main():
    tree_sprites()
    bed_sprites()
    boss_sprites()
    coding_sprites()
    art_sprites()
    lab_sprites()
    lounge_sprites()
    exterior_sprites()
    floors_sprites()
    courtyard_sprites()
    manifest = pack()
    validate(manifest)
    contact_sheet(manifest)
    preview_scene(manifest)


if __name__ == "__main__":
    main()
