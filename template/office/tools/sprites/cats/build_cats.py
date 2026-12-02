#!/usr/bin/env python3
"""Rebuild the cat sheets and previews with Pillow."""
from __future__ import annotations

import argparse
import json
from dataclasses import dataclass
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont

ROOT = Path(__file__).resolve().parent
SIZE = 32
ANCHOR = (16, 30)
NEAREST = Image.Resampling.NEAREST
INK = '#171425'
NIGHT = '#10172b'
PANEL = '#18213a'
CREAM = '#ffe2b4'
PAPER = '#f1d4a6'
ROSE = '#a96577'
PINK = '#df97a1'
GOLD = '#f5bf55'
MINT = '#9ee6b5'
YELLOW_GREEN = '#c6cf64'
BLUE = '#83c9f6'
WHITE = '#fff0de'
SPARK = '#fff0b1'

LEGACY = [
    ('idle', 4, 4, True), ('type', 4, 9, True), ('think', 4, 3, True),
    ('eureka', 4, 8, False), ('talk', 4, 8, True), ('walk_down', 4, 8, True),
    ('walk_up', 4, 8, True), ('walk_side', 4, 8, True), ('carry_side', 4, 8, True),
    ('raise_paw', 2, 3, True), ('sleep', 4, 3, True), ('celebrate', 6, 9, False),
    ('exhausted', 4, 3, False), ('error', 2, 7, False), ('sit_sofa', 2, 2, True),
]
NEW = [
    ('sleep_bed', 4, 3, True), ('doze_desk', 4, 3, True), ('paint', 4, 5, True),
    ('read', 4, 3, True), ('lab', 4, 4, True), ('drink', 4, 6, True),
    ('perch', 4, 3, True), ('bench_sit', 4, 3, True), ('stretch', 6, 6, False),
    ('deliver', 4, 6, False),
]
ROWS = LEGACY + NEW

GRAY = ('#51405c', '#79647f', '#a18ba4', '#c4adbb', '#e0c6c7')
KITTEN_GRAY = (*GRAY[:3], '#b39db2')
GINGER = ('#7c3534', '#b8532d', '#e47f39', '#f7ab57', '#ffe0a6')
SNOW = ('#665c81', '#9e93ae', '#cfc2ce', '#eee0da', WHITE)
BLACK = ('#272138', '#43394f', '#655572', '#8c7791', '#ead8ce')
SEAL = ('#4e2c39', '#78504b', '#a6735e', '#cf9c77', '#f6d6a8')
SIAMESE = ('#8d656d', '#ba8e83', '#e0b493', '#f9d5a4', '#ffebc7')


@dataclass(frozen=True)
class Cat:
    coat: tuple
    height: int
    body: int
    fluff: int = 0
    mark: str = ''
    eyes: tuple = (GOLD, GOLD)
    patch: bool = False



CAST = {
    'angpao': Cat(GRAY, 26, 11, 3),
    'taifoon': Cat(GRAY, 24, 9, 2, patch=True),
    'timsum': Cat(GRAY, 19, 7, 1, patch=True),
    'phayu': Cat(GINGER, 23, 9, 3, 'tabby'),
    'bonus': Cat(GINGER, 21, 7, 0, 'tabby', (MINT, MINT)),
    'pool-cow': Cat(SNOW, 22, 8, 0, 'cow', (MINT, MINT)),
    'pool-orange': Cat(GINGER, 21, 7, 0, 'ginger_white'),
    'pool-tuxedo': Cat(BLACK, 22, 8, 0, 'tux', (YELLOW_GREEN, YELLOW_GREEN)),
    'pool-khaomanee': Cat(SNOW, 22, 8, 1, 'white', (BLUE, GOLD)),
    'pool-siamese': Cat(SIAMESE, 24, 7, 0, 'siamese', (BLUE, BLUE)),
    'pool-mainecoon': Cat(SEAL, 25, 10, 3, 'coon'),
}


def polygon(draw, points, color, edge=None):
    draw.polygon(points, fill=color)
    if edge:
        draw.line([*points, points[0]], fill=edge)



# Nominal widths and heights before the per-cat size adjustment.
@dataclass(frozen=True)
class Pose:
    source: str
    cell: int
    size: tuple
    nudge: int = 0


POSES = {
    'front': Pose('poses', 0, (26, 26), nudge=1),
    'side': Pose('poses', 2, (29, 24)),
    'down': Pose('poses', 3, (18, 27)),
    'type': Pose('poses', 4, (27, 26), nudge=1),
    'think': Pose('poses', 5, (26, 27)),
    'carry': Pose('poses', 6, (29, 24)),
    'wave': Pose('poses', 7, (26, 26), nudge=1),
    'curl': Pose('poses', 8, (28, 18)),
    'doze': Pose('poses', 9, (26, 18)),
    'read': Pose('poses', 11, (26, 25), nudge=1),
    'lab': Pose('poses', 12, (25, 22)),
    'cup': Pose('poses', 13, (26, 23)),
    'loaf': Pose('poses', 14, (28, 18)),
    'stretch': Pose('poses', 15, (30, 26)),
    'paint': Pose('gestures', 0, (28, 25)),
    'up': Pose('gestures', 1, (23, 26)),
    'stride': Pose('gestures', 2, (29, 23)),
    'cheer': Pose('gestures', 3, (25, 27)),
    'tired': Pose('gestures', 4, (29, 19)),
    'report': Pose('gestures', 5, (30, 25)),
}
CAST_CELLS = ['angpao', 'taifoon', 'timsum', 'phayu', 'bonus', 'pool-cow',
              'pool-orange', 'pool-tuxedo', 'pool-khaomanee', 'pool-siamese', 'pool-mainecoon']
SHORTHAIR = {
    'front': Pose('shorthair', 0, (22, 26)),
    'down': Pose('shorthair', 1, (25, 26)),
    'side': Pose('shorthair', 2, (29, 23)),
    'stride': Pose('shorthair', 2, (29, 24)),
    'up': Pose('shorthair', 3, (20, 27)),
    'cup': Pose('shorthair', 4, (25, 23)),
    'curl': Pose('shorthair', 5, (28, 19)),
}
SOURCE_GRIDS = {'poses': (4, 4), 'cast': (4, 3), 'gestures': (3, 2), 'shorthair': (3, 2)}
PROPS = ('#45527d', '#637bb0', BLUE, '#86543f', '#ba814f', PAPER, CREAM, '#bd86dc')
SEAL_POINTS = (SEAL[0], SEAL[1], SEAL[2])
BLACK_SPOTS = (BLACK[0], BLACK[1], BLACK[2])
EYE_FIX_CATS = ('pool-siamese', 'pool-tuxedo')
EYE_FIX_ROWS = ('idle', 'talk', 'walk_down', 'sleep_bed')
FLUFF_CATS = ('angpao', 'taifoon', 'timsum')


@dataclass(frozen=True)
class Markings:
    # Pixel coordinates on the nominal pose grid, before character sizing.
    eyes: tuple
    nose: tuple | None
    ears: tuple
    bib: tuple
    paws: tuple
    tail: tuple
    haunch: tuple
    prop: tuple = ()
    closed: bool = False
    profile: int = 0


