"""Native 32 px motion for the high-rise cat sheets."""
from PIL import Image, ImageDraw, ImageOps

SIZE = 32
GROUND = 29
INK = '#171425'
WHITE = '#fff0de'
PAPER = '#f1d4a6'
PINK = '#df97a1'
ROSE = '#a96577'
BLUE = '#83c9f6'
LIGHT_BLUE = '#637bb0'
NAVY = '#45527d'

# Two planted beats overlap. In stance, the root advances one pixel for
# each pixel the paw travels back. Lift and pass happen on the other half.
STRIDE = (2, 1, 0, -1, -2, -1, 0, 1)
LIFT = (0, 0, 0, 0, 1, 2, 2, 1)


def tile():
    return Image.new('RGBA', (SIZE, SIZE))


def paw_colors(cat):
    if cat.mark == 'siamese':
        return '#4e2c39', '#78504b'
    if cat.mark in ('cow', 'white', 'tux', 'ginger_white'):
        return cat.coat[-2] if cat.mark == 'white' else '#cfc2ce', WHITE
    return cat.coat[1:3]


def paw(draw, start, end, cat, *, far=False):
    shadow, fur = paw_colors(cat)
    color = shadow if far else fur
    x, y = end
    draw.line((*start, x, y-2), INK, width=4)
    draw.line((*start, x, y-2), cat.coat[1] if far else cat.coat[2], width=2)
    draw.line((x-1, y, x+2, y), INK)
    draw.line((x, y-1, x+1, y-1), color)


def framed(draw, points, color):
    draw.polygon(points, fill=color)
    draw.line((*points, points[0]), fill=INK)


def tail(draw, cat, points, *, invert=False):
    base = ('#4e2c39' if cat.mark == 'siamese' else '#43394f'
            if cat.mark == 'cow' else cat.coat[1])
    width = 6 if cat.fluff >= 2 else 4
    draw.line(points, INK, width=width, joint='curve')
    draw.line(points, base, width=width-2, joint='curve')
    tx, ty = points[-1]
    highlight = WHITE if cat.mark == 'ginger_white' else (
        cat.coat[2] if cat.mark not in ('cow', 'siamese') else base)
    draw.point((tx + int(invert), ty), highlight)
    if cat.fluff >= 2:
        draw.point((tx-1, ty+1), highlight)


