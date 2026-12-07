# План: поддержка DeepSeek Harness в omp-spec-kit

> **4.0.2 update:** the binding store described below is superseded. All hosts, including DSH, now read the single user-level `omp-spec-kit/config.json` keyed by Git origin; `~/.agents/omp-spec-kit/projects.json` and repo-local `.omp-spec-kit/project.json` are migration inputs only and are deleted after a successful copy. See CHANGELOG 4.0.2.

Статус: **реализовано и установлено в Desktop-профиль; live-проверка P6 закрыта частично**. DSH-слой добавлен в основной пакет `omp-spec-kit`; OMP/Claude-контракт расширен только каталогом `dsh/` и manifest-полями. Остались UI-клик путь Plugins → Add plugin и macOS/Linux.
Хост: DeepSeek Harness `0.2.2-rc.5` (Cordis `4.1.0`, Node 24, ESM).
Upstream-пакет: `omp-spec-kit@4.0.1` (OMP-расширение + Claude Code плагин).
Каноническая спека: `dsh-support` в registry проекта `stgmt/omp-spec-kit`, ветка `spec-dsh-support`.
Источники: handoff от 2026-12-06, спека порта `2026-12-06-spec-kit-dsh-support.md`, исследование платформы DSH (§16 MCP, §17 skill roots), код DSH `0.2.2-rc.5`.

## 1. Проблема

`omp-spec-kit` даёт агенту ограниченный доступ к спецификациям проекта: восемь read-only MCP-инструментов и один транзакционный `spec_patch`. Сегодня пакет работает только там, где хост понимает его упаковку:

- OMP-расширение регистрирует гейт `.specs` и читает `<workspace>/.omp-spec-kit/project.json`;
- Claude Code читает `.mcp.json`, `hooks/` и `skills/`;
- registry — внешний Streamable HTTP сервер, который пакет не содержит.

DSH не запускает OMP-расширения и не читает пакетный `.mcp.json`: его MCP — это config row `@deepseek-ai/dsh-mcp-client`, а не файл в пакете. Поэтому в DSH не появляются девять инструментов, не работает гейт, а три скилла ссылаются на сырые имена `spec_*`, которых хост не выставляет (модель видит `mcp__omp-spec-kit__spec_*`).

Разрыв не в MCP: DSH умеет Streamable HTTP. Разрыв в окружающем контракте — неймспейсинг инструментов, гейт доступа, выбор проекта и setup-диагностика.

## 2. Целевая картина

Основной пакет `omp-spec-kit` с DSH-слоем `dsh/`, который:

- вставляет MCP client row для внешнего registry;
- регистрирует гейт `.specs` на `tools/pre-execute`;
- публикует выбранный проект в контекст сессии и требует явный `project` (или `gitRepository`) в spec-вызовах, потому что DSH запрещает переписывать аргументы;
- хранит binding в `~/.agents`, читает legacy-источники только на чтение;
- регистрирует три скилла из пакета и маппит в их тексте сырые имена на `mcp__omp-spec-kit__*`;
- даёт `spec-kit-doctor`, `spec-kit-bind`, `spec-kit-unbind` и пишет диагностику в лог;
- не содержит MCP-сервер, corpus и YouTrack-код.

```text
DSH profile
  ├─ @deepseek-ai/dsh-mcp-client  (row: serverName=omp-spec-kit, streamable-http)
  │     └─ внешний registry /mcp  ──►  девять MCP tools
  ├─ omp-spec-kit/dsh/gate        (tools/pre-execute: classifier + PROJECT_REQUIRED)
  ├─ omp-spec-kit/dsh/session     (agent/created: binding context + log diagnostics)
  ├─ omp-spec-kit/dsh/skills      (ctx.skills.register: 3 runtime skills с маппингом имён)
  └─ omp-spec-kit/dsh/doctor      (ctx.commands.register: doctor/bind/unbind)
```

## 3. Пользовательские истории

