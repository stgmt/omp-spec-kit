# Non-functional requirements

Status: DRAFT

## NFR-AVAILABILITY-1 — Availability

Consumers have no repository access, so their read availability **is** service uptime — a service outage is a full read+write outage for consumers (accepted in v1; target "team hours", no 24/7). The operator retains the ultimate fallback: each bound project repository is clonable at all times.

## NFR-INTEGRITY-1 — Integrity

Every published spec version is digest-addressed and attested (existing release pipeline pattern). Any served spec can be re-verified against its digest from git alone — the service is not required to prove content.

## NFR-AUDITABILITY-1 — Auditability

`git log` on `specs` + `Spec-Author:`/`Spec-Request-Id:` trailers must answer "who changed what when" without the service database. The SQLite store is a cache of claims/ledger, never the only record of content change.

## NFR-PERFORMANCE-1 — Performance and read consistency

Single-writer serialization per project is acceptable: spec write volume is human-scale. Read ops must not wait on an in-flight write transaction **and must never observe mid-transaction files**: the service serves a cached graph snapshot rebuilt after each committed transaction (stale-read allowed, `baseSnapshotSha256` disclosed in the envelope). Serving straight from the worktree during a commit is a defect, not a tolerated race.

## NFR-SECURITY-1 — Security baseline (v1)

The endpoint is reachable beyond localhost (agents and third-party YouTrack instances) — TLS via the compose reverse proxy is required, not optional. **Authentication is YouTrack-backed; the service issues and stores no tokens of its own.** Two credential paths, both verified against the live YouTrack on every (uncached) request: (a) the app bridge — the YouTrack app backend authenticates with its own secret and asserts the user, and the service re-verifies that user via `GET /api/users/{login}`; (b) a user's YouTrack permanent token presented directly, verified via `GET /api/users/me`. Every request resolves `user → groups → tenant → allowed projects` plus a role (owner/writer/reader) before any operation runs. No anonymous access; no auth configuration → the service refuses to start. YouTrack unreachable → fail-closed (retryable `UNAVAILABLE`), never an unverified pass. `detectSecret` runs on every write (existing behavior, unchanged).

## NFR-OPERABILITY-1 — Operability

`docker compose up` from a clean host yields a working registry given only: repo credentials for the bot, project config, and the service token. Recovery from a dirty worktree is automatic (existing transaction recovery).

## NFR-COMPATIBILITY-1 — Backward compatibility

`spec-kernel@1` envelopes remain parseable; new `project` field is optional at the protocol level (server binds the caller's default project). Local stdio mode is kept for unmanaged checkouts.
