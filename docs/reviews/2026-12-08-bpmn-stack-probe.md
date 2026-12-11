# Живая проба BPMN-стека

Дата: 2026-12-08. Это доказательная база для будущей спеки про BPMN-процессы в спецификациях; сама по себе она ничего не утверждает как требование.

Стенд: Windows, Node v24.17.0, npm 11.13.0, отдельная временная папка (`%TEMP%\bpmn-probe-20261208\work`), в репозиторий зависимости не ставились.

Версии: `bpmn-moddle@10.4.0`, `bpmnlint@12.2.0`, `bpmn-js@18.33.1`, `@bpmnkit/core@1.18.4`, `jsdom@31.0.1`.

Модель `probe.bpmn`: `startEvent → task → exclusiveGateway → два endEvent`, полная `BPMNDiagram`/`BPMNPlane` (5 `BPMNShape`, 4 `BPMNEdge`, waypoints). На задаче две ссылки в `bpmn:extensionElements`:

```xml
<bpmn:extensionElements>
  <omp:trace omp:ref="stgmt/omp-spec-kit:FR-1" omp:kind="REFS"/>
  <omp:trace omp:ref="stgmt/omp-spec-kit:FR-2" omp:kind="COVERS"/>
</bpmn:extensionElements>
```

## Результаты

| # | Проба | Факт | Доказательство |
|---|---|---|---|
| 1 | `bpmn-moddle` без descriptor, чтение | Атрибуты доступны как `omp:ref`, `omp:kind`; warnings 0 | `valueKeys: [["$type","omp:ref","omp:kind"], ...]` |
| 2 | `bpmn-moddle` без descriptor, запись | Элемент сохранён, **префикс атрибутов потерян**, потерь не замечено, warnings 0 | `<omp:trace ref="stgmt/omp-spec-kit:FR-1" kind="REFS" />` |
| 3 | `bpmn-moddle` + свой descriptor (`omp:Trace`), чтение | Типизация работает: `$type=omp:Trace`, свойства `ref`/`kind` читаются | `refs:["...:FR-1","...:FR-2"] kinds:["REFS","COVERS"]` |
| 4 | `bpmn-moddle` + descriptor, запись | Тот же дефект: атрибуты пишутся без `omp:` | `RAW_HAS_PREFIXED false`, `RAW_HAS_BARE true` |
| 5 | `bpmnlint:recommended` на корректной модели | 1 находка: `conditional-flows` на `Flow_3` | `rules=["conditional-flows"]`, `correctness` — 0 находок |
| 6 | Своё правило `bpmnlint` поверх `bpmn:extensionElements` | Работает и видит ссылки: 2 репорта на битой модели, 0 на корректной | `ref "stgmt/omp-spec-kit FR-9" is not a valid reference`, `"#NoSuchElement" points to nonexistent element id` |
| 7 | Плагин правил как npm-пакет | `extends: ["plugin:omp/recommended"]` без явного resolver падает: `cannot resolve rule <ref-format>`; с явным resolver — 2 репорта | `PROBE p2d PASS`, `CLI_EXIT=1` |
| 8 | `@bpmnkit/core`: parse → export | `omp:trace`, `omp:ref`, `omp:kind`, `xmlns:omp` сохранены **с префиксом** | `<omp:trace omp:ref="stgmt/omp-spec-kit:FR-1" omp:kind="REFS"/>` |
| 9 | `@bpmnkit/core`: DI и ID | 5 shapes, 4 edges, 1 plane до и после; ID совпадают, дублей нет | `C_DI_IDS {"before":5,"after":5,"equal":true,"dupAfter":[]}` |
| 10 | `@bpmnkit/core`: форма extension-объекта | Raw XML tree, пригодный для чтения и записи | `[{name:"omp:trace", attributes:{"omp:ref":...}, children:[]}]` |
| 11 | `@bpmnkit/core`: rename задачи | После переименования обе ссылки и DI на месте | `after_rename refs_out=[2 ссылки]`, `name_written=true` |
| 12 | `@bpmnkit/core`: builder | Модель собирается (59 методов), но **без DI**, и инъекция `extensionElements` не удалась двумя способами | `built_has_di=false`, `inject#0/#1 FAILED` |
| 13 | `bpmn-js`: лицензия | `SEE LICENSE IN LICENSE`; watermark-условие дословно | «The source code responsible for displaying the bpmn.io project watermark … MUST NOT be removed or changed» |
| 14 | `bpmn-js`: headless в jsdom | Не работает: `Cannot set property navigator of #<Object>` | серверный рендер не подтверждён, нужен браузер |
| 15 | Лицензии | `bpmn-moddle` MIT, `bpmnlint` MIT, `bpmn-js` MIT+watermark, `@bpmnkit/core` MIT | `license_field` всех четырёх пакетов |
| 16 | Заявленные зависимости BPMN Kit | README обещает «Zero Dependencies», в `package.json` есть `@bpmnkit/feel` | расхождение зафиксировано |

