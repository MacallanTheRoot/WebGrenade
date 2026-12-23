"""Bake the Focus terrain as WebP. Run offline with NumPy and Pillow."""
import argparse
from pathlib import Path

import numpy as np
from PIL import Image

WIDTH, HEIGHT = 1440, 544


def smoothstep(low, high, value):
    parameter = np.clip((value - low) / (high - low), 0, 1)
    return parameter * parameter * (3 - 2 * parameter)


def refined_terrain():
    y, x = np.mgrid[0:HEIGHT, 0:WIDTH].astype(np.float32)
    x /= WIDTH
    y /= HEIGHT
    # Warped contour field. The rise swings through the panel from bottom left
    # to top right, pinching and opening around two high shoulders.
    field = (y + 1.08 * x + .13 * np.sin(7.5 * x - 1.9 * y)
             + .065 * np.sin(14 * x + 5 * y)
             + .115 * np.exp(-((x - .77) / .23) ** 2 - ((y - .43) / .45) ** 2))
    contour = field * (9.5 + .9 * x) + .34 * np.sin(field * 13 - x * 3)
    layer = np.floor(contour)
    position = contour - layer
    # Broad shelves with a short bevel and a steeper face between strata.
    z = .055 * (layer + smoothstep(.02, .46, position))
    z += .009 * np.sin(4 * x + 8 * y) + .007 * np.sin(13 * x - 7 * y)
    dy, dx = np.gradient(z)
    dx *= WIDTH * .42
    dy *= HEIGHT * .42
    normal = np.sqrt(1 + dx * dx + dy * dy)
    light = np.clip((.55 + .48 * dx - .56 * dy) / normal, 0, 1)
    gloss = np.clip((.40 + .69 * dx - .31 * dy) / normal, 0, 1) ** 9
    grain = np.random.default_rng(608).normal(0, .86, x.shape)
    shelf = np.exp(-((position - .28) / .078) ** 2)
    seam = np.exp(-((position - .047) / .075) ** 2)
    light_pool = .62 + .38 * smoothstep(.2, .78, x)
    value = (10 + 37 * light + 29 * gloss + 21 * shelf - 17 * seam + grain) * light_pool
    shade = np.dstack((value * .92, value * .98, value * 1.04))
    # Inlays occupy individual seams. Width is evaluated in output pixels
    # so closely spaced terrain keeps the same optical line weight.
    slope_y, slope_x = np.gradient(contour)
    gradient = np.maximum(np.hypot(slope_y, slope_x), .0001)
    distance = abs(position - .24) / gradient
    width = np.where(np.isin(layer, (6, 10, 15, 18)), 1.8, .86)
    inlay = np.clip(width + .5 - distance, 0, 1) * np.isin(layer, (6, 8, 10, 12, 15, 17, 18, 20))
    burnish = .58 + .42 * smoothstep(.40, .92, x)
    copper = np.stack((248 * burnish, 106 * burnish, 27 * burnish), axis=-1)
    metal = shade * (1 - inlay[..., None]) + copper * inlay[..., None]
    fade = smoothstep(.09, .56, x - .22 * (1 - y))
    fade *= smoothstep(.26, .74, field)
    background = np.array((10, 12, 14))
    pixels = background + (metal - background) * fade[..., None]
    return Image.fromarray(np.uint8(np.clip(pixels, 0, 255)))


def smooth_curve(x, points):
    """Interpolate ridge guides with continuous tangents between control points."""
    indices = np.clip((x * (len(points) - 1)).astype(int), 0, len(points) - 2)
    t = x * (len(points) - 1) - indices
    points = np.array(points, dtype=np.float32)
    slopes = np.gradient(points)
    return ((2 * t**3 - 3 * t**2 + 1) * points[indices]
            + (t**3 - 2 * t**2 + t) * slopes[indices]
            + (-2 * t**3 + 3 * t**2) * points[indices + 1]
            + (t**3 - t**2) * slopes[indices + 1])


