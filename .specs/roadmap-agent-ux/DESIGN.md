# Design

Status: DRAFT

## Domain shape
The roadmap is the parent for Agent UX outcomes. Its phases cross-reference two child feature specs:
- agent-harness-user-setup owns user-level harness setup, spec discovery, path-scope UX, and capability reporting.
- agent-ux-elicitation-guard owns first-creation elicitation.

git-repository-project-selection, spec-mcp-access-gate, and plugin-distribution remain supporting specifications with separate owners.

## Trace shape
Each phase is represented by a roadmap FR and acceptance criterion. Its Gherkin scenarios use qualified @ref tags to point directly to child FRs and relevant supporting FRs. The user-story and use-case graph therefore exposes parent-to-child traces without copying child requirements.

## Selected architecture
One shared write-scope policy owns path-scope decisions and stable block reasons. OMP, Codex, Claude Code, Antigravity, and OpenCode adapters normalize native write events and render ALLOW/BLOCK. A shared instruction source supplies user-level guidance. Install, repair, update, and doctor write only to documented user-level locations; ordinary startup is read-only. Canonical project/spec/task discovery and changes use MCP, while git-repository-project-selection remains the authority for repository-to-project routing. Existing .specs enforcement is unchanged.

## Task gate
Implementation tasks and file changes belong to the owning child specification and its supporting project-routing specification. Cross-spec work must retain the roadmap's direct @ref trace links and prove the installed behavior before release.