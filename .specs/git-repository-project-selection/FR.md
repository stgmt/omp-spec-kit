# Functional Requirements

## FR-1: Discover the active Git repository

For each project-scoped hosted MCP call, the active host session SHALL resolve the effective origin of its Git working tree. A nested directory and a linked worktree with the same effective origin SHALL identify the same repository without a repository-local selection record. The current effective origin is consulted when it changes; a missing Git working tree or origin SHALL refuse a project-scoped call rather than infer a project from a folder name.

**Acceptance:** [AC-1.1](ACCEPTANCE_CRITERIA.md#ac-11-repository-discovery)

## FR-2: Transport authenticated repository context

The host SHALL send a normalized credential-free Git repository identity as `gitRepository` on the ordinary hosted MCP call, without transmitting a local absolute path, secret, query, or fragment. An explicit `project` without Git identity remains a one-call selection and takes precedence over automatic discovery. When a project and Git identity are supplied together, the server verifies that the project has an active authorized binding to that same repository; this permits a user-level preference without becoming a second registry. Service discovery and registration without a project remain reachable. Local stdio SHALL reject hosted Git identity rather than ignore it and SHALL continue to route by `declaredWorktree`.

**Acceptance:** [AC-2.1](ACCEPTANCE_CRITERIA.md#ac-21-context-boundary)

## FR-3: Resolve only an authorized active binding

The authenticated hosted service SHALL compare the full Git host, meaningful port, and repository path against active bindings from the existing registry restricted to the caller's authorized projects. Exactly one match selects that project. Zero matches or multiple matches SHALL return a typed refusal and SHALL NOT use a tenant default or register a project. No refusal SHALL disclose inaccessible project identities. A known equivalent GitHub HTTPS or SSH origin denotes the same repository; different hosts, paths and forks do not.

**Acceptance:** [AC-3.1](ACCEPTANCE_CRITERIA.md#ac-31-authorized-match)

## FR-4: Store configuration outside project repositories

Installation, repair, diagnostics and agent onboarding SHALL use user-level configuration and SHALL NOT create project-selection or MCP configuration files in a project repository. Existing unrelated host configuration and unrelated files in project repositories SHALL be preserved. An optional repository-specific preference, when supported, is user-scoped and must not become an independent registry. An old local record is not a runtime fallback.

**Acceptance:** [AC-4.1](ACCEPTANCE_CRITERIA.md#ac-41-user-level-configuration)

## FR-5: Verify the installed cross-project boundary

A real installed host adapter and a real hosted MCP server SHALL route unqualified calls from repository A, repository B and A again to their distinct registered project content, and SHALL route A's linked worktree and nested directory to A. Verification SHALL include missing origin, unknown and ambiguous repository, inaccessible project, Git remote changes, explicit project, and the absence of created repository-local configuration.

**Acceptance:** [AC-5.1](ACCEPTANCE_CRITERIA.md#ac-51-real-mcp-routing)
