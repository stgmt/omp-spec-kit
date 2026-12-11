# omp-spec-kit

`omp-spec-kit` gives Oh My Pi (OMP) and Claude Code a bounded view of a repository's specifications: what exists, how requirements connect, and where the graph reports problems. A separate DeepSeek Harness bundle exposes the same nine MCP tools, gate, and guidance skills through DSH's own seams.

## Install

One plugin payload (`plugins/omp-spec-kit`) serves both hosts through a single catalog, `.claude-plugin/marketplace.json`. OMP reads it as a fallback; Claude Code reads it directly.

### Oh My Pi (OMP)

Install once for the user; each session identifies its own Git repository:

```text
omp update
omp plugin marketplace add stgmt/omp-spec-kit
omp plugin install omp-spec-kit@omp-spec-kit --scope user
```

After installing or updating, restart OMP in the target project. A fresh session loads the plugin and connects to the configured MCP registry.

Update an existing user installation with:

```text
omp plugin upgrade omp-spec-kit@omp-spec-kit --scope user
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

```sh
npm run build (or npm run build:dsh)
npm pack plugins/omp-spec-kit
dsh plugin --profile <name> add /absolute/path/omp-spec-kit-<version>.tgz
```

In the Desktop app, use **Plugins → Add plugin** with the absolute tarball path; the `desktop` profile is owned by Electron and is not installed through the CLI. The old `omp-spec-kit-dsh` package remains only as a compatibility wrapper for existing profiles; do not install both. Configure `OMP_SPEC_REGISTRY_URL` and `OMP_SPEC_REGISTRY_TOKEN` in the credential store (or the host environment), run `/spec-kit-bind owner/project` in the workspace, and use `/spec-kit-doctor` when tools or credentials are missing. Bindings live in `~/.agents/omp-spec-kit/projects.json`; the repository receives no binding file. The gate is a barrier, not a sandbox, and the server-side hash-checked `spec_patch` remains the authority.

The integration plan and decisions are in [`docs/plans/dsh-integration.md`](docs/plans/dsh-integration.md).

## Two surfaces, one product

The plugin connects the host to the configured registry. The registry uses the kernel to read and validate the selected project’s specification corpus through nine core MCP tools.

The **hosted path** is the spec-registry service (`spec-registryd`): every specification is an orphan `spec-<slug>` branch in its project's own Git repository, with `.spec-kit.json` at the branch root and the corpus under `.specs/<slug>/`. Writes go through the service's MCP endpoint with YouTrack-verified identity, roles, and project scopes. Consumers connect through user-level MCP settings with an `Authorization` header only: the project is never a connection-wide header, but is resolved per call from the Git repository as described below.

Migrating or merging an `ACTIVE` specification requires a durable SQLite ledger and a Git remote that supports atomic push. If the service uses its JSONL store, these operations return `PUBLICATION_LEDGER_UNAVAILABLE`; ordinary reads and other supported JSONL operations remain available. On Node 22, start the service with `--experimental-sqlite` if required by the runtime, and verify that it opened the intended SQLite ledger. Enabling SQLite does not import an existing JSONL ledger: transfer and verify published-version records before switching stores.

At startup, an existing `registry.db` selects SQLite and an existing `registry.db.json` selects JSONL; an inaccessible or damaged store is reported instead of opening an empty alternative. If both exist, startup stops with `STORE_DRIVER_AMBIGUOUS`: inspect both stores, then explicitly set `SPEC_REGISTRY_STORE_DRIVER=sqlite` or `SPEC_REGISTRY_STORE_DRIVER=jsonl` to choose the intended backend. Neither file is deleted or merged. A new store uses SQLite when `node:sqlite` is available, otherwise JSONL.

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

A session discovers its repository from Git metadata, including when it runs in a Git worktree. The host obtains the repository's Git origin and sends it to the registry as `gitRepository` on MCP calls. The server selects the project only when that address matches exactly one active binding that the caller is allowed to use; zero or multiple matches are refused rather than guessed. An explicit `project` argument selects a project for exceptional calls.

Automatic selection requires the spec-kit plugin or guard to be installed and enabled for the agent. A bare MCP connection does not send Git context and can fall back to the caller's default project.

Project selection requires no file or manual mapping in the repository. Settings are kept outside repositories in one machine-wide configuration in the OS user configuration directory. Existing registered projects and bindings continue to be used; automatic selection does not require binding them again or issuing a new token.

Install a host without a project argument:

```sh
node scripts/install-host.mjs --host claude --url http://127.0.0.1:8650/mcp
node scripts/install-host.mjs --host codex  --url http://127.0.0.1:8650/mcp
node scripts/install-host.mjs --host opencode --url http://127.0.0.1:8650/mcp
node scripts/install-host.mjs --host omp      --url http://127.0.0.1:8650/mcp
```

For Codex, open `/hooks` in the Codex CLI after installation or an update. Review and trust the spec-kit `PreToolUse` hook, including when Codex marks it as modified. Codex skips untrusted or modified hooks, so it cannot attach the workspace's Git identity and the registry may select the caller's default project. Restart existing Codex sessions after changing hook trust, then check `provenance.project` in a `spec_catalog` response. See the [Codex hooks documentation](https://learn.chatgpt.com/docs/hooks#review-and-trust-hooks).

Sessions in different repositories select independently. When origin is missing or cannot identify a unique permitted active binding, specify `project` explicitly where appropriate or resolve the registry binding; ordinary bash/read/edit calls are unaffected.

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

A complete working contour — YouTrack (identity + app host), `spec-git` (per-project spec branches served as a local fixture), and `spec-registryd` — ships in [`skills/spec-stack-setup/`](skills/spec-stack-setup/SKILL.md) and comes up with one command:

```sh
node skills/spec-stack-setup/setup.mjs
```

It brings the Docker Compose stack up, completes the YouTrack wizard, wires the service token and registry config, installs the YouTrack app, seeds template specifications through real MCP calls, and prints a ready Spec Board dashboard link (`http://127.0.0.1:8089/dashboard?id=…`, login `admin` / `SpecDemo!2026`). Idempotent — re-running converges.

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

