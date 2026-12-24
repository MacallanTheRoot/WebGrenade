# Changelog

## 5.0.0

- Firefox: added a sidebar that stays open and follows the selected tab. Open it from the popup or with Alt+Shift+U.
- Added keyboard shortcuts for the popup, Focus, Dark Mode and the color picker. Settings lists them and opens the browser page that changes them.
- Links can copy a clean link without tracking parameters such as utm_source and fbclid.
- Added Video Speed from 0.25× to 4×. It remembers the speed of each site until you turn it off there.
- The dashboard keeps working on the page you opened it from. Without a page, page tools are off and say why.
- Switches show what runs on the current page. Right Click Unlocker can be turned off without a reload.
- Page Cleaner no longer hides content whose class name only contains "ad-", such as "thread-list".
- The popup offers to allow all optional permissions at once. The offer stays until you accept it.
- Lyrics offers the song that is playing now when another song is open, and reads artist and title from YouTube titles.
- Volume Booster remembers the level of each site until you turn it off there. With automatic page tools, saved volume and speed apply on their own.
- User-Agent profiles use current browser versions. Sogou image search was removed because it no longer finds similar images.
- Baidu image search opens results again. The popup and dashboard link to the author's GitHub profile.
- Feeds show readable text instead of HTML. Lyrics no longer start with Genius page text.
- The volume booster no longer mutes a video after it was hidden, moved or switched off. Media the browser does not let extensions read keeps its own sound.
- Added an Ad Blocker switch in Utilities. It blocks more than 52,000 ad hosts from EasyList on every site except trusted ones. YouTube video ads are not covered.
- Trusted sites now also stay free of automatic popup blocking after a reload.
- Lyrics reset when you close their site, open Lyrics on another site or close the browser. They were kept permanently before.
- The Popup Blocker counter and Picture-in-Picture report their real state.
- Chrome: removed the RapidAPI media provider and its download history. The saved API key and history are deleted from extension storage. Firefox keeps them.
- Clearer messages for shortened links, trusted sites, cookies, invalid cookie values and User-Agent profiles.

## 4.3.0

- Redesigned the dashboard and toolbar popup, with a customizable Overview and tool search.
- Reduced required permissions. Cookies, history, notifications and site access are requested when a feature needs them and can be revoked in Settings.
- Generates QR codes locally.
- Focus Timer keeps accurate time while the popup is closed and after a browser restart.
- External services run only after the matching action is selected. Firefox adds data sharing consent.
- Editing a cookie keeps its encoded value, SameSite state and exact expiry unless you change them. The expiry field uses local time.
- Notes, Focus durations, password rules and other settings from 4.2.0 carry over.
- Generated passwords are no longer saved. Passwords saved by 4.2.0 stay visible in Security Hub until you delete them.
- Removed sending a page to Obsidian, full-page Markdown capture and the button that cleared all local data. Copy as Markdown now copies the page title and link.
- Improved keyboard use, reduced motion, high zoom and forced colors support.
