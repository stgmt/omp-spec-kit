# Acceptance Criteria

## AC-1.1: Repository discovery

**Given** a Git repository with an origin, a nested directory and a linked worktree with the same effective origin
**When** a host invokes a project-scoped MCP tool from each location
**Then** all calls carry the same repository identity without creating a local selection file. A missing origin is refused rather than mapped from the folder name.

## AC-2.1: Context boundary

**Given** a hosted call and a current Git remote
**When** the host supplies Git context
**Then** the ordinary call includes a credential-free identity and no absolute local path. An explicitly supplied project without Git identity remains authoritative. If both project and Git identity are supplied, the server refuses a project that is not actively bound to that repository. Discovery and registration are not blocked by a missing Git context; local stdio refuses hosted identity.

## AC-3.1: Authorized match

**Given** active project bindings and an authenticated scope
**When** exactly one authorized binding matches the complete normalized Git identity
**Then** only that project serves the call. Zero or multiple matches are refused, including when a tenant default exists; a different Git host is not a match and an inaccessible project is not disclosed.

## AC-4.1: User-level configuration

**Given** an existing user agent configuration containing another MCP server
**When** the spec-kit is installed or repaired
**Then** the other entry remains unchanged and neither a project-selection record nor an MCP configuration is created in the project repository.

## AC-5.1: Real MCP routing

**Given** two registered repositories with distinguishable specification content and an isolated user profile
**When** real host calls run A, B, A, a nested folder of A and an additional worktree of A without explicit project
**Then** their answers belong respectively to A, B, A, A and A; the verification checks repository-local files and includes the refusal and origin-change cases.

## AC-NFR-SECURITY-1.1: No secret or local-path disclosure

**Given** a Git remote containing user information or a local filesystem path
**When** Git identity is handled
**Then** credentials and local absolute paths never appear in the hosted request, response, diagnostics or log.
