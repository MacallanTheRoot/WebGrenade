# WebGrenade Privacy Policy

**Effective Date:** December 24, 2026

## 1. Introduction

WebGrenade ("we," "us," or "the extension") is developed by MacallanTheRoot. We are committed to protecting your privacy. This Privacy Policy explains our practices regarding the information we collect, access, or use when you install and use the WebGrenade extension on Firefox or Chrome.

WebGrenade processes data in Chrome or Firefox and saves preferences in the browser profile. WebGrenade has no developer-operated backend or telemetry. The features described below send information directly from the browser to the selected websites and providers when you use them.

## 2. Data We Access and How We Use It

| Required permission | Purpose |
| :--- | :--- |
| **activeTab, scripting** | Run page tools after invoking the extension on a supported tab. The color picker can capture that tab for local color selection. |
| **webNavigation** | Find frame IDs in the selected tab so volume and speed controls can try each permitted frame. |
| **storage** | Save preferences, notes, palettes, subscriptions and other module state in the browser profile. |
| **declarativeNetRequest** | Block selected sites during Focus, block a packaged list of ad hosts when you turn on Ad Blocker, and apply User-Agent rules when the necessary site access is granted. |
| **contextMenus** | Provide selected-image search and editable-field actions. |
| **alarms** | Reconcile Focus timer phases in the background. |

| Optional permission or access | Purpose |
| :--- | :--- |
| **cookies** and site access | View, add, edit or remove cookies for a selected site. |
| **history** | Search and delete matching browser history locally with History Cleaner. |
| **notifications** | Show local Focus phase notifications. |
| **HTTP(S) site access** | Load the selected feed, shortener, lyrics, media provider or thumbnail. Site access can also enable automatic Dark Mode, Popup Blocker, saved volume and saved speed for selected sites or all HTTP(S) sites. A global User-Agent override needs access to HTTP and HTTPS websites. |

WebGrenade requests optional site access for the selected scheme and host, for example an HTTP feed on localhost or an HTTPS provider. Chrome feed, provider and page-tool grants also specify the selected port. Cookie access uses a scheme and hostname because the browser cookie store has no port scope. Firefox host grants span the ports for that scheme and hostname. Site grants span paths. The selected feature still validates and uses its specific destination URL. The toolbar grants temporary access for supported tab actions. Browser-managed restricted pages remain unavailable to page tools.

Use **Settings → Permissions** to review permissions, revoke individual grants, or stop automatic page tools. Browser extension settings can also change grants. Some changes to pages that are already open require a reload. Revoking access can pause the affected features. Local preferences and subscriptions remain available. A change cannot recall data already sent to a provider.

Firefox offers optional browser-managed consent for visited URLs, website content, song search terms and the configured API key. Older Firefox versions without built-in consent offer an extension setting for external data sharing. Declining consent leaves local tools available. Chrome uses its optional permission prompts and the disclosures at the external feature controls.

## 3. Data Storage

The extension stores settings, notes, the latest copied Markdown link, shortened-link history, download history, selected colors, RSS subscriptions and Focus state locally in the browser profile. "Allow all permissions" in the popup is optional. It requests every optional permission in one browser prompt and turns on automatic page tools for all HTTP(S) sites. You can revoke each permission in Settings. Volume Booster and Video Speed each store the host name and level of up to 200 sites where you use them, except in private windows. Turning one off on a site removes that entry. Copy clean link removes tracking parameters on your device. The last lyrics are kept in memory with the tab and site they belong to. They are removed when Lyrics opens on another tab or site, and when the browser closes. Saved links can include queries and fragments. The RapidAPI media provider and download history exist only in the Firefox version. The Chrome version deletes any provider settings and download history saved by earlier versions. RapidAPI settings include the key, host, endpoint path and method. The key is stored in extension-local storage. It can be read by someone with access to the profile. Use the available clear or remove controls to manage saved feature data. Security Hub saves the generator's length and character rules, not the passwords it creates. WebGrenade 4.2.0 and earlier saved up to ten generated passwords. They remain in extension storage until you delete them in Security Hub. The browser manages extension storage. Exported files remain in the location where you saved them.

QR previews and PNG export are generated in the extension and can work offline. The input stays in the popup unless you copy, export or separately submit it through another feature. PNG export saves an image to your device. Cookie exports copy cookie names and values, which can include sign-in tokens. Clipboard actions write to the system clipboard, where other applications may have access under the operating system's rules. Popup styling uses locally available fonts.

## 4. Data Sent When You Use External Features

| Action | Recipient and sent data |
| :--- | :--- |
| **Shorten** | The selected is.gd or TinyURL service receives the URL in the field, including its query and fragment. |
| **Add, select or refresh an RSS or Atom feed** | The entered website or saved feed host receives a request for the selected address, including any query. Add can discover and load a feed on the same origin. The extension asks you to select Add again before requesting a discovered address on a different origin. |
| **Fetch Lyrics** | Genius receives the artist and song search text and a request for the matching Genius page. Any detected media metadata is shown in the fields for review. Lyrics from the current browser session are reused when available. |
| **Load video info** (Firefox only) | The configured RapidAPI provider receives the YouTube video ID and your RapidAPI key in a request header. Saving or restoring settings does not contact the provider. |
| **Load thumbnail** (Firefox only) | The displayed image host receives a separate request for the thumbnail URL when you select the preview action. |
| **Send image URL to a search provider** | Google Lens, Bing, Yandex, TinEye or Baidu receives the selected image URL without its fragment. Signed URLs may still contain parameters required by the image host. |
| **Open an article, media link, permitted popup or project link** | Your browser opens the selected destination. Normal navigation, cookies and redirects follow your browser settings. |

Some requests are made by the extension background worker or background page on behalf of the displayed action. Extension fetches omit browser credentials and referrers and reject HTTP redirects. RapidAPI requests attach the saved API key to the configured HTTPS provider only. Service and site operators can receive connection information such as your IP address. Their own data practices apply at their destinations.

Opening the extension, moving between modules and restoring saved state do not start these provider requests. Browser settings, visited pages and pages you open can generate their own traffic.

## 5. Changes to This Policy

We may update this Privacy Policy from time to time to reflect changes in our extension or regulatory requirements. Any changes will be posted on this page with an updated Effective Date.

## 6. Contact Us

If you have any questions or concerns about this Privacy Policy or the open-source code of WebGrenade, please reach out to the developer or open an issue on our GitHub repository:

**GitHub Repository:** https://github.com/MacallanTheRoot/webgrenade
**Privacy Policy URL:** https://github.com/MacallanTheRoot/webgrenade/blob/main/PRIVACY.md
