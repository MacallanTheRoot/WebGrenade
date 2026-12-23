# WebGrenade 4.2.0 dashboard preview

Extract the ZIP into an empty folder. Open a terminal in that folder and run:

```sh
python3 -m http.server 4179 --bind 127.0.0.1
```

Open <http://127.0.0.1:4179/>. Stop the server with Ctrl+C.

Explore the expanded sidebar, collapse it, then reload. Resize the browser to see the compact rail. Try Search tools and search for `timer`, `qr`, `cookies` or `permissions`. Use the arrow keys and Enter to open a result, or press Escape to close search.

The preview uses the production HTML, CSS, JavaScript, fonts, icons and artwork. Its local adapter supplies synthetic notes and an idle Focus state. Preview preferences and edits use the local server origin’s browser storage, independently of the extension. Clear that origin’s site data to reset it. Tab access, live Focus commands, browser permissions and provider actions require the installed extension. The preview makes no provider requests.
