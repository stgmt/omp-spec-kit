# Changelog

All notable changes to `omp-spec-kit`. Claims are limited to recorded evidence.

## 3.8.3 — 2026-12-02
### Fixed
- **The setup warning now names the project the origin remote implies before prescribing a registry bind.** A workspace without `.omp-spec-kit/project.json` was told to run `spec_repo {"action":"bind"}` with a fine-grained PAT even when the project was already registered and bound. The advice now derives `owner/project` from `git remote get-url origin` (https/ssh/scp only) and sends the caller to `spec_repo {"action":"bindings"}` first; a bind call is prescribed only when the project is absent there. The `PROJECT_REQUIRED` refusal carries the same advice.


## 3.8.2 — 2026-11-27
### Fixed
- **The live delivery contour now seeds and reconciles a canonical Gherkin pair for every bound project.** The beta and gamma seeds had no `<slug>-user-stories.feature` / `<slug>-use-cases.feature`, so their layouts were `incomplete` and the service projection refused the whole board with `board projection must be complete and unpaged`. The seeder now reconciles existing branches instead of declaring them `UP_TO_DATE`, so warm local stacks get the pair too. No projection semantics changed.

## 3.8.1 — 2026-11-27
### Fixed
- **The live delivery gate now reports why projection sync failed instead of an opaque assertion.** A 404 on the tracker resets the service's cached project id and the next sync re-resolves it, but the delivery step made a single call and asserted on `outcome`. It now retries that documented transient once and, if the outcome still never converges, fails with the server's error record. `projectionOutcome` is the one owner of the acceptable outcomes, covered by `tests/projection-sync-outcome.test.mjs`.

## 3.8.0 — 2026-11-26
### Fixed
- **NFR acceptance criteria now have a real identity.** `AC-<n>.<m>` still attaches to `FR-<n>`; `AC-NFR-<CATEGORY>-<n>.<m>` attaches to `NFR-<CATEGORY>-<n>`. One parser and one allocator in `src/kernel/identity.js` replace the magic `AC-9000.<hash>` id: `addAcceptanceCriterion` now takes the first free suffix from the corpus. An NFR-only specification can clear the criteria rung, and the readiness fix step points at the NFR it actually has.
- **Cross-spec scenario traces are explicit.** `@featureN` and `@AC-N.M` remain local; `@ref:<spec-slug>:<FR-N|NFR-CATEGORY-N|AC-N.M>` creates a qualified `TESTED_BY`. A bare trace tag whose target lives only in another specification is now a blocking error with a fix hint. Historical prose and task references stay warnings, so upgrading does not invalidate existing task documents.
- **The spec-authoring contract no longer asks for a fake mutation.** The removed `designReview.selfTestCheck` required an attestation that a mutation failed while nothing was executed; owner-approved BDD coverage and the migration owner review remain the real gates. The reasoning is recorded in `docs/plans/instructions-gherkin-cutover.md`.
- **Claude host repair actually forwards the project scope.** `--project` reaches `install-host.mjs` both from an explicit argument and from the workspace record; the registry-target argv is built in one shared module used by host repair and demo-stack guards.

## 3.7.1 — 2026-11-25
### Fixed
- **Specs live only in each project's own repository — now stated once and enforced.** The canonical rule is in `spec-registry-service/README.md`, backed by R-1/R-4 and `docs/decisions/spec-per-branch-2026-10-31.md`. Retired dedicated-store wording across the corpus is rewritten or explicitly marked historical; `MCP_SERVER_INSTRUCTIONS` carries the same rule so every agent context receives it. `scripts/check-corpus-via-mcp.mjs` checks the canonical rule and scans all 20 specs / 296 documents for unmarked retired-store wording through MCP; the pure rule lives in `scripts/lib/storage-rule.mjs` with mutation coverage in `tests/corpus-storage-rule.test.mjs`. The live gate's stale 10-spec/144-document constants were refreshed to 20/296.

## 3.7.0 — 2026-11-15
### Added
- **A specification readiness gate decides what the corpus may contain.** `specReadiness(graph, spec)` (`src/kernel/readiness.js`) is a pure function over the graph: it reports the level reached — L0 scaffold, L1 requirements, L2 criteria and design — and the blockers that keep the specification from the next one. The ladder stops at L2 because that is where the corpus itself can prove a rung: execution evidence arrives through the evidence pipeline, not through a document, so it is reported as the task count rather than as a rung that can never be reached. It is exposed as `spec_inspect {"check":"readiness","spec":…}` and reported in every `spec_patch` preview as `data.readiness`, so the preview and the write answer with the same blockers. Task creation is admitted only on a specification at L2 or above and only when the task names a requirement that exists in that specification: the refusal is `SPEC_NOT_READY` (or `TASK_NOT_TRACEABLE` when only the link is missing) with the blockers in level order and a `fix` list of ready-to-call `spec_patch` intents whose first step adds the first functional requirement. A raw document operation that introduces a task heading in `TASKS.md` is refused with `TASK_DOCUMENT_BYPASS` (annotating an existing definition stays writable); `addBacklogTask` and `registerIncidentBacklog` are refused with `BACKLOG_FORBIDDEN`; a newly added scenario that carries neither `@featureN` nor `@AC-N.M` is refused with `SCENARIO_NOT_TRACEABLE` and both accepted tag shapes. The rule text and the refusal catalogue are one constant rendered into the `spec_patch`/`spec_inspect` descriptions and the MCP server instructions, the compiler is the only admission point (so stdio and the hosted service answer identically), and every refusal is written to the durable access log with the slug, code, level and blocker ids. `tests/readiness-gate.test.mjs` — 25 cases including a real stdio-versus-dispatch parity comparison; `tests/readiness-drift.test.mjs` fails when a source carries a hand-written copy of the rule or a refusal message.

### Changed
- **A release cut from `main` no longer loses the 3.4–3.6 line.** `v3.4.0`, `v3.5.0`, `v3.5.1` and `v3.6.0`–`v3.6.3` were tagged from `release/teams-spec-integration-20261112`, which carries eleven commits `main` does not; this release is cut on top of that line, so the readiness gate ships with the tracker and preflight fixes instead of replacing them.

## 3.6.3 — 2026-11-15

### Added

- **`mcp_preflight` reports live tracker state.** It used to return the boot snapshot, so a field removed after start still read `TRACKER_READY`. The read is a few GETs on a diagnostic call, which is the right price for a status that cannot lie.
- **Turning the repair off no longer blinds the status.** `SPEC_REGISTRY_TRACKER_PROVISION=0` now skips only the writes; `mcp_preflight` still reads the schema, so an installation that prepares the tracker itself still sees what is missing.
- **One owner for the tracker contract.** The enum values are no longer added by two implementations: `src/adapters/youtrack-schema.js` owns the fields, their bundles and the values, and `scripts/spec-graph-sync.mjs --provision` calls it instead of carrying a copy.
- **Enum values go into the bundle the project field is attached to.** A hand-provisioned tracker often has the field attached to a bundle with another name; the repair now tops up that bundle (read from the project field) instead of creating a second one beside it. A field attached without a bundle is reported as `TRACKER_FIELD_CONFLICT` and left alone.
- **The projection waits for the schema instead of racing it.** `createProjection` takes a `readyGate` and awaits it before the first pass, so a bare tracker produces one `SYNCED` line instead of `PARTIAL` followed by a catch-up run.
- **Link types are provisioned with the fields, from one contract.** A tracker without the seven directed spec link types fails the projection with `cannot materialize link implements|…` — the field repair alone did not cover it. `src/adapters/youtrack-links.js` is now the single owner of the link contract; the service repair provisions them at boot (idempotent, relabels drifted labels in place, refuses an undirected or legacy-inverse type as `TRACKER_FIELD_CONFLICT` and writes nothing), and `scripts/spec-graph-sync.mjs` imports the same module instead of carrying a copy.
- **A refused link type no longer aborts the field repair.** Both halves are reported together: the operator sees the link conflict and still gets the fields.
- **`refresh-cucumber-fixture.mjs` is idempotent.** Re-running it on an unchanged capture rewrites identical rows and used to fail with "README evidence table did not match" as a false alarm; it now only fails when the table shape is unknown.
- **The tracker schema is part of the integration, and the service guarantees it at boot.** Card creation needs `SpecId`, `ContentHash`, `Evidence` (text) and `SpecKind`, `Type` (single enums with their bundles) attached to the tracker project; without them every create failed `incompatible-issue-custom-field-name-<Field>`, the board marker was never published and the widget stayed empty with no reason. `src/service/tracker-provision.js` now checks and repairs that schema before the first projection: idempotent, never deletes, never retypes an existing field (a type mismatch is reported as `TRACKER_FIELD_CONFLICT`), never touches workflows or other projects. `mcp_preflight` reports `tracker.code` with the created/attached/missing lists, and `SPEC_REGISTRY_TRACKER_PROVISION=0` turns the repair off for installations that provision the tracker themselves.
- **The catalog keeps every field's meaning.** 3.5.0 moved field schemas out of the `oneOf` branches to shrink the catalog, which left fields the root did not declare as `{}` — enums, nullability and array item types were lost from the model-facing schema. The root now declares the real schema for every field, and only a name that genuinely means something different per branch keeps a per-branch schema; the catalog is 24 158 bytes instead of 29 129 while carrying the same information.
- **A registry on this machine can hand an agent its token through `POST /local/token`.** The route answers 403 to any caller that is not loopback (the Docker gateway address is allowed so a host process can reach a container), 409 unless `SPEC_REGISTRY_LOCAL_BOOTSTRAP_LOGIN` names the operator login, and otherwise mints an agent token through the same onboarding path as a user request — nothing is logged and no credential value is returned. It exists so an app on the same machine can offer one button instead of asking a user to paste a token.
- **`spec_patch` accepts `replace_spec_status`.** A specification's `Status` line is rewritten in place for operations that only flip the lifecycle state, instead of round-tripping the whole document.
- **Registration is asynchronous and reports progress (`spec_repo {"action":"status"}`).** The register call no longer waits on the repository clone: it validates the request, seals the credential, writes a `pending` registration row and answers with `pending: true`, the current phase and a `nextAction` that is the status call. A background job performs the work and writes the phase into the row — `queued` → `probing` → `mirroring` → `materialising` → `active`, or `error` with the reason — so `spec_repo {"action":"status","project":…}` reports `phase`, `message`, `startedAt`, `elapsedMs` and `phaseElapsedMs`. One job per project is enforced in process, the row is the durable marker, and a registration queued before a restart is resumed at boot from the sealed credential; a queued row whose credential cannot be recovered is marked `error` instead of staying pending with nothing behind it. A failed run leaves `credential.repair` and `nextAction` pointing at the register call.
- **Self-service project registration (`spec_repo {"action":"register"}`).** An owner verified by the operator's YouTrack creates a project the deployment does not know and binds it to its specs repository. The credential must read the repository before the binding is created; the project id must belong to no tenant, no operator config entry and no existing binding, so an owned id cannot be taken over; the registration widens exactly one scope — the registering login's own (`MountManager.registeredProjectsBy`, unioned at the auth boundary) — and makes the project configured, so its first specification needs no operator edit. Repeating the same registration of the same repository and branch reports `unchanged` without touching the remote. External-IdP callers are refused with `FORBIDDEN_IDP`; writers with `FORBIDDEN_ROLE`.
- **Every project refusal names the way out.** `PROJECT_NOT_ALLOWED`, `PROJECT_REQUIRED` and `PROJECT_SELECTION_REQUIRED` carry the caller's allowed projects, `causeCode: "PROJECT_NOT_REGISTERED"` where that is the cause, and one `nextAction` — the literal register call. A caller with no project at all is told that no deployment project belongs to a tenant its groups match.
- **`mcp_preflight` is the doctor for an unknown project.** For an owner it answers outside the scope gate: `setup.code` is `PROJECT_NOT_REGISTERED` with the register call as the action and as the credential repair, or `REPO_BINDING_REQUIRED` with the bind call for a project that is known but unbound. `credential.repository` reports `not-bound`, `rejected` or `verified`, and `registration.status` reports `not-registered`, `registered-without-active-binding`, `self-registered` or `operator-configured`. No credential value is ever returned.
- **`spec_repo register` is one variant more on the same tool**, so the published tool surface stays at ten tools.
### Changed

