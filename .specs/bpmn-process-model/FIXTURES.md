# Fixtures

Status: DRAFT

All fixtures are stored under `tests/fixtures/bpmn/` and exercised by the parser, graph, and scaffold tests listed in FILE_CHANGES.md.

- `valid.bpmn` — start event, user task with two `omp:trace` links, exclusive gateway with a default and a conditional flow, two end events, complete `BPMNShape` and `BPMNEdge` entries. Expected: parses, five elements and four flows, no diagnostics.
- `no-di.bpmn` — the same model without `BPMNDiagram`. Expected: `BPMN_DI_INCOMPLETE` warnings and a readable model.
- `dangling.bpmn` — one link names `FR-99` in this specification. Expected: `BROKEN_REFERENCE` naming the element and the target.
- `unqualified.bpmn` — one link names a bare local id that exists only in another specification. Expected: `UNQUALIFIED_CROSS_SPEC_REFERENCE` at error severity.
- `doctype.bpmn` — includes a document type declaration and an external entity. Expected: `BPMN_UNSAFE_XML` before any entity resolution.
- `engine.bpmn` — carries a `camunda` extension namespace. Expected: `BPMN_ENGINE_EXTENSION` at warning severity, element preserved.
- `branch-link.bpmn` — a sequence flow links to `<slug>:UC-1#rejected`. Expected: resolves to the `BRANCH` node when the use case declares that branch; `BROKEN_REFERENCE` when it does not.
- `template.bpmn` — the scaffold output. Expected: complete geometry, byte-identical regeneration for an unchanged model.
