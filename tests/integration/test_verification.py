"""Negative controls for the public verification commands."""
import importlib.util
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
import zipfile


REPO = Path(__file__).resolve().parents[2]
SCRIPTS = REPO / 'scripts'
sys.path.insert(0, str(SCRIPTS))
from extension_build import assemble, materialize, source_files
SPEC = importlib.util.spec_from_file_location('packages', SCRIPTS / 'verify-extension-packages.py')
PACKAGES = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(PACKAGES)


class VerificationTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        materialize(self.root, assemble(source_files(REPO)))

    def rejects(self, command, message):
        result = subprocess.run([sys.executable, '-B', str(SCRIPTS / command[0]), *command[1:],
                                 '--root', str(self.root)], capture_output=True, text=True, timeout=15)
        self.assertEqual(result.returncode, 1, result.stdout + result.stderr)
        self.assertIn(message, result.stdout + result.stderr)

    def change_manifest(self, browser, changes):
        path = self.root / browser / 'manifest.json'
        data = json.loads(path.read_text())
        data.update(changes)
        path.write_text(json.dumps(data))

    def test_missing_popup_asset(self):
        (self.root / 'chrome' / 'popup.js').unlink()
        self.rejects(['check-extension-resources.py'], 'missing local resource')

    def test_invalid_manifest_reference(self):
        self.change_manifest('firefox', {'options_ui': {'page': 'missing.html'}})
        self.rejects(['check-extension-policy.py', 'manifests'], 'missing local resource')

    def test_unauthorized_manifest_permission_expansion(self):
        self.change_manifest('chrome', {'host_permissions': ['<all_urls>']})
        self.rejects(['check-extension-policy.py', 'manifests'], 'host_permissions differs')

    def test_broad_declarative_script(self):
        self.change_manifest('chrome', {'content_scripts': [{'matches': ['<all_urls>'], 'js': ['content.js']}]})
        self.rejects(['check-extension-policy.py', 'manifests'], 'content_scripts differs')

    def test_csp_change(self):
        self.change_manifest('firefox', {'content_security_policy': {'extension_pages': "script-src 'self' https://example.invalid"}})
        self.rejects(['check-extension-policy.py', 'manifests'], 'content_security_policy differs')

    def test_remote_script_reference(self):
        path = self.root / 'chrome' / 'options.html'
        path.write_text(path.read_text().replace('src="options.js"', 'src="https://example.invalid/options.js"'))
        self.rejects(['check-extension-policy.py', 'manifests'], 'must point to a package file')

    def test_unreviewed_shared_and_exception_file_changes(self):
        with (self.root / 'chrome' / 'background.js').open('a') as stream:
            stream.write('\n// New difference\n')
        with (self.root / 'chrome' / 'content.js').open('a') as stream:
            stream.write('\n// Unexpected shared change\n')
        self.rejects(['check-extension-policy.py', 'parity'], 'unexpected distribution divergence')
        self.rejects(['check-extension-policy.py', 'parity'], 'reviewed difference changed')

    def test_missing_distribution_counterpart(self):
        (self.root / 'chrome' / 'new-asset.js').write_text('// A new shared asset\n')
        self.rejects(['check-extension-policy.py', 'parity'], 'missing counterpart')

    def test_package_rejects_extra_file_and_traversal(self):
        for unexpected, message in [('tests/development.js', 'unexpected ZIP file'), ('../outside.js', 'unsafe ZIP member')]:
            with self.subTest(unexpected=unexpected):
                archive = self.root / 'package.zip'
                with zipfile.ZipFile(archive, 'w') as bundle:
                    bundle.writestr(unexpected, b'fixture')
                with self.assertRaisesRegex(ValueError, message):
                    PACKAGES.verify(archive, {}, self.root / 'output')

    def test_broken_node_test_returns_failure(self):
        fixture = self.root / 'assertion.cjs'
        fixture.write_text("require('node:test')('fixture', () => require('node:assert').strictEqual(1, 2));")
        result = subprocess.run(['node', '--test', str(fixture)], capture_output=True, text=True, timeout=10)
        self.assertEqual(result.returncode, 1)
        self.assertIn('fail 1', result.stdout)
