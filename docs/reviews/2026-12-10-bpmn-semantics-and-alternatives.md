# BPMN, его расширения и альтернативы: что уже изобретено

Дата: 2026-12-10. Статус: исследовательская заметка, не требование. Она отвечает на вопрос владельца «есть что-то лучше BPMN, есть ли готовые расширения и можно ли хранить Gherkin-поведение прямо в BPMN» и не меняет уже принятое решение (BPMN-модель на каждую спеку, ссылки в `bpmn:extensionElements`, Gherkin — источник истины о поведении).

## Вопрос и короткий ответ

1. **«Лучше BPMN» в абсолюте нет.** Каждая альтернатива сильнее ровно в одном измерении (анализ, исполнение, иерархия состояний, декларативные правила) и слабее в остальных; бизнес-читаемость + зрелая экосистема + стабильные ID остаются за BPMN.
2. **Штатные способы усилить семантику — не расширения, а соседние нотации OMG:** DMN (решения и правила) и CMMN (кейсы). DMN прямо спозиционирован как «usable alongside BPMN»; в XSD CMMN `definitions` объявлены элементы `process` и `decision`.
3. **Точка расширения в BPMN одна и она штатная:** `BaseElement.extensionElements` плюс атрибуты в чужом namespace. Ею массово пользуются Camunda 7/8, Flowable, академические профили (например SecBPMN2). Расширение не становится семантикой стандарта: другие инструменты его не видят.
4. **Готового BPMN ↔ Gherkin нет.** Два GitHub-репозитория с такими именами — пустые копии примера bpmn-js modeler, кода про Gherkin в них нет; в npm по запросу «bpmn gherkin» конвертера нет; в метаданных arXiv 0 работ с BPMN и Gherkin одновременно.
5. **Изобретены компоненты, а не склейка:** BDD-тесты процесса в коде (Camunda Platform Scenario), покрытие выполнения (Camunda Coverage Generation), симуляция токенов (bpmn-js-token-simulation), model-based testing для statecharts (XState, fast-check, Hypothesis).
6. **Нативно в BPMN можно хранить путь токена, но не «пример».** Стандарт не даёт ни конкретных значений данных, ни ожидаемого наблюдаемого результата, ни Given/When/Then; `DataObject`/`DataStore` в Camunda 8 поддержаны «for modeling purposes only».
7. **Обратный маппинг теряет больше, чем прямой:** Gherkin — линейный пример, из него не восстанавливаются параллельность, таймеры, пулы/роли, граничные ошибки и циклы без обогащения метаданными.
8. **Двустороннее соответствие без потерь невозможно.** Реалистичная схема — то, что уже решено: BPMN как модель путей, Gherkin как утверждённые примеры, трассировка по ID, генератор — только черновик.

## Что значит «семантика»

«Семантика» здесь — не одно свойство, а пять разных, и спор «BPMN vs X» почти всегда про разные строки этой таблицы.

| Уровень | Что задаёт | BPMN 2.0.2 | Gherkin |
|---|---|---|---|
| Структура | элементы, связи, адресуемые ID | да, метамодель + XSD | нет: только текст и теги |
| Токеновая семантика | когда срабатывает шлюз, что ждёт событие, где создаётся/уничтожается токен | нормативно в OMG, но «common executable» — подмножество | нет: смысл даёт раннер и step definitions |
| Данные и правила | значения, условия, решения | частично: conditions, data objects; правила выносятся в DMN | нет: значения живут в шагах и коде |
| Формальная верифицируемость | доказуемые свойства (soundness, достижимость) | не входит в стандарт; только через перевод в Petri-сети и др. | нет |
| Исполнение | реальный движок с состоянием и ретраями | подмножество + вендорские расширения | через реализацию шагов |

Практический вывод: BPMN проигрывает не по «семантике» вообще, а по формальной верифицируемости и по данным; выигрывает по структуре, читаемости и адресуемости.

## Альтернативы BPMN