def sculpted_terrain(candidate):
    y, x = np.mgrid[0:HEIGHT, 0:WIDTH].astype(np.float32)
    x /= WIDTH - 1
    y /= HEIGHT - 1
    if candidate == 'b':
        # Sweeping cross section with tilted plates and short, fractured lips.
        spine = smooth_curve(x, (1.40, 1.14, .99, .53, .39, .24, -.23, -.44))
        spread = smooth_curve(x, (.74, .67, .60, .67, .53, .59, .52, .63))
        levels = (-1.30, -1.10, -.91, -.66, -.53, -.44, -.27, -.09, .09, .27, .43, .54, .81, 1.05, 1.42)
        seams = {3: .8, 6: 1.5, 9: 2.2, 12: 1.0}
    else:
        # A back ridge exits high on the right. In front, shelves open out across
        # the shoulder, then pinch around a steeper elbow above the lower edge.
        spine = smooth_curve(x, (1.58, 1.47, 1.24, .92, .62, .43, .36, .24, -.26))
        spread = smooth_curve(x, (.66, .59, .59, .53, .68, .77, .59, .57, .91))
        levels = (-1.45, -1.18, -.965, -.81, -.68, -.48, -.25, .01, .115, .29, .55, .715, .84, 1.12, 1.48)
        seams = {2: .7, 5: 1.55, 7: 2.9, 9: .75, 11: 1.85, 13: 2.55}

    field = (y - spine) / spread
    field += .045 * np.sin(12 * x + 4 * y) + .03 * np.sin(19 * x - 11 * y)
    layer = np.clip(np.searchsorted(levels, field) - 1, 0, len(levels) - 2)
    bands = np.array(levels, dtype=np.float32)
    position = np.clip((field - bands[layer]) / (bands[layer + 1] - bands[layer]), 0, 1)
    # Continuous depth, with irregular shelf heights and finite-width bevels.
    steps = .82 + .23 * np.sin(np.arange(len(levels)) * 2.08)
    shoulder = .17 + .08 * np.sin(layer * 1.87 + x * 6)
    rise = smoothstep(.015, shoulder, position)
    face = (np.cumsum(steps)[layer] + steps[layer + 1] * rise) * 5.3
    face += 1.3 * np.sin(y * 6 - x * 7) + .15 * np.sin(y * 140 + x * 210)
    dy, dx = np.gradient(face)
    nx, ny = -dx, -dy
    unit = np.sqrt(1 + nx * nx + ny * ny)
    diffuse = np.clip((.53 - .35 * nx + .77 * ny) / unit, 0, 1)
    ridge = np.clip((.63 + .29 * nx + .72 * ny) / unit, 0, 1)
    # A short horizon trace along the key light darkens recesses behind a shelf.
    horizon = np.zeros_like(x)
    for distance in (2, 5, 10, 18):
        shifted = np.pad(face, ((0, distance), (distance, 0)), mode='edge')
        raised = shifted[distance:distance + HEIGHT, :WIDTH]
        horizon = np.maximum(horizon, (raised - face) / (distance * 1.42))
    shadow = 1 - .49 * smoothstep(.05, .67, horizon)
    rng = np.random.default_rng(608)
    grain = rng.normal(0, 1.65, x.shape)
    tight_lip = np.exp(-((position - shoulder * .81) / .057) ** 2)
    occlusion = np.exp(-((position - .018) / .061) ** 2)
    broad_band = .80 + .20 * np.sin(layer * 2.15 + x * 5)
    if candidate == 'c':
        # Raking light catches the exposed ledges around the inner shoulder.
        # On the rock faces below, exposure falls off quickly into the cut.
        key_pool = np.exp(-((x - .69) / .25)**2 - ((y - .43) / .53)**2)
        shelf_top = smoothstep(.025, shoulder * .70, position) * (1 - smoothstep(shoulder, .57, position))
        shelf_top *= .64 + .36 * np.sin(layer * 1.3 + x * 2)**2
    else:
        key_pool = shelf_top = 0
    mineral = 1.7 * np.sin(field * 410 + 7 * np.sin(x * 26 + y * 10))
    shade = (8 + diffuse * 25 + ridge**5 * 46 * broad_band
             + 37 * tight_lip - 11 * occlusion + grain + mineral) * shadow
    shade += key_pool * (57 * shelf_top + 26 * tight_lip)
    shade *= .70 + .31 * smoothstep(.29, .85, x)
    stone = shade[..., None] * np.array((.94, .97, 1.02))

    slope = np.maximum(np.hypot(*np.gradient(field)), .0001)
    seam_distance = np.abs(position - shoulder * .76) * (bands[layer + 1] - bands[layer]) / slope
    widths = np.array([seams.get(index, 0) for index in range(len(levels))])[layer]
    width = widths * (.75 + .25 * smoothstep(.54, .94, x))
    inlay = (widths > 0) * np.clip(width + .48 - seam_distance, 0, 1)
    intensity = (.57 + .43 * smoothstep(.40, .88, x)) * (.86 + .14 * shadow)
    copper = intensity[..., None] * np.array((246, 102, 14))
    material = stone + (copper - stone) * inlay[..., None]
    fade = smoothstep(.22, .62, x + .14 * (y - .5))
    fade *= smoothstep(-1.5, -1.13, field) * (1 - smoothstep(1.05, 1.48, field))
    background = np.array((10, 12, 14))
    return Image.fromarray(np.uint8(np.clip(background + (material - background) * fade[..., None], 0, 255)))

def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('output', type=Path)
    parser.add_argument('--candidate', choices=('a', 'b', 'c'), default='c')
    args = parser.parse_args()
    image = refined_terrain() if args.candidate == 'a' else sculpted_terrain(args.candidate)
    image.save(args.output, 'WEBP', quality=85, method=6)


if __name__ == '__main__':
    main()
