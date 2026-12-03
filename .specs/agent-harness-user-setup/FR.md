# Functional Requirements

Status: DRAFT

## FR-1: Load shared guidance at user scope
Each supported harness SHALL load the same canonical workflow through documented user-level context, skill, or equivalent configuration. Host wrappers SHALL reference or be generated from one maintained source.

**Acceptance:** AC-1.1.

## FR-2: Reconcile on explicit lifecycle actions
Install, repair, update, and doctor SHALL discover supported harnesses available to the OS user and reconcile their managed user-level integration. Doctor SHALL report per-harness status and actions taken. Ordinary startup SHALL NOT mutate host configuration.

**Acceptance:** AC-2.1, AC-3.1.

## FR-3: Keep setup out of project checkouts
Installer, doctor, onboarding, and task-discovery operations SHALL write only to documented user-level locations. An unavailable destination SHALL be reported without project-local fallback.

**Acceptance:** AC-1.1, AC-4.1.

## FR-4: Preserve unmanaged configuration
Reconciliation SHALL change only spec-kit-owned entries/files and preserve unrelated host settings. Repeating an unchanged action SHALL create no duplicates or additional changes.

**Acceptance:** AC-2.1.

## FR-5: Report verified harness capabilities
The support matrix SHALL report OMP, Codex, Claude Code, Antigravity, and existing OpenCode status separately. A harness SHALL not be described as protected unless user-level guidance loads and its pre-execution hook is verified.

**Acceptance:** AC-3.1, AC-8.1.

## FR-6: Use MCP as the only specification interface
With the spec-kit installed, canonical project/spec discovery, reads, and changes SHALL use MCP. If MCP cannot resolve or serve the project, spec work SHALL stop with the recovery action; direct .specs access and stale local copies SHALL NOT be fallback authority. This reuses the existing .specs guard and Git routing specs.

**Acceptance:** AC-5.1, AC-6.1.

## FR-7: Resolve task scope from the canonical spec
Before a specification-backed code change, the agent SHALL identify the active specification and selected task through MCP and read the task requirements and the active specification's FILE_CHANGES. FILE_CHANGES currently defines a spec-level path set; the agent SHALL use only explicit paths and SHALL NOT infer a task-only subset from prose. Scope SHALL refresh on task switch or spec update. Missing, stale, incomplete, or ambiguous scope SHALL not grant permission to write during the active spec-backed session. Before an MCP selection establishes that session, and for ad hoc code requests, writes remain under normal host policy.

**Acceptance:** AC-5.1, AC-7.1.

## FR-8: Block writes outside active specification scope
A verified pre-execution adapter SHALL normalize supported write operations and all targets while a spec-backed session is active. It SHALL allow only when every target is verified inside the active specification's declared path scope. Any out-of-scope or unresolved target blocks the entire operation. Before an MCP selection establishes that session, writes remain under normal host policy. Existing .specs MCP-only policy remains authoritative.

**Acceptance:** AC-7.1, AC-9.1.

## FR-9: Explain and redirect a block
A block SHALL state the decision, safe repository-relative target or unknown target, and next action. A missing path in FILE_CHANGES directs the agent to update the active specification through MCP and refresh scope. Output SHALL not expose absolute paths, credentials, or raw exceptions.

**Acceptance:** AC-7.1, AC-9.1.

## FR-10: Doctor reports integration health
Doctor SHALL report detection, user-level guidance, hook registration, supported version, MCP status, and write-scope capability per harness. Unknown or degraded checks SHALL not be shown as green. Guidance-only hosts SHALL not be reported as protected.

**Acceptance:** AC-3.1, AC-8.1.