| Нотация / язык | Происхождение | Формальная семантика | Исполнение | Анализ | Зрелость, лицензия | Вердикт для нас |
|---|---|---|---|---|---|---|
| CMMN 1.1 | OMG, formal, декабрь 2016 | жизненный цикл кейса, sentries, дискреционные элементы; не поток токенов | мало движков (модуль CMMN есть в Flowable) | слабый | OMG, RF-RAND | дополнение для кейсов, не замена |
| DMN 1.5 / 1.6 | OMG: 1.5 — август 2024, 1.6 — сентябрь 2026, 1.7 beta | FEEL, таблицы решений: правила перечислимы | много движков (Camunda и др.) | проверка полноты/пересечений таблиц | OMG, зрелая | **дополнение №1**: условия шлюзов как таблица, а не подписи |
| Declare / MP-DECLARE | декларативные ограничения над трассами | LTL/автоматы над событиями | нет: это ограничения, не поток | conformance checking, discovery | `ivanDonadello/Declare4Py`: Python, 37★, push 2026-12-01; лицензия не задекларирована (ни GitHub, ни PyPI), последний релиз PyPI — 2.2.0 (2023-09-27) | идеи для «правил», не формат процесса |
| DCR Graphs | динамические condition-response графы | формальная (автоматы) | OSS-движок `dcrwork/ProcessEngine` (AGPL-3.0, 2★, последний push 2016) — мёртв; живой продукт коммерческий | хороший | низкая для OSS | не для нас |
| Petri-сети / workflow nets, YAWL | теория workflow-паттернов, soundness | самая сильная: достижимость, ограниченность, soundness | YAWL — LGPL-3.0, 119★, push 2026-11-24 | эталонный | зрелая академическая | справочник по верификации, не формат спеки |
| Statecharts: Harel, UML 2.5, SCXML, XState | Harel; SCXML — W3C Recommendation 1 сентября 2015; XState MIT, 30.6k★ | иерархия, параллельные регионы, history — формально определены | да (SCXML-процессоры, XState) | достижимость состояний | высокая | лучше BPMN для «состояний», хуже для «работы и ролей» |
| Process algebras: CSP, π-calculus, mCRL2 | теория конкурентных процессов | сильная, model checking | ограниченное | очень сильный | академическая | не для бизнес-читателя |
| Open Workflow DSL (ex-Serverless Workflow) | CNCF sandbox с 2020, теги до v1.1.0, Apache-2.0 | императивный DSL, не граф | рантаймы (SonataFlow и др.) | слабый | активная | не заменяет: нет бизнес-модели и трассировки |
| Amazon States Language | AWS Step Functions, JSON, `.asl.json` | состояния Task/Choice/Fail, JSONata | только AWS | слабый | зрелая, проприетарная | не для нас |
| Temporal / Cadence | durable execution, «workflow as code» | семантика в коде и SDK | сильнейшее (ретраи, таймеры, сигналы) | по коду | зрелая | показывает, куда уходит исполнение, но модели для бизнеса нет |
| BPSim 1.0, UTP 2, SBVR | OMG | параметры симуляции / тест-модели / бизнес-правила | частично | зависит от инструмента | **не проверено** (страницы OMG отдали 404) | пока вне рассмотрения |

**Вывод.** Строго «лучше» нет: есть trade-off «читаемость и экосистема» против «формальной строгости». Нашу задачу реально усиливают три вещи, и ни одна не требует менять нотацию: (1) DMN-таблица для условий шлюзов вместо прозы на стрелках; (2) необязательная проверка модели переводом в workflow net, если когда-нибудь понадобится soundness; (3) statecharts/SCXML — только если появятся спеки про состояния, а не про работу. Исполняемый BPMN (Camunda) — не «более семантичный BPMN», а другой язык: модели и расширения Camunda 7 и Camunda 8 несовместимы, перенос требует отдельной миграции (`camunda-7-to-8-migration-tooling`).

## Расширения BPMN: что дают и чего не дают

