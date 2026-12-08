# BPMN process model schema

## SCHEMA-1: Trace extension

The namespace is `https://omp.dev/bpmn` with the prefix `omp`, declared on `bpmn:definitions`. Every trace element is `<omp:trace ref="..." kind="..."/>` inside the `bpmn:extensionElements` of a flow node or a sequence flow. Both attributes are unprefixed: the probe showed that a namespaced attribute such as `omp:ref` is written back as `ref` by `bpmn-moddle` without a warning, while unprefixed attributes round-trip unchanged. `ref` is `<spec-slug>:<LOCAL-ID>` or `#<bpmn-element-id>`; `kind` is `REFS` or `COVERS`. An element may carry several links; the same `ref` and `kind` pair twice on one element is `BPMN_TRACE_DUPLICATE`. No other attribute is defined in this release, and an unknown attribute is preserved and ignored.

## SCHEMA-2: Process document and the Process-Model line

The document is `.specs/<slug>/<slug>-process.bpmn`, one per specification, plain UTF-8 XML, at most 2 MiB and 5000 model elements. A specification README carries at most one line matching `Process-Model: required` or `Process-Model: exempt — <reason>`, where the reason is nonempty and the separator is an em dash. An absent line is equivalent to no declaration: the check reports `BPMN_FLAG_MISSING` as a warning and evaluates nothing else. A second `Process-Model:` line, an unknown value, or a required line with an empty reason is malformed.

## SCHEMA-3: Corpus nodes and edges

- Document kind `BPMN_PROCESS` with the fixed name `<slug>-process.bpmn`, parsed by the BPMN parser, served as text.
- Node kind `BPMN_ELEMENT` with the local id equal to the BPMN `id` and attributes `elementType`, `name`, `flowSource`, `flowTarget`, and `traceCount`. Flows carry both endpoints; flow nodes carry an empty pair.
- Node kind `BRANCH` with the canonical id `<slug>:UC-<n>#<branch-id>`, taken from the `Branch: <id> | ...` declaration of the use case. Step declarations stay inline in this release.
- Edge type `BPMN_TRACE` from `BPMN_ELEMENT` to `FUNCTIONAL_REQUIREMENT`, `NON_FUNCTIONAL_REQUIREMENT`, `ACCEPTANCE_CRITERION`, `USER_STORY`, `USE_CASE`, `BRANCH`, or `SCENARIO`. A BPMN edge never produces `TESTED_BY`.

## SCHEMA-4: Diagnostics

Error: `BPMN_MALFORMED`, `BPMN_UNSAFE_XML`, `BPMN_FLAG_INVALID`, `BPMN_DOCUMENT_MISSING`, `BPMN_EXEMPTION_UNJUSTIFIED`, `BPMN_TRACE_DUPLICATE`, `BPMN_LAYOUT_FAILED`. Warning: `BPMN_DI_INCOMPLETE`, `BPMN_FLAG_MISSING`, `BPMN_ENGINE_EXTENSION`. Existing codes are reused for reference failures: `MALFORMED_REFERENCE`, `UNQUALIFIED_CROSS_SPEC_REFERENCE`, `BROKEN_REFERENCE`, `DUPLICATE_DEFINITION`, `FILE_TOO_LARGE`, `CORPUS_LIMIT_EXCEEDED`.
