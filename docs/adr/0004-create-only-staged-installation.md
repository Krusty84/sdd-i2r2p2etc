# ADR-0004: Install the kit create-only and roll back a failed installation

**Status:** Accepted
**Date:** 2026-12-16
**Record Type:** Retrospective
**Evidence:** Git History

## Context

The installer writes the kit into a user project: `.agents/idea2go`, the `idea2go` launcher, `Idea2Go-Validator`, and the initial state files. The same directory can hold user documents and the state of an earlier installation.

## Decision

Installation is create-only. If a path that the installer owns already exists in the target, the installer stops with `IDEA2GO-INSTALL-001` and does not change a file. The user resolves the conflict manually. The installer assembles the kit in a staging directory in the target project. `commitInstallation` then does the preflight again and renames the staged objects into the target one by one; `STATUS.json` comes last. If a step fails, the installer removes only the objects that it installed and the empty parent directories that it created.

## Rationale

Not recorded.

## Alternatives

Not recorded.

## Consequences

The installer cannot update an installed project in place. An update needs a fresh directory or a manual removal of the old installation (`docs/MIGRATION.md`). A legacy local plugin stops the installation with `IDEA2GO-INSTALL-007`. A symbolic link at `.agents` stops the installation with `IDEA2GO-INSTALL-002`.

## Implementation

`OWNED_TARGETS` lists the owned paths. `preflightInstallation` checks them in `installToProject` and again in `commitInstallation`. `stageInstallation` creates the staging directory `.idea2go-install-*`. `installToProject` always removes the staging directory and reports a failed commit as `IDEA2GO-INSTALL-004`. Commit 0c7bb9e added the create-only rule. Commit b04c427 added `tests/installation-transaction.test.mjs` and documented the second preflight. Commit bb21ba4 gives the current form without `.codex` targets. `tests/unit/installation-transaction.test.mjs` checks that a conflict on each owned target keeps every byte unchanged; it also injects a failure in a late commit.

## Related Symbols

| Symbol | File | Type | Lines |
|---|---|---|---|
| `InstallError` | `installer-lib.mjs` | class | [installer-lib.mjs:35](../../installer-lib.mjs#L35) |
| `OWNED_TARGETS` | `installer-lib.mjs` | constant | [installer-lib.mjs:78](../../installer-lib.mjs#L78) |
| `preflightInstallation` | `installer-lib.mjs` | function | [installer-lib.mjs:96](../../installer-lib.mjs#L96) |
| `stageInstallation` | `installer-lib.mjs` | function | [installer-lib.mjs:206](../../installer-lib.mjs#L206) |
| `commitInstallation` | `installer-lib.mjs` | function | [installer-lib.mjs:258](../../installer-lib.mjs#L258) |
| `installToProject` | `installer-lib.mjs` | function | [installer-lib.mjs:300](../../installer-lib.mjs#L300) |

## Implementation Commit

- https://github.com/Krusty84/sdd-i2r2p2etc/commit/0c7bb9eb29c4c44ac790a29842890a411c71dd48
- https://github.com/Krusty84/sdd-i2r2p2etc/commit/b04c42763f5b0e2d48250b6eef84e95a1661c0fd
- https://github.com/Krusty84/sdd-i2r2p2etc/commit/bb21ba4c6a8320d17dbac35a3ad901db36d9d941
