"""Pixel animation registered to the approved 576 × 88 day/night strips."""
from dataclasses import dataclass, replace
from math import cos, pi, sin, tau
from random import Random

import numpy as np
from PIL import Image, ImageDraw

from highrise_details import skyline_moon


@dataclass(frozen=True)
class CityLayer:
    label: str
    frames: tuple[Image.Image, ...]
    layer: str
    fps: int = 0
    still: int = 0
    scroll: float = 0
    role: str = ""


# Each lane follows the grade and perspective of the near expressway.
LANES = (
    ((392, 57), (390, 60), (397, 63), (408, 65), (424, 66),
     (447, 68), (471, 70), (495, 72)),
    ((392, 58), (387, 60), (392, 63), (405, 66), (423, 67),
     (446, 69), (470, 71), (493, 73)),
)


def road_path(points):
    xy = np.array(points)
    distance = np.r_[0, np.cumsum(np.linalg.norm(np.diff(xy, axis=0), axis=1))]
    return distance / distance[-1], xy


def along(path, phase):
    distance, xy = path
    return tuple(round(np.interp(phase, distance, axis)) for axis in xy.T)


def fade_ends(phase, length=.17):
    return max(0, min(1, phase / length, (1 - phase) / length))


def rgb(hex_color):
    return tuple(bytes.fromhex(hex_color))


def lit(draw, point, color, opacity):
    alpha = round(255 * opacity)
    if alpha:
        draw.point(point, fill=(*color, alpha))


def sky_layers(strip, daylight, flush_edges):
    """Separate the moving cloud plates while keeping the horizon and roofs in place."""
    image = np.asarray(strip)
    reference = np.asarray(daylight)
    h, w = image.shape[:2]
    y = np.arange(h)[:, None]
    roof = np.full(w, 35)
    for left, right, top in ((10, 19, 27), (346, 356, 31), (362, 369, 19), (373, 380, 32)):
        roof[left:right] = top
    sky = y < roof
    # Sample the clear blue pixels in each scanline. The red channel separates
    # the warm cloud light from the blue sky in the original plate.
    clean = np.zeros((h, 1, 3))
    for row in range(35):
        clear = sky[row]
        red = reference[row, clear, 0]
        lo, hi = np.percentile(red, (12, 30))
        clean[row, 0] = np.median(image[row, clear, :3][(red >= lo) & (red <= hi)], axis=0)

    clear_red = np.percentile(reference[:, 24:552, 0], 23, axis=1)[:, None]
    contrast = np.maximum(0, reference[:, :, 0] - clear_red - 7)
    coverage = np.clip(contrast / 20, 0, 1) * np.clip((34 - y) / 4, 0, 1) * sky
    original = image[:, :, :3].astype(float)
    background = np.rint(original + (clean - original) * coverage[:, :, None])
    difference = original - background
    # Solve source-over for RGB given enough alpha to keep all channels in gamut.
    needed = np.maximum(difference / np.maximum(255 - background, 1),
                        -difference / np.maximum(background, 1)).max(axis=2)
    opacity = np.maximum(needed, np.clip(contrast / 157, 0, 1) * coverage)
    alpha = np.where(np.any(difference, axis=2), np.ceil(255 * opacity), 0)
    clouds = np.zeros_like(image)
    clouds[:, :, 3] = alpha
    foreground_rgb = background + 255 * difference / np.maximum(alpha[:, :, None], 1)
    clouds[:, :, :3] = np.where(alpha[:, :, None] > 0,
                               np.rint(foreground_rgb).clip(0, 255), 0)
    background = np.dstack((background, sky * 255)).astype(np.uint8)
    background[~sky] = 0
    foreground = np.where(sky[:, :, None], 0, image)
    return (Image.fromarray(background), flush_edges(Image.fromarray(clouds), 4),
            Image.fromarray(foreground))


