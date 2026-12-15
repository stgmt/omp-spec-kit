# Acceptance criteria

Status: DRAFT

## AC-1.1 — Specs live only on spec branches

**Given** a project repository, **when** a developer pushes `.specs/**` to `main` or any non-`spec-*` branch, **then** the push/PR fails the required check; canonical `.specs/<slug>/**` may exist only on a `spec-<slug>` branch whose `.spec-kit.json` matches the ref and repository, and only the service bot may push canonical branches.

## AC-2.1 — Write through service only

**Given** two agents hold edits to the same spec document, **when** both submit `spec_patch` with the same `expectedSha`, **then** exactly one commits; the loser receives `CONFLICT` with `retryable: true` and can retry against the new fingerprint.

## AC-7.1 — Claim discipline

**Given** a spec claimed by user A (lease active), **when** user B submits a write without `force`, **then** the service refuses with a claim-conflict error naming the holder and expiry; **when** the lease expires, **then** B may claim and write.

## AC-3.1 — Multi-project isolation

**Given** scopes `stgmt/a` and `acme/b`, each backed by its own repository and `spec-*` branches, **when** a request carries the workspace Git identity (`gitRepository`) without an explicit project, **then** exactly one active binding in the caller's scope must match — zero matches answer `GIT_REPOSITORY_NOT_FOUND`, several answer `GIT_REPOSITORY_AMBIGUOUS`, and no request falls back to a tenant default; **when** both `project` and `gitRepository` are present, **then** they must name the same active binding; **when** it names `project: "acme/b"`, **then** no branch, path, or slug outside `acme/b`'s binding is reachable from that call — and if the caller's tenant lacks `acme/b`, the call is refused outright.

## AC-8.1 — Remote MCP parity

**Given** an agent connected to the remote endpoint, **when** it invokes each of the nine read ops and `spec_patch`, **then** response schemas, field names, and error codes match the stdio contract exactly (same contract tests, transport swapped). Provenance fields legitimately differ: they disclose the service-side worktree root, not a local path.

## AC-13.1 — YouTrack app through the connector

**Given** a human edits a requirement in the YouTrack app, **when** the connector, authenticated by its registry-issued principal token, calls `POST /mcp` (`tools/call`) with a proposal intent on the user's behalf, **then** the response contains the same `documents` previews and `proposalHash` an agent receives on the same call, and apply without that hash is refused; the registry performs no YouTrack verification or YouTrack-specific request handling for that call.
## AC-15.1 — Compose boot

**Given** a host with per-project repository bindings + a service token, **when** `docker compose up` runs, **then** the service clones each bound project repository, discovers its `spec-<slug>` branches, rebuilds the index from their `.specs/<slug>/` trees, and reports ready; a read call against each project then succeeds. Boot duration is measured and recorded in the run evidence — the AC is the readiness outcome, not a latency bound.

## AC-16.1 — Operator fallback survives outage

**Given** the service stopped, **when** the operator reads the bound project repositories, **then** every canonical `spec-<slug>` branch carries a complete, self-consistent `.specs/<slug>/` tree (kernel validation passes offline). Consumers experience the outage as `UNAVAILABLE` — they hold no credentials that could reach the content directly, by design.

## AC-12.1 — Versioned read integrity (ledger)

**Given** spec `alpha@1.4.0` is published, **when** a read requests `version: "1.4.0"`, **then** returned content matches the recorded ledger digest for that version; a `version` unknown to the ledger fails closed.

## AC-10.1 — No silent drift

**Given** an admin break-glass pushes to a `spec-*` branch directly, **when** the service next syncs, **then** the commit appears in `/drift` output and the index is reprojected rather than silently accepted.

## AC-18.1 — Invalid branch metadata is visible

**Given** a repository with several `spec-*` branches, **when** one branch lacks readable `.spec-kit.json` or its metadata disagrees with the ref/repository, **then** discovery reports `SPEC_BINDING_INVALID` for that branch and does not list the spec, while valid branches stay readable.

## AC-19.1 — Work-branch merge is path-limited and audited

**Given** a canonical spec branch and its `spec-<slug>--<topic>` work branch, **when** the work branch changes a path outside `.specs/<slug>/**` or `.spec-kit.json`, **then** `spec_branch merge` returns `PATH_FORBIDDEN` and the canonical branch is unchanged; **when** it changes only allowed paths, **then** the merge lands on the canonical branch, the work branch is deleted, and the audit log carries the caller login.


## AC-20.1 — Registry-issued tokens authenticate locally

**Given** the registry has an owner principal, a writer principal scoped to one project, and a SQLite store, **when** an owner issues two tokens for the writer through the owner-only administration API and calls `POST /mcp` with one, **then** the call is authorized from the stored token hash and the principal's current role/scopes without any external identity-provider request, stored records contain only hashes and metadata (never the clear token), and the admin mutation is audited without the token value; **when** the principal's grants change, **then** the already-issued token immediately uses the new role/scopes; **when** one token is revoked or expires, **then** only that token is refused; **when** the principal's grant is revoked, **then** all its tokens are refused as unauthenticated; **when** the token's principal lacks the requested role or project scope, **then** the operation is refused as forbidden; **when** the service starts with registry auth on JSONL or without SQLite, **then** it fails closed instead of downgrading.

## AC-21.1 — Stopping YouTrack does not stop the registry

**Given** the default compose profile with no YouTrack service, YouTrack connector or YouTrack configuration in the registry stack, **when** `docker compose up -d` runs and a principal calls `initialize`, `tools/list` and a read or write tool on `POST /mcp` with a registry-issued token, **then** the registry starts healthy and serves the call successfully; the registry configuration accepts only `auth.mode: "registry"` and contains no YouTrack URL, service token, bridge secret, group-to-role mapping, `tenants` or `idpPolicy`; no registry request path makes an outbound call to YouTrack; `/idp/*`, `/onboarding/token`, `/local/token` and projection routes are absent, and the registry source/config contains no YouTrack authentication, IdP, onboarding or projection code.
