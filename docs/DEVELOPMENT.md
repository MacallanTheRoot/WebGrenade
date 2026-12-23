# Building WebGrenade

Use Node 24, npm and Python 3.12 or newer. The assembler uses the Python standard library and can run offline. Install the lockfile dependencies for verification and browser tests with `npm ci --ignore-scripts --no-audit --no-fund`.

```mermaid
flowchart LR
    Shared["src/shared and src/fragments"] --> Map["src/build-map.json"]
    Chrome["src/browsers/chrome"] --> Map
    Firefox["src/browsers/firefox"] --> Map
    Map --> CD["dist/chrome"]
    Map --> FD["dist/firefox"]
    Map --> ZIP["Unsigned development ZIPs"]
```

| Command | Result |
| --- | --- |
| `npm run build` | Rebuild both unpacked extension roots. |
| `npm run build:chrome` | Rebuild `dist/chrome`. |
| `npm run build:firefox` | Rebuild `dist/firefox`. |
| `npm run verify:build` | Compare the existing pair with working sources and check generated policy. |
| `npm run clean` | Remove the generated browser directories. |
| `npm run package:dev -- --reproduce` | Create and verify unsigned ZIPs from committed sources in a new external temporary directory. |
| `npm run verify -- --strict` | Assemble a fresh temporary pair and run static, deterministic and package checks. |
| `npm run test:browser -- --strict` | Build from the committed revision and run the smoke matrix. |

In Chrome, enable **Developer mode** at `chrome://extensions`, choose **Load unpacked** and select `dist/chrome`. In Firefox, visit `about:debugging#/runtime/this-firefox`, choose **Load Temporary Add-on** and select `dist/firefox/manifest.json`. Rebuild after editing and use the browser's **Reload** control. If a browser reports missing files, rerun its build command and check that the selected load path is the generated manifest or directory for that browser. Use the [browser prerequisites](TESTING.md#browser-prerequisites-and-commands) for Chromium, Firefox Release and Firefox ESR.

## Source ownership

Make shared implementation, HTML, vendor and asset edits in `src/shared`. Preserve extension-relative paths. Declare a new shared file in the `shared` list in `src/build-map.json`, update its runtime references and add it to Git. The shared background body is the last fragment of `background.js` on both browsers. The Chrome classic worker uses `src/browsers/chrome/background-imports.js` to load its dependencies first. Firefox lists the same dependencies in its manifest.

The four CSS fragments in `src/fragments/style` generate `style.css`. The map preserves the inherited placement of two control rules relative to the polish overrides. The 128-pixel artwork and both manifests are explicit browser inputs. The 16- and 48-pixel icons, license and QR vendor code are shared. Preserve the vendor's embedded MIT notice when updating the vendored file.

A browser-specific change needs an explicit destination under the relevant browser in the map, a documented reason and the relevant policy and behavior checks. Review the full generated manifests and update `tests/fixtures/extension-policy.json` for intentional declaration or loading order changes. Update the relevant SHA-256 entries in `tests/fixtures/distribution-differences.json` after an intentional `background.js`, `style.css` or 128-pixel icon edit. Build both browsers, compare the generated files and run strict verification. Run the appropriate real browser tests before completing a platform-dependent change.

The build writes staged files as bytes and uses fixed modes and timestamps. Both browser directories are reserved generated output. An ownership marker in `dist` prevents replacing an unrelated, pre-existing browser directory. Leave unfamiliar output intact and move it yourself before building. A build error preserves the previous complete runtime trees. The build and clean serialize changes within a checkout. If a forcibly terminated process leaves a lock or staging directory, confirm the process has stopped and inspect the directory before removing the lock or recovering the previous output.

## Unpacked identity and existing data

A Chrome unpacked installation can get a different ID when its directory moves. Use a disposable profile for the new path. If an existing development profile needs its old identity, retain the same absolute unpacked path using a dedicated external generated copy. If the browser originally loaded the checkout’s old `chrome` path, a manually maintained development copy at that exact location can preserve its ID. Use it only when the location is free, copy the generated tree into it and treat the copy as disposable output. Continue editing under `src`. Keep the existing installation and its profile until notes, settings and grants are verified. Browser-managed grants are tied to the installation identity. The development manifests use the inherited identities, including Firefox's explicit Gecko ID. [Chrome extension identity](https://developer.chrome.com/docs/extensions/reference/manifest/key) · [Firefox temporary installation](https://extensionworkshop.com/documentation/develop/temporary-installation-in-firefox/).
