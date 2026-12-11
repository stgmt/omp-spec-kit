# BPMN → User Stories и Gherkin: курированный разбор работ

Дата: 2026-12-08. Статус: исследовательская заметка, не требование. Она объясняет, что именно делают две работы, на которые ссылается `RESEARCH.md` спеки `bpmn-process-model`, и что из них применимо к spec-kit.

## Источники и доступ

| Источник | Доступ |
|---|---|
| Mateus, Silveira, Araújo, «A Systematic Approach to Derive User Stories and Gherkin Scenarios from BPMN Models», BMSD 2023, LNBIP 483, стр. 235–244, doi 10.1007/978-3-031-36757-1_15 | Закрытый (Springer, редирект на idp). Полный текст не прочитан |
| Mateus, Silveira, Araújo, «Pattern-Based Automation of User Stories and Gherkin Scenarios from BPMN Models for Agile Requirement», Applied Sciences 15(17):9434, 2025, doi 10.3390/app15179434, CC-BY | Прочитан полный текст (26 стр.), извлечён из PDF MDPI. Это журнальная, расширенная форма того же подхода, что в главе 2023 |
| Riskiana, Wibowo, Yonathan, «FlowForge: A Prototype for Generating User Stories and Gherkin Test Cases from BPMN with DMN Integration and Pattern Matching», IJoICT 10(2):195–213, 2025, doi 10.21108/ijoict.v10i2.1015, CC-BY | Прочитан полный текст (19 стр.) |

Практический вывод: закрытую главу 2023 читать не обязательно — её методика изложена в открытой статье 2025 у тех же авторов, включая каталог паттернов.

## Что такое «систематический подход» (Mateus et al.)

Подход — не «ИИ пересказывает диаграмму», а набор правил переписывания. Каждый паттерн состоит из трёх частей:

1. **Исходная конструкция** — что ищем в модели: например, «Activity, за которой идёт ExclusiveGateway».
2. **Предусловия и контекст** — когда правило применимо: тип шлюза, подписи потоков, наличие дорожки (Lane), роль.
3. **Целевой шаблон** — предложение с прочерками: «As a ⟨Lane⟩, I receive a ⟨StartEvent⟩ in order to execute the ⟨Activity⟩».

Сама заметка 2025 говорит об этом прямо: «каждый паттерн — читаемый кортеж + параметризованный шаблон». Авторы сознательно отказались от формальных языков трансформации (ATL/QVT), чтобы аналитики могли читать и расширять правила. Следующий слой — **глоссарий**: JSON со терминами, определениями и синонимами, который приводит подписи модели к одному словарю и отделяет естественный поток от альтернативного.

## 13 паттернов (каталог 2025)

Список сами авторы называют не исчерпывающим.

| # | Конструкция | Шаблон |
|---|---|---|
| 1 | StartEvent → Activity в Lane | As a ⟨Lane⟩, I receive a ⟨StartEvent⟩ in order to execute the ⟨Activity⟩ |
| 2 | MessageStartEvent ↔ Participant ↔ MessageEndEvent | As a ⟨Participant⟩, I want to send ⟨StartEvent⟩ in order to get ⟨EndEvent⟩ |
| 3 | Activity1 → Activity2 | As a ⟨Lane⟩, I execute ⟨Activity1⟩ to subsequently execute ⟨Activity2⟩ |
| 4 | Activity → throw MessageIntermediateEvent → Participant | As a ⟨Lane⟩, I execute ⟨Activity⟩ in order to send a ⟨IntermediateEvent⟩ to ⟨Participant⟩ |
| 5 | Activity → catch TimerIntermediateEvent → MessageEndEvent | As a ⟨Lane⟩, I execute ⟨Activity⟩, then I wait for ⟨IntermediateEvent⟩ in order to send ⟨EndEvent⟩ to ⟨Participant⟩ |
| 6 | Activity → throw MessageEndEvent → Participant | As ⟨Lane1⟩ I execute ⟨Activity⟩ in order for ⟨Lane2⟩ to send ⟨EndEvent⟩ to ⟨Participant⟩ |
| 7 | Activity → XOR split/join → Activity в другой Lane | As ⟨Lane1⟩ I want to ⟨Activity1⟩ in order to ⟨Lane2⟩ can ⟨Activity2⟩ |
| 8 | catch MessageStartEvent → XOR join → Activity | As ⟨Lane⟩, I receive a ⟨StartEvent⟩ to subsequently execute ⟨Activity⟩ |
| 9 | catch TimerIntermediateEvent → XOR join → Activity | As ⟨Lane⟩, I want to wait for ⟨IntermediateEvent⟩ to subsequently execute ⟨Activity⟩ |
| 10 | Inclusive split → n Activity | As ⟨Lane⟩, I want to execute one or more ⟨Activity1..n⟩ together depending on the respective ⟨Condition⟩ |
| 11 | Inclusive join (MessageStartEvent → Activity) | As ⟨Lane⟩, I receive a ⟨StartEvent⟩ to subsequently execute ⟨Activity⟩ |
| 12 | Parallel split → n Activity | As ⟨Lane⟩, I want to execute ⟨Activity1..n⟩ together |
| 13 | TimerIntermediateEvent → Activity | As ⟨Lane⟩, I want to wait for ⟨IntermediateEvent⟩ to subsequently execute ⟨Activity⟩ |