def birds(draw, frame):
    # A loose group of four, emerging gradually on the clear side of a cloud.
    flight = frame / 7
    opacity = (0, .38, .74, .88, .82, .65, .31, 0)[frame]
    for i, (dx, dy) in enumerate(((0, 0), (-6, 3), (-12, 0), (-17, 4))):
        x = round(225 + 27 * flight) + dx
        y = round(20 - 4 * flight + sin(pi * flight)) + dy
        wing = (-1, 0, 1, 0)[(frame + 3 * i) % 4]
        lit(draw, (x, y), rgb("2b496a"), opacity)
        lit(draw, (x - 1, y + wing), rgb("365675"), opacity * .8)
        lit(draw, (x + 1, y + wing), rgb("365675"), opacity * .8)
        if i == 0 and wing != 0:
            lit(draw, (x + 2, y + wing), rgb("5d7690"), opacity * .5)


def expressway(draw, frame, night):
    for lane, points in enumerate(LANES):
        path = road_path(points)
        direction = (1, -1)[lane]
        colors = (("57a3c7", "f4dca9", "548d99", "e09174"),
                  ("dc8a72", "e7e6dc", "5c86a2", "c8bb85"))[lane]
        count = (5, 6)[lane] if night else len(colors)
        for i in range(count):
            phase = (i / count + direction * (frame / 24 + lane * .087)) % 1
            opacity = fade_ends(phase, .11)
            x, y = along(path, phase)
            if night:
                core, tail = (("fff3d7", "b5d9ff"), ("ff997b", "ef615c"))[lane]
                length = 6 if i % 3 else 8
                for step in reversed(range(1, length + 1)):
                    t = phase - direction * step * .008
                    if 0 <= t <= 1:
                        p = along(path, t)
                        lit(draw, p, rgb(tail), opacity * (.87 - step * .085))
                lit(draw, (x, y), rgb(core), opacity)
            else:
                back = along(path, np.clip(phase - direction * .018, 0, 1))
                lit(draw, (back[0], back[1] + 1), rgb("344755"), opacity * .72)
                lit(draw, back, rgb(colors[i]), opacity)
                lit(draw, (x, y), rgb(colors[i]), opacity * .85)


FERRY = road_path(((343, 62), (350, 63), (361, 64), (374, 65), (382, 66)))
TRAIN = road_path(((350, 57), (363, 56), (379, 56), (390, 55)))


def ferry(draw, frame):
    phase = frame / 23
    x, y = along(FERRY, phase)
    opacity = fade_ends(phase, .19)
    for i, dy in ((6, 1), (5, 1), (4, 1), (3, 0), (8, 2), (6, 2)):
        lit(draw, (x - i, y + dy), rgb("a2e9ee"), opacity * (.67 - i * .05))
    for dx in range(-3, 4):
        lit(draw, (x + dx, y), rgb("2b587b"), opacity)
        if dx < 3:
            lit(draw, (x + dx, y - 1), rgb("e9ecce"), opacity)
    for dx, shade in ((-2, "e4ba82"), (-1, "5987a0"), (0, "5987a0"), (1, "c9e5d8")):
        lit(draw, (x + dx, y - 2), rgb(shade), opacity)
    lit(draw, (x + 1, y + 1), rgb("a2e9ee"), opacity * .62)


def train(draw, frame):
    phase = frame / 7
    x, y = along(TRAIN, .95 - .78 * phase)
    opacity = fade_ends(phase, .28) * .81
    for dx in range(10):
        lit(draw, (x + dx - 5, y), rgb("506b8e"), opacity)
        if dx not in (3, 7):
            lit(draw, (x + dx - 5, y - 1), rgb("c5dcea"), opacity)
    for dx in (-4, 0, 4):
        lit(draw, (x + dx, y), rgb("75b6c7"), opacity)


def glints(draw, frame):
    for x, y, phase, length in ((225, 48, 2, 2), (319, 40, 6, 1), (350, 34, 0, 3),
                                 (363, 39, 4, 2), (377, 36, 5, 2), (540, 72, 2, 3)):
        intensity = (.03, .11, .32, .74, .42, .16, .07, .03)[(frame + phase) % 8]
        lit(draw, (x, y), rgb("fff6d3"), intensity)
        for offset in range(1, length + 1):
            lit(draw, (x, y + offset), rgb("d2fcf9"), intensity * (.68 - .12 * offset))
        lit(draw, (x - 1, y), rgb("dcf7ff"), intensity * .24)


