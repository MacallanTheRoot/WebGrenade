#!/usr/bin/env python3
"""Enforce reviewed manifest declarations and explicit distribution differences."""

import argparse
import hashlib
import importlib.util
import json
from pathlib import Path
import subprocess
import sys

REPO = Path(__file__).resolve().parent.parent
FIXTURES = REPO / 'tests' / 'fixtures'
BROWSERS = ('chrome', 'firefox')
SPEC = importlib.util.spec_from_file_location('extension_resources', Path(__file__).with_name('check-extension-resources.py'))
RESOURCES = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(RESOURCES)


def read_json(path):
    return json.loads(path.read_text(encoding='utf-8'), object_pairs_hook=RESOURCES.unique_object)


def same_list(value, expected):
    return isinstance(value, list) and all(isinstance(item, str) for item in value) and sorted(value) == sorted(expected)


def check_manifest(browser, data, policy):
    optional = data.get('optional_permissions', [])
    if not isinstance(optional, list) or not all(isinstance(item, str) for item in optional):
        return ['optional_permissions must be a list of strings']
    if browser == 'firefox':
        hosts = [item for item in optional if '://' in item or item == '<all_urls>']
        optional = [item for item in optional if item not in hosts]
        if 'optional_host_permissions' in data:
            return ['Firefox must declare optional hosts in optional_permissions']
    else:
        hosts = data.get('optional_host_permissions', [])

    lists = {
        'permissions': (data.get('permissions'), policy['requiredPermissions']),
        'optional API permissions': (optional, policy['optionalPermissions']),
        'host_permissions': (data.get('host_permissions', []), policy['requiredHosts']),
        'optional host permissions': (hosts, policy['optionalHosts']),
    }
    declarations = {
        'manifest_version': (data.get('manifest_version'), policy['manifestVersion']),
        'version': (data.get('version'), policy['version']),
        'content_scripts': (data.get('content_scripts', []), policy['contentScripts']),
        'content_security_policy': (data.get('content_security_policy'), policy['csp']),
        'web_accessible_resources': (data.get('web_accessible_resources'), policy['webAccessibleResources']),
        'background': (data.get('background'), policy['background'][browser]),
        'browser_specific_settings': (
            data.get('browser_specific_settings'), policy['firefoxSettings'] if browser == 'firefox' else None
        ),
    }
    errors = [f'{key} differs from reviewed policy' for key, (value, expected) in lists.items()
              if not same_list(value, expected)]
    errors.extend(f'{key} differs from reviewed policy' for key, (value, expected) in declarations.items()
                  if value != expected)
    # Review new manifest surfaces before allowing them in a distribution.
    allowed = {'name', 'description', 'author', 'action', 'options_ui', 'icons', 'optional_permissions',
               'host_permissions', 'permissions'} | declarations.keys()
    if browser == 'chrome':
        allowed.add('optional_host_permissions')
    errors.extend(f'unreviewed manifest key {key}' for key in sorted(data.keys() - allowed))
    return errors


def manifests(root):
    policy = read_json(FIXTURES / 'extension-policy.json')
    errors = []
    for browser in BROWSERS:
        data = read_json(root / browser / 'manifest.json')
        errors.extend(f'{browser}: {error}' for error in check_manifest(browser, data, policy))
        distribution = RESOURCES.Distribution(root, browser, None)
        distribution.scan()
        errors.extend(sorted(distribution.errors))
    return errors


def inventories(root, tracked):
    if tracked:
        paths = subprocess.check_output(['git', '-C', str(root), 'ls-files', '-z', '--', *BROWSERS])
        names = [entry.decode().split('/', 1) for entry in paths.split(b'\0') if entry]
        return {browser: {name for folder, name in names if browser == folder} for browser in BROWSERS}
    return {browser: {p.relative_to(root / browser).as_posix() for p in (root / browser).rglob('*')
                      if p.is_file() or p.is_symlink()} for browser in BROWSERS}


def parity(root, tracked=False):
    exceptions = read_json(FIXTURES / 'distribution-differences.json')
    files = inventories(root, tracked)
    errors, identical = [], 0
    for name in sorted(set.union(*files.values())):
        paths = {browser: root / browser / name for browser in BROWSERS}
        if any(name not in files[browser] or not path.is_file() or path.is_symlink()
               for browser, path in paths.items()):
            errors.append(f'{name}: missing counterpart, non-file or symlink')
            continue
        if name == 'manifest.json':
            continue  # Validated by the browser-specific manifest policy.
        content = {browser: path.read_bytes() for browser, path in paths.items()}
        if name in exceptions:
            for browser, data in content.items():
                if hashlib.sha256(data).hexdigest() != exceptions[name][browser]:
                    errors.append(f'{browser}/{name}: reviewed difference changed')
        elif content['chrome'] != content['firefox']:
            errors.append(f'{name}: unexpected distribution divergence')
        else:
            identical += 1
    for missing in sorted(exceptions.keys() - set.union(*files.values())):
        errors.append(f'{missing}: stale distribution exception')
    if not errors:
        print(f'{identical} identical files, {len(exceptions)} reviewed differences, 1 browser-specific manifest pair')
    return errors


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('check', choices=('manifests', 'parity'))
    parser.add_argument('--root', type=Path, default=REPO)
    parser.add_argument('--tracked', action='store_true', help='use tracked parity inventory')
    args = parser.parse_args()
    try:
        errors = manifests(args.root) if args.check == 'manifests' else parity(args.root, args.tracked)
    except (OSError, ValueError, TypeError, AttributeError, KeyError, subprocess.SubprocessError) as error:
        print(f'{args.check}: {error}', file=sys.stderr)
        return 1
    for error in errors:
        print(error, file=sys.stderr)
    if not errors:
        print(f'{args.check}: PASS')
    return int(bool(errors))


if __name__ == '__main__':
    sys.exit(main())
