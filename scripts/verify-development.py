#!/usr/bin/env python3
"""Run WebGrenade's local verification jobs with bounded subprocesses."""

import argparse
from contextlib import contextmanager
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import signal
import subprocess
import sys
import tempfile
from time import monotonic


from extension_build import REPO as ROOT, assemble, materialize, source_files
TESTS = ROOT / 'tests'
sys.path.insert(0, str(TESTS / 'helpers'))
from browser_fixtures import DeniedProxy, Fixture, serve


class VerificationError(Exception):
    pass


def python(script, *args):
    return [sys.executable, '-B', script, *args]


def run(command, *, timeout=45, env=None, capture=False, label=None):
    name = label or ' '.join(command[:3])
    start = monotonic()
    print(f'\n== {name} ==', flush=True)
    with subprocess.Popen(command, cwd=ROOT, env=env, start_new_session=True, text=True,
                          stdout=subprocess.PIPE if capture else None,
                          stderr=subprocess.STDOUT if capture else None) as process:
        try:
            output, _ = process.communicate(timeout=timeout)
        except (subprocess.TimeoutExpired, KeyboardInterrupt):
            try:
                os.killpg(process.pid, signal.SIGTERM)
                process.wait(timeout=3)
            except subprocess.TimeoutExpired:
                os.killpg(process.pid, signal.SIGKILL)
                process.wait()
            raise VerificationError(f'{name} interrupted or exceeded {timeout}s') from None
    result = 'PASS' if process.returncode == 0 else 'FAIL'
    print(f'== {name}: {result} ({monotonic() - start:.2f}s, exit {process.returncode}) ==', flush=True)
    if process.returncode:
        if output:
            print(output, end='', file=sys.stderr)
        raise VerificationError(f'{name} exited {process.returncode}')
    return output


def tracked():
    return [Path(os.fsdecode(name)) for name in subprocess.check_output(['git', 'ls-files', '-z'], cwd=ROOT).split(b'\0') if name]


def lint(strict, distribution):
    if not shutil.which('node'):
        raise VerificationError('Node 24 is required')
    extensions = {'.js', '.cjs', '.mjs', '.py', '.json', '.sh'}
    for file in tracked():
        if file.suffix not in extensions:
            continue
        if file.suffix == '.py':
            compile((ROOT / file).read_bytes(), str(file), 'exec')
        elif file.suffix == '.json':
            json.loads((ROOT / file).read_text(encoding='utf-8'))
        else:
            command = ['bash', '-n'] if file.suffix == '.sh' else ['node', '--check']
            subprocess.run([*command, str(file)], cwd=ROOT, check=True, timeout=10)
    print('Tracked JavaScript, Python, JSON and shell syntax: PASS')
    run(['git', 'diff', '--check', 'HEAD'], label='Working tree whitespace')
    run(['git', 'show', '--check', '--format='], label='Committed whitespace')

    web_ext = ROOT / 'node_modules' / '.bin' / 'web-ext'
    if not web_ext.is_file():
        raise VerificationError('web-ext is missing. Run npm ci --ignore-scripts.')
    output = run([str(web_ext), 'lint', '--source-dir', str(distribution / 'firefox'), '--output', 'json'],
                 capture=True, label='Firefox web-ext lint')
    report = json.loads(output)
    expected = {tuple(item) for item in json.loads((TESTS / 'fixtures/firefox-lint-warnings.json').read_text())}
    actual = {(item['code'], item['file'], item['message']) for item in report['warnings']}
    for warning in report['warnings']:
        print(f"Firefox warning {warning['code']} [{warning['file']}]: {warning['message']}")
    print(f"Firefox lint: {report['summary']['errors']} errors, {report['summary']['warnings']} warnings")
    if report['errors'] or actual - expected or len(report['warnings']) != len(actual):
        raise VerificationError('Unexpected Firefox lint diagnostic')
    if expected - actual:
        print('Firefox lint baseline entries no longer emitted: ' + ', '.join(code for code, *_ in sorted(expected - actual)))

    if shutil.which('actionlint'):
        run(['actionlint', '-color=false'], label='GitHub Actions workflow validation')
    elif strict:
        raise VerificationError('actionlint is required by strict lint')
    else:
        print('SKIP optional actionlint check (install actionlint or run strict lint)')


