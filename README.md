# omp-spec-kit

`omp-spec-kit` gives Oh My Pi (OMP) and Claude Code a bounded view of a repository's specifications: what exists, how requirements connect, and where the graph reports problems.

## Install

One plugin payload (`plugins/omp-spec-kit`) serves both hosts through a single catalog, `.claude-plugin/marketplace.json`. OMP reads it as a fallback; Claude Code reads it directly.

### Oh My Pi (OMP)

Use the project scope so the server reads the project where OMP starts:

```text
omp update
omp plugin marketplace add stgmt/omp-spec-kit
omp plugin install omp-spec-kit@omp-spec-kit --scope project
```

After installing or updating, restart OMP in the target project. A fresh session loads the plugin and connects to the configured MCP registry.

Update an existing project install with:

```text
omp plugin upgrade omp-spec-kit@omp-spec-kit --scope project
```

### Claude Code

Requires Claude Code 2.1.292 or newer. In a Claude Code session:

```text
/plugin marketplace add stgmt/omp-spec-kit
/plugin install omp-spec-kit@omp-spec-kit
/reload-plugins
```

The plugin connects Claude Code to the configured MCP registry and registers a `PreToolUse` hook. The hook blocks direct reads and writes of `.specs` and directs authors to the MCP tools. The hook is a barrier, not a sandbox: the Bash-level checks are regex based and do not catch every way a shell command can reach a file.

### DeepSeek Harness

DeepSeek Harness (DSH `0.2.2-rc.5` or newer) is served by the same `omp-spec-kit` package. The package carries a `dsh/` layer and declares `dsh.bundle.patch`, so installing or updating `omp-spec-kit` as a DSH profile bundle delivers the `@deepseek-ai/dsh-mcp-client` row, the `tools/pre-execute` gate, user-level project binding, runtime skills, and diagnostics together.

Install the Git source pinned to the full `commit` in the latest GitHub release's `candidate.json`:

```sh
dsh plugin --profile <name> add 'github:stgmt/omp-spec-kit#<release-commit>&path:plugins/omp-spec-kit'
```

In Desktop, enter that same source in **Plugins → Add plugin**; the `desktop` profile is owned by Electron and is not installed through the CLI. The bundle checks for newer stable GitHub releases and uses the host plugin manager to install them when no agent is running. Existing tarball installations need a one-time replacement with the Git source: Harness cannot update a `file:` dependency from GitHub. A headless profile without hot reload uses the new version on its next start. The old `omp-spec-kit-dsh` package remains a compatibility wrapper; do not install both. Configure `OMP_SPEC_REGISTRY_URL` and `OMP_SPEC_REGISTRY_TOKEN` in the credential store, run `/spec-kit-bind owner/project`, and use `/spec-kit-doctor` when needed. The gate is a barrier, not a sandbox, and the server-side hash-checked `spec_patch` remains the authority.

To exercise the update against an isolated headless Linux Harness, run from the repository root:

```sh
docker build -f tests/dsh/Dockerfile -t omp-dsh-update-e2e .
docker run --rm -v "$PWD:/workspace:ro" omp-dsh-update-e2e
docker run --rm -v "$PWD:/workspace:ro" omp-dsh-update-e2e --invalid-candidate
docker run --rm -v "$PWD:/workspace:ro" omp-dsh-update-e2e --hmr
```

The integration plan and decisions are in [`docs/plans/dsh-integration.md`](docs/plans/dsh-integration.md).

## Two surfaces, one product

The plugin connects the host to the configured registry. The registry uses the kernel to read and validate the selected project’s specification corpus through nine core MCP tools.

The **hosted path** is the spec-registry service (`spec-registryd`): every specification is an orphan `spec-<slug>` branch in its project's own Git repository, with `.spec-kit.json` at the branch root and the corpus under `.specs/<slug>/`. Writes go through the service's MCP endpoint with registry-issued principals, grants and tokens: a token inherits its principal's role and project scopes, and revoking a principal revokes all of its tokens. YouTrack is an optional external connector, not part of the registry core and not a dependency. Consumers connect with a `.mcp.json` that carries the `Authorization` header only: the project is never a connection-wide header, it is selected per call from the workspace record described below. If `OMP_SPEC_REGISTRY_TOKEN` is missing or rejected, ask the registry owner to create or update your principal grant and issue a token (`POST /access/principals`, `POST /access/tokens`); agents and hosts never self-issue tokens. First start, grants and token administration: [registry-issued access](docs/registry-access.md).

