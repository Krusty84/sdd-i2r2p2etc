# How to Add a New Stage to Idea2Go

This document describes adding an `architecture` stage between `requirements` and `tasks`:

```text
idea -> requirements -> architecture -> tasks
 EXP       REQ              ARC          TASK
```

State transitions stay the same:

```text
locked -> draft --approve--> approved
          |
          +--reject--> draft
```

The next stage opens only through the explicit `idea2go approve` command. Like `idea2go reject`, it applies to the stage named by `STATUS.json.currentStage`. Agent turns never change the workflow state.

## 1. Fix the contract of the new stage

Before changing code, define the data model and the traceability rules. This example uses the following contract:

| Parameter | Value |
|---|---|
| Stage ID | `architecture` |
| Skill | `idea2go-architecture` |
| Artifact | `docs/ARCHITECTURE.md` |
| Template | `templates/architecture.md` |
| JSON Schema | `schemas/architecture.schema.json` |
| Entity prefix | `ARC` |
| Previous stage | `requirements` |
| Next stage | `tasks` |

In this variant, each `ARC-*` record describes an architecture decision and references one or more `REQ-*`. The task author names only `ARC-*`. On approval, the runtime computes and renders the linked `REQ-*` and `EXP-*`.

The graph in `.agents/TRACE.json` must contain only links between adjacent stages:

```text
EXP-* -> REQ-* -> ARC-* -> TASK-*
```

A direct `REQ-* -> TASK-*` link must not be stored in `TRACE.json`: after the `architecture` insertion it is no longer an adjacent-stage link and `trace-store.mjs` will reject it.

> An alternative design is possible: tasks may keep referencing requirements directly, and `architecture` may stay a non-traceable document. That is no longer an insertion of a full stage into the existing graph, so such a variant needs its own definition of coverage and allowed links.

## 2. Check the baseline

Before any change, run the full test suite:

```bash
bun test
```

This is the checkpoint: after the stage is added, the old, updated, and new tests must all pass.

## 3. Add the stage to the declarative workflow

Change [`core/workflow/workflow.json`](../core/workflow/workflow.json):

```json
{
  "id": "requirements",
  "skill": "idea2go-requirements",
  "artifact": "docs/REQUIREMENTS.md",
  "template": "templates/requirements.md",
  "schema": "schemas/requirements.schema.json",
  "entityPrefix": "REQ",
  "nextStage": "architecture"
},
{
  "id": "architecture",
  "skill": "idea2go-architecture",
  "artifact": "docs/ARCHITECTURE.md",
  "template": "templates/architecture.md",
  "schema": "schemas/architecture.schema.json",
  "entityPrefix": "ARC",
  "nextStage": "tasks"
},
{
  "id": "tasks",
  "skill": "idea2go-tasks",
  "artifact": "docs/TASKS.md",
  "template": "templates/tasks.md",
  "schema": "schemas/tasks.schema.json",
  "entityPrefix": "TASK",
  "nextStage": null
}
```

Element order matters. `loadWorkflow()` verifies that each stage's `nextStage` equals the next array element. The `states` values need no change.

The [`schemas/workflow.schema.json`](../schemas/workflow.schema.json) schema already accepts the new stage, paths, and prefix, so this example needs no schema change.

## 4. Extend the initial STATUS.json and its schema

### 4.1. Initial state

In [`common/config/STATUS.json`](../common/config/STATUS.json), add `architecture` between `requirements` and `tasks`:

```json
"architecture": {
  "state": "locked",
  "artifact": "docs/ARCHITECTURE.md",
  "registry": {
    "maxIssued": 0,
    "activeIds": [],
    "retiredIds": [],
    "approvalDigest": null
  }
}
```

The initial `currentStage` stays `idea`. The initial states of all stages after `idea` stay `locked`.

### 4.2. The STATUS.json schema

In [`schemas/status.schema.json`](../schemas/status.schema.json):

1. Add `"architecture"` to `properties.currentStage.enum`.
2. Add `"architecture"` to `properties.stages.required`.
3. Add to `properties.stages.properties`:

```json
"architecture": {
  "$ref": "#/$defs/stage"
}
```

The `$defs.stage` definition needs no change: it is already shared by all stages. `identity-registry.mjs` also reads `entityPrefix` from the workflow, so it can store `ARC-*` automatically.

## 5. Describe the ARCHITECTURE model

