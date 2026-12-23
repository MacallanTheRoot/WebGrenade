#!/usr/bin/env python3
"""Build a loopback-only dashboard preview from a generated Chromium development ZIP."""
import argparse
from hashlib import sha256
import json
from pathlib import Path
import re
from zipfile import ZIP_DEFLATED, ZipFile, ZipInfo


ROOT = Path(__file__).resolve().parents[1]
PREVIEW = ROOT / 'design/dashboard-preview'
CSP = ("<meta http-equiv=\"Content-Security-Policy\" content=\"default-src 'none'; "
       "script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; "
       "font-src 'self'; connect-src 'none'; base-uri 'none'; form-action 'none'\">")


def make_preview(package, output):
    with ZipFile(package) as source:
        manifest = json.loads(source.read('manifest.json'))
        html = source.read('popup.html').decode()
        scripts = re.findall(r'<script src="([^"]+)"', html)
        assets = [name for name in source.namelist() if name.startswith('assets/')]
        files = {name: source.read(name) for name in ['LICENSE', 'style.css', 'icons/icon-16.png', *scripts, *assets]}
    adapter = (PREVIEW / 'adapter.js').read_text().replace('__WG_VERSION__', manifest['version'])
    files.update({
        'README.md': (PREVIEW / 'README.md').read_bytes(),
        'preview-adapter.js': adapter.encode(),
        'index.html': b'<!doctype html><html lang="en"><meta charset="utf-8">'
                      b'<title>WebGrenade dashboard preview</title><link rel="icon" href="icons/icon-16.png">'
                      b'<meta http-equiv="refresh" content="0; url=popup.html?view=full">'
                      b'<a href="popup.html?view=full">Open the WebGrenade dashboard preview</a></html>',
        'popup.html': html.replace('<meta charset="UTF-8">', '<meta charset="UTF-8">\n  ' + CSP + '\n  <link rel="icon" href="icons/icon-16.png">', 1).replace(
            '<script src="dashboard-routes.js"></script>',
            '<script src="preview-adapter.js"></script>\n  <script src="dashboard-routes.js"></script>', 1).encode(),
    })
    files['SHA256SUMS'] = ''.join(
        f'{sha256(data).hexdigest()}  {name}\n' for name, data in sorted(files.items())
    ).encode()
    output.parent.mkdir(parents=True, exist_ok=True)
    with ZipFile(output, 'w') as archive:
        for name, data in sorted(files.items()):
            record = ZipInfo(name, (1980, 1, 1, 0, 0, 0))
            record.external_attr = 0o100644 << 16
            archive.writestr(record, data, compress_type=ZIP_DEFLATED)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('package', type=Path)
    parser.add_argument('output', type=Path)
    args = parser.parse_args()
    make_preview(args.package, args.output)


if __name__ == '__main__':
    main()
