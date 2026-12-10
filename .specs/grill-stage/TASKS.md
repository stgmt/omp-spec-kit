# Grill stage: the mandatory first step before a BPMN process model

Status: DRAFT

## TASK-1 — Vendor and patch the interview skill

- **Status:** todo
- **Requirements:** FR-1
- **Coverage scope:** fr-1
- **Done When:** Done when the vendored files carry a source header, contain no GLOSSARY.md or docs/adr target, and install for every harness.

## TASK-2 — Bind the receipt to the specification

- **Status:** todo
- **Requirements:** FR-2
- **Coverage scope:** fr-2
- **Done When:** Done when a write without grill-receipt.yaml is refused, a foreign receipt opens nothing, and a changed hash marks the stage stale.

## TASK-3 — Four gate states with one admission

- **Status:** todo
- **Requirements:** FR-3
- **Coverage scope:** fr-3
- **Done When:** Done when the gate reports not_started, in_progress, complete or stale and only complete admits a write.

## TASK-4 — Refusal package and human confirmation

- **Status:** todo
- **Requirements:** FR-4
- **Coverage scope:** fr-4
- **Done When:** Done when GRILL_REQUIRED carries state, have, missing, humanQuestion and next call, and a receipt without humanConfirmation is refused.

## TASK-5 — Human-readable review brief

- **Status:** todo
- **Requirements:** FR-5
- **Coverage scope:** fr-5
- **Done When:** Done when a review decision without reviewBrief is refused with REVIEW_BRIEF_REQUIRED and a brief made of identifiers alone is refused too.