| Механизм | Кто | Что добавляет | Чего не добавляет |
|---|---|---|---|
| `BaseElement.extensionElements` + атрибуты в чужом namespace | OMG BPMN 2.0.2 (штатно) | произвольное типизированное содержимое у любого элемента; тот же приём в CMMN 1.1 XSD (`extensionElements`, `xs:anyAttribute namespace="##other"`) | стандартного смысла: семантику расширения понимает только его автор |
| `camunda:` (Camunda 7) | Camunda, MIT-дескриптор | `camunda:formKey`, `camunda:historyTimeToLive`, `camunda:decisionRef` (+Binding/Version/TenantId), `camunda:inputOutput` | переносимости: это свойства движка, не модели |
| `zeebe:` (Camunda 8) | Camunda, MIT-дескриптор | `zeebe:TaskDefinition`, `zeebe:UserTaskForm`, `zeebe:FormDefinition`, `zeebe:CalledDecision`, `zeebe:ExecutionListener(s)`, `zeebe:VersionTag`, `zeebe:IoMapping` | того же: другая версия движка — другой набор |
| `flowable:` | Flowable | расширения-атрибуты прямо на элементах: `flowable:assignee`, `candidateGroups`, `formKey`, `async` | стандартизации: атрибуты, а не типизированные элементы |
| DMN-связка | OMG | `businessRuleTask` + `decisionRef` (C7) / `calledDecision` (C8) | не заменяет таблицу решений: ссылка без модели бесполезна |
| Академические профили | напр. SecBPMN2 (security annotations), BPMN→ODRL | предопределённый словарь аннотаций поверх BPMN | не становятся частью OMG-стандарта и не поддерживаются редакторами |
| `bpmn-js-token-simulation` | bpmn-io, MIT, 321★ | интерактивная симуляция токенов и проигрывание модели | перебора путей и отчёта покрытия в README нет |

Что это значит практически:

- Расширения — единственный законный способ положить наши ссылки в XML, и мы уже проверили, что round-trip возможен; но **чужой инструмент их игнорирует**, а часть — теряет. Наш собственный замер: `bpmn-js-differ` не считает изменение `omp:kind` изменением модели, а `bpmn-moddle` без правильной схемы терял префикс атрибутов.
- **Готового «test scenarios внутри BPMN» не нашлось.** Поиск по коду организации `camunda` (строки `TestScenario`/`testScenarios`) не дал ни одного места, где сценарии хранятся в BPMN XML; в `camunda-docs` тестирование процессов описано как Java-библиотека (`apis-tools/testing`, `TestScenarioRunner`), то есть сценарии живут в коде. Поиск не исчерпывающий (см. «Не проверено»).
- Вывод по вопросу «кто-то уже придумал»: придумали **механизм** (OMG), придумали **применение** (вендоры — для конфигурации движка), но не придумали **хранение поведения и трассировки требований** внутри BPMN как продуктовую практику.

## BPMN ↔ Gherkin: prior art

| owner/repo | Что делает | Лицензия | Активность | Вердикт |
|---|---|---|---|---|
| `FredericRisling/bpmn_to_gherkin` | ничего: копия примера `bpmn-js-examples/modeler` (README и `package.json` совпадают; GitHub-флаг `fork=false`), кода про Gherkin нет | MIT (от примера) | 24 коммита, последний 2022-02-12 (dependabot); дефолтная ветка — `dependabot/npm_and_yarn/ajv-6.12.6` | не использовать |
| `FredericRisling/BPMN_Gherkin` | ничего: два коммита 2022-05-08; README — скопированный текст примера modeler плюс заголовок `# BPMN_Gherkin` | MIT | 2 коммита | не использовать |
| `camunda-community-hub/camunda-platform-scenario` | Given/When/Then-API для тестов Camunda 7: сценарий как набор реакций на waitstates, включая отложенные по времени | Apache-2.0 | 66★, последний push 2023-12-15 | **взять идею**: сценарий — данные, не текст в XML |
| `DigitalState/camunda-coverage-generation` | покрытие *выполнения*: история Camunda + listener на каждом sequence flow, рендер через bpmn-js | MIT, 5★ | последний push 2018-10-20 | взять идею «покрытие по факту»; код мёртв |
| `bpmn-io/bpmn-js-token-simulation` | спецификационно-совместимый симулятор токенов для bpmn-js | MIT, 321★ | push 2026-12-08 | переиспользовать как визуализацию путей |
| `paed01/bpmn-engine` | исполнение BPMN 2.0 на JS | MIT | 977★, push 2026-11-13 | не наш путь: исполнение не требуется |
| `jbpt/codebase` | Java-библиотека анализа процессов: RPST, поведенческие профили | LGPL-3.0, 41★ | push 2026-08-01 | справочник алгоритмов, не зависимость |
| `GraphWalker/graphwalker-project` | model-based testing из графа (не из BPMN) | MIT, 371★ | push 2026-10-17, репозиторий архивный | идея покрытия графа, не интеграция |
| `statelyai/xstate` | statecharts + model-based testing | MIT, 30.6k★ | push 2026-12-09 | альтернативная связка «модель → тесты» |
| `dubzzz/fast-check` | `fc.commands` + `modelRun/asyncModelRun/scheduledModelRun` | MIT | активный | «модель → примеры» без BPMN |
| `HypothesisWorks/hypothesis` | `RuleBasedStateMachine`, rules, preconditions, invariants | MPL-2.0 (не проверено в этой сессии) | активный | то же для Python |
| `open-workflow-specification/specification` | CTK: Gherkin-фичи как conformance-набор DSL (`ctk/README.md`) | Apache-2.0, 966★ | v1.1.0, push 2026-12-03 | **прецедент**: Gherkin рядом со спекой, не внутри модели |
| `manabcodes/bpmn2odrl` | извлечение ODRL-политик из BPMN обходом графа (arXiv 2608.02607) | не проверено | 2026 | подтверждает: BPMN — источник, а не хранилище |

