Feature: Grill stage

  @story:US-1
  Rule: The interview ships with the package and writes into the specification
    Actor: Agent driving the session
    Goal: Run one interview whose results land in the specification being discussed
    Benefit: No answer is retyped and no Markdown copy drifts from the corpus
    Covers: FR-1
    Outcome: vendored | The vendored skill writes only through the specification tools
    ScenarioRef: vendored | SCEN-grill-vendored

    @feature1 @AC-1.1 @id:SCEN-grill-vendored
    Scenario: The vendored skill has no file target
      Given the vendored interview skill installed for the harness
      When its text is inspected
      Then it names the current specification as the only write target and contains no GLOSSARY.md path

  @story:US-2
  Rule: Nothing is written before the interview is recorded
    Actor: Agent driving the session
    Goal: Be refused until a receipt proves the interview happened for this specification
    Benefit: A model can never be invented from an unrecorded conversation
    Covers: FR-2, FR-3
    Outcome: receipted | A receipt from this specification is the only key
    Outcome: states | Four states, and only the complete one admits a write
    ScenarioRef: receipted | SCEN-grill-receipt-required
    ScenarioRef: states | SCEN-grill-stale

    @feature2 @AC-2.1 @id:SCEN-grill-receipt-required
    Scenario: A receipt from another specification opens nothing
      Given two specifications, only one holding a receipt
      When a write is attempted on each
      Then the one without a receipt is refused and the foreign receipt opens nothing

    @feature3 @AC-3.1 @id:SCEN-grill-stale
    Scenario: Changed artifacts make the stage stale
      Given a complete receipt
      When a term or a decision changes afterwards
      Then the stage becomes stale and writes are refused until the receipt is rewritten

  @story:US-3
  Rule: The refusal tells the agent exactly what to do next
    Actor: Agent driving the session
    Goal: Act on one refusal without inferring the protocol
    Benefit: The gate is a guide, not a wall
    Covers: FR-4
    Outcome: guided | The refusal carries the state, the gap, the human question and the next call
    ScenarioRef: guided | SCEN-grill-refusal-package

    @feature4 @AC-4.1 @id:SCEN-grill-refusal-package
    Scenario: One refusal is enough to continue
      Given a specification at not_started
      When a write is attempted
      Then the refusal names the state, the gap, the human question and the exact next call

  @story:US-4
  Rule: The owner reads what they approve
    Actor: Specification owner
    Goal: See one plain line per target before confirming
    Benefit: An approval means the owner understood the content, not the identifiers
    Covers: FR-5
    Outcome: briefed | Every target arrives with a plain-language line and what changes
    ScenarioRef: briefed | SCEN-grill-human-brief

    @feature5 @AC-5.1 @id:SCEN-grill-human-brief
    Scenario: A confirmation arrives readable
      Given a specification with review targets
      When the agent asks the owner to confirm
      Then every target carries a plain line and a decision without that brief is refused
