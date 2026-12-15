# Design

Status: DRAFT

## Architecture

```
 humans, agents ──registry token──> spec-registryd (node)   [compose service]
                                      ├─ same JSON-RPC envelope as the MCP server
                                      ├─ kernel: compile → validate → commitDocuments
                                      ├─ mirrors: repo -> bare mirror; spec -> worktree
                                      ├─ corpus: per-project materialised read root
                                      ├─ store: claims, publish ledger, access log, principals, token hashes
                                      ├─ auth: registry-issued token → principal (resolved locally)
                                      └─ only outbound network: git push (bot)
                                                 │ git push (bot)
                                                 v
                               spec-<slug> branch — .spec-kit.json + .specs/<slug>/

 optional separate process/profile:
 YouTrack app ──> youtrack-connector ──MCP + registry token──> spec-registryd
                        │
                        v
                    YouTrack (cards, schema, app bridge, user onboarding)
```

## Spec branch layout

- A canonical specification is an **orphan `spec-<slug>` branch of its project
  repository**. `.spec-kit.json` at the branch root is the binding record:
  `{schema, project, spec, repo, branch, createdAt, owner, demo?}` — `demo: true` is the immutable marker for a demo specification. The corpus lives
  under `.specs/<slug>/` at the branch root; no `<owner>/<project>` prefix.
- A repository may host specs of several projects. The branch name is not
  enough to identify the project: discovery reads `.spec-kit.json` from every
  `spec-*` branch and rejects a mismatch between metadata, ref, and repository
  with `SPEC_BINDING_INVALID`.
- A work branch `spec-<slug>--<topic>` is unmerged work. It is created from the
  canonical branch, never indexed, published, or projected. `spec_branch merge`
  verifies that every changed path is `.spec-kit.json` or `.specs/<slug>/**`,
  merges the work ref under the project write lock, pushes the canonical branch,
  and deletes the work branch.
- There is no shared default repository. A project without an active binding
  refuses spec operations with `SETUP_REQUIRED` / `REPO_BINDING_REQUIRED`.
- **Migration (historical)**: `scripts/migrate-specs-to-branches.mjs` converted the retired 2.x
  `<owner>/<project>/.specs/<slug>/` layout (historical, retired) into one orphan branch per spec,
  idempotently and without rewriting existing branches.

## Service internals

- **Reuse**: `ProposalCompiler` (ops → preview + proposalHash),
  `commitDocuments` (journal + rollback), `acquireLock` (per-project write
  serialization), kernel graph build/validation, `specificationDirectoryDigest`,
  `detectSecret`, the read ops and `spec_patch` tool contracts.
- **New**: `src/service/` — HTTP transport, repository bindings, bare mirrors,
  lazy per-spec worktrees, a materialised project corpus, registry access
  (principals, token hashes, grants), claim store, ledger store, drift reporter, `spec_branch`.
- **Storage**: one bare mirror per bound repository under `clones/<repoKey>/`;
  one worktree per canonical branch under `worktrees/<branch>/`; the kernel
  reads a project corpus assembled from each canonical branch's
  `.specs/<slug>/` tree under `projects/<owner>__<project>/`. The kernel rejects
  symlinked roots, and a project spans several branches, so the corpus is
  materialised instead of linked.
- **Write path**: `spec_patch` applies to the materialised corpus, copies the
  target spec tree into its worktree, commits as the bot, pushes
  `HEAD:refs/heads/spec-<slug>`, refreshes the corpus, then publishes. A write
  succeeds only after the push is confirmed; a failed push leaves the worktree
  ahead and reconciles on retry/boot.
- **Transaction artifacts must not be committed.** The lock
  (`.specs/.omp-spec-kit-write.lock`) and staging dir
  (`.specs/.omp-spec-kit-staging/`) live in the materialised corpus, not in a
  worktree; the worktree copy contains only the spec tree.
- Commit metadata: bot author + trailers `Spec-Author: <identity>`,
  `Spec-Request-Id: <requestId>` — git log stays the audit trail.

## Authority split (D1+D3)

- **Git owns**: spec content, `Status:`/`Version:` authored fields, history.
- **Service owns** (SQLite): bindings and sealed credentials, claims
  (spec → holder → TTL), publish ledger (spec → version → digest → commit),
  access events.
- Rule: fields git can express live in git; fields git cannot express live in
  the service. The service re-projects README/status into its index on every
  commit.

## Concurrency semantics

- Request → auth → claim check → compile with
  `expectedSha`/`repositoryRootFingerprint` → `commitDocuments` under the
  project write lock → copy into the spec worktree → push. Stale base →
  `CONFLICT` (retryable — existing protocol).
- `spec_claim(spec, ttl)` / `spec_release(spec)`: soft lease; expired lease
  auto-releases. Claims name the authenticated registry principal login (FR-7). Non-holder
  writes without `force` are hard-denied (`CLAIM_HELD`); `force` is owner-only —
  a non-owner `force` is hard-denied, an owner `force` proceeds and is logged.
- `spec_branch` create/merge/delete and `spec_patch` share the same per-project
  write lock, so a merge never races a document write.

## Transports

- **MCP for all clients — one access point**: Streamable HTTP `POST /mcp`,
  served by the official `@modelcontextprotocol/sdk` in stateless mode. Same
  tool contracts and envelope. `tools/list` is filtered by role: readers see
  read tools plus `spec_registry`/`spec_drift`; writers add
  `spec_patch`/`spec_claim`/`spec_release`/`spec_branch`; owners additionally
  may `force`. The YouTrack app reaches the registry through the YouTrack connector (below), which is itself an MCP client authenticated by a registry-issued token.