1. Как DSH-пользователь, я вижу девять spec-инструментов в профиле и работаю со спецификациями без переключения на OMP.
2. URL registry и токен настраиваются один раз в профиле/credential store, а не в каждой сессии.
3. Токен читается из credential store и не попадает в конфиг-файлы и логи.
4. Spec-вызов определяет проект по текущему workspace, поэтому два репозитория не смешивают спецификации.
5. Несвязанный workspace даёт понятный `PROJECT_REQUIRED`, а не пустой результат.
6. Binding хранится в `~/.agents`, поэтому в репозитории не появляется новый каталог `.omp-spec-kit`.
7. Старый repository-local binding продолжает работать при миграции.
8. Прямой read/write `.specs` блокируется: байты спецификаций меняются только через hash-checked `spec_patch`.
9. Блокировка — policy-denial с actionable reason, чтобы модель могла восстановиться.
10. Shell-команды, не касающиеся spec, проходят без изменений.
11. Три spec-скилла указывают на реальные DSH-имена инструментов.
12. Скиллы регистрируются из пакета, а не копируются в home, поэтому обновление пакета не оставляет устаревшие инструкции.
13. Setup-диагностика при отсутствии registry или binding позволяет починить конфигурацию до первого spec-вызова.
14. Headless-прогон получает те же гейт и инструменты без UI.
15. MCP-сервер остаётся внешним registry; упаковка хоста не вбирает его код.
16. Порт переиспользует upstream-классификатор и правила рендеринга: OMP и DSH принимают одинаковые allow/deny решения.
17. E2E-тест против stub MCP-сервера проверяет tool sync, auth headers и гейт без YouTrack.
18. Repository hygiene сохраняется: ни binding, ни лог не появляются в workspace.

## 4. Решения

### 4.1. Основной пакет несёт DSH-слой

Решение (B): установка или обновление `omp-spec-kit` должна доставлять и DSH. Поэтому `plugins/omp-spec-kit` объявляет `dsh.bundle.patch` и `engines.dsh`, а сгенерированный слой лежит в `plugins/omp-spec-kit/dsh/`:

- `dsh/cordis.patch.yml` — те же row'ы, но имена `omp-spec-kit/dsh/*`;
- `dsh/lib/`, `dsh/upstream/`, `dsh/skills/` — те же байты, что в compatibility-пакете;
- `dsh/manifest.json` — точный список и sha256 каждого файла слоя.

`scripts/verify-package.mjs` расширен **ровно** под этот слой: точный список файлов и каталогов `dsh/`, ключи `exports`, `dsh`, `engines.dsh`, sha256 из `dsh/manifest.json`. OMP/Claude-payload не ослаблен: `.mcp.json`, hooks, dist, skills и `omp.extensions` проверяются как раньше.

`hosts/dsh/omp-spec-kit-dsh` остаётся **deprecated compatibility wrapper** для уже установленных профилей; каноническая установка — `omp-spec-kit`. Оба пакета генерируются из одного `src/` и `plugins/omp-spec-kit/skills/*`.

Копируется не «только classifier», а весь локальный граф его импортов: 30 модулей, включая `adapters/tool-contracts.js`, `authoring/transactions.js` и парсеры `kernel/` (они нужны classifier-у транзитивно). Байты остаются равны `src/`; `dsh/upstream/manifest.json` фиксирует `upstreamVersion` и sha256 каждого файла.

### 4.2. MCP — config row, а не код

`cordis.patch.yml` вставляет `@deepseek-ai/dsh-mcp-client`:

```yaml
- id: mcp-omp-spec-kit
  name: '@deepseek-ai/dsh-mcp-client'
  inject: [credentials]
  config:
    serverName: omp-spec-kit
    transport: streamable-http
    url: '${credential:OMP_SPEC_REGISTRY_URL}'
    headers:
      Authorization: 'Bearer ${credential:OMP_SPEC_REGISTRY_TOKEN}'
    expandTemplates: true
    startupTimeoutMs: 10000
    toolCallTimeoutMs: 60000
    failOnStartupError: false
```

`expandTemplates: true` резолвит `${credential:...}` через credential store (локальный провайдер также читает env) и редактирует значения в диагностике. URL — не секрет, но он тоже хранится как ref, чтобы профиль не зависел от env-раскладки. Пользователь может переопределить row по `id` в профиле, если нужен литеральный URL. `inject: [credentials]` обязателен: без него `@deepseek-ai/dsh-mcp-client` конструируется до появления credential provider и падает с «MCP credential templates require a credentials provider» (проверено на 0.2.2-rc.5). Headless-профиль штатно отключает интерактивный store, поэтому бандл отдельной строкой восстанавливает row `credentials` по `id` с `disabled: false`; локальный provider всё равно читает inherited env.

`serverName` — `omp-spec-kit`, поэтому имена ровно `mcp__omp-spec-kit__<rawName>`. Прокси-оговорка upstream сохраняется: хост registry должен быть в `NO_PROXY`.

