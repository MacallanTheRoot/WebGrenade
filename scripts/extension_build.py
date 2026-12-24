#!/usr/bin/env python3
"""Assemble WebGrenade's unpacked distributions from the reviewed source map."""

import argparse
from contextlib import contextmanager
import json
import os
from pathlib import Path, PurePosixPath, PureWindowsPath
import re
import shutil
import subprocess
import sys
import tempfile


REPO = Path(__file__).resolve().parent.parent
BROWSERS = ('chrome', 'firefox')
MARKER = re.compile(rb'^\s*(?://|<!--)\s*wg:(?:only (chrome|firefox)|end)\s*(?:-->)?\s*$')
MAP = 'build-map.json'
OWNER = '.webgrenade-build'
RUNTIME_MTIME = 315532800  # 1980-01-01 UTC
RUNTIME_TYPES = {'.css', '.html', '.js', '.json', '.png'}
DESIGN_ASSET_TYPES = {
    'artwork': {'.webp'},
    'brand': {'.svg'},
    'fonts': {'.woff2', '.txt'},
    'icons': {'.svg', '.txt'},
}
DEVELOPMENT_NAMES = {'node_modules', 'tests', 'test', 'coverage', 'profiles', 'evidence',
                     'webgrenade-rollout', 'package.json', 'package-lock.json', 'secrets.json',
                     'config.private.json', 'showcase', 'design'}


def unique_object(pairs):
    result = {}
    for key, value in pairs:
        if key in result:
            raise ValueError(f'duplicate mapping key {key!r}')
        result[key] = value
    return result


def validate_path(name):
    if (not isinstance(name, str) or '\\' in name or PureWindowsPath(name).drive
            or any(not re.fullmatch(r'[a-zA-Z0-9][a-zA-Z0-9_.-]*', part)
                   for part in name.split('/'))):
        raise ValueError(f'unsafe path {name!r}')


def runtime_path(name):
    validate_path(name)
    path = PurePosixPath(name)
    design_asset = (len(path.parts) == 3 and path.parts[0] == 'assets'
                    and path.suffix in DESIGN_ASSET_TYPES.get(path.parts[1], set())
                    and (path.suffix != '.txt' or path.name.endswith('-LICENSE.txt')
                         or path.name.endswith('-OFL.txt')))
    if (DEVELOPMENT_NAMES.intersection(part.lower() for part in path.parts)
            or re.search(r'(^test[-.]|[.-](?:test|spec)\.)', path.name, re.I)
            or (name not in ('LICENSE', 'ad-rules-LICENSE.txt') and not design_asset and path.suffix not in RUNTIME_TYPES)):
        raise ValueError(f'unexpected runtime destination {name!r}')


def checked_targets(browsers):
    if not browsers or len(browsers) != len(set(browsers)) or set(browsers) - set(BROWSERS):
        raise ValueError(f'invalid build target {browsers!r}')
    return browsers


def safe_directory(path):
    if path.is_symlink() or getattr(path, 'is_junction', lambda: False)() or not path.is_dir():
        raise ValueError(f'unsafe directory {path}')


def disk_files(directory):
    safe_directory(directory)
    files = {}
    for path in sorted(directory.iterdir()):
        if path.is_symlink() or getattr(path, 'is_junction', lambda: False)():
            raise ValueError(f'unexpected link {path}')
        if path.is_dir():
            files.update({f'{path.name}/{name}': data for name, data in disk_files(path).items()})
        elif path.is_file():
            files[path.name] = path.read_bytes()
        else:
            raise ValueError(f'unexpected filesystem entry {path}')
    return files


def git(root, *args):
    return subprocess.check_output(['git', '-C', str(root), *args])


def source_files(root, *, revision=None, tracked=False):
    if revision is not None:
        files = {}
        for entry in git(root, 'ls-tree', '-rz', f'{revision}:src').split(b'\0'):
            if entry:
                metadata, name = entry.decode().split('\t', 1)
                mode, kind, oid = metadata.split()
                if kind != 'blob' or mode not in {'100644', '100755'}:
                    raise ValueError(f'unexpected tracked source type {name!r}')
                files[name] = git(root, 'cat-file', 'blob', oid)
        return files
    files = disk_files(root / 'src')
    if tracked:
        indexed = set()
        for entry in git(root, 'ls-files', '--stage', '-z', '--', 'src/').split(b'\0'):
            if entry:
                metadata, name = entry.decode().split('\t', 1)
                mode, _, stage = metadata.split()
                if mode not in {'100644', '100755'} or stage != '0':
                    raise ValueError(f'unexpected Git index source type {name!r}')
                indexed.add(name.removeprefix('src/'))
        if files.keys() != indexed:
            raise ValueError(f'source inventory differs from Git index: {sorted(files.keys() ^ indexed)}')
    return files