After install, open **Administration → Integrations → Spec Service** (the app adds no item to the main left navigation and no setup link inside issues) - it walks through repository binding and produces the `.mcp.json` snippet (minted YouTrack token included) to paste into your agent's MCP config. The Spec Board dashboard widget renders the committed specification graph projected into YouTrack issues; the issue view keeps only the read-only Spec Panel.

> **Upgrading from a pre-1.0.27 ZIP:** those packages declared `MAIN_MENU_ITEM`, so `Spec Service` appeared in the main left navigation. A current package declares no main-menu item. If the left navigation still shows it, reinstall the latest ZIP and confirm the app version on **Administration → Apps**; an old package is never silently accepted by `spec-stack-setup` (it fails with `app package is stale`).

## Available today

The kernel exposes nine task-oriented MCP tools: eight bounded read-only tools and one transactional patch tool. The hosted registry adds service-owned operations on top — `spec_registry`, `spec_drift`, `spec_claim`, `spec_release`, `spec_branch`, and `spec_repo` (register or bind a project's specs repository, unbind it, probe a credential, list bindings) — exposed over the same MCP endpoint.

A project must be registered in the registry before it can be read or written; the tool never serves an unregistered working tree as a substitute. Registration is one call, available to an owner verified by the operator's YouTrack: `spec_repo {"action":"register","project":"owner/project","repoUrl":"<git-url>","token":"<fine-grained-pat-with-contents-rw>"}`. It checks the project id against tenants, operator config and existing bindings — so an owned id cannot be taken over — seals the credential, queues the work and answers immediately; the repository clone runs in the background and reports its phase (`queued`, `probing`, `mirroring`, `materialising`, `active`, or `error` with the reason). Poll `spec_repo {"action":"status","project":"owner/project"}` for the phase, the elapsed time and the one next step; the registering login's scope widens as soon as the registration is queued, and nobody else sees the project until the operator adds it to a tenant. Repeating the same registration of the same repository and branch is a no-op, and a queued registration survives a service restart.

An unregistered project never leaves the caller guessing: any refusal names the project, the projects the caller may use, and one `nextAction` that is that exact register call, and `mcp_preflight` answers for it too — `setup.code: "PROJECT_NOT_REGISTERED"`, `credential.repository: "not-bound"`, and the same command as the repair. A project that is configured but unbound gets the bind command instead.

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

For local stdio, a recognized legacy root `Status` or `Version` spelling must be explicitly confirmed by the local owner. From the project root, run `node <installed-plugin>/dist/mcp/review-owner.js --spec <slug> --normalize-metadata` in an interactive terminal. Inspect the displayed old and new fields, README hashes and all target content; for `ACTIVE`, accept every target before confirming `REVIEW`. The command preserves the version value, writes the normalized metadata and review together, and checks the snapshot again before writing. Commit the reviewed content and README, add that immutable commit SHA under the spec slug in `OMP_SPEC_KIT_APPROVED_COVERAGE_REFS` without replacing other entries, then restart stdio MCP. The local boundary is the OS account and configured Git ref; agents sharing either cannot be distinguished from the owner.

For the first or a subsequent local BDD coverage approval, the owner runs `node <installed-plugin>/dist/mcp/review-bdd-owner.js --spec <slug> --map <coverage.json>` in an interactive terminal from the project root containing `.specs`. Review the displayed requirements, criteria, Gherkin examples and calculated map before confirming the displayed phrase. The command checks the snapshot again and changes only `ACCEPTANCE_CRITERIA.md`. Commit the reviewed material and criteria, configure the exact commit SHA as above, and restart stdio MCP. BDD approval and semantic review are separate decisions; the same OS-account limitation applies to both. The Windows PTY regression test requires Python and the test-only `pywinpty` package; the plugin runtime does not.

File transactions refuse linked or otherwise unsafe paths. They assume that another process using the same OS account does not replace an already checked parent directory with a junction while a transaction is running.

Hosted writes prepare a pinned Git snapshot in a private checkout, preserving unrelated repository entries without checking them out. The checkout refuses links, submodules, filters or encodings it cannot safely reproduce within the materialized scope, more than 2,000 materialized files, files over 32 MiB, or more than 128 MiB total; archiving includes the specification's assets in those limits. A confirmed clean private checkout is removed; an interrupted or unexpected one is retained for reconciliation.

For a legacy migration, prepare the exact `migrateSpec` JSON and run `node <installed-plugin>/dist/mcp/review-migration-owner.js --spec <slug> --proposal <file>` interactively. The owner reviews the target and mapping before the command creates a separate review commit; configure its immutable SHA as above and retry the exact proposal against the unchanged source snapshot.

Hosted migration recovery and branch merge return retryable `PRESERVATION_STORE_UNAVAILABLE` when the preservation receipt cannot be read. Migration recovery returns retryable `PRESERVATION_CONFIRM_UNAVAILABLE` when that receipt cannot be confirmed against Git or storage. Restore access and retry the same request; a preview does not reserve or confirm a receipt.

After `cancelTransfer`, `checkoutRestored` is true only when the managed checkout is at the recorded base revision. When it remains at an older revision, the response keeps it intact, reports `checkoutHead` and `expectedBase`, and directs the owner to reconcile that checkout; canonical documents remain available through MCP.

The unreleased prototype's authority records and locks remain on disk but are not treated as authority; re-establish preservation proof through the supported migration flow if such trial data was used. Stop all prototype processes before starting the new version against the same store. The released JSONL ledger and specification files are unchanged.

The JSONL authority uses [fs-native-extensions 1.5.5](https://github.com/holepunchto/fs-native-extensions) (Apache-2.0) for OS locks held on open file descriptors. Windows and Linux process-crash probes verify that a live holder retains exclusive access and a killed holder releases it; the permanent per-scope lock inode is never removed. The published package includes native prebuilds and works with `npm ci --ignore-scripts`; authority operations fail closed if a compatible binary or OS lock is unavailable. A heartbeat or modification-time timeout cannot prove that a paused holder has stopped and, without fencing, could let two writers proceed.

The canonical corpus lives on orphan `spec-<slug>` branches of the project repository and is served by the spec registry over MCP; this repository's `main` carries no `.specs/` (see `scripts/check-no-root-specs.mjs`). Code gates run against the frozen fixture under `tests/fixtures/kernel/authoring-real-corpus`; the live corpus is checked through the service with `npm run check:corpus:remote`.

## Project documentation

- [`SECURITY.md`](SECURITY.md) — security and disclosure policy
- [`CONTRIBUTING.md`](CONTRIBUTING.md) — contribution workflow
- [`CHANGELOG.md`](CHANGELOG.md) — release history
- [`ROADMAP.md`](ROADMAP.md) — user-visible delivery sequence
- `docs/validation/release-status-v2.8.1.json` — latest shipped release status and verification record

License: MIT.