DSH не читает `.mcp.json`; отсутствие row — самая вероятная причина «инструментов нет». Doctor называет row id и `serverName`.

### 4.3. Гейт — `tools/pre-execute`

Гейт переиспользует `classifyToolCall` из `src/enforcement/classifier.js` (копия в `upstream/`) и добавляет DSH-нормализацию:

- `read`, `read_image`, `write`, `edit`, `str_replace_editor`, `grep`, `glob`, `bash`, `pwsh` переводятся в форму классификатора (`pwsh` → `powershell`, `str_replace_editor` → `read`/`edit`);
- `mcp__omp-spec-kit__spec_catalog` переводится в `mcp__omp_spec_kit_spec_catalog` — имя, которое классификатор считает авторизованным семейством;
- прямое короткое имя `spec_catalog` и т.п. блокируется как `UNREGISTERED_AUTHORING_CALL`;
- ошибка классификатора или нормализации даёт `deny` (fail-closed), а не allow;
- hosted-операции (`spec_registry`, `spec_drift`, `spec_claim`, `spec_release`, `spec_branch`, `spec_repo`) распознаются как spec-инструменты: project-independent подмножество проходит, остальные требуют `project`/`gitRepository`, а неизвестное имя `mcp__omp-spec-kit__*` и прямое короткое имя отклоняются;
- `project: null`, пустая строка и пробелы не считаются явным контекстом.

Для spec MCP-вызова без `project`/`gitRepository`/`declaredWorktree` гейт отвечает `PROJECT_REQUIRED` с точной инструкцией: какой `project` или `gitRepository` подставить. Project-independent вызовы (`mcp_preflight`, `spec_registry`, `spec_drift`, `spec_repo` actions `register|bindings|probe`) проходят.

### 4.4. Выбор проекта: binding + контекст, без переписывания аргументов

DSH намеренно не даёт `tools/pre-execute` менять аргументы: они уже залогированы и показаны. Поэтому v1:

1. При `agent/created` (serial, ожидается до первого turn) плагин резолвит workspace и binding.
2. Публикует одно durable context-сообщение с workspace, canonical git repository, выбранным проектом и точной формой аргумента.
3. Модель сама передаёт `project` (предпочтительно) или `gitRepository`.
4. Если не передала — гейт отказывает `PROJECT_REQUIRED` до вызова registry.

Wrapper-инструменты, которые подставляют `project` за модель, — v2: они дублируют девять схем, меняют имена инструментов второй раз и ломают обещание «те же девять tools».

Binding резолвится в порядке:

1. `~/.agents/omp-spec-kit/projects.json` — ключ `git:<canonical repository>`, fallback `dir:<canonical workspace>`;
2. machine-wide config upstream `<OS config>/omp-spec-kit/config.json` → `repositories[<repo>].project` (текущая миграция upstream);
3. legacy `<workspace>/.omp-spec-kit/project.json` (`schema: omp-spec-kit/project-binding@1`), только чтение; для сессии в подкаталоге или worktree дополнительно проверяется Git top-level.

Запись всегда идёт в `~/.agents`; legacy-файл не переписывается. Обновление атомарное (temp + rename) и сериализовано lock-файлом, потому что две сессии могут биндить разные workspace одновременно.

### 4.5. Скиллы — runtime registration с маппингом

`ctx.skills.register()` читает `SKILL.md` из пакета при загрузке, парсит frontmatter и заменяет вхождения сырых имён (девять core и hosted-операции) на `mcp__omp-spec-kit__<name>` в `description`, `whenToUse` и теле. Runtime-скиллы имеют rank 250; в scope каждого агента они регистрируются повторно, поэтому user-level копии (даже в scoped provider) не перекрывают пакетные инструкции и не удаляются автоматически; doctor показывает shadowed. Это обратимое решение; удаление user-копий — отдельная явная операция пользователя.

Три скилла: `spec-inventory`, `spec-elicitation`, `engineering-anti-bike`. Копирование файлов в home не поддерживается: оно разошлось бы с маппингом имён.

### 4.6. Диагностика

`agent/created` синхронно публикует контекст и запускает fail-open проверку; сама диагностика не блокирует создание агента:

- row `mcp-omp-spec-kit`: его наблюдаемый эффект — девять `mcp__omp-spec-kit__*` в `ctx.tools` (внутренний loader-entry из plugin context не адресуется надёжно);
- `OMP_SPEC_REGISTRY_URL` и `OMP_SPEC_REGISTRY_TOKEN` через `ctx.credentials.describe()`;
- binding: источник, проект, repository, legacy-файл;
- зарегистрированы ли три runtime-скилла.

