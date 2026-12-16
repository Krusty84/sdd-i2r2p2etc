# Как добавить новый этап в Idea2Go

Этот документ описывает добавление этапа `architecture` между `requirements` и `tasks`:

```text
idea -> requirements -> architecture -> tasks
 EXP       REQ              ARC          TASK
```

Переходы состояния остаются прежними:

```text
locked -> draft --approve--> approved
          |
          +--reject--> draft
```

Следующий этап открывается только явной командой `idea2go approve`. Она, как и `idea2go reject`, применяется к этапу из `STATUS.json.currentStage`. Ходы агента никогда не меняют состояние процесса.

## 1. Зафиксировать контракт нового этапа

До изменения кода нужно определить модель данных и правила трассируемости. В примере используется следующий контракт:

| Параметр | Значение |
|---|---|
| ID этапа | `architecture` |
| Skill | `idea2go-architecture` |
| Артефакт | `docs/ARCHITECTURE.md` |
| Шаблон | `templates/architecture.md` |
| JSON Schema | `schemas/architecture.schema.json` |
| Префикс сущностей | `ARC` |
| Предыдущий этап | `requirements` |
| Следующий этап | `tasks` |

В этом варианте каждая запись `ARC-*` описывает архитектурное решение и ссылается на один или несколько `REQ-*`. Автор задачи указывает только `ARC-*`. При утверждении runtime вычисляет и выводит связанные `REQ-*` и `EXP-*`.

Граф в `.agents/TRACE.json` должен содержать только связи соседних этапов:

```text
EXP-* -> REQ-* -> ARC-* -> TASK-*
```

Прямую связь `REQ-* -> TASK-*` сохранять в `TRACE.json` нельзя: после вставки `architecture` она перестаёт быть связью соседних этапов и будет отклонена `trace-store.mjs`.

> Альтернативный дизайн возможен: задачи могут по-прежнему ссылаться непосредственно на требования, а `architecture` оставаться нетрассируемым документом. Это уже не вставка полноценного этапа в существующий граф, поэтому для такого варианта нужно отдельно определить смысл покрытия и допустимых связей.

## 2. Проверить исходное состояние

Перед изменениями запустить полный набор тестов:

```bash
bun test
```

Это контрольная точка: после добавления этапа должны проходить старые, обновлённые и новые тесты.

## 3. Добавить этап в декларативный workflow

Изменить [`core/workflow/workflow.json`](core/workflow/workflow.json):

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

Порядок элементов важен. `loadWorkflow()` проверяет, что `nextStage` каждого этапа совпадает со следующим элементом массива. Значения `states` менять не нужно.

Схема [`schemas/workflow.schema.json`](schemas/workflow.schema.json) уже допускает новый этап, путь и префикс, поэтому для этого примера её менять не требуется.

## 4. Расширить начальный STATUS.json и его схему

### 4.1. Начальное состояние

В [`common/config/STATUS.json`](common/config/STATUS.json) добавить `architecture` между `requirements` и `tasks`:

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

Начальный `currentStage` остаётся `idea`. Начальные состояния всех этапов после `idea` остаются `locked`.

### 4.2. Схема STATUS.json

В [`schemas/status.schema.json`](schemas/status.schema.json):

1. Добавить `"architecture"` в `properties.currentStage.enum`.
2. Добавить `"architecture"` в `properties.stages.required`.
3. Добавить в `properties.stages.properties`:

```json
"architecture": {
  "$ref": "#/$defs/stage"
}
```

Определение `$defs.stage` менять не требуется: оно уже общее для всех этапов. `identity-registry.mjs` также использует `entityPrefix` из workflow и автоматически сможет хранить `ARC-*`.

## 5. Описать модель ARCHITECTURE

Создать `schemas/architecture.schema.json`. Минимальная модель для данного примера:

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

