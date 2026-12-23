"""Bake the Focus terrain as WebP. Run offline with NumPy and Pillow."""
import argparse
from pathlib import Path

import numpy as np
from PIL import Image

WIDTH, HEIGHT = 1440, 544


def smoothstep(low, high, value):
    parameter = np.clip((value - low) / (high - low), 0, 1)
    return parameter * parameter * (3 - 2 * parameter)


def terrain():
    y, x = np.mgrid[0:HEIGHT, 0:WIDTH].astype(np.float32)
    x /= WIDTH
    y /= HEIGHT
    # Warped contour field. The rise swings through the panel from bottom left
    # to top right, pinching and opening around two high shoulders.
    field = (y + 1.08 * x + .13 * np.sin(7.5 * x - 1.9 * y)
             + .065 * np.sin(14 * x + 5 * y)
             + .115 * np.exp(-((x - .77) / .23) ** 2 - ((y - .43) / .45) ** 2))
    contour = field * 10.6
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
    value = (10 + 37 * light + 45 * gloss + 24 * shelf - 13 * seam + grain) * light_pool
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


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('output', type=Path)
    args = parser.parse_args()
    terrain().save(args.output, 'WEBP', quality=88, method=6)


if __name__ == '__main__':
    main()