Результат идёт в structured log и в `/spec-kit-doctor`. При отсутствии binding сообщение дублируется в context-сообщении модели. Headless получает лог и гейт; UI-команды в headless могут отсутствовать — это нормально.

### 4.7. Упаковка и версии

- `plugins/omp-spec-kit/package.json`: `dsh.bundle.patch: "./dsh/cordis.patch.yml"`, `engines.dsh: ">=0.2.2-rc.5"`, `exports` на `./dsh/{gate,session,skills,doctor}`; каталог `dsh/` входит в `files`.
- `hosts/dsh/omp-spec-kit-dsh/package.json` — deprecated compatibility wrapper `0.1.0`; не устанавливать вместе с основным пакетом.
- `exports`: `./gate`, `./session`, `./skills`, `./doctor`, `./package.json`.
- `files`: `lib/`, `upstream/`, `skills/`, `cordis.patch.yml`, `README.md`, `LICENSE`.
- Runtime не импортирует DSH-пакеты: только node builtins и относительные модули. Контракт `ctx.*` — это сервисы, а не импорты. Это снимает peer-dependency и pnpm-резолюцию.
- MCP-сервер, corpus, YouTrack и Docker в пакет не входят.

## 5. Фазы

### P0. Контракт и baseline

- Зафиксировать DSH `0.2.2-rc.5` и список девяти tools из `TOOL_CONTRACTS`.
- Проверить, что `classifyToolCall` принимает `mcp__omp_spec_kit_*` и что `spec_patch` остаётся единственным mutating tool.
- Снять baseline: `npm run build && npm run verify` на текущем дереве (до изменений), записать красное.

Приёмка: таблица «что красное до» приложена к PR; DSH-версия и tool names зафиксированы.

### P1. Пакет и MCP row

- `plugins/omp-spec-kit/dsh/{cordis.patch.yml,lib,upstream,skills,manifest.json}`.
- `hosts/dsh/omp-spec-kit-dsh/{package.json,cordis.patch.yml,README.md,LICENSE}` — compatibility wrapper.
- `scripts/build-dsh-bundle.mjs` копирует граф `classifier.js` + `user-config.js` + `repository-identity.js` + `project-id.js` и три скилла, пишет `upstream/manifest.json`.
- `scripts/verify-dsh-bundle.mjs` проверяет exact layout, hashes, patch и отсутствие внешних импортов.

Приёмка: `node scripts/build-dsh-bundle.mjs && node scripts/verify-dsh-bundle.mjs` зелёные; `dsh --profile <temp> --dump-config` показывает row `mcp-omp-spec-kit` и `serverName: omp-spec-kit`.

### P2. Гейт

- `lib/tool-names.js`, `lib/normalize.js`, `lib/gate.js`.
- Таблица: не-spec read проходит; `.specs` read/write блокируется; shell с `.specs` блокируется; shell без него проходит; spec MCP без project — `PROJECT_REQUIRED`; с project — allow; классификатор throw — deny.

Приёмка: unit-таблица и e2e-вызов `ctx.tools.execute` против stub registry.

### P3. Binding и контекст

- `lib/binding.js`: чтение/запись `~/.agents/omp-spec-kit/projects.json`, lock, atomic replace, fallback-цепочка.
- `lib/session.js`: context message, digest, обновление при `working-directory/change`, log-диагностика.

Приёмка: user binding выигрывает; upstream config и legacy читаются; неизвестный workspace даёт `PROJECT_REQUIRED`; в workspace не создаётся ни одного файла (snapshot дерева).

### P4. Скиллы и команды

- `lib/skills.js`: парсинг frontmatter, маппинг всех девяти имён, регистрация трёх скиллов.
- `lib/doctor.js`: `spec-kit-doctor`, `spec-kit-bind`, `spec-kit-unbind`; binding пишется в `~/.agents`.

Приёмка: в зарегистрированном теле нет ни одного сырого `spec_*`; `spec-kit-doctor` показывает row, credentials, binding, skills; bind обновляет контекст.

### P5. E2E против stub MCP

- Stub Streamable HTTP сервер: `initialize`, `tools/list` (9 tools), `tools/call`; проверяет `Authorization: Bearer <token>`.
- Временный DSH-профиль на базе `headless`, установка tarball, запуск probe-плагина.
- Проверки: девять `mcp__omp-spec-kit__*`; auth header; deny `.specs`; `PROJECT_REQUIRED`; allow с `project`; clean `git status`.

