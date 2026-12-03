# Requirements

Status: DRAFT

## Product outcome
A developer can use a consistent, spec-aware agent workflow across supported harnesses without project-local installation artifacts. The agent can discover canonical specs through MCP, follow declared file scope for spec-backed changes, and receive a useful recovery action when MCP or scope prevents work.

## Domain ownership
This roadmap owns the cross-spec outcome, child ownership, phase ordering, and trace links. It does not duplicate child requirements.

- Harness setup and MCP-backed code workflow: agent-harness-user-setup.
- First-creation elicitation: agent-ux-elicitation-guard.
- Supporting capabilities: git-repository-project-selection, spec-mcp-access-gate, and plugin-distribution.

## Invariants
- Installer-generated guidance and host settings stay in user-level locations.
- Canonical specification discovery and authoring use the registry's MCP surface.
- Existing .specs access policy remains owned by spec-mcp-access-gate.
- Host capability claims require installed-host evidence.
- The shared policy owns scope decisions; thin adapters translate host events and decisions.