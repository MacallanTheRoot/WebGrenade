# Obsidian V4 design system

WebGrenade’s extension-owned views use a graphite palette with orange for selection and focus activity. The Widgets and Focus samples in the design showcase illustrate the shared primitives. The installed extension uses the Obsidian dashboard shell in full view and compact navigation in the browser action.

## Work with the foundations

```sh
npm run build
npm run design:showcase
npm run test:visual
```

The showcase runs on loopback at `http://127.0.0.1:4178/`. Run `npm run design:showcase -- --export /path/to/empty-directory` to create a portable preview. Open its `index.html` directly. Keep the folder contents together. The preview uses synthetic sample data and native browser controls.

The packaged UI loads token and font files first, preserves the reviewed legacy fragment order, then loads components, Focus visuals and existing-markup bindings. Edit files in `src/` and use the source map to declare packaged assets. The showcase consumes the same source fragments and assets. Its own HTML, CSS and JavaScript live outside the runtime map.

| Use | Contract |
| --- | --- |
| UI root | Set `.wg-obsidian` on the extension-owned container |
| Buttons | Use a native button with `.wg-button`, then add the primary or danger modifier where needed |
| Icon-only controls | Use `.wg-icon-button` with an accessible name and mark the SVG as decorative |
| Forms | Associate a visible label and use `.wg-field`, `.wg-check`, `.wg-radio` or `.wg-switch` |
| Selection | Use `.wg-nav-item` and `aria-current="page"` for the current destination |
| Surfaces | Apply `.wg-surface` or `.wg-widget` to the outer element. The treatment clips only its background layers |
| Status | Use text with the appropriate tone, and announce updates through an existing live region |
| Dialog | Use `dialog.wg-dialog` with a visible title, close control and focus restoration |
| Progress | Give `.wg-ruler` a decorative `.wg-ruler-ticks` plus a labelled native `progress` with `max="1"` |
| Artwork | Place readable HTML inside `.wg-focus-face`. Use the compact modifier for compact crops |

The ruler accepts an elapsed fraction through `WGDesign.setRulerProgress(element, value)`. It clamps to 0–1 and has no clock, storage or background API. The Focus view passes the fraction derived from the current authoritative timer state.

Inter is used for controls and text, Space Grotesk for headings and timer text, and JetBrains Mono for technical values and keycaps in the showcase. Each packaged font includes its OFL 1.1 notice. The icon sprite uses Lucide 0.575.0 geometry with its ISC and Feather MIT notices. Both are local assets. Render the packaged Focus artwork with `python3 design/render-obsidian.py /path/to/output.webp` in a development environment with Pillow and NumPy. The default is the selected copper-inlaid height field. Use `--candidate a` or `--candidate b` to regenerate the alternate review assets. Both display sizes crop the same local WebP.

## Visual checks

Use the locked Playwright Chromium and the documented Firefox/geckodriver toolchain. Run `WG_VISUAL_CHROME=dist/chrome WG_VISUAL_OUTPUT=/path/to/evidence npm run test:visual` for the offline showcase and installed Chromium views. Run `python3 -B tests/browser/design-firefox.py /path/to/firefox-development.zip /path/to/evidence` for the independent Gecko check. Add `--edition esr` for Firefox ESR. Both use temporary profiles and synthetic data. Settings capture also requires Pillow to verify two rendered text regions. Both harnesses wait for the active Settings route, populated controls and stable painted geometry before writing evidence. Run `python3 -B tests/browser/settings-firefox.py /path/to/firefox-development.zip /path/to/evidence --edition esr` for the independent Settings entry-point matrix. The existing smoke and extended suites cover the real extension lifecycle and feature behavior.

The WG-008B shell uses the existing extension entry points and established visual test fixtures. Track Overview, compact popup layout, module redesigns, motion and final polish in their scheduled phases.

## Production dashboard shell

The full workspace is selected by `popup.html?view=full`. It uses a 248 px labeled sidebar, a 72 px collapsed rail and a dedicated scroll area below the toolbar. At 896 CSS px and below it uses the compact rail temporarily. `wg.dashboard.sidebar` stores only the user's desktop choice. Settings stays in the module landmark below the main tool list.

`dashboard-routes.js` defines stable route IDs, icons and local search entries. `dashboard-shell.js` handles navigation, browser history, sidebar presentation and the native search dialog. `popup.js` owns route activation, module cleanup and startup. Page panels provide their own visible headings. The browser action uses the same panels with compact navigation and a keyboard-operated resize handle and dashboard launcher.

The Overview currently exposes the live Focus readout and links to existing tools. Its Focus region receives the existing readout element when Overview opens. Utilities owns Focus controls and the shared controller owns the readout, deadline and phase state. Expand the Overview through its own region without creating another Focus controller or exposing website context from an extension tab.
