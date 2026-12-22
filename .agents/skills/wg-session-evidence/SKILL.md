---
name: wg-session-evidence
description: Create WebGrenade session evidence, verify Codex JSONL archives, generate checksums, and prepare an independently reviewable handoff.
---

Record the WG identifier, baseline SHA, clean or dirty status, existing worktrees, and redacted remote before edits. Keep reports and test logs under the sibling `webgrenade-rollout/<WG-ID>/` directory. Include the tested source state, commands, results, residual issues, and a binary-capable patch.

Start Codex with `WG_SESSION_ID=WG-XXX codex` from the repository, then inspect and trust the project Stop handler in `/hooks`. The handler verifies the transcript UUID and repository and uses `UNASSIGNED` when a session has no WG identifier. To refresh a named archive manually, run `python3 scripts/archive-codex-session.py --evidence WG-XXX --session-id <actual-uuid>` from the repository. Validate `SHA256SUMS` in the evidence directory. Compare the private archive with the closed source after the final turn when exact completeness matters. Treat the share file as best-effort redaction requiring review before disclosure.
