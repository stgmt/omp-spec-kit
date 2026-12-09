Feature: BPMN process model

  @story:US-1
  Rule: An author makes the process model part of the specification
    Actor: Specification author
    Goal: Keep one explainable BPMN process next to the requirements it belongs to
    Benefit: Readers see who does what, and the model is checked instead of trusted
    Covers: FR-1, FR-2, FR-8
    Outcome: canonical | The specification owns exactly one canonical process document
    Outcome: projection | Every flow node and every flow is addressable in the graph
    Outcome: template | A new specification starts from a model with complete geometry
    ScenarioRef: canonical | SCEN-bpmn-canonical-document
    ScenarioRef: projection | SCEN-bpmn-graph-projection
    ScenarioRef: template | SCEN-bpmn-template-geometry

    @feature1 @AC-1.1 @id:SCEN-bpmn-canonical-document
    Scenario: One canonical process document is served as text
      Given a specification directory holding the file bpmn-process-model-process.bpmn
      When the specification documents are listed and read
      Then the file is a document with XML content and an attachment read is refused

    @feature2 @AC-2.1 @id:SCEN-bpmn-graph-projection
    Scenario: Flow nodes and flows become addressable elements
      Given a process document with three flow nodes and two sequence flows
      When the corpus graph is built for that specification
      Then each element appears with its BPMN identifier, type, and flow endpoints

    @feature8 @AC-8.1 @id:SCEN-bpmn-template-geometry
    Scenario: A new specification receives a model with geometry
      Given a specification created through the scaffold
      When the stored process document is parsed
      Then every flow node has a shape and every flow has an edge with waypoints

  @story:US-2
  Rule: A reviewer follows a trace link in both directions
    Actor: Specification reviewer
    Goal: See which requirement or branch a process step implements
    Benefit: A drifted or dangling link is a diagnostic instead of a hope
    Covers: FR-3, FR-4, FR-5
    Outcome: contract | A trace link resolves by identifier and never by label
    Outcome: reverse | A requirement shows the model elements that reference it
    Outcome: branch | A sequence flow can name an addressable use case branch
    ScenarioRef: contract | SCEN-bpmn-trace-contract
    ScenarioRef: reverse | SCEN-bpmn-reverse-traceability
    ScenarioRef: branch | SCEN-bpmn-branch-anchor

    @feature3 @AC-3.1 @id:SCEN-bpmn-trace-contract
    Scenario: A dangling trace link becomes a diagnostic
      Given a process element whose trace names a requirement that does not exist
      When the corpus resolves references
      Then a broken reference diagnostic names the element and the target

    @feature4 @AC-4.1 @id:SCEN-bpmn-reverse-traceability
    Scenario: A requirement shows its inbound model references
      Given a requirement referenced by two process elements
      When the reader inspects that requirement through the graph
      Then two inbound trace edges name the element identifiers and their kinds

    @feature5 @AC-5.1 @id:SCEN-bpmn-branch-anchor
    Scenario: A sequence flow names a declared branch
      Given a use case with a branch declaration and a flow whose trace names that branch
      When the Gherkin pair and the process document are parsed together
      Then the branch is an addressable node and the link resolves to it

  @story:US-3
  Rule: A reader consumes the model without a modeling tool
    Actor: Agent or reader without a modeler
    Goal: Read the process, its elements, and its links through the specification tools
    Benefit: The model is usable in review and in implementation without a desktop editor
    Covers: FR-6, FR-7, FR-9, FR-10
    Outcome: read | Elements and links are readable through the existing tools
    Outcome: enforcement | The model is required only where the specification says so
    Outcome: skill | The authoring rules arrive with the package
    Outcome: viewer | The diagram is readable and the watermark stays intact
    ScenarioRef: read | SCEN-bpmn-read-surface
    ScenarioRef: enforcement | SCEN-bpmn-opt-in-enforcement
    ScenarioRef: skill | SCEN-bpmn-authoring-skill
    ScenarioRef: viewer | SCEN-bpmn-viewer-watermark

    @feature6 @AC-6.1 @id:SCEN-bpmn-read-surface
    Scenario: Elements and links are read through the tool surface
      Given a specification owning a process document
      When an agent lists its elements and traces with the specification tools
      Then the elements carry type, name, and endpoints and the tool surface stays at nine

    @feature7 @AC-7.1 @id:SCEN-bpmn-opt-in-enforcement
    Scenario: The check reports only declared obligations
      Given one specification with the model flag required and one without any flag
      When the opt-in check runs over both specifications
      Then the declared one reports a missing document and the other only a warning

    @feature9 @AC-9.1 @id:SCEN-bpmn-authoring-skill
    Scenario: The authoring rules come from the installed package
      Given an installed package and a fresh host catalogue
      When the skills catalogue is built
      Then the process model skill is present with host-qualified tool names

    @feature10 @AC-10.1 @id:SCEN-bpmn-viewer-watermark
    Scenario: The diagram renders without losing the watermark
      Given a valid process document opened in the read-only viewer
      When the diagram is rendered
      Then the bpmn.io watermark stays visible and the document is unchanged

  @story:US-4
  Rule: Decisions and phrases are declared, not improvised
    Actor: Specification author
    Goal: Keep decision logic in one table and phrase candidates from a named pattern
    Benefit: A condition or a sentence has one declared source and can be checked
    Covers: FR-11, FR-12
    Outcome: decisions | A gateway names one decision table instead of repeating the condition
    Outcome: phrasing | A candidate sentence comes from a declared pattern and the glossary
    ScenarioRef: decisions | SCEN-bpmn-dmn-decisions
    ScenarioRef: phrasing | SCEN-bpmn-pattern-catalogue

    @feature11 @AC-11.1 @id:SCEN-bpmn-dmn-decisions
    Scenario: A gateway names its decision
      Given a gateway whose trace names a decision in the decision document
      When the corpus resolves the link and reads the decision table
      Then the decision appears with its hit policy and rules and the link resolves to it

    @feature12 @AC-12.1 @id:SCEN-bpmn-pattern-catalogue
    Scenario: A candidate sentence comes from a declared pattern
      Given the skill catalogue and a project glossary
      When the author derives a candidate story from a process element
      Then the catalogue names the source construct, preconditions, and template and an absent term is a warning

  @story:US-5
  Rule: A compiler turns the model into candidate examples
    Actor: Specification author
    Goal: Get candidate stories and scenarios from the model and the decisions behind it
    Benefit: Nothing is retyped from a picture and every candidate can be checked against the baseline
    Covers: FR-13
    Outcome: compile | Every enumerated path yields at most one reviewable candidate
    ScenarioRef: compile | SCEN-bpmn-compile-candidates

    @feature13 @AC-13.1 @id:SCEN-bpmn-compile-candidates
    Scenario: A path with its decision row becomes a candidate
      Given a process with a decision gateway whose table has three rows
      When the compiler enumerates the paths and resolves each gateway
      Then each covered path yields one candidate and an uncovered row is reported instead of guessed

  @story:US-6
  Rule: The pipeline tells the agent what to do next
    Actor: Agent driving the specification session
    Goal: Move through brief, schema, process, decisions, trace and compile in order
    Benefit: No stage is skipped and the rules for each stage are handed over explicitly
    Covers: FR-14, FR-15
    Outcome: staged | The current stage and its rules are reported and out-of-order writes are refused
    Outcome: interview | The brief and the glossary are filled from recorded answers, not defaults
    ScenarioRef: staged | SCEN-bpmn-pipeline-stage
    ScenarioRef: interview | SCEN-bpmn-interview-authoring

    @feature14 @AC-14.1 @id:SCEN-bpmn-pipeline-stage
    Scenario: A write that belongs to a later stage is refused
      Given a specification sitting at the process stage
      When the agent asks for the pipeline and attempts a decision write
      Then the stage and its rules are reported and the write is refused naming the missing prerequisite

    @feature15 @AC-15.1 @id:SCEN-bpmn-interview-authoring
    Scenario: The brief is filled from answers
      Given an empty process brief and a user in the session
      When the agent collects the brief through one blocking question at a time
      Then each recorded answer carries its source and an unanswered field is reported instead of defaulted

  @story:US-7
  Rule: Structured inputs exist before the model
    Actor: Specification author
    Goal: Keep terms and process facts in machine-readable files
    Benefit: Labels are normalised and the model names only facts the brief established
    Covers: FR-16, FR-17
    Outcome: glossary | Terms and their relations live in one validated YAML file
    Outcome: brief | Actors, triggers, decisions and entities are established before drafting
    ScenarioRef: glossary | SCEN-bpmn-yaml-glossary
    ScenarioRef: brief | SCEN-bpmn-process-brief

    @feature16 @AC-16.1 @id:SCEN-bpmn-yaml-glossary
    Scenario: A term outside the glossary is reported
      Given a glossary where two terms relate through broader and narrower
      When a scenario step uses a term that the file does not define
      Then the missing term is a warning and a broken relation is rejected

    @feature17 @AC-17.1 @id:SCEN-bpmn-process-brief
    Scenario: A model cannot name what the brief never established
      Given a specification that declares the model required and has no brief
      When the model is drafted
      Then the draft is refused for an unnamed actor, decision, or data object

  @story:US-8
  Rule: The pipeline leaves a verifiable record of every stage
    Actor: Agent driving the session
    Goal: Prove that each stage happened and prove what it produced
    Benefit: A later stage cannot be built on an assumption that was never recorded
    Covers: FR-18, FR-19, FR-20, FR-21
    Outcome: grill | The interview and its mapping ship with the package and leave evidence
    Outcome: receipts | Every stage writes a receipt that the graph exposes
    Outcome: rules | Stage rules exist in one table and skills only point at it
    Outcome: project-glossary | Terms resolve against one project glossary with spec overlays
    ScenarioRef: grill | SCEN-bpmn-grill-skills
    ScenarioRef: receipts | SCEN-bpmn-stage-receipt
    ScenarioRef: rules | SCEN-bpmn-single-rule-source
    ScenarioRef: project-glossary | SCEN-bpmn-project-glossary

    @feature18 @AC-18.1 @id:SCEN-bpmn-grill-skills
    Scenario: Interview artifacts become canonical documents
      Given the shipped interview and mapping skills and a specification at the grill stage
      When the interview runs and the mapping step writes the results
      Then the brief cites interview artifacts and a mapping without a receipt is marked unverified

    @feature19 @AC-19.1 @id:SCEN-bpmn-stage-receipt
    Scenario: A completed stage is recorded
      Given a stage that produced its artifacts
      When its receipt is written and the corpus is rebuilt
      Then a stage node documents each artifact and an unverified stage blocks compile and done

    @feature20 @AC-20.1 @id:SCEN-bpmn-single-rule-source
    Scenario: A copied rule set fails the drift test
      Given the stage table and the shipped skills
      When a skill restates the rules instead of pointing at the table
      Then the drift test fails

    @feature21 @AC-21.1 @id:SCEN-bpmn-project-glossary
    Scenario: A project term wins unless overridden with a reason
      Given a project glossary and a specification overlay
      When the overlay contradicts a project definition
      Then the conflict is reported and a forbidden form is reported in steps