## Что доказано

- `@bpmnkit/core` сохраняет типизированную трассировку в `bpmn:extensionElements` и геометрию DI при полном цикле parse → export, включая переименование элементов.
- `bpmn-moddle` (и с descriptor, и без) **молча меняет XML**: атрибуты расширения теряют префикс пространства имён. Это не ошибка конфигурации дескриптора в пробе: обе формы дали одинаковый результат.
- `bpmnlint` пригоден для проверки ссылок внутри BPMN: правило видит `extensionElements` и корректно отличает битую ссылку от корректной.
- `bpmn-js` нельзя использовать как серверный валидатор или рендерер: он браузерный и требует сохранять watermark.

## Что не доказано

- Можно ли заставить `bpmn-moddle` писать префиксные атрибуты без собственного сериализатора — не проверено.
- Есть ли у `@bpmnkit/core` поддерживаемый путь добавлять `extensionElements` в модель, собранную builder'ом, — две попытки провалились, обходной путь не найден.
- Как ведёт себя реальный визуальный редактор при «открыть — сохранить — повторно прочитать» — браузерная проверка не проводилась.
- Поведение на больших моделях и на всех 109-136 типах BPMN 2.0.2 — не проверялось.

## Воспроизведение

Скрипт стенда: `%TEMP%\bpmn-probe-20261208\run-probe.ps1`, уточняющие пробы — `verify.mjs`, `verify2.mjs`, `verify3.mjs`, `verify4.mjs`, `verify5.mjs` в `%TEMP%\bpmn-probe-20261208\work`. Лог: `%TEMP%\bpmn-probe-20261208\work\report.txt`.

## Дополнение: экосистема и дизайн схемы

Вторая серия проб, та же папка. Дополнительно поставлены `camunda-bpmn-moddle@8.0.2`, `bpmn-auto-layout@1.3.0`, `bpmn-js-differ@4.0.0`.

**Готового кода «BPMN + трассировка требований» нет.** Поиск по GitHub: `bpmn+traceability` — 42 репозитория, `bpmn+gherkin` — 19; это портфолио бизнес-аналитиков и студенческие задания, ни один не хранит трассировку требований внутри BPMN XML и не проверяет её. Полезное лежит не в приложениях, а в библиотеках bpmn.io.

**Дефект потери префикса оказался свойством схемы, а не библиотеки.** Эталон `camunda-bpmn-moddle` объявляет пространство имён на элементе расширения, а его атрибуты оставляет локальными. Проба с `<omp:trace ref="..." kind="..."/>` и тем же descriptor дала: чтение — `omp:Trace` с `ref`/`kind`, запись — элемент, оба атрибута и `xmlns:omp` на месте, потерь нет. То есть при схеме «префикс на элементе, атрибуты без префикса» `bpmn-moddle` пригоден без собственного сериализатора.

| Проба | Факт |
|---|---|
| `bpmn-auto-layout@1.3.0` на модели без DI | Создаёт `BPMNDiagram` и фигуры; рёбра и waypoints — только когда у узлов заполнены `bpmn:incoming`/`bpmn:outgoing`. С ними: 2 `BPMNEdge`, 4 waypoint. Ссылки и ID сохраняются. |
| `bpmn-js-differ@4.0.0` на распарсенных моделях | Изменение `omp:kind` не попадает ни в `changed`, ни в `layoutChanged`. Semantic diff не чувствителен к нашим расширениям. |

Вывод для выбора стека: переиспользовать можно парсер, линтер и генератор DI; контракт трассировки и его проверку пишем сами, независимо от выбранной библиотеки.
