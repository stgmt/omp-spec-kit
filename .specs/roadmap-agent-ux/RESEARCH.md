# Research

Status: DRAFT

## Existing ownership and evidence
- agent-harness-user-setup is a canonical, valid draft with 10 FRs and 10 scenarios. Its inventory has zero unresolved references. It owns user-level harness setup and the cross-harness spec-backed workflow.
- agent-ux-elicitation-guard is a legacy feature specification with FR-1 through FR-7. It owns first-creation elicitation. Its content must remain preserved if later migrated.
- git-repository-project-selection owns user-level MCP settings and Git-based project routing; its FR-4 already forbids generated project-local settings.
- spec-mcp-access-gate owns agent access to canonical .specs. Its FR-7 and FR-10 cover non-MCP reads/execution and direct spec reads; its current scope leaves ordinary paths outside .specs under normal host policy.
- plugin-distribution owns package and release integrity, not cross-harness MCP or permission semantics.

## Live MCP capability check
The active spec_catalog rejects view=instructions and lists only types, specs, inventory, overview, status, and branches. The repository source has candidate instruction-guide code, but this live MCP surface does not expose that guide catalogue. The project's glossary branch is missing; the project-glossary README says glossary creation and delivery are not yet proven. Therefore an installed package or a listed plugin does not prove that the active agent receives the intended canonical-spec guidance.

## Harness documentation reviewed
- OMP: context files, skills, and pre-tool authoring hooks.
- Codex: user-level AGENTS instructions and hooks.
- Claude Code: user-level instructions, skills, and PreToolUse hooks.
- Antigravity: user-level rules, skills, hooks, and permission precedence.
Official links: [OMP context files](https://github.com/can1357/oh-my-pi/blob/main/docs/context-files.md), [OMP hooks](https://github.com/can1357/oh-my-pi/blob/main/docs/skills/authoring-hooks.md), [Codex AGENTS.md](https://learn.chatgpt.com/docs/agent-configuration/agents-md), [Codex hooks](https://learn.chatgpt.com/docs/hooks), [Claude hooks](https://code.claude.com/docs/en/hooks), [Antigravity hooks](https://antigravity.google/docs/hooks?tab=ide), [Antigravity permissions](https://antigravity.google/docs/permissions).

## Architecture options for owner selection
| Option | Additions | Trade-off |
|---|---|---|
| A. User-level guidance only | Install shared context/skills in user folders and wire each harness to them | Smallest change; guides but cannot guarantee a pre-execution block |
| B. Shared policy module with thin host adapters | One policy interface plus OMP/Codex/Claude/Antigravity hook adapters; user-level installer and doctor verify each adapter | Most consistent and maintainable; requires installed-host proofs for each hook |
| C. Separate policy in each harness | Native instructions and independent allow/deny logic per host | Fast host-specific iteration; duplicates rules and drifts |
| D. OS-level process sandbox | Restrict writes outside the declared paths below agent hooks | Strongest process boundary; more intrusive, platform-specific, outside the plugin-only scope |

## Owner-directed decisions
- Option B is selected: one shared write-scope policy with thin host adapters, reconciled through explicit user-level lifecycle actions.
- Keep registry slug agent-harness-user-setup for existing links; display it as Agent UX: User-level harness setup. New child slugs use agent-ux-<capability>.
- Reuse and trace to the existing harness-setup child. Do not duplicate or migrate it.

## Open points
- FILE_CHANGES is currently specification-level. A task-specific subset would require an explicit future relationship; this delivery does not invent one.
- Exact supported host versions and installed hook coverage must be verified before claiming protection.