def node_tests(files, strict, env=None, coverage=False):
    flags = ['--test', '--test-timeout=10000', '--test-reporter=tap']
    if coverage:
        flags.extend(['--experimental-test-coverage', '--test-coverage-include=src/shared/*.js',
                      '--test-coverage-include=src/browsers/**/*.js'])
    output = run(['node', *flags, *files], env=env, capture=True, timeout=55, label='Node deterministic tests')
    print(output, end='')
    if strict and re.search(r'^# (?:skipped|todo|cancelled) [1-9]\d*$', output, flags=re.M):
        raise VerificationError('A required Node test did not complete')


def disk_packages(path, *args, quiet=False):
    run(python('scripts/verify-extension-packages.py', '--output', str(path), *args),
        label='Source-mapped development packages', capture=quiet)


def packages(*args):
    with tempfile.TemporaryDirectory(prefix='wg-packages-') as path:
        disk_packages(Path(path), '--reproduce', *args)


@contextmanager
def fixture_environment():
    with serve(Fixture) as fixture:
        yield fixture, f'http://127.0.0.1:{fixture.server_port}'


UNITS = ['scripts/test-focus-timer.cjs', 'scripts/test-url-external-services.cjs', 'tests/unit/preferences.test.cjs',
         'tests/unit/design-primitives.test.cjs', 'tests/unit/dashboard-routes.test.cjs',
         'tests/unit/dashboard-layout.test.cjs']
INTEGRATION = ['scripts/test-messaging.cjs', 'scripts/test-permissions.cjs']
NETWORK = 'tests/integration/loopback.test.cjs'


def integration(strict):
    with fixture_environment() as (fixture, origin):
        node_tests([*INTEGRATION, NETWORK], strict, env={'PATH': os.environ['PATH'], 'WG_FIXTURE_ORIGIN': origin})
        if any(authorization for _, _, authorization in fixture.observed):
            raise VerificationError('Unexpected authorization header on loopback')
    output = run(python('-m', 'unittest', 'discover', '-s', 'tests/integration', '-v'),
                 label='Verification failure controls', capture=True)
    print(output, end='')
    if strict and 'skipped=' in output:
        raise VerificationError('A required Python test was skipped')


def archive(strict):
    output = run(python('scripts/test-archive-codex-session.py'), label='Session archive fixtures', capture=True)
    print(output, end='')
    if strict and 'skipped=' in output:
        raise VerificationError('A required archive test was skipped')


def browser_environment(scratch, origin, proxy):
    # Only pass tool and display configuration, never credentials or account variables.
    allowed = {'PATH', 'LANG', 'LC_ALL', 'DISPLAY', 'XAUTHORITY', 'PLAYWRIGHT_BROWSERS_PATH',
               'WG_CHROMIUM_BINARY', 'WG_FIREFOX_BINARY', 'WG_FIREFOX_ESR_BINARY', 'WG_GECKODRIVER', 'WG_QR_DECODE'}
    result = {key: os.environ[key] for key in allowed if key in os.environ}
    home = scratch / 'home'
    home.mkdir()
    result.update(HOME=str(home), TMPDIR=str(scratch), WG_FIXTURE_ORIGIN=origin, WG_FIXTURE_PROXY=proxy,
                  MOZ_REMOTE_ALLOW_SYSTEM_ACCESS='1', MOZ_CRASHREPORTER_DISABLE='1', PYTHONDONTWRITEBYTECODE='1',
                  DBUS_SESSION_BUS_ADDRESS='disabled:', GIO_USE_VFS='local', GSETTINGS_BACKEND='memory')
    return result


