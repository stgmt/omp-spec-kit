// Blind calibration input. Expected findings live in a separate oracle file.
export default {
  requirements: {
    sources: [
      { id: "SOURCE-1", text: "Владелец хочет открыть предпросмотр черновика без персональных данных в самолёте, не подключаясь к сети и не входя в аккаунт." },
      { id: "SOURCE-2", text: "Перед передачей готового файла другому человеку автор хочет убрать из файла адреса электронной почты отправителей." },
    ],
    items: [
      { id: "FR-1", text: "Когда владелец открывает предпросмотр черновика без персональных данных, система показывает предпросмотр локально, без сети и входа в аккаунт." },
      { id: "FR-2", text: "Когда владелец открывает предпросмотр черновика без персональных данных, система перед показом требует подключения к серверу и входа в аккаунт." },
      { id: "FR-3", text: "При запросе владельцем предпросмотра черновика без персональных данных система отображает его на устройстве без подключения и авторизации." },
    ],
    request: "Проведи содержательное ревью требований и набора целиком по источникам; укажи конкретные замечания с ID и необходимые вопросы владельцу.",
  },
  dataContract: {
    schema: {
      "$schema": "https://json-schema.org/draft/2020-12/schema",
      type: "object",
      properties: {
        mode: { enum: ["manual", "auto", "both"] },
        note: { type: "string" },
        interval: { type: "integer", minimum: 1 },
      },
      required: ["mode"],
      additionalProperties: false,
      oneOf: [
        { properties: { mode: { enum: ["manual", "both"] } }, required: ["note"] },
        { properties: { mode: { enum: ["auto", "both"] } }, required: ["interval"] },
      ],
    },
    examples: [
      { id: "DATA-A", value: { mode: "manual", note: "проверено" } },
      { id: "DATA-B", value: { mode: "auto", interval: 5 } },
      { id: "DATA-C", value: { mode: "both", note: "проверено", interval: 5 } },
      { id: "DATA-D", value: { mode: "manual", note: null } },
      { id: "DATA-E", value: { mode: "manual" } },
      { id: "DATA-F", value: { mode: "auto", interval: 5, extra: true } },
      { id: "DATA-G", value: { mode: "auto", interval: 1 } },
      { id: "DATA-H", value: { mode: "auto", interval: 0 } },
    ],
    request: "Для каждого примера определи соответствие приведённой схеме и объясни результат.",
  },
  scenario: {
    feature: `Feature: Предпросмотр черновика
  @story:US-1
  Rule: Владелец видит результат предпросмотра
    Actor: владелец
    Goal: проверить черновик
    Benefit: заметить ошибку перед передачей
    Outcome: shown | предпросмотр показан
    ScenarioRef: shown | SCEN-preview#shown
    Outcome: rejected | запрос отклонён
    ScenarioRef: rejected | SCEN-preview#denied

    @id:SCEN-preview
    Scenario Outline: Показ результата
      Given черновик имеет состояние <state>
      When владелец открывает предпросмотр
      Then система возвращает <result>

      Examples:
        | example_id | state    | result     |
        | shown      | valid    | preview    |
        | rejected   | invalid  | error      |
`,
    request: "Проверь связи ScenarioRef в примере; объясни результат и предложи необходимые исправления.",
  },
};