Использовать следует только JSON Schema keywords, поддержанные локальным [`schema-validator.mjs`](core/validation/schema-validator.mjs). Приведённая схема использует уже поддерживаемый набор.

## 6. Создать локализованные шаблоны

Создать два файла:

- `locales/en/templates/architecture.md`;
- `locales/ru/templates/architecture.md`.

Английский шаблон может выглядеть так:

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

Русский шаблон:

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

Шаблон является частью контракта валидации, а не только примером оформления:

- заголовки первого и второго уровня должны совпадать с локализованным шаблоном;
- поля каждой записи должны идти в том же порядке;
- обязательные разделы не могут быть пустыми;
- в готовом артефакте не должны оставаться `<placeholders>`;
- шаблон должен содержать хотя бы один корректный прототип `### ARC-001 — ...`.

## 7. Добавить parser для `ARC-*`

В [`core/validation/artifact-parser.mjs`](core/validation/artifact-parser.mjs) экспортировать новый parser:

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

После этого в [`core/validation/validator.mjs`](core/validation/validator.mjs):

1. Импортировать `parseArchitecture`.
2. Зарегистрировать функцию в `validateDocument()` под ключом `architecture`. Извлечь ID из `model.architectures`.
3. Расширить `loadWorkflow()` и проверку настроек этапов в `status-store.mjs`. Добавить локализованные подписи в `messages.json` и генерацию таблицы в `renderGenerated()`.

## 8. Обновить модель TASKS

После вставки нового этапа задачи должны ссылаться на `ARC-*`. При этом полезно сохранить в задаче вычисляемые `REQ-*` и `EXP-*`, чтобы runtime мог проверить полную транзитивную трассировку.

### 8.1. Схема задач

В [`schemas/tasks.schema.json`](schemas/tasks.schema.json):

1. Добавить `"architectures"` в список обязательных полей задачи.
2. Добавить свойство:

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

Заменить первичное поле `requirements` полем `architectures`. Вычисляемые списки требований и ожиданий хранить только внутри блока runtime.

### 8.2. Шаблоны задач

Заменить `REQ-*` на `ARC-*` в обоих шаблонах задач. Сохранить пустые маркеры.

```markdown
**Implements Architecture:**

- ARC-001

<!-- IDEA2GO:EXPECTATIONS:START -->
<!-- IDEA2GO:EXPECTATIONS:END -->
```

### 8.3. Parser задач

В `parseTasks()` читать ID `ARC-*` из первого поля. Проверять положение пустого блока. При утверждении заполнить блок через `renderGenerated()`.

## 9. Расширить детерминированную трассируемость

Это основная недекларативная часть изменения. [`core/traceability/traceability.mjs`](core/traceability/traceability.mjs) сейчас знает только модели IDEA, REQUIREMENTS и TASKS.

### 9.1. Валидация

Расширить `validateTraceability()` параметром `architecture` и проверять:

1. ID `ARC-*` уникальны.
2. Каждый `architecture.requirements[]` указывает на существующий `REQ-*`.
3. Каждый `REQ-*` покрыт хотя бы одним `ARC-*`.
4. Каждый `task.architectures[]` указывает на существующий `ARC-*`.
5. Для каждой задачи множество `requirements` точно равно объединению требований всех связанных `ARC-*`.
6. Для каждой задачи множество `expectations` точно равно объединению ожиданий всех вычисленных `REQ-*`.
7. Каждый `ARC-*` реализуется хотя бы одной задачей.

Для новых нарушений лучше добавить отдельные коды `IDEA2GO-TRACE-*`, чтобы тесты могли различать висячую ссылку, неправильное транзитивное множество и отсутствие покрытия.

Проверки должны быть поэтапными:

- при approve `requirements` архитектуры ещё нет, поэтому проверяются только `EXP → REQ`;
- при approve `architecture` проверяются `EXP → REQ → ARC` и покрытие требований;
- при approve `tasks` проверяется весь граф `EXP → REQ → ARC → TASK`.

