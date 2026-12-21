# Implement the specification

Use the repository root for these commands. Replace `spec` with the package path if necessary.

1. Run `node spec/validate.mjs`. Read `IDEA.md`, `REQUIREMENTS.md` and `TASKS.md`. Report all warnings. If the specification has errors, stop and ask the owner for clarification.
2. Get the owner's permission before changing the package or updating any reference checksum.
3. Implement each task and meet its completion criteria. Put a separate comment before the code and before its test. Use the language's comment prefix (`//`, `#` or `--`), then `@implements` for code or `@verifies` for a test, then one or more task IDs separated by spaces. For example, `// @implements TASK-007 TASK-008` and `// @verifies TASK-007`. Use the actual IDs. If a task has no automated test, report the gap. Never add a fictitious link.
4. Run the project tests. Separately run `node spec/validate.mjs --implementation . --strict`. Report both results, all open tasks and all warnings. Markers declare links. Review the code against the requirements separately.
