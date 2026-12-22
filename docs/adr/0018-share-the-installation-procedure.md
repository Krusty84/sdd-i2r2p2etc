# ADR-0018: Use one installation procedure for the wizard and the text CLI

**Status:** Accepted
**Date:** 2026-12-22
**Record Type:** Retrospective
**Evidence:** Git History

## Context
The installer supports interactive terminals, redirected input or output, and unattended installation.

## Decision
Use the bundled wizard only for commands without arguments. Standard input and output must use a terminal. `TERM` must differ from `dumb`. Otherwise, use the text CLI. Both interfaces use the same installation procedure.

## Rationale
The bundled wizard needs no separate package installation. Scripts can supply all required settings without prompts.

## Alternatives
Not recorded.

## Consequences
Both agent menus omit the test adapter. The CLI still accepts `--agent mock`. The wizard requires confirmation before installation.

## Implementation
`install.mjs` loads `tui/dist/installer.mjs` on demand. The wizard cancels a pending catalog request when the user presses Esc or Ctrl+C. Both interfaces pass their selections to `executeInstallation`.

## Implementation Commit
- https://github.com/Krusty84/sdd-i2r2p2etc/commit/defeddbc2b2b0e0520166db6ca1177b500cdd100
- https://github.com/Krusty84/sdd-i2r2p2etc/commit/51724f00f0ad23a640f232b10429b245b674dcac
- https://github.com/Krusty84/sdd-i2r2p2etc/commit/1c3644e2d7e95bc56e5877b06f7a4424e9251863
