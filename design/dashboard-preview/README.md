# WebGrenade 5.0.0 dashboard preview

Extract the ZIP into an empty folder. Open a terminal in that folder and run:

```sh
python3 -m http.server 4179 --bind 127.0.0.1
```

Open <http://127.0.0.1:4179/>. Stop the server with Ctrl+C.

Open Overview and choose Customize. Hide Media, move Quick Notes, or set its width to Full width. Remove a Quick Tools shortcut to add another. Apply, reload to check persistence, then reopen Customize to restore defaults. Resize the browser to see paired cards stack and the sidebar collapse. Paste a synthetic address such as `https://example.test/guide` to generate a QR code locally.

The preview uses the production HTML, CSS, JavaScript, fonts, icons and artwork. Its local adapter supplies synthetic notes and an idle Focus state. Preview preferences and edits use the local server origin’s browser storage, independently of the extension. Clear that origin’s site data to reset it. Tab access, live Focus commands, browser permissions and provider actions require the installed extension. The preview makes no provider requests.
