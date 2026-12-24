"""Exercise the tracked build map and generated output in disposable checkouts."""

import json
import os
from pathlib import Path
import shutil
import stat
import subprocess
import sys
import tempfile
import unittest


REPO = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(REPO / 'scripts'))
from extension_build import BROWSERS, RUNTIME_MTIME, assemble, disk_files, source_files


class ExtensionBuildTests(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory(prefix='wg-build-test-')
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name)
        shutil.copytree(REPO / 'src', self.root / 'src')
        scripts = self.root / 'scripts'
        scripts.mkdir()
        for name in ('extension_build.py', 'check-extension-policy.py', 'check-extension-resources.py'):
            shutil.copy2(REPO / 'scripts' / name, scripts)
        shutil.copytree(REPO / 'tests/fixtures', self.root / 'tests/fixtures')
        self.dist = self.root / 'dist'
        self.mapping = self.root / 'src/build-map.json'

    def cli(self, *args, error=None):
        result = subprocess.run([sys.executable, '-B', 'scripts/extension_build.py', *args],
                                cwd=self.root, capture_output=True, text=True, timeout=15)
        output = result.stdout + result.stderr
        self.assertEqual(result.returncode, int(error is not None), output)
        if error:
            self.assertIn(error, output)
        return output

    def change_map(self, edit):
        mapping = json.loads(self.mapping.read_text())
        edit(mapping)
        self.mapping.write_text(json.dumps(mapping))

    def add_chrome_asset(self):
        name = 'browsers/chrome/chromium-only.js'
        (self.root / 'src' / name).write_bytes(b'// Chromium fixture\n')
        self.change_map(lambda data: data['browsers']['chrome'].update({'chromium-only.js': [name]}))

    def test_shared_file_in_both_targets(self):
        self.cli('build')
        expected = (self.root / 'src/shared/messaging.js').read_bytes()
        for browser in BROWSERS:
            self.assertEqual((self.dist / browser / 'messaging.js').read_bytes(), expected)

    def test_overlay_in_only_its_target(self):
        self.add_chrome_asset()
        self.cli('build')
        self.assertTrue((self.dist / 'chrome/chromium-only.js').is_file())
        self.assertFalse((self.dist / 'firefox/chromium-only.js').exists())

    def test_browser_marker_selects_one_target(self):
        path = self.root / 'src/shared/content.js'
        path.write_bytes(path.read_bytes() + b'// wg:only firefox\nconst geckoFixture = 1;\n// wg:end\n')
        self.cli('build')
        self.assertNotIn(b'geckoFixture', (self.dist / 'chrome/content.js').read_bytes())
        self.assertIn(b'geckoFixture', (self.dist / 'firefox/content.js').read_bytes())
        for browser in BROWSERS:
            self.assertNotIn(b'wg:', (self.dist / browser / 'content.js').read_bytes())

    def test_unbalanced_browser_marker(self):
        path = self.root / 'src/shared/content.js'
        path.write_bytes(path.read_bytes() + b'// wg:only firefox\n')
        self.cli('build', error='unbalanced browser marker')

    def test_missing_shared_file_keeps_previous_generated_output(self):
        self.cli('build')
        before = disk_files(self.dist / 'chrome')
        (self.root / 'src/shared/messaging.js').unlink()
        self.cli('build', error='missing source shared/messaging.js')
        self.assertEqual(disk_files(self.dist / 'chrome'), before)

    def test_missing_browser_overlay(self):
        (self.root / 'src/browsers/chrome/background-imports.js').unlink()
        self.cli('build', error='missing source browsers/chrome/background-imports.js')

    def test_unauthorized_overlay(self):
        (self.root / 'src/browsers/chrome/unreviewed.js').write_text('// fixture')
        self.cli('build', error='unexpected unmapped sources')
        self.change_map(lambda data: data['browsers']['firefox'].update(
            {'unreviewed.js': ['browsers/chrome/unreviewed.js']}))
        self.cli('build', error='unauthorized overlay')

    def test_duplicate_destination(self):
        self.change_map(lambda data: data['browsers']['chrome'].update(
            {'content.js': ['shared/content.js']}))
        self.cli('build', error='duplicate destination content.js')

    def test_repeated_mapping_key(self):
        text = self.mapping.read_text().replace('"background.js": [', '"background.js": [], "background.js": [', 1)
        self.mapping.write_text(text)
        self.cli('build', error='duplicate mapping key')

    def test_case_insensitive_destination_collision(self):
        self.change_map(lambda data: data['browsers']['chrome'].update(
            {'CONTENT.js': ['shared/content.js']}))
        self.cli('build', error='conflicting destination paths')

    def test_unowned_destination_is_never_removed(self):
        target = self.dist / 'chrome'
        target.mkdir(parents=True)
        sentinel = target / 'keep.txt'
        sentinel.write_text('unowned')
        for command in ('build', 'clean'):
            self.cli(command, error='refusing to replace unowned')
            self.assertEqual(sentinel.read_text(), 'unowned')
        result = subprocess.run([sys.executable, '-B', 'scripts/extension_build.py', 'build',
                                 '--output', str(self.root)], cwd=self.root,
                                capture_output=True, text=True, timeout=15)
        self.assertNotEqual(result.returncode, 0)
        self.assertIn('unrecognized arguments', result.stderr)

    def test_destination_path_traversal(self):
        self.change_map(lambda data: data['browsers']['chrome'].update(
            {'../escape.js': ['shared/content.js']}))
        self.cli('build', error='unsafe path')
        self.assertFalse((self.root / 'escape.js').exists())

    def test_unsafe_symlink_in_inputs(self):
        outside = self.root / 'outside.js'
        outside.write_text('// intact')
        source = self.root / 'src/shared/content.js'
        source.unlink()
        source.symlink_to(outside)
        self.cli('build', error='unexpected link')
        self.assertEqual(outside.read_text(), '// intact')

    def test_unsafe_symlink_at_generated_browser_root(self):
        self.cli('build', '--browser', 'chrome')
        outside = self.root / 'outside'
        outside.mkdir()
        (self.dist / 'firefox').symlink_to(outside, target_is_directory=True)
        for command in ('build', 'clean'):
            self.cli(command, error='unsafe directory')
            self.assertTrue((self.dist / 'firefox').is_symlink())
        self.assertTrue(outside.is_dir())

    def test_unsafe_symlink_at_dist_root(self):
        outside = self.root / 'outside'
        outside.mkdir()
        self.dist.symlink_to(outside, target_is_directory=True)
        self.cli('build', error='unsafe directory')
        self.cli('clean', error='unsafe directory')
        self.assertEqual(list(outside.iterdir()), [])

    def test_removed_source_does_not_leave_stale_output(self):
        self.add_chrome_asset()
        self.cli('build')
        self.assertTrue((self.dist / 'chrome/chromium-only.js').exists())
        (self.root / 'src/browsers/chrome/chromium-only.js').unlink()
        self.change_map(lambda data: data['browsers']['chrome'].pop('chromium-only.js'))
        self.cli('build', '--browser', 'chrome')
        self.assertFalse((self.dist / 'chrome/chromium-only.js').exists())
        self.cli('verify')

    def test_clean_keeps_unrelated_siblings(self):
        self.cli('build')
        unrelated = self.dist / 'keep.txt'
        unrelated.write_text('unrelated')
        self.cli('clean', '--browser', 'chrome')
        self.assertFalse((self.dist / 'chrome').exists())
        self.assertTrue((self.dist / 'firefox').is_dir())
        self.cli('clean')
        self.cli('clean')
        self.assertEqual(unrelated.read_text(), 'unrelated')

    def test_missing_license_notice(self):
        (self.root / 'src/shared/LICENSE').unlink()
        self.cli('build', error='missing source shared/LICENSE')
        shutil.copy2(REPO / 'src/shared/LICENSE', self.root / 'src/shared/LICENSE')
        vendor = self.root / 'src/shared/vendor/qrcode-generator.js'
        vendor.write_bytes(vendor.read_bytes().replace(b'MIT license', b'license'))
        self.cli('build', error='missing license notice')

    def test_missing_static_asset(self):
        (self.root / 'src/shared/icons/icon-16.png').unlink()
        self.cli('build', error='missing source shared/icons/icon-16.png')

    def test_order_change_is_rejected_and_build_rolls_back(self):
        self.cli('build')
        before = disk_files(self.dist / 'chrome'), disk_files(self.dist / 'firefox')
        bootstrap = self.root / 'src/browsers/chrome/background-imports.js'
        bootstrap.write_bytes(bootstrap.read_bytes().replace(b"'url-policy.js', 'permissions.js'",
                                                             b"'permissions.js', 'url-policy.js'"))
        self.cli('build', error='worker import order differs')
        self.assertEqual((disk_files(self.dist / 'chrome'), disk_files(self.dist / 'firefox')), before)

    def test_popup_script_order_change(self):
        page = self.root / 'src/shared/popup.html'
        popup = page.read_text()
        page.write_text(popup.replace('src="permissions.js"', 'src="temporary"')
                        .replace('src="url-policy.js"', 'src="permissions.js"')
                        .replace('src="temporary"', 'src="url-policy.js"'))
        self.cli('build', error='popup.html: script loading order differs')

    def test_generated_modification_is_detected(self):
        self.cli('build')
        with (self.dist / 'chrome/content.js').open('ab') as stream:
            stream.write(b'\n// manual edit\n')
        self.cli('verify', error='generated output differs')
        self.cli('build')
        self.cli('verify')

    def test_independent_and_repeated_builds_match(self):
        self.cli('build')
        before = {browser: disk_files(self.dist / browser) for browser in BROWSERS}
        self.cli('build')
        self.assertEqual(before, {browser: disk_files(self.dist / browser) for browser in BROWSERS})
        self.cli('clean')
        for browser in BROWSERS:
            self.cli('build', '--browser', browser)
            self.assertEqual(disk_files(self.dist / browser), before[browser])
        self.cli('verify')
        for browser in BROWSERS:
            for path in (self.dist / browser).rglob('*'):
                self.assertEqual(path.stat().st_mtime, RUNTIME_MTIME)
                self.assertEqual(stat.S_IMODE(path.stat().st_mode), 0o755 if path.is_dir() else 0o644)

    def test_package_mapping_excludes_development_sources(self):
        sources = source_files(self.root)
        for files in assemble(sources).values():
            self.assertIn('LICENSE', files)
            self.assertIn('vendor/qrcode-generator.js', files)
            self.assertNotIn('background-imports.js', files)
            self.assertNotIn('build-map.json', files)
        self.change_map(lambda data: data['browsers']['chrome'].update(
            {'tests/fixture.js': ['shared/content.js']}))
        self.cli('build', error='unexpected runtime destination')

    def test_build_from_git_index_export(self):
        destination = self.root / 'tracked'
        destination.mkdir()
        subprocess.run(['git', 'checkout-index', '--all', f'--prefix={destination}{os.sep}'],
                       cwd=REPO, check=True, timeout=15)
        self.assertFalse((destination / 'dist').exists())
        self.assertFalse((destination / 'node_modules').exists())
        subprocess.run([sys.executable, '-B', 'scripts/extension_build.py', 'build'],
                       cwd=destination, check=True, timeout=15, capture_output=True)
        result = {browser: disk_files(destination / 'dist' / browser) for browser in BROWSERS}
        self.assertEqual(result, assemble(source_files(destination)))
