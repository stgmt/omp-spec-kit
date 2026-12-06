# Research

## RF-1: Host seams observed in DeepSeek Harness 0.2.2-rc.5

The installed host exposes `agent/created` (serial, awaited before creation resolves) rather than `agent/session-start`, `tools/pre-execute` (allow/deny/ask, no argument rewriting), `ctx.skills.register()` for runtime skills, and `ctx.commands.register()` for human commands. The MCP client is a configuration row (`@deepseek-ai/dsh-mcp-client`) with `transport: streamable-http`, `serverName`, `url`, `headers`, and `expandTemplates` for credential references such as `OMP_SPEC_REGISTRY_URL` and `OMP_SPEC_REGISTRY_TOKEN`. A plugin context cannot reliably resolve a loader entry by id, so diagnostics observe the row's effect (the registered tool family).

Sources: installed `dsh-agent` event declarations, `dsh-mcp-client` README and source, `dsh-tools` pre-execute contract, `dsh-skill` runtime registration, and the live stub-registry probe in `scripts/dsh-e2e.mjs`.

## RF-2: Credential timing and headless profiles

`dsh-mcp-client` constructs its credential binding before it connects. If the credential provider is not available at construction, the row throws `MCP credential templates require a credentials provider`; the MCP row therefore declares `inject: [credentials]`. Headless profiles disable the interactive credential store by default, so the bundle restores the same `credentials` row by id with `disabled: false`; the local provider still reads the inherited environment. The token can be supplied through the store or the launching environment without appearing in configuration.

## RF-3: Project selection cannot be injected

DSH deliberately forbids input rewriting in `tools/pre-execute` because arguments are already logged and presented. The port therefore publishes the resolved binding as durable session context and requires the model to pass `project` or `gitRepository`; a call without either is refused with the upstream `PROJECT_REQUIRED` vocabulary. Wrapper tools that inject the field remain a v2 option and were rejected for the first release because they would duplicate nine schemas and change the model-facing names.

## RF-4: Upstream binding migration

The current upstream source stores a repository preference in the operating-system user configuration and no longer requires a repository-local record. Older installations still contain `<workspace>/.omp-spec-kit/project.json` with `schema: omp-spec-kit/project-binding@1`. The port reads the user store first, then the upstream machine-wide configuration, then the legacy record; it never rewrites the legacy file. The legacy lookup also checks the Git top-level so a nested directory or worktree can inherit the repository record.

## RISK-1: Gate is a barrier, not a sandbox

Shell checks are pattern-based and can be evaded by a determined command. The server-side hash-checked `spec_patch` remains the authority for specification bytes. The gate is fail-closed on classifier errors, and the README states the limitation explicitly.

## RISK-2: Generated upstream copy breadth

The classifier imports `adapters/tool-contracts.js`, which transitively imports authoring transactions and kernel parsers. The generated copy therefore contains 30 modules, not only the classifier. They are byte-identical to `src/` and are listed with hashes in `upstream/manifest.json`; no server, corpus, or YouTrack code is executed by the host bundle. The alternative was a hand-maintained shim that would drift from the upstream classifier's allow/deny decisions.