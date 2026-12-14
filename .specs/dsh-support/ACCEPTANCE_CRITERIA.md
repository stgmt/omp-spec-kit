# Acceptance Criteria

## AC-1.1: Bundle installation

**Given** a DSH profile and the packed `omp-spec-kit` tarball
**When** the user installs the tarball and composes the profile
**Then** the package's `dsh/` layer inserts the declared rows; the OMP and Claude Code behavior and marketplace catalog remain valid; and no local MCP server, second package, or repository configuration file is required.

## AC-2.1: Tool surface and authentication

**Given** a reachable registry and configured `OMP_SPEC_REGISTRY_URL` and `OMP_SPEC_REGISTRY_TOKEN` credential references
**When** the profile starts and the MCP client synchronizes
**Then** exactly nine tools named `mcp__omp-spec-kit__<rawName>` are registered, the request carries the resolved bearer token, and the profile and logs contain no token value. With a missing reference, no spec tools are registered and the diagnostic names the reference.

## AC-3.1: Project context

**Given** an agent created in a workspace with a resolved binding
**When** the session publishes context and the model calls a project-scoped tool
**Then** the context names the exact `project` or `gitRepository` argument; a call carrying a nonempty value is allowed; a call carrying neither is denied with `PROJECT_REQUIRED` naming the value to add; empty strings and null do not count as context; and a project-independent operation remains reachable.

## AC-4.1: User-level binding

**Given** a workspace with a user binding, an upstream machine-wide binding, or a legacy repository record
**When** the session resolves its project
**Then** precedence is user store, then upstream configuration, then legacy record; a repository key applies across its workspaces; a binding write uses the user store under an exclusive lock and an atomic replace; the legacy record is not rewritten; and the workspace gains no binding directory or file.

## AC-5.1: .specs gate

**Given** a workspace containing `.specs`
**When** a DSH filesystem, search, or shell call is classified
**Then** a direct read or search under `.specs` is denied with `SPEC_READ_REDIRECT`; a write, edit, or shell command addressing `.specs` is denied with `RAW_SPEC_WRITE`; an unrelated call passes unchanged; and a classifier or normalization failure denies with `SPEC_GATE_FAILED`. An unknown `mcp__omp-spec-kit__*` name is refused rather than allowed.

## AC-6.1: Runtime skills

**Given** the installed package
**When** the DSH skills catalog is built
**Then** `spec-inventory`, `spec-elicitation`, and `engineering-anti-bike` are present, their metadata and bodies name only `mcp__omp-spec-kit__<rawName>`, and the runtime contribution outranks a same-name user copy without deleting it.

## AC-7.1: Diagnostics and commands

**Given** a profile with missing tools, credentials, or a project binding
**When** the user runs `/spec-kit-doctor`
**Then** the report shows the tool count, credential state, workspace, repository, binding source, legacy file, and registered skills, and names a next action for each missing piece. `/spec-kit-bind owner/project` writes only the user store and refreshes the session context; `/spec-kit-unbind` removes it. Headless profiles still expose the gate and tools without the command surface.

## AC-8.1: Reproducible verification

**Given** the repository source and the packed package
**When** the maintainer runs the bundle verifier and the opt-in e2e
**Then** the verifier proves the exact generated file set, byte equality with `src/`, hashes, patch row set, exports, and dependency-free imports; the e2e installs the tarball into a real headless DSH profile and proves nine tools, bearer authentication, a denied direct read, `PROJECT_REQUIRED` without a project, a successful call with a project, and an unchanged workspace and Git status.

## AC-NFR-SECURITY-1.1: Credential and byte isolation

**Given** a configured token and a workspace containing `.specs`
**When** the MCP client connects and the model attempts direct access
**Then** the token never appears in the profile, log, diagnostic, or binding store; direct specification reads and writes are denied; and project context never silently selects an unrelated project.

## AC-NFR-RELIABILITY-1.1: Failure and state semantics

**Given** a classifier failure, a missing binding store, or a held binding lock
**When** the gate or binding path runs
**Then** the gate denies; diagnostics do not fail agent creation; a corrupt store is reported and does not crash the session; and the lock times out with `BINDING_LOCK_TIMEOUT`.

## AC-NFR-COMPATIBILITY-1.1: Host contract

**Given** DeepSeek Harness `0.2.2-rc.5` or newer on Node 22
**When** the bundle is installed and composed
**Then** it loads without DSH package imports beyond the host's own modules, uses the documented `agent/created` and `tools/pre-execute` seams, and leaves the OMP/Claude payload unchanged.


## AC-9.1: Automatic release update

**Given** a headless DSH profile with an older installed plugin and existing user settings
**When** a newer stable GitHub release is published
**Then** the plugin updates itself without a manual installation and the existing user settings remain unchanged.


## AC-10.1: Registry-issued credentials

Given a DSH profile whose credential store resolves a registry-issued bearer token and no YouTrack credential, when the agent calls a specification tool, then the registry authenticates the token and the tool succeeds; when YouTrack and its connector are stopped, the same call still succeeds; when the token is missing, the MCP row does not connect and diagnostics name the missing credential reference; DSH makes no request to YouTrack.
