#!/usr/bin/env python3
"""Build and verify unpublished ZIPs from a committed extension revision."""

import argparse
import hashlib
import json
from pathlib import Path, PurePosixPath, PureWindowsPath
import re
import stat
import subprocess
import sys
import tempfile
import zipfile


REPO = Path(__file__).resolve().parent.parent
BROWSERS = ('chrome', 'firefox')
ASSET_TYPES = {'.css', '.html', '.js', '.json', '.png'}
CREDENTIAL = re.compile(
    rb'-----BEGIN [A-Z ]*PRIVATE KEY-----|\b(?:github_pat_|gh[pousr]_|sk-(?:proj-|ant-)|xox[baprs]-)'
    rb'[a-zA-Z0-9_-]{12,}|\b(?:AKIA|ASIA)[A-Z0-9]{16}\b|https?://[^\s/:]+:[^\s/@]+@'
)


def git(*args):
    return subprocess.check_output(['git', '-C', str(REPO), *args])


def tracked_files(tree):
    files = {}
    for entry in git('ls-tree', '-rz', tree).split(b'\0'):
        if not entry:
            continue
        metadata, name = entry.decode().split('\t', 1)
        mode, kind, oid = metadata.split()
        path = PurePosixPath(name)
        if (kind != 'blob' or mode not in {'100644', '100755'}
                or any(part.startswith('.') for part in path.parts)
                or (name != 'LICENSE' and path.suffix not in ASSET_TYPES)):
            raise ValueError(f'unexpected tracked distribution asset {name!r}')
        files[name] = git('cat-file', 'blob', oid)
    return files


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
            content = package.read(member)
            if content != expected[name]:
                raise ValueError(f'committed bytes differ for {name!r}')
            if PurePosixPath(name).suffix != '.png' and CREDENTIAL.search(content):
                raise ValueError(f'potential literal credential in {name!r}')
            target = destination / name
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_bytes(content)
            files.add(name)

        if missing := expected.keys() - files:
            raise ValueError(f'ZIP missing tracked files {sorted(missing)}')
        if package.testzip():
            raise ValueError('ZIP failed its CRC check')
        manifest = json.loads(expected['manifest.json'])
        if manifest.get('manifest_version') != 3:
            raise ValueError('ZIP requires a Manifest V3 manifest at its root')
        print(f'{archive.name}: {len(files)} committed files, {directory_count} directory entries, version {manifest["version"]}')
        print(f'SHA256 {hashlib.sha256(archive.read_bytes()).hexdigest()}  {archive.name}')
        for name in sorted(files):
            print(f'  {name}')


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--revision', default='HEAD')
    parser.add_argument('--output', required=True, type=Path)
    args = parser.parse_args()
    target = args.output.resolve()
    if target.is_relative_to(REPO):
        parser.error('--output must be outside the checkout')
    target.mkdir(parents=True, exist_ok=True)
    revision = git('rev-parse', '--verify', '--end-of-options', f'{args.revision}^{{commit}}').decode().strip()
    timestamp = git('show', '-s', '--format=%cI', revision).decode().strip()
    print(f'Git revision {revision}', flush=True)
    try:
        with tempfile.TemporaryDirectory(dir=target) as extracted:
            for browser in BROWSERS:
                tree = f'{revision}:{browser}'
                name = target / f'webgrenade-{browser}-development.zip'
                with name.open('xb') as output:
                    subprocess.run(['git', '-C', str(REPO), 'archive', '--format=zip',
                                    f'--mtime={timestamp}', tree], stdout=output, check=True)
                verify(name, tracked_files(tree), Path(extracted) / browser)
            print('Checking extracted resources', flush=True)
            subprocess.run([sys.executable, str(REPO / 'scripts/check-extension-resources.py'),
                            '--root', extracted], check=True)
    except (OSError, KeyError, ValueError, subprocess.SubprocessError, zipfile.BadZipFile) as error:
        print(f'Package verification failed: {error}', file=sys.stderr)
        return 1
    return 0


if __name__ == '__main__':
    sys.exit(main())
