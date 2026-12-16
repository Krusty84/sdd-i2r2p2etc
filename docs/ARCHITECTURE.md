# ARCHITECTURE.md — Idea2Go

**Status:** Draft
**Date:** 2026-12-16

## Overview

Idea2Go превращает проверенную идею в требования и задачи (Specification-Driven
Development). Каждый этап имеет локализованный шаблон, префикс ID и одного
преемника. Состояние меняет только детерминированное ядро, и только по явной
команде пользователя. AI-агент подключается через адаптеры и не знает о
состоянии процесса: он пишет черновик в изолированном рабочем каталоге, а
оркестратор валидирует и сохраняет его в проект сам.

```plantuml
@startuml
actor User
component "idea2go CLI" as CLI
component Orchestrator
component "Workflow Engine (core/)" as Core
component "Agent Registry (adapters/)" as Registry
component "Agent adapter" as Adapter
component "Agent CLI" as Agent
database "Project files\n(docs/, .agents/)" as Files
User --> CLI : approve / reject / start
CLI --> Orchestrator
Orchestrator --> Core : validate & commit decisions
Core --> Files : transactional STATUS/TRACE
Orchestrator --> Registry : get adapter
Registry --> Adapter
Orchestrator --> Adapter : startSession / sendMessage
Adapter --> Agent : Bun.spawn (headless CLI)
Agent --> Files : writes only its isolated workspace
Orchestrator --> Files : saves the validated draft
@enduml
```

## Компоненты

| Компонент | Расположение | Ответственность |
|---|---|---|
| Ядро | [core/](../core/) | Машина состояний, контроллер решений, валидатор, трассируемость, реестры ID, транзакции. Не зависит от агентов. |
| Оркестратор | [orchestrator/](../orchestrator/) | Жизненный цикл сессий агента, контекст этапа, изолированные рабочие каталоги, транспорт Bun.spawn, сохранение черновиков. |
| Контракт и реестр адаптеров | [adapters/contract.mjs](../adapters/contract.mjs), [adapters/registry.mjs](../adapters/registry.mjs) | Программный контракт агента, загрузка доверенных адаптеров. |
| Адаптеры | [adapters/codex/](../adapters/codex/), [adapters/opencode/](../adapters/opencode/), [adapters/deepseek-harness/](../adapters/deepseek-harness/), [adapters/zcode/](../adapters/zcode/), [adapters/mock/](../adapters/mock/) | Вся специфика конкретных CLI: аргументы, разбор вывода, сессии, полномочия. |
| CLI | [cli/args.mjs](../cli/args.mjs), [cli/idea2go.mjs](../cli/idea2go.mjs) | Команды init/start/status/validate/approve/reject/agents/doctor, интерактивный режим. |
| Схемы | [schemas/](../schemas/) | JSON-схемы артефактов, STATUS, TRACE, workflow и сообщений агента. |
| Локали | [locales/{en,ru}/](../locales/) | messages, templates, инструкции этапов. |
| Установщик | [install.sh](../install.sh), [install.mjs](../install.mjs), [installer-lib.mjs](../installer-lib.mjs) | Транзакционная установка набора в проект, лаунчер `idea2go`, `Idea2Go-Validator`. |

## Разделение ответственности

| Операция | Агент | Idea2Go | Пользователь |
|---|---|---|---|
| Чтение контекста | да | да | да |
| Генерация черновика | да | — | — |
| Сохранение черновика | нет | да | да |
| STATUS.json / TRACE.json | нет | да | нет |
| Валидация | нет | да | да |
| approve / reject | нет | нет | только пользователь |

Управляющие решения инициирует только пользователь через CLI. Текст ответа
агента никогда не интерпретируется как команда. Подробности — в
[SECURITY_MODEL.md](SECURITY_MODEL.md).

## Поток работы

1. Пользователь: `idea2go start` (интерактивно или `--message`).
2. Оркестратор под блокировкой читает STATUS (`inspectProject`), собирает
   контекст этапа и готовит изолированный рабочий каталог
   `.agents/runs/<runId>/workspace`: инструкции (`AGENTS.md`), шаблон,
   подтверждённые документы предыдущих этапов, текущий черновик.
3. Оркестратор берёт адаптер из реестра (`detect()` → `getCapabilities()` →
   `resumeSession()` или `startSession()`), формирует единое сообщение
   (`orchestrator/context.mjs`) и вызывает `sendMessage()` с тайм-аутом.
