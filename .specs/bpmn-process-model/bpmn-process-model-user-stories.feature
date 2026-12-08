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
