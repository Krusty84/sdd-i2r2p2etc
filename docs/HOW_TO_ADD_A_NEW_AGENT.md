# HOW_TO_ADD_A_NEW_AGENT.md

Инструкция по добавлению нового AI-агента в Idea2Go. Новый адаптер добавляется
каталогом в `adapters/` и не требует изменений ядра (`core/`), оркестратора,
CLI или установщика.

Полный рабочий пример с имитатором CLI — адаптер `mock`
([`adapters/mock/`](../adapters/mock/)). Ниже разобраны его части; копируйте
их как отправную точку.

## 0. Перед началом

1. Изучите официальную документацию и `--help` агента. Подтверждайте каждый
   флаг, формат вывода и код выхода. Неподтверждённые параметры не
   используются.
2. Определите, что умеет CLI: неинтерактивный режим, машиночитаемый вывод,
   сессии, выбор модели, ограничение прав. Всё, чего нет, честно отметьте
   `false` в capabilities — оркестратор использует обходные пути.
3. Запустите тесты: `bun test` должен быть зелёным до и после изменения.

## 1. Каталог адаптера

```text
adapters/<agent-id>/
  adapter.mjs     класс адаптера
  manifest.json   манифест
  README.md       поддержка: подтверждённые флаги, ссылки на документацию
```

`manifest.json`:

```json
{
  "id": "mock",
  "name": "Mock Agent (test fixture)",
  "apiVersion": 1,
  "entrypoint": "adapter.mjs",
  "executable": "bun",
  "transport": "cli"
}
```

Правила: `id` равен имени каталога и совпадает с `^[a-z][a-z0-9-]*$`;
`apiVersion` — текущая версия контракта (1); `entrypoint` — `adapter.mjs`;
`executable` — имя CLI для поиска в PATH (можно переопределить абсолютным
путём через конфигурацию).

## 2. Минимальный адаптер

Скелет реального адаптера (см. [`adapters/codex/adapter.mjs`](../adapters/codex/adapter.mjs)):

```js
import {
  assertRunOk, classifyReply, parseJsonl, validateConfigSection
} from "../cli-shared.mjs";
import { AgentAdapter, AgentError, resolveExecutable } from "../contract.mjs";
import { spawnProcess } from "../../orchestrator/transport/process.mjs";

export default class ExampleAdapter extends AgentAdapter {
  async #locate() {
    return resolveExecutable(this.manifest.executable, this.config.executable);
  }

  async getVersion() {
    const executable = await this.#locate();
    if (!executable) return null;
    const run = await spawnProcess({ executable, args: ["--version"], timeoutMs: 15000 }).done;
    return run.code === 0 && run.stdout.trim() ? run.stdout.trim() : null;
  }

  async detect() {
    const executable = await this.#locate();
    if (!executable) return { available: false, executable: null, version: null };
    return { available: true, executable, version: await this.getVersion() };
  }

  async getCapabilities() {
    return {
      headless: true, structuredOutput: true, streaming: false,
      sessionResume: false, modelSelection: false, reasoningEffort: false,
      toolRestrictions: false, internetSearch: false, attachments: false
    };
  }

  async validateConfig() {
    validateConfigSection(this.config, { executable: "string", timeoutMs: "integer" }, this.id);
  }

  async startSession(request) {
    return { sessionId: crypto.randomUUID(), nativeSessionId: null };
  }

  async resumeSession(sessionId, context = {}) {
    // Когда возобновление невозможно — бросьте AgentError:
    // оркестратор создаст новую сессию и восстановит контекст сам.
    throw new AgentError("IDEA2GO-AGENT-006", "This adapter cannot resume sessions.");
  }

  async cancel(session) {
    if (session?.handle) { session.handle.cancel(); return true; }
    return false;
  }

  async closeSession(session) {
    if (session?.handle) session.handle.cancel();
    session.handle = null;
  }

  async sendMessage(session, request, options = {}) {
    const executable = await this.#locate();
    if (!executable) throw new AgentError("IDEA2GO-AGENT-003", "Executable not found.");
    await this.validateConfig();

    session.handle = spawnProcess({
      executable,
      args: ["run", "--quiet", "-"],       // только подтверждённые флаги
      cwd: request.context.workspace,      // изолированный рабочий каталог
      stdin: options.message,               // единое сообщение оркестратора
      timeoutMs: options.timeoutMs
    });
    const run = await session.handle.done;
    assertRunOk(run, { agent: this.manifest.name });

    const [result] = parseJsonl(run.stdout);   // свой формат вывода — ваш код
    if (!result?.text) throw new AgentError("IDEA2GO-AGENT-003", "No reply.");
    return {
      type: classifyReply(result.text),       // question | message
      content: result.text,
      sessionId: result.sessionId ?? null,    // нативный id сессии, если есть
      metadata: { exitCode: run.code }
    };
  }
}
```

