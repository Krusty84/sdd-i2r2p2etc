# ADR-0012: Bind workflow commands to the named stage

**Status:** Accepted
**Date:** 2026-12-22
**Record Type:** Retrospective
**Evidence:** Git History

## Context
The CLI can parse a command before another process approves the current stage.

## Decision
Apply `start`, `approve`, and `reject` only to the stage that the user names. If the user omits the stage, use the current stage.

## Rationale
A command can wait for the project lock. During that wait, the next stage can become current.

## Alternatives
Not recorded.

## Consequences
`idea2go requirements approve` can approve only the requirements draft. The CLI rejects `idea2go approve requirements` before it changes the project.

## Implementation
`parseArguments` retains the stage ID. `assertDialogueStage` permits a named dialogue only for a draft. `executeControlCommand` reopens an approved stage when the user rejects it by name.

## Implementation Commit
- https://github.com/Krusty84/sdd-i2r2p2etc/commit/1b0832de3b9469d511b1ae5a7f3c4f5948a1974e
- https://github.com/Krusty84/sdd-i2r2p2etc/commit/954d1a4c02aac2d2ab0dc30e326f84bfbb70a6ca
