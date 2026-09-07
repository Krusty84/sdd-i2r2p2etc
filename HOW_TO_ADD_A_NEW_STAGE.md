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

Следующий этап открывается только явным вызовом `$idea2go-approve`. Он, как и `$idea2go-reject`, применяется к этапу из `STATUS.json.currentStage`. Skills создания артефактов не меняют состояние процесса.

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

В этом варианте каждая запись `ARC-*` описывает архитектурное решение и ссылается на один или несколько `REQ-*`. Каждая задача:

- ссылается на один или несколько `ARC-*`;
- сообщает точное транзитивное множество связанных `REQ-*`;
- сообщает точное транзитивное множество связанных `EXP-*`.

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

Изменить [`common/plugin/workflow/workflow.json`](common/plugin/workflow/workflow.json):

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

Схема [`common/plugin/schemas/workflow.schema.json`](common/plugin/schemas/workflow.schema.json) уже допускает новый этап, путь и префикс, поэтому для этого примера её менять не требуется.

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

В [`common/plugin/schemas/status.schema.json`](common/plugin/schemas/status.schema.json):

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

Создать `common/plugin/schemas/architecture.schema.json`. Минимальная модель для данного примера:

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

Использовать следует только JSON Schema keywords, поддержанные локальным [`schema-validator.mjs`](common/plugin/runtime/schema-validator.mjs). Приведённая схема использует уже поддерживаемый набор.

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

| Architecture Decision | Requirements |
|---|---|
| ARC-001 | REQ-001 |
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

| Архитектурное решение | Требования |
|---|---|
| ARC-001 | REQ-001 |
```

Шаблон является частью контракта валидации, а не только примером оформления:

- заголовки первого и второго уровня должны совпадать с локализованным шаблоном;
- поля каждой записи должны идти в том же порядке;
- обязательные разделы не могут быть пустыми;
- в готовом артефакте не должны оставаться `<placeholders>`;
- шаблон должен содержать хотя бы один корректный прототип `### ARC-001 — ...`.

## 7. Добавить parser для `ARC-*`

В [`common/plugin/runtime/artifact-parser.mjs`](common/plugin/runtime/artifact-parser.mjs) экспортировать новый parser:

```javascript
export function parseArchitecture(content, template) {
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

После этого в [`common/plugin/runtime/validator.mjs`](common/plugin/runtime/validator.mjs):

1. Импортировать `parseArchitecture`.
2. Добавить выбор parser по префиксу:

```javascript
case "ARC":
  model = parseArchitecture(content, template);
  break;
```

Извлечение идентификаторов в `validateArtifact()` уже общее: оно берёт первый массив из модели, поэтому для `{ architectures: [...] }` отдельная ветка не нужна.

## 8. Обновить модель TASKS

После вставки нового этапа задачи должны ссылаться на `ARC-*`. При этом полезно сохранить в задаче вычисляемые `REQ-*` и `EXP-*`, чтобы runtime мог проверить полную транзитивную трассировку.

### 8.1. Схема задач

В [`common/plugin/schemas/tasks.schema.json`](common/plugin/schemas/tasks.schema.json):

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

Поля `requirements` и `expectations` оставить: теперь это проверяемые транзитивные множества, а не прямые рёбра в `TRACE.json`.

### 8.2. Шаблоны задач

В английский и русский `templates/tasks.md` добавить поле с `ARC-*` перед списками `REQ-*` и `EXP-*`. Например:

```markdown
**Implements Architecture:**

- ARC-001

**Covers Requirements:**

- REQ-001

**Satisfies User Expectations:**

- EXP-001
```

Русские подписи могут быть `**Реализует архитектуру:**`, `**Покрывает требования:**` и `**Удовлетворяет ожидания пользователей:**`. Важно, чтобы parser ожидал поля в том же порядке, в котором они находятся в каждом локализованном шаблоне.

### 8.3. Parser задач

В `parseTasks()` разобрать дополнительное первое поле:

```javascript
const [architectures, requirements, expectations, objective, deliverables, doneWhen] =
  checkedFields(record, labels);
