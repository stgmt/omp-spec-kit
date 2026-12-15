# Requirements

Status: DRAFT

## R-1 — Orphan spec branches

Every canonical specification is an **orphan `spec-<slug>` branch of its project repository**. `.spec-kit.json` at the branch root binds `project`, `spec`, `repo`, and `branch`; the corpus is `.specs/<slug>/`. One repository may host specs of several projects; discovery is metadata-driven, not layout-driven. A work branch `spec-<slug>--<topic>` holds unmerged changes and is never indexed or projected. There is no shared default repository: an unbound project refuses spec operations until a binding exists.

## R-2 — Service-only writes

The only path that mutates a project's spec-<slug> branch is the registry service, committing through a dedicated bot identity. Direct human/agent pushes to those branches are rejected by repository rules (bot-only push ruleset). Separately, a managed product repo rejects `.specs/**` on its code branches via a required check — enforced per-repo once that project migrates. A break-glass admin path exists and is reported as drift.

## R-3 — Multi-user write safety

Concurrent write requests are serialized per project through the existing transaction layer. Every mutation request carries optimistic-concurrency guards (`expectedSha` / `repositoryRootFingerprint`); a stale writer receives `CONFLICT` and retries against fresh state. A spec-level claim (owner lease with TTL) reduces the frequency of conflicts for multi-session work.

## R-4 — Multi-tenant, multi-project support

One service instance serves many users, each with many projects, each project with many specs — each project bound to its own repository, whose canonical specs are orphan `spec-<slug>` branches. The `owner` segment is the tenant boundary: a caller's token resolves to an allowed `owner`/`project` scope set, and every request's `project` field (`owner/project`) is checked against it. Spec slugs are unique per repository; `.spec-kit.json` carries the project identity. The service keeps one bare mirror per repository credential and one lazy worktree per canonical branch; the kernel reads a materialised project corpus.

## R-5 — Remote agent surface (MCP)

AI agents reach the registry only through the hosted MCP endpoint in the compose stack, over HTTPS, served by the official `@modelcontextprotocol/sdk` Streamable HTTP transport (stateless mode). The locally spawned stdio MCP server is retired for managed projects: the plugin's `.mcp.json` points at the remote endpoint (`type: "http"` — verified against the pinned OMP schema), and product checkouts on non-specs branches contain no `.specs/` to serve locally anyway.

## R-6 — Human/non-dev entry point (optional YouTrack app)

Humans and non-developer agents read specs and propose changes through the YouTrack Spec Graph app. The app is an optional integration served by the YouTrack connector, which consumes the registry's public MCP contract with a registry-issued credential and calls `POST /mcp` on the user's behalf. The registry has no YouTrack-specific entry point and keeps working when YouTrack or the connector is stopped. Proposal-level edits return the existing preview (diffs + `proposalHash`) so the UI shows what will change before apply.
## R-7 — Registry-owned access and tenant scoping

Consumers never receive git credentials or filesystem access — the envelope is the whole interface. The registry owns authentication: principals (login, one of the roles owner/writer/reader, project scopes and revocation state), their grants and registry-issued bearer tokens stored in SQLite as SHA-256 hashes with revocation and optional expiry (FR-20). Registry auth requires SQLite and fails closed without it; JSONL is never an auth fallback. Tokens are resolved locally on every request, with no external identity-provider call; unknown, revoked or expired tokens are refused, a token inherits its principal's current role/scopes, and revoking a principal revokes all of its tokens. Owner-only administration issues, rotates and revokes principals/tokens and is audited without clear token values; a locally supplied bootstrap owner credential seeds access and is not revived by the same value after revocation/expiry. The authenticated principal login is recorded in claims, commit trailers and the access log — the asserted-identity trust model is retired. No auth configuration → the service refuses to start; a stopped YouTrack connector cannot fail registry authentication. External YouTrack identity verification and the exchange of a YouTrack user into a registry principal/token belong to the YouTrack connector (R-11); YouTrack Hub introspection and group-derived roles are retired from the registry.
## R-8 — Deployment as compose stack

The service, its worktree volume, and its metadata store (SQLite file volume) deploy as one docker-compose stack. A fresh `docker compose up` against configured project repos yields a working registry without YouTrack or the connector.

## R-9 — Spec↔code linkage via service state

Because specs no longer travel in code branches, "which spec version does this code implement" is answered by service state, not a committed file: the publish ledger (`slug → version → digest → commit`) plus the registry index make the relationship a queryable fact (MCP + YouTrack view). A consumer-side pin file is deliberately absent in v1 — the only read path is the service, so a local pin would have nothing to resolve against; it returns later as an export artifact if external consumers appear (backlog).

## R-10 — Availability model

Consumers deliberately have no repository access, so their read availability is the service itself — a service outage is a read outage for them (accepted in v1, recorded as a risk). The **operator** retains the ultimate fallback: cloning the bound project repositories always yields the full corpus.


## R-11 — Boundary: no YouTrack dependency in the registry core

The registry core knows only its own specifications, storage, access model and the project Git repositories. YouTrack is an optional integration: the YouTrack connector consumes the public MCP/HTTP contract with a registry token and owns projection, schema provisioning, the app bridge, tenant YouTrack bindings and user onboarding. No YouTrack configuration, code, table or endpoint exists in the registry; disabling YouTrack or its connector has no effect on registry startup, authentication, reads, writes or publication. The connector is deployed behind a separate compose profile and is never a dependency of the registry service.