- **A board marker that outgrows one YouTrack description is gzipped, and excerpts are trimmed only as a fallback.** The committed marker for the 17-spec corpus reached 618 404 characters against YouTrack's 500 000-character safe limit, so the projection stopped right after the response cap was raised. `#buildMarker` now tries, in order: inline snapshot, gzip+base64 (`snapshotGz`), inline with excerpts capped at 120 → 60 → 0, compressed without excerpts — re-signing every candidate — and only throws `MARKER_TOO_LARGE` when none fits. The three widgets (`spec-board`, `spec-panel`, `spec-app` dashboard) decode `snapshotGz` with `DecompressionStream('gzip')`; the YouTrack app is bumped to `1.0.50`, and `PROJECTION_VERSION` 9 forces one re-projection on upgrade. Empty `excerpt`/`taskStatus` are omitted instead of stored as `null` (~35 000 characters the widgets read identically). Live after deploy: root marker 199 993 chars via gzip (was 618 404), `stgmt/omp-spec-kit` 172 382 (was 499 946), `stgmt/tokenplan` stays inline at 77 712; all signatures verified, full 200-character excerpts restored, `projection: SYNCED`.
- **The kernel response cap is 8 MiB, not 1 MiB.** The tracker projection reads a complete board per project; for `stgmt/omp-spec-kit` (17 specs, 937 board nodes, 1 106 edges) the serialized board is 1 075 608 bytes — just over the old 1 048 576-byte cap — so the operator stack could not publish its board at all (`complete board projection exceeds the response budget`). The frozen kernel spec snapshot records 1 MiB as the hard maximum, so this is a contract change for the kernel spec line: the constant lives in `src/kernel/limits.js` with the deviation and the reason, and the next kernel spec minor bump must carry it. 8 MiB keeps ~7.6× headroom over the measured board and stays inside the NFR-MEM-1 memory budget.
- **The reconcile cycle pays for a fetch only when the remote moved.** FR-10 runs the cheap gate first: one `GET /repos/{owner}/{repo}/git/matching-refs/heads/spec-` against the GitHub refs API on a keep-alive socket, compared with the mirror's `refs/remotes/origin/spec-*` tips; equal tips skip the fetch, the `.spec-kit.json` read and the drift walk. An unavailable probe (not GitHub, no credential, API error) falls back to the ordinary path — it is never read as "unchanged". Every branch's `.spec-kit.json` is now read in one `git cat-file --batch` instead of one `git show` per branch, and the sync interval default is five minutes (`SPEC_REGISTRY_SYNC_MS`, `0` disables the timer). The mirror side lists `refs/remotes/origin` and filters `spec-` in code: a literal `for-each-ref` pattern stops at a slash boundary, so `refs/remotes/origin/spec-` matches nothing and a gate built on it never skips.
- **Reads fetch lazily; writes still fetch.** A mirror younger than `SPEC_REGISTRY_FETCH_TTL_MS` (default 15 s) serves reads without touching the network, so a burst of reads is not a burst of `git fetch` children. Writes, the sync cycle and the drift report always fetch.
- **A push webhook triggers the reconcile (`POST /webhook/github`).** HMAC-SHA256 over the raw body (`SPEC_REGISTRY_WEBHOOK_SECRET`), matched to the bound repository: a `refs/heads/spec-*` push marks the project stale and reconciles immediately. The route answers 503 when no secret is configured, 401 on a bad signature, and 202 for a push it ignores.
- **The container healthcheck runs every 30 s, not every 10 s.** Each check starts a fresh Node process: measured ~1.4 CPU-seconds on the service image, so the 10 s cadence burned ~14 % of a core on a service that was otherwise idle. 30 s keeps liveness detection while paying a third of that.
- **Verification.** `tests/unit/service/sync-gate.test.mjs` — 13 assertions: a quiet cycle skips discovery and corpus work while a moved tip takes the ordinary path, an unavailable probe is never "unchanged", `git cat-file --batch` parsing (binary bytes, missing revisions), the webhook (signed 202, unsigned 401, non-spec ref and foreign repository ignored, 503 without a secret), and a mirror listing against a real bare repository proving a literal `for-each-ref` pattern stops at a slash. `mounts`, `spec-discovery`, `spec-branches`, `spec-checkouts`, `project-root-attachment`, `http-projection`, `stack-projection`, `repos-projection`, `git-auth` and `sync-cadence` stay green (35 in the gate set, 76 in the wider run).

### Verification

