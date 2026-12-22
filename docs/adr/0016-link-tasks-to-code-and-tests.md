# ADR-0016: Link tasks to code and tests with comment markers

**Status:** Accepted
**Date:** 2026-12-22
**Record Type:** Retrospective
**Evidence:** Git History

## Context
A file can contain both implementation code and tests. Several tasks can share the same code.

## Decision
Use `@implements` for code and `@verifies` for tests. Put each marker and its task IDs on a separate comment line.

## Rationale
The marker identifies the role of each link, even when both roles occur in one file.

## Alternatives
Not recorded.

## Consequences
Missing links cause warnings by default and errors with `--strict`. Invalid or unknown task IDs always cause errors. A link does not prove that the code works or that a test passed.

## Implementation
`parseMarkers` checks the comment syntax for each language. `checkImplementation` counts each task once per total. The scan skips directories such as `examples`, `samples`, and `docs`.

## Implementation Commit
- https://github.com/Krusty84/sdd-i2r2p2etc/commit/951f24727f476946d81bd7348aef3014e2faab4a
- https://github.com/Krusty84/sdd-i2r2p2etc/commit/bd9357b3043b26c1fb1b3184ab50de574d79d3fa
- https://github.com/Krusty84/sdd-i2r2p2etc/commit/196c6ecb900d3a95e5813ec2a0f3e117be274b13