MARKINGS = {
    ('poses', 0): Markings(((7, 8), (14, 8)), (10, 9), ((4, 0, 8, 5), (13, 0, 18, 5)),
        ((6, 11), (15, 11), (16, 14), (12, 19), (8, 18), (5, 14)),
        ((1, 21, 6, 24), (8, 21, 14, 24), (16, 21, 19, 24)), ((20, 14), (25, 14), (25, 25), (18, 25)), (16, 18, 4, 5)),
    ('poses', 2): Markings(((21, 10),), (26, 11), ((15, 5, 20, 9), (23, 4, 27, 9)),
        ((25, 13), (28, 14), (25, 18), (22, 16)),
        ((1, 18, 4, 22), (9, 20, 12, 22), (14, 21, 17, 23), (20, 19, 24, 23)),
        ((0, 0), (9, 0), (8, 5), (6, 6), (5, 11), (1, 11), (0, 8)), (9, 13, 5, 4), profile=1),
    ('poses', 3): Markings(((6, 15), (12, 15)), (9, 17), ((2, 9, 6, 13), (12, 9, 15, 13)),
        ((6, 19), (12, 19), (10, 22), (8, 22)), ((6, 23, 10, 26),),
        ((2, 0), (14, 0), (14, 6), (10, 8), (4, 7)), (8, 8, 4, 2)),
    ('poses', 4): Markings(((8, 9), (15, 9)), (12, 10), ((4, 0, 8, 5), (15, 0, 20, 5)),
        ((8, 12), (16, 12), (16, 15), (12, 17), (7, 15)), (),
        ((21, 14), (26, 15), (26, 24), (20, 24)), (19, 17, 3, 4),
        ((4, 22), (18, 22), (21, 25), (1, 25))),
    ('poses', 5): Markings(((9, 8), (15, 6)), (13, 9), ((3, 2, 7, 8), (13, 0, 17, 5)),
        ((7, 13), (13, 12), (17, 13), (14, 18), (11, 20), (6, 17)),
        ((9, 23, 11, 26), (13, 23, 16, 26), (15, 12, 19, 15)),
        ((20, 17), (25, 17), (25, 25), (20, 25)), (4, 21, 4, 4)),
    ('poses', 6): Markings(((21, 10),), (26, 12), ((15, 5, 20, 9), (23, 4, 27, 9)),
        ((23, 14), (26, 14), (24, 18), (21, 17)),
        ((1, 18, 4, 21), (9, 20, 13, 22), (20, 19, 24, 22)),
        ((0, 0), (9, 0), (8, 5), (6, 6), (5, 11), (1, 11), (0, 8)), (9, 13, 5, 4),
        ((22, 14), (26, 14), (28, 17), (27, 19), (23, 19)), profile=1),
    ('poses', 7): Markings(((7, 7), (14, 7)), (11, 9), ((4, 0, 8, 5), (14, 0, 19, 5)),
        ((6, 12), (14, 12), (15, 16), (11, 19), (8, 17)),
        ((1, 22, 6, 25), (8, 22, 11, 25), (14, 22, 18, 25), (15, 11, 19, 15)),
        ((20, 15), (25, 15), (25, 25), (19, 25)), (16, 20, 3, 4)),
    ('poses', 8): Markings(((7, 12), (13, 11)), (10, 12), ((2, 5, 6, 10), (12, 3, 16, 8)),
        ((5, 14), (14, 13), (15, 16), (6, 17)), ((4, 15, 9, 17), (10, 15, 14, 17)),
        ((18, 10), (23, 8), (27, 9), (27, 16), (21, 17), (16, 16)), (17, 5, 6, 5), closed=True),
    ('poses', 9): Markings(((8, 11), (15, 11)), (12, 12), ((3, 3, 7, 8), (15, 3, 19, 8)),
        ((6, 12), (17, 12), (17, 15), (7, 15)), ((5, 14, 8, 17), (14, 14, 18, 17)),
        ((20, 8), (25, 11), (25, 15), (20, 15)), (11, 2, 7, 3), closed=True),
    ('poses', 11): Markings(((8, 8), (15, 8)), (11, 10), ((4, 0, 8, 5), (14, 0, 18, 5)),
        ((6, 12), (15, 12), (17, 15), (7, 15)), ((4, 21, 8, 24), (14, 21, 18, 24)),
        ((20, 15), (25, 16), (25, 24), (20, 24)), (2, 18, 3, 5)),
    ('poses', 12): Markings(((6, 16), (12, 16)), (9, 17), ((2, 8, 6, 13), (11, 8, 15, 13)),
        ((4, 18), (13, 18), (13, 21), (4, 21)), ((2, 18, 5, 21), (10, 19, 14, 21)),
        ((18, 9), (24, 11), (24, 16), (20, 17)), (10, 5, 6, 4)),
    ('poses', 13): Markings(((5, 12), (14, 12)), (10, 14), ((2, 4, 6, 9), (13, 4, 17, 9)),
        ((5, 14), (15, 14), (16, 17), (4, 17)), ((3, 17, 6, 20), (14, 17, 17, 20)),
        ((21, 10), (25, 12), (25, 19), (20, 19)), (11, 3, 7, 3),
        ((7, 16), (14, 16), (15, 21), (7, 21)), closed=True),
    ('poses', 14): Markings(((5, 7), (12, 7)), (9, 9), ((3, 0, 7, 6), (11, 0, 16, 5)),
        ((5, 12), (15, 11), (17, 13), (13, 16), (5, 16)), ((3, 14, 7, 17), (10, 14, 14, 17)),
        ((20, 10), (27, 9), (27, 17), (17, 17)), (21, 7, 5, 5)),
    ('poses', 15): Markings(((8, 16), (13, 17)), (8, 18), ((6, 11, 10, 15), (14, 12, 18, 16)),
        ((7, 19), (15, 19), (14, 23), (8, 23)), ((0, 22, 5, 25), (5, 22, 10, 25), (23, 21, 27, 24)),
        ((16, 0), (29, 0), (29, 10), (24, 9), (23, 6), (16, 6)), (22, 13, 5, 4), closed=True),
    ('gestures', 0): Markings(((9, 7),), (8, 9), ((10, 1, 15, 6), (13, 2, 17, 7)),
        ((8, 11), (15, 11), (18, 14), (12, 16), (9, 15)),
        ((5, 12, 9, 15), (10, 20, 13, 23), (17, 20, 21, 23)),
        ((22, 16), (27, 17), (27, 24), (20, 24)), (19, 17, 4, 4),
        ((0, 11), (4, 12), (6, 14), (0, 13)), profile=-1),
    ('gestures', 1): Markings((), None, ((3, 0, 7, 6), (11, 0, 15, 6)), (),
        ((3, 17, 6, 20), (10, 22, 15, 25)), ((14, 8), (22, 8), (22, 16), (18, 19), (11, 19), (11, 15)), (9, 13, 5, 5)),
    ('gestures', 2): Markings(((23, 9),), (27, 10), ((16, 4, 21, 8), (24, 3, 28, 8)),
        ((23, 12), (28, 12), (25, 16), (21, 15)),
        ((2, 18, 5, 22), (10, 19, 14, 22), (17, 19, 20, 22), (23, 16, 28, 19)),
        ((0, 0), (10, 0), (9, 5), (7, 6), (6, 11), (1, 11)), (10, 12, 5, 4), profile=1),
    ('gestures', 3): Markings(((9, 6), (15, 6)), (12, 7), ((6, 0, 10, 5), (15, 0, 19, 5)),
        ((7, 10), (17, 10), (17, 15), (12, 18), (7, 14)),
        ((0, 8, 4, 12), (20, 8, 24, 12), (3, 22, 8, 26), (10, 23, 14, 26), (16, 22, 20, 26)),
        ((19, 19), (24, 19), (24, 26), (19, 26)), (16, 20, 3, 4)),
    ('gestures', 4): Markings(((9, 13), (16, 13)), (13, 14), ((6, 6, 10, 12), (15, 6, 21, 12)),
        ((8, 15), (17, 15), (18, 18), (8, 18)), ((5, 16, 9, 18), (17, 16, 21, 18)),
        ((22, 10), (28, 9), (28, 17), (22, 17)), (13, 4, 7, 3)),
    ('gestures', 5): Markings(((15, 6),), (17, 8), ((9, 1, 13, 6), (13, 0, 15, 4)),
        ((13, 10), (18, 10), (16, 15), (10, 15)),
        ((20, 10, 24, 13), (8, 21, 12, 24), (13, 21, 15, 24)),
        ((0, 17), (4, 17), (8, 19), (8, 24), (0, 24)), (7, 16, 4, 4),
        ((24, 8), (29, 8), (29, 13), (23, 14)), profile=1),
    ('shorthair', 0): Markings(((6, 9), (12, 9)), (9, 10), ((1, 0, 6, 6), (12, 0, 17, 6)),
        ((5, 13), (12, 13), (13, 16), (9, 19), (5, 17)),
        ((1, 22, 4, 25), (6, 22, 8, 25), (10, 22, 12, 25), (14, 22, 16, 25)),
        ((16, 17), (21, 17), (21, 25), (17, 25)), (14, 20, 3, 4)),
    ('shorthair', 1): Markings(((14, 11), (20, 11)), (18, 13), ((10, 4, 15, 10), (19, 3, 23, 9)),
        ((14, 15), (21, 15), (18, 19), (14, 19)), ((1, 19, 5, 22), (8, 20, 12, 23), (13, 21, 18, 25)),
        ((0, 0), (6, 0), (6, 5), (4, 7), (5, 9), (0, 10)), (6, 13, 4, 5)),
    ('shorthair', 2): Markings(((24, 7),), (27, 9), ((18, 0, 22, 6), (23, 0, 26, 5)),
        ((23, 11), (28, 11), (24, 15), (21, 14)), ((1, 18, 3, 21), (8, 20, 12, 22), (15, 20, 18, 22), (21, 18, 25, 21)),
        ((0, 0), (6, 0), (6, 3), (3, 6), (6, 10), (4, 12), (0, 8)), (9, 13, 5, 4), profile=1),
    ('shorthair', 3): Markings((), None, ((4, 0, 8, 6), (13, 0, 17, 6)), (),
        ((5, 20, 8, 23), (9, 23, 13, 26)), ((0, 12), (4, 12), (7, 14), (8, 20), (5, 20), (3, 15), (0, 16)), (10, 15, 5, 5)),
    ('shorthair', 4): Markings(((5, 12), (12, 12)), (9, 14), ((1, 4, 6, 10), (13, 4, 17, 10)),
        ((4, 14), (15, 14), (15, 18), (4, 18)), ((2, 16, 5, 19), (13, 16, 16, 19)),
        ((19, 9), (24, 11), (24, 18), (19, 19)), (12, 3, 7, 3),
        ((6, 16), (13, 16), (14, 21), (6, 21)), closed=True),
    ('shorthair', 5): Markings(((5, 12), (11, 12)), (9, 14), ((1, 5, 6, 10), (11, 4, 16, 9)),
        ((4, 14), (13, 14), (14, 17), (4, 18)), ((4, 15, 7, 18), (8, 15, 12, 18)),
        ((22, 10), (27, 10), (27, 17), (23, 18), (13, 18), (13, 15)), (18, 6, 6, 5), closed=True),
}
# Both side walks share an atlas cell. Their grid differs by one row.
MARK_GRID_HEIGHT = {('shorthair', 2): 23}

