# omp-spec-kit-dsh

> **Deprecated compatibility wrapper.** The canonical DSH bundle now ships inside
> [`omp-spec-kit`](../../../plugins/omp-spec-kit/README.md) as the `dsh/` layer and
> `dsh.bundle.patch`. Install or update `omp-spec-kit`; do not install both packages, because
> they declare the same MCP server name and rows.

DeepSeek Harness bundle for [`omp-spec-kit`](../../../plugins/omp-spec-kit/README.md).

It keeps the product contract — nine specification MCP tools, a `.specs` access gate, one guidance
skills set — and replaces the OMP/Claude Code plumbing with DSH seams:

- one `@deepseek-ai/dsh-mcp-client` Streamable HTTP row for the external registry;
- a `tools/pre-execute` gate that reuses the upstream classifier;
- user-level project binding under `~/.agents`, with read-only fallback to the upstream
  machine-wide config and the legacy repository record;
- three runtime skills registered from this package, with raw tool names rewritten to
  `mcp__omp-spec-kit__*`;
- `/spec-kit-doctor`, `/spec-kit-bind`, and `/spec-kit-unbind`.

The MCP server, the specification corpus, and YouTrack stay external. This package contains no
server code.

## Requirements

- DeepSeek Harness `0.2.2-rc.5` or newer.
- Node.js 22 or newer (the host's Node is used).
- A reachable registry endpoint and a caller token.

## Install

Build a tarball from the repository:

```sh
npm run build:dsh
npm pack hosts/dsh/omp-spec-kit-dsh
```

In the Desktop app, open **Plugins → Add plugin** and choose the absolute path of the generated
`.tgz`. The `desktop` profile is owned by Electron, so `dsh --profile desktop ...` is not the
installation path.

For any other profile:

```sh
dsh plugin --profile <name> add /absolute/path/omp-spec-kit-dsh-0.1.0.tgz
```

Restart or reload the profile.

## Configure the registry

The bundle inserts this MCP client row:

| Field | Value |
|---|---|
| id | `mcp-omp-spec-kit` |
| server name | `omp-spec-kit` |
| transport | `streamable-http` |
| url | `${credential:OMP_SPEC_REGISTRY_URL}` |
| Authorization | `Bearer ${credential:OMP_SPEC_REGISTRY_TOKEN}` |
| template expansion | `true` |

Both references resolve through the DSH credential store at connect time; the local provider also
reads the host environment. The MCP row declares `inject: [credentials]`, so it is constructed only
after the provider is available. Headless profiles normally disable the interactive store; this
bundle restores the same `credentials` row by id (the provider still falls back to the inherited
environment). Store the values once:

```sh
# In the DSH credential store, or in the environment that launches the host:
OMP_SPEC_REGISTRY_URL=http://127.0.0.1:8650/mcp
OMP_SPEC_REGISTRY_TOKEN=<your token>
```

A missing reference leaves the row in `waiting-credentials` and no spec tools appear. To use a
literal URL instead, override the row in the profile's `cordis.patch.yml` (a patch replaces the whole
row config, so restate every key). On hosts with a global HTTP proxy, add the registry host to
`NO_PROXY`.

## Bind a project

The session context tells the model the exact `project` (or `gitRepository`) to pass on every spec
MCP call. DSH cannot rewrite logged tool arguments, so the model supplies the field explicitly; a
call without it is denied with `PROJECT_REQUIRED`.

```text
/spec-kit-doctor
/spec-kit-bind owner/project
/spec-kit-unbind
```

Bindings are stored in `~/.agents/omp-spec-kit/projects.json`, keyed by canonical Git repository
(falling back to the canonical workspace directory), and written atomically under a lock. The
repository never receives a binding file.

Resolution order for reads:

1. the DSH user store;
2. the upstream machine-wide config (`<OS config>/omp-spec-kit/config.json`,
   `repositories[<repo>].project`);
3. the legacy `<workspace>/.omp-spec-kit/project.json` (read-only).

## What the gate does

The gate runs before every tool call and delegates path decisions to the upstream classifier:

- direct reads, searches, and recursive globs under `.specs` are denied with a redirect to
  `spec_catalog` / `spec_documents`;
- writes, edits, and shell commands that address `.specs` are denied with the `spec_patch` route;
- unrelated filesystem and shell calls pass through unchanged;
- a spec MCP call without `project` or `gitRepository` is denied with `PROJECT_REQUIRED`;
- classifier or argument failures deny (fail closed);
- hosted registry operations (`spec_registry`, `spec_drift`, `spec_claim`, `spec_release`, `spec_branch`, `spec_repo`) are treated as spec tools, and an unknown `mcp__omp-spec-kit__*` name is refused until the bundle knows it.

This is a barrier, not a sandbox: shell checks are pattern-based, and the server-side
hash-checked `spec_patch` remains the authority for specification bytes.

## Skills

The package registers `spec-inventory`, `spec-elicitation`, and `engineering-anti-bike` as runtime
skills. Their bodies are read from the installed package and every raw tool name is rewritten to
the DSH-qualified name, so an upgrade does not leave stale instructions in `~/.agents/skills`.
Runtime skills outrank user-level copies of the same name; `/spec-kit-doctor` lists shadowed files
instead of deleting them.

## Headless

The gate, MCP row, and session context load without any UI. `/spec-kit-doctor` is an interactive
command; in a headless run the same facts go to the structured log at session start.

## Troubleshooting

Run `/spec-kit-doctor` first. It reports:

- how many of the nine `mcp__omp-spec-kit__*` tools are registered;
- whether `OMP_SPEC_REGISTRY_URL` and `OMP_SPEC_REGISTRY_TOKEN` are configured;
- the workspace, canonical Git repository, binding source, and legacy file;
- which runtime skills are registered and which user copies are shadowed.

If tools are missing, check the `mcp-omp-spec-kit` row, the `omp-spec-kit` server name, and the
registry URL/token. If a spec call is refused, read the exact `project` or `gitRepository` named in
the refusal.

## Uninstall

```sh
dsh plugin --profile <name> remove omp-spec-kit-dsh
```

or remove it from **Plugins** in the Desktop app. Uninstalling leaves `~/.agents/omp-spec-kit`
intact; delete that directory to remove the bindings as well.

## Development

```sh
npm run build:dsh     # copy the upstream classifier graph and three skills
npm run check:dsh     # verify the generated bytes, package layout, patch, and imports
npm run test:dsh      # node:test suite for the gate, binding, skills, context, doctor
```

The copied upstream modules and skills are generated, committed, and byte-compared in `npm run
verify`. Do not edit them by hand; change `src/` or `plugins/omp-spec-kit/skills/` and rebuild.

## License

MIT.