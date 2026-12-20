# Changelog

All notable changes to `omp-spec-kit`. Claims are limited to recorded evidence.

## 4.1.7 — 2026-12-20

### Added
- **Simplified project access for personal or trusted single-team deployments.** `auth.projectAccess: "all"` lets every valid, non-revoked token read and write every configured or self-registered project without per-project grants or a GitHub PAT for already registered repositories. The principal's stored grants are left untouched, new projects become visible immediately, and the default remains per-project `"grants"`. Token authentication, revocation, roles and owner-only administration are still enforced.

## 4.1.6 — 2026-12-20

### Fixed
- **A grant refusal is no longer diagnosed as a missing registration.** `PROJECT_NOT_ALLOWED` responses from catalog, status and other scoped reads no longer carry `causeCode: "PROJECT_NOT_REGISTERED"` or recommend `spec_repo register` with a repository token. A registry administrator can grant an existing project without a new token or re-registration.
- **Owner preflight respects project grants.** Asking about a registered project outside the principal's allowed set returns `ok: true` with `setup.required: true`, `setup.code: "PROJECT_SCOPE_REQUIRED"`, no action or command, `credential.repository: "not-evaluated"` and `mutationReady: false`. It reports no binding identity, root, registration owner or corpus facts and never opens the project's service. Grants and revocations take effect on the next call with the same token. Registration guidance remains for a genuinely unknown project only.
- **Release preflight no longer invokes removed YouTrack delivery scenarios.** The preflight script now runs the suites this repository still provides; the obsolete `test:delivery-live` command was removed with YouTrack core code in 4.1.0.

## 4.1.5 — 2026-12-18

### Changed
- **BPMN/DMN authoring UX from live E2E.** `bpmn-process-authoring` now ships a canonical minimal BPMN + DMN skeleton (complete DI, qualified `omp:trace`, `inputExpression`/`entry` shapes) and states the boolean-literal condition format that `bpmnCoverage` verifies.
- **Coverage findings in `spec_patch` preview.** A preview touching BPMN/DMN or README for a specification declaring `Process-Model: required` now includes `bpmnCoverage` findings instead of an empty `findings` list.
- **Fragment edits for XML/tool documents.** `spec_patch` accepts operation `replace_in_document` (`oldText`, `newText`, optional `replaceAll`) so one XML fragment (trace, condition, geometry) can be changed without resending the entire BPMN/DMN document.
- **Archive refusal fix hint is executable.** `INCOMPLETE_SPEC_GRAPH` now includes the caller's `project`, `requestId` and `dryRun: false` alongside `force: true`, so following the hint applies instead of previewing or failing.
- **createSpec title is discoverable.** The `createSpec` variant description names the optional top-level `title` field.

## 4.1.4 — 2026-12-18

### Added
- **Top-level requirements are graph entities.** `REQUIREMENTS.md` headings (`R-<n>`) now project to `REQUIREMENT` nodes (new entity kind, 20 kinds total), excluded from FR/NFR readiness counts, and `BPMN_TRACE` may now target `DECISION` and `REQUIREMENT` nodes — so process models can trace to design decisions and top-level requirements, not only to FR/NFR/AC/US/UC.

## 4.1.3 — 2026-12-18

### Added
- **DMN row identity and trace verification in the kernel.** A trace to `DMN-<n>#R<row>` now preserves the row number on the graph edge (`dmnRow`), decision-table nodes carry their ordered rule inputs, and `bpmnCoverage` derives the rule a flow condition selects (boolean-literal conjunctions over the table inputs, FIRST/UNIQUE semantics) and reports `DMN_FLOW_ROW_MISMATCH` / `DMN_FLOW_CONDITION_UNVERIFIABLE` instead of trusting the trace blindly.
- **DMN traces are projected.** `omp:trace` extension elements on a DMN decision or rule become `BPMN_TRACE` edges from the decision-table node (row-scoped where they sit on a rule), so DMN can trace back to requirements like BPMN elements do.
- **Gateway condition coverage.** At `Process-Model: required`, an exclusive gateway with multiple outgoing flows where a flow has neither a condition nor the gateway's default flow now yields `BPMN_GATEWAY_CONDITIONS_MISSING` instead of passing vacuously.

