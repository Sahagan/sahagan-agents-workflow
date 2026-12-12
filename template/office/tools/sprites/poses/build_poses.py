#!/usr/bin/env python3
"""Build the `portrait` (cool pose) extra strips for the roster lists.

Source art = the approved sheets (never modified). Output: web/assets/sprites/extras/*.png + extras.json
and review images in tools/sprites/world/v19/review10/.
Run: /usr/local/bin/python3 tools/sprites/poses/build_poses.py
"""
from __future__ import annotations
import json, math, sys
from pathlib import Path
from PIL import Image, ImageDraw

OFFICE = Path(__file__).resolve().parents[3]
SPR = OFFICE / 'web/assets/sprites'
OUT = SPR / 'extras'
REVIEW = OFFICE / 'tools/sprites/world/v19/review10'
CATS = {  # id -> sheet path
    'angpao': 'angpao.png', 'phayu': 'phayu.png', 'taifoon': 'taifoon.png', 'timsum': 'timsum.png', 'bonus': 'bonus.png',
    'pool-cow': 'pool/pool-cow.png', 'pool-orange': 'pool/pool-orange.png', 'pool-tuxedo': 'pool/pool-tuxedo.png',
    'pool-khaomanee': 'pool/pool-khaomanee.png', 'pool-siamese': 'pool/pool-siamese.png', 'pool-mainecoon': 'pool/pool-mainecoon.png',
}
MAIN = ['angpao', 'phayu', 'taifoon', 'timsum', 'bonus']
ROW_TALK = 4
INK = (23, 20, 37, 255)
N = 32


def sheet(cid):
    return Image.open(SPR / CATS[cid]).convert('RGBA')


def cell(im, row, col):
    return im.crop((col * N, row * N, col * N + N, row * N + N))


# ---------------------------------------------------------------- portrait
def hexc(h):
    h = h.lstrip('#')
    return (int(h[0:2], 16), int(h[2:4], 16), int(h[4:6], 16), 255)


C = {
    'o': INK, 'w': hexc('#fff0de'), 'y': hexc('#f5bf55'), 'Y': hexc('#c98a2e'), 'r': hexc('#d4495b'), 'R': hexc('#8f2b45'),
    'c': hexc('#8fe0ff'), 'C': hexc('#3a9ad9'), 'b': hexc('#2a3f7a'), 'g': hexc('#9ee6b5'), 'G': hexc('#3f9a6a'),
    's': hexc('#c9d2e4'), 'S': hexc('#7e8aa8'), 'n': hexc('#c08a54'), 'N': hexc('#7a4f33'), 'p': hexc('#e86aa8'),
    'P': hexc('#a23d7a'), 'k': hexc('#3b3f58'), 'z': hexc('#fff6c8'), 'e': hexc('#cf9a5a'),
}


