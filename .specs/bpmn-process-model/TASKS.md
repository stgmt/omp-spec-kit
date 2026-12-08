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
