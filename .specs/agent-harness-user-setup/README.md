# User-level agent harness setup and UX

Status: DRAFT
Planning target: L2

## Problem
Installing the spec-kit does not ensure every supported harness discovers the canonical specification workflow or respects the active specification's FILE_CHANGES write scope.

## Outcome
Explicit user-level setup makes shared guidance and a verified host adapter available to each detected supported harness. For specification-backed work, the agent uses MCP for specs, follows the active specification's FILE_CHANGES, and gets a clear pre-execution block for out-of-scope writes.

## Lifecycle
Install, repair, update, and doctor reconcile managed user-level integration. Ordinary agent startup does not mutate harness configuration.

## Scope and ownership
Targets: OMP, Codex, Claude Code, and Antigravity. OpenCode remains a compatibility obligation.
This specification owns cross-harness lifecycle, shared task-scope UX, and capability reporting. It reuses:
- git-repository-project-selection for user-level MCP settings and repository-to-project routing;
- spec-mcp-access-gate for the existing MCP-only .specs access/write guard, unchanged;
- agent-ux-elicitation-guard for first-creation elicitation;
- plugin-distribution for package and release integrity.

The installer never creates generated configuration or payload files in a project checkout. Hooks constrain supported agent-mediated operations; they are not an OS sandbox.

## Documents
Research, requirements, FR, NFR, acceptance criteria, design, stories, use cases, fixtures, file-change plan, tasks, and schema are maintained in this registry.