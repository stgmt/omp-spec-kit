# Research

Status: DRAFT

## Sources read

1. `docs/reviews/2026-12-03-diagrams-traceability-research.md` — notation boundaries, OMG conformance levels, naming guidance, and the initial tool comparison. It states its own status: a research note, not an approved specification.
2. `docs/reviews/2026-12-08-bpmn-stack-probe.md` — live probes on Windows with Node v24.17.0 and npm 11.13.0: `bpmn-moddle@10.4.0`, `bpmnlint@12.2.0`, `bpmn-js@18.33.1`, `@bpmnkit/core@1.18.4`, `bpmn-auto-layout@1.3.0`, `bpmn-js-differ@4.0.0`, `camunda-bpmn-moddle@8.0.2`.
3. Current contracts in this repository: `src/kernel/types.js`, `src/adapters/document-service.js`, `src/kernel/graph/build.js`, `src/kernel/parsers/gherkin.js`, `src/kernel/readiness.js`, `src/authoring/bdd-coverage.js`.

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

## Rejected alternatives

- `@bpmnkit/core` as the single core: strong preservation, but a young package with a builder that cannot carry extension elements and no DI in builder output.
- A custom XML parser with no BPMN library: the notation semantics, DI, and rule set would all become our maintenance burden.
- Trace tags duplicated in Gherkin: two sources of truth, and the Gherkin parser would have to grow a second grammar for links.
- A mandatory readiness rung for every specification: it would force a migration of all existing specifications for no proven benefit.

## Unknowns

- How a real visual editor behaves across open, save, and re-read with `omp:trace` was not probed; the contract test below is the guard.
- Behaviour on very large models and on the full BPMN 2.0.2 type set was not measured.