Что ещё проверено и оказалось пустым:

- **npm:** поиск `bpmn gherkin` (top-20 из 2550 совпадений) — только парсеры Gherkin (`@cucumber/gherkin`) и стек bpmn-io; ни одного конвертера.
- **arXiv:** запрос `all:"BPMN" AND all:"Gherkin"` — 0 результатов в метаданных. Запрос `all:"BPMN" AND all:"large language model"` — 24 работы, и все про **текст → BPMN** (генерация моделей, RL-тюнинг, диагностика неоднозначности), ни одной про BPMN → примеры поведения.
- **GitHub repo search:** `bpmn gherkin` и `bpmn cucumber` дают портфолио бизнес-аналитиков и студенческие задания; `bpmn traceability` — 41 репозиторий, из них содержательные единицы (`bpmn2dmn`, `process-consistency-checker`), остальное — портфолио.

**Велосипед изобретён?** Наполовину. Изобретены все детали: разбор BPMN, симуляция токенов, покрытие выполнения, BDD-обёртка над движком, model-based testing. Не изобретено ровно то, что нужно нам: **хранение примеров поведения и связей с сущностями спеки внутри BPMN XML с проверкой ссылок**. Поэтому писать надо не «конвертер», а тонкий слой ссылок и валидации; всё остальное лучше взять.

## Нативно или нет: прямой и обратный маппинг

| Gherkin | Ближайшее в BPMN | Что теряется |
|---|---|---|
| `Given` (контекст) | состояние до старта, `DataObject`, условие на потоке | конкретные значения: у BPMN нет понятия «данные примера» |
| `When` (событие/действие) | task, message/timer/signal event | шаг как адресуемая сущность; внутри задачи может быть несколько шагов |
| `Then` (наблюдаемый итог) | end event, businessRuleTask/решение | ожидаемый наблюдаемый результат: BPMN говорит «пришли сюда», не «вернули 409» |
| `Scenario Outline` + `Examples` | набор путей + DMN-таблица | сама таблица примеров; BPMN не хранит строки данных |
| `Rule` | подпроцесс/группа | связь «правило → примеры»: в BPMN её нет |
| теги `@id` | ID элементов и flow | ничего, если ID стабильны — это наша сильная сторона |

Обратно, Gherkin → BPMN, теряется ещё больше: **параллельность** (AND-шлюз и синхронизация), **таймеры**, **пулы и роли**, **граничные и эскалационные ошибки**, **циклы** — линейный пример не содержит этих конструкций, а восстановить их из текста шагов нельзя без дополнительных метаданных. Именно поэтому Gherkin как основной источник топологии превратил бы его в скрытый BPMN-язык.

Честный вывод: **двустороннее соответствие без потерь невозможно** ни в одну сторону. Возможны и уже приняты: (1) BPMN — источник путей и участников; (2) Gherkin — утверждённые владельцем примеры; (3) связь по стабильным ID в `extensionElements`; (4) генератор путей — поставщик черновиков, а не истины. Ограничение, которое стоит записать явно: BPMN-модель у нас **descriptive**, а не «common executable»; её семантика — для человека и для обхода путей, не для движка.

## Что это меняет для spec-kit