4. Адаптер запускает CLI агента через `Bun.spawn`
   ([orchestrator/transport/process.mjs](../orchestrator/transport/process.mjs)),
   разбирает вывод и возвращает нормализованный результат
   (`question | message | draft | progress | error`), проверенный схемой.
5. Оркестратор сравнивает байты черновика workspace с проектом; при
   расхождении — валидирует черновик на фоне реального состояния
   (`inspectProject` c overrides) и сохраняет его как единственную запись в
   проект (`#saveDraft`: сверка дайджеста, временный файл 0600, fsync,
   rename, fsync каталога).
6. Пользователь решает: `idea2go approve` / `idea2go reject` /
   `idea2go reject <stage>` — тот же детерминированный контроллер
   ([core/workflow/controller.mjs](../core/workflow/controller.mjs)),
   транзакция через журнал
   ([core/storage/transaction.mjs](../core/storage/transaction.mjs)).

Смена агента (`idea2go agents use <id>`) не трогает данные: следующая итерация
запускает новую нативную сессию и восстанавливает контекст из инструкций,
подтверждённых документов, реестра ID и предшествующего диалога
(`.agents/sessions.json`).

## Данные и состояние

- `docs/{IDEA,REQUIREMENTS,TASKS}.md` — артефакты; шаблонная структура,
  прямые ссылки `EXP-* → REQ-* → TASK-*`, пустые парные маркеры
  `IDEA2GO:TRACE` / `IDEA2GO:EXPECTATIONS`.
- `.agents/STATUS.json` — ревизия, `currentStage`, состояния этапов
  (`locked | draft | approved`), реестры ID (`maxIssued`, `activeIds`,
  `retiredIds`, `approvalDigest`).
- `.agents/TRACE.json` — только утверждённые связи соседних этапов; ревизия
  совпадает со STATUS.
- `.agents/config.json` — `locale`, `webSearch` на этап, необязательные
  `activeAgent` и `agents`. Секреты не хранятся.
- `.agents/sessions.json` — состояние оркестратора (агент этапа, нативная
  сессия, дайджест проекта, диалог). Не участвует в решениях workflow.
- `.agents/runs/<runId>/workspace` — изолированные рабочие каталоги агентов.

Транзакция решений не изменилась: журнал с контрольной суммой публикуется
первым, изменённые документы — потом, STATUS — последним; восстановление
идемпотентно и не выполняет новую команду. Читатели вне Bun используют
shared-lock и повторную сверку байтов (`readProject`).

## Установленный набор

```text
<project>/
├── idea2go                  лаунчер CLI (shell, абсолютные пути)
├── Idea2Go-Validator        автономная проверка (без записи)
└── .agents/
    ├── STATUS.json  TRACE.json  TRANSACTION.json  config.json  sessions.json
    ├── runs/<runId>/workspace
    └── idea2go/
        ├── cli/  core/  orchestrator/  adapters/  schemas/
        ├── defaults/{STATUS,TRACE}.json
        └── templates/  messages/  instructions/   (только выбранная локаль)
```

`.codex/` и `.agents/skills/` не устанавливаются. Поддерживаемые агенты:
codex, opencode, deepseek-harness, zcode; mock — для тестов. Возможности и
ограничения каждого — в [AGENT_COMPATIBILITY.md](AGENT_COMPATIBILITY.md);
контракт — в [AGENT_ADAPTER_CONTRACT.md](AGENT_ADAPTER_CONTRACT.md).

## Внешние зависимости

- Bun 1.4+ (FS, FFI `flock` на macOS/Linux).
- CLI агентов — внешние продукты; Idea2Go не меняет их глобальные настройки
  и не хранит их секреты.

## Тесты

- `bun run test:unit` — ядро, установщик, CLI-аргументы, messages, инструкции.
- `bun run test:contract` — контракт адаптеров (реестр, capabilities,
  конфигурация, скриптованные ходы).
- `bun run test:integration` — полный цикл через mock-агента, смена агента,
  сбои CLI, тайм-аут, повреждённые сессии, гонки записи.
- Реальные платные API в тестах не используются.

## Известные ограничения

- Установка create-only; конфликты путей требуют ручного разрешения.
- Изоляция файловой системы зависит от механизмов конкретного агента; Idea2Go
  гарантирует целостность состояния второй линией (транзакции, дайджесты),
  а не периметром — см. [SECURITY_MODEL.md](SECURITY_MODEL.md).
- ZCode headless не имеет стабильной схемы вывода и возобновления сессий:
  адаптер работает с `structuredOutput: false`, `sessionResume: false`.
- Idea2Go-Workspace (VSCode) читает те же данные, но интеграция с
  оркестратором — будущая работа.