Пример применения на модели оценки недвижимости дал 9 историй, например: «As Customer Service I want to Register Documentation in order to Judicial can Check Documentation».

## Сценарии: только альтернативные пути

Ключевое ограничение, которое легко упустить: **Gherkin-сценарии авторы генерируют из альтернативных и исключительных путей**, а не из основного успешного. В статье это сказано прямо: инструмент «не поддерживает генерацию сценариев для main success flows», и это признано ограничением. Пример из статьи:

```
Scenario: "Judicial" "Check Documentation" as "Irregular";
  Given "Check Documentation" as "Irregular" by "Judicial";
  When "Check Documentation" encounters "Irregularity";
  Then "Judicial" sends a "Notification of Irregularity" to the "Owner".
```

То есть «компилятор BPMN → Gherkin» в этой работе — компилятор исключений, а не полного набора примеров.

## Инструмент и его слои

Веб-приложение из четырёх слоёв:

1. **Presentation** — JavaScript + HTML5, встроен bpmn.io для рисования и импорта `.bpmn`.
2. **Transformation** — разбирает BPMN 2.0 XML, ищет конструкции, проверяет предусловия, подставляет значения в шаблоны.
3. **Pattern Management** — паттерны лежат в JSON-репозитории; их можно добавлять и править без изменения кода.
4. **Persistence/Export** — сохранение правил и экспорт историй и сценариев в текстовые форматы.

Поддержаны: пулы, дорожки, задачи, StartEvent/EndEvent, MessageIntermediateEvent (throw/catch), TimerIntermediateEvent (catch), boundary ErrorEvent, XOR/OR/AND-шлюзы. Не поддержаны: подпроцессы, event-based шлюзы, escalation, data objects, артефакты.

## Что говорит оценка (и чего она не говорит)

- Покрытие паттернов и прототипа авторы оценили сами: это анализ охвата, а не эксперимент.
- Качественная оценка: 4 модели (две взяты из других публикаций) и 5 ИТ-специалистов, анкета.
- Threats to validity перечислены честно: 4 модели ограничивают обобщение; шаблоны выведены из тех же моделей, что и дизайн; 5 участников — риск смещения; покрытие элементов неполное.
- Численных precision/recall в статье нет.

## Что такое DMN

DMN (Decision Model and Notation) — стандарт OMG для описания бизнес-решений и правил, отдельный от BPMN и CMMN; OMG прямо говорит, что три нотации задуманы как дополняющие. Решение описывается таблицей решений: входы (условия), выходы (результат), правила; выражения записываются на FEEL. DMN отвечает на вопрос «как принимается решение», BPMN — «кто и в каком порядке выполняет работу». Практический смысл в нашей задаче: условия на исходящих потоках шлюза можно вынести в таблицу решений и перебирать комбинации, вместо того чтобы угадывать их из подписей.

## FlowForge — это другое исследование, не то же самое

Другая группа (Telkom University), другая работа, другой метод. В списке литературы FlowForge прямо ссылается на Mateus 2023 как на предшественника и заявляет, что закрывает его пробелы.

Метод — 6 шагов:

1. Извлечь элементы BPMN (тип, имя, **ID**); ID, а не имя, служит ключом.
2. Найти решающие задачи: XOR и inclusive шлюзы.
3. Сгенерировать DMN-правила из условий на потоках (например, «Compute Credit Score» → Yes → Send credit score, No → Report delay).
4. Построить пути обходом в глубину от старта до конца с защитой от циклов.
5. Отфильтровать пути по DMN-правилам.
6. Выгрузить пути и Gherkin-кейсы в Excel.

Результаты: полнота извлечения элементов в среднем 98,25% (4 модели, одна — 93%), точность путей 87,5% (две модели — 75%), среднее время генерации 0,36 с.

Признанные ограничения: не детектируются циклы; пути через пулы и MessageFlow искажаются; не определяется default-путь InclusiveGateway; библиотека паттернов узкая; Event-basedGateways кроме message не покрыты.

## Сравнение

| | Mateus et al. 2025 | FlowForge 2025 |
|---|---|---|
| Что генерирует | User stories + Gherkin, только альтернативные пути | User stories + Gherkin-кейсы по всем путям DFS |
| Роль DMN | нет | да, DMN-таблицы из условий шлюзов |
| Правила | 13 паттернов + глоссарий, редактируются в UI | паттерны + перебор путей, DMN-фильтр |
| Оценка | 4 модели, 5 экспертов, качественно | 4 модели, метрики полноты и точности |
| Сильная сторона | читаемые правила, расширяемость, глоссарий | полный перебор путей, скорость, ID как ключ |
| Слабое место | нет main success path, нет чисел | 87,5% точности путей, циклы и пулы ломаются |

## Что из этого применимо к spec-kit

1. **«Компиляция» возможна, но не как источник истины.** В нашем контракте Gherkin-примеры утверждаются владельцем (`approveBddCoverage`), и именно они — авторитет. Генератор может дать только черновик-кандидат, который проходит то же утверждение. Иначе BDD-гейт теряет смысл.
2. **Каталог паттернов — готовое наполнение для скилла (FR-9).** 13 правил + идея глоссария — это содержание, которое иначе пришлось бы придумывать. В скилле они формулируются как «что искать в модели и как назвать», без обещания полной генерации.
3. **ID, а не подписи.** Обе работы независимо приходят к тому же, что уже зафиксировано в FR-3 и FR-5: связь строится по стабильному идентификатору.
4. **Генератор остаётся отложенным.** Его собственные метрики (87,5% точности путей, невидимые main success flows, недетектируемые циклы) означают, что черновик потребует ручной правки, которую нельзя проверить автоматически.
5. **Адресация исходов — наше преимущество.** Ни одна из работ не даёт стабильного якоря для конкретной ветви шлюза; наш `BRANCH` (`<slug>:UC-n#branch-id`, FR-5) закрывает ровно этот пробел.

## GitHub-ландшафт для «богатого графа»

- Парсинг и модель: `bpmn-moddle` (MIT), `bpmn-js` (MIT + watermark), `camunda-bpmn-moddle` (эталон расширений).
- Геометрия и правила: `bpmn-auto-layout`, `bpmnlint`, `bpmn-js-differ`.
- Исполнение: `bpmn-engine` 26.0.6, `neo-bpmn-engine`.
- Анализ путей: **готового npm-пакета нет.** FlowForge пишет DFS сам. Ближайшее серьёзное — jBPT (Java, LGPL-3.0, RPST, поведенческие профили), но это Java и LGPL, то есть справочник алгоритмов, а не зависимость.
- Вывод: для перебора путей в Node пишем собственный обход по `flowElements` (порядка 150 строк), опираясь на `bpmn-moddle`.

## Связь с требованиями спеки

Ни одно требование не отменяется и не переписывается этой заметкой:

- FR-3, FR-5 — уже требуют ID-адресацию и адресуемые ветви; работы это подтверждают.
- FR-9 — скилл; получает каталог паттернов и правило «черновик не равен утверждённому примеру».
- FR-1, FR-2, FR-4, FR-6, FR-7, FR-8, FR-10 — не затрагиваются.
- Генератор BPMN → Gherkin остаётся отложенным кандидатом, отдельным решением и отдельным требованием, если владелец его захочет.
