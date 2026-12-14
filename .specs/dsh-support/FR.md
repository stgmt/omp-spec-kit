# Functional Requirements

## FR-1: Ship an installable DeepSeek Harness bundle

The main `omp-spec-kit` package SHALL carry a DSH layer and declare `dsh.bundle.patch`, `engines.dsh`, and package exports for the gate, session, skills, and doctor rows. Installing or updating that package into a DSH profile SHALL compose the layer automatically without a second package, and SHALL NOT require a local MCP server or a repository-local configuration file. The separate `omp-spec-kit-dsh` package SHALL remain only a deprecated compatibility wrapper.

**Acceptance:** [AC-1.1](ACCEPTANCE_CRITERIA.md#ac-11-bundle-installation)

## FR-2: Expose the nine specification tools through the external registry

The bundle SHALL insert one Streamable HTTP MCP client row named `omp-spec-kit`, resolving the registry URL and bearer token through the DSH credential template mechanism with template expansion enabled. The profile SHALL expose exactly the nine upstream tools as `mcp__omp-spec-kit__<rawName>`; a missing credential SHALL leave the profile without spec tools and surface the missing reference in diagnostics.

**Acceptance:** [AC-2.1](ACCEPTANCE_CRITERIA.md#ac-21-tool-surface-and-authentication)

## FR-3: Require explicit project context without rewriting arguments

For every project-scoped spec MCP call, the gate SHALL require a nonempty `project` or `gitRepository` argument, because DSH does not permit `tools/pre-execute` to rewrite logged arguments. A call without either SHALL be denied with `PROJECT_REQUIRED` naming the exact field and value to supply. The session SHALL publish the resolved workspace, repository, project, and required argument as durable context. Project-independent operations SHALL remain reachable.

**Acceptance:** [AC-3.1](ACCEPTANCE_CRITERIA.md#ac-31-project-context)

## FR-4: Select the project from user-level binding and safe migration fallbacks

The writable binding store SHALL live in `~/.agents/omp-spec-kit/projects.json` and SHALL be keyed by canonical Git repository, falling back to the canonical workspace directory. Reads SHALL fall back, in order, to the upstream machine-wide configuration and the legacy `<workspace>/.omp-spec-kit/project.json`; the legacy file SHALL NOT be rewritten. Writes SHALL be atomic and serialized by a file lock, and SHALL NOT create binding artifacts in the workspace.

**Acceptance:** [AC-4.1](ACCEPTANCE_CRITERIA.md#ac-41-user-level-binding)

## FR-5: Block direct specification access before tool execution

The gate SHALL run on `tools/pre-execute` and reuse the upstream classifier for direct filesystem, search, and shell access. Reads, searches, and recursive globs under `.specs` SHALL be denied with `SPEC_READ_REDIRECT`; writes, edits, and shell commands addressing `.specs` SHALL be denied with `RAW_SPEC_WRITE`; unrelated calls SHALL pass unchanged. Classifier or argument failures SHALL deny rather than allow.

**Acceptance:** [AC-5.1](ACCEPTANCE_CRITERIA.md#ac-51-specs-gate)

## FR-6: Register package-owned guidance skills with host-qualified names

The bundle SHALL register `spec-inventory`, `spec-elicitation`, and `engineering-anti-bike` from its installed package at load time. Every raw spec tool name in each skill's description, `whenToUse`, and body SHALL be rewritten to `mcp__omp-spec-kit__<rawName>`; a package upgrade SHALL change the instructions without leaving a stale copy in the user's skill directory.

**Acceptance:** [AC-6.1](ACCEPTANCE_CRITERIA.md#ac-61-runtime-skills)

## FR-7: Diagnose setup and repair the binding from DSH

The bundle SHALL publish fail-open setup diagnostics at `agent/created` to the structured log and SHALL register `/spec-kit-doctor`, `/spec-kit-bind`, and `/spec-kit-unbind`. The doctor SHALL report the tool count, credential state, workspace, repository, binding source, legacy file, and registered skills, with one next action per missing piece. Headless profiles SHALL keep the gate, MCP row, and session context without requiring the command surface.

**Acceptance:** [AC-7.1](ACCEPTANCE_CRITERIA.md#ac-71-diagnostics-and-commands)

## FR-8: Make the package and installed behavior reproducible

The repository SHALL generate the copied upstream classifier graph and the three skills deterministically and SHALL verify exact file sets, byte equality, hashes, package layout, patch rows, exports, and dependency-free imports. An opt-in end-to-end test SHALL install the packed tarball into a real DSH headless profile and prove tool sync, bearer authentication, gate decisions, `PROJECT_REQUIRED`, a successful spec call, and workspace cleanliness against a stub registry.

**Acceptance:** [AC-8.1](ACCEPTANCE_CRITERIA.md#ac-81-reproducible-verification)


## FR-9: Automatically update the DeepSeek Harness plugin

After installation, the DSH plugin SHALL detect a newer stable GitHub release and install it automatically through the host plugin manager without requiring the user to download or install the release. Existing project bindings and user settings SHALL remain intact.

**Acceptance:** [AC-9.1](ACCEPTANCE_CRITERIA.md#ac-91-automatic-release-update)


## FR-10: Use a registry-issued credential without a YouTrack dependency

The bundle SHALL resolve a registry-issued bearer credential (FR-2) and SHALL NOT require, read or verify a YouTrack token or contact YouTrack. Project resolution, the MCP client row, the access gate and diagnostics SHALL keep working with YouTrack and its connector stopped. A missing, expired or revoked token SHALL surface as a registry authentication failure in diagnostics without minting, substituting or falling back to another credential. Obtaining a registry token for a user is the optional YouTrack connector's responsibility, not the DSH layer's.

**Acceptance:** [AC-10.1](ACCEPTANCE_CRITERIA.md#ac-101-registry-issued-credentials)
