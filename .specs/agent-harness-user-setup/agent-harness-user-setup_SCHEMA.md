# User-level agent harness setup and UX Schema

Status: DRAFT

## Concepts
- Harness: OMP, Codex, Claude Code, Antigravity, or existing OpenCode integration with verified product/version.
- Managed user entry: user-level file or delimited configuration item with explicit ownership and safe reconciliation.
- Shared guidance: the maintained workflow source consumed or generated for each host.
- Host adapter: thin translator between one native pre-execution event and the shared decision contract.
- Active spec-backed task: task selected through canonical MCP for the current project and session.
- Active-spec write scope: repository-relative targets explicitly listed in the active specification's FILE_CHANGES.md. The current schema is spec-level, not task-specific; narrower task scope requires an explicit future relationship.

## Normalized write operation
- host and verified version
- normalized action kind
- one or more target candidates from the host event
- selected specification/task identity
- MCP-derived scope revision or freshness marker

## Scope decision
- outcome: ALLOW or BLOCK
- stable reason: IN_SCOPE, OUT_OF_SCOPE, SCOPE_MISSING, TARGET_UNRESOLVED, MCP_UNAVAILABLE, or HOOK_UNSUPPORTED
- safe repository-relative targets, or unknown
- concrete next MCP or installation action
- policy revision and host adapter identity

## Install status
- harness/version and detection
- user-level destination
- guidance status, hook status, MCP status
- scope status: protected, guidance-only, degraded, or unsupported
- changed managed entries and non-sensitive diagnostic summary