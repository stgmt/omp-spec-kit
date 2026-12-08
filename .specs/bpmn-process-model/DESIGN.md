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

## Decision model (DMN)

- Document kind `DMN_DECISIONS`, fixed name `<slug>-decisions.dmn`, and `.dmn` added to `TEXT_EXTENSIONS` so the document service serves XML instead of base64.
- Parser: `src/kernel/parsers/dmn.js`, built on `dmn-moddle@12.3.0` (MIT, bpmn.io, DMN 1.3). It reads `dmn:definitions` → `dmn:decision` → `dmn:decisionTable` and returns one `DECISION_TABLE` definition per decision.
- Local ids are `DMN-<n>` in document order. `DEC-<n>` stays reserved for DESIGN decisions: reusing it would make every `<slug>:DEC-1` reference ambiguous and the resolver would answer `AMBIGUOUS_TARGET`. This is why FR-11 was corrected before implementation.
- Node attributes: `name`, `hitPolicy` (explicit, or the inherited default `UNIQUE`), `rules` (row count), `inputs`, `outputs`, and `decisionId` (the XML `id`, kept for round-trip identity). A table without an explicit hit policy yields `DMN_HIT_POLICY_MISSING`.
- Hardening mirrors the BPMN parser: doctype, external entity, or external schema yields `DMN_UNSAFE_XML`; the 2 MiB and 5000-element caps apply; no network access. Engine namespaces (`camunda`, `kie`, `zeebe`) yield `DMN_ENGINE_EXTENSION` at warning severity, and their elements are preserved as raw XML.
- The scaffold never writes a `.dmn` stub: `createSpec` iterates `DOCUMENT_KINDS`, and a name-derived stub whose body is a Markdown heading is not a DMN document. XML kinds are skipped until their own template task lands.
- Prior art: `edjenguelemutsi-hub/bpmn2dmn` (MIT) extracts a decision requirements diagram from BPMN with six patterns, stable ids such as `Decision_T3`, a trace element on every node, and eight invariants. It is not adopted: it generates decisions from gateways, while this specification only needs a place to keep an authored decision table plus a validated link from the model to it.

## One pipeline: process, decisions, examples

Three artifacts, one source of truth each, and links only in one direction that the graph derives back:

1. **BPMN owns order** — who acts, in what sequence, where the work splits and joins.
2. **DMN owns decisions** — the condition behind a gateway lives in a decision table and nowhere else. The gateway names the table (`DMN-<n>`), so a reader goes from the branch to the rule that chose it.
3. **Gherkin owns examples** — approved scenarios. An example is never inferred: the owner approves it, and the approval is what makes it authoritative.
4. **The XML trace owns links** — a flow node or a flow names the requirement, criterion, story, branch or scenario it serves; the graph derives the reverse direction, so a requirement lists the elements that name it.

### How compilation reads them

Compilation is a reader of the three artifacts, never a fourth source:

1. Enumerate paths from a start event to an end event, honouring gateways and refusing to run through cycles.
2. At each gateway, read the named decision table: its rows supply the conditions and outcomes that select the branch.
3. Along the path, phrase each element with the pattern catalogue, normalising labels through the project glossary.
4. Emit a **candidate** scenario per path: `Given` the state before the branch, `When` the triggering event, `Then` the observable outcome, with the path's element ids kept as anchors.
5. A candidate becomes an example only after approval; an unapproved candidate is invisible to coverage and cannot make a requirement look covered.

### Worked example

Process: `Запрос → Проверить баланс пула → XOR «Ёмкость есть?»`; the `no` branch is `Включить троттлинг → Отправить warning → Запрос отложен`. The gateway carries `<omp:trace ref="spec:DMN-1" kind="REFS"/>`, its `no` flow carries `ref="spec:UC-1#throttled"`, and the warning task carries `ref="spec:FR-7"`.

Decision table `DMN-1` (hit policy `FIRST`): capacity above zero → `available`; capacity exhausted and inside the window → `queued`; capacity exhausted and outside the window → `throttle`.

Compilation reads the table, selects the `throttle` row for the third path, and produces the candidate:

```gherkin
Scenario: A request with exhausted capacity is throttled
  Given the pool has no free capacity and the throttle window has passed
  When the client sends a request
  Then the request is not routed, throttling starts for two minutes, and a warning is sent
```

The `Then` clause names what the path's final elements promise, the `Given` cites the rule that chose the branch, and the anchors `UC-1#throttled` and `FR-7` keep the example attached to the specification it belongs to.

### What the pipeline refuses to do

- Execute a decision or claim that a test ran.
- Invent a condition that no table row states: an uncovered combination stays a question for the owner.
- Treat a generated sentence as approved coverage.
- Emit a main-success scenario by guesswork: the rule set decides which paths exist, and a missing rule is reported, not filled.