**Переиспользовать:**
- `bpmn-moddle` / `@bpmnkit/core` — разбор и запись (уже проверены на нашем расширении), `bpmnlint` — правила проверки ссылок, `bpmn-auto-layout` — DI.
- `bpmn-js-token-simulation` — показать владельцу, как токен идёт по путям; это дешевле, чем писать свою визуализацию.
- Идею Camunda Platform Scenario: сценарий — это **данные** (какие waitstates и чем закрываются), а не абзац текста. Наш аналог — `SCEN` + `BRANCH`, уже в контракте.
- Идею coverage-generation: покрытие считать **по факту прохода**, а не по наличию ссылки. Наш граф не должен выдавать `REFS` за «проверено тестом».

**Не строить:**
- свой BPMN-редактор и свой движок исполнения;
- свой model-based testing фреймворк (есть GraphWalker, fast-check, Hypothesis, XState);
- «двустороннюю синхронизацию» BPMN ↔ Gherkin: ни одна найденная работа её не обещает; FlowForge даёт 87,5% точности путей и не видит циклы, Mateus вообще не порождает основной успешный путь.

**Риски:**
- расширения игнорируются и теряются при round-trip (уже зафиксированный дефект префиксов; лечится схемой «префикс на элементе, локальные атрибуты»);
- соблазн объявить BPMN «формально строгим»: стандарт не даёт верификации, а исполняемый BPMN — вендорский подъязык;
- соблазн генерировать сценарии автоматически и считать их утверждёнными: BDD-гейт `approveBddCoverage` должен остаться единственным входом.

**Согласование с принятым решением:** менять ничего не нужно. BPMN + ссылки в `extensionElements` + Gherkin как источник истины остаются; добавляются три уточнения: (1) в описании модели писать «descriptive BPMN», а не «исполняемая модель»; (2) если условия шлюзов станут предметом спора — выносить их в DMN-таблицу, а не в подписи; (3) токен-симуляция и обход путей — инструменты черновика, а не доказательство покрытия.

## Не проверено

- **BPSim 1.0, UTP 2.0, SBVR:** страницы OMG (`/spec/BPSim/`, `/spec/UTP/2.0/`) отдали 404; версии, даты и содержание не подтверждены.
- **Точная дата принятия Serverless Workflow / Open Workflow в CNCF (14.07.2020):** не сверялась по первоисточнику; в таблице оставлен только год.
- **Bonita, IBM, SAP:** вендорские расширения BPMN не проверялись по первоисточникам; в таблице их нет.
- **Происхождение Declare (Pesic/van der Aalst) и DCR Graphs (Hildebrandt):** приведено по литературе, DOI не сверял.
- **Лицензия Declare4Py:** поле `license` пусто и в метаданных GitHub, и в метаданных PyPI; это значит «не задекларирована», а не «отсутствует юридически».
- **mCRL2, WoPeD, Modbat, ModelJUnit, Spec Explorer, Conformiq:** сайты/репозитории не открывались или не дали содержимого; в таблицу не включены как проверенные.
- **Формализация BPMN в Petri-сети (Dijkman/van der Aalst и последователи):** конкретная публикация не сверена; утверждение о существовании подхода — общее.
- **Camunda Modeler «test scenarios»:** проверен поиск по коду организации `camunda` (`TestScenario`, `testScenarios`); хранения сценариев в BPMN XML не найдено, но фича могла называться иначе, жить в другом репозитории или быть закрытой.
- **Исчерпывающий поиск по npm/PyPI:** npm просмотрен только top-20 по одному запросу; PyPI не индексировался.
- **Отсутствие продуктовой фичи «BPMN → Gherkin» у вендоров:** не доказано, только не найдено.

## Источники

