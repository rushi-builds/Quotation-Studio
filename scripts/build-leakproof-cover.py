#!/usr/bin/env python3
"""Build the leak-proof proposal cover: assets/images/cover-leakproof-background.webp

The cover is the approved cover template with one thing changed: the picture inside the photo
window. Navy panel, logo, headline, gold lines, KPI strip and footer are the template's own pixels
(cover-editable-background.png, enlarged the same way as the category covers), so the live text that
the proposal lays over the artwork lands on the same labels as on every other cover. The slogan
lettering is lifted from the template and set on the new sky.

Input picture: scripts/cover-leakproof-scene.png - the owner's second upload of 2026-12-12, a
complete cover mock (1086 x 1448) with the rooftop-restaurant scene in its photo window, this time
in falling rain (the first upload showed the same building under an overcast sky). Only that window
is used: the mock's own logo and wording are redrawn copies and its proportions differ from the
page (0.750 against 0.714). The picture is enlarged by one factor on both axes (about 2.87x), so
nothing in it is stretched - and the result is an enlargement, not native 4K photography. A larger
original gives a sharper cover: replace the scene file, re-measure SCENE_EDGES / SCENE_BAND (every
mock draws its chevron a few pixels elsewhere; the two uploads differ by up to 15 px), set SCALE to
the smallest factor that still fills the window, and run this again.

Needs: pip install pillow numpy opencv-python-headless
Run:   python scripts/build-leakproof-cover.py
Then:  put the printed tag on the image URL in assets/js/document-studio.js (leakproofCoverSrc) and
       raise the document-studio.js ?v= tag in quotation.html, portal.html and share.html. Images
       are cached for a day under their URL, so a new picture only shows under a new URL.
       qa/system-text-context.test.cjs fails while the tag and the file disagree.
"""
import hashlib
from pathlib import Path

import cv2
import numpy as np
from PIL import Image, ImageDraw, ImageFilter

ROOT = Path(__file__).resolve().parents[1]
IMAGES = ROOT / 'assets' / 'images'
TEMPLATE = IMAGES / 'cover-editable-background.png'          # approved cover, 1588 x 2223
SCENE = ROOT / 'scripts' / 'cover-leakproof-scene.png'       # owner's picture, 1086 x 1448
OUT = IMAGES / 'cover-leakproof-background.webp'

HEIGHT = 4096              # same as the category covers (2926 x 4096)
QUALITY = 90               # ~0.9 MB, in line with the other covers; the picture is an enlargement
SHARPEN = 50               # unsharp percent on the enlarged picture only; 0 switches it off
SCALE = 2.872              # scene px -> cover px; the smallest factor that fills the window

# The photo window of the template, measured on the template (template px). Each pair (m, c) is
# x = m*y + c: the first photo pixel right of the gold diagonal, one line per straight edge
# (top -> chevron tip, tip -> inner corner, inner corner -> gold strip).
TEMPLATE_EDGES = ((0.28407, 570.20 - 0.6), (-0.40243, 1182.52 + 0.2), (0.45315, -77.50 + 3.2))
TEMPLATE_BAND = 1867.0     # first full-gold row of the strip under the photo
# The strip's top edge is soft over two template rows: gold share per row, read where navy meets it.
BAND_ROWS, BAND_GOLD = (1864.5, 1865.5, 1866.5, 1867.5), (0.0, 0.15, 0.57, 1.0)

# The same chevron in the owner's picture (scene px), so no part of its own panel is ever used.
SCENE_EDGES = ((0.31992, 381.24), (-0.42395, 804.93), (0.46898, -40.10))
SCENE_BAND = 1199          # its picture ends on this row
SCENE_MARGIN = 4           # keep this far inside its chevron

# Where the slogan sits, as a share of width / height (the same box in the template and the scene).
SLOGAN_BOX = (0.66, 0.985, 0.022, 0.085)
# Grain for the sky under the mock's slogan (scene px): detail finer than GRAIN_SIGMA, taken only
# from pixels at least GRAIN_REACH away from any letter.
GRAIN_SIGMA, GRAIN_REACH = 4, 12


def corners(edges):
    (m1, c1), (m2, c2), (m3, c3) = edges
    return (c2 - c1) / (m1 - m2), (c3 - c2) / (m2 - m3)      # y of the tip, y of the inner corner


