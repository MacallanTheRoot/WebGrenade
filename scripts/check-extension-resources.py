#!/usr/bin/env python3
"""Check static resources in the unpacked Chromium and Firefox distributions."""

import argparse
from collections import Counter
from html.parser import HTMLParser
import json
from pathlib import Path
import re
import struct
import subprocess
import tempfile
import sys
from urllib.parse import unquote, urlsplit


from extension_build import BROWSERS, REPO, assemble, materialize, source_files
CSS_URL = re.compile(r'''url\(\s*["']?([^\s"')]+)''', re.I)
JS_IMPORT_SCRIPTS = re.compile(r'''\bimportScripts\(\s*((?:['"][^'"\n]+['"]\s*,?\s*)+)\)''')
JS_LITERAL = re.compile(r'''['"]([^'"\n]+)['"]''')
JS_PATHS = (
    re.compile(r'''\bruntime\.getURL\(\s*['"]([^'"]+)'''),
    re.compile(r'''\b(?:url|iconUrl)\s*:\s*['"]([^'"]+\.(?:html|png))['"]'''),
    re.compile(r'''\bimport\(\s*['"]([^'"]+)'''),
    re.compile(r'''\b(?:from|import)\s+['"](\.{1,2}/[^'"]+)['"]'''),
    re.compile(r'''\.src\s*=\s*['"]([^'"]+\.js)['"]'''),
    re.compile(r'''\blocation\.(?:assign|replace)\(\s*['"]([^'"]+)'''),
)


def unique_object(pairs):
    result = {}
    for key, value in pairs:
        if key in result:
            raise ValueError(f'duplicate manifest key {key!r}')
        result[key] = value
    return result


class HtmlResources(HTMLParser):
    def __init__(self):
        super().__init__()
        self.references = []
        self.ids = []
        self.panels = []
        self.buttons = []

    def handle_starttag(self, tag, attrs):
        attrs = dict(attrs)
        for name in ('src', 'href', 'poster'):
            if attrs.get(name):
                executable = tag == 'script' or (tag == 'link' and attrs.get('rel') == 'modulepreload')
                self.references.append((f'line {self.getpos()[0]} {tag}.{name}', attrs[name], executable))
        if attrs.get('id'):
            self.ids.append(attrs['id'])
        route = attrs.get('data-module')
        classes = (attrs.get('class') or '').split()
        if 'module-content' in classes and route:
            self.panels.append(route)
        if 'sidebar-btn' in classes and route:
            self.buttons.append(route)