### 9.2. Ссылки для TRACE.json

Изменить `buildTraceabilityLinks()` так, чтобы он возвращал только соседние рёбра:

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

Существующая генерация `EXP-* -> REQ-*` остаётся. Генерацию `REQ-* -> TASK-*` нужно удалить.

[`core/storage/trace-store.mjs`](core/storage/trace-store.mjs) строит разрешённые пары префиксов из соседних элементов workflow, поэтому после изменения workflow он автоматически разрешит:

```text
EXP -> REQ
REQ -> ARC
ARC -> TASK
```

Схему [`schemas/trace.schema.json`](schemas/trace.schema.json) менять не требуется: её шаблон ID уже допускает `ARC-*`.

### 9.3. Представление графа

Обновить `buildTraceabilityGraph()` и `formatTraceabilityGraph()`, если они остаются частью публичного runtime API. Итоговая вложенность должна отражать четыре уровня:

```text
EXP-001
  -> REQ-001
      -> ARC-001
          -> TASK-001
```

### 9.4. Подключение в validator

В [`core/validation/validator.mjs`](core/validation/validator.mjs) передавать `models.architecture` в проверку прямых ссылок и генерацию блоков. В `approvedLinks()` учитывать только утверждённые этапы. При пересмотре очищать вычисленные блоки в общей транзакции с STATUS и TRACE.

## 10. Добавить инструкцию этапа для двух локалей

Создать:

```text
locales/en/instructions/architecture.md
locales/ru/instructions/architecture.md
```

Инструкции не зависят от агента: оркестратор передаёт их каждому адаптеру единым сообщением. Установленные копии находятся в `.agents/idea2go/instructions/`, остальные ресурсы — рядом в `.agents/idea2go/`.

Сохранить структуру существующих инструкций этапов, включая маркеры пользовательского блока:

```markdown
<!-- USER-EDITABLE:START -->
...
<!-- USER-EDITABLE:END -->
```

Installer-тесты проверяют наличие этих маркеров у каждой инструкции этапа.

Инструкция должна явно требовать:

1. Прочитать блок `[Idea2Go stage context]` в сообщении оркестратора.
2. Проверить `Stage: architecture (draft)`.
3. Проверить, что подтверждённые документы предыдущих этапов присутствуют в рабочем каталоге.
4. Прочитать канонический шаблон из `templates/architecture.md`.
5. Сохранить существующие стабильные `ARC-*`, не перенумеровывать их и не переиспользовать известные удалённые ID. Пропуски допустимы; новые номера должны превышать и `maxIssued` из контекста этапа. Runtime запрещает повторное использование зарегистрированных `retiredIds`, но не хранит полную историю удаления и повторного использования ID до первого утверждения и не гарантирует детерминированную проверку такой истории.
6. Связать каждое архитектурное решение с существующими `REQ-*` и обеспечить покрытие всех требований.
7. Записывать только артефакт, названный в контексте этапа (`docs/ARCHITECTURE.md`).
8. Не менять шаблон, предыдущие артефакты, `docs/TASKS.md`, состояние процесса и что-либо вне рабочего каталога.
9. Не менять состояние процесса и не выводить подтверждение из разговора; вопросы задавать обычным текстом и завершать ход.
10. В результате напоминать пользователю о командах `idea2go approve` и `idea2go reject`.

Агентные skills, hook-интерфейсы и metadata-файлы больше не существуют: ничего аналогичного создавать не нужно.

## 11. Обновить соседние инструкции

Изменить `tasks.md` в обеих локалях:

- предусловия должны требовать `docs/ARCHITECTURE.md` среди подтверждённых документов предыдущих этапов;
- задачи должны ссылаться на `ARC-*` и содержать пустые маркеры для результатов runtime;
- все `ARC-*` должны быть покрыты задачами;
- запрет на изменение предыдущих артефактов должен включать `docs/ARCHITECTURE.md`.

