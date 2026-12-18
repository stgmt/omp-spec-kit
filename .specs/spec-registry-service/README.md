# Spec Registry Service

Status: DRAFT

Process-Model: required

> **Single source of truth — storage location.** A specification lives only on an orphan `spec-<slug>` branch of **its own project repository**; there is no shared or default specs repository. `stgmt/spec-database` is archived and is not a source of truth; `stgmt/omp-spec-kit` holds only spec-kit's own specs. Authoritative record: `docs/decisions/spec-per-branch-2026-10-31.md` in `stgmt/omp-spec-kit`; normative requirements: R-1 and R-4 of this specification.

Centralized, multi-tenant specification registry hosted by the operator: a canonical specification is an **orphan `spec-<slug>` branch of its project repository**, with `.spec-kit.json` at the branch root and the corpus under `.specs/<slug>/` — many users, many projects per repository, many specs per project. Consumers get **no repository access at all** — not even read clones. All access is centralized through the HTTPS MCP surface: AI agents and integrations use registry-issued bearer tokens; the optional YouTrack app reaches the registry only through the YouTrack connector, which is itself an MCP client. Writes go only through the service, which wraps the existing kernel. Deployment is a docker-compose stack whose registry core does not depend on YouTrack.

This specification owns: the per-spec orphan-branch model, the centralized write path and its exclusivity rules, multi-project mounting, registry-issued access and grants, the remote MCP surface, the registry's boundary with optional integrations, claim/ownership semantics, and the core compose deployment shape.

It does not own: kernel document semantics (inherited), the plugin's OMP host-side access gate (`spec-mcp-access-gate`), YouTrack projection internals (`youtrack-visualization`), or YouTrack app delivery and setup (`youtrack-spec-delivery`).

## Public states
- **DONE (4.1.3):** access code aligned to this spec (registration grants nobody scope, bootstrap is always owner, role refusals are `FORBIDDEN_ROLE`, token rows carry no role/project snapshots); BPMN/DMN traces now cover all FR/NFR/AC/US/UC/R/DEC with verified DMN row bindings and conditions on every gateway flow.


- **DONE (phase 1 + TASK-11):** service core (mount manager, `POST /mcp` on the official MCP SDK, write path with bot-pushed commits, `node:sqlite` store, `/registry` + `/drift`, coalescing sync), compose stack.
- **DONE (4.1.0):** registry-issued principals, grants and tokens (FR-20) replace YouTrack-backed authN/Z with group-derived roles; tokens inherit their principal's role/scopes, principal revocation cascades to all tokens, and owner administration is audited. Registry auth requires SQLite and fails closed without it. The YouTrack provider, IdP/onboarding/projection code, tables, routes and configuration are removed from the registry core (FR-21); YouTrack is an external optional connector.
- **DONE (TASK-7):** managed projects resolve `omp-spec-kit` to the stack endpoint (`type: "http"`) through an OMP-native definition that wins over the plugin's local declaration; the shipped payload keeps stdio for unmanaged checkouts (`config/omp-managed.mcp.json.example`, `scripts/probe-managed-remote.mjs`).
- **NEXT:** move the separate YouTrack connector to its own repository/process if it is still needed; the registry core keeps only its public MCP/HTTP contract with registry-issued credentials.
- **DONE (3.0.0):** `spec_branch` creates orphan canonical/work branches and merges unmerged work under the project lock; `GET /status` and `mcp_preflight.setup` report setup-required per project.
- **DONE (3.0.0 migration):** omp-spec-kit's 10 specs live on orphan `spec-<slug>` branches of `stgmt/omp-spec-kit`; `main` carries no `.specs/` — code gates run against the frozen fixture and the live corpus is checked through the registry (`npm run check:corpus:remote`).
- **LATER:** external consumer pins (TASK-15), external-consumer spec packs (registry Option B/OCI).

## Documents

[Process](spec-registry-service-process.bpmn) · [Decisions](spec-registry-service-decisions.dmn) · [Stories](spec-registry-service-user-stories.feature) · [Use cases](spec-registry-service-use-cases.feature) · [Research](RESEARCH.md) · [Requirements](REQUIREMENTS.md) · [FR](FR.md) · [NFR](NFR.md) · [AC](ACCEPTANCE_CRITERIA.md) · [Design](DESIGN.md) · [Tasks](TASKS.md) · [Files](FILE_CHANGES.md) · [Changelog](CHANGELOG.md) · [Fixtures](FIXTURES.md) · [Schemas](spec-registry-service_SCHEMA.md)

Local IDs become qualified outside this directory, for example `spec-registry-service:FR-3`.