def shoulders(draw, cat, x, y, w, h, *, back=False, side=None):
    c = cat.coat
    dark, mid, light = c[1:4]
    if side:
        framed(draw, [(x, y+4), (x+2, y+1), (x+6, y), (x+w-4, y+1),
                      (x+w-2, y), (x+w, y+3), (x+w-1, y+h-1),
                      (x+w-5, y+h), (x+6, y+h-1), (x+3, y+h)], mid)
        draw.polygon([(x+2, y+3), (x+5, y+1), (x+w-3, y+2), (x+w-4, y+4),
                      (x+7, y+3), (x+4, y+5)], fill=light)
    else:
        draw.ellipse((x, y, x+w, y+h), fill=mid, outline=INK)
        draw.ellipse((x+2, y+1, x+w-2, y+h//2+1), fill=light)
    draw.arc((x+1, y, x+w-1, y+h-1), 11, 145, fill=dark)
    if cat.mark in ('tabby', 'ginger_white', 'coon'):
        for i, px in enumerate(range(x+3, x+w-2, 3)):
            draw.line((px, y+1, px+1, y+3+i%2), dark)
    if cat.mark == 'cow' and (back or side == 'right'):
        draw.ellipse((x+2, y+1, x+6, y+4), fill='#43394f')
    if cat.fluff >= 2:
        draw.line((x+2, y+4, x+5, y+3, x+4, y+5, x+7, y+5), light)
        draw.line((x+w-7, y+5, x+w-5, y+4, x+w-4, y+6), dark)
        draw.line((x+2, y+h-2, x+3, y+h-3, x+5, y+h-2), light)
        draw.line((x+w-5, y+h-2, x+w-3, y+h-3, x+w-2, y+h-4), light)


def back_head(draw, cat, x, y, *, glow=False):
    w = 14 if cat.fluff >= 2 else 12 if cat.height >= 21 else 10
    l, r, t = x-w//2, x+w//2, y
    tips = 2 if cat.fluff >= 2 else 0
    mid, light = cat.coat[2:4]
    edge = LIGHT_BLUE if glow else light
    pts = [(l, t+8), (l+1, t+4), (l+1, t+tips), (l+3, t+tips+1),
           (l+5, t+4), (r-5, t+4), (r-2, t+tips), (r-1, t+tips),
           (r, t+6), (r+1, t+8), (r-1, t+11), (l+3, t+12)]
    framed(draw, pts, mid)
    draw.line((l+2, t+tips+1, l+2, t+5, l+4, t+5), edge)
    draw.line((r-4, t+4, r-2, t+tips+1, r-1, t+4), edge)
    draw.line((l+5, t+5, r-5, t+5), light)
    if cat.mark == 'siamese':
        draw.line((l+2, t+tips+1, l+3, t+5), '#78504b', width=2)
        draw.line((r-2, t+tips+1, r-2, t+5), '#78504b', width=2)
    if cat.mark == 'cow':
        draw.polygon(((l+2, t+2), (l+5, t+5), (l+5, t+7), (l+2, t+8)), fill='#43394f')
    if cat.mark in ('tabby', 'ginger_white', 'coon'):
        for xx in range(l+4, r-1, 3):
            draw.line((xx, t+6, xx+1, t+8), cat.coat[0])
    if cat.fluff:
        draw.line((l+2, t+8, l+4, t+9, l+7, t+8), light)
        if cat.fluff >= 2:
            draw.line((r-5, t+9, r-2, t+8), light)
    return l, r


def walk(cat, head, direction, phase, *, carry=False):
    if direction in ('right', 'left'):
        return walk_profile(cat, head, phase, left=direction == 'left', carry=carry)
    return walk_vertical(cat, head, direction, phase, carry=carry)


def walk_profile(cat, head, phase, *, left, carry):
    out = tile()
    draw = ImageDraw.Draw(out)
    tall = cat.height - 19
    bob = (0, 0, 1, 1, 0, 0, 1, 1)[phase]
    hip, chest, belly = 9, 20, GROUND-6-tall//3+bob
    sway = (0, 0, 1, 1, 0, -1, -1, 0)[phase]
    tail(draw, cat, [(hip, belly-3), (6, belly-5), (4, belly-7),
                     (5+sway, belly-12), (5+sway, belly-14)])
    for (x, offset) in ((hip, 2), (chest, 6)):
        beat = (phase+offset)%8
        paw(draw, (x, belly), (x+STRIDE[beat]-1, GROUND-2-LIFT[beat]), cat, far=True)
    shoulders(draw, cat, 6, belly-7, 17, 9+tall//4, side='left' if left else 'right')
    for (x, offset) in ((hip, 0), (chest, 4)):
        beat = (phase+offset)%8
        paw(draw, (x, belly+1), (x+STRIDE[beat], GROUND-LIFT[beat]), cat)
    if carry:
        report(draw, 25, belly, angle=-1, size=(6, 7))
    out.alpha_composite(head, (31-head.width, belly-head.height+1))
    if carry:
        draw.point((25, belly+4), paw_colors(cat)[1])
    return ImageOps.mirror(out) if left else out


def walk_vertical(cat, head, direction, phase, *, carry):
    out = tile()
    draw = ImageDraw.Draw(out)
    up = direction == 'up'
    sign = -1 if up else 1
    tall = cat.height - 19
    bob = (0, 0, 1, 1, 0, 0, 1, 1)[phase]
    w = cat.body+2
    belly = GROUND-6-tall//4+bob
    left, right = 16-w//2, 16+w//2
    sway = (0, 0, 1, 1, 0, -1, -1, 0)[phase]
    tail_points = [(17, belly-4), (21, belly-8), (22+sway, belly-12),
                   (20+sway, belly-14), (18+sway, belly-14)]
    if not up:
        tail(draw, cat, tail_points)
    if carry and up:
        for x in (left+1, right-1):
            draw.line((x, belly-2, x, belly-12), cat.coat[1], width=3)
        # Visible corners above the shoulders establish that it is carried
        # ahead of the body, where the head hides the center of the sheet.
        report(draw, 8, belly-18-tall//3, angle=1, size=(15, 8))
    for x, beat in ((left+1, (phase+2)%8), (right-1, (phase+6)%8)):
        y = GROUND-5 + sign*STRIDE[beat]-LIFT[beat]
        paw(draw, (x, belly-2), (x, y), cat, far=True)
    shoulders(draw, cat, left, belly-8, w, 10+tall//4, back=up)
    if up:
        back_head(draw, cat, 16, belly-16-tall//3)
        tail(draw, cat, [(17, min(26, belly+4)), (20, min(26, belly+3)), (22+sway, belly-1),
                         (22+sway, belly-5), (21+sway, belly-7)])
    else:
        out.alpha_composite(head, (16-head.width//2, belly-head.height+2))
    for x, beat in ((left+1, phase), (right-1, (phase+4)%8)):
        y = GROUND-2 + sign*STRIDE[beat]-LIFT[beat]
        paw(draw, (x, belly+2), (x, y), cat)
    if carry and not up:
        report(draw, 12, min(22, belly-1), angle=1, size=(9, 7))
        draw.point((12, min(27, belly+4)), paw_colors(cat)[1])
        draw.point((20, min(26, belly+3)), paw_colors(cat)[1])
    return out


def report(draw, x, y, *, angle, size):
    w, h = size
    framed(draw, [(x, y+angle), (x+w-1, y), (x+w-1, y+h-2),
                  (x+1, y+h-1+angle)], WHITE)
    draw.line((x+2, y+3, x+w-3, y+2), ROSE)
    if w >= 8:
        draw.line((x+2, y+4, x+w-4, y+4), PAPER)


def typing(cat, phase):
    out = tile()
    draw = ImageDraw.Draw(out)
    tall = cat.height-19
    head_y = 10-tall
    tap_l = (0, 1, 2, 1, 0, 0, 0, 0)[phase]
    tap_r = (0, 0, 0, 0, 0, 1, 2, 1)[phase]
    sway = (0, 0, 1, 1, 1, 0, -1, -1)[phase]
    tail(draw, cat, [(17, 24), (21, 26), (25, 25), (26+sway, 23)])
    shoulders(draw, cat, 10, 17-tall//2, 12, 12+tall//2, back=True)
    paw(draw, (11, 18-tall//2), (8, 13-tap_l), cat)
    paw(draw, (21, 18-tall//2), (23, 13-tap_r), cat)
    back_head(draw, cat, 16, head_y, glow=True)
    draw.point((9, 11-tap_l), BLUE)
    draw.point((23, 11-tap_r), BLUE)
    return out


def sleep_breath(image, phase):
    # Raise the middle of the curled back. Keep the muzzle, forepaws,
    # and contact line from the source pose in their original positions.
    if phase in (0, 1, 6, 7):
        return image.copy()
    out = image.copy()
    left, top, right, bottom = image.getbbox()
    for x in range(left+(right-left)//2, right-2):
        column = image.crop((x, top, x+1, bottom-4))
        out.alpha_composite(column, (x, top-1))
    return out


def bench(cat, image, phase):
    out = tile()
    left, top, right, _ = image.getbbox()
    sway = (0, 1, 2, 2, 1, 0, -1, -1)[phase]
    attach = left+round((right-left)*.70)
    tail(ImageDraw.Draw(out), cat, [(attach-2, 25), (attach+1, 26),
         (min(27, attach+5), 26), (min(28, attach+7), 24-sway)])
    body = image.copy()
    body.paste((0, 0, 0, 0), (attach+1, max(19, top+10), SIZE, SIZE))
    out.alpha_composite(body)
    return out


def book(image, cat, phase):
    draw = ImageDraw.Draw(image)
    left, top, right, _ = image.getbbox()
    width = min(16, right-left-2)
    mid = left+(right-left)*2//5
    l, r = mid-width//2, mid+width//2
    y = min(21, top+12)
    framed(draw, [(l, y), (mid, y+2), (r, y), (r, y+6),
                  (mid, y+8), (l, y+6)], ROSE)
    draw.polygon([(l+1, y+1), (mid-1, y+3), (mid-1, y+6), (l+1, y+5)], fill=PAPER)
    draw.polygon([(mid+1, y+3), (r-1, y+1), (r-1, y+5), (mid+1, y+6)], fill=WHITE)
    draw.line((l+2, y+3, mid-2, y+4), ROSE)
    draw.line((mid+2, y+4, r-2, y+3), PAPER)
    tip = (None, None, (4, -1), (2, -3), (-1, -3), (-4, 0), None, None)[phase]
    if tip:
        x, dy = tip
        framed(draw, [(mid, y+2), (mid+x, y+dy), (mid+x, y+dy+4),
                      (mid, y+7)], WHITE)
    shade, fur = paw_colors(cat)
    for x, offset in ((l, 0), (r-1-int(tip is not None), int(tip is not None))):
        draw.line((x, y+5-offset, x+1, y+6-offset), shade)
        draw.point((x, y+5-offset), fur)
    return image


def painting(image, phase):
    left, top, right, bottom = image.getbbox()
    w, h = right-left, bottom-top
    pivot = left+round(w*.23)
    y = top+round(h*.55)
    # Source already has the paw. Remove the old brush tip before drawing
    # the new stroke so the ferrule overlaps that same fixed pivot.
    image.paste((0, 0, 0, 0), (left, y-4, pivot-1, y+3))
    draw = ImageDraw.Draw(image)
    stroke = (0, -1, -2, -2, -1, 0, 1, 1)[phase]
    tip = max(0, pivot-7), y-1+stroke
    draw.line((pivot+1, y, *tip), INK, width=2)
    draw.line((pivot, y, tip[0]+1, tip[1]), PAPER)
    draw.point(tip, ROSE)
    return image


def inspecting(image, cat, phase):
    draw = ImageDraw.Draw(image)
    left, top, right, _ = image.getbbox()
    x, y = min(24, right-5), min(22, top+15)
    framed(draw, [(x-2, y+1), (x+4, y), (x+4, y+6), (x-2, y+7)], ROSE)
    draw.polygon([(x-1, y+2), (x+3, y+1), (x+3, y+5), (x-1, y+6)], fill=PAPER)
    draw.line((x, y+3, x+2, y+2), NAVY)
    shift = (0, 0, 1, 2, 2, 1, 0, 0)[phase]
    lens_x, lens_y = left+5+shift, y-3-shift
    paw(draw, (left+5, y+4), (lens_x+2, lens_y+4), cat)
    draw.line((lens_x+3, lens_y+3, lens_x+5, lens_y+5), INK, width=2)
    draw.ellipse((lens_x-2, lens_y-2, lens_x+3, lens_y+3), fill=NAVY, outline=INK)
    draw.arc((lens_x-1, lens_y-1, lens_x+2, lens_y+2), 170, 285, fill=BLUE)
    return image


def delivery(image, cat, phase):
    left, top, right, _ = image.getbbox()
    draw = ImageDraw.Draw(image)
    x = min(21, right-5)
    y = top+round((GROUND-top)*.64)
    reach = (0, 1, 2, 3, 2, 0)[phase]
    lift = (0, 1, 2, 2, 1, 0)[phase]
    if phase < 5:
        paw(draw, (x-4, y+2), (x+reach-1, y-lift+3), cat)
    if phase < 4:
        report(draw, x+reach, y-lift, angle=-1, size=(7, 6))
        draw.point((x+reach, y-lift+4), paw_colors(cat)[1])
    return image


def slump(image, amount):
    """Lower the upper body toward the same planted paws."""
    left, top, right, bottom = image.getbbox()
    height = bottom-top
    body = image.crop((left, top, right, bottom))
    upper = body.crop((0, 0, body.width, height-4))
    out = tile()
    out.alpha_composite(upper.resize((body.width, height-4-amount), Image.Resampling.NEAREST),
                        (left, top+amount))
    out.alpha_composite(body.crop((0, height-4, body.width, height)), (left, bottom-4))
    return out


def stretch(image, phase):
    left, top, right, bottom = image.getbbox()
    reach = (2, 1, 0, 0, 1, 2)[phase]
    if not reach:
        return image.copy()
    # Fold in around the silhouette's rear contact point. Keep both soles
    # on the floor while the front paws slide into the stretch.
    body = image.crop((left, top, right, bottom))
    out = tile()
    out.alpha_composite(body.resize((body.width-reach*2, body.height-reach),
                                    Image.Resampling.NEAREST),
                        (left+reach*2, top+reach))
    return out
