#!/usr/bin/env python3
"""Check the rendered Settings heading and permission label independently of DOM visibility."""
import argparse
from io import BytesIO
import json
import math
import sys

from PIL import Image


def check_pixels(png, geometry, expected=('heading', 'permission')):
    image = Image.open(BytesIO(png)).convert('L')
    width, height = geometry['viewport']
    scale_x, scale_y = image.width / width, image.height / height
    results = {}
    for name, (left, top, right, bottom) in geometry['textBoxes'].items():
        box = (math.ceil(left * scale_x), math.ceil(top * scale_y),
               math.floor(right * scale_x), math.floor(bottom * scale_y))
        crop = image.crop(box)
        histogram = crop.histogram()
        count = crop.width * crop.height
        low = next((value for value, frequency in enumerate(histogram) if frequency), None)
        if low is None:
            raise ValueError(f'Empty screenshot crop: {name}')
        dark = sum(histogram[:low + 32])
        light = sum(histogram[low + 48:])
        results[name] = dict(dark=dark, light=light, pixels=count)
        # Each tightly cropped text region needs a background and a distinct ink population.
        # A flat fill (including a light scrollbar) and a lone stray pixel both fail.
        if dark < count * .20 or light < max(8, count * .035):
            raise ValueError(f'Unpainted screenshot {name}: {results[name]}')
    if set(results) != set(expected):
        raise ValueError('Screenshot requires both independent text regions')
    return results


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('geometry', help='JSON viewport and text boxes')
    parser.add_argument('--route', action='store_true', help='Check route heading and content crops')
    args = parser.parse_args()
    try:
        expected = ('heading', 'content') if args.route else ('heading', 'permission')
        print(json.dumps(check_pixels(sys.stdin.buffer.read(), json.loads(args.geometry), expected)))
    except ValueError as error:
        parser.exit(1, f'{error}\n')


if __name__ == '__main__':
    main()