### Changed
- **Code aligned to the spec's access model.** Registering a project no longer widens the registrar's scope (owner grants are the only scope source); token rows no longer store role/project snapshots (legacy columns are seeded into principals once, then dropped); the bootstrap principal is always `owner` (a non-owner `SPEC_REGISTRY_BOOTSTRAP_ROLE` now fails startup); MCP role refusals return `FORBIDDEN_ROLE` instead of `INVALID_REQUEST` so agents can tell "no permission" from "malformed request".
- **`hosts:audit` covers DSH.** The audit now reports the DSH bundle version installed per profile and whether `OMP_SPEC_REGISTRY_URL`/`OMP_SPEC_REGISTRY_TOKEN` are configured in the DSH credential store (names only, never values); `--fix` explains the in-DSH install/credential steps it cannot perform from the CLI.

## 4.1.2 — 2026-12-17

### Fixed
- **DSH sessions now receive setup guidance in context.** The DSH session layer previously wrote missing-credential and MCP-row problems only to the host log, so an agent in DSH whose registry connection failed had no spec tools and no explanation. It now injects a deduplicated `SPEC_SETUP_REQUIRED` message naming the missing DSH credential-store keys (`OMP_SPEC_REGISTRY_URL`, `OMP_SPEC_REGISTRY_TOKEN`), the owner token-issue/rotate procedure and the restart + `/spec-kit-doctor` steps — matching the session-start warnings the other hosts already deliver.

## 4.1.1 — 2026-12-16

### Changed
- **Actionable missing-token guidance for agents and hosts.** Registry authentication failures now include a structured `nextAction` pointing the caller to the registry owner's principal/token administration API and the host environment variable; session warnings, DSH `/spec-kit-doctor` and the host installers name the missing variable and the same procedure. Stale instructions to obtain a token from the removed YouTrack Spec Service onboarding page were replaced with the registry-issued token flow.

## 4.1.0 — 2026-12-16

### Added
- **Registry-owned principals and grants.** Registry access now stores principals (`login`, role, project scopes, revocation) and binds each bearer token to its principal. A token inherits the principal's current role and scopes; changing a grant applies immediately, revoking a principal cascades to every token it holds, and rotating a token issues a replacement while revoking the old id atomically. Owner-only administration exposes `/access/principals` (create/update/list/revoke) and `/access/tokens` (issue/list/revoke/rotate); every mutation is audited with actor, operation and target, never with the clear token.
- **SQLite is required for registry access.** The service fails closed when `node:sqlite`/the SQLite store is unavailable and never falls back to JSONL for authentication. Existing SQLite token rows are migrated in place by seeding one principal per login from the newest token.

### Removed
- **YouTrack authentication, IdP, onboarding and projection code from the registry core.** The legacy `auth.mode: "youtrack"` provider, `/idp/*`, `/onboarding/token`, `/local/token` and projection routes, YouTrack-bound tables, `tenants`/`idpPolicy` configuration and tracker projection hooks were removed. Registry configuration accepts only `auth.mode: "registry"`; YouTrack remains an external optional connector. Registry startup, authentication, reads, writes and publication make no YouTrack calls.

### Changed
- Bootstrap env semantics: a revoked or expired bootstrap token is not revived by the same value, a new value rotates the bootstrap record, removing the env revokes only the bootstrap token, and the service refuses to start without a usable token. Registry docs, examples, compose and CI workflows were updated for registry-only deployment.

## 4.0.7 — 2026-12-11

### Added
- **DeepSeek Harness receives new stable GitHub releases automatically.** A Git-pinned profile checks for a newer release and asks the host plugin manager to install it while no agent is running. Existing file-based installations need a one-time migration to the Git source. Headless Docker E2E covers successful updates, hot reload, preserved settings, retained package contents and rejection of an invalid release candidate.

## 4.0.6 — 2026-12-11

### Fixed
- Make the recovery regression test hook executable on Linux so release verification exercises the intended Git failure.

## 4.0.5 — 2026-12-11

