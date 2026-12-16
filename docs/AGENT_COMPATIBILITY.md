# AGENT_COMPATIBILITY.md

Матрица возможностей поддерживаемых агентов и подтверждённые факты об их CLI.
Все значения проверены по официальной документации, исходному коду или
локально установленным CLI (2026-12). Неподтверждённые параметры не
используются адаптерами.

## Матрица capabilities

| Возможность | Codex CLI | OpenCode | DeepSeek Harness | ZCode |
|---|---|---|---|---|
| headless | ✅ `codex exec` | ✅ `opencode run` | ✅ `dsh headless` | ✅ `-p` |
| structuredOutput | ✅ `--json` (JSONL) | ✅ `--format json` (JSONL) | ✅ `--json` (NDJSON) | ❌ нет стабильной схемы |
| streaming | ✅ события по ходу | ✅ события по ходу | ✅ события по ходу | ❌ |
| sessionResume | ✅ `exec resume <id>` | ✅ `--session <id>` | ✅ `--session-id <id>` | ❌ |
| modelSelection | ✅ `-m` | ✅ `--model provider/model` | ❌ нет CLI-флага | ❌ нет CLI-флага |
| reasoningEffort | ✅ `-c model_reasoning_effort` | ❌ | ❌ | ❌ |
| toolRestrictions | ✅ `-s workspace-write` | ✅ `permissions` в opencode.json | ✅ `--permission-mode` | ✅ `--mode edit/build` |
| internetSearch | ❌ не управляется из exec CLI | ✅ webfetch/websearch политики | ❌ | ❌ |
| attachments | ✅ `-i` | ✅ `--file` | ❌ | ✅ `--attach` |

`mock` — тестовый агент из поставки; его возможности описаны в
[HOW_TO_ADD_A_NEW_AGENT.md](HOW_TO_ADD_A_NEW_AGENT.md).

## Подтверждённые детали по агентам

### Codex CLI (проверено на 0.172.0; исходники openai/codex, docs developers.openai.com/codex)

- Ход: `codex exec --json --skip-git-repo-check -C <workspace> -s workspace-write -c approval_policy="never" [-m M] [-c model_reasoning_effort="E"] -` (сообщение на stdin).
- События JSONL: `thread.started` (`thread_id`), `turn.started`, `item.started|updated|completed` (`item.type`: `agent_message` — финальный текст, `command_execution`, `reasoning`, `file_change`, …), `turn.completed` (`usage`), `turn.failed` (`error`), `error` (`message`).
- Возобновление: `codex exec resume <thread-id> -`; идентификатор — `thread_id` из `thread.started`.
- Коды выхода: 0 — ход завершён; 1 — сбой хода/фатальная ошибка; 2 — ошибка аргументов. Параметры `-s/-C` у resume отсутствуют: корень и sandbox записаны в потоке.
- Headless-режим не запрашивает подтверждений: запросы approvals отклоняются самим CLI (`approval_policy=never` по умолчанию в exec).
- `--dangerously-bypass-approvals-and-sandbox`, `--approve-for-me`, `danger-full-access` адаптером не используются (политика безопасности Idea2Go).

### OpenCode (проверено на v2.0.32; исходники sst/opencode)

- Ход: `opencode run --format json [--session <id>] [--model provider/model]`; сообщение через stdin (`run` читает не-TTY stdin и склеивает с аргументами).
- JSONL: каждая строка содержит `sessionID`; типы `step_start`, `text` (`part.text`), `tool_use`, `step_finish`, `error`. Финального сводного объекта нет.
- `--session <id>` продолжает сессию, при неизвестном id создаёт новую с этим id — поэтому `resumeSession` адаптера сначала проверяет id через `opencode session list --format json`.
- Права: массив `permissions` в `opencode.json`; без `--auto` любые `ask`-запросы автоматически отклоняются, и ход продолжается — это и есть минимальные полномочия. `--auto` (и скрытые алиасы) адаптер не использует.
- Адаптер пишет `opencode.json` в изолированный workspace: `edit` разрешён, `shell` запрещён, webfetch/websearch — по политике этапа.
- Коды выхода: 0 — успех (включая отклонённые ask-запросы), 1 — ошибка, 130 — SIGINT.

### DeepSeek Harness (github.com/deepseek-ai/deepseek-harness; `dsh`, официальный open-source харнес DeepSeek)

- Ход: `dsh headless --json --permission-mode workspace-write --approval-policy never [--session-id <id>] -` (сообщение на stdin, cwd = workspace; resume требует совпадения cwd и preset).
- NDJSON: `session` (`sessionId`), `status` (`turn_start|step_start|step_end|turn_end`), `thinking`, `text`, `tool_call`, `tool_result`, финальное `final` (`sessionId`, `reason.kind`, `text`). Успех = код 0 И `reason.kind === "completed"`.
- Строки headless ограничены самим dsh (8 КБ на строку, 32 КБ на событие): длинные черновики идут через файл workspace, не через текст.
- Выбор модели из headless CLI недоступен (настройки профиля/UI) → `modelSelection: false`; `getModelOptions()` возвращает `null`.
- Профили и конфигурация — `$DSH_HOME/profiles/<name>` (по умолчанию `~/.dsh`). Глобальные настройки dsh Idea2Go не меняет.

### ZCode (Z.ai; проверено локально: ZCode.app 0.18.4, CLI `zcode.cjs` в комплекте приложения)

- Ход: `zcode.cjs -p <message> --mode edit --cwd <workspace> --json`.
- `-p` по умолчанию работает в режиме yolo — Idea2Go всегда передаёт `--mode` явно (`edit`; `yolo` запрещён контрактом).
- `--json` у `-p` не имеет документированной схемы: `structuredOutput: false`; адаптер защищённо извлекает текст (JSON/JSONL/фолбэк на сырой текст).
- Нативного возобновления headless-ходов в подтверждённой сборке нет (`--resume`/`-c` относятся к интерактивным сессиям) → `sessionResume: false`; оркестратор восстанавливает контекст из данных Idea2Go в каждом сообщении.
- Выбора модели из CLI нет → `modelSelection: false`.
- Обнаружение: PATH → встроенный путь `/Applications/ZCode.app/Contents/Resources/glm/zcode.cjs`.
- Официальной публичной документации headless CLI нет; всё перечисленное проверено локально по `--help` и поведению бинарника. При смене сборки ZCode адаптер нужно перепроверить.

## Поведение при отсутствии возможности

- Нет `sessionResume` → оркестратор передаёт инструкции, подтверждённые
  документы, реестр ID и предшествующий диалог в каждом сообщении и
  открывает новую сессию на каждый ход.
- Нет `modelSelection`/`reasoningEffort` → установщик не спрашивает эти
  параметры; их отсутствие явно отражено здесь и в выводе
  `idea2go agents detect`.
- Нет `structuredOutput` → адаптер использует консервативный разбор и
  честно сообщает о неудаче; безопасность от этого не зависит: черновик
  читается из workspace, а не из текста ответа.
- Агент недоступен (`detect()` = false) → `idea2go start` отказывает с
  понятной ошибкой; `idea2go doctor` помечает строку FAIL. Установка
  отсутствующего агента без согласия пользователя не выполняется.

## Запрещённый агент

Claude не поддерживается: адаптер, конфигурация, инструкции, тесты и
зависимости не создаются; `agents/claude` отсутствует в поставке, и реестр
отклоняет такой id как неизвестный.