def source_mapping(sources):
    if MAP not in sources:
        raise ValueError(f'missing source {MAP}')
    config = json.loads(sources[MAP], object_pairs_hook=unique_object)
    if set(config) != {'shared', 'browsers'} or set(config['browsers']) != set(BROWSERS):
        raise ValueError('expected shared entries and exactly two browser maps')
    shared = config['shared']
    if not isinstance(shared, list):
        raise ValueError('shared paths must be a list')
    mappings = {}
    consumed = {MAP}
    for browser in BROWSERS:
        entries = {}

        def add(destination, inputs, *allowed):
            runtime_path(destination)
            if destination in entries:
                raise ValueError(f'{browser}: duplicate destination {destination}')
            if not isinstance(inputs, list) or not inputs:
                raise ValueError(f'{browser}/{destination}: missing source assignment')
            for name in inputs:
                validate_path(name)
                if not name.startswith(allowed):
                    raise ValueError(f'{browser}/{destination}: unauthorized overlay {name}')
                if name not in sources:
                    raise ValueError(f'{browser}/{destination}: missing source {name}')
            if len(inputs) != len(set(inputs)):
                raise ValueError(f'{browser}/{destination}: duplicate source assignment')
            entries[destination] = inputs
            consumed.update(inputs)

        for name in shared:
            runtime_path(name)
            add(name, [f'shared/{name}'], 'shared/')
        for name, inputs in config['browsers'][browser].items():
            add(name, inputs, 'fragments/', 'shared/', f'browsers/{browser}/')
        if missing := {'manifest.json', 'LICENSE', 'vendor/qrcode-generator.js'} - entries.keys():
            raise ValueError(f'{browser}: missing required runtime files {sorted(missing)}')
        # Validate directory collisions, including on case-insensitive filesystems.
        ancestors = {str(parent) for name in entries for parent in PurePosixPath(name).parents if parent.parts}
        if (ancestors.intersection(entries)
                or len(ancestors) + len(entries) != len({name.casefold() for name in ancestors.union(entries)})):
            raise ValueError(f'{browser}: conflicting destination paths')
        mappings[browser] = entries
    if unexpected := sources.keys() - consumed:
        raise ValueError(f'unexpected unmapped sources: {sorted(unexpected)}')
    return mappings


def select_browser(name, data, browser):
    """Keep the blocks marked for this browser and drop the marker lines."""
    if not name.endswith(('.js', '.html')):
        return data
    kept, target = [], None
    for line in data.splitlines(keepends=True):
        if marker := MARKER.match(line):
            opening = marker[1].decode() if marker[1] else None
            if bool(opening) == bool(target):
                raise ValueError(f'{browser}/{name}: unbalanced browser marker')
            target = opening
        elif target in (None, browser):
            kept.append(line)
    if target:
        raise ValueError(f'{browser}/{name}: unbalanced browser marker')
    return b''.join(kept)


def assemble(sources, browsers=BROWSERS):
    mappings = source_mapping(sources)
    output = {}
    for browser in checked_targets(browsers):
        files = {name: select_browser(name, b''.join(sources[part] for part in parts), browser)
                 for name, parts in sorted(mappings[browser].items())}
        if (b'MIT License' not in files['LICENSE']
                or b'MIT license' not in files['vendor/qrcode-generator.js']):
            raise ValueError(f'{browser}: missing license notice')
        output[browser] = files
    return output


def write_runtime_file(path, data):
    path.write_bytes(data)
    path.chmod(0o644)
    os.utime(path, (RUNTIME_MTIME, RUNTIME_MTIME))


def materialize(root, inventory):
    """Write into a caller-owned empty staging directory."""
    for browser, files in inventory.items():
        directory = root / browser
        directory.mkdir(mode=0o755)
        directories = {directory}
        for name, data in files.items():
            path = directory / name
            directories.update(directory / parent for parent in PurePosixPath(name).parents)
            path.parent.mkdir(exist_ok=True, parents=True)
            write_runtime_file(path, data)
        for parent in sorted(directories):
            parent.chmod(0o755)
            os.utime(parent, (RUNTIME_MTIME, RUNTIME_MTIME))


