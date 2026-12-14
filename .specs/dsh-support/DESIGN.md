# Design

## Context and boundary

The DSH layer lives in `plugins/omp-spec-kit/dsh` inside the main package; the same package remains the single source for the OMP/Claude payload, the classifier, and the guidance skills. The `hosts/dsh/omp-spec-kit-dsh` package is a deprecated compatibility wrapper for profiles installed before the merge. The external registry remains the only MCP server and the only writer of specification bytes. The host owns packaging, policy, session context, skills, and diagnostics.

## Composition

1. `cordis.patch.yml` restores the `credentials` row for headless profiles, inserts the `@deepseek-ai/dsh-mcp-client` row with `serverName: omp-spec-kit`, `inject: [credentials]`, credential-templated URL and bearer header, and inserts the gate, session, skills, and doctor rows.
2. The gate maps DSH tool names to the upstream classifier (`pwsh` to `powershell`, `str_replace_editor` and `read_image` to read/edit) and maps `mcp__omp-spec-kit__<rawName>` to the classifier's authorized MCP family. Direct short names, unknown names in the namespace, and hosted operations are handled explicitly.
3. The session resolves the workspace through the working-directory projection, falls back to the session header, resolves the binding, and injects one durable message at `agent/created`. The digest suppresses duplicate publication; a `working-directory/change` event republishes only when the binding changes.
4. The binding store is atomic and locked. The user store is canonical; upstream and legacy records are read-only fallbacks.
5. Skills are read from the installed package and mapped before `ctx.skills.register()`; no files are copied into the user tree.
6. Diagnostics read the registered tool count, credential state, binding, and skills. The MCP row's observable effect is the nine-tool family; the loader entry is not addressed directly.

## Rejected alternatives

- **Wrapper tools that inject `project`.** Rejected for v1: duplicate nine schemas, change model-facing names, and obscure the host contract.
- **A local MCP server or copied corpus.** Rejected: the registry is external and the host packaging must not absorb server or YouTrack code.
- **Writing the legacy repository record.** Rejected: repository hygiene and migration safety; the legacy file is read-only.
- **Deleting user-level copies of the three skills.** Rejected: runtime rank wins without destructive installation-time edits; the doctor reports shadowed copies.

## Failure semantics

The MCP row does not fail the profile when the registry is unavailable (`failOnStartupError: false`); diagnostics name the missing row effect and credential. The gate denies on classifier or argument failure. Binding writes time out with `BINDING_LOCK_TIMEOUT`; corrupt stores are reported and do not crash the session. Diagnostics never block agent creation.

## Verification

The verifier proves exact generated layout, byte equality, hashes, patch rows, exports, and dependency-free imports. The opt-in e2e packs and installs the tarball into a temporary headless DSH profile, connects to a stub Streamable HTTP registry, and asserts nine tools, bearer authentication, gate denials, `PROJECT_REQUIRED` with a legacy binding, a successful project-scoped call, and an unchanged workspace.


## Boundary: registry credential, no YouTrack dependency

DSH is an MCP client of the registry. It resolves one bearer credential through the DSH credential store: a registry-issued token for a registry principal. It holds no YouTrack credential and makes no YouTrack request; the access gate, project context, diagnostics and query/skill surface are independent of YouTrack and of the optional YouTrack connector. The registry checks the token locally, so a stopped connector or unreachable YouTrack cannot break an already-configured DSH session. Missing or rejected credentials are reported as such; the layer never mints, substitutes or falls back to another credential.