`tests/project-registration.test.mjs` — 19 assertions: the three refusal shapes, the registration gate in order (external IdP, writer, malformed id, another principal's registration, operator-configured project, tenant-claimed project, already-bound project), idempotent re-registration with no remote call, a real registration against a local bare repository (registration row, sealed credential, audit entry), dispatch pass-through for the owner and refusal for every other action, preflight for an owner versus a writer, and the auth-boundary scope union for the registering login only. Plus `tests/service/worktree-routing.test.mjs` and `tests/service/integration.test.mjs` green, and `node scripts/check-spec-port.mjs` reporting `tools=10`.

Live, on the operator stack rebuilt from this source (2026-11-08): an unregistered project answered `PROJECT_NOT_ALLOWED` with `candidates`, `causeCode: PROJECT_NOT_REGISTERED` and the register `nextAction`; `mcp_preflight` answered `PROJECT_NOT_REGISTERED` with `credential.repository: "not-bound"`; the register call bound a real private repository and logged `project-register … (registered by admin)`; a repeat answered `unchanged` in 0.05 s; the project then appeared in the caller's scopes and `spec_catalog` served it; registering an already-configured project answered `PROJECT_ALREADY_CONFIGURED`; registering a repository the credential cannot read answered `REPO_PROBE_FAILED`; and on a throwaway project the first `createSpec` ran straight after registration (one `ELICITATION_REQUIRED` stop, then applied, 15 documents, branch `spec-smoke-bootstrap` created on GitHub).

### Fixed

- **A registered project keeps a corpus.** Materialisation happened only at bind time, so a corpus that went missing under a running service (a removed volume, the root deleted, a project that boot never touched because it is not in the operator config) answered `ADAPTER_READ_ERROR` until the next restart — and a re-registration could not repair it either, because `MountManager.projectRoot` trusted its in-memory signature without checking that the root still existed. Three changes: `projectRoot` verifies the corpus directory before trusting the cached signature (both the fast path and the post-lock recheck); `MountManager.ensureProjectCorpus` rebuilds a missing corpus on the read path, one `stat` when everything is in place; `unbind` forgets the project's root and service cache, so a later registration of the same id cannot reuse a root that belonged to another repository. `boot` now walks every configured project, not only the operator's list.

### Notes

- A first registration clones the repository into the service, so a ~900 MB repository makes that single call take minutes; every later call is immediate. Requests that outlive a client timeout still finish server-side.
- The three files dirty in the worktree before this change (`.githooks/pre-commit`, `scripts/install-opencode-guard.mjs`, `tests/unit/service/opencode-loader.test.mjs`) are not part of it.


## 3.3.0 — 2026-11-02

### Added

- **`npm run hosts:audit` and `npm run hosts:sync`.** One command reports every agent host on the machine — OMP, Claude Code, Codex and OpenCode — with the version it actually holds, the config file it reads, and the state of both: entry present, URL matching, no removed `X-Spec-Project` header, no literal bearer token, installed copy at the current version and unedited since it was written. `hosts:sync` repairs through the installers and re-audits; the audit alone is read-only and exits non-zero on drift, so it fits a pre-release check. The registry is probed with a real `initialize`, and a token that no longer matches the persisted one is reported as "restart the host" instead of "broken".
- **`npm run version:set <x.y.z>` and `npm run version:check`.** The version is written from one argument into all seven places that must carry it literally and checked as part of `npm run verify`, so a half-finished bump fails the build. `scripts/build-plugin.mjs` and `scripts/verify-marketplace.mjs` now import the constant instead of keeping copies of it, and `expectedManagerToolCount` answers for the current version from `TOOL_CONTRACTS`.
- **Install stamps.** The OpenCode and Codex installers write `.installed.json` (`version`, `digest`, `source`, `installedAt`) into the copy they own, so "is this copy stale" is a comparison of two files rather than a guess. A copy whose bytes changed under an unchanged version reports `edited`.

### Fixed

- **The Codex installer no longer replaces a working token with a dead one.** It ran `setx OMP_SPEC_REGISTRY_TOKEN <token from the caller's environment>` unconditionally, so a repair started from a shell that predated a rotation wrote the stale value into the user environment and broke every host at once. It now persists only a missing variable and says so when a different value already exists; `--overwrite-env` is the deliberate rotation path.
- **Codex could keep a copy from an older release.** Nothing compared the installed copy to the repository, so `~/.codex/spec-kit-guard` stayed on 3.1.0 while every other host moved on. `hosts:audit` reports it and `hosts:sync` reinstalls.

### Verification

`tests/host-delivery.test.mjs` (entry audit for literal tokens, the removed header and env references; Codex TOML; stamp states current/stale/edited/unstamped; version drift and one-argument rewrite). Live: `npm run hosts:audit` on this machine reports all four hosts `ok` at 3.3.0 with the registry accepting the token, after `hosts:sync` moved Codex and OpenCode from 3.1.0/3.2.1.

## 3.2.1 — 2026-11-02

### Fixed

- **The 3.2.0 marker migration now actually runs.** 3.2.0 told operators to "run one sync to republish" the board as `BoardSnapshotV2`, but both skip gates (`YouTrackProjectionService.sync` and the service loop's `cheapCheck` / freshness check) compared only fingerprint, hashes, projection version and parity. A pointer committed as `BoardSnapshotV1` therefore matched every field and stayed `SKIPPED` forever, while the shipped widgets reject that schema — an upgraded install showed "committed SPEC snapshot is incomplete" with no way out short of deleting the marker. Both gates now require the current `MARKER_SCHEMA_VERSION`, so the first projection run after an upgrade republishes once and the next run converges. `tests/spec-graph-sync/projection-migration.test.js` proves the older-schema marker republishes and never loops.
- **`install-host.mjs --host omp` writes what OMP reads.** It printed a `PluginManager.link` hint and nothing else, so a documented OMP install had no working MCP door: OMP expands `${VAR}` only in its native config, and a portable plugin's `.mcp.json` keeps header values literal. The installer now merges `omp-spec-kit` into `<PI_CONFIG_DIR|~/.omp>/agent/mcp.json` (`type: http`, the endpoint, `Authorization: Bearer ${OMP_SPEC_REGISTRY_TOKEN}`), preserving the servers already there and never writing a secret or the removed `X-Spec-Project` header. `--host omp` now requires `--url`, and `--config` targets another file.
- **The OpenCode installer no longer writes the token into `opencode.json`.** It persisted `Bearer <token>` in a file that is routinely copied and committed; it now writes `Bearer {env:OMP_SPEC_REGISTRY_TOKEN}`, which OpenCode substitutes at call time. The token is still required (from `--token`, `OMP_SPEC_REGISTRY_TOKEN`, or `OMP_SPEC_REGISTRY_TOKEN_FILE`) so a broken credential is caught at install time rather than at first call.

### Verification

`tests/spec-graph-sync/projection-migration.test.js` (older-schema republish, then convergence), `tests/unit/service/install-host.test.mjs` (native OMP config merge, no secret, no removed header), `tests/unit/service/opencode-loader.test.mjs` (env reference written, literal token absent). Live: after deploying the image, the operator YouTrack wrote `BoardSnapshotV2` root and project pointers on its own projection run.

## 3.2.0 — 2026-11-02

### Upgrade notes

Breaking. No compatibility path is kept.

- One surface per capability. `GET /registry`, `GET /drift` and the `POST /repos/{probe,bind,unbind}` + `GET /repos/bindings` mirrors are gone; the MCP tools `spec_registry`, `spec_drift` and `spec_repo` are the only readers and writers of that data. A client still calling a removed route gets 404.
- `X-Spec-Project` is refused, not ignored: a request that still sends it receives `PROJECT_HEADER_REMOVED` (HTTP 400) instead of a corpus chosen behind the call's back. The per-call `project` argument, or the workspace project record, is the only selection route.
- Board markers are `BoardSnapshotV2`: every node and edge carries its project-qualified `key` / `fromKey` / `toKey`, so the widgets no longer re-implement the key format. A pre-upgrade marker is rejected by the widgets as incomplete; run one sync to republish.

### Changed

- **One request scope, built once.** `src/service/scope.js` constructs a `RequestScope` at the authentication boundary (`authGate`) from the caller's scopes and session project. Every function that returns project data takes it as a required argument (`buildRegistryIndex`, `driftReport`, `repos.bindings`, `repos.me`, the `/status` listing, the registry ops) and refuses with `SCOPE_REQUIRED` when it is missing, instead of falling back to the deployment's whole project list. The fail-open defaults (`projects = null`, `({ projects } = {})`) are deleted.
- **Project selection has one contract.** `RequestScope.resolve` owns explicit-argument → session-project → listing precedence and the four refusals (`PROJECT_REQUIRED`, `PROJECT_SELECTION_REQUIRED`, `PROJECT_NOT_ALLOWED`, `PROJECT_NOT_CONFIGURED`); the dispatcher translates them into envelopes and no longer re-derives the precedence, and the unreachable duplicate guard is removed.
- **Mutation is declared once.** `contractIsMutating`, `contractExposesReadAction` and `annotationsFor(contract, action)` replace the parallel `MUTATING_TOOL_NAMES` / `MUTATING_OPERATION_NAMES` sets. Role gating, tools/list visibility and the advertised annotations all read the same declaration, and `spec_claim`, `spec_release` and `spec_branch` are now advertised as mutating instead of read-only.
- **The tool schema closes its branches.** Each `oneOf` branch carries `additionalProperties: false` and declares the transport fields (`project`, `declaredWorktree`) itself, so the published schema accepts exactly what the runtime accepts; the byte budget no longer dictates the contract.
- **One card-key definition.** `compactSnapshot` attaches `key`/`fromKey`/`toKey`; the board and panel widgets read them and no longer hardcode the separator or a `'local'` fallback (the wrong fallback for an absent project).
- **One envelope builder.** `spec_branch` no longer hand-writes a kernel envelope for a missing project, and `field`/`optionalField` live only in `tool-contracts.js`.

### Verification

Red first: `tests/service/rest-scope.test.mjs` failed on the live leak (`/registry` returned two projects to a one-project caller) and on the honoured header before the fix, and passes after. `npm run test:service` (including the live YouTrack fixture), `npm run test:unit`, `npm run build`, `npm run verify` on the same tree.

## 3.1.0 — 2026-11-01

### Upgrade notes

Breaking for existing setups; no compatibility path is kept.

- Re-run the host installer with `--project owner/project`; it writes `<workspace>/.omp-spec-kit/project.json`. Without that record every spec call fails closed with `PROJECT_REQUIRED`.
- `X-Spec-Project` and `OMP_SPEC_PROJECT` no longer select a project; passing `project` as a tool argument, or the session record, is the only supported route.
- The first sync after upgrading rebuilds the board projection as v8; a v7 marker is not read.

### Added

- **Per-call project selection on the MCP boundary**: every hosted tool now advertises an optional `project` in the schema that generates `tools/list`, and the dispatcher resolves it per call — explicit argument, then request-scoped context, then the caller's default scope — so one connection serves several projects without a restart. Refusals are distinct and happen before any corpus access: `PROJECT_REQUIRED`, `PROJECT_NOT_ALLOWED`, `PROJECT_NOT_CONFIGURED`. The hosted transport rejects `declaredWorktree` with `WORKTREE_ROUTING_UNSUPPORTED`; the local stdio transport rejects a registry `project` with `PROJECT_CONTEXT_UNSUPPORTED`. Covered by `tests/service/http.test.mjs` (A/B/A on one connection, refusals, advertised schema) and `tests/service/project-not-configured.test.mjs`.
- **`spec_repo` tool**: one discriminated tool over the existing repository services — `bind` and `unbind` are mutating variants with their own operation names (a reader is refused before any repository access), `probe` and `bindings` are read-only and scope-filtered. Setup no longer requires an out-of-band `POST /repos/bind`.
- **Repo-local session project**: `<workspace>/.omp-spec-kit/project.json` (`omp-spec-kit/project-binding@1`). The installers now require `--project owner/project` and write that record for the workspace they configure; the OMP extension, OpenCode plugin, Codex hook and Claude `PreToolUse` hook read it per session and attach it to spec calls only, failing closed with `PROJECT_REQUIRED` when it is missing.
- **Project-qualified board identity (projection v8)**: card ids are keyed `project::canonicalId`, so two projects may use the same spec slug and the same spec-local id without colliding; task-status writeback resolves its target from the card's own project. The v8 pointer is rebuilt from the mounts and the root index is published last; the migration is idempotent (second sync converges).

### Changed

- `mcp_preflight` reports five separate admission facts — connection, selected project and its source, repository binding, corpus presence, mutation readiness — instead of a root compared with itself; `matchesResolvedRoot` is gone and `rootId` is a hash, never a path.
- Scoped results carry the project that actually served them through the single provenance owner (`withServedProject`).
- Listing operations (`spec_registry`, `spec_drift`) are filtered to the caller's verified scopes, including repository URLs and drift events.
- The setup warning distinguishes a configured endpoint from a bound workspace: a configured endpoint with no project record still warns, and the message names the record path and the binding call. The "restart the session" advice is removed.

### Removed

- The `X-Spec-Project` connection header, `OMP_SPEC_PROJECT` as a project selector, and the `stgmt/omp-spec-kit` installer default.
  - **Correction (3.2.0):** the header was only removed from the generated snippets in 3.1.0; the hosted transport kept reading it as a per-request hint. 3.2.0 refuses it with `PROJECT_HEADER_REMOVED`.
- The flat `specProjects` slug-to-project routing map and the v7 marker read path; a pre-v8 marker is rebuilt from the mounts rather than read through a compatibility branch.

### Verification

`npm run build`, `npm run verify` (blast gate 26 220 / 27 000 bytes, 170/170 mutants killed, tools=10), `npm run test:unit` (508 tests, 0 fail), `npm run test:service` (98 tests, 0 fail, includes `project-scope` and `project-not-configured`), `npm run test:safe-authoring` (27 scenarios / 162 steps), `npm run test:staged` (66 scenarios / 396 steps), `npm run test:bdd` (Docker, 8 scenarios / 77 steps), `npm run dogfood:mcp:candidate` (10 tools), `npm run tool:e2e:live` (16 served tools against the live auth contour, `complete: true`), `npm run test:delivery-live` (6 scenarios / 57 steps on the live compose stack) on the same tree.

## 3.0.8 — 2026-11-01

### Fixed

- **Codex 0.166 hook blocking**: Codex 0.166 ignores exit code 2 when a hook also writes JSON, and fails open on a bare exit 2. The hook now detects the managed CLI version and emits the legacy `decision: "block"` plus the current `hookSpecificOutput.permissionDecision: "deny"` shape (exit 0) for 0.166+, while keeping exit 2 for older Codex. A live `codex exec` 0.166 session (`gpt-6.1-terra`) blocks a `.specs` read with `RAW_SPEC_WRITE` and serves `spec_catalog` over MCP (10 specs). Covered by the process-level test in `tests/codex/hook.test.mjs`.
- **Host evidence for 0.166**: `docs/validation/host-matrix-v3.0.8.md` and `docs/validation/host-live-v3.0.8.md` record the live Codex, OpenCode, and OMP sessions; the Codex SessionStart warning is also a real hook process.

## 3.0.7 — 2026-11-01

### Fixed

- **OpenCode guard actually loads on OpenCode 1.19.3**: the host scans `.js` plugin files and ignores `.mjs`, so the previous installer's `.mjs` loaders were silently skipped. The installer now writes ESM `.js` bridges (dynamic-importing the packaged adapter) while keeping the legacy `.mjs` files, and records `opencodeConfigPath` in `spec-kit-guard.json`. A live `opencode run` session now blocks a direct `.specs` read with `SPEC_READ_REDIRECT` and serves `spec_catalog` over MCP. Covered by `tests/unit/service/opencode-loader.test.mjs`, which installs into a temporary host and executes the installed bridge.
- **Live host matrix evidence for 3.0.7**: OpenCode and OMP were exercised in real CLI sessions (direct `.specs` read blocked, MCP `spec_catalog` returns 10 specs). Codex sessions remain adapter-level: the local CLI account rejected every available model with `model_not_found`, so no Codex session transcript is claimed. See `docs/validation/host-matrix-v3.0.7.md`.

## 3.0.6 — 2026-11-01

### Added

- **Project-scoped Spec Board (app 1.0.48)**: the committed state is a v7 root index (`SPEC:SYNC-STATE`) with one signed pointer per project plus an `Unassigned` bucket. The board adds an `All projects` selector, loads the selected project's pointer, persists `?project=`, resolves an unknown selection to `Unassigned`, and fails closed with `PROJECTION_INDEX_REQUIRED` instead of rendering a stale aggregate. `spec_graph board { project }` serves the same scopes; the manual HTTP reader carries per-project boards so the script path publishes the same index.
- **Executable `youtrack-spec-delivery` scenarios**: `tests/features/youtrack-spec-delivery.feature` + steps implement the six acceptance scenarios against the live compose stack (placement, setup health, shared dashboard for a second user, upgrade, demo load/delete, agent warning). The full run is 6 scenarios / 56 steps; the release workflow runs `npm run test:delivery-live`.

### Fixed

- **Dashboard provisioning is idempotent and sharing is mandatory**: a stale, duplicate, or narrow `spec-board` embedding is replaced; a missing `All Users` group fails the provision instead of reporting a ready dashboard; the persisted one-full-width-widget + share state is verified before `status: ok`. The page logic lives in `widgets/spec-app/dashboard.js` with behavior tests.
- **The health page survives an unreachable service**: the six-row checklist and next action stay visible instead of being replaced by a dead error page; `health/app` answers before settings exist and the snapshot probe uses the configurable `markerProject` setting (default `SPEC`).
- **Clean-host setup continues past a conflicting agent config**: OpenCode/Codex guards report the existing-stack conflict as a skip with the installer's reason; the demo stack still does not overwrite it.
- **SPEC project provisioning adds the short SpecKind labels** (`FR`, `NFR`, `AC`) the projection actually writes, so a fresh stack no longer fails card creation with `incompatible-issue-custom-field-name-SpecKind`.

## 3.0.5 — 2026-11-01

### Fixed

- **Release evidence fixture matches the shipped sources**: the 3.0.4 tag failed the unit gate because the checked-in Cucumber source-input manifest still pinned the pre-3.0.4 `CHANGELOG.md` bytes. The fixture was refreshed from the captured Docker BDD stream and `@release-candidate-regression` passes again.
- 3.0.4 never produced a GitHub release; 3.0.5 supersedes it with the same app (1.0.39) and release content.

## 3.0.4 — 2026-10-31

### Added

- **Spec Service health/doctor and dashboard provisioning (app 1.0.39)**: the page renders a Health panel (settings, service, repository, dashboard, snapshot, specs) before `serviceUrl`/`serviceBridgeToken` exist, names the one next action, and can create or update the single `Spec Stack` dashboard with `spec-board`, shared with `All Users`.
- **`youtrack-spec-delivery` scenarios**: six design-reviewed scenarios cover placement, setup health, the shared dashboard for a second user, upgrade preservation, demo delete, and the agent warning.

### Fixed

- **Dependents verification uses the strict-fetched corpus**: the `archivalProof` callback no longer performs a second tolerant fetch that could hide a newly added inbound reference.
- **Release tool E2E is complete**: the live auth corpus seeds an `@id:` scenario, and `npm run tool:e2e:live` fails unless `spec_evidence` succeeds (`complete: true`).
- **Owner demo deletion overrides a soft claim**; the audit result records `force` and the dependent count.
- **`deleteSpec` guard tests** cover owner-claim bypass and the full writer/legacy/dependents/projection matrix.
- **Dashboard re-provision is idempotent on YouTrack 2025.3**: a repeated `spec-board` key returns `400 "'key' should be unique within a dashboard"`; `ensureWidget` now treats that as the duplicate refusal and replaces the board instead of failing, covered by a unit test.

## 3.0.3 — 2026-10-31

### Fixed

- **FR-6/AC-6.1 alignment**: a writer can delete a demo spec when `.spec-kit.json` carries the immutable `demo: true` binding flag. Legacy README-only demo markers remain owner-only, so writers cannot self-attest a normal spec into deletable state.
- **Dependent references**: `deleteSpec` now verifies live inbound references via `archivalProof`; it refuses with `SPEC_HAS_DEPENDENTS` unless an owner passes `force: true`.
- **Projection confirmation**: deletion awaits `projection.syncOnce()` and writes the audit record before the response, so cards/links are reconciled as part of the confirmed operation.
- **Ledger guard is mandatory**: the branch manager refuses `deleteSpec` when no ledger store is configured.
- **Release tool E2E**: `npm run tool:e2e:live` runs the 15-tool matrix against the authenticated live contour in the release workflow.
- The demo template now marks its branch with `demo: true` in `.spec-kit.json`.

## 3.0.2 — 2026-10-31

### Fixed

- **`deleteSpec` fails closed** when the remote tag lookup or fetch fails, instead of treating an unreachable remote as “no published versions”.
- **Ledger guard**: a published ledger row blocks demo deletion even when its remote tag was deleted out of band.
- **Unpushed work is protected**: `deleteSpec` refuses when the local worktree has uncommitted changes or commits ahead of the canonical ref.
- **`SessionStart` matches the registry server name**; an unrelated MCP server no longer suppresses the setup warning.
- **Release workflow** now runs `test:staged` and `dogfood:mcp:candidate` in addition to unit/service.
- **`install-host --token`** is rejected for Claude instead of being silently ignored.
- The `spec_branch` description names the `deleteSpec` action.

## 3.0.1 — 2026-10-31

### Fixed

- **Cross-project branch safety**: `create`, `delete`, and `deleteSpec` now require `.spec-kit.json` to name the requested `project` and `spec`. A repository may host several projects; a writer of one project can no longer mutate another project's branch through the shared mirror.
- **`deleteSpec` is owner-only** and reads `Demo: true` from the canonical remote ref, never from a mutable worktree. It refuses while unmerged work branches or published versions exist, and deletes with `--force-with-lease` against the tip it inspected.
- **`install-host` writes no secret**: the Claude `.mcp.json` references `${OMP_SPEC_REGISTRY_TOKEN}`; the backup is `0600` and the root config is gitignored.
- **`tool:e2e` reads `data.nodes`**, so `spec_evidence` runs its real scenario path; the report distinguishes a complete 15-tool run from a typed-evidence-only run.
- **Claude `SessionStart` honors user-scope config** (`~/.claude.json` / `CLAUDE_CONFIG_DIR`) instead of warning on a configured project.
- **Release workflow runs `test:unit` and `test:service`**, bootstrapping the same live YouTrack contour as branch CI.

### Changed

- The host matrix is explicitly adapter-level for Codex/OpenCode/OMP; P12-9 no longer claims recorded interactive sessions.

## 3.0.0 — 2026-10-31

### Changed

- **Specs are orphan branches**: a canonical specification is `spec-<slug>` in its project repository, bound by `.spec-kit.json`; `spec-<slug>--<topic>` holds unmerged work. The shared `stgmt/spec-database` repository and the global `SPEC_REGISTRY_GIT_TOKEN` are retired.
- **Per-repository credentials**: bindings carry their own sealed token; mirrors are keyed by repository + credential, and unbinding no longer affects any other project.
- **Setup-required is a first-class state**: `/status`, `mcp_preflight.setup`, and `SETUP_REQUIRED` report unbound projects; Claude, Codex, OpenCode, and OMP receive one bounded session-start warning (configured hosted projects stay silent).
- **`scripts/install-host.mjs`**: one installer entry point for Claude, Codex, and OpenCode, plus the OMP PluginManager command.

### Added

- **`spec-dashboard-setup`**: idempotent ZIP/CLI-era dashboard provisioner that finds/creates `Spec Stack`, installs the full-width `Spec Board` widget, and merges `All Users` into `readSharingSettings`.
- **Fresh-install mode**: `spec-stack-setup --no-demo` provisions the dashboard and pointer without seeding template specs, so a fresh project honestly shows zero valid specs.
- **Coding-agent setup warning**: a Claude Code `SessionStart` hook emits one bounded, redacted warning when the plugin is installed without a corpus or MCP/registry configuration; configured projects stay silent.
- **`youtrack-spec-delivery` specification**: created in the specs repository with the delivery, fresh/upgrade, dashboard, demo, delete, and warning contracts.

### Fixed

- `spec_branch` now declares its service-contract fields with the schema vocabulary the dispatcher uses (`kind`/`values`/`optional`), so `create`, `merge`, and `delete` no longer fail with an internal `includes` error.
- A caller context without `scopes` no longer crashes project resolution; it returns a normal authorization error.
- **Spec Board is readable again**: the committed `SPEC:SYNC-STATE` marker now carries a compact board snapshot (id/slug/kind/title/excerpt/taskStatus and edges) instead of every node body. The real corpus exceeded YouTrack's 512 000-character issue-description limit, so the marker was truncated and both widgets refused it as invalid JSON. `publishCommitted` now fails with `MARKER_TOO_LARGE` before writing an over-limit marker, leaving the previous snapshot intact.
- **Issue panel recognizes Text-shaped `SpecId`**: `Spec Panel` requested `value(name,presentation)` and ignored `value.text`, so every linked issue rendered as "not linked to a spec". It now requests and reads the Text value. The separate Spec Service issue card was removed in 1.0.35 — setup lives only in Administration → Integrations.
- **Spec Board dashboard is shared with tenant users**: `spec-stack-setup` shares the provisioned dashboard with `All Users` and the tenant group instead of leaving it private to the admin account.
- **Placement regression closed at the release boundary**: the README still pinned `spec-graph-app-1.0.25.zip`, whose manifest declared `MAIN_MENU_ITEM` and put `Spec Service` back into the main left navigation. The install docs now use the latest release asset without a pinned version, the stale tracked `release-candidate/spec-graph-app` staging tree is removed and ignored, and `scripts/check-app-placement.mjs` gates both `npm run verify` and release preflight against the source manifest and the assembled candidate.
- **Issue-view setup door removed (app 1.0.35)**: `spec-service-panel` (the "Open Spec Service" card inside every issue) is deleted from the manifest and package. The only setup entry point is Administration → Integrations; the issue view keeps only the read-only `Spec Panel`, and the installer/placement gate reject a package that reintroduces the card.

## 2.9.0 — 2026-10-09

### Added

- Claude Code plugin support: the same `plugins/omp-spec-kit` payload installs in Claude Code 2.1.292 or newer, and a `PreToolUse` hook enforces the `.specs` boundary by blocking reads and writes of `.specs`. The hook is a barrier, not a sandbox; Bash-level checks are regex based.

### Changed

- Single marketplace catalog moved to `.claude-plugin/marketplace.json`; OMP reads it by fallback, and the separate `.omp-plugin/marketplace.json` is removed.
- The MCP server is launched with `node` and the plugin-root placeholder pointing at `dist/mcp/server.js`; the `sh` launcher under `bin/` is removed from the payload.
- Protocol version negotiation is limited to the supported versions.
- The `spec-inventory` skill now uses `spec_catalog` with `view: "inventory"`, and the `/spec-inventory` command is removed.
- Maintainer-only skills `release-operator` and `tool-e2e` moved out of the shipped payload to repository-level `.claude/skills/`.
- The `spec-elicitation` skill no longer names OMP-only tools and works with any host question tool, or plain text when the host has none.

### Fixed

- The server no longer exits when `OMP_SPEC_KIT_PACKAGE_ROOT` equals the working directory.
- The plugin version is reported correctly.

## 2.6.2 — 2026-09-22

### Documentation

- README now covers the full user path end-to-end: the two surfaces (local kernel via `plugin install` vs hosted spec registry), the `skills/spec-stack-setup` one-command demo contour, YouTrack app ZIP install (UI and REST), and the Spec Service onboarding page that produces `.mcp.json`. Release history extended through v2.6.1.

### Fixed

- `release` workflow: drops stale tracked `release-candidate/receipts/` before evidence assembly — post-release bookkeeping commits those receipts, and the next tag's checkout made the intentionally fail-closed `copyReceipt` hit EEXIST (killed the v2.6.1 verify job; the release itself was already verified and published).

## 2.6.1 — 2026-09-21

### Fixed

- `spec-graph-app` ZIP is now byte-deterministic across build timezones: yazl encodes DOS time from the Date's *local* getters and stores the absolute epoch in the UT extra field, so the same tree hashed differently on a UTC CI runner vs a +03:00 workstation (caught by the v2.6.0 release gate as a `candidateDigest` mismatch). Fixed via local-component `mtime` + `forceDosTimestamp`; proven identical under TZ=MSK/UTC/New_York. The v2.6.0 tag was cut but superseded before publication by this fix.

## 2.6.0 — 2026-09-21

### Added

- **Spec Board transitive hover lineage** (`tools/spec-graph-app/widgets/spec-board/index.html`): hovering a node highlights the full upstream/downstream chain (e.g. ROADMAP → milestone TASK → FR) instead of one-hop neighbors — BFS over committed edges with a visited cap and a precomputed reverse adjacency map. Live regression coverage in `tests/e2e/spec-board-lineage.mjs` (`npm run test:e2e:board-lineage`).
- **Spec Board lands fullscreen**: `defaultDimensions` `12fr × 8fr` in `manifest.json` makes the dashboard widget render at full grid width when added — verified live at 1336×1462 px in a 1600 px viewport, no manual resize.
- **New skill `skills/spec-stack-setup/`**: cross-platform one-command demo contour — `docker compose up -d` (three services, `name:` in compose), YouTrack wizard + tenant groups + service token + `projects.json`, registryd restart, app ZIP import via `POST /api/admin/apps/import`, settings + project attach, template specs loaded through real MCP calls, SPEC projection sync, ready Spec Board dashboard link. Idempotent on re-run.
- **Template specs shipped with the skill** — `spec-stack-skill` (FR×4, NFR×3, AC×4, TASK×4, three Gherkin scenarios) and `roadmap-stack` (roadmap + three milestone tasks) producing real cross-spec edges on the board.
- `tests/e2e/lib/wizard.mjs` gains an optional `getLogs` override so a foreign compose project's container logs feed the wizard token.
- `tests/e2e/compose.yml`: `name: spec-auth-e2e` + default `SPEC_AUTH_E2E_CONFIG` — a bare `docker compose up -d` works in `tests/e2e`.

### Fixed

- Kernel Gherkin parser now recognizes `Example:`, `Scenario Template:`, and tab-indented `Scenario:`/`Scenario Outline:` headers (cucumber-js superset), restoring parity with the v2.4 design-review gate; previously a gated-applied scenario could silently miss the spec graph (no `@id:SCEN` enforcement, no node).
- Fixed latent `ReferenceError: splitTableRow` in `src/kernel/parsers/gherkin.js`: any `.feature` with an `Examples:` block crashed graph builds since the v0.2.0 kernel commit. Row-splitting semantics match `splitPipeCells` in `src/kernel/parsers/markdown.js`.
- `DESIGN_REVIEW_REQUIRED` recovery hint now points to the `engineering-anti-bike` skill template, cutting agent recovery round-trips.

### Changed

- Dogfood video terminal segment shows the real `docker compose up -d` output (Compose status captured from stderr), annotates each command with a `#` comment line, and drops the manual dashboard-resize scene made obsolete by `defaultDimensions`.

## 2.4.0 — 2026-09-18

Merges the 1.3.x line (released as v1.4.0) into the 2.x product: scenario-authoring design review lands on the consolidated surface.

### Added

- `spec_patch` refuses any change to a `.feature` document containing a `Scenario:` or `Scenario Outline:` header unless the request carries a valid `designReview` payload (closed schema `omp-spec-kit/design-review@1`). Missing reviews return `DESIGN_REVIEW_REQUIRED`; malformed reviews return `DESIGN_REVIEW_INVALID`; the normalized review is bound into the proposal hash and a bounded receipt names each reviewed document with its after-hash.
- The host `tool_call` policy blocks a `spec_patch` call that writes scenario content into a `.feature` document without `designReview` before dispatch.
- New skill `engineering-anti-bike`: evidence-first claims, prior-art scan before custom implementation, self-test/fake-green check at BDD scenario authoring, and hypothesis Q&A discipline.
- Shared authoring error-code normalization extracted into `src/authoring/error-codes.js`; the MCP branch of the tool-call classifier is a dedicated helper.

## 2.5.0 — 2026-09-19

### Changed — onboarding moved off issues onto the app's own page

- **`spec-app` @ `MAIN_MENU_ITEM`**: a "Spec Service" page in the YouTrack main menu now hosts the full onboarding stepper (repo state/bind, verify, `.mcp.json` mint + paste-token fallback). `?step=agent` deep-links to the agent step. Installing the ZIP no longer surfaces setup inside issues — it creates nothing in the tracker. **Superseded in 3.0.0:** `spec-app` moved to `ADMINISTRATION_MENU_ITEM` (Administration → Integrations); no main-menu widget is allowed and `MAIN_MENU_ITEM` packages are rejected.
- **`spec-service-panel` reduced to a context card**: linked spec (when `SpecId` is set), repo status chips, and an `Open Spec Service` link — no wizard, bind forms, or MCP config inside an issue.
- **Discovery via the native System-wide banner** (admin-configured in Global Settings); the apps API exposes no user-notification channel, so none is fabricated.
- App version 1.0.24. Decision doc: `docs/decisions/app-page-onboarding.md`.

### Fixed

- **Failed repo bind no longer wedges the project**: `mounts.forSource` resolved `error`-status rows through `for()`, which throws `REPO_BINDING_REQUIRED` for external projects — a single `MIGRATION_TREE_MISMATCH` left every retry and catalog read dead. `forSource` now resolves an `error` row to its `migratedFrom` mount (or the default); `for()` still refuses reads/writes.

### Formalized

- **YouTrack-app request signature** extracted as `classifyRequest()` — `Bearer <bridgeToken>` matching a bound IdP's `bridgeTokenHash` plus asserted `X-Spec-User` is now a named, single-point contract; `X-Spec-User` on direct tokens is ignored. Decision doc: `docs/decisions/youtrack-app-request-signature.md`.
- App settings descriptions now state where values come from (the once-shown install block / self-hosted URL); `serviceUrl` deliberately has no default.
- New auth coverage: per-user bridge resolution under one install, forged/unknown/out-of-tenant `X-Spec-User` (`UNKNOWN_USER`, `NO_SCOPES`), `BANNED`, direct-token spoof immunity, onboarding `TOKEN_MISMATCH`.
feat/spec-registry-service

## [2.3.0] — 2026-09-17

Guided onboarding in the YouTrack widget — the member journey that previously existed only as REST endpoints is now a real UI flow, proven end-to-end in a browser.

### Added

- **Guided onboarding wizard** in the `spec-service-panel` widget: *1 · Specs repository* (probe + bind & migrate, `required` badge for unbound tenant projects), *2 · Verify it works* (migration evidence — commit SHA + landed document count — plus a dry-run/real test patch against the user's own specs), *3 · Connect your agent* (one click renders the ready `.mcp.json`).
- **`POST /onboarding/token` is routed through the app bridge** (`spec-handler.js`) — the widget can finally reach the endpoint; before this, "get my .mcp.json" existed only for curl users.
- **Caller-supplied token fallback**: `/onboarding/token` accepts `token` — for tenants whose service token may not mint, the user pastes a permanent token from their YouTrack profile; the service verifies it resolves to the same caller (`TOKEN_INVALID`/`TOKEN_MISMATCH`) and wraps it in the snippet. Never persisted or logged.
- **`MINT_NOT_PERMITTED`**: Hub 403s during minting map to a dedicated error so the UI can offer the paste-token fallback instead of dying at the last step.
- **Mint capability probing**: `/idp/probe` and `/idp/bind` report `capabilities.mintTokens` so the admin learns at bind time whether members' tokens can be minted; the binding record and `/idp/bindings` carry it.
- **Migration evidence**: `POST /repos/bind` returns `migrated: {commit, documents}` (pushed SHA + landed file count) or `null`; `POST /onboarding/token` returns `login` and `project` alongside the snippet.
- Widget: copy button with sandboxed-iframe fallback (select-all + Ctrl+C), explicit token-rotation warning, Dismiss clears the secret from the DOM, `NO_SCOPES` users see an honest no-access state, readers never see bind controls, the hardcoded `alpha-spec` demo button is replaced by a patch test on the user's real specs.
- E2E fixture: `publicUrl` in the live config so IdP-bind install instructions carry the network-reachable service URL.

### Proven in the live BDD suite (7 scenarios, 93 steps, real Chrome + real stack)

- Alice clicks "Get my .mcp.json" in the widget; the generated token is used against the real `/mcp` — the copied artifact is the verified artifact.
- Mia (external tenant) completes the full arc in the widget: `required` → probe → bind → migration commit/count shown → `.mcp.json` pinned to `X-Spec-Idp: acme` → token authenticates as `mia` scoped to `acme/gamma` only.
- Oda (no scope groups) sees the no-access state and no onboarding controls.
- Noa (reader) sees the tenant specs, no bind controls, and still gets a working `.mcp.json`.

## [2.2.1] — 2026-09-16

Adversarial-review hardening of the external-IdP feature plus the missing half of the multi-tenant story: customer specs now live in the customer's own repository, never the operator's.

### Security fixes (v2.2.0 review findings)

- **Project-claim takeover refused**: an external binding may no longer claim a project managed by the operator config or already claimed by another tenant — binding `stgmt/alpha` previously handed the customer's users the operator's specs, writes included (`IDP_PROJECT_TAKEN`, 409).
- **Binding hijack refused**: only the binder or an owner may change or re-point an existing tenant binding; a stranger could previously overwrite any binding with their own YouTrack and rotate the bridge secret under the installed app.
- **Fan-out resilience**: a dead or unreachable bound IdP no longer fails authentication for every caller — the fan-out skips it; a token no reachable IdP verifies returns 401, and `UNAVAILABLE` (503) is returned only when a dead IdP might have been the token's issuer.
- **SSRF tightening**: `::1`, `0.0.0.0`, link-local/cloud-metadata (`169.254.*`), and v4-mapped IPv6 destinations are never bindable; credentials embedded in the YouTrack URL (`user:pass@host`) are stripped before storage.

### Tenant specs live in the tenant's repository

- `POST /idp/bind` accepts an optional `repo {url, token, branch?, username?, migrate?}` block binding every declared project to the customer's own specs repo in the same call; per-project results are reported under `repos`.
- **External-tenant projects have no default repo**: an unbound external project refuses all data operations with `REPO_BINDING_REQUIRED` — the operator's shared repository is no longer a silent landing zone for customer specs.
- `POST /onboarding/token` accepts the same `repo` block so a user can point their default scope at their own repository when minting an agent token.
- `POST /repos/bind` accepts external-tenant projects (tenant writers/owners self-bind), and `idp/unbind` drops the tenant's repo bindings with the binding.
- `/me` reports unbound external projects as `status: "required"`; publish, registry, drift and sync now cover bound external projects and tolerate unbound ones.
- Widget: the IdP bind form carries the specs-repo fields, and unbound external projects render a `required` badge.

### Re-bind semantics

- Identical re-bind is a no-op (`unchanged`); the same URL with different scope/group parameters is refused (`IDP_EXISTS`) — changing a tenant's shape now requires an explicit unbind first.

### Tests

- `tests/idps.test.mjs` now 9/9: adds project-claim refusal, stranger re-bind refusal, drifted re-bind refusal, cross-tenant URL/project claims, credential-in-URL stripping, `REPO_BINDING_REQUIRED` gating, repo-block wiring with real migration into the customer repo, unbind repo-cleanup, and a unit-level dead-IdP fan-out proof.
- `test:app-install-live` 46/46 steps: the widget bind carries the tenant repo block, the migrated `gamma-spec` is verified inside the tenant's own bare repo, then mia reads it through her app under tenant `acme`.

## [2.2.0] — 2026-09-16

### External identity providers — bring-your-own YouTrack (TASK-13)

A customer's own YouTrack can now be bound as a tenant identity provider: their users authenticate against their own Hub, get scopes/roles from the binding, and their installed app talks to the service under the new tenant — all configured from the YouTrack widget, no operator config edit required.

- **REST**: `GET /idp/bindings`, `POST /idp/probe|bind|unbind` — any verified operator-YouTrack user may bind; the binder or an owner may unbind. Probe checks reachability + user-enumeration capability before anything persists.
- **Binding model**: one binding = one tenant (`idp_bindings`/`idp_credentials` store tables). `hubGroups` gate scopes, `roleGroups` map their YouTrack groups to owner/writer/reader; bound projects count as configured — the customer needs no operator-side `projects.json` entry.
- **Auth registry**: `auth.js` verifies direct tokens by deterministic fan-out across bound IdPs (`X-Spec-Idp` is a routing hint, never authorization); app-bridge secrets resolve by sha256 map and assert `X-Spec-User` against the bound YouTrack.
- **Credentials**: the bound `serviceToken` is sealed AES-256-GCM (same vault as repo credentials) and unsealed only inside the auth path; the minted `serviceBridgeToken` is returned exactly once in `install {serviceUrl, serviceBridgeToken}` — `serviceUrl` comes from `config.publicUrl` (new optional key) or the request host.
- **Widget**: "Your own YouTrack" section — tenant/URL/token/projects/groups form, test connection, bind, per-tenant status badges, unbind, and a persistent one-time install block that survives widget re-renders.
- **.mcp.json**: onboarding snippets for bound tenants carry `X-Spec-Idp` so MCP clients route to the right IdP.
- **Tenant isolation**: external users cannot nest-bind IdPs, never see operator scopes, and lose access on unbind within the auth-cache TTL.

### Tests

- `tests/idps.test.mjs` (6/6): probe policy/token matrix, bind, direct+bridge auth, tenant isolation, group gating, external write path, restart persistence, unbind revocation — against a real second YouTrack (`youtrack-ext`, compose port 8082).
- `test:app-install-live` now 44/44 steps: alice binds through the widget UI, the app installs on the ext YouTrack via the official `youtrack-app` CLI with the minted settings, `mia` sees her tenant's `gamma-spec` in a real browser, unbind revokes both token and bridge secret.

### Fixed

- Widget: the one-time IdP install block no longer disappears on the widget's own post-bind refresh.
- E2E: `browserLogin` tolerates YouTrack versions where a forced password change already grants a session.

## 2.1.0 — 2026-09-16

Bring-your-own specs repository. Any project can leave the shared service-owned specs repository for a customer-controlled Git remote; the service binds, migrates, routes, and publishes against the bound remote while keeping every previously published version readable.

### Added

- Per-project repository binding: `POST /repos/probe`, `POST /repos/bind`, `POST /repos/unbind`, `GET /repos` REST endpoints on the service. Binding requires a verified writer/owner role plus project scope; readers and out-of-scope callers are refused.
- Snapshot migration: `bind` with `migrate: true` copies the project's current `.specs` tree into the target repository (no Git history transfer, write-lock artifacts stripped), commits and pushes it with the service bot identity, and flips routing only after the copy is verified.
- Migration-safe versioned reads: the publish ledger records the repository URL and branch of every published version, so releases cut before a migration keep resolving from the previous repository clone.
- Credential vault: repository tokens are sealed with AES-256-GCM (key from `SPEC_REGISTRY_SECRETS_KEY`), scoped to the repository URL they were bound for, never returned by the API, and redacted from logs.
- Repository policy: remote URLs are checked against a host/scheme allowlist before any network access; `file:` URLs are accepted only when explicitly listed.
- `X-Spec-Project` request header as a scope-checked default project hint; onboarding `.mcp.json` snippets can carry it so one MCP endpoint serves multiple projects without re-authenticating.
- YouTrack widget repository section: project picker (scope-aware), remote URL/branch/token fields, test-connection, bind-and-migrate, unbind, and live binding status.
- Multi-mount sync and drift isolation: one unreachable bound repository no longer stalls the periodic sync pass, drift reporting, or service boot for the rest.

### Changed

- `MountManager` is now a per-repository mount registry (`mounts.for(project)` resolves the project's active remote and its dedicated clone); the default shared repository is unchanged for unbound projects.
- `GET /me` reports each scoped project's binding state (repository URL, branch, status).

### Migration notes

- Existing projects keep working against the default shared repository; binding is opt-in per project.
- Migration is a snapshot copy, not a history move: versions published before the move stay published and keep resolving from the old clone through the ledger.
- Operators should set `SPEC_REGISTRY_SECRETS_KEY` before accepting bindings; without it the service refuses to store credentials.

## 2.0.0 — 2026-09-16

Centralized specification registry release. Canonical specifications move out of product repositories into a dedicated, service-owned specs repository; all specification reads and writes go through the `spec-registryd` MCP service.

### Breaking changes

- The in-repository `.specs` corpus is retired as the canonical store and as a read path. Consumers and agents must read and write specifications through the service; direct local-corpus access is refused at the access boundary.
- Service calls require YouTrack-backed authentication: verified identity, roles, and per-project scopes; anonymous or unscoped access is refused.
- `spec_documents` gains an optional `version` parameter for published snapshots (additive; unversioned reads keep current-HEAD semantics).

### Added

- `spec-registryd` service: per-project mounts with boot recovery, MCP endpoint on the official SDK, transactional write path (one in-flight transaction per project, verified-user claims, pushes authored by the service bot), SQLite store, registry index, drift detection, and reconcile-on-fetch sync; ships as a self-contained compose stack.
- Immutable publication: an authored `Status: ACTIVE` at canonical HEAD publishes an annotated git tag `spec/<project>/<slug>/<version>` plus an insert-only ledger row (version → tree digest → commit). Re-publishing identical content is a no-op; different content under an existing version is rejected and surfaced in `GET /drift` as `publish-rejected`.
- Versioned reads (FR-12): `spec_documents(action:"read", version)` resolves through the ledger and serves bytes from the tagged commit with digest re-verification and path containment.
- Onboarding API: per-user YouTrack token minting (one token per login+purpose, previous revoked, value never stored) returning a ready `.mcp.json` snippet.
- Managed (remote) plugin mode for OMP projects; YouTrack app with auth-path HTTP handler and a service panel widget, packaged in CI via the official `youtrack-app` CLI with byte-stable zip output.
- Canonical-write protection: `npm run check:specs-repo` posture gate (privacy + collaborator boundary hard-fail; rulesets/branch-protection report-only), refusal to push non-bot commits, break-glass events in `/drift`, and an operator runbook (`docs/specs-repo-operations.md`).

### Fixed

- Diverged service clones reconcile instead of stalling all writes; git context can no longer hijack a service worktree.
- Concurrent writes serialize correctly: a burst of parallel patches yields one immediate apply plus retryable `CONFLICT` for the rest; retries produce a linear, fully bot-authored history.
- The service never publishes commits authored outside the bot identity (`FOREIGN_COMMITS` refusal); out-of-band pushes are detected and reconciled, then published.

### Migration notes

- Point agents at the service: obtain a token via the onboarding endpoint (or the widget's connect action when it ships), then place the returned `.mcp.json` snippet in the agent's MCP configuration.
- Existing published versions are addressable via `version` on read tools; unpinned reads continue to return canonical HEAD.
- Local `.specs` trees in product repositories are historical artifacts only; they are neither read nor written.

## 1.4.0 — 2026-09-18

Anti-bike protection release: scenario-authoring changes now require a design review, and the engineering discipline ships as a skill.

### Added

- `spec_patch` refuses any change to a `.feature` document containing a `Scenario:` or `Scenario Outline:` header unless the request carries a valid `designReview` payload (closed schema `omp-spec-kit/design-review@1`): a named external or user-visible boundary, 2-8 evidence references including at least one test and one non-test kind, 1-5 rejected alternatives, and a self-test check reporting a passed positive case and a mutation that failed as expected. Missing reviews return `DESIGN_REVIEW_REQUIRED`; malformed reviews return `DESIGN_REVIEW_INVALID`; the normalized review is bound into the proposal hash and a bounded receipt names each reviewed document with its after-hash.
- The host `tool_call` policy blocks a `spec_patch` call that writes scenario content into a `.feature` document without `designReview` before dispatch.
- New skill `engineering-anti-bike`: evidence-first claims, prior-art scan before custom implementation, self-test/fake-green check at BDD scenario authoring, and hypothesis Q&A discipline.

### Changed

- Shared authoring error-code normalization extracted into `src/authoring/error-codes.js`; the MCP branch of the tool-call classifier is a dedicated helper.

## 1.3.0 — 2026-09-13

Roadmap canonical document and governed auto-assembly release.

### Added

- `ROADMAP` is a conditional canonical document kind: `ROADMAP.md` is canonical only for `roadmap-*` specs (slug-prefix detection is authoritative). The graph builder auto-generates a `<slug>:ROADMAP` aggregate node and a `DECLARES` edge from the document node, making the roadmap entity a real canonical graph node instead of a board-only synthetic.
- Pure deterministic roadmap assembler (`src/kernel/roadmap/assemble.js`): derives scope from `Implements:`/`Refs:` edges in the roadmap spec's own FR/TASK nodes, collects FR/UC/US items from covered specs, derives status from implementing task relationships, sorts by code-point order, and merges generated content inside `<!-- roadmap:auto:start -->` / `<!-- roadmap:auto:end -->` markers. Authored bytes outside markers are sovereign; unchanged graph produces byte-identical output (idempotent).
- `replace_marked_region` operation in `applyOperation`: replaces content between HTML comment markers with duplicate-marker detection.
- `createRoadmap` and `assembleRoadmap` intents in `spec_patch`: create a ROADMAP.md skeleton with marker region for `roadmap-*` specs, and assemble the generated region from the live graph through the governed receipted transactional path. The 10-tool MCP surface is unchanged; intent count rises from 13 to 15.
- E2e BDD coverage for roadmap intents: refusal on non-roadmap specs, apply with receipt, and idempotent re-run (staged-mcp.feature).

### Fixed

- Phase 1 commit (611c70a) was incomplete: core source changes in `types.js`, `fs.js`, `build.js`, and `check-spec-corpus.mjs` were not staged. Restored source/commit parity in `dc30d07`.

### Local verification

- 86 unit tests, 26 safe-authoring BDD scenarios, 66 staged-MCP BDD scenarios pass.
- Mutation gate: 168/168 mutants killed. Tool surface: 10/10.
- Live YouTrack sync: PARITY achieved (478 nodes, 467 links). ROADMAP card live on board.
- Live `assembleRoadmap` write: 83 items assembled, idempotent re-run confirmed.
- Live writeback round trip: YouTrack `Fixed` on SPEC-525 (`roadmap-roadmaps:TASK-8`) swept to `.specs` `done` through `StatusSweepService`.

### Widget verification

- App `spec-graph-app` (`144-67`) is uploaded, attached to project SPEC, and enabled (`ProjectAppConfiguration` `181-16`).
- Two widget extensions are registered: `spec-panel` (`163-15`, `ISSUE_BELOW_SUMMARY`) and `spec-board` (`163-16`, `DASHBOARD_WIDGET`).
- Widget content is served byte-identical to source through `/api/appResources/144-67/widgets/{spec-panel,spec-board}/index.html` (10834 and 61361 bytes respectively, `diff` reports identical).
- Issue `3-496` returns `spec-panel` in its `widgets` array via `/api/issues/3-496?fields=...`.
- `spec-board` appears in `/api/admin/widgets/general` (dashboard widget catalog).
- Access logs confirm the widget was loaded in a real browser session on 2026-09-08: `200 GET /api/appResources/144-67/widgets/spec-panel/index.html` and `200 GET /api/appResources/144-67/widgets/spec-board/index.html` from an authenticated Edge browser.
- Headless Chrome render of the widget URL shows expected `YTApp is not defined` because the YouTrack Host API is only available inside the YouTrack iframe sandbox; the widget HTML itself loads and parses correctly.

### Known limitations

- The ROADMAP aggregate card on YouTrack is currently isolated (0 links): the graph has a `DECLARES` edge from the document node but no `CONTAINS` edges from the aggregate, so the card has no visual relationships yet.

## 1.3.2 — 2026-09-14

Guarded-authoring and anchor-parity release.

### Added

- `spec_patch` now rejects proposals that introduce definition-integrity violations (`INVALID_LOCAL_ID`, `MALFORMED_HEADING`, `DUPLICATE_DEFINITION`), comparing per-document diagnostic counts before and after the change: pre-existing violations never block unrelated edits, repairs keep passing, and the single gate covers both dryRun previews and applies.

### Fixed

- Heading anchors (`glfm-anchor@2`) collapse the hyphen runs left by removed punctuation, trim the edges, and drop underscores — matching the Marksman slug convention every authored corpus link uses and the corpus gate's own anchor check; 79 previously unresolvable corpus links now resolve, and sibling `<spec>.feature` documents are valid link targets.
- `blocked`, `ready`, `in-progress`, and `deferred` task statuses normalize to themselves instead of silently displaying as `unknown`.

## 1.3.1 — 2026-09-13

Diagnostic-coverage release: definition-shaped headings can no longer vanish silently.

### Fixed

- Near-miss definition headings now surface as diagnostics for every role. The malformed-candidate check was dead code for the six roles whose ID prefix differs from the role name (FR, AC, DEC, RF, FC, SCHEMA), and a definition-shaped heading at an unsupported heading level produced no diagnostic at all; both classes now report `MALFORMED_HEADING` / `INVALID_LOCAL_ID` with level-aware messages.
- A trailing parenthetical annotation no longer turns a canonical task status into `unknown` (`done (2026-09-13)`).

### Changed

- The repository's own specification corpus conforms to the canonical grammar it enforces: `Depends On` reference-field casing in plugin-distribution, definition heading levels in spec-registry-service, and registry-service AC identifiers renumbered to `AC-N.M` under their governing FRs with thematic NFR categories.

## 1.2.0 — 2026-09-13

Specification authoring safety and access-boundary release.

### Added

- First creation of a missing canonical Markdown specification file is stopped once with `ELICITATION_REQUIRED`, a machine-readable skill target, and no filesystem or graph mutation; the exact write can be retried after elicitation.
- Real MCP BDD coverage exercises the running server across restart, retry, lock contention, feature-file, noncanonical-path, refusal-replay, and no-side-effect cases.

### Fixed

- Read selectors are stripped consistently for every read-only MCP path, and rejected access targets are named in the error.

## 1.1.0 — 2026-09-05

Agent UX and error-hygiene release.

### Added

- Direct specification reads through `read`, `grep`, and `glob` now fail with `SPEC_READ_REDIRECT` and bounded recovery guidance to `spec_documents`, while mutating and executable paths remain `RAW_SPEC_WRITE`.
- `spec_documents(action: "read", readForEdit: true)` returns exact document content together with its SHA-256 digest, byte count, and headings.
- `spec_patch` accepts an omitted root fingerprint and binds the live graph snapshot; supplied stale fingerprints still fail closed with an opaque root-mismatch cause.
## 1.0.0 — 2026-09-05

Promotes the bounded 10-tool MCP surface and transactional `spec_patch` authoring path to the stable major release.

### Changed

- Published the stable 10-tool surface: 9 bounded read-only tools and one transactional `spec_patch` tool.
- Preserved bounded entity, graph, document, evidence, and Markdown queries with pagination, projections, cursors, and traversal limits.
- Promoted the v0.10.2 safe-authoring and release-integrity proof to v1.0.0 with exact archive and commit-bound attestation evidence.
## 0.10.2 — 2026-09-05

Consolidates safe specification authoring into a single closed `spec_patch` tool with `dryRun` preview and atomic transaction semantics, eliminating the separate proposal and application lifecycle.

### Changed

- Replaced public tools `spec_propose_patch` and `apply_proposed_patch` with a single closed `spec_patch` tool (`specPatch` operation, `intent` discriminator).
- Consolidated tool surface to exactly 10 tools: 9 read-only tools and 1 mutating tool (`spec_patch`).
- Default `dryRun: true` (or omitted) performs pure in-memory preview with bounded unified diff and resulting-spec validation with zero filesystem modifications.
- Explicit `dryRun: false` compiles the internal proposal, verifies snapshot fingerprint and document preimages under exclusive spec lock, and executes atomic commit via same-filesystem staging and rename swap.
- Removed public proposal IDs, proposal hashes, expected document arrays, and the string `approval: "approve"` parameter from client input schemas.
- Hard cut on all 38 superseded tool names: calls return standard protocol error `-32602` without custom migration hints or backward-compatibility fallbacks.

## 0.8.2 — 2026-09-04

Corrective release unifying specification validation and diagnostics inspection into one task-oriented branch with self-describing `oneOf` input schemas.

### Changed

- Replaced overlapping `spec_inspect` branches `specValidation` and `diagnostics` with a single unified `validation` branch returning overall validation verdict (`VALID`/`INVALID`), scope counts (`errors`, `warnings`, `info`, `total`), and filtered diagnostics.
- Validation verdict and scope totals are computed pre-filter across all diagnostics in the resolved scope (`corpus` or `specifications`), while `severities`, `codes`, and `paths` filters affect only the returned `items` and `counts.matched`.
- Every discriminated `oneOf` branch across consolidated tools exports an explicit `title` (`<discriminator>: <variant>`) and `description`, and discriminator properties carry instructions guiding branch selection.

### Removed

- Removed `specValidation` and `diagnostics` check branches from `spec_inspect` and excised `validateSpec` from kernel query operations without backward-compatibility shims.

## 0.8.1 — 2026-09-04

Consolidated 11-tool surface minor: 49/38 tools cut to 11 task-oriented tools with discriminated branches, zero compatibility shims, and fail-closed surface blast limits.

### Fixed

- Ordinary shell command text is no longer treated as a filesystem target by the specification access gate; explicit spec references and indeterminate direct paths remain fail-closed.
- Root-fingerprint conflicts now carry a typed cause and bounded recovery with opaque root identities, preflight guidance, and no physical paths.
- Candidate package, manifest, and deterministic tar modes are canonical across platforms: 0755 under bin/ and 0644 elsewhere; added Windows/Ubuntu capture-and-compare CI.

### Removed

- Hard-cut of 27 superseded tools without backward-compatibility shims: all legacy read, navigation, and mutation facade tools excised from runtime discovery and handlers.
- Release-stage abstraction (`OMP_SPEC_KIT_STAGE`): single 11-tool surface with no compatibility stages.

### Added

- Consolidated 11 tools: `mcp_preflight`, `spec_catalog`, `spec_entities`, `spec_graph`, `spec_documents`, `spec_inspect`, `spec_tasks`, `spec_evidence`, `spec_markdown`, `spec_propose_patch`, `apply_proposed_patch`.
- Discriminated `oneOf` input schemas with `additionalProperties: false` and strict validation rejecting cross-branch and unknown fields.
- Authoritative domain type dictionary via `spec_catalog(view: "types")` returning 15 entity kinds and 7 edge types.
- Fail-closed surface blast measurement script (`scripts/measure-mcp-tool-blast.mjs`) verifying <= 25,499 bytes catalog size, <= 2,000 description characters, and zero retired tool names.
- Deterministic in-memory mutation testing gate (`scripts/check-tool-surface-mutations.mjs`) requiring zero surviving mutants.
## 0.7.0 — 2026-09-04

Hardened safe-authoring minor for OMP 18.0.11. Same 49-tool surface as v0.6.0; no tool added or removed.

### Added

- Windows read selectors are a documented gate feature: `:1`, `:1-2`, `:1+2`, `:1-`, `:1..2`, comma lists, `L`-prefixed numbers, `:raw`, `:conflicts`, and `raw:<range>` / `<range>:raw` combos. Selectors strip only for `read`; `write` and other mutators receive no stripping. `:0` and malformed selectors fall through to normal containment.
- Execution-payload specification guard: recursive inspection of `code` and `command` values for an obvious `.specs` path segment, blocked with `RAW_SPEC_WRITE` for eval, context-mode, and shell calls. Lexical guard, not a shell parser; dynamically assembled paths are an explicit non-goal.
- `spec-mcp-access-gate` FR-8/FR-9 with AC-8.1/AC-9.1, requirements trace, and BDD `read-selectors` / `execution-edges` matrices (now with `L`-prefix, list, and nested-payload cases).

### Fixed

- `src/adapters/document-service.js` reported `plugin: "0.5.0"`; now follows the package version (`0.7.0`).
- `spec-mcp-access-gate` README and FILE_CHANGES no longer reference deleted `audit-reports/` paths; they point at `docs/validation/release-status-v0.6.0.json` and pinned OMP sources.
- `spec-mcp-access-gate` TASK-5/TASK-6 headings use canonical `TASK-N:` form so status transitions parse.
- `toolContractsForStage` accepts the `v0.7.0` stage alongside `v0.6.0`; launchers, MCP server, classifier default, and dogfood accept `v0.7.0` with `v0.6.0` retained for backward compatibility.

### Removed

- Local-only `audit-reports/` (13 tracked files), reference `package/package.json`, and the unconnected `src/hooks/skill-gate.js` + `tests/enforcement/skill-gate-live-omp.test.mjs` prototype pair. No runtime, build, or CI input referenced them.

## 0.6.0 — 2026-09-02

Safe-authoring release for OMP 18.0.11 (shipped; changelog entry recorded retroactively in 0.7.0).

- Single 49-tool MCP server with enforcement-only extension; proposal-first mutations with CAS, atomic apply, and rollback.
- Strict `.specs` access gating for non-MCP reads, searches, enumeration, shell, edits, and writes.
- Published release proof: `docs/validation/release-status-v0.6.0.json`.

## 0.5.4 — 2026-09-02

Corrective release: accurate evidence and navigation release notes.

- Generates release notes for the actual additive v0.5 27-tool surface instead of the superseded ten-tool text.
- Keeps published candidate, archive, evidence, and tag identities in the release receipt.

## 0.5.3 — 2026-09-02

Corrective release: clean-checkout publication and deterministic E2E proof.

- Tracks the repository-owned evidence fixtures required by archive verification.
- Makes installed-version assertions follow the package version instead of a stale literal.
- Gives the complete tool-E2E staged scenarios a bounded runtime in CI.

## 0.5.2 — 2026-09-02

Corrective release for the v0.5 evidence and navigation surface.

- Tracks the repository-owned passing, failed, and incomplete evidence fixtures required by the complete tool-E2E matrix and release archive smoke.
- Fixes clean-checkout release verification so the official GitHub workflow can build, attest, and publish the exact candidate archive.


## 0.5.0 — 2026-09-01

Evidence and navigation release candidate for OMP 18.0.11.

- Adds an additive 27-tool direct MCP surface: the v0.4.1 ten-tool compatibility profile, 15 bounded navigation/validation tools, and get_test_result plus get_scenario_trace.
- Keeps evidence storage and parsing repository-owned, with SHA-256 source identity and graph/scenario binding that rejects stale passing evidence after corpus mutation.
- Verifies passing, failed, incomplete, unknown, invalid-input, safe-authoring apply, and stale-conflict paths against a disposable real specification corpus.
## 0.4.1 — 2026-09-01

Corrective safe-authoring release for OMP 18.0.11; v0.4.0 is superseded because the normal shipped launcher exposed the historical eight-tool profile unless an ambient stage variable was injected.

### Fixed

- Shipped POSIX and Windows launchers select the v0.4.1 ten-tool surface themselves; OMP extension discovery and direct server startup also default to v0.4.1 when no stage override is present.
- Added an exact-release-archive smoke that extracts the candidate archive, unsets OMP_SPEC_KIT_STAGE, OMP_SPEC_KIT_PACKAGE_ROOT, and OMP_SPEC_KIT_ROOT, exercises JSON-RPC, and rejects unsolicited stdout.
- Release verification now runs release-integrity BDD, verifies GitHub artifact attestations with gh attestation verify, binds distribution evidence to the peeled tag commit, and compares existing releases against the peeled tag commit rather than GitHub targetCommitish metadata.

## 0.4.0 — 2026-09-01

Published safe-authoring release for OMP `18.0.11`; v0.3.2 remains the read-only predecessor.

- Keeps the eight bounded read tools and adds exactly two proposal-first tools: `propose_patch` and `apply_proposed_patch`.
- Adds deterministic proposal preview, approval-bound apply, document-level CAS, replay-safe receipts, rollback-on-failure, and strict `.specs` access gating.
- Verifies a provenance-bound 45-document corpus, installed OMP manager execution, lifecycle install/upgrade/rollback producers, Docker BDD, nine closed MRI receipts, and digest-bound GitHub release assets.
- Published release proof: `docs/validation/release-status-v0.4.0.json`.

## 0.3.2 — 2026-08-28

Honesty follow-up on the public v0.3.1 release. Upgrade from v0.3.0 and rollback to v0.3.0 remain required.

### Fixed

- Release receipts for the GitHub Actions transaction, evidence honesty, and schema containment now require real producers; local runs omit those cells instead of inventing a pass.
- Rollback now proves the project tree hash is unchanged, the same way upgrade already did.
- Published GitHub release files are attested: the archive, candidate manifest, and evidence record.

## 0.3.1 — 2026-08-27

First public corrective release after the v0.3.0 MCP project-root defect.

### Fixed

- MCP package launch now preserves the active OMP project cwd rather than forcing package cwd.
- Invalid JSON-RPC request objects receive terminal `-32600` responses.
- Candidate verification binds package tree/archive bytes, peeled tag, Cucumber messages, public safety, lifecycle, and requirement receipts.

### Advisory

- v0.3.0 MCP results are superseded for the active-project-root defect; see `docs/advisories/v0.3.0-mcp-root.md`.


## 0.2.0 — 2026-08-23

Read-only specification kernel: parse, identity, graph, and bounded query over a repository's `.specs` corpus.

### Added

- `src/kernel/**` (shipped as `dist/kernel/**`): role-aware Markdown/Gherkin parsers (FR/AC/TASK definitions in owning documents only), lossless duplicate election, typed edge resolution, conservation invariants, complete GLFM heading/anchor/link inventory with collision-safe `glfm-anchor@1` allocation, eight-operation fail-closed query service (`inventory`, `getNode`, `findNodes`, `getEdges`, `trace`, `diagnostics`, `overview`, `markdownInventory`) with fingerprint-bound cursors, and a contained filesystem reader that refuses symlinks/junctions before any content read.
- Kernel Docker BDD suite: real-corpus determinism (60 docs / 48 FR / 725 headings / 431 links vs an independently captured manifest), adversarial anchors, duplicate election, typed diagnostics, fail-closed envelopes, junction refusal, pagination bounds.
- v0.2.0 lifecycle evidence: `docs/validation/distribution-lifecycle-v0.2.0.md` (payload digest `e7106747…c1e`).

### Fixed

- Parser correctness from adversarial review: underscore-preserving heading anchors, `mailto:` autolinks, empty inline destinations, fragment-only self-links, absolute structured-field spans, Setext 1+ underlines, post-fence indented code, junction refusal before read, `INVALID_PARAMETER` page bounds.

### Not in this release

- MCP projection (v0.3), authoring/mutation (later). `spec_inventory` v0.1 behavior is unchanged apart from the version constant.

## 0.1.0 — 2026-08-23

First installable release: one OMP marketplace, one plugin package, one extension entry, one read-only tool.

### Added

- `spec_inventory` — bounded, read-only inventory of direct `.specs` children in the active project: lexical order, canonical 15-document accounting, hard caps (200 specs / 100 diagnostics), symlink/escape refusal, abort support, zero writes.
- `.omp-plugin/marketplace.json` root catalog with the single `omp-spec-kit` plugin entry (`./plugins/omp-spec-kit`, `0.1.0`).
- Plugin guidance: `skills/spec-inventory/SKILL.md` and `commands/spec-inventory.md`.
- Deterministic build (`scripts/build-plugin.mjs`) with committed, hash-manifested `dist/` payload; closed validators for catalog, package, and release consistency (`scripts/verify-*.mjs`).
- Docker-only Cucumber suite (`scripts/docker-bdd.sh`): 17 scenarios / 105 steps, including read-only byte-preservation, bounds/conservation, failure containment, symlink-swap refusal, strict request rejection, and built-extension registration/execution.
- GitHub Actions `verify` (PR/push) and tag-gated `release` workflow with idempotent, commit-bound publishing.

### Evidence

- Installed lifecycle bound to release commit `a959a1af3abeb1fc61eefda48b011a6470a6d621`: clean install → fresh-session invocation (`pluginVersion 0.1.0`, `status ok`) → uninstall (fresh-session tool absence) → exact-candidate reinstall → re-invocation; user-owned bytes preserved throughout. See `docs/validation/distribution-lifecycle.md`.
- First release: prior-version upgrade/rollback is inapplicable by contract.

### Not in this release

- No graph/query kernel, MCP server, authoring, mutation, CAS, or write capability. These are separately gated stages (`ROADMAP.md`).
