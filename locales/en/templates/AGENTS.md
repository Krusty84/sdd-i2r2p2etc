# Implement the specification

Use the repository root for these commands. Replace `spec` with the package path if necessary.

1. Run `node spec/validate.mjs`. Read `IDEA.md`, `REQUIREMENTS.md` and `TASKS.md`. Report all warnings. If the specification has errors, stop and ask the owner for clarification.
2. Each valid validator invocation updates only the derived `traceability.html` beside `validate.mjs`. The package directory must be writable. This report update needs no separate permission. Get the owner's permission before changing the original seven package files or updating any reference checksum. Do not add the report to `MANIFEST.json`.
3. Implement each task and meet its completion criteria. Put a separate comment before the code and before its test. Use the language's comment prefix (`//`, `#` or `--`), then `@implements` for code or `@verifies` for a test, then one or more task IDs separated by spaces. For example, `// @implements TASK-007 TASK-008` and `// @verifies TASK-007`. Use the actual IDs. If a task has no automated test, report the gap. Never add a fictitious link.
4. Run the project tests. Separately run `node spec/validate.mjs --implementation . --strict`. Report both results, all open tasks and all warnings. Markers declare links. Review the code against the requirements separately.

Open `traceability.html` directly in a browser, without a server or network. Each run replaces previous results; a run without implementation scanning does not retain source links. After validation, check the exit code and the final `Report:` line, then send the report with its check time and mode. A write failure means any previous report is stale. Send the original seven files too if the recipient must repeat validation. Only the derived report may be updated without changing the specification.
