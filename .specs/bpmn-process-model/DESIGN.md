# Design

## Context and boundary

The corpus is built from canonical document names, and a file whose name is not canonical is dropped before parsing (`fs.js:127`, `build.js:145`). The document service separates text documents from attachments by extension (`document-service.js:15`). Both facts decide the shape: the process document must become a first-class document kind, and the BPMN parser must be a parser branch next to Gherkin and Markdown, not a side channel. The MCP server stays the only writer; the viewer is read-only.

## Composition

1. `src/kernel/types.js` gains `BPMN_PROCESS` in `DOCUMENT_KINDS`, the name `<slug>-process.bpmn` in `canonicalDocumentFilename`, the `BPMN_ELEMENT` and `BRANCH` node kinds, the `BPMN_TRACE` edge type with its endpoint pair, the new diagnostic codes, and the document role that lets the parser branch on the kind.
2. `src/adapters/document-service.js` adds `.bpmn` to `TEXT_EXTENSIONS`, so `readSpecDoc` serves the XML and `readAttachment` refuses it.
3. `src/kernel/parsers/bpmn.js` parses with `bpmn-moddle` and a plugin descriptor for the `omp` namespace whose attributes are unprefixed inside `<omp:trace>`; the probe proved that exact shape round-trips unchanged, while namespaced attributes lose their prefix silently. The parser returns nodes for flow nodes and flows, the trace occurrences, and the diagram status.
4. `src/kernel/graph/build.js` adds the BPMN branch and passes trace occurrences into the existing reference resolution, so malformed, unqualified, and broken targets reuse the current diagnostics and the existing endpoint matrix rejects an illegal pair.
5. `src/kernel/parsers/gherkin.js` emits one `BRANCH` node per declaration with the canonical id `<slug>:UC-<n>#<branch-id>` and accepts that id in a trace target. Steps stay inline.
6. `src/authoring/scaffold.js` writes the template, fills `incoming` and `outgoing`, runs `bpmn-auto-layout`, and stores the result; the probe proved edges appear only when those references exist. `createSpec` calls it instead of writing a Markdown stub for this kind.
7. `src/adapters/query-service.js` serves `check="bpmnCoverage"` by reading the `Process-Model:` line and the parsed document, returning the five findings of FR-7 without touching readiness.
8. The GUI renders through `bpmn-js` only; the server never imports it, because the probe showed it cannot load headless.

## Data model

- Document kind `BPMN_PROCESS`, file `<slug>-process.bpmn`, text, one per specification.
- Node kind `BPMN_ELEMENT`, local id equal to the BPMN `id`; attributes carry `elementType`, `name`, `flowSource`, `flowTarget`, and `traceCount`.
- Node kind `BRANCH`, canonical id `<slug>:UC-<n>#<branch-id>`.
- Edge type `BPMN_TRACE`, from `BPMN_ELEMENT` to `FUNCTIONAL_REQUIREMENT`, `NON_FUNCTIONAL_REQUIREMENT`, `ACCEPTANCE_CRITERION`, `USER_STORY`, `USE_CASE`, `BRANCH`, and `SCENARIO`.
- Trace XML: `<omp:trace ref="<slug>:<ID>" kind="REFS|COVERS"/>`, repeated, unprefixed attributes, namespace `https://omp.dev/bpmn` declared on `bpmn:definitions`.

## Rejected alternatives

- Storing traces as Gherkin tags: two sources of truth and a second grammar.
- A sidecar JSON index instead of XML extensions: the model would drift from its own trace data, and every editor would drop the sidecar.
- Keeping `.bpmn` as an attachment and parsing it out of band: the graph could not validate it, and the document would silently fall out of the corpus.
- Deriving the model from Gherkin: the probe and the research both show the topology and the alternatives cannot be recovered from Examples.
- Making the process model a readiness rung: it would force a migration of every existing specification for no proven benefit.

## Failure semantics

- Unparseable or unsafe XML yields `BPMN_MALFORMED` or `BPMN_UNSAFE_XML`; the document remains listed and readable as text so an author can repair it.
- A missing diagram entry yields `BPMN_DI_INCOMPLETE` as a warning; the opt-in check promotes it to an error only for a specification that declared `required`.
- A trace that does not resolve yields the existing reference diagnostics; the model still parses, so one bad link never hides the rest of the model.
- Layout generation failure leaves the document without geometry and reports `BPMN_LAYOUT_FAILED`; the file is not written in a half-generated state.

## Verification

- A fixture set with a valid model, a model without geometry, a dangling reference, an unqualified reference, a doctype payload, an engine namespace, and a branch link.
- A contract test that parses and writes twice and compares canonical bytes, and that renames a task and re-reads both trace links.
- A graph test for `BPMN_TRACE` edges in both directions and for `BRANCH` ids from the Gherkin pair.
- A scaffold test for the template, its geometry, and byte-identical regeneration.
- The licence report and a viewer test that asserts the watermark node is present and not overlapped.