### Fixed
- **Codex routing preserves unrelated MCP tools while guarding the registry.** The current main-branch routing fix is included; missing or invalid guard configuration and a renamed registry endpoint now refuse specification calls until the guard is configured again.
- **Background publication keeps a stable project inventory.** A concurrent snapshot rebuild can no longer make an existing specification disappear from the publication scan; an unreadable inventory is reported as an error.
- **Concurrent previews no longer read a specification while it is being replaced or rebuilt.** Hosted reads, writes, branch snapshots and corpus refreshes coordinate access per project. A failed Git staging step restores the snapshot before waiting readers continue; if restoration fails, access returns `RECOVERY_REQUIRED` until it succeeds. The Git push still runs after the write lock is released. HTTP regressions exercise concurrent previews, writes and failed recovery.
- **The tool-surface mutation gate uses actual source mutations.** Independent worker copies and verified assertion failures replace the former synthetic receipt, which could count infrastructure errors as killed mutants. The historical cases remain an inventory, not a claim that each was independently mutated.

## 4.0.4 — 2026-12-08

### Fixed
- **The unit suite no longer reads the developer's real user configuration.** `npm run test:unit` now imports `tests/helpers/isolate-user-env.mjs`, which points `HOME`, `USERPROFILE`, `APPDATA` and `XDG_CONFIG_HOME` at a fresh temporary directory before test modules load. The `setup-warning` case that passed an explicit endpoint environment without a home used the machine's real `omp-spec-kit/config.json`, so a developer with a `stgmt/tokenplan` binding saw a false failure while CI stayed green. Product behavior is unchanged; this is test isolation only.

## 4.0.3 — 2026-12-08

### Fixed
- **Hosted calls select a project by Git repository again.** Ordinary hosted MCP calls may carry the canonical credential-free `gitRepository` identity. The server advertises the field, resolves exactly one active binding inside the caller's authorized scope, and fails closed with `GIT_REPOSITORY_NOT_FOUND` or `GIT_REPOSITORY_AMBIGUOUS`; an explicit `project` still wins and, when both are supplied, must match the same binding. Local stdio advertises the field but refuses it with `GIT_REPOSITORY_ROUTING_UNSUPPORTED` and points at `declaredWorktree`. This closes the 4.0.2 mismatch where the OMP/DSH adapters, their README and the session context sent a field the server rejected as `UNKNOWN_FIELD` — with no hint at the argument that would work.
- **A refused first `createSpec` no longer leaves an empty branch.** The scaffold is applied to the read root first; the canonical branch is created with the validated documents in a single initial commit only after `APPLIED`. The first-write elicitation refusal (`ELICITATION_REQUIRED`) therefore returns with no remote branch, and the retry publishes `.spec-kit.json` plus the full scaffold together. Previously the branch was pushed before the guard ran, leaving exactly the empty `.spec-kit.json` branch the incident reported. A `createSpec` that names a work-branch `topic` is now refused with a typed `INVALID_REQUEST` instead of dereferencing a branch that does not exist.
- **Legacy specifications can be archived with an explicit forced warning.** `archiveSpec` no longer requires the canonical Gherkin layout: archiving moves a spec read-only and does not write its content. When the graph is incomplete, `force: true` is required and the preview/result carries an `INCOMPLETE_SPEC_GRAPH` warning naming the unverified specs. Without `force`, the refusal is unchanged and now names the exact force call. Covered by the legacy archive test in `tests/authoring-migration.test.mjs`.

## 4.0.2 — 2026-12-07

### Fixed
- **One user-level project binding, keyed by Git origin.** The installer no longer writes `.omp-spec-kit/project.json` into the repository. It writes `repositories[<canonical git origin>] = { project }` to the shared `omp-spec-kit/config.json`. OMP, Claude, Codex, OpenCode and DSH all resolve the project through that one store; DSH's private `~/.agents/omp-spec-kit/projects.json` is no longer a routing source.
- **Legacy binding records are migrated and removed.** Installation, the first host call, DSH session creation and `/spec-kit-doctor` copy a repo-local record into the user config, then delete the file (and the old DSH store) only after the write succeeds. A conflicting existing binding is reported instead of overwritten.
- **No repo-local fallback remains.** A workspace without a Git origin or a user binding fails closed with `PROJECT_REQUIRED` and the installer or `/spec-kit-bind` instructions, instead of silently reading a stale repository file.

## 4.0.1 — 2026-12-07

### Fixed
- **DeepSeek Harness v4 session context is accepted again.** DSH session format v4 rejects the retired `{kind:"plugin",plugin:"..."}` wrapper; the injected project-context message now uses the namespaced `source.kind` `plugin:omp-spec-kit` that migrated sessions already carry. The DSH regression test asserts that exact kind.

