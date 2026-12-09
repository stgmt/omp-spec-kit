# bpmn-process-model

Status: DRAFT

## TASK-1 — Canonical BPMN_PROCESS document kind served as text

- **Status:** todo
- **Requirements:** FR-1
- **Coverage scope:** fr-1
- **Done When:** Done when .specs/<slug>/<slug>-process.bpmn is a corpus document, a specification document read returns its XML as text, an attachment read is refused, and no second file can become canonical.

## TASK-2 — BPMN parser projects flow nodes and flows into the graph

- **Status:** todo
- **Requirements:** FR-2
- **Coverage scope:** fr-2
- **Done When:** Done when every flow node and sequence flow becomes a BPMN_ELEMENT node keyed by its BPMN id with type, name, and flow endpoints, and the valid and no-di fixtures report the expected diagnostics.

## TASK-3 — Addressable Gherkin branch nodes

- **Status:** todo
- **Requirements:** FR-5
- **Coverage scope:** fr-5
- **Done When:** Done when each Branch declaration becomes a BRANCH node with the canonical id <slug>:UC-<n>#<branch-id>, an undeclared branch yields BROKEN_REFERENCE, a duplicate branch id yields DUPLICATE_DEFINITION, and steps keep their inline form.

## TASK-4 — omp:trace contract and reference validation

- **Status:** todo
- **Requirements:** FR-3
- **Coverage scope:** fr-3
- **Done When:** Done when REFS and COVERS links resolve by identifier, the round-trip contract test preserves both links and their attributes, and malformed, unqualified, broken, and duplicate links each report their code without producing TESTED_BY.

## TASK-5 — BPMN_TRACE edges and the reverse view

- **Status:** todo
- **Requirements:** FR-4
- **Coverage scope:** fr-4
- **Done When:** Done when BPMN_TRACE edges land on requirements, criteria, stories, use cases, branches, and scenarios, the endpoint matrix rejects an illegal pair, and a requirement without links stays valid.

## TASK-6 — Read surface for elements, flows, and traces

- **Status:** todo
- **Requirements:** FR-6
- **Coverage scope:** fr-6
- **Done When:** Done when spec_documents lists and returns the document as text, spec_entities returns BPMN_ELEMENT nodes with type, name, endpoints and trace count, spec_graph returns the edges, and the tool surface still has nine tools.

## TASK-7 — Opt-in bpmnCoverage inspect check

- **Status:** todo
- **Requirements:** FR-7
- **Coverage scope:** fr-7
- **Done When:** Done when the check reports a missing or duplicated flag as a warning, a malformed flag, missing document, incomplete geometry, or empty exemption reason as errors, and an absent line leaves readiness and the validation verdict unchanged.

## TASK-8 — Scaffold template with generated geometry

- **Status:** todo
- **Requirements:** FR-8
- **Coverage scope:** fr-8
- **Done When:** Done when createSpec stores the template with incoming and outgoing references, bpmn-auto-layout fills one shape per flow node and one edge with waypoints per flow, and regenerating an unchanged model is byte-identical.

## TASK-9 — Package-owned bpmn-process-model skill

- **Status:** todo
- **Requirements:** FR-9
- **Coverage scope:** fr-9
- **Done When:** Done when the skill is registered from the installed package, names only mcp__omp-spec-kit__ tools, states scope, naming, subset, trace, geometry, and exemption rules, and leaves no copy in the user tree after an upgrade.

## TASK-10 — Read-only BPMN viewer with the watermark intact

- **Status:** todo
- **Requirements:** FR-10
- **Coverage scope:** fr-10
- **Done When:** Done when the viewer renders read-only through bpmn-js, the bpmn.io watermark stays visible and unobstructed, the document bytes do not change, and an unsafe or malformed document shows the diagnostic text.

## TASK-11 — Canonical DMN decision document bound to gateways

