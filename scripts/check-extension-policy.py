#!/usr/bin/env python3
"""Enforce reviewed manifest declarations and explicit distribution differences."""

import argparse
import hashlib
import importlib.util
import json
from pathlib import Path
import subprocess
import re
import tempfile
import sys

from extension_build import BROWSERS, REPO, assemble, materialize, source_files
FIXTURES = REPO / 'tests' / 'fixtures'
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
        'declarative_net_request': (data.get('declarative_net_request'), policy['declarativeNetRequest']),
        'commands': (data.get('commands'), policy['commands'][browser]),
        'sidebar_action': (data.get('sidebar_action'), policy['sidebarAction'] if browser == 'firefox' else None),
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


def check_load_order(directory, browser, policy):
    errors = []
    for page, expected in policy['pageScripts'].items():
        html = RESOURCES.HtmlResources()
        html.feed((directory / page).read_text(encoding='utf-8'))
        scripts = [url for label, url, _ in html.references if label.endswith('script.src')]
        if scripts != expected:
            errors.append(f'{page}: script loading order differs from reviewed policy')
    if browser == 'chrome':
        worker = (directory / 'background.js').read_text(encoding='utf-8')
        imports = [RESOURCES.JS_LITERAL.findall(call[1]) for call in RESOURCES.JS_IMPORT_SCRIPTS.finditer(worker)]
        if imports != [policy['background']['firefox']['scripts'][:-1]]:
            errors.append('background.js: worker import order differs from reviewed policy')
    access = (directory / 'permissions.js').read_text(encoding='utf-8')
    match = re.search(r'\bconst contentFiles = Object\.freeze\(\[([^\]]*)\]\)', access)
    content = RESOURCES.JS_LITERAL.findall(match[1]) if match else []
    if content != policy['dynamicContentFiles']:
        errors.append('permissions.js: dynamic script loading order differs from reviewed policy')
    errors.extend(f'permissions.js: missing dynamic script {name}' for name in content
                  if not (directory / name).is_file())
    return errors


def manifests(root, browsers=BROWSERS):
    policy = read_json(FIXTURES / 'extension-policy.json')
    errors = []
    for browser in browsers:
        directory = root / browser
        data = read_json(directory / 'manifest.json')
        errors.extend(f'{browser}: {error}' for error in check_manifest(browser, data, policy))
        errors.extend(f'{browser}/{error}' for error in check_load_order(directory, browser, policy))
        distribution = RESOURCES.Distribution(root, browser)
        distribution.scan()
        errors.extend(sorted(distribution.errors))
    return errors


def inventories(root):
    return {browser: {p.relative_to(root / browser).as_posix() for p in (root / browser).rglob('*')
                      if p.is_file() or p.is_symlink()} for browser in BROWSERS}


def parity(root):
    exceptions = read_json(FIXTURES / 'distribution-differences.json')
    files = inventories(root)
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
    parser.add_argument('--root', type=Path, help='verify an existing generated pair')
    parser.add_argument('--tracked', action='store_true', help='require the source inventory to match the Git index')
    parser.add_argument('--browser', choices=BROWSERS, action='append', help='select manifest targets')
    args = parser.parse_args()
    try:
        if args.browser and args.check == 'parity':
            parser.error('parity requires both browsers')
        browsers = tuple(args.browser or BROWSERS)
        if args.root is not None:
            if args.tracked:
                parser.error('--tracked applies to source assembly without --root')
            errors = manifests(args.root, browsers) if args.check == 'manifests' else parity(args.root)
        else:
            with tempfile.TemporaryDirectory(prefix='wg-policy-') as directory:
                root = Path(directory)
                materialize(root, assemble(source_files(REPO, tracked=args.tracked), browsers))
                errors = manifests(root, browsers) if args.check == 'manifests' else parity(root)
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