Registry access requires the SQLite store and `node:sqlite`; the service fails closed when SQLite is unavailable and never falls back to JSONL. On Node 22, start the service with `--experimental-sqlite` if required by the runtime. Migrating or merging an `ACTIVE` specification additionally requires a Git remote that supports atomic push. Switching from JSONL to SQLite does not import the old JSONL ledger or tokens: transfer and verify published-version records and recreate registry credentials.

```mermaid
flowchart LR
  subgraph Project repository
    M[main: product code]
    S1[spec-teams-task-sync]
    S2[spec-blast-radius]
    W["spec-slug--topic<br/>unmerged work"]
    W -.->|spec_branch merge| S1
  end
  subgraph spec-registryd
    R[bare mirror] --> T[worktree per spec]
    T --> C[materialised corpus]
    C --> K[kernel graph]
  end
  S1 --> R
  S2 --> R
  K --> MCP[MCP tools]
  P[spec_patch] --> T
  T -->|bot commit + push| S1
```

A canonical spec branch contains only `.spec-kit.json` and `.specs/<slug>/**`; work branches (`spec-<slug>--<topic>`) are never indexed or projected and are merged directly by `spec_branch merge`. There is no shared default repository: an unbound project refuses spec operations with `REPO_BINDING_REQUIRED`.

### Project selection per session

A session's project comes from the repository it is actually in, never from a global variable, a request header or a value cached at install time. The one writable store is the user-level `omp-spec-kit/config.json` (Windows `%APPDATA%\omp-spec-kit\config.json`, macOS `~/Library/Application Support/...`, Linux `$XDG_CONFIG_HOME/...`). Its `repositories` object is keyed by the canonical Git origin:

```json
{ "repositories": { "github.com/owner/project": { "project": "owner/project" } } }
```

Write it with the installer. It requires an explicit project unless the workspace Git origin already has a binding; there is no implicit default:

```sh
node scripts/install-host.mjs --host claude --url http://127.0.0.1:8650/mcp --project owner/project
node scripts/install-host.mjs --host codex  --url http://127.0.0.1:8650/mcp --project owner/project
node scripts/install-host.mjs --host opencode --url http://127.0.0.1:8650/mcp --project owner/project
node scripts/install-host.mjs --host omp --project owner/project
```

