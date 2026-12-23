# WG-008 UI handoff

WG-007 preserved the popup and dashboard. Start UI work in `src/shared/popup.html` and `src/shared/popup.js`. Both browser manifests open `popup.html` from the toolbar. The same page renders the dashboard with `?view=full`. `src/shared/options.html` and `options.js` open the full-view settings route. Build both browsers after editing.

## Entry points and UI state

- Sidebar buttons and panels use matching `data-module` values. `initializeSidebar` delegates to `showModule`, which updates the active button and panel, cancels pending work on the outgoing route, activates the Focus view on Utilities, and refreshes the incoming module. The last valid route is stored as `lastActiveModule`; the options URL takes precedence and Media is the fallback.
- `DOMContentLoaded` sets the view mode, restores `dashboardHeight`, wires the popup resizer, reads the current tab and saved API configuration, then initializes modules and permission settings before showing the initial route. RapidAPI settings belong to the existing validated Settings flow. Keep sensitive settings separate from presentation state.
- `popup-support.js` owns the UA settings, Quick Notes and Focus controller. `permission-settings.js` owns permission presentation and refresh. `popup.js` owns the Media, Link, Color, Security, Cookies, RSS, Utilities, Settings, Lyrics and Fake Filler views and route-specific refresh. Preserve ownership of timers, pending requests and listeners if splitting the view code.
- The popup sends existing actions through runtime or tab messaging. `messaging.js` and `background.js` enforce sender and action contracts. `permissions.js` and `page-access.js` mediate host grants and injection. Keep permissions, user gestures and page access checks at their existing boundaries. Render conditional access and error states using existing results.
- Focus owns durable state in `focus-background.js` and its popup view subscribes to updates while active. Keep closure, reopening, alarms and DNR checks in the browser regression when changing the Utilities panel.

## Visual sources and layout constraints

- `src/fragments/style/base.css` defines the existing dark palette, orange accent, semantic colors, spacing, transitions and shadows as CSS custom properties. `polish.css` contains the inherited full-view overrides. The map places `controls.css` in the existing cascade for each browser, and `permissions.css` styles the Settings permissions area. Build-time assembly emits `style.css` for both targets.
- Most module icons are inline SVGs in `popup.html`. Browser action icons are in `src/shared/icons` and the browser overlays. Repository screenshots document the current UI. The extension ships no external font assets.
- The toolbar popup has a 600 px base width, a saved height and a resize handle. The full-view page uses `.wg-fullview`, a fluid width cap and an independently scrolling content region. Check flex minimum widths, dense control rows, tables, long URLs, media previews and nested scrolling at narrow widths before choosing new layout breakpoints. Test the toolbar popup and full-page dashboard separately.
- Audit keyboard order, visible focus, icon button names, sidebar selection announcements, live status and reduced-motion behavior. Keep field labels associated with existing controls and preserve focus after route changes and dynamic updates.

A future component can own DOM and event handling for one module while using the existing navigation, settings or messaging boundaries. Keep the popup shell responsible for view mode and lifecycle. Run the existing module routes, storage restoration, permission, QR, Focus and extension error checks after changing shared presentation.