Create `schemas/architecture.schema.json`. The minimal model for this example:

```json
{
  "$schema": "https://json-schema.org/draft/2020-12/schema",
  "$id": "architecture.schema.json",
  "type": "object",
  "additionalProperties": false,
  "required": ["architectures"],
  "properties": {
    "architectures": {
      "type": "array",
      "minItems": 1,
      "items": {
        "type": "object",
        "additionalProperties": false,
        "required": [
          "id",
          "title",
          "requirements",
          "decision",
          "rationale",
          "constraints"
        ],
        "properties": {
          "id": {
            "type": "string",
            "pattern": "^ARC-[0-9]{3,}$"
          },
          "title": {
            "type": "string",
            "minLength": 1
          },
          "requirements": {
            "type": "array",
            "minItems": 1,
            "uniqueItems": true,
            "items": {
              "type": "string",
              "pattern": "^REQ-[0-9]{3,}$"
            }
          },
          "decision": {
            "type": "string",
            "minLength": 1
          },
          "rationale": {
            "type": "string",
            "minLength": 1
          },
          "constraints": {
            "type": "array",
            "minItems": 1,
            "items": {
              "type": "string",
              "minLength": 1
            }
          }
        }
      }
    }
  }
}
```

Use only JSON Schema keywords supported by the local [`schema-validator.mjs`](../core/validation/schema-validator.mjs). The schema above uses the already supported set.

## 6. Create localized templates

Create two files:

- `locales/en/templates/architecture.md`;
- `locales/ru/templates/architecture.md`.

The English template can look like this:

```markdown
# Architecture

## Architecture Decisions

### ARC-001 — <short title>

**Source Requirements:**

- REQ-001

**Decision:**

Describe the architecture decision.

**Rationale:**

Explain why this decision satisfies the referenced requirements.

**Constraints:**

- ...

## Traceability

<!-- IDEA2GO:TRACE:START -->
<!-- IDEA2GO:TRACE:END -->
```

The Russian template:

```markdown
# Архитектура

## Архитектурные решения

### ARC-001 — <краткое название>

**Исходные требования:**

- REQ-001

**Решение:**

Опишите архитектурное решение.

**Обоснование:**

Объясните, почему решение удовлетворяет указанным требованиям.

**Ограничения:**

- ...

## Трассируемость

<!-- IDEA2GO:TRACE:START -->
<!-- IDEA2GO:TRACE:END -->
```

The template is part of the validation contract, not only a formatting example:

- first- and second-level headings must match the localized template;
- each record's fields must keep the same order;
- required sections must not be empty;
- the finished artifact must not keep `<placeholders>`;
- the template must contain at least one correct `### ARC-001 — ...` prototype.

## 7. Add the parser for `ARC-*`

In [`core/validation/artifact-parser.mjs`](../core/validation/artifact-parser.mjs), export the new parser:

```javascript
export function parseArchitecture(content, template) {
  assertGeneratedSlots(content, 0);
  assertTemplateStructure(content, template);
  const labels = templateFieldLabels(template, "ARC");
  const records = splitRecords(content, "ARC");

  return {
    architectures: records.map(record => {
      const [requirements, decision, rationale, constraints] =
        checkedFields(record, labels);

      return {
        id: record.id,
        title: record.title,
        requirements: parseReferenceList(
          requirements,
          "REQ",
          `${record.id} source requirements`
        ),
        decision: meaningful(decision),
        rationale: meaningful(rationale),
        constraints: parseList(constraints, `${record.id} constraints`)
      };
    })
  };
}
```

Then in [`core/validation/validator.mjs`](../core/validation/validator.mjs):

1. Import `parseArchitecture`.
2. Register it in `validateDocument()` under the `architecture` key. Extract IDs from `model.architectures`.
3. Extend `loadWorkflow()` and the stage-settings checks in `status-store.mjs`. Add localized labels to `messages.json` and table generation to `renderGenerated()`.

## 8. Update the TASKS model

After the new stage is inserted, tasks must reference `ARC-*`. It is useful to keep the computed `REQ-*` and `EXP-*` in each task so the runtime can verify the full transitive trace.

### 8.1. The tasks schema

In [`schemas/tasks.schema.json`](../schemas/tasks.schema.json):

1. Add `"architectures"` to the required task fields.
2. Add the property:

```json
"architectures": {
  "type": "array",
  "minItems": 1,
  "uniqueItems": true,
  "items": {
    "type": "string",
    "pattern": "^ARC-[0-9]{3,}$"
  }
}
```

Replace the primary `requirements` field with `architectures`. Keep the computed requirement and expectation lists only inside the runtime-generated block.

### 8.2. Task templates

Replace `REQ-*` with `ARC-*` in both task templates. Keep the empty markers.

```markdown
**Implements Architecture:**

- ARC-001

<!-- IDEA2GO:EXPECTATIONS:START -->
<!-- IDEA2GO:EXPECTATIONS:END -->
```

### 8.3. The tasks parser

In `parseTasks()`, read `ARC-*` IDs from the first field. Check the position of the empty block. On approval, fill the block through `renderGenerated()`.

## 9. Extend the deterministic traceability

This is the main non-declarative part of the change. [`core/traceability/traceability.mjs`](../core/traceability/traceability.mjs) currently knows only the IDEA, REQUIREMENTS, and TASKS models.

### 9.1. Validation

Extend `validateTraceability()` with an `architecture` parameter and check:

1. `ARC-*` IDs are unique.
2. Every `architecture.requirements[]` entry points to an existing `REQ-*`.
3. Every `REQ-*` is covered by at least one `ARC-*`.
4. Every `task.architectures[]` entry points to an existing `ARC-*`.
5. For each task, the `requirements` set equals exactly the union of the requirements of all linked `ARC-*`.
6. For each task, the `expectations` set equals exactly the union of the expectations of all computed `REQ-*`.
7. Every `ARC-*` is implemented by at least one task.

Add separate `IDEA2GO-TRACE-*` codes for the new violations so tests can tell a dangling link, a wrong transitive set, and missing coverage apart.

The checks must be stage-aware:

- approving `requirements` happens before any architecture exists, so only `EXP → REQ` is checked;
- approving `architecture` checks `EXP → REQ → ARC` and requirement coverage;
- approving `tasks` checks the full `EXP → REQ → ARC → TASK` graph.

### 9.2. Links for TRACE.json

Change `buildTraceabilityLinks()` so it returns only adjacent edges:

```javascript
for (const architectureItem of architecture?.architectures ?? []) {
  for (const requirementId of architectureItem.requirements) {
    links.push({ source: requirementId, target: architectureItem.id });
  }
}

for (const task of tasks?.tasks ?? []) {
  for (const architectureId of task.architectures) {
    links.push({ source: architectureId, target: task.id });
  }
}
```

The existing `EXP-* -> REQ-*` generation stays. The `REQ-* -> TASK-*` generation must be removed.

[`core/storage/trace-store.mjs`](../core/storage/trace-store.mjs) builds the allowed prefix pairs from adjacent workflow elements, so after the workflow change it will automatically allow:

```text
EXP -> REQ
REQ -> ARC
ARC -> TASK
```

The [`schemas/trace.schema.json`](../schemas/trace.schema.json) schema needs no change: its ID pattern already accepts `ARC-*`.

### 9.3. Graph representation

Update `buildTraceabilityGraph()` and `formatTraceabilityGraph()` if they stay part of the public runtime API. The final nesting must show four levels:

```text
EXP-001
  -> REQ-001
      -> ARC-001
          -> TASK-001
```

### 9.4. Wiring into the validator

In [`core/validation/validator.mjs`](../core/validation/validator.mjs), pass `models.architecture` into the direct-reference checks and block generation. In `approvedLinks()`, count only approved stages. On reopening, clear the computed blocks in the same transaction with STATUS and TRACE.

## 10. Add the stage instructions for both locales

Create:

```text
locales/en/instructions/architecture.md
locales/ru/instructions/architecture.md
```

The instructions are agent-neutral: the orchestrator delivers them to every adapter in one message. Installed copies live in `.agents/idea2go/instructions/`, the remaining resources next to them in `.agents/idea2go/`.

Keep the structure of the existing stage instructions, including the user-editable block markers:

```markdown
<!-- USER-EDITABLE:START -->
...
<!-- USER-EDITABLE:END -->
```

Installer tests check these markers in every stage instruction.

The instruction must explicitly require:

1. Reading the `[Idea2Go stage context]` block in the orchestrator message.
2. Checking `Stage: architecture (draft)`.
3. Checking that the approved upstream documents are present in the working directory.
4. Reading the canonical template from `templates/architecture.md`.
5. Keeping existing stable `ARC-*` IDs, never renumbering them, and never reusing known deleted IDs. Gaps are allowed; new numbers must exceed `maxIssued` from the stage context. The runtime forbids reuse of registered `retiredIds`, but it keeps no full history of ID deletion and reuse before the first approval and does not guarantee deterministic detection of that history.
6. Linking every architecture decision to existing `REQ-*` and covering all requirements.
7. Writing only the artifact named in the stage context (`docs/ARCHITECTURE.md`).
8. Never changing the template, previous artifacts, `docs/TASKS.md`, the workflow state, or anything outside the working directory.
9. Never changing the workflow state and never inferring approval from the conversation; asking questions as plain text and ending the turn.
10. Reminding the user about the `idea2go approve` and `idea2go reject` commands in the result.

Agent skills, hook interfaces, and metadata files no longer exist: nothing of the kind is needed.

## 11. Update the neighboring instructions

Change `tasks.md` in both locales:

- the preconditions must require `docs/ARCHITECTURE.md` among the approved upstream documents;
- tasks must reference `ARC-*` and keep the empty runtime markers;
- all `ARC-*` must be covered by tasks;
- the prohibition on changing previous artifacts must include `docs/ARCHITECTURE.md`.

In `requirements.md`, it is desirable to forbid the premature creation of `ARCHITECTURE.md` explicitly, as the premature creation of tasks is forbidden now. This does not replace the isolated working directory, but it keeps the instructions consistent.

The `idea` stage instructions need no change unless their text lists all later stages. Update any such lists.

## 12. Update the CLI, the orchestrator, and the installer help

### 12.1. Command parsing

`idea2go approve` and `idea2go reject` without a stage use `STATUS.json.currentStage`. `idea2go <stage> start|approve|reject` binds the command to the named stage. The `idea2go reject <stage>` argument reopens the named approved stage, so add `architecture` to `STAGE_IDS` in [`cli/args.mjs`](../cli/args.mjs) and to the usage messages. Controller tests must confirm the sequential approval of all four stages and the reopening of `architecture`: later stages lock, ID history stays, approval digests are cleared, and their links are removed from TRACE.

### 12.2. Installer, distribution manifest, and help

Update:

- [`installer-lib.mjs`](../installer-lib.mjs): verify that copying the `locales/<locale>/instructions` set carries the new file automatically (there are no separate lists);
- [`package.json`](../package.json): the package release version;
- [`install.mjs`](../install.mjs): the stage sequences in the post-install help;
- [`README.md`](../README.md): features, the work order, and the prefix graph;
- [`docs/ARCHITECTURE.md`](ARCHITECTURE.md): the stage count, the artifact table, the data flow, traceability, and the known constraints.

Add table headers and computed-field captions to both locales of `messages/messages.json`.

## 13. What must work without runtime code changes

After a correct workflow update, the following components are already generic:

| Component | Why no change is needed |
|---|---|
| `core/workflow/state-machine.mjs` | On `approve` it reads `workflowStage.nextStage`. |
| `core/workflow/controller.mjs` | Finds stages through the workflow. On reopening, it clears the generated blocks of documents that lost approval. |
| `orchestrator/orchestrator.mjs` | Saves only the current draft stage's `artifact`; the stage context is built from the workflow. |
| `core/traceability/identity-registry.mjs` | Validates IDs against the stage's `entityPrefix`. |
| `core/storage/trace-store.mjs` | Builds allowed adjacent prefix pairs from the workflow. |
| `schemas/workflow.schema.json` | Already accepts any valid stage ID, skill, paths, and prefix. |
| `schemas/trace.schema.json` | Already accepts any prefix of the form `[A-Z][A-Z0-9]*`. |
| `installer-lib.mjs` | Copies the new schemas/workflow/templates and instructions wholesale into `.agents/idea2go`. |
| adapters | Do not depend on the stage set: the context arrives in the request. |

Change these components only if the new stage needs different transition logic, a separate write policy, or non-adjacent trace links.

## 14. Update test fixtures and tests

### 14.1. Fixtures

In [`tests/helpers.mjs`](../tests/helpers.mjs):

