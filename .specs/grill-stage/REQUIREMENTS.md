# Requirements

Status: DRAFT

The grilling interview exists so that a model is never invented from thin air. This specification makes the interview enforceable: it ships the skill, binds its output to one specification, and refuses work while the proof is absent.

## Functional requirements

| ID | Requirement | Acceptance |
|---|---|---|
| FR-1 | The interview skill is vendored, patched to write through MCP, and installed for every harness | AC-1.1 |
| FR-2 | Every write requires a receipt that binds a finished interview to this specification | AC-2.1 |
| FR-3 | The gate reports one of four states and blocks all but the complete one | AC-3.1 |
| FR-4 | A refusal hands the agent a complete next action and records human confirmation | AC-4.1 |

## Non-functional requirements

| ID | Requirement | Acceptance |
|---|---|---|
| NFR-COMPATIBILITY-1 | There is no file fallback and no legacy format: without MCP the stage stops | AC-NFR-COMPATIBILITY-1.1 |

## Out of scope

- The brief, the process document, decisions and compilation.
- Any second way to record an interview.
- Migration of specifications that never had a receipt.
