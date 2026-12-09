Feature: BPMN process model

  @case:UC-1 @story:US-1
  Rule: Author and store a canonical process model
    Actor: Specification author
    Boundary: The specification directory, the scaffold, and the BPMN library
    Trigger: The author creates a specification or updates its process
    Precondition: The specification exists and its trace targets are defined
    Success: The stored model parses, has complete geometry, and its links resolve
    Step: create | Create the process document from the canonical template
    Step: extend | Add flow nodes, gateways, and sequence flows with stable identifiers
    Step: trace | Attach a trace link to a requirement, a scenario, or a branch
    Step: check | Run the parse, trace, and diagram checks
    Branch: accepted | check | every link resolves and every diagram entry exists | store the document | end
    Branch: rejected | check | a link or a diagram entry is missing | return the diagnostics with element identifiers | end
    ScenarioRef: accepted | SCEN-bpmn-canonical-document
    ScenarioRef: rejected | SCEN-bpmn-rejected-link

    @feature3 @AC-3.1 @id:SCEN-bpmn-rejected-link
    Scenario: A model with a dangling link is not stored
      Given a process element whose trace names a requirement that does not exist
      When the author asks to store the model
      Then the check returns a broken reference naming the element and the target

  @case:UC-2 @story:US-2
  Rule: Follow a trace link from the model back to the specification
    Actor: Specification reviewer
    Boundary: The corpus graph and the trace extension inside the model
    Trigger: The reviewer opens a requirement or a process element
    Precondition: The model parses and carries at least one trace link
    Success: The link resolves to one target and the reverse path names the element
    Step: open | Read the process document and its trace extension
    Step: follow | Follow a trace link to the requirement, scenario, or branch it names
    Step: report | Report inbound model references when the target is read
    Branch: resolved | follow | the target exists in the same specification | show the element identifier and its kind | end
    Branch: unresolved | follow | the target is missing, unqualified, or malformed | refuse with the reference diagnostic | end
    ScenarioRef: resolved | SCEN-bpmn-reverse-traceability
    ScenarioRef: unresolved | SCEN-bpmn-branch-anchor

  @case:UC-3 @story:US-3
  Rule: Consume the model without a modeling tool
    Actor: Agent or reader
    Boundary: The specification tools and the read-only viewer
    Trigger: The user asks about the process or opens the document
    Precondition: The specification owns a process document or declares an exemption
    Success: The process, its elements, and its links are readable and the obligation is reported
    Step: read | Read the document as text through the specification tools
    Step: query | List elements, flows, and inbound references
    Step: enforce | Run the opt-in process model check
    Step: render | Render the document in the read-only viewer
    Branch: readable | read | the document is canonical and parses | return the XML and its elements | end
    Branch: unreadable | read | the document is unsafe or malformed | return a diagnostic instead of an attachment | end
    Branch: flagged | enforce | the specification declares the model required | report a missing document or incomplete geometry | end
    ScenarioRef: readable | SCEN-bpmn-read-surface
    ScenarioRef: flagged | SCEN-bpmn-opt-in-enforcement

  @case:UC-4 @story:US-4
  Rule: Declare decisions and derive candidates from patterns
    Actor: Specification author
    Boundary: The decision document, the pattern catalogue, and the project glossary
    Trigger: The author models a gateway whose condition matters or drafts a story from the process
    Precondition: The process document parses and the gateway carries an identifier
    Success: The condition lives in one decision table and each candidate names its pattern
    Step: extract | Move the gateway condition into a decision table
    Step: bind | Link the gateway to the decision through the trace extension
    Step: derive | Derive a candidate story or scenario from a declared pattern
    Step: normalise | Normalise labels through the project glossary
    Branch: bound | bind | the decision exists and carries a hit policy | report the decision and its rules | end
    Branch: unbound | bind | the decision is missing or the table has no hit policy | return the diagnostic | end
    Branch: normalised | normalise | every label resolves in the glossary | accept the candidate for review | end
    Branch: unknown-term | normalise | a label is absent from the glossary | report a warning and keep the candidate | end
    ScenarioRef: bound | SCEN-bpmn-dmn-decisions
    ScenarioRef: normalised | SCEN-bpmn-pattern-catalogue

  @case:UC-5 @story:US-5
  Rule: Compile the model into candidates
    Actor: Specification author
    Boundary: The process document, the decision document, the baseline specification, and the glossary
    Trigger: The author asks for candidates after the model changed
    Precondition: The process parses, every gateway names a decision, and the baseline defines the referenced identifiers
    Success: Each path yields at most one candidate, no identifier is invented, and a second run changes nothing
    Step: normalise | Normalise labels through the project glossary
    Step: enumerate | Enumerate paths from start to end and refuse cycles
    Step: resolve | Resolve each gateway through its decision table
    Step: map | Map each path to a declared branch of the use case
    Step: phrase | Phrase each element with the pattern catalogue
    Branch: compiled | phrase | every path has a row and a branch | return the candidates as a reviewable diff | end
    Branch: gap | resolve | a row or a branch is missing | report the gap and stop that path | end
    Branch: drift | enumerate | a re-run would change approved text | report the drift | end
    ScenarioRef: compiled | SCEN-bpmn-compile-candidates

  @case:UC-6 @story:US-6
  Rule: Drive authoring stage by stage
    Actor: Agent driving the session
    Boundary: The pipeline check, the interview record, and the authoring tools
    Trigger: The user asks to build or change the model
    Precondition: The specification exists and its stage is known
    Success: Each stage completes with its artifacts valid before the next begins
    Step: ask-stage | Read the current stage, its artifacts, and its rules
    Step: interview | Ask one blocking question and record the answer with its source
    Step: write | Write only through spec_patch within the current stage
    Step: advance | Re-run the pipeline check to confirm the stage advanced
    Branch: advanced | advance | the stage artifacts validate | report the next stage | end
    Branch: blocked | write | the write belongs to a later stage | refuse with the missing prerequisite | end
    Branch: unanswered | interview | a field has no recorded answer | report it instead of defaulting | end
    ScenarioRef: blocked | SCEN-bpmn-pipeline-stage
    ScenarioRef: unanswered | SCEN-bpmn-interview-authoring

  @case:UC-7 @story:US-7
  Rule: Establish terms and process facts first
    Actor: Specification author
    Boundary: GLOSSARY.yaml, PROCESS_BRIEF.yaml, and the model
    Trigger: The user starts a specification that needs a process model
    Precondition: The baseline specification declares its requirements
    Success: Terms resolve and every model element names a brief fact
    Step: terms | Collect canonical terms, synonyms and forbidden forms
    Step: facts | Collect actors, triggers, outcomes, decisions, entities and exceptions
    Step: validate | Check that relations resolve and every brief field has a source
    Branch: ready | validate | all terms resolve and every field is answered | the model may be drafted | end
    Branch: incomplete | validate | a term or an answer is missing | report the gap and stop drafting | end
    ScenarioRef: ready | SCEN-bpmn-yaml-glossary
    ScenarioRef: incomplete | SCEN-bpmn-process-brief

  @case:UC-8 @story:US-8
  Rule: Run the interview, map it, and record the stage
    Actor: Agent driving the session
    Boundary: The shipped skills, the specification directory, and the pipeline check
    Trigger: The user starts a specification that needs a process model
    Precondition: The specification exists and the pipeline reports the grill stage
    Success: The interview produced artifacts, the mapping wrote canonical documents, and a receipt records both
    Step: interview | Run the grilling interview and keep its output
    Step: map | Map the output to glossary terms, decisions, and brief fields
    Step: receipt | Write the stage receipt with artifact hashes
    Step: check | Re-run the pipeline check and confirm the stage is recorded
    Branch: recorded | check | the receipt validates and the hashes match | the next stage opens | end
    Branch: unverified | map | no grill receipt exists | record unverified and block compile and done | end
    Branch: drifted | receipt | an artifact changed after the receipt | report the mismatch | end
    ScenarioRef: recorded | SCEN-bpmn-stage-receipt
    ScenarioRef: unverified | SCEN-bpmn-grill-skills
