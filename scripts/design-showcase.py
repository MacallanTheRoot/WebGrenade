#!/usr/bin/env python3
"""Export WebGrenade's design showcase or serve it on loopback."""

import argparse
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
import shutil
import tempfile


ROOT = Path(__file__).resolve().parent.parent
SOURCE = ROOT / 'src/shared'
FRAGMENTS = ROOT / 'src/fragments/style'
SHOWCASE = ROOT / 'design/showcase'
STYLES = ('tokens.css', 'typography.css', 'components.css', 'focus-visuals.css')


def export(destination):
    destination.mkdir(parents=True, exist_ok=True)
    if any(destination.iterdir()):
        raise ValueError('design showcase export requires an empty directory')
    markup = (SHOWCASE / 'index.html').read_text(encoding='utf-8')
    sprite = (SOURCE / 'assets/icons/line.svg').read_text(encoding='utf-8')
    sprite = sprite.replace('<svg ', '<svg data-icon-library aria-hidden="true" hidden ', 1)
    (destination / 'index.html').write_text(markup.replace('<!-- Local SVG symbols -->', sprite), encoding='utf-8')
    (destination / 'obsidian.css').write_bytes(b''.join((FRAGMENTS / name).read_bytes() for name in STYLES))
    shutil.copytree(SOURCE / 'assets', destination / 'assets')
    for path in [SOURCE / 'design-primitives.js', SOURCE / 'icons/icon-16.png', *SHOWCASE.glob('showcase.*')]:
        shutil.copyfile(path, destination / path.name)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--export', type=Path)
    parser.add_argument('--port', type=int, default=4178)
    args = parser.parse_args()
    if args.export:
        export(args.export)
        print(f'Open {args.export / "index.html"}')
        return
    with tempfile.TemporaryDirectory(prefix='wg-design-') as workspace:
        export(Path(workspace))
        handler = partial(SimpleHTTPRequestHandler, directory=workspace)
        with ThreadingHTTPServer(('127.0.0.1', args.port), handler) as server:
            print(f'Obsidian V4 showcase at http://127.0.0.1:{server.server_port}/', flush=True)
            try:
                server.serve_forever()
            except KeyboardInterrupt:
                pass


if __name__ == '__main__':
    main()
