# Design

Status: DRAFT

## Domain shape
The roadmap is the parent for Agent UX outcomes. Its phases cross-reference two child feature specs:
- agent-harness-user-setup owns user-level harness setup, spec discovery, path-scope UX, and capability reporting.
- agent-ux-elicitation-guard owns first-creation elicitation.

git-repository-project-selection, spec-mcp-access-gate, and plugin-distribution remain supporting specifications with separate owners.

## Trace shape
Each phase is represented by a roadmap FR and acceptance criterion. Its Gherkin scenarios use qualified @ref tags to point directly to child FRs and relevant supporting FRs. The user-story and use-case graph therefore exposes parent-to-child traces without copying child requirements.

## Architecture decision
No implementation module or host adapter shape is selected in this document. The owner will choose among the options recorded in RESEARCH.md. Whichever option is chosen must keep policy ownership in one place, use adapters only where host behavior varies, and keep the interface small enough that tests and callers exercise the same decision seam.

## Task gate
Implementation tasks and file changes remain deferred until the owner selects an option and the roadmap reaches the registry's required readiness level with approved BDD coverage.