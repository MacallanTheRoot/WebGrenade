---
name: wg-privacy
description: Review WebGrenade permissions, stored data, external requests, sensitive settings, and archival privacy when data handling changes.
---

Map each manifest permission to its browser-specific callers and explain any changes. Identify storage keys, purpose, retained lifetime, and removal flow. Treat API tokens, cookies, copied links, historical browsing data, generated passwords, and notes as sensitive. Exercise storage and networking with synthetic data and keep logs free of values drawn from personal profiles.

Compare actual requests against `PRIVACY.md`, including automatic fonts and network calls initiated by controls. Prefer local handling where behavior can be preserved. Check that user-triggered external requests send only the documented fields. For any data change, verify storage contents and request destinations before recording the result.
