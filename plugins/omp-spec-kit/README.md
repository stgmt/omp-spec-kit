# omp-spec-kit

`omp-spec-kit` gives Oh My Pi (OMP), Claude Code, and DeepSeek Harness a bounded view of a project's specifications through exactly 9 task-oriented MCP tools: 8 bounded read-only tools (`mcp_preflight`, `spec_catalog`, `spec_entities`, `spec_graph`, `spec_documents`, `spec_inspect`, `spec_tasks`, `spec_markdown`) and one transactional patch tool, `spec_patch`. Only a hash-checked `spec_patch` apply with `dryRun: false` can write specification bytes.

## Install

OMP, at user scope:

```text
omp plugin marketplace add stgmt/omp-spec-kit
omp plugin install omp-spec-kit@omp-spec-kit --scope user
```

Restart OMP in the target project.

Claude Code 2.1.292 or newer:

```text
/plugin marketplace add stgmt/omp-spec-kit
/plugin install omp-spec-kit@omp-spec-kit
/reload-plugins
```

Both hosts read the same payload from the single catalog `.claude-plugin/marketplace.json`. Update an OMP user installation with `omp plugin upgrade omp-spec-kit@omp-spec-kit --scope user`, then restart OMP.

### DeepSeek Harness

The same package carries the DSH bundle layer under `dsh/`. Installing or updating `omp-spec-kit` as a DSH profile bundle delivers the nine tools, the `.specs` gate, runtime skills, and the doctor commands together; there is no second package to install.

Install the Git source pinned to the full `commit` from the latest GitHub release's `candidate.json`:

```text
dsh plugin --profile <name> add 'github:stgmt/omp-spec-kit#<release-commit>&path:plugins/omp-spec-kit'
```

In Desktop, enter that source in **Plugins → Add plugin** (the Desktop profile is owned by Electron). New stable GitHub releases are installed automatically through the host when no agent is running. Existing tarball installations require a one-time replacement with the Git source because Harness cannot update a `file:` dependency from GitHub. A headless profile without hot reload uses the updated version on its next start. Configure `OMP_SPEC_REGISTRY_URL` and `OMP_SPEC_REGISTRY_TOKEN` in the DSH credential store or the host environment, then run `/spec-kit-bind owner/project` in the workspace.

The legacy `omp-spec-kit-dsh` package remains only as a compatibility wrapper for profiles installed before the layer moved into the main package. Do not install both: they declare the same MCP server name and rows.

## Use

The installed hosts connect to the configured MCP registry. Each call identifies the Git repository from the session's workspace, and the registry selects its bound specification project. Query results include provenance for the selected project and corpus.

The payload ships three skills: `spec-inventory` (lists specifications through `spec_catalog`), `spec-elicitation` (source and gap assessment before the first specification write), and `engineering-anti-bike`. The skills are guidance only and implement no scanner or runtime of their own.

In Claude Code, a `PreToolUse` hook blocks direct reads and writes of `.specs`. It is a barrier, not a sandbox: Bash-level checks are regex based.

## Remote mode

The shipped `.mcp.json` declares the registry endpoint, not a local server. Set the environment
before the host starts:

- `OMP_SPEC_REGISTRY_URL` — the registry `/mcp` endpoint (for example `http://127.0.0.1:8650/mcp`)
- `OMP_SPEC_REGISTRY_TOKEN` — the registry-issued bearer token for the caller's principal (login, role and project scopes). If it is missing, ask the registry owner to create the grant and issue a token (`POST /access/principals`, `POST /access/tokens`; see `docs/registry-access.md`).

The project is **not** an environment variable or a header. The host discovers the Git repository,
including Git worktrees, and sends its origin to the registry as `gitRepository`. The server selects
the project only if exactly one active binding for that address is permitted to the caller; zero or
multiple matches are refused. For exceptional calls, pass an explicit `project` argument.

No project-selection file or manual workspace mapping is needed in the repository. Settings live
outside repositories in one machine-wide configuration in the OS user configuration directory.
Existing projects do not need to be rebound or given a new token for automatic selection.
Sessions in different repositories select independently; if origin is missing or does not resolve
uniquely, use an explicit project where appropriate or resolve the registry binding.

There is no stdio fallback and no local corpus: a host that cannot expand these placeholders does
not connect, which is deliberate. The bundled `dist/mcp/server.js` runs inside the registry image;
it is not a host launch path. `scripts/probe-managed-remote.mjs` proves the managed resolution.

On hosts with a global HTTP proxy, add the endpoint host to `NO_PROXY` (`127.0.0.1,localhost` for a
local stack): the runtime routes HTTP through the proxy otherwise and the connection times out.

## Advisory

v0.3.0 MCP results can use package cwd rather than active project cwd. See [the advisory](../../docs/advisories/v0.3.0-mcp-root.md); current releases are not affected.

License: MIT.