- add `VALID_ARCHITECTURE_EN` with `ARC-001 -> REQ-001`;
- update `VALID_TASKS_EN`: add `ARC-001` and the empty blocks. After approval, verify `REQ-001` and `EXP-001`;
- add a Russian fixture if the new parser is checked through the Russian locale.

### 14.2. Mandatory test scenarios

Update or add checks:

| File | What to verify |
|---|---|
| `tests/unit/args.test.mjs` | `approve` without an argument; `reject` accepts one allowed stage to reopen; unknown stages are rejected. Approve with an argument is rejected. |
| `tests/unit/state-machine.test.mjs` | Approving `requirements` opens only `architecture`; approving `architecture` opens only `tasks`. |
| `tests/unit/status-store.test.mjs` | A STATUS.json without `architecture` is rejected; valid four-stage states are accepted. |
| `tests/unit/traceability.test.mjs` | The full `EXP → REQ → ARC → TASK` graph, dangling links, wrong transitive sets, and missing coverage. |
| `tests/unit/trace-store.test.mjs` | `REQ → ARC` and `ARC → TASK` are allowed; `REQ → TASK` and `EXP → ARC` are rejected. |
| `tests/unit/controller.test.mjs` | The full happy path, approve/reject of `architecture`, approval digests, and storage of only approved links after a reject. |
| `tests/unit/installer.test.mjs` | Both locale variants contain the new instruction and template. |
| `tests/integration/mock-agent.test.mjs` | The full four-stage cycle through the mock agent; an attempt to save a foreign artifact is rejected by the orchestrator. |
| `tests/unit/install-script.test.mjs` | The post-install help shows `idea -> requirements -> architecture -> tasks`. |

A full successful pass now contains four state changes:

```text
idea2go approve  # idea
idea2go approve  # requirements
idea2go approve  # architecture
idea2go approve  # tasks
```

Expected result:

```json
{
  "revision": 4,
  "currentStage": "tasks",
  "states": {
    "idea": "approved",
    "requirements": "approved",
    "architecture": "approved",
    "tasks": "approved"
  }
}
```

The `states` field above is shown abbreviated for the check; the real `.agents/STATUS.json` keeps states inside `stages.<id>.state`, paths inside `stages.<id>.artifact`, and the registries.

After approving `tasks`, the expected links in `.agents/TRACE.json`:

```json
{
  "revision": 4,
  "links": [
    { "source": "ARC-001", "target": "TASK-001" },
    { "source": "EXP-001", "target": "REQ-001" },
    { "source": "REQ-001", "target": "ARC-001" }
  ]
}
```

This order matches the prefix-and-number sort in `buildTraceabilityLinks()`. The stored-graph check does not depend on element order.

## 15. Verify the result

Run:

```bash
bun test
```

Add the new files to Git tracking, record the deleted files in the index, and run `bun run manifest:update` from the final tree. The manifest must not contain a plugin manifest or marketplace. Run `bun test` again after generating the manifest.

Then check that no stale lists and links remain:

```bash
rg -n 'idea -> requirements -> tasks|EXP.*REQ.*TASK|REQ-001.*TASK-001' \\
  README.md docs install.mjs locales tests core
```

Review every hit manually: some mentions may belong to a historical test or an explanation, but the user documentation and the expected trace edges must show the new order.

Completion criteria:

- a fresh installation creates STATUS.json with four stages and their artifact paths;
- `idea2go approve` with `currentStage === "requirements"` opens `architecture`, not `tasks`;
- the orchestrator saves only `docs/ARCHITECTURE.md` into the project while `architecture` is in draft;
- approving the architecture checks the schema, the `REQ-*` links, `ARC-*` stability, and requirement coverage;
- architecture approval freezes `ARCHITECTURE.md` and unlocks `tasks`;
- approving tasks checks the full transitive graph;
- `TRACE.json` contains only adjacent edges;
- the English and Russian installations contain the same runtime and localized instructions/templates;
- all unit, contract, integration, and installer tests pass.

## 16. Account for already installed projects

This instruction covers the kit sources and **new installations** directly. The installer is create-only and does not overwrite its own installed paths.

Do not replace `workflow.json` in an installed project. Its `.agents/STATUS.json` has no `architecture` stage, so the structure check will fail.

Test the new installation in a separate temporary project: `./install.sh --agent mock` needs no real CLI, and the mock agent runs the full cycle without paid APIs. For real agents, install them the usual way and run `./idea2go doctor`.
