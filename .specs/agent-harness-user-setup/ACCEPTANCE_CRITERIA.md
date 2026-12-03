# Acceptance Criteria

Status: DRAFT

## AC-1.1: User-level install leaves checkout clean
**Given** a Git checkout and detected supported harnesses
**When** install runs
**Then** managed guidance and adapters are configured only in documented user locations
**And** no generated settings, hooks, skills, or copied payload are written into the checkout
**And** an unwritable user destination is reported without a project-local fallback

## AC-2.1: Reconciliation is idempotent
**Given** host settings contain unrelated MCP servers, skills, hooks, and values
**When** install, repair, or update is repeated with unchanged inputs
**Then** unrelated entries are preserved
**And** only spec-kit-owned settings change
**And** the second run creates no duplicate or additional change

## AC-3.1: Explicit lifecycle and ordinary startup differ
**Given** the spec-kit is installed for the current user
**When** install, repair, update, or doctor is explicitly invoked
**Then** detected harnesses are reconciled and doctor reports each harness
**When** an ordinary session starts
**Then** host configuration is not modified

## AC-4.1: Diagnostics do not write into a project
**Given** a project with uncommitted and unrelated files
**When** doctor, onboarding, or task discovery runs
**Then** no project file is created, modified, or removed
**And** a failed or unsupported user-level operation has a recovery action

## AC-5.1: Spec task discovery uses MCP
**Given** an authorized MCP project binding, active spec, and selected spec-backed task
**When** the agent starts the task
**Then** it discovers the project/spec and reads task requirements and the active spec's FILE_CHANGES through MCP
**And** it does not access canonical .specs through the filesystem

## AC-6.1: MCP failure has no fallback
**Given** the installed MCP surface is unavailable or cannot resolve the current project
**When** the agent is asked to discover, read, or change a canonical spec
**Then** spec work stops with the connection or project-selection recovery action
**And** neither direct .specs access nor an unverified local copy is used as authority

## AC-7.1: Out-of-scope write is blocked
**Given** the active specification's FILE_CHANGES lists source/a.ts but not source/b.ts
**When** a supported write targets source/a.ts
**Then** it proceeds
**When** a supported write targets source/b.ts or mixes both paths
**Then** the whole operation is blocked before execution
**And** the reason names the repository-relative target and directs the agent to update FILE_CHANGES through MCP

## AC-8.1: Doctor reports verified capability
**Given** working, missing, and unsupported host hooks
**When** doctor runs
**Then** it reports user-level guidance, hook, version, MCP, and scope status per harness
**And** no unverified harness is reported as protected

## AC-9.1: Unresolved target is safe and actionable
**Given** a task target cannot be resolved due to ambiguity, link, or missing host data
**When** a write is attempted
**Then** the operation is blocked
**And** output excludes absolute paths and raw errors and explains how to correct the target through the current task workflow