For Codex, open `/hooks` in the Codex CLI after installation or an update. Review and trust the spec-kit `PreToolUse` hook, including when Codex marks it as modified. Codex skips untrusted or modified hooks, so it cannot attach the workspace's Git identity and the registry may select the caller's default project. Restart existing Codex sessions after changing hook trust, then check `provenance.project` in a `spec_catalog` response. See the [Codex hooks documentation](https://learn.chatgpt.com/docs/hooks#review-and-trust-hooks).

Installation and supported host migration flows can migrate a legacy `<workspace>/.omp-spec-kit/project.json` into this store; a conflicting existing binding is reported, not overwritten. Codex tool calls do not migrate or delete workspace files. Codex selects a project preference using the current Git identity, or sends the identity to the registry when no preference is configured. An explicit `project` argument on a call still wins for that call only. Two sessions in different repositories run concurrently on their own projects; moving one session to another workspace changes only its next calls — no restart, no reconnect. A project-scoped spec call without a usable Git origin is refused with `PROJECT_REQUIRED`, while ordinary bash/read/edit calls are untouched.

### Keeping the hosts current

A host that holds a copied plugin keeps answering with the version it was installed at, so an upgraded repository and a stale host look identical from the outside. Two commands close that gap:

```sh
npm run hosts:audit    # read-only, exits 1 on drift
npm run hosts:sync     # repairs through the installers, then audits again
```

The audit prints one row per host: the version it holds, the config file it reads, and whether that entry is usable — present, URL matching, no removed `X-Spec-Project` header, no literal bearer token where an environment reference belongs. It finishes with a real `initialize` against the registry, so a broken credential is reported before a session hits it. OMP is checked as a plugin link (its version follows the repository), Claude through its own plugin list, and Codex and OpenCode through the `.installed.json` stamp their installers write.

A running process keeps the environment it started with. When the token in the audit's environment differs from the persisted one, the report says so and names the restart — no installer can replace another process's environment.

The release version is written once and copied everywhere by:

```sh
npm run version:set 3.3.1   # package.json, both plugin manifests, the marketplace catalog, the code constant, the extension entry
npm run version:check       # runs inside npm run verify
```


## Self-hosted demo stack

The legacy demo setup in [`skills/spec-stack-setup/`](skills/spec-stack-setup/SKILL.md) provisions the optional YouTrack connector/app demo. It is outside the registry core and is not updated for registry-issued access in 4.1.0; for a registry-only deployment use `config/projects.example.json` and [registry-issued access](docs/registry-access.md).

```sh
node skills/spec-stack-setup/setup.mjs
```

The registry core itself starts with `spec-registryd`, its SQLite store and the reverse proxy from `deploy/docker-compose.yml`; YouTrack and its app are external optional components.

### YouTrack app

The YouTrack app (`spec-graph-app`) ships as a ZIP asset on each GitHub release. Always take the ZIP from the latest release; never install an older `spec-graph-app-*.zip` that is still lying around locally.

Install into your YouTrack via **Administration → Apps → Add app → Upload ZIP**, or headlessly:

```sh
# Latest app asset from the current release, then upload that exact file.
gh release download --pattern 'spec-graph-app-*.zip'
curl -X POST -H "Authorization: Bearer <admin-token>" \
  -F "file=@spec-graph-app-<app-version>.zip" \
  https://<youtrack>/api/admin/apps/import
```

After install, open **Administration → Integrations → Spec Service** (the app adds no item to the main left navigation and no setup link inside issues) - it walks through repository binding and produces the `.mcp.json` snippet to paste into your agent's MCP config. The YouTrack app is an external connector: obtain its registry credential from the owner administration API, not from an in-core YouTrack token route.

> **Upgrading from a pre-1.0.27 ZIP:** those packages declared `MAIN_MENU_ITEM`, so `Spec Service` appeared in the main left navigation. A current package declares no main-menu item. If the left navigation still shows it, reinstall the latest ZIP and confirm the app version on **Administration → Apps**; an old package is never silently accepted by `spec-stack-setup` (it fails with `app package is stale`).

## Available today

The kernel exposes nine task-oriented MCP tools: eight bounded read-only tools and one transactional patch tool. The hosted registry adds service-owned operations on top — `spec_registry`, `spec_drift`, `spec_claim`, `spec_release`, `spec_branch`, and `spec_repo` (register or bind a project's specs repository, unbind it, probe a credential, list bindings) — exposed over the same MCP endpoint.

A project must be registered in the registry before it can be read or written; the tool never serves an unregistered working tree as a substitute. Registration is one call, available to an owner principal: `spec_repo {"action":"register","project":"owner/project","repoUrl":"<git-url>","token":"<fine-grained-pat-with-contents-rw>"}`. It checks the project id against operator config and existing bindings — so an owned id cannot be taken over — seals the credential, queues the work and answers immediately; the repository clone runs in the background and reports its phase (`queued`, `probing`, `mirroring`, `materialising`, `active`, or `error` with the reason). Poll `spec_repo {"action":"status","project":"owner/project"}` for the phase, the elapsed time and the one next step; registration alone grants nobody access to the project — not even the registering login: an owner must grant the project to a principal before it can be read or written, and until then the project is known to the deployment but outside every scope. Repeating the same registration of the same repository and branch is a no-op, and a queued registration survives a service restart.

A project outside the caller's grant is a scope refusal, not evidence that it is unregistered: `PROJECT_NOT_ALLOWED` names only the caller's allowed projects and asks for a registry grant without requesting a repository token. `mcp_preflight` never treats that denial as readiness. For a known project it answers `setup.code: "PROJECT_SCOPE_REQUIRED"` with no action or command and `mutationReady: false`, and it does not open the project's corpus. Only an owner asking about a project absent from the registry and configuration gets `setup.code: "PROJECT_NOT_REGISTERED"` with the register action; a project the caller may use that is unbound gets the bind command.

For a personal or trusted single-team registry, `auth.projectAccess: "all"` makes every valid token see every configured or self-registered project without per-project grants. Token revocation, roles and owner-only administration still apply; see [docs/registry-access.md](docs/registry-access.md#single-team-deployment-projectaccess-all).

| Need | Tool | Variant |
|---|---|---|
| Catalog & Corpus | `spec_catalog` | `view: "types" | "specs" | "inventory" | "overview" | "status"` |
| Nodes & Search | `spec_entities` | `mode: "get" | "find"` |
| Graph & Traversal | `spec_graph` | `view: "edges" | "trace" | "board"` |
| Documents & Attachments | `spec_documents` | `action: "list" | "read" | "attachment"` |
| Validation & Policy | `spec_inspect` | `check: "scenariosByTags" | "orphans" | "anchor" | "requirementMetadata" | "requirementsPolicy" | "archivalProof" | "validation"` |
| Tasks | `spec_tasks` | filters: `spec`, `statuses`, `phase`, `requirement` |
| Markdown References | `spec_markdown` | headings & links inventory |
| Preflight | `mcp_preflight` | root provenance & admissions |
| Safe Authoring | `spec_patch` | `dryRun` preview or atomic apply with 13 typed intents |
| Branch lifecycle (hosted) | `spec_branch` | `action: "create" | "merge" | "delete"` |

The read tools share one bounded graph and return structured results with current-project provenance. `spec_patch` defaults to an in-memory preview; only `dryRun: false` can change a specification through hash-checked atomic transactions.

Specifications store scenarios in `<slug>-user-stories.feature` and `<slug>-use-cases.feature`. The parser validates their structure, references, and owner-approved BDD coverage when admitting tasks. `@spec-ready` marks an approved example in the specification.

## Typical use

Ask the agent to:

- list the specifications in this project;
- find a requirement by ID or text;
- show what covers or depends on a requirement;
- trace a requirement through related nodes;
- list parser, graph, or link diagnostics;
- preview or apply a reviewed specification change.

When the answer is in the graph, the agent should use these MCP tools instead of manually scanning `.specs`.

## Release history

- **v0.3.2 — shipped predecessor:** bounded, read-only graph queries.
- **v0.4.1 — shipped:** eight bounded reads plus proposal-first safe authoring; exactly 10 MCP tools.
- **v0.5.4 — shipped predecessor:** additive evidence and navigation surface with 27 direct MCP tools.
- **v0.6.0 — shipped:** single MCP server exposing all 49 tools with fail-closed OMP enforcement.
- **v0.7.0 — shipped:** hardened safe authoring with Windows selectors and execution-payload guard.
- **v0.8.1 — shipped:** consolidated 11-tool surface; superseded tools and release stages removed.
- **v0.10.2 — shipped:** unified validation inspection branch and single `spec_patch` authoring tool with atomic commit.
- **v1.0.0 — shipped:** stable 10-tool MCP surface with bounded reads, transactional authoring, release evidence, and commit-bound attestations.
- **v1.0.2 — shipped:** OMP internal URI guard containment regression fix and deterministic LF release distribution.

- **v1.1.0 — shipped:** direct specification reads, exact document receipts, and root-fingerprint binding.
- **v1.2.0 — shipped:** one-time first-write elicitation protection, read-selector symmetry, and real MCP release proof.
- **v1.4.0 — shipped (1.3.x line):** scenario-authoring design-review gate (`DESIGN_REVIEW_REQUIRED`/`DESIGN_REVIEW_INVALID`), host `tool_call` preflight block, and the `engineering-anti-bike` skill.
- **v2.4.0 — shipped:** merges the 1.3.x line into 2.x — design-review gate and anti-bike skill on the consolidated surface.
- **v2.5.0 — shipped:** onboarding moved off issues onto the app's own Spec Service page; YouTrack-app request signing; managed remote plugin mode.
- **v2.6.0 — tagged, superseded before publication:** Spec Board transitive hover lineage, fullscreen `defaultDimensions`, `spec-stack-setup` skill; the app ZIP build was not byte-reproducible across timezones.
- **v2.6.1 — shipped:** deterministic app ZIP across build timezones, plus all of v2.6.0's content.

The v2.6.1 release is shipped and publicly attested. See docs/validation/release-status-v2.6.1.json for the complete release proof.

## Safety and boundaries

The MCP server reads the active OMP or Claude Code project. It does not use editor LSP as a substitute for the agent-facing MCP API.

Direct untrusted writes to `.specs` are not an alternative API. Use `spec_patch` to preview and apply changes through hash-checked transactions.

The canonical corpus lives on orphan `spec-<slug>` branches of the project repository and is served by the spec registry over MCP; this repository's `main` carries no `.specs/` (see `scripts/check-no-root-specs.mjs`). Code gates run against the frozen fixture under `tests/fixtures/kernel/authoring-real-corpus`; the live corpus is checked through the service with `npm run check:corpus:remote`.

## Project documentation

- [`SECURITY.md`](SECURITY.md) — security and disclosure policy
- [`CONTRIBUTING.md`](CONTRIBUTING.md) — contribution workflow
- [`CHANGELOG.md`](CHANGELOG.md) — release history
- [`ROADMAP.md`](ROADMAP.md) — user-visible delivery sequence
- `docs/validation/release-status-v2.8.1.json` — latest shipped release status and verification record

License: MIT.