- [OMG BPMN 2.0.2](https://www.omg.org/spec/BPMN/2.0.2/) — formal, январь 2014; классы соответствия, `extensionElements`, токеновая семантика.
- [OMG CMMN 1.1](https://www.omg.org/spec/CMMN/1.1/) — formal, декабрь 2016; [CMMN11.xsd](https://www.omg.org/spec/CMMN/20151109/CMMN11.xsd) — `definitions` содержит `process`, `decision`, `extensionElements`, `anyAttribute ##other`.
- [OMG DMN](https://www.omg.org/spec/DMN/) — 1.5 (август 2024), 1.6 (сентябрь 2026), 1.7 beta; формулировка «designed to be usable alongside BPMN».
- [W3C SCXML](https://www.w3.org/TR/scxml/) — Recommendation 1 сентября 2015; Harel-семантика, parallel/history, расширяемое executable content.
- [Camunda 8: BPMN coverage](https://docs.camunda.io/docs/components/modeler/bpmn/bpmn-coverage/) — что исполняется, а что «modeling only» (DataObject/DataStore).
- [Camunda 8: Modeling with BPMN](https://docs.camunda.io/docs/components/modeler/bpmn/) — модель C7 нельзя запустить в C8 и наоборот.
- [camunda/zeebe-bpmn-moddle](https://github.com/camunda/zeebe-bpmn-moddle) — дескриптор `zeebe:` (MIT, v2.0.1).
- [camunda/camunda-bpmn-moddle](https://github.com/camunda/camunda-bpmn-moddle) — дескриптор `camunda:` (MIT, v8.0.2).
- [flowable/flowable-engine](https://github.com/flowable/flowable-engine) — примеры `flowable:assignee`, `candidateGroups`, `formKey` как атрибутов.
- [bpmn-io/bpmn-js-token-simulation](https://github.com/bpmn-io/bpmn-js-token-simulation) — MIT, симулятор токенов.
- [camunda-community-hub/camunda-platform-scenario](https://github.com/camunda-community-hub/camunda-platform-scenario) — Apache-2.0, Given/When/Then для Camunda 7.
- [DigitalState/camunda-coverage-generation](https://github.com/DigitalState/camunda-coverage-generation) — MIT, покрытие выполнения через историю и sequence-flow listeners.
- [jbpt/codebase](https://github.com/jbpt/codebase) — LGPL-3.0, Java-анализ процессов.
- [yawlfoundation/yawl](https://github.com/yawlfoundation/yawl) — LGPL-3.0, workflow-net-движок.
- [statelyai/xstate](https://github.com/statelyai/xstate) — MIT, statecharts; [документация о statecharts](https://stately.ai/docs/state-machines-and-statecharts).
- [fast-check: model based testing](https://fast-check.dev/docs/advanced/model-based-testing/) — `fc.commands`, `modelRun`.
- [Hypothesis: stateful tests](https://hypothesis.readthedocs.io/en/latest/stateful.html) — `RuleBasedStateMachine`.
- [GraphWalker](https://github.com/GraphWalker/graphwalker-project) — MIT, model-based testing из графа.
- [Open Workflow Specification](https://github.com/open-workflow-specification/specification) — CNCF sandbox с 2020, v1.1.0, Gherkin-CTK.
- [Open Workflow CTK](https://github.com/open-workflow-specification/specification/blob/main/ctk/README.md) — CTK состоит из Gherkin-фич; структура фич и шаги Given/When/Then описаны там же.
- [camunda-docs: testing](https://github.com/camunda/camunda-docs/blob/main/docs/apis-tools/testing/getting-started.md) — тестирование процессов Camunda 8 как Java-библиотека (`TestScenarioRunner`), не XML-хранилище сценариев.
- [camunda-7-to-8-migration-tooling](https://github.com/camunda/camunda-7-to-8-migration-tooling) — отдельный инструмент миграции C7 → C8; модели и расширения несовместимы.
- [PyPI: declare4py](https://pypi.org/pypi/declare4py/json) — версия 2.2.0 (2023-09-27), поле `license` пустое, homepage → `ivanDonadello/Declare4Py`.
- [Amazon States Language](https://docs.aws.amazon.com/step-functions/latest/dg/concepts-amazon-states-language.html) — JSON, `.asl.json`, JSONata.
- [Temporal](https://temporal.io/) — durable execution, workflow as code.
- [arXiv 2608.14370](https://arxiv.org/abs/2608.14370) — SecBPMN2 как пример BPMN-расширения (security).
- [arXiv 2608.02607](https://arxiv.org/abs/2608.02607) — извлечение ODRL из BPMN обходом графа, код `manabcodes/bpmn2odrl`.
- [arXiv API: BPMN AND Gherkin](https://export.arxiv.org/api/query?search_query=all:%22BPMN%22+AND+all:%22Gherkin%22) — 0 результатов (метаданные).
- [npm registry search: bpmn gherkin](https://registry.npmjs.org/-/v1/search?text=bpmn%20gherkin) — конвертера нет.
