#!/usr/bin/env python3
"""Convert a downloaded EasyList file into the packaged Ad Blocker rules.

Usage: python3 -B scripts/update-ad-rules.py easylist.txt
Get the list from https://easylist.to/easylist/easylist.txt. The ruleset keeps the blocked hosts and the
exceptions for them. Thousands of address patterns slow down every request in Firefox and mostly
concern single sites, so they are left out together with page hiding and popup rules.
"""
import json
from pathlib import Path
import re
import sys

SHARED = Path(__file__).resolve().parents[1] / 'src/shared'
TYPES = {'script': 'script', 'image': 'image', 'xmlhttprequest': 'xmlhttprequest', 'subdocument': 'sub_frame',
         'stylesheet': 'stylesheet', 'media': 'media', 'font': 'font', 'websocket': 'websocket', 'ping': 'ping',
         'object': 'object', 'other': 'other'}
HOST = re.compile(r'(?=.{4,253}$)[a-z0-9-]+(\.[a-z0-9-]+)+')
DOMAIN_RULE = re.compile(r'\|\|([a-z0-9.-]+)\^(\$third-party)?')
# Large networks that EasyList covers only in part, or in its regional lists.
EXTRA = """
2mdn.net 33across.com 3lift.com adcash.com adcolony.com adform.net adfox.ru adhood.com admatic.com.tr admost.com
adnow.com adnxs-simple.com adnxs.com adroll.com ads-twitter.com ads.linkedin.com ads.yahoo.com
adsafeprotected.com adservice.google.com adskeeper.com adsrvr.org adsterra.com adtechus.com adtelligent.com
adthrive.com advertising.com amazon-adsystem.com an.yandex.ru applovin.com bidswitch.net bidvertiser.com
buysellads.com carbonads.com carbonads.net casalemedia.com clickadu.com contextweb.com criteo.com criteo.net
doubleclick.net doubleverify.com exdynsrv.com exoclick.com exosrv.com flashtalking.com googleadservices.com
googlesyndication.com googletagservices.com gumgum.com hilltopads.net indexww.com infolinks.com inmobi.com
innovid.com juicyads.com lijit.com media.net mediavine.com mgid.com moatads.com openx.net outbrain.com
popads.net popcash.net propellerads.com pubmatic.com reklamstore.com revcontent.com rubiconproject.com
sascdn.com serving-sys.com sharethrough.com sizmek.com smaato.net smartadserver.com sovrn.com spotxchange.com
springserve.com taboola.com teads.tv trafficjunky.net tremorhub.com triplelift.com undertone.com virgul.com
vungle.com yandexadexchange.net yieldmo.com zedo.com
""".split()


def convert_exception(pattern):
    """Return an allow rule without its id, or None when the packaged format cannot express it."""
    options = []
    if match := re.search(r'\$([a-z~][^$/]*)$', pattern):
        pattern, options = pattern[:match.start()], match[1].split(',')
    if not pattern.isascii():
        return None
    condition = {'urlFilter': pattern.lower()}
    included, excluded = [], []
    for option in options:
        name, _, value = option.partition('=')
        if name in ('third-party', '~third-party'):
            condition['domainType'] = 'firstParty' if name[0] == '~' else 'thirdParty'
        elif name.lstrip('~') in TYPES:
            (excluded if name[0] == '~' else included).append(TYPES[name.lstrip('~')])
        elif name == 'domain':
            hosts = value.split('|')
            if not all(HOST.fullmatch(host.lstrip('~')) for host in hosts):
                return None
            for key, group in (('initiatorDomains', [h for h in hosts if h[0] != '~']),
                               ('excludedInitiatorDomains', [h[1:] for h in hosts if h[0] == '~'])):
                if group:
                    condition[key] = sorted(set(group))
        else:
            return None
    if included and excluded:
        return None
    if included:
        condition['resourceTypes'] = sorted(set(included))
    elif excluded:
        condition['excludedResourceTypes'] = sorted({'main_frame', *excluded})
    return {'priority': 1, 'action': {'type': 'allow'}, 'condition': condition}


def build(lines):
    hosts, exceptions = set(EXTRA), []
    for line in map(str.strip, lines):
        if (match := DOMAIN_RULE.fullmatch(line)) and HOST.fullmatch(match[1]):
            hosts.add(match[1])
        elif match := re.match(r'@@\|\|([a-z0-9.-]+)', line):
            exceptions.append((match[1], line[2:]))
    # A listed parent already covers its subdomains.
    names = lambda host: ['.'.join(host.split('.')[i:]) for i in range(host.count('.') + 1)]
    hosts = sorted(host for host in hosts if hosts.isdisjoint(names(host)[1:]))
    listed = set(hosts)
    rules = [rule for host, line in exceptions
             if not listed.isdisjoint(names(host)) and (rule := convert_exception(line))]
    rules.sort(key=lambda rule: json.dumps(rule, sort_keys=True))
    network = {'priority': 1, 'action': {'type': 'block'}, 'condition': {'domainType': 'thirdParty', 'requestDomains': hosts}}
    return [{'id': index, **rule} for index, rule in enumerate([network, *rules], 1)]


def main():
    lines = Path(sys.argv[1]).read_text('utf-8').splitlines()
    version, commit = (next(line.split(': ')[1] for line in lines if line.startswith(f'! {name}: '))
                       for name in ('Version', 'Commit'))
    rules = build(lines)
    body = ',\n'.join(json.dumps(rule, separators=(',', ':')) for rule in rules)
    (SHARED / 'ad-rules.json').write_text(f'[\n{body}\n]\n', 'utf-8')
    (SHARED / 'ad-rules-LICENSE.txt').write_text(f"""ad-rules.json is adapted from EasyList by The EasyList authors (https://easylist.to/).
EasyList version {version}, commit {commit}.

Changes: blocked hosts and their exceptions were converted to the browser's rule format, all other rules
were left out, and some ad networks were added.

EasyList is licensed under the GNU General Public License version 3 or later, and the Creative Commons
Attribution-ShareAlike 3.0 Unported license or later. WebGrenade uses it under the Creative Commons license
(https://creativecommons.org/licenses/by-sa/3.0/), and ad-rules.json is available under that same license.
The rest of WebGrenade has its own license in LICENSE.
""", 'utf-8')
    print(f'{len(rules[0]["condition"]["requestDomains"])} hosts, {len(rules) - 1} exceptions, EasyList {version}')


if __name__ == '__main__':
    main()