def fur_palette(img):
    from collections import Counter
    c = Counter()
    for y in range(21, 28):
        for x in range(7, 22):
            p = img.getpixel((x, y))
            if p[3] and p != INK:
                c[p] += 1
    top = [k for k, _ in c.most_common(6)]
    lum = lambda q: sum(q[:3])
    srt = sorted(top, key=lum)
    return {'M': srt[len(srt) // 2 + 1] if len(srt) > 3 else srt[-1], 'L': srt[-1], 'D': srt[0]}


def stamp(img, rows, x0, y0, pal):
    for dy, row in enumerate(rows):
        for dx, ch in enumerate(row):
            if ch in '. ':
                continue
            col = pal.get(ch) or C.get(ch)
            x, y = x0 + dx, y0 + dy
            if col and 0 <= x < N and 0 <= y < N:
                img.putpixel((x, y), col)


def px(img, pts, col):
    for x, y in pts:
        if 0 <= x < N and 0 <= y < N:
            img.putpixel((x, y), col)


def rect(img, x0, y0, x1, y1, col):
    for y in range(y0, y1 + 1):
        for x in range(x0, x1 + 1):
            px(img, [(x, y)], col)


def outline_around(img, pts, col=INK):
    s_ = set(pts)
    for (x, y) in pts:
        for dx, dy in ((1, 0), (-1, 0), (0, 1), (0, -1)):
            q = (x + dx, y + dy)
            if q not in s_:
                px(img, [q], col)


ARMS = [  # crossed forearms, 16 wide: left arm over right, paws tucked at opposite ends
    '..oooooooooooo..',
    '.oLLMMMMMMMMMMo.',
    'oLLLoMMMMMMMMMMo',
    'oMMMMoDDDDDMLLLo',
    '.oMMMMoooDDLLLo.',
    '..ooooo..oooooo.',
]
LAPTOP = [  # screen faces the viewer, glowing; paws hold the base
    '..oooooooooooooo..',
    '.obbbbbbbbbbbbbbo.',
    '.obccccccccccccbo.',
    '.obcggcccccccccbo.',
    '.obcccgggccccccbo.',
    '.obcgggcccccccccbo'[:18],
    '.obccccccgggcccbo.',
    '.obcccccccccccccbo'[:18],
    '.obbbbbbbbbbbbbbo.',
    'oLMoSSSSSSSSSSoMLo',
    'oMMooooooooooooMMo',
]
CLIP = [
    '..ooo..',
    '.onNNno',
    'onwwwwo',
    'onwGowo',
    'onwwGwo',
    'onwGowo',
    'onwwwwo',
    'onwwwwo',
    '.ooooo.',
]
LENS = [
    '..ooooo..',
    '.oYYYYYo.',
    'oYccccczo',
    'oYcczcccY'[:9],
    'oYcccccYo',
    'oYcccccYo',
    '.oYYYYYo.',
    '..ooooo..',
]
PALETTE = [
    '..oooooo..',
    '.onnnnnno.',
    'onrrnyynno',
    'onrrnnynno',
    'onnnnnnngo',
    'onbbnnoooo'[:10],
    '.onnnnno..',
    '..ooooo...',
]
BOOK = [
    '.ooooooooooooooo.',
    'oGgggggoGgggggggo',
    'owzzzzzoGzzzzzzzo',
    'owzkkkzoGzkkkkzzo'[:17],
    'owzzzzzoGzzzzzzzo',
    'owzkkzzoGzkkzzzzo'[:17],
    'oGGGGGGoGGGGGGGGo',
    '.ooooooooooooooo.',
]
BADGE_BOLT = [
    '.oooooo.',
    'oyyyooyo',
    'oyyooyyo',
    'oyooooyo',
    'oyyyooyo',
    'oyyooyyo',
    'oyooyyyo',
    '.oooooo.',
]
BADGE_WRENCH = [
    '.oooooo.',
    'occcokco',
    'occckkko',
    'occkkkco',
    'ockkkcco',
    'okkkccco',
    'okkccccо'.replace('\u043e', 'o'),
    '.oooooo.',
]
BRUSH = [  # diagonal brush, loaded tip top-right
    '.......ooo',
    '......opPo',
    '.....opPo.',
    '....osSo..',
    '...onSo...',
    '..onNo....',
    '.onNo.....',
    'onNo......',
    'ooo.......',
]
POINT = [  # raised paw, finger pointing up
    '.oo.',
    '.oLo',
    '.oLo',
    'oLMLo'[:4],
    'oMMMo'[:4],
    'oMMDo'[:4],
    '.ooo.'[:4],
]

# per-cat: eye pixels for blink (colour eyes) / lower-lid rows (ink eyes), head centre x
EYES = {
    'angpao': ('col', [(11, 12), (18, 12)]), 'taifoon': ('col', [(11, 13), (17, 13)]),
    'timsum': ('col', [(11, 17), (17, 17)]), 'bonus': ('col', [(11, 16), (17, 16)]),
    'pool-cow': ('col', [(11, 16), (17, 16)]), 'pool-khaomanee': ('col', [(11, 15), (18, 15)]),
    'pool-siamese': ('col', [(11, 14), (17, 14)]), 'pool-mainecoon': ('col', [(11, 13), (17, 13)]),
    'phayu': ('ink', [(10, 14), (16, 14)]), 'pool-orange': ('ink', [(10, 16), (16, 16)]),
    'pool-tuxedo': ('ink', [(10, 16), (16, 16)]),
}


def blink(img, cid):
    kind, pts = EYES[cid]
    for (x, y) in pts:
        if kind == 'col':
            # coloured eye pixel -> closed-lid line in ink, plus the pixel beside it
            img.putpixel((x, y), INK)
        else:
            img.putpixel((x, y), img.getpixel((x + 2, y)))


def sparkle(img, x, y, col=C['z']):
    px(img, [(x, y)], col)
    px(img, [(x - 1, y), (x + 1, y), (x, y - 1), (x, y + 1)], hexc('#ffe9a0'))


def arms_crossed(img, pal, cx, y):
    stamp(img, ARMS, cx - 8, y, pal)


def portrait(cid, f):
    img = cell(sheet(cid), ROW_TALK, 0)
    pal = fur_palette(img)
    if f == 1 and cid in EYES:
        blink(img, cid)
    if cid == 'angpao':
        # smug: slight smirk + tie + crossed arms
        stamp(img, ['.......', 'rr.o.rr', 'rrRRRrr', 'rr.o.rr', '.......'], 11, 18, pal)
        px(img, [(11, 19), (12, 18), (12, 20), (13, 18), (13, 20), (15, 18), (15, 20), (16, 18), (16, 20), (17, 19), (14, 18), (14, 20)], INK) if False else None
        outline_around(img, [(x, y) for y in range(19, 22) for x in range(11, 18) if img.getpixel((x, y)) in (C['r'], C['R'])])
        arms_crossed(img, pal, 14, 22)
        px(img, [(16, 15), (17, 15), (18, 14)], INK)
        if f == 1:
            sparkle(img, 25, 17)
    elif cid == 'phayu':
        # determined brows + open laptop, glowing screen
        px(img, [(9, 11), (10, 12), (11, 12), (18, 11), (17, 12), (16, 12)], INK)
        stamp(img, LAPTOP, 5, 18, pal)
        glow = hexc('#bfeaff')
        px(img, [(4, 22), (23, 22), (4, 21), (23, 21)], glow)
        if f == 1:
            stamp(img, ['.cggccc', '..cgggc'][:0] or [], 0, 0, pal)
            px(img, [(8, 21), (9, 21), (10, 21)], C['c']); px(img, [(8, 22), (9, 22)], C['g'])
            sparkle(img, 22, 17, C['c'])
    elif cid == 'taifoon':
        # clipboard (left, held by a paw), magnifier raised to the right eye
        stamp(img, CLIP, 5, 20, pal)
        rect(img, 12, 24, 13, 25, pal['M']); px(img, [(12, 23), (13, 23), (14, 24), (14, 25), (12, 26), (13, 26)], INK)
        stamp(img, LENS, 14, 9, pal)
        rect(img, 16, 11, 19, 13, C['y']); rect(img, 17, 12, 18, 13, INK)   # enlarged eye behind the glass
        if f == 1:
            px(img, [(20, 10), (20, 11)], C['w']); px(img, [(19, 10)], C['z'])
        else:
            px(img, [(19, 10), (20, 10)], C['w'])
        # handle: from the rim down to the paw
        for (x, y) in ((21, 15), (22, 16), (23, 17), (24, 18)):
            px(img, [(x, y), (x + 1, y)], C['N'])
        outline_around(img, [(x, y) for (x, y) in ((21, 15), (22, 16), (23, 17), (24, 18), (22, 15), (23, 16), (24, 17), (25, 18))
                             if img.getpixel((x, y)) == C['N']])
        rect(img, 24, 19, 26, 21, pal['L']); outline_around(img, [(x, y) for x in range(24, 27) for y in range(19, 22)])
    elif cid == 'timsum':
        # brush raised in right paw, palette on left
        stamp(img, PALETTE, 3, 20, pal)
        stamp(img, BRUSH, 19, 11, pal)
        rect(img, 18, 19, 20, 21, pal['M']); px(img, [(17, 19), (17, 20), (17, 21), (18, 18), (19, 18), (20, 18), (21, 19), (21, 20), (21, 21), (18, 22), (19, 22), (20, 22)], INK)
        if f == 1:
            px(img, [(26, 14)], C['p']); sparkle(img, 28, 10, C['z'])
        else:
            px(img, [(27, 16)], C['p'])
    elif cid == 'bonus':
        px(img, [(10, 15), (11, 15), (12, 15), (10, 16), (12, 16), (10, 17), (11, 17), (12, 17),
                 (16, 15), (17, 15), (18, 15), (16, 16), (18, 16), (16, 17), (17, 17), (18, 17), (13, 15), (14, 15), (15, 15)], C['k'])
        px(img, [(10, 15), (16, 15)], C['s'])
        stamp(img, BOOK, 3, 20, pal)
        stamp(img, POINT, 21, 15, pal)
    else:
        i = list(CATS).index(cid) - 5
        bolt = i in (0, 3, 4)                     # lightning vs wrench badge
        arms_crossed(img, pal, 14, 21)
        # shades: the helpers' "cool" signature (main five keep their role props instead)
        (lx, ly), (rx, _) = EYES[cid][1]
        ly = ly + (0 if EYES[cid][0] == 'col' else 0)
        for x0 in (lx - 2, rx - 2):
            rect(img, x0, ly - 1, x0 + 3, ly, INK)
        rect(img, lx + 2, ly - 1, rx - 3, ly - 1, INK)
        px(img, [(lx - 1, ly - 1), (rx - 1, ly - 1)], hexc('#8fa6d8') if f == 0 else hexc('#c9e2ff'))
        stamp(img, BADGE_BOLT if bolt else BADGE_WRENCH, 23, 0, pal)
        if f == 1:
            px(img, [(24, 2), (24, 3)], C['w'])
    return img


def make_all():
    return {cid: [portrait(cid, 0), portrait(cid, 1)] for cid in CATS}


def zoom(im, k):
    return im.resize((im.width * k, im.height * k), Image.NEAREST)


def write_extras(allf):
    OUT.mkdir(parents=True, exist_ok=True)
    meta = {}
    for cid, po in allf.items():
        strip = Image.new('RGBA', (N * len(po), N), (0, 0, 0, 0))
        for i, f in enumerate(po):
            strip.paste(f, (i * N, 0))
        strip.save(OUT / f'{cid}.png')
        meta[cid] = {'portrait': {'sheet': f'sprites/extras/{cid}.png', 'row': 0, 'frames': len(po), 'fps': 1.5, 'loop': True, 'w': N, 'h': N}}
    doc = {
        '_comment': 'Roster portraits (v1.10.2): one strip per cat, row 0 = portrait (2 frames, front 3/4 cool pose for the All-cats list and the drawer header). Paths are relative to web/assets/ like manifest.json sheets. Generated by tools/sprites/poses/build_poses.py from the approved sheets.',
        'frame': {'w': N, 'h': N}, 'anchor': {'x': 16, 'y': 30},
        'characters': {k: v for k, v in meta.items() if k in MAIN},
        'pool': {k: v for k, v in meta.items() if k not in MAIN},
    }
    (OUT / 'extras.json').write_text(json.dumps(doc, indent=2) + '\n')


def label(img, text, xy, fill=(235, 240, 250)):
    ImageDraw.Draw(img).text(xy, text, fill=fill)


def review(allf):
    REVIEW.mkdir(parents=True, exist_ok=True)
    ids = list(CATS)
    # PORTRAITS: 1x, 2x, 40px on dark and light cards, both frames
    PW = Image.new('RGBA', (len(ids) * 76, 4 * 84 + 80), (255, 255, 255, 255))
    label(PW, '1x / 2x (frame 0)   |   40px dark card, 40px light card (frame 0, frame 1)', (4, 4), (0, 0, 0))
    for i, cid in enumerate(ids):
        po = allf[cid]
        x = i * 76 + 6
        PW.alpha_composite(po[0], (x, 18))
        PW.alpha_composite(zoom(po[0], 2), (x, 54))
        for k, (bg, fr) in enumerate(((16, 28), (30, 40), (240, 244), (250, 250))):
            pass
        for r, (bgc, fi) in enumerate(((( 24, 30, 48, 255), 0), ((24, 30, 48, 255), 1), ((247, 244, 238, 255), 0), ((247, 244, 238, 255), 1))):
            card = Image.new('RGBA', (60, 60), bgc)
            sm = po[fi].resize((40, 40), Image.NEAREST)
            card.alpha_composite(sm, (10, 10))
            PW.alpha_composite(card, (x, 122 + r * 66 - (0 if r < 4 else 0)))
    PW = PW.crop((0, 0, PW.width, 122 + 4 * 66 + 6))
    PW.save(REVIEW / 'PORTRAITS.png')
    big = Image.new('RGBA', (len(ids) * 32 * 5, 32 * 5 * 2), (52, 60, 74, 255))
    for i, cid in enumerate(ids):
        for r in range(2):
            big.alpha_composite(zoom(allf[cid][r], 5), (i * 160, r * 160))
    big.save(REVIEW / 'PORTRAITS-5x.png')


if __name__ == '__main__':
    allf = make_all()
    write_extras(allf)
    review(allf)
    print('ok', OUT, REVIEW)