Приёмка: один воспроизводимый скрипт, лог приложен.

### P6. Документация и релиз

- README пакета: установка (Desktop Plugins UI / `dsh plugin`), настройка URL/токена, binding, doctor, ограничения.
- Корневой README: секция DSH.
- `CHANGELOG.md`: запись о DSH-пакете.
- Версия DSH-слоя равна версии основного пакета; compatibility wrapper остаётся `0.1.0` и не является канонической установкой.
- Live-чеклист: установка в Desktop через Plugins → Add plugin (абсолютный tarball), девять tools, отказ гейта, binding, чистое дерево, rollback.

## 6. Тесты

| Шов | Что проверяет | Где |
|---|---|---|
| `evaluateToolCall` | таблица allow/deny, `PROJECT_REQUIRED`, fail-closed | `tests/dsh/gate.test.mjs` |
| `resolveProjectBinding` | user > upstream > legacy, canonical keys, отсутствие записи в workspace | `tests/dsh/binding.test.mjs` |
| `mapToolNamesInText` / `loadRuntimeSkills` | все девять имён, три скилла, отсутствие сырых имён | `tests/dsh/skills.test.mjs` |
| `verify-dsh-bundle.mjs` (запускается из теста) | manifest, patch, exports, upstream hashes, exact layout | `tests/dsh/package.test.mjs` |
| `collectDoctorReport` | отсутствие row/credential/binding даёт actionable строки | `tests/dsh/doctor.test.mjs` |
| `apply` (session) | `agent/created` инъекция, digest-обновление, PROJECT_REQUIRED | `tests/dsh/session.test.mjs` |
| DSH + stub MCP | registry sync, auth, gate, project, hygiene | `scripts/dsh-e2e.mjs` через `tests/dsh/e2e.test.mjs` (opt-in) |

Unit-тесты не требуют DSH и `node_modules`: только Node builtins, временные каталоги и `git`. E2E требует установленный DSH и запускается с `DSH_E2E=1`.

## 7. Риски и меры

1. **Ложное чувство защиты.** `tools/pre-execute` — барьер, не песочница; shell-regex обходится так же, как в OMP/Claude. Мера: fail-closed, тесты на формах DSH, серверный `spec_patch` остаётся авторитетом, README прямо говорит «barrier, not sandbox».
2. **Аргументы нельзя переписать.** Модель может забыть `project`; лечится context-сообщением и `PROJECT_REQUIRED`, а не скрытой инъекцией. Мера: точная инструкция в отказе, digest-обновление контекста.
3. **Расхождение копии classifier с `src/`.** Мера: build/verify по sha256, exact file set `dsh/`, CI `git diff --exit-code plugins/omp-spec-kit/dsh hosts/dsh/...`.
4. **Грязное рабочее дерево репозитория.** В `src/` уже идёт миграция project selection на machine-wide config; `dist/` местами отстаёт. Мера: DSH-пакет читает и новый config, и legacy; не пересобирает чужой payload; не делает reset/clean.
5. **Конфликт user-скиллов.** Runtime rank 250 перекрывает user 500, но копии остаются на диске. Мера: doctor показывает shadowed; удаление — явное действие пользователя.
6. **MCP-инструменты появляются не мгновенно.** `failOnStartupError: false`; при недоступном registry tools нет, но сессия жива. Мера: doctor называет row/serverName и credential refs.
7. **Credential ref вместо env.** Если пользователь привык к `OMP_SPEC_REGISTRY_URL` в env, локальный provider всё равно его прочитает; при отсутствии — `waiting-credentials`. Мера: README и doctor.
8. **Версии DSH.** API `0.2.2-rc.5`; `engines.dsh` фиксирует минимум. Мера: e2e на установленной версии, отдельный тест на несовместимость не обещаем.

## 8. Открытые вопросы

- Удалять ли user-копии трёх скиллов автоматически? Решение v1: нет, runtime перекрывает; doctor показывает. Пересмотреть, если каталог начнёт путать пользователей.
- Банить ли project-level `.agents/skills`? Решение v1: не банить; это host-owned дерево, а runtime-скиллы всё равно выигрывают по имени.
- Нужен ли wrapper-tool режим v2? Решать после live-эксплуатации v1: если `PROJECT_REQUIRED` слишком часто мешает, wrapper снова на столе.