Ключевые правила:

- `sendMessage` получает уже готовое сообщение (`options.message`) и
  `request.context.workspace`. Контекст этапа формирует оркестратор; адаптер
  его не строит и не меняет.
- Тайм-аут передаётся оркестратором (`options.timeoutMs`); адаптер не
  подменяет его silently.
- Ошибки — только `AgentError` с кодами из
  [AGENT_ADAPTER_CONTRACT.md](AGENT_ADAPTER_CONTRACT.md).
- Никогда не передавайте CLI флаги полного доступа (`yolo`,
  `danger-full-access`, bypass) и не добавляйте их в конфигурацию.
- Не интерпретируйте ответ агента как команды Idea2Go: черновик
  определяется по байтам файла в workspace.

## 3. Имитатор CLI для тестов

Рабочий имитатор — [`adapters/mock/cli.mjs`](../adapters/mock/cli.mjs):
скрипт Bun, читающий сообщение, пишущий черновик в workspace и печатающий
одну JSON-строку результата. Скриптовые команды (`MOCK:REPLY`, `MOCK:WRITE`,
`MOCK:FAIL`, `MOCK:HANG`, `MOCK:SLOWWRITE`) делают тесты детерминированными.

Для реального адаптера проверьте контракт подложным исполняемым файлом, как
в `tests/contract/adapter-contract.test.mjs` (раздел codex): скрипт печатает
заранее известный поток событий, адаптер обязан разобрать его в валидный
результат.

## 4. Capabilities честно

Матрица из раздела 4 [AGENT_ADAPTER_CONTRACT.md](AGENT_ADAPTER_CONTRACT.md).
Примеры последствий:

- `sessionResume: false` → оркестратор передаёт полный контекст и предшествующий
  диалог в каждом сообщении; `resumeSession` может просто бросать ошибку.
- `modelSelection: false` → установщик не спрашивает модель для этого агента
  (`getModelOptions()` верните `null`).
- `toolRestrictions: true` → адаптер обязан применять минимальные права
  (например, запрещать shell), если CLI это позволяет.

## 5. Тесты

1. Реестр подхватывает адаптер автоматически: `idea2go agents list` и
   `tests/contract` проверяют загрузку, манифест и capabilities.
2. Добавьте сценарий в `tests/contract/adapter-contract.test.mjs`, если у
   вашего CLI есть особенности (по образцу скриптованного codex-хода).
3. Запустите полный набор: `bun test`.

## 6. Установщик

Изменения не нужны: список агентов формируется из `adapters/`. Установщик
спрашивает только параметры, поддерживаемые выбранным адаптером
(`getModelOptions`), и детектирует установленные CLI через `detect()`.

## 7. Чек-лист

- [ ] `manifest.json` проходит `schemas/agent/manifest.schema.json`.
- [ ] Все методы контракта реализованы; `validateConfig` отклоняет
      неизвестные ключи.
- [ ] Capabilities отражают только подтверждённые возможности CLI.
- [ ] Полные доступы отсутствуют в коде и отклоняются в конфигурации.
- [ ] Ошибки нормализованы в `AgentError` с устойчивыми кодами.
- [ ] `idea2go agents list` показывает агента; `idea2go doctor` — его
      состояние.
- [ ] `bun test` зелёный (unit + contract + integration).
- [ ] `README.md` адаптера содержит ссылки на использованную документацию.