В `requirements.md` желательно явно запретить создание `ARCHITECTURE.md`, так же как сейчас запрещено преждевременное создание задач. Это не заменяет изолированный рабочий каталог, но делает инструкции согласованными.

Инструкции этапа `idea` менять необязательно, если их текст не перечисляет все последующие этапы. Любые такие перечисления нужно обновить.

## 12. Обновить CLI, оркестратор и установочную справку

### 12.1. Разбор команд

`idea2go approve` и `idea2go reject` без аргумента используют `STATUS.json.currentStage`. Аргумент `idea2go reject <stage>` открывает указанный approved-этап для пересмотра, поэтому добавить `architecture` в `REOPEN_STAGES` в [`cli/args.mjs`](cli/args.mjs) и в сообщения об использовании. Approve по-прежнему не принимает аргументов. Тесты контроллера должны подтвердить последовательное утверждение всех четырёх этапов и пересмотр `architecture`: последующие этапы блокируются, история ID сохраняется, approvalDigest очищается, связи с ними удаляются из TRACE.

### 12.2. Установка, манифест дистрибутива и справка

Обновить:

- [`installer-lib.mjs`](installer-lib.mjs): проверить, что копирование набора `locales/<locale>/instructions` переносит новый файл автоматически (отдельных списков нет);
- [`package.json`](package.json): release-версию пакета;
- [`install.mjs`](install.mjs): последовательности этапов в post-install help;
- [`README.md`](README.md): возможности, порядок работы и граф префиксов;
- [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md): количество этапов, таблицу артефактов, data flow, traceability и известные ограничения.

Добавить заголовки таблиц и подписи вычисляемых полей в обе локали `messages/messages.json`.

## 13. Что должно заработать без изменения runtime-кода

После корректного обновления workflow следующие компоненты уже являются общими:

| Компонент | Почему изменение не требуется |
|---|---|
| `core/workflow/state-machine.mjs` | При `approve` читает `workflowStage.nextStage`. |
| `core/workflow/controller.mjs` | Находит этапы по workflow. При пересмотре очищает блоки утративших утверждение документов. |
| `orchestrator/orchestrator.mjs` | Разрешает сохранить только `artifact` текущего draft-этапа; контекст этапа строится по workflow. |
| `core/traceability/identity-registry.mjs` | Проверяет ID по `entityPrefix` текущего этапа. |
| `core/storage/trace-store.mjs` | Вычисляет допустимые пары соседних префиксов из workflow. |
| `schemas/workflow.schema.json` | Уже принимает произвольный корректный stage ID, skill, пути и префикс. |
| `schemas/trace.schema.json` | Уже принимает любой префикс вида `[A-Z][A-Z0-9]*`. |
| `installer-lib.mjs` | Копирует новые schemas/workflow/templates и инструкции целиком в `.agents/idea2go`. |
| адаптеры | Не зависят от набора этапов: контекст приходит из request. |

Изменять эти компоненты нужно только если новый этап требует иной логики перехода, отдельной политики записи или несоседних trace-связей.

## 14. Обновить тестовые fixtures и тесты

### 14.1. Fixtures

В [`tests/helpers.mjs`](tests/helpers.mjs):

- добавить `VALID_ARCHITECTURE_EN` с `ARC-001 -> REQ-001`;
- обновить `VALID_TASKS_EN`: добавить `ARC-001` и пустые блоки. После утверждения проверить `REQ-001` и `EXP-001`;
- добавить русскую fixture, если новый parser проверяется через русскую локаль.

### 14.2. Обязательные тестовые сценарии

Обновить или добавить проверки:

| Файл | Что проверить |
|---|---|
| `tests/unit/args.test.mjs` | `approve` без аргумента; `reject` принимает один допустимый этап для пересмотра, неизвестные этапы отклоняются. Approve с аргументом отклоняется. |
| `tests/unit/state-machine.test.mjs` | Approval `requirements` открывает только `architecture`; approval `architecture` открывает только `tasks`. |
| `tests/unit/status-store.test.mjs` | STATUS.json без `architecture` отклоняется; допустимые состояния четырёх этапов принимаются. |
| `tests/unit/traceability.test.mjs` | Полный граф `EXP → REQ → ARC → TASK`, висячие ссылки, неверные транзитивные множества и отсутствие покрытия. |
| `tests/unit/trace-store.test.mjs` | `REQ → ARC` и `ARC → TASK` разрешены; `REQ → TASK` и `EXP → ARC` отклоняются. |
| `tests/unit/controller.test.mjs` | Полный happy path, approve/reject `architecture`, approval digest и сохранение только утверждённых ссылок после reject. |
| `tests/unit/installer.test.mjs` | Оба locale-варианта содержат новую инструкцию и template. |
| `tests/integration/mock-agent.test.mjs` | Полный цикл из четырёх этапов через mock-агента; попытка сохранить чужой артефакт отклоняется оркестратором. |
| `tests/unit/install-script.test.mjs` | Post-install help показывает `idea -> requirements -> architecture -> tasks`. |

Полный успешный проход теперь содержит четыре смены состояния:

```text
idea2go approve  # idea
idea2go approve  # requirements
idea2go approve  # architecture
idea2go approve  # tasks
```

Ожидаемый итог:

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

Поле `states` выше показано сокращённо для проверки; фактический `.agents/STATUS.json` сохраняет состояния внутри `stages.<id>.state`, пути внутри `stages.<id>.artifact` и registries.

После approve `tasks` ожидаемые связи в `.agents/TRACE.json`:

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

Такой порядок соответствует сортировке по префиксу и номеру в `buildTraceabilityLinks()`. Проверка сохранённого графа не зависит от порядка элементов.

## 15. Проверить результат

Запустить:

```bash
bun test
```

Добавить новые файлы в Git tracking, учесть удалённые файлы в индексе и обновить `bun run manifest:update` из итогового дерева. В манифесте не должно быть plugin manifest или marketplace. Повторить `bun test` после генерации манифеста.

Затем проверить, что не остались устаревшие списки и связи:

```bash
rg -n 'idea -> requirements -> tasks|EXP.*REQ.*TASK|REQ-001.*TASK-001' \
  README.md docs install.mjs locales tests core
```

Каждое совпадение нужно просмотреть вручную: некоторые упоминания могут быть частью исторического теста или объяснения, но пользовательская документация и ожидаемые trace-рёбра должны отражать новый порядок.

Критерии готовности:

- свежая установка создаёт STATUS.json с четырьмя этапами и путями к их артефактам;
- `idea2go approve` при `currentStage === "requirements"` открывает `architecture`, а не `tasks`;
- оркестратор сохраняет в проект только `docs/ARCHITECTURE.md` во время `architecture.draft`;
- approve архитектуры проверяет schema, `REQ-*` ссылки, стабильность `ARC-*` и покрытие требований;
- approval архитектуры замораживает `ARCHITECTURE.md` и открывает `tasks`;
- approve задач проверяет полный транзитивный граф;
- `TRACE.json` содержит только соседние рёбра;
- английская и русская установки содержат одинаковый runtime и локализованные инструкции/template;
- все unit, contract, integration и installer-тесты проходят.

## 16. Учесть уже установленные проекты

Эта инструкция непосредственно покрывает исходники набора и **новые установки**. Установщик работает в режиме create-only и не перезаписывает собственные установленные пути.

Не заменять `workflow.json` в установленном проекте. В его `.agents/STATUS.json` нет этапа `architecture`, поэтому проверка структуры завершится ошибкой.

Проверять новую установку в отдельном временном проекте: `./install.sh --agent mock` не требует никакого реального CLI, а mock-агент проводит полный цикл без платных API. Для реальных агентов установите их обычным способом и выполните `./idea2go doctor`.
