---
name: wg-cross-browser-testing
description: Verify WebGrenade distribution loading and UI regressions in isolated Chromium and Firefox profiles using synthetic data.
---

Create a fresh temporary profile per browser and revision. Use the generated package artifacts. Use Playwright persistent Chromium contexts with the unpacked root, and use Firefox `web-ext lint` plus temporary add-on installation through Firefox or geckodriver. Log browser versions, fixture URLs, the installed package path, and the exact assertions. Capture extension console and failed local requests when supported. Run only against generated loopback fixtures or intercepted synthetic requests and use synthetic cookies, notes, and settings.

Exercise the popup, module route changes, and native options-page entry point. Distinguish a direct page load from an actual toolbar action. Record static and runtime results independently as PASS, FAIL, BLOCKED, NOT RUN, or INCONCLUSIVE. A Chrome run cannot verify Firefox behavior. Close the browser and dispose of its profile when done.
