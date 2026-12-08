# Non-Functional Requirements

## NFR-SECURITY-1: Parse hostile XML without side effects

The BPMN and DMN parsers SHALL reject a document that declares a document type definition, an external entity, or an external schema, before any entity is resolved, and SHALL return `BPMN_UNSAFE_XML` or `DMN_UNSAFE_XML` naming the construct. A document SHALL be capped at 2 MiB and 5000 model elements, SHALL return `FILE_TOO_LARGE` or `CORPUS_LIMIT_EXCEEDED` beyond those caps, and parsing SHALL NOT perform network access.

**Acceptance:** [AC-NFR-SECURITY-1.1](ACCEPTANCE_CRITERIA.md#ac-nfr-security-11-hostile-xml)

## NFR-COMPATIBILITY-1: Support the descriptive subset and report the rest

The supported BPMN subset SHALL be descriptive BPMN 2.0.2: processes, tasks, events, exclusive and parallel gateways, sequence flows, and diagram interchange. An engine-specific namespace (`camunda`, `zeebe`, `activiti`) SHALL be reported as `BPMN_ENGINE_EXTENSION` at warning severity. A model element whose type is outside the supported subset SHALL be preserved as raw XML and SHALL NOT be dropped or rewritten on save.

**Acceptance:** [AC-NFR-COMPATIBILITY-1.1](ACCEPTANCE_CRITERIA.md#ac-nfr-compatibility-11-supported-subset)

## NFR-COMPATIBILITY-2: Support the descriptive DMN subset and nothing executable

The supported DMN subset SHALL be descriptive decisions with single-output decision tables: decision, decision table, input, output, rule, hit policy, and literal expressions. An engine-specific namespace SHALL be reported as `DMN_ENGINE_EXTENSION` at warning severity, an unsupported element SHALL be preserved as raw XML, and no decision SHALL be executed by the specification tools.

**Acceptance:** [AC-NFR-COMPATIBILITY-2.1](ACCEPTANCE_CRITERIA.md#ac-nfr-compatibility-21-dmn-subset)

## NFR-RELIABILITY-1: Write deterministically and preserve the trace

Parsing and writing SHALL be deterministic: the same input SHALL produce byte-identical output, attributes and elements SHALL be emitted in a stable order, and generated ids SHALL be stable across runs. A parse-write-parse cycle SHALL preserve every `omp:trace` element with its `ref` and `kind`, every BPMN `id`, and the whole diagram interchange block. A silent loss of an extension element or of a diagram entry SHALL be treated as a defect; the contract test compares the canonical form of both cycles and fails on any difference.

**Acceptance:** [AC-NFR-RELIABILITY-1.1](ACCEPTANCE_CRITERIA.md#ac-nfr-reliability-11-deterministic-round-trip)

## NFR-LICENSE-1: Keep every dependency permissive and the watermark intact

Every runtime dependency of the parser, the layout generator, the rules, and the viewer SHALL be MIT, ISC, or Apache-2.0, and the package SHALL record the resolved version and licence of each one. The `bpmn-js` dependency SHALL stay pinned to a verified major version, and neither the build nor the viewer SHALL remove, hide, or overlap the bpmn.io watermark required by its licence.

**Acceptance:** [AC-NFR-LICENSE-1.1](ACCEPTANCE_CRITERIA.md#ac-nfr-license-11-licences-and-watermark)
