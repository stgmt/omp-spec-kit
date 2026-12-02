# Design

## Context and boundary

The client owns current working-tree discovery; the hosted MCP service owns project authorization and the existing registry binding lookup. The operating-system user configuration owns connection settings and optional preferences. No repository-local selection file and no second project registry are introduced.

## Resolution

1. The host resolves the active worktree and effective origin using Git without a network call.
2. The host strips credentials and sends normalized `gitRepository` with an ordinary project-scoped MCP call. Explicit `project` remains available for a one-call selection.
3. The server authenticates and compares the identity to active repository bindings inside the authenticated scope. Exactly one match selects the project; zero or multiple matches fail closed, even with a tenant default.
4. Calls that inspect setup or register a project remain available without Git identity. Local stdio uses `declaredWorktree` and rejects hosted identity.

## Precedence over legacy registry text

For requests carrying Git repository identity, this specification supersedes the older spec-registry-service FR-8 and AC-4 provisions that select the tenant default when project is omitted. A present Git identity must match exactly one authorized active binding or fail closed; an omitted identity remains subject to existing explicit-project/default rules. It also supersedes the FR-14 and transport-design guidance to commit or install a project-local MCP configuration: the hosted connection belongs in user-level settings. The legacy documents remain unchanged until their required, owner-approved layout migration.

## Delivery and migration

Installers and repair configure the agent's user-level MCP settings and preserve other entries. Existing repository-local records are not a runtime fallback. Old user data is removed only after the new installed client and server have been proved and a safe migration/cleanup can preserve unrelated content. The YouTrack onboarding page describes user-level setup and never directs the user to commit a token-bearing configuration.

## Verification

The controlling proof invokes actual host adapters and a real hosted MCP server with separate repository contents in A-B-A order, a nested directory and a linked worktree, without explicit project. It includes security, unknown/ambiguous match, changed origin, user configuration isolation and no worktree writes. A direct call that passes `project` proves authorization but not automatic selection.
