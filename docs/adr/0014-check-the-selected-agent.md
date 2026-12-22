# ADR-0014: Use agent selection to classify configuration errors

**Status:** Accepted
**Date:** 2026-12-22
**Record Type:** Retrospective
**Evidence:** Git History

## Context
A project can store settings for several agents. Only one agent can be active at a time.

## Decision
Block the selection of an agent with invalid settings. In `doctor`, treat invalid agent settings as an error only for the active agent.

## Rationale
Not recorded.

## Alternatives
Not recorded.

## Consequences
`doctor` fails if the active agent is unknown or unavailable. It warns about inactive agents with problems or a missing selection. A failed configuration check leaves the previous selection and settings intact.

## Implementation
`commandDoctor` checks the configuration of each available agent. It excludes warnings from the exit status. For `agents use`, `commandAgents` calls `validateConfig` before `adapterConfigWrite`.

## Implementation Commit
- https://github.com/Krusty84/sdd-i2r2p2etc/commit/2362bcc9e28e1aedee15402da7ebe889daa62aa4
- https://github.com/Krusty84/sdd-i2r2p2etc/commit/3d87c6f22ea9c42f2988b42c1835b54511f541d4
