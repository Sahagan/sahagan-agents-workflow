"""Render the city review and its handoff from the packed sprite data."""
from math import floor
from PIL import Image, ImageChops, ImageDraw, ImageFont

from review_mezzanine import unpack


MODES = ("day", "night")
DURATION = 8
GIF_FPS = 10
NEAREST = Image.Resampling.NEAREST


def city_frame(entries, art, time):
    size = entries[0]["w"], entries[0]["h"]
    result = Image.new("RGBA", size)
    for entry in entries:
        frames = art[entry["name"]]
        image = frames[floor(time * entry["fps"]) % len(frames)]
        if scroll := entry.get("scroll"):
            offset = round(time * scroll)
            image = ImageChops.offset(image, offset, 0)
            if time >= DURATION - 2:
                # Dissolve to the next take so a short GIF can loop without
                # interrupting the layer's much longer continuous tile period.
                phase = (time - (DURATION - 2)) / 2
                next_take = ImageChops.offset(frames[0], round((time - DURATION) * scroll), 0)
                image = Image.blend(image, next_take, phase * phase * (3 - 2 * phase))
        result.alpha_composite(image)
    if result.getchannel("A").getextrema() != (255, 255):
        raise ValueError("City scene has a gap between sky and skyline")
    return result.convert("RGB")


def save_animation(path, entries, art):
    frames = [city_frame(entries, art, index / GIF_FPS) for index in range(DURATION * GIF_FPS)]
    w, h = frames[0].size
    # One palette keeps the static city from flickering as GIF colors are quantized.
    palette_source = Image.new("RGB", (w, DURATION * h))
    for second in range(DURATION):
        palette_source.paste(frames[second * GIF_FPS], (0, second * h))
    if entries[0]["name"] == "city_sky_night":
        # Keep small saturated features like red tails and neon in the GIF palette.
        accents = ("f4eac6", "fff3d7", "b5d9ff", "ff997b", "ef615c", "ff8474",
                   "ff65c6", "76e2ff", "fba6fa", "8bd6fd", "84ddff", "ff8bdf")
        palette_size = 256 - len(accents)
        palette = palette_source.quantize(colors=palette_size)
        colors = palette.getpalette()[:palette_size * 3]
        for accent in accents:
            colors.extend(bytes.fromhex(accent))
        palette.putpalette(colors)
    else:
        palette = palette_source.quantize(colors=256)
    gif = [frame.quantize(palette=palette, dither=Image.Dither.NONE).resize((w*2, h*2), NEAREST)
           for frame in frames]
    gif[0].save(path, save_all=True, append_images=gif[1:], duration=1000 // GIF_FPS,
                loop=0, disposal=1, optimize=True)


def board(path, editions, sides, art, layers):
    color = "#f1e7d8"
    muted = "#aebdd0"
    label = ImageFont.load_default(16)
    small = ImageFont.load_default(12)
    width, gap, margin = 576, 24, 24
    stride, row_height = 132, 88
    main_rows = max(len(entries) for entries in editions.values())
    side_rows = (len(sides) + 6) // 7
    side_top = 112 + main_rows * stride + 16
    canvas = Image.new("RGBA", (margin*2 + width*2 + gap, side_top + 44 + side_rows*121), "#151c2b")
    draw = ImageDraw.Draw(canvas)
    draw.text((margin, 17), "City animation layers", fill=color, font=ImageFont.load_default(28))
    draw.text((margin, 55), "Isolated frames shown at native size on solid color for visibility.",
              fill=muted, font=ImageFont.load_default(15))

    def swatch(entries, x, y):
        for entry in entries:
            name = entry["name"]
            layer = layers[name]
            mode = "day" if "_day" in name else "night"
            scene_color = "#6a9ccb" if mode == "day" else "#1a2944"
            if layer.layer == "city_overlay" and not layer.role:
                scene_color = "#607682" if mode == "day" else "#24324b"
            frame = art[name][entry["reducedMotionFrame"]]
            draw.text((x, y), layer.label, font=label, fill=color)
            draw.rectangle((x, y+23, x+entry["w"]-1, y+22+row_height), fill=scene_color)
            canvas.alpha_composite(frame, (x, y+23))
            draw.text((x, y+113), name, font=small, fill=muted)
            y += stride

    for column, (mode, entries) in enumerate(editions.items()):
        x = margin + column * (width + gap)
        draw.text((x, 84), mode.capitalize(), fill=color, font=ImageFont.load_default(19))
        swatch(entries, x, 112)

    draw.text((margin, side_top), "Side windows", fill=color, font=ImageFont.load_default(19))
    for index, entry in enumerate(sides):
        name = entry["name"]
        layer = layers[name]
        frames = art[name]
        row, column = divmod(index, 7)
        x, y = margin + column * 171, side_top + 29 + row*121
        mode = "Day" if "_day" in name else "Night"
        draw.text((x, y), f"{mode} · {layer.label}", fill=color, font=small)
        draw.rectangle((x, y+17, x+143, y+104), fill="#6a9ccb" if mode == "Day" else "#1a2944")
        canvas.alpha_composite(frames[entry["reducedMotionFrame"]], (x, y+17))
    canvas.convert("RGB").save(path)


