# Research

Status: DRAFT

## Sources read

1. `docs/reviews/2026-12-03-diagrams-traceability-research.md` — notation boundaries, OMG conformance levels, naming guidance, and the initial tool comparison. It states its own status: a research note, not an approved specification.
2. `docs/reviews/2026-12-08-bpmn-stack-probe.md` — live probes on Windows with Node v24.17.0 and npm 11.13.0: `bpmn-moddle@10.4.0`, `bpmnlint@12.2.0`, `bpmn-js@18.33.1`, `@bpmnkit/core@1.18.4`, `bpmn-auto-layout@1.3.0`, `bpmn-js-differ@4.0.0`, `camunda-bpmn-moddle@8.0.2`.
3. `docs/reviews/2026-12-08-bpmn-to-gherkin-related-work.md` — full-text reading of Mateus et al. 2025 (Applied Sciences, CC-BY) and FlowForge 2025 (IJoICT, CC-BY): the 13-pattern catalog, the tool layers, DMN, and the measured limits of both generators.
4. Current contracts in this repository: `src/kernel/types.js`, `src/adapters/document-service.js`, `src/kernel/graph/build.js`, `src/kernel/parsers/gherkin.js`, `src/kernel/readiness.js`, `src/authoring/bdd-coverage.js`.

## Facts from the code

- `TEXT_EXTENSIONS` is `.md, .feature, .json` (`document-service.js:15`), so a `.bpmn` file is currently served as a base64 attachment and never reaches the graph.
- `DOCUMENT_KINDS` is a closed list of 15 kinds (`types.js:25-41`). A file whose name is not canonical is dropped silently by `fs.js:127` and `build.js:145`; there is no diagnostic for an unknown document name.
- Readiness L3 requires an assembled `REQUIREMENTS.md`, at least one NFR node, and an assembled `<slug>_SCHEMA.md` (`readiness.js:172-185`). Readiness performs no cross-specification check despite its rule text mentioning one.
- Gherkin `Step` and `Branch` are attributes of a use case, not addressable nodes, so a link to a branch cannot be validated today (`parsers/gherkin.js`).

## Facts from the live probes

- `bpmn-moddle` with a typed descriptor reads `<omp:trace ref="..." kind="..."/>` into `omp:Trace` objects and writes it back unchanged. With namespaced attributes (`omp:ref`) the same library silently drops the prefix and writes `ref=`; no warning is emitted either way.
- `@bpmnkit/core` preserves `omp:ref`, `omp:kind`, and the complete DI geometry, but cannot inject `extensionElements` into a model built by its builder, and its builder emits no DI.
- `bpmnlint` loads a custom rule that reads `extensionElements`; the rule reports a malformed reference and a dangling internal target, and stays silent on a valid model. Packaging the rule as a plugin requires an explicit resolver or a path reference in the plugin index.
- `bpmn-auto-layout@1.3.0` generates shapes for a model without DI, and generates edges with waypoints only when the flow nodes carry `bpmn:incoming`/`bpmn:outgoing` references.
- `bpmn-js` is browser-only: it cannot be loaded headless in jsdom, and its licence requires the bpmn.io watermark to stay visible and unobstructed.
- `bpmn-js-differ` does not report a change inside `extensionElements` as semantic or layout change.

## Owner decisions recorded for this specification

- Stack: the bpmn.io bricks `bpmn-moddle` + `bpmn-auto-layout` + `bpmnlint`, with `bpmn-js` restricted to the viewer.
- Trace links stay inside the BPMN XML, and Gherkin branches become addressable so a sequence flow can name one.
- Enforcement is opt-in per specification, so the existing corpus keeps its current shape.
- Delivery covers the document, parser, trace validation, MCP read, template, viewer, DI completeness with layout, and an authoring skill.

## Related work

BPMN and Gherkin have been linked before, and claiming otherwise would be false. What exists is generation, not traceability:

- Mateus, Silveira, Araújo, "A Systematic Approach to Derive User Stories and Gherkin Scenarios from BPMN Models", BMSD 2023, doi 10.1007/978-3-031-36757-1_15. Closed access; the same authors published the extended form below.
- The same authors, "Pattern-Based Automation of User Stories and Gherkin Scenarios from BPMN Models for Agile Requirement", Applied Sciences 15(17):9434, 2025, doi 10.3390/app15179434: 13 transformation patterns, JSON pattern repository, glossary, and a four-layer BPMN.io tool. Read in full for `2026-12-08-bpmn-to-gherkin-related-work.md`. It generates Gherkin only for alternative and exceptional paths and states that main success flows are not covered; evaluation is four models and five experts, qualitative.
- Riskiana et al., "FlowForge: A Prototype for Generating User Stories and Gherkin Test Cases from BPMN with DMN Integration and Pattern Matching", IJoICT 2025, doi 10.21108/ijoict.v10i2.1015: a different group that cites Mateus as prior work, adds DMN extraction and depth-first path enumeration, and reports 98.25% element completeness with 87.5% path accuracy, plus undetected loops, distorted cross-pool paths, and an unresolved InclusiveGateway default path.
- "Approach to Generating Functional Test Cases from BPMN Process Diagrams", REW 2022, doi 10.1109/rew56159.2022.00042.
- The reverse direction exists too: "Automatic generation of business process models from user stories", 2023, doi 10.11591/ijece.v13i1.pp809-822, and Visual Narrator, 2017, doi 10.1007/s00766-017-0270-1.

Packaged tooling is absent: the npm registry has no BPMN-to-Gherkin and no BPMN path-enumeration package; `bpmn-engine` and `neo-bpmn-engine` execute models, and jBPT analyses them in Java under LGPL-3.0. Generation therefore stays out of scope for this release: the goal is a stable link from a model element to an approved example, not a draft generator. The 13-pattern catalog and the glossary idea are usable input for the authoring skill of FR-9, and a draft generator remains a deferred candidate whose own published accuracy is below what the approval gate requires.

## Rejected alternatives

- `@bpmnkit/core` as the single core: strong preservation, but a young package with a builder that cannot carry extension elements and no DI in builder output.
- A custom XML parser with no BPMN library: the notation semantics, DI, and rule set would all become our maintenance burden.
- Trace tags duplicated in Gherkin: two sources of truth, and the Gherkin parser would have to grow a second grammar for links.
- Generating Gherkin from BPMN paths in this release: studied and prototyped elsewhere, but a generator is not a validated link and its published path accuracy is 87.5%.
- A mandatory readiness rung for every specification: it would force a migration of all existing specifications for no proven benefit.

## Unknowns

- How a real visual editor behaves across open, save, and re-read with `omp:trace` was not probed; the contract test below is the guard.
- Behaviour on very large models and on the full BPMN 2.0.2 type set was not measured.
