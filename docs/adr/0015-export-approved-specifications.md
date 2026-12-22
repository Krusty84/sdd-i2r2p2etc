# ADR-0015: Export approved specifications for offline validation

**Status:** Accepted
**Date:** 2026-12-22
**Record Type:** Retrospective
**Evidence:** Git History

## Context
An external coding agent can work in a different repository.

## Decision
Export a copy of the specification only after approval of all three stages. Include the validation rules and a Node.js validator.

## Rationale
The recipient can check the copy offline without the original project or an Idea2Go installation.

## Alternatives
A standard rename can replace an empty directory that another process creates after the path check.

## Consequences
Export preserves the project state and stops if the target path exists.

## Implementation
`exportSpecification` reads the approved files under a shared lock. It writes the three documents, `TRACE.json`, `AGENTS.md`, `validate.mjs`, and `MANIFEST.json` to a temporary directory. `validatePackage` checks the copy before `publish` moves it to the target.

## Implementation Commit
- https://github.com/Krusty84/sdd-i2r2p2etc/commit/951f24727f476946d81bd7348aef3014e2faab4a
