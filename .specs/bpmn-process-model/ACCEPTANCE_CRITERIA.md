# Acceptance Criteria

## AC-1.1: Canonical process document

**Given** a specification directory and a file named `<slug>-process.bpmn`
**When** the corpus lists and reads the specification documents
**Then** the file appears under documents, `spec_documents(action="read")` returns its XML text, an attachment read is refused, a file with any other name is not a document, and a second process file cannot become canonical.

## AC-2.1: Graph projection and diagram completeness

**Given** a process document with flow nodes, sequence flows, and geometry
**When** the corpus graph is built
**Then** each flow node and each sequence flow is a `BPMN_ELEMENT` node keyed by its BPMN `id` with its type and name, both flow endpoints resolve inside the document, and a missing shape or edge is reported as `BPMN_DI_INCOMPLETE` while a broken XML or a missing id is reported as `BPMN_MALFORMED`.

## AC-3.1: Trace contract and diagnostics

**Given** a process element carrying `<omp:trace ref="..." kind="..."/>` inside `bpmn:extensionElements`
**When** the corpus resolves references
**Then** a qualified target resolves to one entity, a malformed target yields `MALFORMED_REFERENCE`, an unqualified cross-specification target yields `UNQUALIFIED_CROSS_SPEC_REFERENCE`, a missing target yields `BROKEN_REFERENCE`, a repeated link on one element yields `BPMN_TRACE_DUPLICATE`, and no BPMN link produces a `TESTED_BY` edge.

## AC-4.1: Reverse traceability

**Given** a requirement, criterion, story, use case, branch, or scenario referenced from a process element
**When** the reader inspects that target
**Then** each inbound `BPMN_TRACE` edge names the source element id, its type, and the link kind, the edge set is rebuilt from the XML on every build, and a target without links stays valid.

## AC-5.1: Addressable branches

**Given** a use case with `Branch: <id> | ...` declarations
**When** the Gherkin pair is parsed and a link names `<slug>:UC-<n>#<branch-id>`
**Then** each branch is a `BRANCH` node with that canonical id, a link to a declared branch resolves, a link to an undeclared branch yields `BROKEN_REFERENCE`, a duplicate branch id in one use case yields `DUPLICATE_DEFINITION`, and `Step` declarations keep their inline form.

## AC-6.1: Read surface

**Given** a specification owning a process document
**When** an agent reads through the specification tools
**Then** the document text is returned by `spec_documents`, its elements with type, name, endpoints, and trace count are returned by `spec_entities` for `BPMN_ELEMENT`, the `BPMN_TRACE` edges are returned by `spec_graph`, and the tool surface still has exactly nine tools.

## AC-7.1: Opt-in enforcement

**Given** a specification whose README declares, omits, or malforms the `Process-Model:` line
**When** `spec_inspect(check="bpmnCoverage")` runs for that specification
**Then** a missing or duplicated flag is a warning, a malformed flag is an error, `required` without a document is an error, `required` with incomplete geometry is an error, an empty exemption reason is an error, and no flag never changes the readiness level or the validation verdict.

## AC-8.1: Template and generated geometry

**Given** a specification created through `createSpec`
**When** the scaffold is written
**Then** the process document contains one process, a start event, a user task, an exclusive gateway with a default and a conditional flow, two end events, `incoming` and `outgoing` references on every flow node, one shape per flow node, one edge with waypoints per sequence flow, and regenerating geometry for the unchanged model produces byte-identical output.

## AC-9.1: Authoring skill

**Given** the installed package and a host skills catalog
**When** the catalog is built
**Then** `bpmn-process-model` is present, its text names only `mcp__omp-spec-kit__<rawName>` tools, it states the scope, naming, subset, trace, geometry, and exemption rules, and no copy is written into the user tree while an upgraded package replaces the instructions.

## AC-10.1: Viewer and watermark

**Given** a process document opened in the GUI
**When** the viewer renders it
**Then** the diagram is read-only, the bpmn.io watermark stays visible and unobstructed, the document bytes do not change, and a document that fails to parse or declares a doctype shows the diagnostic text instead of an empty canvas.

## AC-NFR-SECURITY-1.1: Hostile XML

**Given** a document with a doctype, an external entity, or an external schema, and a document beyond the size or element cap
**When** it is parsed
**Then** parsing stops before any entity resolution with `BPMN_UNSAFE_XML`, the size and element caps return `FILE_TOO_LARGE` or `CORPUS_LIMIT_EXCEEDED`, and no network access is attempted.

## AC-NFR-COMPATIBILITY-1.1: Supported subset

**Given** a model using an engine namespace or a type outside the descriptive subset
**When** it is parsed and written back
**Then** the engine namespace is reported as `BPMN_ENGINE_EXTENSION` at warning severity, an unsupported element is preserved as raw XML, and the write does not drop or rewrite it.

## AC-NFR-RELIABILITY-1.1: Deterministic round trip

**Given** the same process document parsed twice and a parse-write-parse cycle
**When** both outputs are compared in canonical form
**Then** the bytes are identical, every `omp:trace` element keeps its `ref` and `kind`, every BPMN `id` survives, the diagram interchange block is unchanged, and the generated ids are stable across runs.

## AC-NFR-LICENSE-1.1: Licences and watermark

**Given** the dependency set and a packaged build
**When** the licence report and the viewer are produced
**Then** every runtime dependency reports MIT, ISC, or Apache-2.0 with its resolved version, `bpmn-js` is pinned to a verified major, and the watermark is neither removed nor overlapped by the build or the viewer.