## 9. Что не входит

- Реализация/хостинг registry, corpus, YouTrack.
- Портирование Claude `SessionStart`/`PreToolUse` файлов как есть.
- Реализация или хостинг схем девяти MCP-инструментов. Копия `adapters/tool-contracts.js` — транзитивный вход классификатора, а не серверная реализация; она побайтно равна `src/`.
- Wrapper-инструменты с инъекцией `project` (v2).
- Автоматическая миграция содержимого спецификаций или binding-файлов.

## 10. Критерий готовности

DSH-профиль после установки tarball:

1. показывает девять `mcp__omp-spec-kit__*`;
2. подключается с bearer-токеном из credential store;
3. блокирует прямой read/write `.specs` и shell-команды с `.specs`;
4. отдаёт `PROJECT_REQUIRED` для несвязанного workspace и проходит с `project`;
5. не создаёт файлов в workspace;
6. регистрирует три скилла с префиксными именами;
7. `/spec-kit-doctor` объясняет, что настроено, а что нет;
8. e2e против stub MCP зелёный.

## 11. Доказательства на 2026-12-06

Проверено запуском на DSH `0.2.2-rc.5` (Node 24, Electron runtime) и в репозитории:

- `npm run check:dsh` — пакет, patch, exporters, hashes и отсутствие внешних импортов;
- `node --test 'tests/dsh/*.test.mjs'` — 60 тестов: 59 зелёных, e2e-обёртка пропущена без `DSH_E2E=1`;
- Desktop-профиль: основной tarball `omp-spec-kit` установлен как `file:`-dependency, `omp-spec-kit` добавлен в `dsh.profile.bundles`; отчёт: [docs/validation/dsh-main-package-4.0.1.md](../validation/dsh-main-package-3.8.2.md); в живой сессии появились девять `mcp__omp-spec-kit__*`, gate отклонил `.specs`, `PROJECT_REQUIRED` и runtime-скиллы проверены;
- `scripts/dsh-e2e.mjs` — `npm pack` основного пакета (131 файл), установка tarball в реальный headless-профиль, stub Streamable HTTP registry: 9 инструментов, 3 runtime-скилла, bearer-токен дошёл до stub, прямой read `.specs` отклонён, spec-вызов без project отклонён `PROJECT_REQUIRED` с legacy-binding, вызов с project дошёл; после прогона файлы workspace и `git status` не изменились.

Команда e2e:

```text
DSH_E2E=1 DSH_EXE=<DeepSeek Harness.exe> DSH_BIN=<app.asar/dsh/.../bin.js> node scripts/dsh-e2e.mjs
```

Отдельно: `node scripts/version.mjs`, `node scripts/verify-marketplace.mjs` и `node scripts/check-no-root-specs.mjs` зелёные. `node scripts/verify-package.mjs` расширен проверкой `dsh/`, но остаётся красным из-за предсуществующего расхождения: `src/` содержит новые enforcement/kernel-модули, а `plugins/omp-spec-kit/dist` не пересобран. DSH-слой копирует `src/` напрямую; к этому расхождению он отношения не имеет.

Не проверялось в этой сессии: полный `npm run verify` / OMP- и Claude-регрессии (в рабочем дереве нет `node_modules`), Desktop Plugins UI, macOS/Linux. Это остаётся live-чеклистом P6.

## 12. Каноническая спека в registry

Спека создана через registry и доступна как `dsh-support` проекта `stgmt/omp-spec-kit`:

- ветка `spec-dsh-support`, статус `DRAFT`, 14 канонических документов;
- readiness `L3`, 11 requirements / 11 acceptance criteria, blockers нет;
- inventory: `valid: true`, 0 errors, 0 warnings, 0 unresolved references;
- упаковка обновлена под решение (B): FR-1, AC-1.1, README, DESIGN и Gherkin говорят, что DSH-слой едет в основном `omp-spec-kit`; `omp-spec-kit-dsh` — deprecated wrapper. Readiness остаётся L3;
- создание: `spec_patch` intent `createSpec`, затем 14 `replace_document` операций; preview и apply прошли без findings;
- ELICITATION-стоп сработал ровно один раз при первом apply; источники (handoff, план, код, тесты) были прочитаны, блокирующих вопросов не осталось, повтор разрешён и применён.

План в `docs/plans/dsh-integration.md` остаётся инженерным описанием порта; каноническая спека — источник продуктового контракта в registry.