```

И добавить в модель задачи:

```javascript
architectures: parseReferenceList(
  architectures,
  "ARC",
  `${record.id} implemented architecture decisions`
)
```

Существующие поля `requirements` и `expectations` продолжить разбирать как `REQ-*` и `EXP-*`.

## 9. Расширить детерминированную трассируемость

Это основная недекларативная часть изменения. [`common/plugin/runtime/traceability.mjs`](common/plugin/runtime/traceability.mjs) сейчас знает только модели IDEA, REQUIREMENTS и TASKS.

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

[`common/plugin/runtime/trace-store.mjs`](common/plugin/runtime/trace-store.mjs) строит разрешённые пары префиксов из соседних элементов workflow, поэтому после изменения workflow он автоматически разрешит:

```text
EXP -> REQ
REQ -> ARC
ARC -> TASK
```

Схему [`common/plugin/schemas/trace.schema.json`](common/plugin/schemas/trace.schema.json) менять не требуется: её шаблон ID уже допускает `ARC-*`.

### 9.3. Представление графа

Обновить `buildTraceabilityGraph()` и `formatTraceabilityGraph()`, если они остаются частью публичного runtime API. Итоговая вложенность должна отражать четыре уровня:

```text
EXP-001
  -> REQ-001
      -> ARC-001
          -> TASK-001
```

### 9.4. Подключение в validator

В [`common/plugin/runtime/validator.mjs`](common/plugin/runtime/validator.mjs) передавать новую модель во все операции. Сохранить существующую проверку наличия `models.requirements`, чтобы approve этапа `idea` не обращался к ещё не созданным моделям:

```javascript
if (models.requirements) {
  validateTraceability({
    idea: models.idea,
    requirements: models.requirements,
    architecture: models.architecture ?? null,
    tasks: models.tasks ?? null
  });
}

