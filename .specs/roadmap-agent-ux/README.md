# Agent UX across coding harnesses

Profile: roadmap
Status: draft
Domain: Agent UX

## Domain definition
Agent UX is the guidance and controls an agent experiences while doing specification-backed software work across coding harnesses: discovering the active project and canonical spec, following its declared scope, and getting a useful next action when work is blocked.

## Parent outcome
One coherent spec-aware workflow is available in the user's installed harnesses. The child specifications own their detailed behavior; this roadmap connects their requirements and records sequencing without choosing an implementation design.

## Child specifications
| Domain display name | Registry slug | Owned scope |
|---|---|---|
| Agent UX: User-level harness setup | agent-harness-user-setup | User-level installation, cross-harness instructions/hooks, MCP-only spec workflow, and write-scope UX |
| Agent UX: Specification elicitation guard | agent-ux-elicitation-guard | First-creation elicitation for canonical spec documents |

New child specs use the agent-ux-<capability> slug convention. The existing harness-setup child retains agent-harness-user-setup as its public registry slug for link compatibility; its domain-prefixed display title (Agent UX: User-level harness setup) is the selected naming convention. Do not migrate or duplicate this child.

## Supporting specifications
- git-repository-project-selection owns Git identity and user-level project routing.
- spec-mcp-access-gate owns direct access to canonical .specs.
- plugin-distribution owns package and release integrity.

These are dependencies, not children of the Agent UX domain.

## Selected architecture
Use one shared write-scope policy with thin host adapters. Keep lifecycle setup in user-level configuration, use MCP for canonical specs, preserve the existing .specs guard, and keep Git repository routing in its supporting specification.
