# Requirements

Status: DRAFT
Planning target: L2

## Product requirements
- Shared workflow guidance is discoverable in every detected supported harness using documented user-level configuration.
- Install, repair, update, and doctor reconcile only spec-kit-managed user-level files and entries. Ordinary startup does not modify harness configuration.
- No setup, doctor, onboarding, or task-discovery operation creates or modifies agent files under a project checkout.
- Once an agent selects a specification/task through MCP, MCP supplies the canonical spec and selected task; that specification's FILE_CHANGES is authoritative for code-write scope. Before selection and for ad hoc code requests, writes follow normal host policy.
- During an active spec-backed session, a supported write operation outside scope is blocked before execution with a concrete next step.
- Existing MCP-only access to .specs remains unchanged.

## Goals
- Reach OMP, Codex, Claude Code, and Antigravity; retain OpenCode compatibility.
- Use one shared instruction source and policy with thin host adapters.
- Preserve unrelated user settings and make reconciliation safe to repeat.
- Report degraded or unsupported host capability honestly.

## Non-goals
- Changing the current .specs guard, Git routing, MCP authentication, or package release policy.
- Creating project-local AGENTS, CLAUDE, OMP, Antigravity, MCP, or generated files.
- Claiming OS-level control over arbitrary shell or external processes.
- Requiring every ad hoc code request to become a specification-backed task in this draft.

## Ownership
This spec owns cross-harness user-level lifecycle, shared task-scope UX, and adapter capability reporting. Related ownership is listed in README and preserved.