buildTraceabilityLinks({
  requirements: models.requirements ?? null,
  architecture: models.architecture ?? null,
  tasks: models.tasks ?? null
});
```

Построение итогового графа запускать только после появления `models.tasks` и также передавать `models.architecture`.

## 10. Добавить skill для двух локалей

Создать:

```text
locales/en/skills/idea2go-architecture/SKILL.md
locales/en/skills/idea2go-architecture/agents/openai.yaml
locales/ru/skills/idea2go-architecture/SKILL.md
locales/ru/skills/idea2go-architecture/agents/openai.yaml
```

Оба `SKILL.md` должны иметь locale-neutral имя во frontmatter:

```yaml
---
name: idea2go-architecture
description: ...
---
```

Установленные skills находятся в `.agents/skills/idea2go-*`, ресурсы — в `.agents/idea2go/`. Исходные runtime-модули остаются в `common/plugin/runtime/`.

Сохранить структуру существующих Idea2Go skills, включая маркеры пользовательского блока:

```markdown
<!-- USER-EDITABLE:START -->
...
<!-- USER-EDITABLE:END -->
```

Installer tests проверяют наличие этих маркеров у каждого установленного skill создания артефакта; универсальным decision skill они не нужны.

Skill должен явно требовать:

1. Прочитать `.agents/STATUS.json`.
2. Проверить `currentStage === "architecture"`.
3. Проверить, что `idea` и `requirements` имеют состояние `approved`, а `architecture` — `draft`.
4. Прочитать `docs/IDEA.md`, `docs/REQUIREMENTS.md` и установленный `.agents/idea2go/templates/architecture.md`.
5. Сохранить существующие стабильные `ARC-*`, не перенумеровывать их и не переиспользовать известные удалённые ID. Пропуски допустимы; новые номера должны превышать и наибольший номер текущего черновика, и сохранённый `registry.maxIssued` этапа. Runtime запрещает повторное использование зарегистрированных `retiredIds`, но не хранит полную историю удаления и повторного использования ID до первого утверждения и не гарантирует детерминированную проверку такой истории.
6. Связать каждое архитектурное решение с существующими `REQ-*` и обеспечить покрытие всех требований.
7. Записывать только `docs/ARCHITECTURE.md`.
8. Не менять `.agents/**`, предыдущие артефакты, `docs/TASKS.md` или исходный код.
9. Не менять состояние процесса и не выводить подтверждение из разговора.
10. В результате напоминать о явных вызовах `$idea2go-approve` и `$idea2go-reject`.

В обоих `agents/openai.yaml` отключить неявный запуск:

```yaml
interface:
  display_name: "Idea2Go Architecture"
  short_description: "Derive architecture decisions from approved requirements"
  brand_color: "#D97706"

policy:
  allow_implicit_invocation: false
```

Русский файл может локализовать `display_name` и `short_description`, но имя директории и skill остаются `idea2go-architecture`.

## 11. Обновить соседние skills

Изменить `idea2go-tasks` в обеих локалях:

- предусловия должны требовать `architecture.state === "approved"`;
- входные данные должны включать `docs/ARCHITECTURE.md`;
- задачи должны ссылаться на `ARC-*` и сообщать вычисленные `REQ-*`/`EXP-*`;
- все `ARC-*` должны быть покрыты задачами;
- запрет на изменение предыдущих артефактов должен включать `docs/ARCHITECTURE.md`.

В `idea2go-requirements` желательно явно запретить создание `ARCHITECTURE.md`, так же как сейчас запрещено преждевременное создание задач. Это не заменяет filesystem hook, но делает инструкции согласованными.

Skills этапа `idea` менять необязательно, если их текст не перечисляет все последующие этапы. Любые такие перечисления нужно обновить.

## 12. Обновить команды, UI и установочную справку

### 12.1. Parser команд

`$idea2go-approve` и `$idea2go-reject` без аргумента используют `STATUS.json.currentStage`. Дополнительный аргумент `$idea2go-reject <stage>` открывает указанный approved-этап для пересмотра, поэтому добавить `architecture` в закрытый список допустимых аргументов.

Обновить [`common/plugin/runtime/command-parser.mjs`](common/plugin/runtime/command-parser.mjs), сообщения о грамматике и обе локали существующего reject skill. Сохранить аргументы пересмотра в квалифицированной форме `$idea2go-workflow:idea2go-reject architecture`. Approve по-прежнему не принимает аргументов. Тесты контроллера должны подтвердить последовательное утверждение всех четырёх этапов и пересмотр `architecture`: последующие этапы блокируются, история ID сохраняется, approvalDigest очищается, связи с ними удаляются из TRACE.

### 12.2. Установка, манифест дистрибутива и справка

Обновить:

- [`installer-lib.mjs`](installer-lib.mjs): добавить `architecture` в `SKILL_NAMES`, чтобы skill копировался в `.agents/skills/idea2go-architecture` и проверялся при preflight;
- [`package.json`](package.json): release-версию пакета;
- [`install.mjs`](install.mjs): обе последовательности этапов, список skills и подсказку после `requirements`;
- [`README.md`](README.md): возможности, порядок работы и граф префиксов;
- [`ARCHITECTURE.md`](ARCHITECTURE.md): количество этапов, таблицу артефактов, data flow, traceability и известные ограничения.

Файлы `messages/messages.json` уже форматируют текущий stage, skill и artifact через placeholders. Их структура не требует изменения, если не добавляется новая специальная формулировка.

## 13. Что должно заработать без изменения runtime-кода

После корректного обновления workflow следующие компоненты уже являются общими:

| Компонент | Почему изменение не требуется |
|---|---|
| `state-machine.mjs` | При `approve` читает `workflowStage.nextStage`. |
| `status-store.mjs` | Проверяет порядок этапов циклом по `workflow.stages`. |
| `controller.mjs` | Находит текущий/следующий этап по workflow; удаление trace-ссылок при reject также основано на порядке. |
| `pre-tool-use.mjs` | Разрешает запись только в `artifact` текущего draft-этапа. |
| `identity-registry.mjs` | Проверяет ID по `entityPrefix` текущего этапа. |
| `trace-store.mjs` | Вычисляет допустимые пары соседних префиксов из workflow. |
| `workflow.schema.json` | Уже принимает произвольный корректный stage ID, skill, пути и префикс. |
| `trace.schema.json` | Уже принимает любой префикс вида `[A-Z][A-Z0-9]*`. |
| `installer-lib.mjs` | Копирует новые schemas/workflow/templates в `.agents/idea2go`; список устанавливаемых skills `SKILL_NAMES` обновляется отдельно. |

Изменять эти компоненты нужно только если новый этап требует иной логики перехода, отдельной политики записи или несоседних trace-связей.

## 14. Обновить тестовые fixtures и тесты

### 14.1. Fixtures

В [`tests/helpers.mjs`](tests/helpers.mjs):

- добавить `VALID_ARCHITECTURE_EN` с `ARC-001 -> REQ-001`;
- обновить `VALID_TASKS_EN`: добавить `ARC-001`, сохранив транзитивные `REQ-001` и `EXP-001`;
- добавить русскую fixture, если новый parser проверяется через русскую локаль.

### 14.2. Обязательные тестовые сценарии

Обновить или добавить проверки:

| Файл | Что проверить |
|---|---|
| `tests/command-parser.test.mjs` | Decision skills принимаются без аргумента; reject также принимает один допустимый этап для пересмотра в короткой и квалифицированной формах. Approve с аргументом отклоняется. |
| `tests/state-machine.test.mjs` | Approval `requirements` открывает только `architecture`; approval `architecture` открывает только `tasks`. |
| `tests/status-store.test.mjs` | STATUS.json без `architecture` отклоняется; допустимые состояния четырёх этапов принимаются. |
| `tests/traceability.test.mjs` | Полный граф `EXP → REQ → ARC → TASK`, висячие ссылки, неверные транзитивные множества и отсутствие покрытия. |
| `tests/trace-store.test.mjs` | `REQ → ARC` и `ARC → TASK` разрешены; `REQ → TASK` и `EXP → ARC` отклоняются. |
| `tests/controller.test.mjs` | Полный happy path, approve/reject `architecture`, approval digest и сохранение только утверждённых ссылок после reject. |
| `tests/hooks.test.mjs` | После approval `requirements` разрешён только `docs/ARCHITECTURE.md`; после approval `architecture` — только `docs/TASKS.md`. |
| `tests/installer.test.mjs` | Оба locale-варианта содержат новый skill, metadata и template. |
| `tests/integration/codex-cli.test.mjs` | Codex видит `idea2go-architecture`; hook принимает команды нового этапа. |
| `tests/install-script.test.mjs` | Post-install help показывает `idea -> requirements -> architecture -> tasks`. |

Полный успешный проход теперь содержит четыре смены состояния:

```text
$idea2go-approve  # idea
$idea2go-approve  # requirements
$idea2go-approve  # architecture
$idea2go-approve  # tasks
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
  "schemaVersion": 1,
  "links": [
    { "source": "ARC-001", "target": "TASK-001" },
    { "source": "EXP-001", "target": "REQ-001" },
    { "source": "REQ-001", "target": "ARC-001" }
  ]
}
```

Такой порядок соответствует текущей лексикографической сортировке `buildTraceabilityLinks()`. Проверка сохранённого графа не зависит от порядка элементов.

## 15. Проверить результат

Запустить:

```bash
bun test
```

Добавить новые файлы в Git tracking, учесть удалённые файлы в индексе и обновить `bun run manifest:update` из итогового дерева. В манифесте не должно быть plugin manifest или marketplace. Повторить `bun test` после генерации манифеста.

Затем проверить, что не остались устаревшие списки и связи:

```bash
rg -n 'idea -> requirements -> tasks|EXP.*REQ.*TASK|REQ-001.*TASK-001' \
  README.md ARCHITECTURE.md install.mjs common locales tests
```

Каждое совпадение нужно просмотреть вручную: некоторые упоминания могут быть частью исторического теста или объяснения, но пользовательская документация и ожидаемые trace-рёбра должны отражать новый порядок.

Критерии готовности:

- свежая установка создаёт STATUS.json с четырьмя этапами и путями к их артефактам;
- `$idea2go-approve` при `currentStage === "requirements"` открывает `architecture`, а не `tasks`;
- filesystem hook разрешает редактировать только `docs/ARCHITECTURE.md` во время `architecture.draft`;
- approve архитектуры проверяет schema, `REQ-*` ссылки, стабильность `ARC-*` и покрытие требований;
- approval архитектуры замораживает `ARCHITECTURE.md` и открывает `tasks`;
- approve задач проверяет полный транзитивный граф;
- `TRACE.json` содержит только соседние рёбра;
- английская и русская установки содержат одинаковый runtime и локализованные skill/template;
- все unit, hook, installer и Codex CLI integration tests проходят.

## 16. Учесть уже установленные проекты

Эта инструкция непосредственно покрывает исходники расширения и **новые установки**. Текущий installer работает только в режиме create-only и не перезаписывает собственные установленные пути. Чужие skills в `.agents/skills/` допускаются.

Если вручную подключить новую версию ресурсов к старому проекту, старый `.agents/STATUS.json` не будет содержать `architecture` и перестанет соответствовать workflow. Простое изменение `workflow.json` без миграции поэтому небезопасно.

Для поддержки существующих проектов нужен отдельный upgrade/migration механизм. Он должен как минимум:

1. Заблокировать параллельные переходы через `STATUS.json.lock`.
2. Проверить старую schema/revision и целостность всех frozen-артефактов.
3. Добавить registry этапа `architecture`.
4. Определить политику для проектов, уже дошедших до `tasks`:
   - до начала `tasks` можно открыть `architecture` и оставить `tasks` locked;
   - для `tasks.draft` нужно решить, что делать с уже созданным `TASKS.md`;
   - `tasks.approved` нельзя молча открывать для пересмотра: существующий `$idea2go-reject tasks` требует явного решения пользователя и не является миграцией топологии процесса.
5. Перестроить `TRACE.json` при approve `ARCHITECTURE.md`.
6. Записать новый STATUS.json атомарно и увеличить revision по определённому миграционному правилу.
7. Обновить версии форматов, если требуется отличать старую и новую топологию.

До появления такого механизма новую топологию следует проверять на чистых временных проектах и устанавливать только в новые проекты.

Проверять новую установку в отдельном временном проекте и изолированном профиле Codex. После установки открыть новую сессию, проверить доверие к проекту и через `/hooks` разрешить определения `UserPromptSubmit` и `PreToolUse` из `.codex/hooks.json`. Автоматическое доверие не добавляется. Команды hooks содержат абсолютные пути к Bun и `.agents/idea2go/runtime/`; после перемещения проекта их нужно обновить и снова проверить доверие. Для запуска Codex из подкаталога нужен Git-проект; без Git запускать сессию в установленном корне.

При переходе со старого локального plugin-формата сначала сохранить STATUS, TRACE и документы и отключить старый Idea2Go plugin в используемом профиле. Старые и новые hooks не должны быть активны одновременно: одна команда может обработаться дважды. Установщик не меняет глобальную регистрацию и отказывается от автоматической миграции. Подробный ручной переход описан в [README.md](README.md); механизмы обнаружения — в официальных [skills](https://learn.chatgpt.com/docs/build-skills) и [hooks](https://learn.chatgpt.com/docs/hooks).
