# Testing WebGrenade

Use Linux x86-64 for the full browser matrix. The repository's verification runner requires Git, Node 24, npm, Python 3.12 or newer, and Bash for workflow tooling. The hosted workflow pins Node 24.18.0 and Python 3.12.13 on Ubuntu 24.04. The deterministic suites use Node's built-in runner and Python's standard library. They need no browser.

```sh
npm ci --ignore-scripts --no-audit --no-fund
npm run verify
```

`npm run verify` checks syntax, Firefox lint, deterministic tests, resource references, permissions, distribution parity and independent ZIP builds from the tracked working sources. Install [actionlint](https://github.com/rhysd/actionlint) on your PATH to check the workflow as well. Use `npm run verify -- --strict` to require actionlint and reject skipped deterministic tests. CI enables strict mode by default. Fresh temporary distributions are built automatically. A failed command returns a nonzero status. The runner prints each job's duration and tests report execution counts.

| Command | Scope |
| --- | --- |
| `npm test` | Unit, browser API integration, loopback network, verification failure controls and archive tests |
| `npm run test:unit` | Focus, URL policy, offline QR primitives and settings |
| `npm run test:integration` | Messaging, permission API fixtures, loopback HTTP and verification failure controls |
| `npm run test:archive` | Synthetic archival and review bundle fixtures |
| `npm run lint` | Tracked JavaScript, Python, JSON, Bash, whitespace, Firefox lint and actionlint when installed |
| `npm run verify:resources` | Generated resource references from the indexed source inventory |
| `npm run verify:manifests` | Manifest and resource policy |
| `npm run verify:parity` | File presence, shared bytes and explicit distribution differences |
| `npm run verify:packages` | Two independent committed builds per browser, content and resource verification |
| `npm run coverage` | Lines, branches and functions for loaded first-party files. The built-in report has no separate statement metric |

The four existing `node --test scripts/test-*.cjs` entry points and `python3 -B scripts/test-archive-codex-session.py` remain available. The deterministic coverage report omits vendor code, tests, Node internals and extension files never loaded by those suites. Each shared file is attributed once, with the Chromium bootstrap reported separately. Real browser runs do not contribute to its percentages. Review changes to coverage in the context of the affected modules and tests. There is no numeric gate.

## Browser prerequisites and commands

Install the Chromium binary selected by the lockfile and create a virtual environment for Firefox automation.

```sh
PLAYWRIGHT_SKIP_BROWSER_GC=1 ./node_modules/.bin/playwright install chromium --no-shell
python3 -m venv .venv
. .venv/bin/activate
python3 -m pip install --require-hashes --only-binary=:all: -r tests/browser/requirements.txt
```

Install Firefox Release, Firefox ESR and geckodriver on PATH, or set `WG_FIREFOX_BINARY`, `WG_FIREFOX_ESR_BINARY` and `WG_GECKODRIVER` to their executables. Linux x86-64 users can install the exact CI binaries with `scripts/install-ci-tool.sh` and a new scratch location per tool. Firefox Release 162.0.2, ESR 153.9.0esr and geckodriver 0.37.1 are the CI pins. Run the selected executables with `--version` when troubleshooting. The Mozilla tarballs require the usual Firefox system libraries. On Ubuntu 24.04, Playwright can install its system dependencies with `./node_modules/.bin/playwright install --with-deps chromium --no-shell`.

```sh
npm run test:browser
npm run test:chromium
npm run test:firefox -- --firefox release
npm run test:firefox -- --firefox esr
xvfb-run -a npm run test:full
```

Smoke runs are headless. Extended Chromium needs an isolated X display and uses a DevTools browser-action command to exercise real temporary toolbar access. To select Chromium's binary explicitly, set `WG_CHROMIUM_BINARY` to compatible unbranded Chromium. Branded Chrome can reject unpacked-extension flags. Browser automation fails if the requested browser or driver is unavailable. If Chromium cannot find its downloaded binary, reinstall with the same `PLAYWRIGHT_BROWSERS_PATH` used for execution. The runner falls back to the standard Linux Playwright cache. For Firefox, confirm geckodriver can launch the chosen binary and that the binary supports Marionette system access. Firefox temporary XPI installation is used on Release and ESR. It ends when the browser process exits.

Browser suites assemble packages from `HEAD`, a disposable home and profile, and loopback fixtures with dynamic ports. The proxy denies outbound browser HTTP(S). The harness filters the environment before launching browsers and checks for unexpected provider requests and authorization headers at the fixture. To independently decode exported offline PNGs, install `zbarimg` and set `WG_QR_DECODE=1`. That run requires the decoder. Keep fixture payloads synthetic. Update the shared loopback handlers in `tests/helpers/browser_fixtures.py` and add checks to the suite that consumes the fixture. Keep real provider calls out of the default suite.

### Focus Timer recovery

The deterministic suite runs the shared implementation through both boot paths with controlled clocks and asynchronous barriers. It covers v1 and legacy migration, phase catch-up, a backward clock adjustment, optional notification failures, browser-effect recovery and the popup's module and visibility lifecycle. To repeat just the Focus suite under a DST-observing timezone, run `TZ=America/New_York node --test scripts/test-focus-timer.cjs`.

Start begins alternating work and break phases. Pause freezes the remainder and removes blocking. Reset returns to idle with preferences retained. The background persists absolute epoch deadlines and uses a one-shot alarm for each running phase. The popup displays rounded-up seconds. A late execution catches up from the old deadline and attempts at most one phase notification. When the clock moves behind the current running interval's anchor, the next reconciliation rebases the interval with at most the allowance saved at that anchor. Browser startup, extension installation or update, and Focus commands reconcile missing effects. A separate one-shot repair alarm covers an interrupted write or browser-effect update. If an API remains unavailable, the next lifecycle event or Focus command can repair the effects.

The full browser tier shortens a deadline by writing synthetic state in the disposable profile and then watches real alarm delivery with all Focus popup documents closed. A settings-only page observes storage and rule state. The loopback server independently confirms which requests were received. Chromium tests both a running browser restart and a deadline passing while Chromium is closed. Release and ESR test the real background shutdown and resume path using temporary XPIs. Signed Firefox restart, native desktop notification presentation and operating-system sleep are outside these automated checks.

## Development ZIPs and policy

```sh
out=$(mktemp -d)
npm run package:dev -- --output "$out" --reproduce
```

The unsigned ZIPs use the source map and Git blob bytes from `HEAD` by default. Use `--working-tree` to package tracked working files. The default output is a new temporary directory outside the checkout. For local browser tests of a source change, make a local commit first. The archives use sorted paths, a fixed timestamp, an explicit file mode and stored entries. With `--reproduce`, the builder verifies two independent builds, their mapped file lists and source bytes, and the extracted resource references. Use a new output location to avoid overwriting an existing ZIP.

Review intentional permission changes in both manifests, `PRIVACY.md`, `tests/fixtures/extension-policy.json` and the relevant behavior tests. The policy records the required and optional permission declarations, browser-specific host syntax, CSP, accessible resources and Firefox data collection declarations. Update the policy together with the relevant implementation and review the user-facing permission change. Add each shared asset once under `src/shared` and declare it in the [source map](../src/build-map.json). Record any intentional difference in `tests/fixtures/distribution-differences.json` with a reason and both file digests. The existing entries cover the service-worker import line, the icon and the CSS rule ordering. The manifest pair has separate policy coverage.

Firefox lint reports `storage.session` for Firefox 113 and 114. The popup checks for it and otherwise keeps lyrics only while it is open.

Firefox lint retains the desktop and Android warnings for the data collection metadata minimum and the warning for detached feed HTML parsing. Retaining Firefox 113 support requires the conditional data-consent path. The detached parser preserves RSS discovery and supplies text and validated URL fields to the popup. Lint reports all three warnings and fails on unexpected warning identities.

## Manual compatibility checks

Use disposable profiles and synthetic loopback pages for these checks.

1. For Chromium native optional permission prompts, open the popup and Settings, click **Enable History Cleaner**, choose **Cancel**, and confirm the feature stays off. Repeat and press Escape. Request again, choose **Allow**, then revoke History in extension Settings and confirm the button returns to **Enable**. No site permission is needed for this sequence.
2. For Chromium port boundaries, start two loopback servers on different ports. Add a feed from the first port through RSS and approve the prompt. Verify the second port still requires its own grant. Use the toolbar on the first page to confirm Color Studio works with no persistent grant after removing the RSS grant. Navigate to the second origin and verify that the toolbar must be invoked again.
3. For an upgrade check, use a disposable profile and an approved earlier development package with its original extension identity and prior site grant. Install the current package through the browser's supported update path, check that retained broad access is retired and feature-specific settings survive, then verify the Settings permission view. The deterministic suite exercises migration without a historical Git object. Persistent Firefox restart across an update requires a correctly signed test package. Temporary Release and ESR installs cannot exercise that condition.
4. For Firefox 113–139 and Android consent UI, load a compatible test package through the supported development workflow. Check that legacy sharing defaults off, allow sharing, fetch a synthetic feed after granting its host, then turn sharing off and verify the refresh is refused with the host grant retained. The automated legacy scenario tests this code path on current desktop Firefox with its native data collection preference disabled.
5. Chromium native context menus and browser-specific modal appearance can be inspected on the synthetic input and media fixture. Open the editable input's context menu, invoke the WebGrenade fake data entry, and verify the field is populated. For audio output, play the media fixture and check audible volume changes on a desktop with audio. The automated Firefox context-menu check targets the same synthetic input. The automated volume check covers UI preference and media discovery.

## Continuous integration

`.github/workflows/verify.yml` defines read-only checks for pull requests and pushes to `main`, plus a manual dispatch with an extended browser option. One job runs the primary verification and uploads only the first-party coverage table for seven days. Each matrix job assembles its own packages from the checked-out revision before invoking Chromium, Firefox Release or Firefox ESR. No packages or browser profiles are uploaded. The checked-in configuration does not confer release permissions.

The npm dependencies are test-only. Playwright is Apache-2.0, web-ext is MPL-2.0, Selenium is Apache-2.0 and the existing vendored QR encoder includes its MIT notice. For npm updates, select exact dev dependency versions, regenerate the lockfile with `npm install --package-lock-only --ignore-scripts`, review the license and integrity changes and run verification after a fresh `npm ci --ignore-scripts`. For Selenium updates, pin the direct requirement in `tests/browser/requirements.in` and regenerate the hash lock with the command in `requirements.txt`. Update CI browser binaries and their SHA-256 values from upstream release material together and rerun the matrix before merging.

## Türkçe hızlı başlangıç

`npm ci --ignore-scripts` ile geliştirme bağımlılıklarını kurun ve `npm run verify` komutunu çalıştırın. Tarayıcı testleri için yukarıdaki Chromium ve Firefox önkoşullarını kurduktan sonra `npm run test:browser` kullanın. Genişletilmiş testleri `xvfb-run -a npm run test:full` ile çalıştırın. ZIP paketleri `npm run package:dev -- --output <yeni-geçici-dizin> --reproduce` komutuyla üretilir.

## Dashboard visual and browser checks

Build and extract the development ZIPs, then run the dashboard-specific checks on those artifacts. Use an isolated X display for Chromium's native toolbar popup check.

```sh
workspace=$(mktemp -d)
npm run package:dev -- --output "$workspace/packages" --extract-to "$workspace/extension" --reproduce
xvfb-run -a node tests/browser/dashboard-chromium.cjs "$workspace/extension/chrome" "$workspace/visual"
python3 -B tests/browser/dashboard-firefox.py "$workspace/packages/webgrenade-firefox-development.zip" "$workspace/visual" --edition release
python3 -B tests/browser/dashboard-firefox.py "$workspace/packages/webgrenade-firefox-development.zip" "$workspace/visual" --edition esr
python3 -B tests/browser/settings-firefox.py "$workspace/packages/webgrenade-firefox-development.zip" "$workspace/settings-esr" --edition esr
python3 -B scripts/dashboard-preview.py "$workspace/packages/webgrenade-chrome-development.zip" "$workspace/dashboard-preview.zip"
```

The independent screenshot checks require Pillow. Chromium checks a blank active route as a negative control. The Firefox Settings matrix retains the earlier DOM, paint and pixel checks. The portable review ZIP uses a loopback adapter for browser APIs and is kept outside the extension packages.