# Fold and overlap lines follow anatomy. They keep the eyes, legs and tail
# readable on solid coats without carrying over the atlas's tabby texture.
FUR_SEAMS = {
    ('poses', 0): (((5, 15), (7, 18), (7, 24)), ((16, 15), (15, 19), (15, 24)), ((20, 16), (20, 23))),
    ('poses', 2): (((11, 13), (10, 16), (7, 18)), ((17, 14), (18, 17), (21, 19)), ((5, 9), (4, 12))),
    ('poses', 3): (((4, 7), (8, 8), (12, 7)), ((5, 20), (7, 22), (11, 22))),
    ('poses', 4): (((3, 17), (4, 20), (6, 21)), ((18, 17), (17, 20), (20, 21)), ((21, 16), (23, 22))),
    ('poses', 5): (((5, 14), (7, 19), (7, 25)), ((16, 15), (15, 19), (13, 21), (13, 25)), ((20, 19), (20, 24))),
    ('poses', 6): (((11, 13), (10, 16), (7, 18)), ((17, 14), (18, 17), (21, 19))),
    ('poses', 7): (((5, 15), (7, 19), (7, 24)), ((14, 15), (14, 19), (13, 22), (13, 25)), ((20, 18), (20, 24))),
    ('poses', 8): (((16, 8), (18, 9), (17, 12), (15, 14)), ((18, 13), (20, 11), (24, 10)), ((8, 15), (9, 17))),
    ('poses', 9): (((5, 9), (4, 12), (5, 14)), ((20, 9), (21, 12), (19, 14)), ((9, 15), (13, 15))),
    ('poses', 11): (((3, 15), (2, 19), (4, 22)), ((19, 16), (20, 20), (19, 23))),
    ('poses', 12): (((5, 7), (9, 7), (13, 5), (15, 5), (17, 8), (17, 13)), ((18, 11), (19, 15))),
    ('poses', 13): (((4, 9), (3, 12), (4, 16)), ((18, 8), (19, 12), (18, 17))),
    ('poses', 14): (((5, 12), (8, 13), (15, 13)), ((16, 10), (17, 12), (18, 14), (23, 15))),
    ('poses', 15): (((16, 15), (18, 17), (19, 20), (17, 22)), ((22, 14), (23, 17), (23, 21)), ((5, 23), (5, 25))),
    ('gestures', 0): (((15, 10), (16, 14), (14, 16), (14, 22)), ((20, 15), (19, 19), (21, 21))),
    ('gestures', 1): (((5, 14), (7, 17), (7, 19)), ((16, 11), (12, 14), (12, 18))),
    ('gestures', 2): (((11, 12), (10, 15), (7, 17)), ((18, 13), (20, 16), (22, 16))),
    ('gestures', 3): (((5, 11), (7, 15), (8, 19), (8, 25)), ((19, 11), (17, 15), (16, 19), (15, 25))),
    ('gestures', 4): (((6, 8), (10, 5), (16, 5), (20, 8)), ((4, 11), (4, 16)), ((22, 11), (23, 15))),
    ('gestures', 5): (((7, 14), (12, 16), (13, 21)), ((3, 19), (7, 18), (9, 19), (8, 22))),
    ('shorthair', 0): (((5, 16), (6, 20), (5, 24)), ((12, 16), (13, 20), (13, 24)), ((9, 22), (9, 25)), ((17, 19), (17, 23))),
    ('shorthair', 1): (((4, 10), (8, 11), (9, 15), (7, 18)), ((12, 17), (13, 20), (16, 21))),
    ('shorthair', 2): (((9, 12), (8, 16), (5, 17)), ((19, 12), (17, 15), (19, 17), (21, 17))),
    ('shorthair', 3): (((3, 10), (8, 12), (13, 12), (16, 10)), ((7, 17), (8, 20), (10, 21))),
    ('shorthair', 4): (((17, 7), (18, 11), (17, 15)), ((18, 16), (20, 14), (22, 14)), ((4, 8), (5, 10))),
    ('shorthair', 5): (((15, 7), (16, 10), (15, 14)), ((15, 16), (18, 14), (22, 13), (24, 14)), ((7, 16), (7, 18))),
}

# Tapered locks on the nominal pose grid. Each group follows the direction of
# the coat over the cheeks, ruff, shoulders or tail of that pose.
FUR_LOCKS = {
    ('poses', 0): ((4, 8, 2, 10), (17, 8, 19, 10), (5, 13, 8, 16), (9, 14, 11, 18),
                   (15, 13, 13, 17), (22, 15, 24, 18), (23, 19, 20, 21), (3, 18, 5, 20)),
    ('poses', 2): ((3, 2, 2, 5), (6, 2, 4, 6), (8, 10, 6, 13), (13, 11, 11, 14),
                   (17, 10, 15, 13), (19, 14, 17, 17), (23, 15, 21, 19), (26, 17, 24, 20)),
    ('poses', 3): ((6, 2, 4, 4), (10, 2, 12, 5), (6, 9, 3, 12), (11, 9, 14, 12),
                   (3, 16, 2, 18), (14, 16, 16, 18), (6, 19, 8, 22), (12, 19, 10, 22)),
    ('poses', 4): ((5, 9, 3, 11), (19, 8, 21, 10), (6, 13, 8, 16), (10, 13, 12, 16),
                   (16, 13, 14, 16), (23, 15, 25, 18), (24, 19, 22, 21)),
    ('poses', 5): ((5, 8, 3, 11), (17, 8, 19, 10), (7, 14, 8, 17), (10, 15, 11, 19),
                   (15, 13, 13, 17), (22, 17, 24, 20), (23, 20, 20, 22), (4, 19, 2, 22)),
    ('poses', 6): ((3, 2, 2, 5), (6, 2, 4, 6), (8, 9, 6, 12), (13, 10, 11, 13),
                   (17, 10, 15, 13), (19, 14, 17, 17), (22, 16, 20, 19)),
    ('poses', 7): ((4, 8, 2, 10), (18, 8, 20, 10), (6, 13, 8, 16), (10, 14, 11, 18),
                   (14, 14, 13, 17), (22, 16, 24, 19), (23, 20, 20, 22), (3, 19, 4, 22)),
    ('poses', 8): ((14, 2, 10, 4), (18, 2, 16, 5), (22, 3, 21, 7), (4, 10, 2, 12),
                   (15, 10, 17, 13), (23, 10, 20, 12), (25, 12, 22, 15), (19, 14, 16, 16)),
    ('poses', 9): ((10, 2, 7, 4), (14, 2, 18, 4), (7, 7, 4, 10), (18, 7, 20, 10),
                   (5, 11, 3, 13), (19, 11, 21, 14), (22, 10, 24, 13)),
    ('poses', 11): ((5, 8, 3, 10), (17, 8, 19, 10), (6, 12, 8, 15), (12, 12, 13, 15),
                   (16, 12, 17, 14), (22, 16, 24, 19), (23, 20, 20, 22)),
    ('poses', 12): ((9, 2, 6, 5), (13, 2, 11, 5), (16, 4, 16, 7), (7, 7, 4, 9),
                   (20, 10, 23, 13), (22, 13, 20, 16), (4, 14, 2, 17), (14, 14, 16, 17)),
    ('poses', 13): ((9, 2, 6, 5), (13, 2, 12, 5), (16, 3, 17, 6), (4, 11, 2, 14),
                   (16, 11, 18, 14), (22, 11, 24, 14), (23, 15, 21, 17)),
    ('poses', 14): ((3, 7, 1, 9), (15, 7, 17, 10), (5, 11, 7, 13), (11, 11, 12, 14),
                   (19, 4, 22, 7), (23, 8, 26, 10), (25, 11, 22, 13), (23, 14, 19, 16)),
    ('poses', 15): ((21, 2, 19, 4), (25, 2, 27, 5), (27, 5, 28, 8), (20, 9, 17, 12),
                   (23, 10, 23, 14), (22, 15, 20, 19), (16, 16, 14, 19), (12, 19, 8, 21)),
    ('gestures', 0): ((14, 4, 17, 7), (15, 8, 18, 11), (10, 11, 12, 14), (13, 12, 15, 16),
                   (17, 15, 16, 19), (23, 17, 26, 19), (25, 20, 22, 22)),
    ('gestures', 1): ((5, 5, 2, 7), (11, 5, 13, 8), (5, 9, 3, 12), (9, 9, 8, 13),
                   (6, 13, 7, 16), (16, 9, 20, 11), (17, 12, 20, 14), (16, 15, 13, 17)),
    ('gestures', 2): ((3, 1, 2, 4), (6, 2, 4, 6), (8, 9, 6, 12), (13, 10, 11, 13),
                   (18, 9, 16, 12), (20, 13, 18, 16), (24, 14, 22, 17)),
    ('gestures', 3): ((6, 7, 5, 9), (18, 6, 19, 8), (8, 11, 10, 14), (11, 12, 12, 16),
                   (16, 11, 14, 15), (20, 19, 22, 21), (21, 22, 18, 24), (5, 19, 7, 22)),
    ('gestures', 4): ((10, 2, 7, 4), (14, 2, 14, 5), (18, 3, 21, 5), (6, 9, 3, 12),
                   (19, 9, 21, 12), (23, 10, 26, 12), (25, 13, 22, 15)),
    ('gestures', 5): ((9, 5, 7, 8), (10, 9, 7, 11), (11, 11, 12, 14), (15, 11, 14, 15),
                   (10, 15, 9, 18), (3, 17, 1, 19), (5, 19, 3, 22), (6, 21, 5, 23)),
}

# Edge tufts are placed from the nearest contour at each guide. These guides
# stay above the paws and away from the moving ends of furniture props.
FUR_EDGES = {
    ('poses', 0): ((3, 8, -1), (18, 10, 1), (2, 16, -1), (23, 19, 1)),
    ('poses', 2): ((3, 3, -1), (6, 6, 1), (17, 8, -1), (26, 15, 1)),
    ('poses', 3): ((4, 3, -1), (12, 5, 1), (2, 11, -1), (15, 16, 1)),
    ('poses', 4): ((4, 9, -1), (20, 10, 1), (3, 16, -1), (25, 18, 1)),
    ('poses', 5): ((4, 10, -1), (20, 10, 1), (3, 18, -1), (24, 20, 1)),
    ('poses', 6): ((3, 3, -1), (6, 6, 1), (17, 8, -1), (5, 16, -1)),
    ('poses', 7): ((3, 8, -1), (19, 9, 1), (3, 16, -1), (23, 19, 1)),
    ('poses', 8): ((7, 4, -1), (3, 10, -1), (23, 5, 1), (25, 13, 1)),
    ('poses', 9): ((6, 5, -1), (4, 10, -1), (18, 5, 1), (22, 12, 1)),
    ('poses', 11): ((3, 8, -1), (18, 10, 1), (3, 15, -1), (23, 19, 1)),
    ('poses', 12): ((5, 6, -1), (2, 14, -1), (16, 5, 1), (22, 13, 1)),
    ('poses', 13): ((7, 4, -1), (3, 12, -1), (16, 5, 1), (22, 14, 1)),
    ('poses', 14): ((3, 7, -1), (20, 5, 1), (25, 10, 1), (24, 14, 1)),
    ('poses', 15): ((18, 3, -1), (27, 4, 1), (16, 9, -1), (24, 12, 1)),
    ('gestures', 0): ((17, 7, 1), (17, 12, 1), (14, 15, -1), (25, 19, 1)),
    ('gestures', 1): ((4, 5, -1), (11, 6, 1), (4, 12, -1), (20, 13, 1)),
    ('gestures', 2): ((3, 3, -1), (6, 6, 1), (18, 8, -1), (26, 11, 1)),
    ('gestures', 3): ((6, 6, -1), (18, 7, 1), (5, 18, -1), (21, 20, 1)),
    ('gestures', 4): ((8, 4, -1), (4, 11, -1), (18, 4, 1), (25, 12, 1)),
    ('gestures', 5): ((8, 7, -1), (14, 10, 1), (5, 13, -1), (2, 20, -1)),
}