def validate_manifests(root, browsers=BROWSERS):
    command = [sys.executable, '-B', str(REPO / 'scripts/check-extension-policy.py'),
               'manifests', '--root', str(root)]
    for browser in browsers:
        command.extend(('--browser', browser))
    subprocess.run(command, check=True)


def default_output(root):
    if not root.is_absolute() or root.resolve() != root:
        raise ValueError(f'unsafe project root {root}')
    dist = root / 'dist'
    if dist.exists() or dist.is_symlink():
        safe_directory(dist)
    return dist


@contextmanager
def output_lock(dist, *, create):
    if not dist.exists() and not create:
        yield False
        return
    dist.mkdir(exist_ok=True)
    safe_directory(dist)
    lock = dist / '.webgrenade-lock'
    lock.mkdir()
    try:
        marker = dist / OWNER
        if marker.is_symlink() or (marker.exists() and (not marker.is_file() or marker.read_bytes() != b'WebGrenade dist v1\n')):
            raise ValueError(f'invalid generated output marker {marker}')
        if not marker.exists():
            if any((dist / browser).exists() or (dist / browser).is_symlink() for browser in BROWSERS):
                raise ValueError(f'refusing to replace unowned browser directories in {dist}')
            if create:
                with marker.open('xb') as stream:
                    stream.write(b'WebGrenade dist v1\n')
        yield marker.exists()
    finally:
        lock.rmdir()


def check_destinations(dist, browsers):
    for browser in browsers:
        target = dist / browser
        if target.exists() or target.is_symlink():
            safe_directory(target)


def publish(root, inventory):
    dist = default_output(root)
    with output_lock(dist, create=True):
        check_destinations(dist, inventory)
        # Backups are retained if rollback itself is interrupted or fails.
        staging = Path(tempfile.mkdtemp(prefix='.wg-stage-', dir=dist))
        backup = staging / 'previous'
        installed = []
        backed_up = []
        try:
            backup.mkdir()
            materialize(staging, inventory)
            validate_manifests(staging, inventory)
            for browser in inventory:
                target = dist / browser
                if target.exists():
                    target.rename(backup / browser)
                    backed_up.append(browser)
                (staging / browser).rename(target)
                installed.append(browser)
        except BaseException:
            for browser in reversed(installed):
                (dist / browser).rename(staging / browser)
            for browser in reversed(backed_up):
                (backup / browser).rename(dist / browser)
            shutil.rmtree(staging)
            raise
        shutil.rmtree(staging)


def clean(root, browsers):
    dist = default_output(root)
    with output_lock(dist, create=False) as owned:
        if owned:
            check_destinations(dist, browsers)
            for browser in browsers:
                target = dist / browser
                if target.exists():
                    shutil.rmtree(target)


def verify_output(root, inventory):
    dist = default_output(root)
    for browser, expected in inventory.items():
        actual = disk_files(dist / browser)
        changed = {name for name in expected.keys() & actual.keys() if expected[name] != actual[name]}
        if changed or actual.keys() != expected.keys():
            raise ValueError(f'{browser}: generated output differs from sources: '
                             f'{sorted(changed | (actual.keys() ^ expected.keys()))}')
    validate_manifests(dist, inventory)
    if set(inventory) == set(BROWSERS):
        subprocess.run([sys.executable, '-B', str(REPO / 'scripts/check-extension-policy.py'),
                        'parity', '--root', str(dist)], check=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('command', choices=('build', 'clean', 'verify'))
    parser.add_argument('--browser', choices=BROWSERS, action='append')
    args = parser.parse_args()
    try:
        browsers = checked_targets(tuple(args.browser or BROWSERS))
        if args.command == 'clean':
            clean(REPO, browsers)
        else:
            inventory = assemble(source_files(REPO), browsers)
            action = publish if args.command == 'build' else verify_output
            action(REPO, inventory)
    except (OSError, ValueError, KeyError, TypeError, AttributeError, subprocess.SubprocessError) as error:
        print(f'{args.command}: {error}', file=sys.stderr)
        return 1
    print(f'{args.command}: PASS ({", ".join(browsers)})')
    return 0


if __name__ == '__main__':
    sys.exit(main())