### Added
- **DeepSeek Harness support ships inside `omp-spec-kit`.** The main package carries a generated `dsh/` layer and declares `dsh.bundle.patch` with `engines.dsh`, so installing or updating `omp-spec-kit` as a DSH profile bundle delivers the nine MCP tools, the `.specs` gate, project binding, runtime skills, and `/spec-kit-doctor`. Runtime skills are registered in each agent scope, so user-level copies do not shadow them. The `omp-spec-kit-dsh` package remains a deprecated compatibility wrapper.

## 3.8.3 — 2026-12-02
### Fixed
- **The setup warning now names the project the origin remote implies before prescribing a registry bind.** A workspace without `.omp-spec-kit/project.json` was told to run `spec_repo {"action":"bind"}` with a fine-grained PAT even when the project was already registered and bound. The advice now derives `owner/project` from `git remote get-url origin` (https/ssh/scp only) and sends the caller to `spec_repo {"action":"bindings"}` first; a bind call is prescribed only when the project is absent there. The `PROJECT_REQUIRED` refusal carries the same advice.
## 3.9.0 — 2026-12-06

### Added
- **DeepSeek Harness support now ships inside `omp-spec-kit`.** The main package carries a generated `dsh/` layer and declares `dsh.bundle.patch` with `engines.dsh`, so installing or updating `omp-spec-kit` as a DSH profile bundle delivers the nine MCP tools, the `.specs` gate, user-level project binding, runtime skills, and `/spec-kit-doctor` together. The layer inserts the `@deepseek-ai/dsh-mcp-client` Streamable HTTP row (`serverName: omp-spec-kit`, credential-templated URL and bearer token), reuses the upstream classifier on `tools/pre-execute`, and requires an explicit `project`/`gitRepository` because DSH cannot rewrite logged arguments. Bindings live in `~/.agents/omp-spec-kit/projects.json`, with read-only fallback to the upstream machine-wide config and the legacy repository record. Runtime skills are registered in the package and in each agent scope, so user-level copies no longer shadow them. `scripts/verify-package.mjs` now verifies the exact `dsh/` tree, manifest hashes, `exports`, `dsh`, and `engines.dsh`; `hosts/dsh/omp-spec-kit-dsh` remains a deprecated compatibility wrapper. Tests: `tests/dsh/*.test.mjs`; build/verify: `npm run build:dsh`, `npm run check:dsh`. Plan: `docs/plans/dsh-integration.md`.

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
- **A specification readiness gate decides what the corpus may contain.** `specReadiness(graph, spec)` (`src/kernel/readiness.js`) is a pure function over the graph: it reports the level reached — L0 scaffold, L1 requirements, L2 criteria and design — and the blockers that keep the specification from the next one. The ladder stops at L2 because that is where the corpus itself can prove a rung: execution evidence arrives through the evidence pipeline, not through a document, so it is reported as the task count rather than as a rung that can never be reached. It is exposed as `spec_inspect {"check":"readiness","spec":…}` and reported in every `spec_patch` preview as `data.readiness`, so the preview and the write answer with the same blockers. Task creation is admitted only on a specification at L2 or above and only when the task names a requirement that exists in that specification: the refusal is `SPEC_NOT_READY` (or `TASK_NOT_TRACEABLE` when only the link is missing) with the blockers in level order and a `fix` list of ready-to-call `spec_patch` intents whose first step adds the first functional requirement. A raw document operation that introduces a task heading in `TASKS.md` is refused with `TASK_DOCUMENT_BYPASS` (annotating an existing definition stays writable); `addBacklogTask` and `registerIncidentBacklog` are refused with `BACKLOG_FORBIDDEN`; a newly added scenario that carries neither `@featureN` nor `@AC-N.M` is refused with `SCENARIO_NOT_TRACEABLE` and both accepted tag shapes. The rule text and the refusal catalogue are one constant rendered into the `spec_patch`/`spec_inspect` descriptions and the MCP server instructions, the compiler is the only admission point (so stdio and the hosted service answer identically), and every refusal is written to the durable access log with the slug, code, level and blocker ids. `tests/readiness-gate.test.mjs` — 25 cases including a real stdio-versus-dispatch parity comparison; `tests/readiness-drift.test.mjs` fails when... (line truncated to 2000 chars)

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