# Small secondary cow spot on the lifted or visible outer hip.
COW_HIP_SPOTS = {
    ('poses', 4): (3, 19, 1.7, 2.2),
    ('poses', 5): (19, 20, 2.8, 3),
    ('poses', 7): (3, 20, 1.8, 2.5),
    ('poses', 11): (17, 21, 2.5, 2),
    ('gestures', 3): (5, 22, 1.8, 2.2),
    ('shorthair', 0): (3, 19, 1.8, 2.5),
}
# The orange-and-white cat has a small cream tail tip in its idle pose.
ORANGE_TAIL_TIPS = {
    ('poses', 2): (7, 2), ('poses', 4): (24, 16), ('poses', 5): (23, 19),
    ('poses', 6): (7, 2), ('poses', 7): (23, 17), ('poses', 9): (24, 12),
    ('poses', 11): (23, 17), ('poses', 12): (23, 12), ('poses', 13): (23, 14),
    ('poses', 14): (25, 12), ('poses', 15): (18, 4), ('gestures', 0): (24, 19),
    ('gestures', 2): (8, 2), ('gestures', 3): (22, 20), ('gestures', 4): (26, 13),
    ('gestures', 5): (3, 19), ('shorthair', 0): (19, 19), ('shorthair', 1): (4, 1),
    ('shorthair', 2): (3, 1), ('shorthair', 3): (2, 13),
    ('shorthair', 4): (22, 12), ('shorthair', 5): (14, 16),
}
TAIL, BIB, PAW, EAR, PROP, INNER_EAR = range(1, 7)

CAST_FEATURES = {
    'angpao': ((7, 6), (13, 7), (9, 9)),
    'taifoon': ((6, 7), (12, 7), (8, 9)),
    'timsum': ((4, 6), (9, 6), (6, 8)),
    'phayu': ((5, 6), (11, 7), (7, 9)),
    'bonus': ((4, 7), (10, 7), (6, 9)),
    'pool-cow': ((4, 6), (9, 7), (6, 8)),
    'pool-orange': ((4, 7), (9, 7), (6, 9)),
    'pool-tuxedo': ((3, 7), (9, 7), (6, 8)),
    'pool-khaomanee': ((4, 6), (10, 7), (7, 8)),
    'pool-siamese': ((4, 8), (10, 8), (7, 9)),
    'pool-mainecoon': ((5, 8), (10, 8), (7, 10)),
}


def rgb(color):
    return tuple(bytes.fromhex(color.lstrip('#')))


def largest_shape(mask):
    """Clear debris and disconnected marks from the generated alpha."""
    mask = mask.copy()
    best = None
    best_area = 0
    while box := mask.getbbox():
        row = mask.crop((box[0], box[1], box[2], box[1] + 1))
        start = (box[0] + row.getbbox()[0], box[1])
        ImageDraw.floodfill(mask, start, 127)
        component = mask.point(lambda a: 255 if a == 127 else 0)
        area = component.histogram()[255]
        if area > best_area:
            best, best_area = component, area
        mask.paste(0, mask=component)
    if best is None:
        raise ValueError('Generated cell has no opaque art')
    return best