class Distribution:
    def __init__(self, root, browser):
        self.browser = browser
        self.root = root / browser
        self.errors = set()
        self.version = None

    def error(self, source, message):
        self.errors.add(f'{self.browser}/{source}: {message}')

    def resolve(self, source, value, base=Path(), glob=False, required=False):
        url = urlsplit(value)
        if url.scheme or url.netloc or not url.path:
            if required:
                self.error(source, 'must point to a package file')
            return None
        path = unquote(url.path)
        if source.startswith('manifest.json') and ('\\' in path or '..' in path.split('/')):
            self.error(source, 'unsafe manifest resource path')
            return None
        local = Path(path.lstrip('/')) if path.startswith('/') else base / path
        if glob and any(char in path for char in '*?['):
            matches = [item.resolve() for item in self.root.glob(str(local)) if item.is_file()]
        else:
            matches = [(self.root / local).resolve()]
        files = [item for item in matches if item.is_relative_to(self.root) and item.is_file()]
        if not files:
            self.error(source, f'missing local resource {value!r} (check filename and case)')
            return None
        return files[0]

    def manifest(self):
        try:
            data = json.loads((self.root / 'manifest.json').read_text(encoding='utf-8'), object_pairs_hook=unique_object)
            self.version = data['version']
            if not re.fullmatch(r'(?:0|[1-9]\d*)(?:\.(?:0|[1-9]\d*)){0,3}', self.version) or (
                not any(map(int, self.version.split('.'))) or max(map(int, self.version.split('.'))) > 65535
            ):
                self.error('manifest.json', 'invalid extension version')
            if data.get('manifest_version') != 3:
                self.error('manifest.json', 'expected Manifest V3')
            action = data.get('action', {})
            background = data.get('background', {})
            required = {'action.default_popup': action.get('default_popup'),
                        'options_ui.page': data.get('options_ui', {}).get('page')}
            if self.browser == 'chrome':
                required['background.service_worker'] = background.get('service_worker')
                if ('scripts' in background or 'persistent' in background or
                    'browser_specific_settings' in data or 'applications' in data):
                    self.error('manifest.json', 'Firefox-specific settings in Chromium package')
            else:
                if not background.get('scripts') or 'service_worker' in background or 'offscreen' in data.get('permissions', []):
                    self.error('manifest.json', 'Firefox requires background scripts and no Chromium offscreen permission')
                for script in background.get('scripts', []):
                    self.resolve('manifest.json background.scripts', script, required=True)
            for key, value in required.items():
                self.resolve(f'manifest.json {key}', value or '', required=True)
            for key, icons in [('icons', data.get('icons', {})), ('action.default_icon', action.get('default_icon', {}))]:
                for size in {'16', '48', '128'} - icons.keys():
                    self.error('manifest.json', f'{key}.{size} is required')
                for size, name in icons.items():
                    path = self.resolve(f'manifest.json {key}.{size}', name, required=True)
                    if path and path.suffix.lower() == '.png':
                        with path.open('rb') as icon:
                            header = icon.read(24)
                        if len(header) != 24 or header[:8] != b'\x89PNG\r\n\x1a\n' or header[12:16] != b'IHDR':
                            self.error(name, 'invalid PNG header')
                        elif (dimensions := struct.unpack('>II', header[16:24])) != (int(size), int(size)):
                            self.error(name, f'{key} declares {size}×{size}; PNG is {dimensions[0]}×{dimensions[1]}')
            for entry in data.get('content_scripts', []):
                for kind in ('js', 'css'):
                    for name in entry.get(kind, []):
                        self.resolve(f'manifest.json content_scripts.{kind}', name, required=True)
            for entry in data.get('declarative_net_request', {}).get('rule_resources', []):
                self.resolve('manifest.json declarative_net_request', entry['path'], required=True)
            for entry in data.get('web_accessible_resources', []):
                for name in entry.get('resources', []):
                    self.resolve('manifest.json web_accessible_resources', name, glob=True, required=True)
        except (KeyError, AttributeError, TypeError, ValueError, OSError) as error:
            self.error('manifest.json', f'{type(error).__name__}: {error}')

    def scan(self):
        self.manifest()
        for path in sorted(self.root.rglob('*')):
            if path.suffix not in ('.html', '.css', '.js') or not path.is_file():
                continue
            name = path.relative_to(self.root)
            text = path.read_text(encoding='utf-8')
            if path.suffix == '.html':
                html = HtmlResources()
                html.feed(text)
                for label, value, executable in html.references:
                    self.resolve(f'{name}:{label}', value, name.parent, required=executable)
                for values, kind in ((html.ids, 'HTML id'), (html.panels, 'module panel')):
                    for value, count in Counter(values).items():
                        if count > 1:
                            self.error(name, f'duplicate {kind} {value!r}')
                for route in set(html.buttons) - set(html.panels):
                    self.error(name, f'sidebar route {route!r} has no panel')
            elif path.suffix == '.css':
                for match in CSS_URL.finditer(re.sub(r'/\*.*?\*/', '', text, flags=re.S)):
                    self.resolve(f'{name} url()', match[1], name.parent)
            else:
                for call in JS_IMPORT_SCRIPTS.finditer(text):
                    line = text.count('\n', 0, call.start()) + 1
                    for script in JS_LITERAL.findall(call[1]):
                        self.resolve(f'{name}:{line} importScripts()', script, name.parent, required=True)
                for index, pattern in enumerate(JS_PATHS):
                    for match in pattern.finditer(text):
                        line = text.count('\n', 0, match.start()) + 1
                        self.resolve(f'{name}:{line}', match[1], name.parent if index >= 2 else Path(),
                                     required=index in (0, 2, 3, 4))
                for fn, count in Counter(re.findall(r'^(?:async )?function ([\w$]+)\s*\(', text, re.M)).items():
                    if count > 1:
                        self.error(name, f'duplicate top-level function {fn}')


def scan(root):
    distributions = [Distribution(root, browser) for browser in BROWSERS]
    for item in distributions:
        item.scan()
        if item.errors:
            print('\n'.join(sorted(item.errors)))
        print(f'{item.browser}: {item.version or "unknown"}, {len(item.errors)} error(s)')
    same_version = distributions[0].version == distributions[1].version
    if not same_version:
        print('chrome and firefox versions differ')
    return int(not same_version or any(item.errors for item in distributions))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--root', type=Path, help='verify an existing generated pair')
    parser.add_argument('--tracked', action='store_true', help='require the source inventory to match the Git index')
    args = parser.parse_args()
    if args.root and args.tracked:
        parser.error('--tracked applies to source assembly without --root')
    try:
        if args.root:
            return scan(args.root.resolve())
        with tempfile.TemporaryDirectory(prefix='wg-resources-') as directory:
            root = Path(directory)
            materialize(root, assemble(source_files(REPO, tracked=args.tracked)))
            return scan(root)
    except (OSError, ValueError, KeyError, TypeError, AttributeError, subprocess.SubprocessError) as error:
        print(f'resources: {error}', file=sys.stderr)
        return 1


if __name__ == '__main__':
    sys.exit(main())