- Local stdio MCP remains for unmanaged/offline checkouts; the shipped
  `.mcp.json` uses the remote endpoint for managed projects.

## Multi-tenant project model

Each project is bound to its own repository. One repository may host specs of
several projects; each spec branch names its project in `.spec-kit.json`.

```jsonc
// config/projects.json
{
  "projects": [{ "id": "stgmt/omp-spec-kit" }],
  "bindings": [
    {
      "project": "stgmt/omp-spec-kit",
      "repoUrl": "https://github.com/stgmt/omp-spec-kit.git",
      "tokenEnv": "SPEC_REGISTRY_REPO_TOKEN"
    }
  ]
}
```

Boot: seed bindings → clone/fetch each mirror → discover canonical spec branches
→ materialise each project corpus → build the kernel graph per project. Sync
fetches every mirror on an interval and rebuilds only when a branch tip moved.
Protocol carries `project` on every call; absent → caller's tenant default.

Rejected alternatives (retired, superseded by spec-per-branch-2026-10-31): one shared specs repository (single point of failure and
a second source of truth next to the product), per-user branches (index would
need N-branch aggregation), one flat spec pool without project metadata (loses
the tenant boundary).

## Tenancy & access model

The registry is **operator-hosted**, but the canonical bytes live in each
project's own repository. Consumers hold zero git credentials and never clone —
the JSON-RPC envelope is the entire interface. An external tenant may bind its
own repositories; its specs never land in the operator's repositories. Access
is granted to its principals by the registry owner, not derived from an
external identity provider.

| Consumer | Surface | Credential | When |
|---|---|---|---|
| Agent | `POST /mcp` | registry-issued bearer token | every read/write |
| YouTrack connector | `POST /mcp` (as an MCP client) | registry-issued token for its principal | projection reads and writes, token exchange |
| Git host | `git push` from the service | per-repository sealed token | write path, publish tags |

## Access state

The service store (SQLite) holds principals and grants — login, role, allowed
project scopes, revocation — and token records: the SHA-256 hash of the bearer
value, its principal, issuance time, optional expiry and revocation. The clear
token is returned once at issuance and never stored, logged or audited.
Authentication is a local lookup (hash → non-revoked/non-expired token → active
principal → current role and scopes); it never calls a network service. A token
has no independent grant, so changing a principal's grant applies immediately;
revoking a principal revokes all of its tokens, and rotating a token issues a
replacement and revokes the previous id atomically. Registry access requires
SQLite and fails closed without it; the JSONL store is never used for auth.

Owner-only HTTP administration (`POST/GET/DELETE /access/principals`,
`POST/GET/DELETE /access/tokens`, `POST /access/tokens/:id/rotate`) performs all
principal/token mutations and audits each mutation with actor, operation and
result (target login/token id), never with the clear token. Local bootstrap uses
a locally supplied owner credential and seeds an owner principal and token when
present; it is not revived by the same value after revocation/expiry, rotates
with a new value, and its removal revokes the bootstrap token while keeping the
principal and normal tokens. Existing SQLite token rows are migrated by seeding
one principal per login from the newest token.

## Boundary: optional YouTrack connector

YouTrack is an optional integration in a separate process and compose profile.
The connector owns the YouTrack URL, service token, app-bridge secret, group
mapping, projection schema and external-tenant YouTrack bindings; none of these
belong to the registry configuration, schema or code. The connector calls the
registry only through the public MCP/HTTP contract with its own registry-issued
principal, projects the corpus into YouTrack cards, serves the YouTrack app
bridge, and obtains registry tokens for YouTrack-verified users through the
owner-authorized administration contract after mapping them to a registry
principal. Stopping the connector or YouTrack leaves registry startup, reads,
writes, publication and already-issued registry tokens unaffected; there is no
projection call, YouTrack environment variable, YouTrack table or YouTrack
request path in `spec-registryd`.

## Decisions

## DEC-1: Registry owns its access credentials

Authentication must survive any external identity system being stopped. The
registry therefore owns principals, token hashes and grants, and resolves access
locally; external identity is an optional integration that maps to a registry
principal, never a dependency of the request path.

## DEC-2: YouTrack is an external connector, not a registry module

Projection, app bridge, YouTrack-group policy and external YouTrack bindings
change for YouTrack reasons, not for specification reasons. Keeping them out of
the registry image and process means YouTrack can be upgraded, disabled or
removed without touching registry startup, tests or availability.

## DEC-3: Integrations consume the public contract

The connector is an ordinary MCP client with a registry-issued token. There is
no internal call into registry modules, no projection hook in the write pipeline
and no YouTrack-specific route; freshness and retry are connector concerns.

## Retired

- YouTrack-backed authentication and group-derived roles/scopes (FR-8, NFR-SECURITY-1): replaced by registry-issued tokens (FR-20).
- App-bridge signature recognition and `X-Spec-User` handling in the registry: the app reaches the registry through the connector.
- External YouTrack IdP bindings and their tables in the registry store: owned by the connector.
- Tracker projection, schema provisioning and YouTrack environment in the registry: owned by the connector (`youtrack-visualization`, `youtrack-spec-delivery`).