def slogan_box(image):
    x0, x1, y0, y1 = SLOGAN_BOX
    return int(x0 * image.width), int(x1 * image.width), int(y0 * image.height), int(y1 * image.height)


def main():
    template = Image.open(TEMPLATE).convert('RGB')
    scene = Image.open(SCENE).convert('RGB')
    height = HEIGHT
    width = round(template.width * height / template.height)
    k = height / template.height
    base = template.resize((width, height), Image.LANCZOS)

    # 1. The photo window as a soft mask at output size.
    (m1, c1), (m2, c2), (m3, c3) = TEMPLATE_EDGES
    tip_y, corner_y = corners(TEMPLATE_EDGES)
    polygon = [(c1, 0), (m1 * tip_y + c1, tip_y), (m2 * corner_y + c2, corner_y),
               (m3 * TEMPLATE_BAND + c3, TEMPLATE_BAND), (template.width, TEMPLATE_BAND), (template.width, 0)]
    supersample = 3
    big = Image.new('L', (width * supersample, height * supersample), 0)
    ImageDraw.Draw(big).polygon([(x * k * supersample, y * k * supersample) for x, y in polygon], fill=255)
    window = np.asarray(big.resize((width, height), Image.BOX)).astype(np.float32) / 255
    del big
    rows = (np.arange(height) + 0.5) / k
    gold_share = np.interp(rows, BAND_ROWS, BAND_GOLD).astype(np.float32)
    photo_weight = window * (1 - gold_share)[:, None]
    base_px = np.asarray(base).astype(np.float32)
    # Under the soft rows the template still carries its old photo; put clean strip gold there so
    # the new picture blends into gold, not into the old picture.
    gold_row = int(round(1868.3 * k))
    soft = (rows > 1863.5) & (rows < 1867.6)
    under = base_px.copy()
    select = soft[:, None] & (window > 0)
    under[select] = np.broadcast_to(base_px[gold_row][None, :, :], base_px.shape)[select]

    # 2. The owner's picture: take out its own slogan (a redrawn copy); the approved one goes on later.
    scene_px = np.asarray(scene).astype(np.float32)
    grey = cv2.cvtColor(np.asarray(scene), cv2.COLOR_RGB2GRAY)
    x0, x1, y0, y1 = slogan_box(scene)
    part = grey[y0:y1, x0:x1]
    sky = cv2.morphologyEx(part, cv2.MORPH_CLOSE, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (15, 15)))
    letters = ((sky.astype(int) - part.astype(int)) > 28).astype(np.uint8)
    letters = cv2.dilate(letters, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (11, 11)))
    hole = np.zeros(grey.shape, np.float32)
    hole[y0:y1, x0:x1] = letters

    def fill(sigma):                      # sky around each letter, blurred into the letter
        colour = cv2.GaussianBlur(scene_px * (1 - hole)[..., None], (0, 0), sigma)
        cover = cv2.GaussianBlur(1 - hole, (0, 0), sigma)
        return colour / np.maximum(cover, 1e-4)[..., None], cover

    near, near_cover = fill(5)
    far, _ = fill(12)
    filled = np.where((near_cover > 0.15)[..., None], near, far)
    feather = np.clip(cv2.GaussianBlur(cv2.dilate(hole, np.ones((3, 3), np.uint8)), (0, 0), 1.2), 0, 1)[..., None]
    # The fill is smooth and this sky is not - rain falls across it. Each filled letter gets the grain
    # of the clean sky one line above it (first line of the slogan) or below it (second line), so the
    # place where the mock's wording stood does not show as a calm patch in the rain.
    rows_hit = np.where(hole.any(axis=1))[0]
    grained = 0.0
    if len(rows_hit):
        grain = scene_px - cv2.GaussianBlur(scene_px, (0, 0), GRAIN_SIGMA)
        dirty = cv2.dilate(hole, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (2 * GRAIN_REACH + 1, 2 * GRAIN_REACH + 1)))
        top, bottom = int(rows_hit[0]), int(rows_hit[-1])
        middle = (top + bottom + 1) // 2                                     # where the two lines part
        step = max(middle - top, bottom + 1 - middle) + GRAIN_REACH + 2      # far enough to land clear of both lines
        from_above, from_below = np.roll(grain, step, axis=0), np.roll(grain, -step, axis=0)
        above_ok, below_ok = np.roll(dirty, step, axis=0) == 0, np.roll(dirty, -step, axis=0) == 0
        above_ok[:step] = False                                              # np.roll wraps round the picture:
        below_ok[-step:] = False                                             # never take sky from the other end
        upper = (np.arange(scene.height) < middle)[:, None]
        use_above = above_ok & (upper | ~below_ok)
        use_below = below_ok & ~use_above
        filled = filled + np.where(use_above[..., None], from_above, np.where(use_below[..., None], from_below, 0))
        grained = float(((use_above | use_below) & (hole > 0)).sum()) / float((hole > 0).sum())
    scene_clean = Image.fromarray((scene_px * (1 - feather) + filled * feather).round().clip(0, 255).astype(np.uint8))

    # 3. Place it: one scale for both axes, as far right as its own chevron allows.
    scaled_w, scaled_h = round(scene.width * SCALE), round(scene.height * SCALE)
    (u1, d1), (u2, d2), (u3, d3) = SCENE_EDGES
    scene_tip_y, scene_corner_y = corners(SCENE_EDGES)
    yy, xx = np.mgrid[0:scene.height, 0:scene.width]
    edge = np.where(yy < scene_tip_y, u1 * yy + d1, np.where(yy < scene_corner_y, u2 * yy + d2, u3 * yy + d3))
    usable = ((xx >= edge + SCENE_MARGIN) & (yy < SCENE_BAND)).astype(np.uint8) * 255
    usable_up = Image.fromarray(usable).resize((scaled_w, scaled_h), Image.NEAREST)
    needed = photo_weight > 0.004
    offset = None
    for candidate in range(width - scaled_w, 0):
        placed = Image.new('L', (width, height), 0)
        placed.paste(usable_up, (candidate, 0))
        if not (needed & (np.asarray(placed) == 0)).any():
            offset = candidate
        elif offset is not None:
            break
    if offset is None:
        raise SystemExit('The scene does not fill the photo window at this SCALE; raise SCALE or re-measure SCENE_EDGES.')
    offset -= 2
    enlarged = scene_clean.resize((scaled_w, scaled_h), Image.LANCZOS)
    if SHARPEN:
        enlarged = enlarged.filter(ImageFilter.UnsharpMask(radius=2.4, percent=int(SHARPEN), threshold=2))
    layer = Image.new('RGB', (width, height))
    layer.paste(enlarged, (offset, 0))
    result = np.asarray(layer).astype(np.float32) * photo_weight[..., None] + under * (1 - photo_weight[..., None])

    # 4. The approved slogan lettering, lifted from the template and set on the new sky.
    template_px = np.asarray(template).astype(np.float32)
    template_grey = cv2.cvtColor(np.asarray(template), cv2.COLOR_RGB2GRAY).astype(np.float32)
    x0, x1, y0, y1 = slogan_box(template)
    part = template_grey[y0:y1, x0:x1]
    close_to_ink = cv2.dilate((part < 70).astype(np.uint8), cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (5, 5))) > 0
    ink = template_px[y0:y1, x0:x1][part < 30].mean(axis=0)
    ink_grey, sky_grey = float(part[part < 30].mean()), 172.0
    lettering = np.zeros(template_grey.shape, np.float32)
    lettering[y0:y1, x0:x1] = np.clip((sky_grey - part) / (sky_grey - ink_grey), 0, 1) * close_to_ink
    lettering = np.asarray(Image.fromarray((lettering * 255).round().astype(np.uint8)).resize((width, height), Image.LANCZOS)).astype(np.float32) / 255
    result = result * (1 - lettering[..., None]) + ink[None, None, :] * lettering[..., None]

    Image.fromarray(result.round().clip(0, 255).astype(np.uint8)).save(OUT, 'WEBP', quality=QUALITY, method=6)
    tag = hashlib.sha256(OUT.read_bytes()).hexdigest()[:12]
    print(f'{OUT.relative_to(ROOT)}  {width}x{height}  {OUT.stat().st_size} bytes')
    print(f'scene scale {SCALE}, placed at x {offset}; cut on the right {(offset + scaled_w - width) / SCALE:.1f} scene px')
    print(f'slogan removed: {int((hole > 0).sum())} scene px, {grained:.0%} of them given the grain of the sky')
    print(f'image URL tag: ?v={tag}')


if __name__ == '__main__':
    main()
