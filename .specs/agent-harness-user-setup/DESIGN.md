# Design

Status: DRAFT
Planning target: L3

## Ownership boundary
The user-level installer owns lifecycle reconciliation and managed-file ownership. One shared policy owns active-spec path-scope interpretation and block decisions. A thin adapter per harness translates native pre-execution events to a shared operation contract and renders ALLOW/BLOCK in the native format.

MCP remains authoritative for project and specification data. Repository identity and project routing belong to git-repository-project-selection. No repository-local config, copied canonical specs, or second project registry is introduced. spec-mcp-access-gate continues to own direct .specs access.

## Scope activation
The shared spec-scope policy activates only after an MCP call selects a specification/task for the current repository and session. Before that selection, and for ad hoc code requests, repository writes remain under normal host policy. The existing .specs guard remains independently active.

## Selected flow
1. On explicit install, repair, update, or doctor, detect the current user's supported harnesses and versions.
2. Resolve each documented user-level destination and reconcile only spec-kit-managed entries.
3. When work becomes spec-backed or its task/spec changes, use MCP to resolve project/spec/task and load task requirements plus that specification's FILE_CHANGES path set.
4. Normalize each supported write operation and all targets; resolve targets against the current Git worktree with component-aware path handling.
5. The shared policy allows only when every target is verified in scope. Any other result blocks the whole operation with a stable reason. FILE_CHANGES is currently spec-level; do not infer a narrower task scope from prose.
6. Keep canonical spec operations on MCP; the existing spec guard remains in force.
7. For a block, show the safe repository-relative target and the MCP action needed to select or extend scope.

## Maintainable shape
- One shared policy owns path-scope decisions and block reason codes.
- OMP, Codex, Claude Code, Antigravity, and OpenCode adapters remain thin host-specific modules.
- One shared instruction source feeds user-level host context; wrappers do not duplicate policy.
- Host-specific event and permission syntax stays within each adapter.
- Prefer composition. Do not build an abstract host framework for a few adapters without evidence it reduces change cost.
- Generate host-specific files from the shared source when required; do not maintain independent copies.

## Lifecycle and failure behavior
All four explicit lifecycle actions use the same idempotent reconciliation plan. Mark managed entries clearly. Preserve and report unknown configuration; never replace it wholesale. Never fall back to project files.
Doctor reports per-host guidance, hook, version, MCP, and scope status. A guidance-only host is degraded, not protected.
Ordinary startup does not mutate configuration. Refresh the active spec path set on task switch and spec update; if refresh fails, block scoped writes until confirmed.

## Limits and delivery
Hooks constrain only verified agent-mediated operations; they do not control arbitrary external processes, scripts, or direct user actions. Stronger isolation belongs to a separate OS/CI boundary.
Delivery order: prove user-scope/no-checkout-write behavior; implement the shared policy; add verified host adapters; verify installed artifacts in isolated profiles across lifecycle and write scenarios; publish only proven capabilities. Retain OpenCode compatibility.