---
name: wg-release
description: Validate WebGrenade manifests, version consistency, packaging inputs, and release evidence before a local build or release handoff.
---

Run the resource checker with `--tracked`, `node --check` on package JavaScript, and Firefox `web-ext lint`. Compare manifest versions with the displayed About version and release documentation. Inspect archived members from each actual browser root and verify the manifest is at the archive root. Keep `.codex`, `.agents`, external evidence, and development scripts outside the extension packages.

Record the source SHA, browser runtime results, lint warnings, known missing resources, and checksums of any release candidates. Treat a missing mandatory resource as a release blocker. Release authorization covers only actions the user requests. Local package inspection requires no signing or publication.
