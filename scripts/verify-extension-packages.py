#!/usr/bin/env python3
"""Build and verify unpublished ZIPs from tracked extension sources."""

import argparse
from contextlib import ExitStack
import hashlib
import json
from pathlib import Path, PurePosixPath, PureWindowsPath
import re
import shutil
import os
import stat
import subprocess
import sys
import tempfile
import zipfile


from extension_build import (
    BROWSERS, REPO, assemble, disk_files, git, materialize, source_files, validate_manifests, write_runtime_file,
)


CREDENTIAL = re.compile(
    rb'-----BEGIN [A-Z ]*PRIVATE KEY-----|\b(?:github_pat_|gh[pousr]_|sk-(?:proj-|ant-)|xox[baprs]-)'
    rb'[a-zA-Z0-9_-]{12,}|\b(?:AKIA|ASIA)[A-Z0-9]{16}\b|https?://[^\s/:]+:[^\s/@]+@'
)


def build(archive, files):
    # Explicit metadata and no compression-dependent output.
    with archive.open('xb') as stream:
        with zipfile.ZipFile(stream, 'w', compression=zipfile.ZIP_STORED) as package:
            for name, content in sorted(files.items()):
                member = zipfile.ZipInfo(name, date_time=(1980, 1, 1, 0, 0, 0))
                member.create_system = 3
                member.external_attr = (stat.S_IFREG | 0o644) << 16
                package.writestr(member, content)


def verify(archive, expected, destination):
    directories = {str(parent) for name in expected for parent in PurePosixPath(name).parents if parent.parts}
    with zipfile.ZipFile(archive) as package:
        seen = set()
        files = set()
        directory_count = 0
        for member in package.infolist():
            name = member.filename
            path = name.removesuffix('/')
            if (name in seen or PureWindowsPath(path).drive or '\\' in path
                    or any(part in ('', '.', '..') for part in path.split('/'))):
                raise ValueError(f'duplicate or unsafe ZIP member {name!r}')
            seen.add(name)
            file_type = stat.S_IFMT(member.external_attr >> 16)
            if member.is_dir():
                if path not in directories or file_type not in (0, stat.S_IFDIR):
                    raise ValueError(f'unexpected ZIP directory {name!r}')
                directory_count += 1
                continue

            if name not in expected or file_type not in (0, stat.S_IFREG):
                raise ValueError(f'unexpected ZIP file {name!r}')
            if (member.date_time != (1980, 1, 1, 0, 0, 0) or member.create_system != 3
                    or member.external_attr >> 16 != (stat.S_IFREG | 0o644)
                    or member.compress_type != zipfile.ZIP_STORED):
                raise ValueError(f'unexpected ZIP metadata for {name!r}')
            content = package.read(member)
            if content != expected[name]:
                raise ValueError(f'source bytes differ for {name!r}')
            if PurePosixPath(name).suffix != '.png' and CREDENTIAL.search(content):
                raise ValueError(f'potential literal credential in {name!r}')
            target = destination / name
            target.parent.mkdir(parents=True, exist_ok=True)
            write_runtime_file(target, content)
            files.add(name)

        if missing := expected.keys() - files:
            raise ValueError(f'ZIP missing tracked files {sorted(missing)}')
        if package.namelist() != sorted(expected):
            raise ValueError('unexpected ZIP member ordering or directory entries')
        if package.testzip():
            raise ValueError('ZIP failed its CRC check')
        manifest = json.loads(expected['manifest.json'])
        if manifest.get('manifest_version') != 3:
            raise ValueError('ZIP requires a Manifest V3 manifest at its root')
        print(f'{archive.name}: {len(files)} source-mapped files, {directory_count} directory entries, version {manifest["version"]}')
        print(f'SHA256 {hashlib.sha256(archive.read_bytes()).hexdigest()}  {archive.name}')
        for name in sorted(files):
            print(f'  {name}')


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    selection = parser.add_mutually_exclusive_group()
    selection.add_argument('--revision', help='package a committed shared-source revision (default HEAD)')
    selection.add_argument('--working-tree', action='store_true', help='package the tracked working sources')
    parser.add_argument('--output', type=Path, help='external destination (default: a new temporary directory)')
    parser.add_argument('--reproduce', action='store_true', help='compare against a second independent build')
    parser.add_argument('--extract-to', type=Path, help='keep the verified unpacked roots in a new directory')
    args = parser.parse_args()
    try:
        target = args.output.resolve() if args.output else Path(tempfile.mkdtemp(prefix='wg-dev-packages-'))
        destination = args.extract_to.resolve() if args.extract_to else None
        if any(path == REPO or path.is_relative_to(REPO) for path in (target, destination) if path):
            raise ValueError('package and extraction outputs must be outside the checkout')
        if destination and (destination.exists() or destination.is_symlink()):
            raise ValueError('--extract-to requires a new directory')
        target.mkdir(parents=True, exist_ok=True)

        revision = None if args.working_tree else git(
            REPO, 'rev-parse', '--verify', '--end-of-options', f'{args.revision or "HEAD"}^{{commit}}'
        ).decode().strip()
        print(f'Git revision {revision}' if revision else 'Tracked working source files', flush=True)

        def inventory():
            return assemble(source_files(REPO, revision=revision, tracked=revision is None))

        expected = inventory()
        with ExitStack() as stack:
            scratch = Path(stack.enter_context(tempfile.TemporaryDirectory(prefix='wg-package-stage-', dir=target)))
            unpacked = scratch / 'unpacked'
            unpacked.mkdir()
            materialize(unpacked, expected)
            extracted = scratch / 'extracted'
            extracted.mkdir()
            if args.reproduce:
                duplicate = Path(stack.enter_context(tempfile.TemporaryDirectory(prefix='wg-package-repeat-')))
                materialize(duplicate, inventory())
            archives = []
            for browser in BROWSERS:
                name = scratch / f'webgrenade-{browser}-development.zip'
                build(name, disk_files(unpacked / browser))
                verify(name, expected[browser], extracted / browser)
                if args.reproduce:
                    again = duplicate / name.name
                    build(again, disk_files(duplicate / browser))
                    if name.read_bytes() != again.read_bytes():
                        raise ValueError(f'{browser} independent ZIPs differ')
                    print(f'{browser}: byte-identical ZIPs, matching file lists and authoritative source bytes')
                archives.append(name)
            print('Checking extracted resources and manifest policy', flush=True)
            subprocess.run([sys.executable, '-B', str(REPO / 'scripts/check-extension-resources.py'),
                            '--root', str(extracted)], check=True)
            validate_manifests(extracted)
            published = []
            try:
                for archive in archives:
                    output = target / archive.name
                    os.link(archive, output)  # Same filesystem. Refuse to overwrite an existing file.
                    published.append(output)
                if destination:
                    shutil.copytree(extracted, destination)
            except OSError:
                for output in published:
                    output.unlink()
                raise
            for output in published:
                print(f'Package written to {output}')
    except (OSError, KeyError, ValueError, TypeError, AttributeError, subprocess.SubprocessError, zipfile.BadZipFile) as error:
        print(f'Package verification failed: {error}', file=sys.stderr)
        return 1
    return 0


if __name__ == '__main__':
    sys.exit(main())