- **Status:** todo
- **Requirements:** FR-11
- **Coverage scope:** fr-11
- **Done When:** Done when the decision document is a canonical text document, its decisions become DECISION nodes with hit policy and rule rows, a gateway trace resolves to one decision, and missing, duplicated, or hit-policy-less entries report their codes.

## TASK-12 — Transformation pattern catalogue bound to the project glossary

- **Status:** todo
- **Requirements:** FR-12
- **Coverage scope:** fr-12
- **Done When:** Done when the skill ships each pattern with source construct, preconditions, and template, states that the catalogue is non-exhaustive and the output is a candidate, normalises labels through the project glossary operations, and reports an absent term as a warning.

## TASK-13 — Compile BPMN and DMN into candidate specification text

- **Status:** todo
- **Requirements:** FR-13
- **Coverage scope:** fr-13
- **Done When:** Done when the compiler reads the process, the decisions, the baseline specification, and the glossary, emits candidate story and use-case blocks plus scenarios with explicit Given/When/Then, reuses declared branches by id, reports uncovered rows and unmapped paths, invents no identifier, writes nothing to .specs, and a second run over unchanged inputs produces an empty diff.

## TASK-14 — Pipeline stages with guards and stage rules

- **Status:** todo
- **Requirements:** FR-14
- **Coverage scope:** fr-14
- **Done When:** Done when spec_inspect returns the stage, its artifacts and its rule set, an out-of-order write is refused with PIPELINE_OUT_OF_ORDER naming the prerequisite, and the check changes neither readiness nor validation.

## TASK-15 — Interview-first authoring with recorded answers

- **Status:** todo
- **Requirements:** FR-15
- **Coverage scope:** fr-15
- **Done When:** Done when a brief or glossary value is produced only from a recorded interview answer, an unanswered field reports BRIEF_UNANSWERED, no default is substituted, and writes go through spec_patch without the user editing files.

## TASK-16 — YAML glossary with graph relations

- **Status:** todo
- **Requirements:** FR-16
- **Coverage scope:** fr-16
- **Done When:** Done when GLOSSARY.yaml validates against the schema, every broader, narrower and related target resolves, a missing term is a warning, a forbidden form in a step is an error, and no Markdown glossary is introduced.

## TASK-17 — Process brief required before a model

- **Status:** todo
- **Requirements:** FR-17
- **Coverage scope:** fr-17
- **Done When:** Done when PROCESS_BRIEF.yaml validates, every field carries an answer and source, the compiler refuses to draft an actor, decision, or entity the brief does not name, and an unanswered field is reported.

## TASK-18 — Ship the interview and mapping skills to user scope

- **Status:** todo
- **Requirements:** FR-18
- **Coverage scope:** fr-18
- **Done When:** Done when bpmn-grill and bpmn-map are installed at user scope for every supported harness, the vendored interview names its source and copy date, the brief cites interview artifacts, and a mapping without a grill receipt is recorded as unverified.

## TASK-19 — Stage receipts and stage nodes

- **Status:** todo
- **Requirements:** FR-19
- **Coverage scope:** fr-19
- **Done When:** Done when each stage writes <stage>-receipt.yaml as a PIPELINE_RECEIPT, the graph exposes a STAGE-<NAME> node with DOCUMENTS edges to artifacts, a missing receipt or changed hash is PIPELINE_STAGE_UNRECORDED, and unverified blocks compile and done.

## TASK-20 — Single rule source with a drift test

- **Status:** todo
- **Requirements:** FR-20
- **Coverage scope:** fr-20
- **Done When:** Done when the stage rules exist only as the schema table, both skills reference it by anchor, and a drift test fails as soon as a differing copy appears in a skill, a tool description, or a refusal message.

## TASK-21 — Project glossary on the glossary branch

- **Status:** todo
- **Requirements:** FR-21
- **Coverage scope:** fr-21
- **Done When:** Done when the project glossary lives on the glossary branch as YAML, a specification can add or override a term, a conflicting override without reason is GLOSSARY_CONFLICT, and a forbidden form from either layer is reported in steps.
