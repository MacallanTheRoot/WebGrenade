"""Check the two generated packages and the isolated design export."""

import json
from pathlib import Path
import re
import struct
import subprocess
import sys
import tempfile
import unittest
from xml.etree import ElementTree

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / 'scripts'))
from extension_build import assemble, runtime_path, source_files


class DesignSystemTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.source = source_files(ROOT)
        cls.packages = assemble(cls.source)

    def test_style_assembly_orders_tokens_then_fonts_then_components(self):
        mapping = json.loads(self.source['build-map.json'])
        for browser, files in self.packages.items():
            css = files['style.css'].decode()
            order = mapping['browsers'][browser]['style.css']
            self.assertTrue(order[0].endswith('/tokens.css'))
            self.assertTrue(order[1].endswith('/typography.css'))
            self.assertEqual(order[-5:], ['fragments/style/foundations.css', 'fragments/style/dashboard.css',
                                          'fragments/style/compact-popup.css', 'fragments/style/modules.css',
                                          'fragments/style/motion.css'])
            self.assertIn('--wg-focus:', css)
            self.assertIn('prefers-reduced-motion', css)
            self.assertIn('forced-colors', css)
            self.assertNotRegex(css, r'(?:url\(\s*["\x27]?|@import\s+["\x27])https?://')

    def test_font_binary_header_and_ofl_notice_are_packaged(self):
        for files in self.packages.values():
            for name in ('inter', 'space-grotesk', 'jetbrains-mono'):
                stem = f'assets/fonts/{name}'
                self.assertTrue(files[stem + '.woff2'].startswith(b'wOF2'))
                self.assertIn(b'SIL OPEN FONT LICENSE', files[stem + '-OFL.txt'])

    def test_manifests_reference_the_shared_icons_at_expected_sizes(self):
        for files in self.packages.values():
            manifest = json.loads(files['manifest.json'])
            for group in (manifest['icons'], manifest['action']['default_icon']):
                for size, path in group.items():
                    self.assertEqual(struct.unpack_from('>II', files[path], 16), (int(size), int(size)))
            self.assertIn(b'ISC License', files['assets/icons/LUCIDE-LICENSE.txt'])
        self.assertEqual(self.packages['chrome']['icons/icon-128.png'], self.packages['firefox']['icons/icon-128.png'])

    def test_icon_fragments_and_css_assets_resolve(self):
        for files in self.packages.values():
            sprite = ElementTree.fromstring(files['assets/icons/line.svg'])
            symbols = {node.attrib['id'] for node in sprite}
            references = re.findall(rb'assets/icons/line\.svg#([a-z-]+)', files['popup.html'])
            self.assertGreater(len(references), 20)
            self.assertTrue({name.decode() for name in references} <= symbols)
            route_icons = re.findall(rb"icon: '([a-z-]+)'", files['dashboard-routes.js'])
            self.assertTrue(route_icons)
            self.assertTrue({name.decode() for name in route_icons} <= symbols)
            for url in re.findall(rb'url\(["\x27](assets/[^"\x27]+)', files['style.css']):
                self.assertIn(url.decode(), files)

    def test_missing_resource_and_invalid_development_destinations_fail(self):
        source = self.source.copy()
        del source['shared/assets/artwork/obsidian-relief.webp']
        with self.assertRaisesRegex(ValueError, 'missing source'):
            assemble(source)
        for path in ('design/index.html', 'showcase/showcase.js', 'assets/fonts/fixture.txt', 'bad.woff2'):
            with self.assertRaisesRegex(ValueError, 'unexpected runtime'):
                runtime_path(path)

    def test_showcase_export_reuses_production_assets_but_stays_out_of_packages(self):
        with tempfile.TemporaryDirectory() as scratch:
            destination = Path(scratch)
            subprocess.run([sys.executable, '-B', 'scripts/design-showcase.py', '--export', scratch],
                           cwd=ROOT, check=True, stdout=subprocess.DEVNULL)
            self.assertIn(b'data-icon-library', (destination / 'index.html').read_bytes())
            self.assertEqual((destination / 'design-primitives.js').read_bytes(),
                             self.packages['chrome']['design-primitives.js'])
            self.assertEqual((destination / 'obsidian.css').read_bytes(), b''.join(
                self.source[f'fragments/style/{name}.css']
                for name in ('tokens', 'typography', 'components', 'focus-visuals')))
            for files in self.packages.values():
                self.assertTrue({'index.html', 'obsidian.css', 'showcase.js', 'showcase.css'}.isdisjoint(files))
                manifest = json.loads(files['manifest.json'])
                self.assertTrue(all(not path.startswith('assets/')
                                    for group in manifest['web_accessible_resources']
                                    for path in group['resources']))