def load_source():
    sources = {}
    for name, (cols, rows) in SOURCE_GRIDS.items():
        atlas = Image.open(ROOT / 'source' / (name + '.png')).convert('RGBA')
        slots = set(range(len(CAST))) if name == 'cast' else {
            pose.cell for pose in (*POSES.values(), *SHORTHAIR.values()) if pose.source == name
        }
        for index in sorted(slots):
            col, row = index % cols, index // cols
            cell = atlas.crop((col * atlas.width // cols, row * atlas.height // rows,
                               (col + 1) * atlas.width // cols, (row + 1) * atlas.height // rows))
            cutoff = 205 if (name, index) == ('poses', 9) else 175
            mask = largest_shape(cell.getchannel('A').point(lambda a: 255 if a >= cutoff else 0))
            cell.putalpha(mask)
            sources[name, index] = cell.crop(mask.getbbox())
    return sources


def nearest(color, colors):
    r, g, b = color
    return min(colors, key=lambda v: 2 * (r - v[0]) ** 2 + 3 * (g - v[1]) ** 2 + (b - v[2]) ** 2)


def tone_at(color):
    r, g, b = color
    light = (r * 2 + g * 3 + b) // 6
    return sum(light >= value for value in (88, 115, 143, 174))


def in_oval(x, y, cx, cy, w, h):
    return ((x - cx) / w) ** 2 + ((y - cy) / h) ** 2 <= 1


def paint_features(art, cat, eyes, nose, profile, blink, transform):
    draw = ImageDraw.Draw(art)

    def point(x, y, color):
        if 0 <= x < art.width and 0 <= y < art.height and art.getpixel((x, y))[3]:
            draw.point((x, y), color)

    for index, (cx, cy) in enumerate(eyes):
        x, y = transform(cx, cy)
        # A profile looking to screen left shows the cat's left eye.
        iris = cat.eyes[1 if profile < 0 else index]
        if blink:
            point(x - 1, y, INK)
            point(x, y, INK)
        else:
            point(x, y - 1, INK)
            point(x - 1, y - 1, INK)
            point(x, y, iris)
            point(x - 1, y, INK)
    if nose is None:
        return None
    x, y = transform(*nose)
    point(x, y, ROSE if cat.mark == 'siamese' else PINK)
    point(x, y + 1, INK)
    point(x + (1 if profile < 0 else -1), y + 2, INK)
    if cat.patch:
        # The cat's left corner appears on the viewer's right in front view.
        # In profile, tuck the patch against the visible edge of the muzzle.
        side = -1 if profile > 0 else 1
        point(x + side, y + 1, WHITE)
        point(x + side * 2, y + 1, WHITE)
        if profile <= 0:
            point(x + side * 2, y + 2, WHITE)
    return x, y


def identity_art(raw, cat_id, size, blink):
    cat = CAST[cat_id]
    palette = set(cat.coat) | {INK, ROSE, PINK}
    if cat.mark in ('cow', 'tux'):
        palette |= {WHITE, *BLACK_SPOTS}
    if cat.mark == 'siamese':
        palette.update(SEAL_POINTS)
    colors = tuple(map(rgb, sorted(palette)))
    base_w = 26 if cat_id == 'angpao' else min(cat.height + 2, 25)
    w, h = size

    def transform(x, y):
        return int((x + .5) * w / base_w), int((y + .5) * h / cat.height)

    ex, other, nose = CAST_FEATURES[cat_id]
    out = raw.resize(size, NEAREST)
    pix = out.load()
    for y in range(h):
        for x in range(w):
            r, g, b, a = pix[x, y]
            if not a:
                continue
            u, v = (x + .5) * base_w / w - .5, (y + .5) * cat.height / h - .5
            value = nearest((r, g, b), colors)
            around_eyes = any(abs(u - cx) < 1.8 and cy - 1.8 < v < cy + .8
                              for cx, cy in (ex, other))
            if around_eyes:
                if cat.mark == 'siamese':
                    value = rgb(SEAL[1])
                elif cat.mark in ('tux', 'cow') and (cat.mark == 'tux' or u > nose[0]):
                    value = rgb(BLACK[0])
                else:
                    value = rgb(cat.coat[3] if cat.mark in ('white', 'cow') else cat.coat[2])
            elif value in (rgb(PINK), rgb(ROSE)) and v >= 5:
                if cat.mark == 'tux':
                    value = rgb(WHITE if u < 9 and v > 8 or v > 19 and u < 11 else BLACK[0])
                elif cat.mark == 'siamese':
                    value = rgb(SEAL[1] if v < 11 or v > 19 else SIAMESE[3])
                else:
                    value = rgb(cat.coat[2] if cat.mark != 'cow' else SNOW[2])
            if cat.mark == 'siamese' and value != rgb(INK):
                mask = in_oval(u, v, nose[0], nose[1] - 1.1, 5.7, 4.5)
                ears = (u < 6 or 9 < u < 15) and v < 6
                paws = (4 <= u <= 11 and v > 18) or (15 <= u <= 18 and v > 19)
                tail = (v > 20 and u > 12) or (v > 15 and u > 21)
                if mask or ears or paws or tail:
                    value = rgb(SEAL[1 if mask else 0 if tone_at((r, g, b)) < 1 else 2])
                else:
                    value = rgb(SIAMESE[2 + min(2, max(0, tone_at((r, g, b)) - 1))])
            if cat.mark == 'tux':
                if value == rgb(BLACK[2]):
                    value = rgb(BLACK[1])
                elif value == rgb(BLACK[1]) and v > 4:
                    value = rgb(BLACK[0])
                elif value == rgb(BLACK[3]):
                    value = rgb(BLACK[1])
                elif (in_oval(u, v, 6, 13, 2.3, 4.2) or
                      in_oval(u, v, 6, 10, 3, 1.7) or (v >= 19 and 4 <= u <= 10)):
                    if value != rgb(INK):
                        value = rgb(WHITE)
            if cat.mark in ('cow', 'white') and value == rgb(cat.coat[0]) and v > 9:
                value = rgb(SNOW[2])
            pix[x, y] = (*value, 255)
    mouth = paint_features(out, cat, (ex, other), nose, 0, blink, transform)
    return out, mouth


def fur_value(pixels, size, x, y):
    # Average only opaque samples so the background cannot darken the ruff.
    w, h = size
    samples = [pixels[xx, yy] for yy in range(max(0, y - 1), min(h, y + 2))
               for xx in range(max(0, x - 1), min(w, x + 2)) if pixels[xx, yy][3]]
    r, g, b, _ = pixels[x, y]
    nearby = sum(2 * red + 3 * green + blue for red, green, blue, _ in samples)
    return (2 * (2 * r + 3 * g + b) + 3 * nearby // len(samples)) // 30


def paint_fur_locks(art, cat, locks, marks, regions, transform):
    draw = ImageDraw.Draw(art)
    original = art.copy().load()
    shades = KITTEN_GRAY if cat.fluff == 1 else GRAY[:4]
    coat = [rgb(color) for color in shades]
    for x, y, tip_x, tip_y in locks:
        start = transform(x, y)
        end = transform(tip_x, tip_y)
        ribbon = Image.new('1', art.size)
        strand = ImageDraw.Draw(ribbon)
        strand.line((start, end), fill=1)
        direction = 1 if tip_x >= x else -1
        if cat.fluff > 1:
            strand.line((start[0] - direction, start[1], *end), fill=1)
        for yy in range(start[1], end[1] + 1):
            for xx in range(max(0, min(start[0] - direction, end[0])),
                            min(art.width, max(start[0] - direction, end[0]) + 1)):
                if not ribbon.getpixel((xx, yy)):
                    continue
                # Features and the paper, cup and brush are separate surfaces.
                u, v = ((xx + .5) * regions.width / art.width - .5,
                        (yy + .5) * regions.height / art.height - .5)
                if regions.getpixel((round(u), round(v))) in (PROP, INNER_EAR, PAW):
                    continue
                if any(abs(u - cx) < 2 and abs(v - cy) < 1.5 for cx, cy in marks.eyes):
                    continue
                if marks.nose and in_oval(u, v, marks.nose[0], marks.nose[1] + .85, 3.1, 2.2):
                    continue
                *color, alpha = original[xx, yy]
                value = tuple(color)
                if value in coat and alpha:
                    level = coat.index(value)
                    if (xx, yy) == end:
                        draw.point((xx, yy), shades[max(0, level - 1)])
                        if cat.fluff > 1 and level >= 2 and yy > start[1]:
                            shadow = original[xx, yy - 1]
                            if shadow[:3] == value and shadow[3]:
                                draw.point((xx, yy - 1), shades[level - 1])
                    else:
                        draw.point((xx, yy), shades[min(3, level + 1)])


def paint_fur_edges(art, cat, guides, transform):
    draw = ImageDraw.Draw(art)
    original = art.copy().load()
    left, _, right, bottom = art.getbbox()
    for u, v, direction in guides:
        x, y = transform(u, v)
        if y < 1 or y >= bottom - 3 or not original[x, y][3]:
            continue
        limit = min(right - 1, x + 3) if direction > 0 else max(left, x - 3)
        for tip in range(x + direction, limit + direction, direction):
            if original[tip, y][3]:
                continue
            root = tip - direction
            if original[root, y - 1][3] and original[root, y + 1][3]:
                draw.point((tip, y), INK if cat.fluff > 1 else GRAY[0])
                draw.point((root, y), GRAY[1])
            break


def native_art(raw, cat_id, pose, size, cast=False, blink=False):
    if cast:
        return identity_art(raw, cat_id, size, blink)
    cat = CAST[cat_id]
    key = (pose.source, pose.cell)
    marks = MARKINGS[key]
    grid_w, grid_h = pose.size
    grid_h = MARK_GRID_HEIGHT.get(key, grid_h)
    w, h = size

    def transform(x, y):
        return int((x + .5) * w / grid_w), int((y + .5) * h / grid_h)

    regions = Image.new('L', (grid_w, grid_h))
    draw = ImageDraw.Draw(regions)
    for number, area in ((TAIL, marks.tail), (BIB, marks.bib)):
        if area:
            draw.polygon(area, fill=number)
    for area in marks.paws:
        draw.rectangle(area, fill=PAW)
    for x0, y0, x1, y1 in marks.ears:
        draw.rectangle((x0, y0, x1, y1), fill=EAR)
        mid = (x0 + x1) // 2
        draw.polygon(((mid, y0 + 1), (max(x0 + 1, mid - 1), y1 - 2),
                      (min(x1 - 1, mid + 1), y1 - 1)), fill=INNER_EAR)
    if marks.prop:
        draw.polygon(marks.prop, fill=PROP)
    seams = Image.new('L', (grid_w, grid_h))
    seam_draw = ImageDraw.Draw(seams)
    for line in FUR_SEAMS[key]:
        seam_draw.line(line, fill=255)
    seams = seams.load()

    native = raw.resize(size, NEAREST)
    pixels = native.load()
    out = Image.new('RGBA', size)
    dst = out.load()
    tabby = cat.mark in ('tabby', 'ginger_white', 'coon')
    plush = cat_id in FLUFF_CATS
    fur_shades = KITTEN_GRAY if cat_id == 'timsum' else GRAY[:4]
    light_coat = cat.mark in ('cow', 'white', 'siamese')
    nose = marks.nose
    # Limit quantization to the approved colors for each character's props.
    omit = {'siamese': '#ba814f', 'coon': '#86543f'}.get(cat.mark)
    prop_colors = tuple(rgb(color) for color in (INK, *PROPS) if color != omit)
    hip_spot = COW_HIP_SPOTS.get(key)
    orange_tip = ORANGE_TAIL_TIPS.get(key)
    for y in range(h):
        for x in range(w):
            r, g, b, a = pixels[x, y]
            if not a:
                continue
            u, v = (x + .5) * grid_w / w - .5, (y + .5) * grid_h / h - .5
            grid = int(u + .5), int(v + .5)
            zone = regions.getpixel(grid)
            tone = tone_at((r, g, b))
            edge = any(not (0 <= xx < w and 0 <= yy < h and pixels[xx, yy][3])
                       for xx, yy in ((x - 1, y), (x + 1, y), (x, y - 1), (x, y + 1)))
            light = (2*r + 3*g + b) // 6
            if zone == PROP and (key not in (('gestures', 5), ('poses', 6)) or r > b + 25):
                color = '#%02x%02x%02x' % nearest((r, g, b), prop_colors)
            elif light < 58 and edge:
                color = INK
            else:
                # Sample tabby texture only for the cats with striped coats.
                # Solid coats use broad pose shading and independent markings.
                hx, hy, hrx, hry = marks.haunch
                lit = in_oval(u, v, hx - hrx * .25, hy - hry * .45, hrx, hry)
                if nose:
                    nx, ny = nose
                    lit |= in_oval(u, v, nx - marks.profile * 2, ny - 3.8, 6.2, 3.3)
                soft = (int(lit) + int(not edge))
                muzzle = nose and in_oval(u, v, nx - marks.profile * 1.1, ny + 1, 3.9, 1.85)
                if cat.mark == 'tux':
                    if muzzle:
                        color = WHITE
                    elif zone in (BIB, PAW):
                        color = WHITE if not edge and (zone == PAW or lit) else BLACK[4]
                    else:
                        color = BLACK[1] if lit and not edge else BLACK[0]
                elif cat.mark == 'siamese':
                    mask = nose and in_oval(u, v, nx - marks.profile * 1.6, ny - 1.1,
                                             5.7 if len(marks.eyes) > 1 else 4.8, 4.5)
                    if zone in (TAIL, PAW, EAR, INNER_EAR) or mask:
                        color = SEAL_POINTS[0 if edge else 1 if not lit or mask else 2]
                    else:
                        color = SIAMESE[2 + soft]
                elif light_coat:
                    # The cow has a left cap, dark tail and a flank spot.
                    if nose and not marks.profile:
                        cap = in_oval(u, v, nx + 2.5, ny - 4, 4.5, 4.8)
                    elif nose and marks.profile < 0:
                        cap = in_oval(u, v, nx + 2.4, ny - 3, 4.1, 4.3)
                    else:
                        cap = zone in (EAR, INNER_EAR) and (u < grid_w / 2 if not nose else u > nx - 3)
                    spot = in_oval(u, v, hx, hy, hrx * .73, hry * .75)
                    if hip_spot:
                        spot |= in_oval(u, v, *hip_spot)
                    if cat.mark == 'cow' and (cap or zone == TAIL or spot and zone not in (BIB, PAW) and not muzzle):
                        color = BLACK_SPOTS[1 if soft == 2 else 0]
                    else:
                        color = SNOW[4 if muzzle or zone in (BIB, PAW) else 2 + soft]
                elif plush:
                    value = fur_value(pixels, size, x, y) + 4 * (cat.fluff - 2)
                    if zone == BIB:
                        value += 6 if cat.fluff > 1 else 1
                    if muzzle:
                        value = min(value, 147 if cat.fluff == 3 else 134)
                    shade = sum(value >= limit for limit in (86, 118, 151))
                    if cat.fluff == 1 and not (lit and zone == TAIL):
                        shade = min(shade, 2)
                    color = fur_shades[shade]
                elif tabby:
                    near_eye = any(abs(u - cx) <= 2.1 and abs(v - cy) < 1.9 for cx, cy in marks.eyes)
                    color = cat.coat[2 if near_eye else tone]
                    if cat.mark == 'ginger_white':
                        color = cat.coat[min(3, max(1, tone))]
                        if near_eye:
                            color = cat.coat[2]
                        tail_tip = zone == TAIL and orange_tip and in_oval(u, v, *orange_tip, 2.6, 1.6)
                        if muzzle or zone in (BIB, PAW) or tail_tip:
                            color = WHITE if tone >= 1 or muzzle else CREAM
                else:
                    base = 1 if cat_id == 'angpao' else 0
                    color = cat.coat[base + soft]
                    if zone == BIB and cat_id != 'timsum':
                        color = cat.coat[2 + int(not edge)]
                if seams[grid] and not tabby and not muzzle:
                    if cat.mark == 'tux':
                        color = BLACK[0] if zone == BIB else INK
                    elif cat.mark == 'siamese':
                        color = SEAL[0] if color in SEAL_POINTS else SIAMESE[2]
                    elif light_coat:
                        color = INK if color in BLACK_SPOTS else SNOW[2]
                    elif plush:
                        # The edge of an overlapping lock should read as fur,
                        # with the stronger darks reserved for the outline.
                        color = fur_shades[max(0, fur_shades.index(color) - 1)]
                if zone == INNER_EAR and r > b + 10 and r > g + 10 and not edge:
                    color = ROSE if cat.mark != 'siamese' else SEAL[2]
            dst[x, y] = (*rgb(color), 255)

    if plush:
        paint_fur_locks(out, cat, FUR_LOCKS[key], marks, regions, transform)
        paint_fur_edges(out, cat, FUR_EDGES[key], transform)
    mouth = paint_features(out, cat, marks.eyes, nose, marks.profile, blink or marks.closed, transform)
    return out, mouth


def render_pose(sources, cat_id, name, squeeze=0, head_shift=0, motion=0, blink=False):
    cat = CAST[cat_id]
    is_cast = name == 'identity'
    if is_cast:
        cell = CAST_CELLS.index(cat_id)
        width = 26 if cat_id == 'angpao' else min(cat.height + 2, 25)
        pose = Pose('cast', cell, (width, cat.height), nudge=1)
        w, h = width, cat.height
    else:
        pose = SHORTHAIR.get(name, POSES[name]) if cat.fluff == 0 else POSES[name]
        width, height = pose.size
        w = round(width * (0.70 + 0.30 * cat.body / 11))
        h = round(height * cat.height / 26)
    h += squeeze
    out = Image.new('RGBA', (SIZE, SIZE))
    left = (SIZE - w) // 2 + pose.nudge
    top = ANCHOR[1] - h
    art, local_mouth = native_art(sources[pose.source, pose.cell], cat_id, pose, (w, h), is_cast, blink)
    out.alpha_composite(art, (left, top))
    mouth = None
    if local_mouth:
        mouth = (left + local_mouth[0], top + local_mouth[1])
    if head_shift:
        # Shear upper body by one pixel over the frame cycle while the base stays planted.
        out = Image.frombytes('RGBA', out.size, b''.join(
            out.crop((0, y, SIZE, y + 1)).transform((SIZE, 1), Image.Transform.AFFINE,
                (1, 0, -head_shift if y < top + h // 2 else 0, 0, 1, 0), NEAREST).tobytes()
            for y in range(SIZE)
        ))
        if mouth and mouth[1] < top + h // 2:
            mouth = (mouth[0] + head_shift, mouth[1])
    draw = ImageDraw.Draw(out)
    if cat.mark == 'coon' and not is_cast and name in ('front', 'wave', 'think', 'read', 'cheer', 'type'):
        for x in (left + w // 5, left + w * 3 // 5):
            draw.line((x - 1, top - 1, x + 1, top + 2), INK)
    if name in ('type', 'read'):
        work_prop(draw, cat, name, motion, left, w, h - squeeze)
    if name == 'report':
        lift_report(out, left, top, w, h, motion)
        # The moving forearm overlaps the lower face in the flattened atlas.
        paint_features(out, cat, (), mouth, 1, False, lambda x, y: (x, y))
    return out, mouth


def work_prop(draw, cat, pose, phase, left, width, height):
    if cat.mark == 'siamese':
        shade, fur = SEAL[0:2]
    elif cat.mark == 'tux':
        shade, fur = BLACK[4], WHITE
    elif cat.mark == 'ginger_white':
        shade, fur = CREAM, WHITE
    elif cat.mark in ('cow', 'white'):
        shade, fur = SNOW[3], WHITE
    elif cat.patch:
        shade, fur = GRAY[1:3]
    else:
        shade, fur = cat.coat[2:4]

    def paw(x, y):
        polygon(draw, [(x, y), (x+2, y), (x+3, y+1), (x+2, y+3),
                       (x, y+3), (x-1, y+2)], shade, INK)
        draw.line((x, y+1, x+2, y+1), fur)

    if pose == 'type':
        x0 = left + 2
        x1 = left + width - 6
        polygon(draw, [(x0+2, 25), (x1-2, 25), (x1, 27), (x1, 29),
                       (x0, 29), (x0, 27)], '#45527d', INK)
        for x in range(x0+2, x1-1, 2):
            draw.point((x, 26), '#637bb0')
            draw.point((x+1, 27), '#637bb0')
        draw.line((x0+5, 28, x1-5, 28), BLUE)
        paw(left + round(width*.32), (23, 25, 24, 22)[phase])
        paw(left + round(width*.61), (25, 22, 23, 25)[phase])
        return

    spine = left + round(width*.46)
    x0, x1 = spine - round(width*.30), spine + round(width*.30)
    y = ANCHOR[1] - height + round(height*.55)
    bottom = min(28, y+8)
    polygon(draw, [(x0, y), (spine, y+2), (x1, y), (x1, bottom-2),
                   (spine, bottom), (x0, bottom-2)], ROSE, INK)
    polygon(draw, [(x0+1, y+1), (spine-1, y+3), (spine-1, bottom-2),
                   (x0+1, bottom-3)], PAPER)
    polygon(draw, [(spine+1, y+3), (x1-1, y+1), (x1-1, bottom-3),
                   (spine+1, bottom-2)], CREAM)
    draw.line((x0+2, y+3, spine-2, y+4), ROSE)
    draw.line((spine+2, y+4, x1-2, y+3), ROSE)
    if phase in (1, 2):
        # The loose leaf rises from the gutter and crosses it on the next beat.
        tip = spine + (4 if phase == 1 else -4)
        polygon(draw, [(spine, y+2), (tip, y-3), (tip, y+2),
                       (spine, bottom-1)], WHITE, INK)
    paw(x0, bottom-4)
    paw(x1-2-(2 if phase in (1, 2) else 0), bottom-(5 if phase == 1 else 4))


def lift_report(image, left, top, width, height, phase):
    # Raise the extended forearm into the handoff. Keep the head and feet planted.
    shoulder = left + round(width*.48)
    hand = left + round(width*.74)
    paper_bottom = top + round((height-1)*.60)
    desk_top = 15  # Boss-desk top relative to the deliver frame's origin.
    rise = paper_bottom - desk_top + (phase == 2)
    for x in range(shoulder+1, min(SIZE, left+width)):
        offset = round(rise * min(1, (x-shoulder)/(hand-shoulder)))
        # The upper part of the cutout is the cat's face at these columns.
        start = top + round((height-1)*.40) if x < left + round(width*.63) else 0
        box = (x, start, x+1, ANCHOR[1]-4)
        column = image.crop(box)
        image.paste((0, 0, 0, 0), box)
        image.alpha_composite(column, (x, start-offset))


def expression(image, mouth, kind):
    if not mouth:
        return
    draw = ImageDraw.Draw(image)
    x, y = mouth
    if kind in ('talk', 'surprise'):
        draw.line((x, y + 1, x, y + 2), INK)
        if kind == 'surprise':
            draw.point((x, y + 2), PINK)


def gleam(draw, x, y, color=GOLD):
    draw.line((x - 1, y, x + 1, y), color)
    draw.line((x, y - 1, x, y + 1), color)


def walking(image, direction, phase):
    # Track the leading paw from one down-contact to the next without
    # horizontally shifting the whole cutout or moving the ground line.
    left, top, right, _ = image.getbbox()
    if phase == 0:
        return image
    start = ANCHOR[1] - 5
    out = image.copy()
    out.paste((0, 0, 0, 0), (0, start, SIZE, ANCHOR[1]))
    band_image = image.crop((0, start, SIZE, ANCHOR[1]))
    if direction in ('down', 'up') and phase in (2, 3):
        center = (left + right) // 2
        extent = min(center, SIZE - center, max(center - left, right - center))
        box = (center - extent, 0, center + extent, band_image.height)
        band_image.paste(band_image.crop(box).transpose(Image.Transpose.FLIP_LEFT_RIGHT), box[:2])
        shift = int(phase == 3) * -1
    else:
        shift = (0, 1, 0, -1)[phase]
    out.alpha_composite(band_image, (shift, start))
    return out


def frame(sources, cat_id, action, index):
    patterns = {
        'idle': ('identity',) * 4,
        'type': ('type',) * 4,
        'think': ('front', 'think', 'think', 'think'),
        'eureka': ('think', 'wave', 'cheer', 'front'),
        'talk': ('front', 'front', 'wave', 'front'),
        'walk_down': ('down',) * 4,
        'walk_up': ('up',) * 4,
        'walk_side': ('side', 'stride', 'stride', 'side'),
        'carry_side': ('carry',) * 4,
        'raise_paw': ('front', 'wave'),
        'sleep': ('curl',) * 4,
        'celebrate': ('front', 'wave', 'cheer', 'cheer', 'wave', 'front'),
        'exhausted': ('front', 'lab', 'tired', 'tired'),
        'error': ('front', 'wave'),
        'sit_sofa': ('identity',) * 2,
        'sleep_bed': ('curl',) * 4,
        'doze_desk': ('doze',) * 4,
        'paint': ('paint',) * 4,
        'read': ('read',) * 4,
        'lab': ('lab',) * 4,
        'drink': ('cup',) * 4,
        'perch': ('loaf',) * 4,
        'bench_sit': ('identity',) * 4,
        'stretch': ('curl', 'loaf', 'stretch', 'stretch', 'lab', 'identity'),
        'deliver': ('carry', 'report', 'report', 'side'),
    }
    squeeze = 0
    head_shift = 0
    if action in ('sleep', 'sleep_bed', 'doze_desk', 'perch', 'drink', 'lab'):
        squeeze = (0, 1, 1, 0)[index]
    elif action in ('idle', 'bench_sit'):
        squeeze = (0, 1, 0, 0)[index]
    elif action == 'stretch':
        squeeze = (0, -1, -2, 0, 0, 0)[index]
    elif action in ('eureka', 'celebrate', 'error', 'walk_down', 'walk_up', 'walk_side', 'carry_side'):
        squeeze = (0, 0, 1, 0, 0, 0)[index]
    if action == 'type':
        squeeze = (0, -2, -1, -2)[index]
        head_shift = (0, -1, 0, 1)[index]
    elif action == 'read':
        squeeze = (0, -1, -2, 0)[index]
        head_shift = (-1, 0, 1, 0)[index]
    elif action in ('think', 'talk', 'drink'):
        head_shift = (0, -1, 0, 1)[index]
    if action in ('idle', 'bench_sit', 'lab') and index == 2:
        head_shift = 1
    blink = action in ('idle', 'sit_sofa', 'bench_sit', 'read', 'perch') and index == (
        1 if action == 'sit_sofa' else 3
    )
    out, mouth = render_pose(sources, cat_id, patterns[action][index], squeeze, head_shift, index,
                             blink=blink)
    if action in ('walk_down', 'walk_up', 'walk_side', 'carry_side'):
        out = walking(out, action.rsplit('_', 1)[-1], index)
    draw = ImageDraw.Draw(out)
    if action in ('talk', 'celebrate', 'eureka', 'error') and index in (1, 2, 3):
        expression(out, mouth, 'talk' if action == 'talk' else 'surprise')
    if action == 'doze_desk':
        x, y = (22, 9 - index * 2)
        draw.line([(x, y), (x + 2, y), (x, y + 2), (x + 2, y + 2)], BLUE)
        if index > 1:
            draw.line([(x + 4, y - 2), (x + 7, y - 2), (x + 4, y + 1), (x + 7, y + 1)], CREAM)
    if action in ('eureka', 'celebrate') and index in (1, 2, 3):
        gleam(draw, 4 + index, 6 + (index % 2), GOLD)
        gleam(draw, 27 - index, 7 - (index % 2), SPARK)
    if action == 'error':
        x, y = (26 - index, 6)
        draw.line((x, y, x, y + 3), PINK)
        draw.point((x, y + 5), CREAM)
    if action == 'drink' and mouth and index in (1, 2):
        x, y = mouth
        draw.line((x, y + 2, x, y + 3), PINK)
        draw.point((x + 4, y + 5 - index), BLUE)
    if action == 'paint':
        # Articulate the brush from the paw with a one-pixel sweep at the tip.
        left, _, right, _ = out.getbbox()
        pivot = left + max(3, round((right - left) * .17))
        shift = (0, -1, -2, 1)[index]
        for x in range(left, pivot):
            dy = round(shift * (pivot - x) / (pivot - left))
            if dy:
                strip = out.crop((x, 0, x + 1, SIZE))
                out.paste((0, 0, 0, 0), (x, 0, x + 1, SIZE))
                out.alpha_composite(strip, (x, dy))
    return out


# Offsets measured from sheets.json's furniture anchor to the cat anchor.
# Foreground bands cover the sprite at seat and basket edges where applicable.
INTERACTIONS = {
    'sleep_bed': ('bed_blue', (0, -8), 'front_rim'),
    'doze_desk': ('boss_desk', (0, -13), None),
    'paint': ('easel_painting', (18, -8), None),
    'read': ('reading_table', (8, -15), 'table_front'),
    'lab': ('qa_bench', (26, -17), None),
    'drink': ('water_cooler', (16, 1), None),
    'perch': ('cat_tree', (5, -49), 'perch_rim'),
    'bench_sit': ('courtyard_bench', (0, -4), 'bench_front'),
    'stretch': ('bed_purple', (27, 1), None),
    'deliver': ('boss_desk', (-21, 2), None),
}
FOREGROUND = {
    'front_rim': (4, 23, 28, 32),
    'table_front': (4, 20, 60, 38),
    'perch_rim': (12, 12, 38, 15),
    'bench_front': (1, 14, 39, 17),
}
SECONDARY = {
    'paint': ('studio_stool', (20, 10), 'behind_cat'),
    'lab': ('microscope', (17, -16), 'in_front_of_cat'),
}
RECIPIENT = (1, -13)
DEMO_CAST = {
    'sleep_bed': 'taifoon', 'doze_desk': 'angpao', 'paint': 'timsum',
    'read': 'pool-siamese', 'lab': 'pool-tuxedo', 'drink': 'bonus',
    'perch': 'pool-khaomanee', 'bench_sit': 'pool-cow', 'stretch': 'phayu',
    'deliver': 'pool-orange',
}


def manifest():
    anims = {
        name: {'row': row, 'frames': count, 'fps': fps, 'loop': loop}
        for row, (name, count, fps, loop) in enumerate(ROWS)
    }
    data = {'frame': {'w': SIZE, 'h': SIZE}, 'scale': 3,
            'anchor': dict(zip(('x', 'y'), ANCHOR)), 'anims': anims,
            'characters': {}, 'pool': {}, 'interactions': {}}
    for cat_id in CAST:
        pool = cat_id.startswith('pool-')
        group = data['pool' if pool else 'characters']
        group[cat_id] = {'sheet': 'sprites/' + ('pool/' if pool else '') + cat_id + '.png',
                         'file': cat_id + '.png', 'anims': anims}
    for name, (item, (x, y), occlusion) in INTERACTIONS.items():
        entry = {'furniture': item, 'offset': {'x': x, 'y': y}, 'facing': 'left' if name == 'paint'
                 else 'right' if name == 'deliver' else 'front'}
        if occlusion:
            entry['foregroundCrop'] = dict(zip(('left', 'top', 'right', 'bottom'), FOREGROUND[occlusion]))
        if name in SECONDARY:
            secondary, secondary_offset, layer = SECONDARY[name]
            entry['secondaryFurniture'] = {'furniture': secondary,
                                           'offset': dict(zip(('x', 'y'), secondary_offset)),
                                           'layer': layer}
        if name == 'deliver':
            entry['recipient'] = {'character': 'angpao', 'animation': 'idle',
                                  'offset': dict(zip(('x', 'y'), RECIPIENT)),
                                  'layer': 'behind_furniture'}
        data['interactions'][name] = entry
    return data


def font(size, bold=False):
    family = 'Arial Bold.ttf' if bold else 'Arial.ttf'
    for path in (Path('/System/Library/Fonts/Supplemental') / family,
                 Path('/usr/share/fonts/truetype/dejavu') /
                 ('DejaVuSans-Bold.ttf' if bold else 'DejaVuSans.ttf')):
        if path.is_file():
            return ImageFont.truetype(str(path), size)
    return ImageFont.load_default(size=size)


def cover(draw, title, subtitle):
    draw.text((28, 25), title, fill=CREAM, font=font(32, True))
    draw.text((29, 69), subtitle, fill='#a5b3d2', font=font(16))


def contact_sheet(frames):
    slot = SIZE * 3
    columns, step_x, step_y = 4, slot * 6 + 14, slot + 8
    left, section = 158, 55 + step_y * len(ROWS) + 25
    groups = (len(CAST) + columns - 1) // columns
    image = Image.new('RGB', (left + step_x * columns + 26, 111 + groups * section), NIGHT)
    draw = ImageDraw.Draw(image)
    cover(draw, 'Agent Office   /   Cat sprite sheets', '11 cats     •     25 animations     •     32 px cells at 3×')
    for group in range(groups):
        selected = list(CAST)[group * columns:(group + 1) * columns]
        top = 111 + group * section
        draw.line((26, top, image.width - 26, top), '#394563')
        for col, cat_id in enumerate(selected):
            x = left + step_x * col
            draw.text((x + 10, top + 12), cat_id, fill=CREAM, font=font(21, True))
        for row, (name, count, fps, loop) in enumerate(ROWS):
            y = top + 55 + row * step_y
            draw.text((28, y + 24), name, fill=CREAM, font=font(17, True))
            spec = f'{count} f   /   {fps} fps'
            draw.text((28, y + 51), spec, fill='#9aaac7', font=font(13))
            for col, cat_id in enumerate(selected):
                x = left + step_x * col
                draw.rectangle((x, y, x + count * slot - 1, y + slot - 1), PANEL)
                for i, sprite in enumerate(frames[cat_id][name]):
                    xx = x + i * slot
                    if i:
                        draw.line((xx, y + 9, xx, y + slot - 10), '#283552')
                    zoom = sprite.resize((slot, slot), NEAREST)
                    image.paste(zoom, (xx, y), zoom)
    return image


class Furniture:
    def __init__(self, directory):
        self.directory = directory
        self.index = {i['name']: i for i in json.loads((directory / 'sheets.json').read_text())}
        self.atlases = {}

    def sprite(self, name, frame_index=0):
        item = self.index[name]
        sheet = item['sheet']
        if sheet not in self.atlases:
            self.atlases[sheet] = Image.open(self.directory / sheet).convert('RGBA')
        x, y, w, h = (item[k] for k in ('x', 'y', 'w', 'h'))
        x += w * (frame_index % item['frames'])
        return self.atlases[sheet].crop((x, y, x + w, y + h)), (
            item['anchor']['x'], item['anchor']['y']
        )


def place(scene, sprite, origin, anchor):
    pos = tuple(a - b for a, b in zip(origin, anchor))
    scene.alpha_composite(sprite, pos)
    return pos


def furniture_scene(furniture, action, sprite, index, recipient=None):
    item, offset, occlusion = INTERACTIONS[action]
    scene = Image.new('RGBA', (104, 75), NIGHT)
    exterior = action == 'bench_sit'
    floor_name = ('courtyard_stone' if exterior else 'corporate_carpet'
                  if action in ('lab', 'drink') else 'warm_wood_floor')
    floor, _ = furniture.sprite(floor_name)
    floor_y = 33 if item == 'cat_tree' else 31
    for y in range(floor_y, scene.height, 16):
        for x in range(0, scene.width, 16):
            scene.alpha_composite(floor, (x, y))

    props, prop_anchor = furniture.sprite(item, index // 2)
    x = 34 if action in ('stretch', 'paint', 'drink') else 57 if action == 'deliver' else 52
    origin = (x, 70 if item == 'cat_tree' else 63)
    if recipient:
        place(scene, recipient, tuple(a + b for a, b in zip(origin, RECIPIENT)), ANCHOR)
    pos = place(scene, props, origin, prop_anchor)
    cat_origin = tuple(a + b for a, b in zip(origin, offset))
    if action in SECONDARY:
        secondary, secondary_offset, layer = SECONDARY[action]
        extra, extra_anchor = furniture.sprite(secondary)
        extra_origin = tuple(a + b for a, b in zip(origin, secondary_offset))
        if layer == 'behind_cat':
            place(scene, extra, extra_origin, extra_anchor)
    place(scene, sprite, cat_origin, ANCHOR)
    if action in SECONDARY and layer == 'in_front_of_cat':
        place(scene, extra, extra_origin, extra_anchor)
    if occlusion:
        x0, y0, x1, y1 = FOREGROUND[occlusion]
        scene.alpha_composite(props.crop((x0, y0, x1, y1)), (pos[0] + x0, pos[1] + y0))
    return scene


def interaction_preview(frames, furniture):
    # Six frame slots are reserved for stretch. Other cards use four slots.
    width, card_step, cell = 2215, 271, 208
    image = Image.new('RGB', (width, 108 + card_step * 5 + 14), NIGHT)
    draw = ImageDraw.Draw(image)
    cover(draw, 'Agent Office   /   Furniture interactions',
          'Native cat and furniture sprites shown at 2×     •     Read each sequence from left to right')
    for i, (action, count, _, _) in enumerate(NEW):
        col, row = i % 2, i // 2
        x, y = 28 + col * 914, 107 + row * card_step
        if action == 'deliver':
            x += 396
        draw.line((x, y, x + (count * (cell + 5)) - 5, y), '#394563')
        cat_id = DEMO_CAST[action]
        item = INTERACTIONS[action][0].replace('_', ' ')
        draw.text((x, y + 12), action, font=font(23, True), fill=CREAM)
        draw.text((x, y + 44), f'{cat_id}   /   {item}', font=font(15), fill='#a5b3d2')
        for j, sprite in enumerate(frames[cat_id][action]):
            recipient = frames['angpao']['idle'][j] if action == 'deliver' else None
            tile = furniture_scene(furniture, action, sprite, j, recipient).resize((cell, 150), NEAREST)
            tile_x = x + j * (cell + 5)
            image.paste(tile, (tile_x, y + 80))
            draw.text((tile_x, y + 240), f'{j + 1:02}', font=font(13), fill='#9aaac7')
    return image


def eye_fix_preview(frames):
    # Frozen crops from the approved sheets, before the eye recoloring fix.
    before = Image.open(ROOT / 'source' / 'eyes-before.png').convert('RGBA')
    slot = SIZE * 6
    left, gap = 140, 24
    group_width = 4 * slot
    right = left + group_width + gap
    row_step = slot + 12
    section = 72 + len(EYE_FIX_ROWS) * row_step
    image = Image.new('RGB', (right + group_width + 28, 104 + len(EYE_FIX_CATS) * section + 12), NIGHT)
    draw = ImageDraw.Draw(image)
    cover(draw, 'Cat eye fix', '32 px sprites at 6×   •   Frames run left to right')
    for cat_index, cat_id in enumerate(EYE_FIX_CATS):
        top = 104 + cat_index * section
        draw.text((28, top), cat_id, fill=CREAM, font=font(22, True))
        for x, label in ((left, 'Before'), (right, 'After')):
            draw.text((x, top + 35), label, fill=CREAM, font=font(17, True))
        for row, name in enumerate(EYE_FIX_ROWS):
            y = top + 68 + row * row_step
            draw.text((28, y + 18), name, fill=CREAM, font=font(16))
            before_y = (cat_index * len(EYE_FIX_ROWS) + row) * SIZE
            for i, after in enumerate(frames[cat_id][name]):
                old = before.crop((i * SIZE, before_y, (i + 1) * SIZE, before_y + SIZE))
                for start, sprite in ((left, old), (right, after)):
                    x = start + i * slot
                    draw.rectangle((x, y, x + slot - 2, y + slot - 1), fill=PANEL)
                    zoom = sprite.resize((slot, slot), NEAREST)
                    image.paste(zoom, (x, y), zoom)
    return image


def consistency_preview(frames):
    # Frame one of every row from the approved pre-fix build, in sheet order.
    before = Image.open(ROOT / 'source' / 'consistency-before.png').convert('RGBA')
    assert before.size == (len(ROWS) * SIZE, len(CAST) * SIZE)
    slot = SIZE * 4
    left, pitch, pair_height = 108, slot + 4, 2 * slot + 76
    image = Image.new('RGB', (left + len(ROWS) * pitch + 24,
                              104 + len(CAST) * pair_height + 12), NIGHT)
    draw = ImageDraw.Draw(image)
    cover(draw, 'Cat coat consistency', 'First frame of every animation at 4×')
    cat_font, row_font, label_font = font(21, True), font(14), font(14, True)
    for cat_index, (cat_id, anims) in enumerate(frames.items()):
        top = 104 + cat_index * pair_height
        draw.text((28, top), cat_id, fill=CREAM, font=cat_font)
        for row, (name, _, _, _) in enumerate(ROWS):
            x = left + row * pitch
            draw.text((x + 6, top + 30), name, fill=CREAM, font=row_font)
            y0 = cat_index * SIZE
            old = before.crop((row * SIZE, y0, (row + 1) * SIZE, y0 + SIZE))
            for offset, sprite in enumerate((old, anims[name][0])):
                y = top + 51 + offset * (slot + 4)
                draw.rectangle((x, y, x + slot - 1, y + slot - 1), fill=PANEL)
                zoom = sprite.resize((slot, slot), NEAREST)
                image.paste(zoom, (x, y), zoom)
        for offset, label in enumerate(('Before', 'After')):
            draw.text((28, top + 51 + offset * (slot + 4) + 53), label,
                      fill=CREAM, font=label_font)
    return image


def fluff_preview(frames):
    original = Image.open(ROOT / 'source' / 'consistency-before.png').convert('RGBA')
    previous = Image.open(ROOT / 'source' / 'fluff-before.png').convert('RGBA')
    assert previous.size == (len(ROWS) * SIZE, len(FLUFF_CATS) * SIZE)
    slot = SIZE * 4
    left, pitch, section = 168, slot + 4, 3 * (slot + 4) + 68
    image = Image.new('RGB', (left + len(ROWS) * pitch + 24,
                              104 + len(FLUFF_CATS) * section + 12), NIGHT)
    draw = ImageDraw.Draw(image)
    cover(draw, 'Persian × Thai coat restoration', 'First frame of every animation at 4×')
    cat_font, row_font, label_font = font(21, True), font(14), font(14, True)
    for cat_index, cat_id in enumerate(FLUFF_CATS):
        top = 104 + cat_index * section
        draw.text((28, top), cat_id, fill=CREAM, font=cat_font)
        for version, label in enumerate(('Original', 'After consistency', 'Now')):
            y = top + 51 + version * pitch + 53
            draw.text((28, y), label, fill=CREAM, font=label_font)
        for row, (name, _, _, _) in enumerate(ROWS):
            x = left + row * pitch
            draw.text((x + 6, top + 30), name, fill=CREAM, font=row_font)
            original_y = CAST_CELLS.index(cat_id) * SIZE
            previous_y = cat_index * SIZE
            sprites = (original.crop((row * SIZE, original_y, (row + 1) * SIZE, original_y + SIZE)),
                       previous.crop((row * SIZE, previous_y, (row + 1) * SIZE, previous_y + SIZE)),
                       frames[cat_id][name][0])
            for version, sprite in enumerate(sprites):
                y = top + 51 + version * pitch
                draw.rectangle((x, y, x + slot - 1, y + slot - 1), fill=PANEL)
                zoom = sprite.resize((slot, slot), NEAREST)
                image.paste(zoom, (x, y), zoom)
    return image


def verify(frames, sheet):
    assert sheet.size == (192, 800)
    alpha = sheet.getchannel('A').histogram()
    assert alpha[0] and alpha[255] and not any(alpha[1:255])
    assert len(sheet.getcolors(33) or range(33)) <= 32, 'Palette exceeds 32 colors'
    for row, (action, count, _, _) in enumerate(ROWS):
        assert len(frames[action]) == count
        for sprite in frames[action]:
            assert sprite.getbbox() is not None
            assert sprite.getbbox()[3] == ANCHOR[1], (action, sprite.getbbox())
        assert sheet.crop((count * SIZE, row * SIZE, sheet.width, (row + 1) * SIZE)).getbbox() is None


def build(furniture_path, fluff_fix=False):
    sources = load_source()
    frames = {}
    sheets = {}
    for cat_id in CAST:
        if fluff_fix and cat_id not in FLUFF_CATS:
            sheet = Image.open(ROOT / (cat_id + '.png')).convert('RGBA')
            frames[cat_id] = {
                name: [sheet.crop((i * SIZE, row * SIZE, (i + 1) * SIZE, (row + 1) * SIZE))
                       for i in range(count)]
                for row, (name, count, _, _) in enumerate(ROWS)
            }
            continue
        rows = {name: [frame(sources, cat_id, name, i) for i in range(count)]
                for name, count, _, _ in ROWS}
        sheet = Image.new('RGBA', (6 * SIZE, SIZE * len(ROWS)))
        for row, (name, _, _, _) in enumerate(ROWS):
            for col, sprite in enumerate(rows[name]):
                sheet.alpha_composite(sprite, (col * SIZE, row * SIZE))
        verify(rows, sheet)
        sheets[cat_id] = sheet
        frames[cat_id] = rows
    previews = {
        'CATS-PREVIEW.png': contact_sheet(frames),
        'INTERACT-PREVIEW.png': interaction_preview(frames, Furniture(furniture_path)),
        'FLUFF-FIX.png': fluff_preview(frames),
    }
    if not fluff_fix:
        (ROOT / 'cats.json').write_text(json.dumps(manifest(), indent=2) + '\n')
        previews['CONSISTENCY-FIX.png'] = consistency_preview(frames)
        previews['EYES-FIX.png'] = eye_fix_preview(frames)
    for cat_id, sheet in sheets.items():
        sheet.save(ROOT / (cat_id + '.png'), optimize=True)
    for name, preview in previews.items():
        preview.save(ROOT / name, optimize=True)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--furniture-dir', type=Path, default=ROOT.parent / 'sheets',
                        help='Directory with approved furniture sheets and sheets.json')
    parser.add_argument('--fluff-fix', action='store_true',
                        help='Rebuild only the three gray cats and their current previews')
    args = parser.parse_args()
    build(args.furniture_dir, fluff_fix=args.fluff_fix)