def exact_colors(image, palette):
    mask = np.zeros(image.shape[:2], dtype=bool)
    for color in palette:
        mask |= np.all(image == rgb(color), axis=2)
    return mask


def window_grid(night):
    palette = ("ffca77", "f2a758", "ffe5a8", "75dcff", "b6edff", "ceb2ff")
    y, x = np.nonzero(exact_colors(night, palette))
    rng = Random(619)
    points = []
    for i in rng.sample(range(len(x)), min(68, len(x))):
        cx, cy = int(x[i]), int(y[i])
        # Keep the glass mullions and unselected windows intact.
        if not 14 <= cx < 562:
            continue
        area = night[cy-1:cy+2, cx-1:cx+2].reshape(-1, 3)
        off = tuple(np.median(area, axis=0).astype(int))
        on = tuple(night[cy, cx])
        points.append(((cx, cy), off, on, rng.randrange(8)))
    return points


def windows(draw, frame, points):
    for point, off, on, phase in points:
        step = (frame + phase) % 8
        # Dwell on each state and stagger the changes across buildings.
        if step in (0, 1, 2):
            lit(draw, point, off, 1 if step == 1 else .88)
        elif step == 3:
            lit(draw, point, on, .7)


def beacons(draw, frame, night):
    for x, y, phase in ((365, 20, 2), (352, 31, 0), (377, 33, 4),
                         (43, 39, 5), (562, 41, 3)):
        intensity = (.12, .84, 1, .30, .08, .04, .04, .05)[(frame + phase) % 8]
        channel = night[y-1:y+2, x-1:x+2].reshape(-1, 3)
        base = np.median(channel, axis=0)
        core = tuple(np.rint(base * (1 - intensity) + np.array(rgb("ff8474")) * intensity).astype(int))
        lit(draw, (x, y), core, 1)
        for dx, dy in ((-1, 0), (1, 0), (0, -1)):
            lit(draw, (x + dx, y + dy), rgb("ed5675"), .24 * intensity)


