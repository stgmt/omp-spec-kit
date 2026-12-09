# Functional Requirements

## FR-1: Own one canonical process document

Every specification MAY own exactly one canonical BPMN process document at `.specs/<slug>/<slug>-process.bpmn`. The document SHALL be a `BPMN_PROCESS` corpus document, SHALL be treated as text (`.bpmn` joins `TEXT_EXTENSIONS`), and SHALL be readable and writable through the specification tools. A read through the attachment route SHALL be refused with the existing text-document contract, and a second process file with any other name SHALL NOT become a corpus document. A specification without a process document SHALL remain valid.

**Acceptance:** [AC-1.1](ACCEPTANCE_CRITERIA.md#ac-11-canonical-process-document)

## FR-2: Project the model into the graph

For every parsed process document the graph SHALL create one `BPMN_ELEMENT` node per flow node and per sequence flow, keyed by the BPMN `id`, carrying the element type, the display name, and the source and target of a flow. The builder SHALL emit `BPMN_MALFORMED` when the XML does not parse or a flow node lacks an `id`, and `BPMN_DI_INCOMPLETE` when a flow node has no `BPMNShape` or a sequence flow has no `BPMNEdge`. Diagram diagnostics SHALL be warnings, so a model without geometry remains readable; the opt-in check of FR-7 SHALL promote them to findings.

**Acceptance:** [AC-2.1](ACCEPTANCE_CRITERIA.md#ac-21-graph-projection-and-diagram-completeness)

## FR-3: Keep trace links in the XML and validate them

Trace links SHALL be stored only inside `bpmn:extensionElements` as repeated `<omp:trace ref="..." kind="..."/>` in the `https://omp.dev/bpmn` namespace, with unprefixed attributes, a `ref` of `<spec-slug>:<LOCAL-ID>` or `#<bpmn-element-id>`, and a `kind` of `REFS` or `COVERS`. Resolution SHALL run through the existing reference pipeline, so a malformed target yields `MALFORMED_REFERENCE`, an unqualified cross-specification target yields `UNQUALIFIED_CROSS_SPEC_REFERENCE`, and a missing target yields `BROKEN_REFERENCE`; a duplicate link on one element SHALL yield `BPMN_TRACE_DUPLICATE`. A BPMN link SHALL NOT create a `TESTED_BY` edge and SHALL NOT claim test success.

**Acceptance:** [AC-3.1](ACCEPTANCE_CRITERIA.md#ac-31-trace-contract-and-diagnostics)

## FR-4: Show inbound references on the target

Reading a requirement, acceptance criterion, story, use case, branch, or scenario SHALL expose every BPMN element that references it, with the element id, the element type, and the link kind, through a `BPMN_TRACE` edge from `BPMN_ELEMENT` to the target. The reverse view SHALL be derived from the XML on every build and SHALL NOT be stored in the target document. An unreferenced requirement SHALL NOT be reported as an error.

**Acceptance:** [AC-4.1](ACCEPTANCE_CRITERIA.md#ac-41-reverse-traceability)

## FR-5: Make Gherkin branches addressable

The Gherkin parser SHALL expose each `Branch:` declaration of a use case as a `BRANCH` node with the canonical id `<slug>:UC-<n>#<branch-id>`, and SHALL accept that id as a trace target. A reference to an undeclared branch SHALL yield `BROKEN_REFERENCE`; a duplicate branch id inside one use case SHALL yield `DUPLICATE_DEFINITION`. The existing `Step` declarations SHALL keep their current inline form and SHALL NOT become nodes in this release.

**Acceptance:** [AC-5.1](ACCEPTANCE_CRITERIA.md#ac-51-addressable-branches)

## FR-6: Read the model through the existing tools

`spec_documents(action="read")` SHALL return the process document as text, and `spec_documents(action="list")` SHALL list it under documents rather than attachments. `spec_entities(mode="find", kinds=["BPMN_ELEMENT"])` SHALL return the elements of one specification with their type, name, flow endpoints, and trace count, and `spec_graph(view="edges")` SHALL return the `BPMN_TRACE` edges. The tool surface SHALL remain the nine existing tools; no new tool SHALL be introduced for this feature.

**Acceptance:** [AC-6.1](ACCEPTANCE_CRITERIA.md#ac-61-read-surface)

## FR-7: Enforce the model only where it is declared

The README of a specification SHALL carry at most one line `Process-Model: required` or `Process-Model: exempt — <reason>`; this specification itself uses the exempt form with a reason. `spec_inspect(check="bpmnCoverage")` SHALL report, for the requested scope: a missing or duplicated flag as `BPMN_FLAG_MISSING` (warning), a malformed flag as `BPMN_FLAG_INVALID` (error), `required` without a process document as `BPMN_DOCUMENT_MISSING` (error), `required` with incomplete geometry as `BPMN_DI_INCOMPLETE` (error), and an `exempt` flag whose reason is empty as `BPMN_EXEMPTION_UNJUSTIFIED` (error). No flag SHALL be reported as a warning only, so the existing corpus keeps its current readiness and validation verdicts.

**Acceptance:** [AC-7.1](ACCEPTANCE_CRITERIA.md#ac-71-opt-in-enforcement)

## FR-8: Ship a template and generate missing geometry

`createSpec` SHALL write the process document from a canonical template containing one process, one start event, one user task, one exclusive gateway with a default and a conditional flow, two end events, and `bpmn:incoming`/`bpmn:outgoing` references on every flow node. Before the document is stored, missing geometry SHALL be generated with `bpmn-auto-layout`, so the stored template carries one `BPMNShape` per flow node and one `BPMNEdge` with waypoints per sequence flow. Regenerating geometry for an unchanged model SHALL produce byte-identical DI.

**Acceptance:** [AC-8.1](ACCEPTANCE_CRITERIA.md#ac-81-template-and-generated-geometry)

## FR-9: Register an authoring skill from the package

The package SHALL register a `bpmn-process-model` skill at load time from its installed copy, with host-qualified tool names (`mcp__omp-spec-kit__<rawName>`), and SHALL NOT copy it into the user tree. The skill SHALL state when a model is warranted, the naming rules for tasks, events, and gateways, the descriptive BPMN 2.0.2 boundary, the trace contract, the geometry requirement, and the exemption wording. A package upgrade SHALL change the instructions without a stale copy remaining.

**Acceptance:** [AC-9.1](ACCEPTANCE_CRITERIA.md#ac-91-authoring-skill)

## FR-10: Render the model read-only

The GUI SHALL render a process document through `bpmn-js` in read-only mode and SHALL keep the bpmn.io watermark visible and unobstructed. Rendering SHALL NOT write to the document and SHALL NOT regenerate geometry. A document that fails to parse or declares a doctype SHALL show the diagnostic message instead of an empty canvas.

**Acceptance:** [AC-10.1](ACCEPTANCE_CRITERIA.md#ac-101-viewer-and-watermark)

## FR-11: Own one canonical decision document and bind gateways to it

Every specification MAY own exactly one canonical DMN decision document at `.specs/<slug>/<slug>-decisions.dmn`, classified as `DMN_DECISIONS` and served as text. The document SHALL be parsed into `DECISION_TABLE` nodes whose local id is `DMN-<n>`, carrying the decision name, the hit policy, and the rule rows of its decision table; the existing `DEC-<n>` identifiers of DESIGN decisions SHALL remain reserved for those decisions and SHALL NOT be reused. A BPMN gateway or task SHALL name a decision through `<omp:trace ref="<slug>:DMN-<n>" kind="REFS"/>`; a reference to a missing decision SHALL yield `BROKEN_REFERENCE`, a decision table without a hit policy SHALL yield `DMN_HIT_POLICY_MISSING`, and a duplicated `DMN-<n>` SHALL yield `DUPLICATE_DEFINITION`. The decision table SHALL be the authoritative statement of a condition; a condition repeated verbatim in a BPMN flow and in the table SHALL be reported as `DMN_CONDITION_DUPLICATED` at warning severity.

**Acceptance:** [AC-11.1](ACCEPTANCE_CRITERIA.md#ac-111-decision-document)

## FR-12: Ship the transformation pattern catalogue and use the project glossary

The authoring skill of FR-9 SHALL carry the transformation pattern catalogue: each pattern SHALL declare a source construct, its preconditions, and a target template, and the catalogue SHALL state that it is non-exhaustive and that a template produces a candidate, not an approved example. Label normalisation SHALL use the existing project glossary through the glossary operations of the specification tools; a template SHALL NOT hard-code a label that the glossary forbids, and a term that is absent from the glossary SHALL be reported as `GLOSSARY_TERM_MISSING` at warning severity. No new glossary file SHALL be introduced by this specification.

**Acceptance:** [AC-12.1](ACCEPTANCE_CRITERIA.md#ac-121-pattern-catalogue-and-glossary)

## FR-13: Compile the model into candidate specification text

The compiler SHALL read four inputs: the process document, the decision document, the current specification as the baseline, and the project glossary. It SHALL emit candidates in the canonical shapes only: user-story Rules with `Actor`, `Goal`, `Benefit`, `Covers`, declared `Outcome` entries and `ScenarioRef` links; use-case Rules with `Actor`, `Boundary`, `Trigger`, `Precondition`, `Success`, `Step` and `Branch` declarations; and scenarios with explicit `Given`, `When`, `Then`.

Enumeration SHALL be path-based: every path from a start event to an end event becomes at most one candidate, and a gateway SHALL be resolved through the decision table it names. A combination that no table row covers SHALL be reported as `COMPILE_UNCOVERED_DECISION` and SHALL NOT be filled by guessing. An existing branch of the use case SHALL be reused by id instead of being re-declared, and a path that maps to no declared branch SHALL be reported as `COMPILE_UNMAPPED_BRANCH`.

The compiler SHALL reference only identifiers that already exist in the same specification; it SHALL NEVER write a requirement, criterion, story or use-case definition. A missing requirement SHALL appear as a question in the draft body, not as an invented `FR-<n>`.

The output SHALL be deterministic and idempotent: the same inputs produce byte-identical candidates, and a re-run over an unchanged specification produces an empty diff. The compiler SHALL NOT write specification bytes: it SHALL return a proposal through `spec_patch` for the owner to review and approve, and an unapproved candidate SHALL NOT count as coverage.

**Acceptance:** [AC-13.1](ACCEPTANCE_CRITERIA.md#ac-131-compilation)

## FR-14: Guide the author through ordered pipeline stages

`spec_inspect(check="pipeline")` SHALL return, for one specification, the current stage among `brief`, `schema`, `process`, `decisions`, `trace`, `compile` and `done`, the artifacts that stage requires, and the exact rule set for it. A write that belongs to a later stage SHALL be refused with `PIPELINE_OUT_OF_ORDER` naming the missing prerequisite, and a stage SHALL advance only when its artifacts validate. The check SHALL be read-only and SHALL NOT change readiness, validation, or the task surface.

**Acceptance:** [AC-14.1](ACCEPTANCE_CRITERIA.md#ac-141-pipeline-stages)

## FR-15: Author through an interview, never by hand

A specification that owns a brief or a glossary SHALL be filled through an agent interview: the agent asks one blocking question at a time, records the answer as evidence in the brief or glossary, and writes only through `spec_patch`. A value without a recorded answer SHALL be reported as `BRIEF_UNANSWERED`, and an agent SHALL NOT substitute a default for a missing answer. The user SHALL NOT be required to edit specification files directly.

**Acceptance:** [AC-15.1](ACCEPTANCE_CRITERIA.md#ac-151-interview-authoring)

## FR-16: Keep the glossary in YAML with graph relations

Every specification MAY own `.specs/<slug>/GLOSSARY.yaml` with `schema: omp-spec-kit/glossary@1`: terms keyed by canonical form, each with a required definition, optional synonyms and forbidden forms, and optional `broader`, `narrower` and `related` relations that MUST resolve to other terms in the same file. A model label or scenario step using a term outside the file SHALL yield `GLOSSARY_TERM_MISSING` at warning severity, and a forbidden form in a scenario step SHALL yield `GLOSSARY_FORBIDDEN_TERM` at error severity. No Markdown glossary SHALL be introduced by this specification.

**Acceptance:** [AC-16.1](ACCEPTANCE_CRITERIA.md#ac-161-yaml-glossary)

## FR-17: Require a process brief before a required model

A specification that declares `Process-Model: required` SHALL own `.specs/<slug>/PROCESS_BRIEF.yaml` naming actors, triggers, outcomes, decision points (each naming its decision table), data entities, exceptions, and threshold owners. Each field SHALL carry an `answer` and a `source` naming the interview record. The compiler SHALL read the brief before the model and SHALL refuse to draft a lane, a decision, or a data object that the brief does not name, reporting `BRIEF_FIELD_MISSING`.

**Acceptance:** [AC-17.1](ACCEPTANCE_CRITERIA.md#ac-171-process-brief)

## FR-18: Ship the interview and the mapping as two skills

The package SHALL ship two skills installed at user scope for every supported harness: `bpmn-grill`, a vendored copy of the grilling interview whose header names its source and copy date, and `bpmn-map`, which converts the interview output into `GLOSSARY.yaml`, `PROCESS_BRIEF.yaml` and `DEC-<n>` decisions. The pipeline SHALL accept a brief only from a `grill` stage receipt, and every brief field SHALL cite an artifact the interview produced. A mapping performed without that receipt SHALL be allowed but recorded as `unverified`.

**Acceptance:** [AC-18.1](ACCEPTANCE_CRITERIA.md#ac-181-shipped-interview-skills)

## FR-19: Record every stage in a receipt

Each stage SHALL write `<stage>-receipt.yaml` in the specification directory as the canonical document kind `PIPELINE_RECEIPT`, carrying `stage`, `at`, `actor`, the artifact paths with their hashes, and `verified`. The graph SHALL expose one `STAGE-<NAME>` node per receipt with a `DOCUMENTS` edge to each artifact. A missing receipt, or a receipt whose artifact hash no longer matches, SHALL be reported as `PIPELINE_STAGE_UNRECORDED`, and an `unverified` stage SHALL block `compile` and `done`.

**Acceptance:** [AC-19.1](ACCEPTANCE_CRITERIA.md#ac-191-stage-receipts)

## FR-20: Keep the stage rules in exactly one place

The stage rule set SHALL exist only as the table inside `<slug>_SCHEMA.md`; the shipped skills SHALL reference that document by anchor instead of restating the rules. A drift test SHALL fail when a skill, a tool description, or a refusal message carries a copy that differs from the table.

**Acceptance:** [AC-20.1](ACCEPTANCE_CRITERIA.md#ac-201-single-rule-source)

## FR-21: Keep the project glossary on the glossary branch

The project SHALL own one glossary on the existing `glossary` branch at `glossary/<project>/GLOSSARY.yaml`, using the same schema as a specification glossary. A specification MAY add a term or override a project term; an override that contradicts the project definition without a stated reason SHALL be reported as `GLOSSARY_CONFLICT`. A forbidden form declared in either layer SHALL apply to scenario steps.

**Acceptance:** [AC-21.1](ACCEPTANCE_CRITERIA.md#ac-211-project-glossary)
