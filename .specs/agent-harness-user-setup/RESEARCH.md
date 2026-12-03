# Research

Status: DRAFT

## Verified prior art
- git-repository-project-selection FR-4 and AC-4.1 already require user-level configuration and no project-local MCP/project-selection files. It owns Git identity routing, not all harness instructions and code-write scope.
- spec-mcp-access-gate blocks non-MCP access to canonical .specs. Its README leaves ordinary paths outside .specs under normal host policy. This spec preserves that owner and addresses task-scoped source changes.
- agent-ux-elicitation-guard handles first creation of a missing canonical specification document. It does not scope ordinary code edits.
- plugin-distribution owns package and release integrity, not MCP semantics or host-specific extension schemas. Existing product documentation names OMP, Codex, Claude Code, and OpenCode; Antigravity needs installed-host proof before being claimed as supported.

## Official host documentation reviewed
| Harness | Relevant documented surface | Sources |
|---|---|---|
| OMP | Context files, skills, pre-tool authoring hooks | [Context files](https://github.com/can1357/oh-my-pi/blob/main/docs/context-files.md), [Skills](https://github.com/can1357/oh-my-pi/blob/main/docs/skills.md), [Authoring hooks](https://github.com/can1357/oh-my-pi/blob/main/docs/skills/authoring-hooks.md) |
| Codex | User-level AGENTS instructions and hooks | [AGENTS.md](https://learn.chatgpt.com/docs/agent-configuration/agents-md), [Hooks](https://learn.chatgpt.com/docs/hooks) |
| Claude Code | User-level memory/instructions, skills, PreToolUse hooks | [Memory](https://code.claude.com/docs/en/memory), [Skills](https://code.claude.com/docs/en/skills), [Hooks](https://code.claude.com/docs/en/hooks) |
| Antigravity | User-level rules/skills, hooks, permission precedence | [Rules](https://antigravity.google/docs/rules), [Skills](https://antigravity.google/docs/skills), [Hooks](https://antigravity.google/docs/hooks?tab=ide), [Permissions](https://antigravity.google/docs/permissions) |

Host event and configuration contracts differ. Support must be verified against pinned versions and installed artifacts; documentation alone does not prove a hook is active.

## Options
| Option | Finding |
|---|---|
| Instructions only | Easy to install, but cannot reliably block a supported write before execution. Insufficient alone. |
| Separate policy per host | Native, but policy drifts and fixes are duplicated. Reject. |
| OMP-only plugin | Reuses the current integration but misses other requested harnesses. Insufficient. |
| Shared policy and instructions with thin user-level adapters | One policy with native host hooks; requires installed-host proofs. Recommend. |
| Project-local files | Pollutes checkouts and violates the user-level requirement. Reject. |

## Decisions and open points
- Owner clarification: install, repair, update, and doctor are explicit reconciliation triggers. Ordinary startup is read-only for host configuration.
- All installer-managed payload and settings belong in documented per-user locations; never fall back to the current project.
- With the spec-kit installed, canonical spec discovery, reads, and writes use MCP. MCP failure means explain repair and stop spec work; do not use direct .specs access or stale copies as authority.
- Existing .specs guard remains unchanged.
- Current canonical FILE_CHANGES is a spec-level path list, not a per-task manifest. This draft gates specification-backed code writes against paths explicitly listed in the selected spec; it does not infer a task-only subset from prose. Whether to add an explicit task-to-path relationship, and whether every ad hoc coding task must be spec-backed, remain open.
- Hooks only constrain agent-mediated operations that the verified host adapter intercepts. They do not control arbitrary external processes or scripts.
- OpenCode is a compatibility obligation, not a new feature target.

## Risks
Host upgrades can change event contracts. Doctor must report degraded or unsupported capability instead of green. A stale or ambiguous task scope must not grant write permission. Denial text must direct the agent to the MCP operation that can extend or select scope.