def neon(draw, frame, night):
    palette = ("ff65c6", "76e2ff", "fba6fa", "8bd6fd", "84ddff",
               "ff8bdf", "a391fd", "89d9ff", "77baff")
    y, x = np.nonzero(exact_colors(night, palette))
    for cx, cy in zip(x, y):
        pulse = .88 + .12 * cos(tau * (frame / 8 + cx // 12 * .13))
        core = tuple(np.rint(night[cy, cx] * pulse).astype(int))
        lit(draw, (int(cx), int(cy)), core, 1)


def aircraft(draw, frame):
    phase = frame / 31
    x = round(205 + 112 * phase)
    y = round(13 - 3 * phase - sin(phase * pi))
    opacity = fade_ends(phase, .16)
    flash = (.58, .93, .49, .40, .37, .34, .36, .41)[frame % 8]
    lit(draw, (x, y), rgb("e6e5d3"), opacity * flash)
    lit(draw, (x - 1, y), rgb("87adca"), opacity * .47)
    lit(draw, (x - 2, y + 1), rgb("f08b83"), opacity * (.68 - flash * .36))


def reflections(draw, frame):
    for i, (x, y, color) in enumerate((
        (352, 64, "e9b381"), (360, 65, "f0c88e"), (368, 63, "a6b8df"),
        (375, 66, "d7a8c2"), (380, 63, "e7a6c3"), (391, 67, "86bbef"),
        (403, 70, "91c4ef"), (409, 72, "a6d4f5"), (418, 74, "a5a9df"),
        (428, 75, "79afe1"), (438, 76, "a5b9ea"), (456, 77, "c68ba8"),
    )):
        angle = tau * (frame / 16 + i * .23)
        for band in (0, 1):
            drift = round(2 * sin(angle + band))
            length = 1 + round((1 + cos(angle + band)) * (2 if band == 0 else 1))
            alpha = (.19 + .14 * cos(angle)) / (1 + band * .76)
            draw.line((x + drift, y + 2 * band, x + drift + length, y + 2 * band),
                      fill=(*rgb(color), round(255 * alpha)))


def starfield(approved):
    palette = ("667eb0", "8197c3", "b7cbe4")
    y, x = np.nonzero(exact_colors(approved[:30], palette))
    return tuple((int(cx), int(cy), tuple(approved[cy, cx])) for cx, cy in zip(x, y))


def stars(draw, frame, points):
    for i, (x, y, color) in enumerate(points):
        phase = (i * 31 % 67) / 67
        peak = .7 + .29 * cos(tau * (frame / 16 + phase))
        opacity = peak if i % 3 == 0 else .82 + .12 * peak
        lit(draw, (x, y), color, opacity)


def art_groups(day, night, night_without_traffic, flush_edges):
    size = day.size
    night_rgb, original_night = (np.asarray(img)[:, :, :3] for img in (night_without_traffic, night))
    day_sky, day_clouds, day_city = sky_layers(day, day, flush_edges)
    night_sky, night_clouds, night_city = sky_layers(night_without_traffic, day, flush_edges)

    def static(label, image, layer, *, scroll=0, role=""):
        return CityLayer(label, (image,), layer, scroll=scroll, role=role)

    def animation(label, painter, count, fps, *, still=0, layer="city_overlay", args=()):
        frames = []
        for frame in range(count):
            image = Image.new("RGBA", size)
            painter(ImageDraw.Draw(image), frame, *args)
            frames.append(image)
        return CityLayer(label, tuple(frames), layer, fps, still)

    groups = {
        "city_day_sky": {
            "city_sky_day": static("Day sky", day_sky, "sky", role="sky_background"),
            "city_clouds_day": static("Drifting clouds", day_clouds, "sky", scroll=1.25),
            "city_birds_day": animation("Passing flock", birds, 8, 1, still=3, layer="sky"),
            "city_foreground_day": static("Day skyline", day_city, "city_overlay", role="skyline"),
        },
        "city_day_overlays": {
            "city_cars_day": animation("Expressway cars", expressway, 24, 6, still=7, args=(False,)),
            "city_ferry_day": animation("River ferry and wake", ferry, 24, 3, still=12),
            "city_train_day": animation("Commuter train", train, 8, 2, still=3),
            "city_glints_day": animation("Glass tower glints", glints, 8, 2, still=0),
        },
        "city_night_sky": {
            "city_sky_night": static("Night sky", night_sky, "sky", role="sky_background"),
            "city_clouds_night": static("Drifting clouds", night_clouds, "sky", scroll=.75),
            "city_moon_night": static("Moon", skyline_moon(size), "sky"),
            "city_stars_night": animation("Twinkling stars", stars, 16, 2, layer="sky",
                                          args=(starfield(original_night),)),
            "city_aircraft_night": animation("Passing aircraft", aircraft, 32, 4, still=16, layer="sky"),
            "city_foreground_night": static("Night skyline", night_city, "city_overlay", role="skyline"),
        },
        "city_night_overlays": {
            "city_windows_night": animation("Switching windows", windows, 8, 1,
                                            args=(window_grid(night_rgb),)),
            "city_neon_night": animation("Pulsing neon", neon, 8, 2, args=(night_rgb,)),
            "city_beacons_night": animation("Tower warning lights", beacons, 8, 4, still=6, args=(night_rgb,)),
            "city_trails_night": animation("Expressway light trails", expressway, 24, 6, still=7, args=(True,)),
            "city_reflections_night": animation("River reflections", reflections, 16, 4),
        },
    }
    side = {}
    main = tuple((name, layer) for sprites in groups.values() for name, layer in sprites.items())
    for name, layer in main:
        left = size[0] // 3
        frames = tuple(frame.crop((left, 0, left + 144, size[1])) for frame in layer.frames)
        if layer.role or layer.scroll:
            frames = tuple(flush_edges(frame, 12) for frame in frames)
        else:
            # Leave transient details outside the side strip's blended wrap seam.
            fade = np.r_[np.linspace(0, 1, 12), np.ones(120), np.linspace(1, 0, 12)]
            for frame in frames:
                alpha = np.asarray(frame.getchannel("A"))
                frame.putalpha(Image.fromarray(np.rint(alpha * fade).astype(np.uint8)))
        if any(frame.getbbox() for frame in frames):
            side[f"{name}_side"] = replace(layer, frames=frames)
    groups["city_side"] = side
    return groups
