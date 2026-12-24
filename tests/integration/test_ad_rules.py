import importlib.util
import json
from pathlib import Path
import unittest

ROOT = Path(__file__).resolve().parents[2]
SPEC = importlib.util.spec_from_file_location('update_ad_rules', ROOT / 'scripts/update-ad-rules.py')
UPDATE = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(UPDATE)


class AdRulesTest(unittest.TestCase):
    def test_conversion_keeps_hosts_and_their_exceptions(self):
        network, *rules = UPDATE.build([
            '! comment', '||ads.test^', '||sub.ads.test^$third-party', '||popup.test^$popup', '||site.test/ad/$image',
            'site.test##.ad', '@@||ads.test/player.js$script,domain=a.test|~b.a.test', '@@||ads.test^$generichide',
            '@@||other.test/ad.js$script'])
        hosts = network['condition']['requestDomains']
        self.assertIn('ads.test', hosts)
        self.assertTrue({'sub.ads.test', 'popup.test', 'site.test'}.isdisjoint(hosts))
        self.assertEqual(rules, [{'id': 2, 'priority': 1, 'action': {'type': 'allow'}, 'condition': {
            'urlFilter': '||ads.test/player.js', 'initiatorDomains': ['a.test'],
            'excludedInitiatorDomains': ['b.a.test'], 'resourceTypes': ['script']}}])

    def test_packaged_rules_only_block_listed_third_party_hosts(self):
        network, *rules = json.loads((ROOT / 'src/shared/ad-rules.json').read_text())
        hosts = network['condition']['requestDomains']
        self.assertEqual(hosts, sorted(set(hosts)))
        self.assertEqual((network['action']['type'], network['condition']['domainType']), ('block', 'thirdParty'))
        self.assertTrue({'doubleclick.net', 'googlesyndication.com', 'taboola.com', 'criteo.com'} <= set(hosts))
        self.assertEqual({rule['action']['type'] for rule in rules}, {'allow'})
        self.assertIn('EasyList', (ROOT / 'src/shared/ad-rules-LICENSE.txt').read_text())


if __name__ == '__main__':
    unittest.main()