def guide(path, editions, sides):
    content = """# City animation · v1.9.0

Each full-strip frame is 576 × 88 px and uses the approved skyline anchor
`(288, 87)`. Side variants are 144 × 88 px with anchor `(72, 87)`. Their origin
matches the side crop at x = 192 on the full strip. Side assets cover the
details inside that crop. The expressway, ferry, train, tower warning lights
and water shimmer appear in the full strip.

Composite the matching day or night entries in table order at their shared
origin. Start with the sky, place horizontally tiled clouds over it, then draw
the remaining sky details, the skyline foreground and the city overlays.
The foreground companion exposes the sky and preserves the silhouette. Its
night variant clears the baked expressway streaks for the two moving lanes.
To cross-fade day to night, composite each stack and blend the two results.
Use standard source-over alpha throughout.

On a looping frame animation, use `floor(seconds × fps) mod frames`. A frame grid
with `frameColumns` starts at `(x, y)` and continues in row-major order. Frame
`i` starts at `(x + (i % frameColumns) × w, y + floor(i / frameColumns) × h)`.
For entries without `frameColumns`, the frames run horizontally. A positive
`scroll` moves the cloud tile right in native pixels per second. Wrap at the
full sprite width. For reduced motion, stop the scroll at offset 0 and use the
zero-based `reducedMotionFrame` for each layer. The layer board shows these stills.

The 8-second GIFs show the full strips at 2× nearest-neighbor scale. They use
a short cloud dissolve at the loop point to represent the longer continuous
scroll on a short preview. The runtime cloud tiles scroll at constant speed.
The art and metadata are generated by `build_highrise.py --city-only`.

"""
    side_names = {entry["name"] for entry in sides}
    for mode, entries in editions.items():
        content += f"## {mode.capitalize()}\n\n"
        content += "| Sprite | Layer | Frames | FPS | Scroll px/s | Loop | Reduced-motion frame | Side variant |\n"
        content += "| --- | --- | ---: | ---: | ---: | --- | ---: | --- |\n"
        for entry in entries:
            name = entry["name"]
            side = "Yes, same timing" if f"{name}_side" in side_names else "—"
            loop = "Yes" if entry["loop"] else "—"
            content += (f'| `{name}` | `{entry["layer"]}` | {entry["frames"]} | {entry["fps"]} | '
                        f'{entry.get("scroll", "—")} | {loop} | {entry["reducedMotionFrame"]} | {side} |\n')
        content += "\n"
    path.write_text(content, encoding="utf-8")


def write_review(output, groups):
    entries, art = unpack(output)
    layers = {name: layer for group in groups.values() for name, layer in group.items()}
    city = [entry for entry in entries if entry["name"] in layers]
    sides = [entry for entry in city if entry["name"].endswith("_side")]
    modes = {mode: [entry for entry in city if entry["name"].endswith(f"_{mode}")] for mode in MODES}
    for entry in city:
        name = entry["name"]
        expected = layers[name].frames
        actual = art[name]
        if len(expected) != len(actual) or any(a.tobytes() != b.tobytes() for a, b in zip(expected, actual)):
            raise ValueError(f"City atlas changed pixels for {name}")
        if entry["tileable"] and any(frame.crop((0, 0, 1, frame.height)).tobytes() !=
                                     frame.crop((frame.width-1, 0, frame.width, frame.height)).tobytes()
                                     for frame in actual):
            raise ValueError(f"City tile has a visible seam for {name}")

    review = output / "review6"
    review.mkdir(exist_ok=True)
    for mode, mode_entries in modes.items():
        save_animation(review / f"city-{mode}.gif", mode_entries, art)
    board(review / "CITY-LAYERS.png", modes, sides, art, layers)
    guide(review / "CITY-ANIM.md", modes, sides)
    print(f"review6: two {DURATION}s city GIFs, CITY-LAYERS.png and CITY-ANIM.md")