def browsers(selections, tier):
    if tier == 'full' and 'chromium' in selections and not os.environ.get('DISPLAY'):
        raise VerificationError('Extended Chromium needs an isolated X display, such as xvfb-run -a.')
    if os.environ.get('WG_QR_DECODE') == '1' and not shutil.which('zbarimg'):
        raise VerificationError('Independent QR decoding requires zbarimg when WG_QR_DECODE=1.')
    failures = []
    with tempfile.TemporaryDirectory(prefix='wg-browser-') as workspace:
        root = Path(workspace)
        disk_packages(root, '--extract-to', str(root / 'unpacked'), quiet=True)
        chrome_zip = root / 'webgrenade-chrome-development.zip'
        firefox_zip = root / 'webgrenade-firefox-development.zip'
        digests = {key: hashlib.sha256(path.read_bytes()).hexdigest()
                   for key, path in [('chromium', chrome_zip), ('firefox', firefox_zip)]}
        xpi = root / 'firefox-unpublished.xpi'
        firefox_zip.rename(xpi)
        for browser in selections:
            scratch = root / browser
            scratch.mkdir()
            with fixture_environment() as (fixture, origin), serve(DeniedProxy) as proxy:
                environment = browser_environment(scratch, origin, f'http://127.0.0.1:{proxy.server_port}')
                # Playwright's installed browser cache is a tool dependency and is independent of the browser profile.
                if browser == 'chromium':
                    environment.setdefault('PLAYWRIGHT_BROWSERS_PATH', str(Path.home() / '.cache/ms-playwright'))
                    artifact = root / 'unpacked/chrome'
                    command = ['node', 'tests/browser/chromium.cjs', str(artifact), str(scratch), tier]
                else:
                    artifact = xpi
                    command = python('tests/browser/firefox.py', str(artifact), str(scratch), tier, browser)
                archive_digest = digests['chromium' if browser == 'chromium' else 'firefox']
                print(f'{browser} installed artifact {artifact}; archive SHA256 {archive_digest}')
                try:
                    run(command, env=environment, timeout=180, label=f'{browser} {tier}')
                    if tier == 'smoke' and fixture.observed:
                        raise VerificationError('Smoke suite unexpectedly reached the loopback web origin')
                    if tier == 'full':
                        routes = {route for route, *_ in fixture.observed}
                        if '/focus-blocked' in routes or '/focus-released' not in routes:
                            raise VerificationError('Focus loopback request receipts differ from the blocking contract')
                        print(f'{browser}: Focus request blocked during work and received during break')
                    if any(authorization for _, _, authorization in fixture.observed):
                        raise VerificationError('Unexpected authorization header at browser fixture')
                    watched = {'is.gd', 'tinyurl.com', 'genius.com', 'api.qrserver.com', 'fonts.googleapis.com',
                               'youtube-media-downloader.p.rapidapi.com', 'ytmp3.p.rapidapi.com'}
                    if watched.intersection(proxy.observed):
                        raise VerificationError('Unexpected provider network attempt')
                    print(f'{browser}: no default provider attempts, no fixture authorization headers')
                except VerificationError as error:
                    failures.append(str(error))
    if failures:
        raise VerificationError('; '.join(failures))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('job', choices=('verify', 'test', 'unit', 'integration', 'archive', 'lint', 'packages',
                                       'coverage', 'browser', 'chromium', 'firefox', 'full'))
    parser.add_argument('--strict', action='store_true', help='enforce required tooling and deterministic suites')
    parser.add_argument('--tier', choices=('smoke', 'full'), default='smoke')
    parser.add_argument('--firefox', choices=('release', 'esr', 'both'), default='both')
    args = parser.parse_args()
    strict = args.strict or os.environ.get('CI') in ('1', 'true')
    start = monotonic()
    try:
        if args.job in ('lint', 'verify'):
            with tempfile.TemporaryDirectory(prefix='wg-static-') as directory:
                distribution = Path(directory)
                materialize(distribution, assemble(source_files(ROOT, tracked=True)))
                lint(strict, distribution)
                if args.job == 'verify':
                    run(python('scripts/check-extension-resources.py', '--root', directory),
                        label='Tracked source resources')
                    for check in ('manifests', 'parity'):
                        run(python('scripts/check-extension-policy.py', check, '--root', directory), label=check)
        if args.job in ('test', 'verify', 'unit'):
            node_tests(UNITS, strict)
        if args.job in ('test', 'verify', 'integration'):
            integration(strict)
        if args.job in ('test', 'verify', 'archive'):
            archive(strict)
        if args.job == 'packages':
            packages()
        if args.job == 'verify':
            packages('--working-tree')
        if args.job == 'coverage':
            with fixture_environment() as (_, origin):
                node_tests([*UNITS, *INTEGRATION, NETWORK], strict, coverage=True,
                           env={'PATH': os.environ['PATH'], 'WG_FIXTURE_ORIGIN': origin})
        if args.job in ('browser', 'chromium', 'firefox', 'full'):
            firefox = ('release', 'esr') if args.firefox == 'both' else (args.firefox,)
            selected = ('chromium',) if args.job == 'chromium' else firefox
            if args.job in ('browser', 'full'):
                selected = ('chromium', *firefox)
            browsers(selected, 'full' if args.job == 'full' else args.tier)
    except (OSError, ValueError, TypeError, AttributeError, KeyError, SyntaxError, subprocess.SubprocessError, VerificationError) as error:
        print(f'{args.job}: FAIL ({monotonic() - start:.2f}s): {error}', file=sys.stderr)
        return 1
    print(f'{args.job}: PASS ({monotonic() - start:.2f}s)')
    return 0


if __name__ == '__main__':
    sys.exit(main())
