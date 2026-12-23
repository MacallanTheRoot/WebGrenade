---
name: wg-webextensions
description: Change or audit WebGrenade Manifest V3 packages, browser API calls, extension assets, popup wiring, and browser-specific behavior.
---

Edit the authoritative runtime files in `src/`. Use `npm run build` to assemble the independent unpacked roots `dist/chrome/` and `dist/firefox/`. Resolve manifest, HTML, JavaScript, and CSS references from each caller's context. Treat resources injected into web pages as a separate check for `web_accessible_resources`. Confirm required scripts load before their callers and that expected controls have working handlers. Use `python3 scripts/check-extension-resources.py --tracked` after staging intentional resources.

Consult Chrome Extensions and MDN reference pages for the actual API and permissions. Verify Chromium's service worker and Firefox's background script separately. Check the declared minimum Firefox version against APIs used on feature paths. Record deferred missing implementations by filename, history lookup, affected controls, and expected interface. Verify each repaired entry point in an isolated browser.
