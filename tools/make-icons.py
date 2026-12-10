# Builds the extension icons (16/32/48/128 PNG) from one shape definition.
# Deliberately not the Qualys logo: flat-topped shield with a sharp point,
# plain white "A", no swirl. Only the red matches Qualys. Run: python tools/make-icons.py
from pathlib import Path
from PIL import Image, ImageDraw, ImageFont

RED = (237, 46, 38, 255)   # #ED2E26, same red as the Qualys shield (user's choice)
WHITE = (255, 255, 255, 255)
OUT = Path(__file__).parent.parent / 'icons'
SS = 8                      # supersampling factor for smooth edges
FONT = 'C:/Windows/Fonts/segoeuib.ttf'


def bezier(p0, p1, p2, p3, n=40):
    return [(
        (1 - t) ** 3 * p0[0] + 3 * (1 - t) ** 2 * t * p1[0] + 3 * (1 - t) * t ** 2 * p2[0] + t ** 3 * p3[0],
        (1 - t) ** 3 * p0[1] + 3 * (1 - t) ** 2 * t * p1[1] + 3 * (1 - t) * t ** 2 * p2[1] + t ** 3 * p3[1],
    ) for t in (i / n for i in range(n + 1))]


def shield(u):
    """Shield outline on a 128-unit grid, scaled by u."""
    L, R, T, MID = 14, 114, 6, 64
    r = 26  # top corner radius
    pts = []
    pts += bezier((L, T + r), (L, T + r * 0.45), (L + r * 0.45, T), (L + r, T), 10)
    pts += [(R - r, T)]
    pts += bezier((R - r, T), (R - r * 0.45, T), (R, T + r * 0.45), (R, T + r), 10)
    pts += [(R, 66)]
    pts += bezier((R, 66), (R, 98), (88, 114), (MID, 124))
    pts += bezier((MID, 124), (40, 114), (L, 98), (L, 66))
    return [(x * u, y * u) for x, y in pts]


def render(size):
    big = 128 * SS
    img = Image.new('RGBA', (big, big), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    d.polygon(shield(SS), fill=RED)
    font = ImageFont.truetype(FONT, int(110 * SS))
    box = d.textbbox((0, 0), 'A', font=font)
    w, h = box[2] - box[0], box[3] - box[1]
    cx, cy = 64 * SS, 58 * SS
    d.text((cx - w / 2 - box[0], cy - h / 2 - box[1]), 'A', font=font, fill=WHITE)
    return img.resize((size, size), Image.LANCZOS)


for s in (16, 32, 48, 128):
    render(s).save(OUT / f'icon{s}.png')
    print('wrote', OUT / f'icon{s}.png')
