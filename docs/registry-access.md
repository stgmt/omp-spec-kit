# Registry-issued access

`auth.mode: "registry"` is the only authentication mode of the registry core. Every bearer token is issued by the registry, stored only as a SHA-256 hash, and checked locally on each request. The registry never contacts YouTrack to boot, authenticate, read, write or publish. YouTrack is an optional external connector and is not part of the registry service or its configuration.

Registry access requires the SQLite store. The JSONL store is a legacy/local fallback for unrelated tooling; it does **not** carry principals or tokens and the service refuses to start registry access on it. On Node without `node:sqlite` the service fails closed instead of downgrading to JSONL.

## Model: principals, grants and tokens

- A **principal** has a stable `login`, one role (`owner`, `writer`, `reader`) and a non-empty list of project scopes.
- A **token** is bound to a principal. It has no independent role or scopes: every request reads the principal's current role and scopes, so changing a grant immediately affects all of that principal's tokens.
- Revoking a principal revokes the principal **and all of its tokens**. Revoking a single token leaves the principal and its other tokens intact.
- Registering a project grants **nobody** scope, including the registering login: the project becomes usable only after an owner creates or updates a principal grant naming it.
- Issue, rotation, revocation and principal changes are owner-only and audited. Audit rows contain the actor, operation and result (target login/token id) and never the clear token.

### Single-team deployment: `projectAccess: "all"`

Per-project grants are the default for shared deployments. For a personal or trusted single-team server, set:

```json
{ "auth": { "mode": "registry", "projectAccess": "all" } }
```

Every valid, non-revoked token then sees every configured or self-registered project, including projects registered after startup. Its principal's stored `projects` list remains unchanged and is not consulted for project selection in this mode, so an agent does not need a GitHub PAT or a manual grant to open an already registered project. Authentication and roles still apply: missing, unknown, revoked or expired tokens are refused; readers cannot write; writers cannot use owner-only administrative routes or forced operations; unknown roles are refused. New repository registration and owner administration still require the appropriate role and credential. Omit `projectAccess` (or set `"grants"`) to keep per-project grants.

## First start

Generate an owner bootstrap credential and pass it to the service. It is an operator-local secret, not a YouTrack token.

```bash
export SPEC_REGISTRY_BOOTSTRAP_TOKEN="$(openssl rand -base64 32)"
export SPEC_REGISTRY_BOOTSTRAP_LOGIN="owner"          # optional, default owner
export SPEC_REGISTRY_BOOTSTRAP_ROLE="owner"           # optional; if set it must be owner — the bootstrap principal is always an owner
export SPEC_REGISTRY_BOOTSTRAP_PROJECTS="acme/specs"  # optional, defaults to every configured project
```

`projects.json`:

```json
{
  "projects": [{ "id": "acme/specs" }],
  "bindings": [{ "project": "acme/specs", "repoUrl": "https://github.com/acme/specs.git", "tokenEnv": "SPEC_REGISTRY_REPO_TOKEN" }],
  "auth": { "mode": "registry" }
}
```

The config accepts only the registry auth mode. `tenants`, `idpPolicy` and YouTrack auth fields are rejected; migrate the old configuration before starting.

On boot the registry stores only the token hash and creates/updates the bootstrap principal. The clear token is never logged. A revoked or expired bootstrap token is not revived by the same environment value; a new environment token value rotates the bootstrap record. Removing `SPEC_REGISTRY_BOOTSTRAP_TOKEN` revokes the bootstrap token but keeps the principal and any normal tokens already issued for it. The service refuses to start when no usable token exists.

## Owner administration API

Only an owner token can call these routes. An issued token is returned once; later reads return metadata only.

```bash
# create or update a principal (grants)
curl -sS -X POST http://127.0.0.1:8650/access/principals \
  -H "Authorization: Bearer $OWNER_TOKEN" -H "Content-Type: application/json" \
  -d '{"login":"alice","role":"writer","projects":["acme/specs"]}'

# list principals
curl -sS http://127.0.0.1:8650/access/principals -H "Authorization: Bearer $OWNER_TOKEN"

# issue a token for a principal (ttlMinutes optional; omit for no expiry)
curl -sS -X POST http://127.0.0.1:8650/access/tokens \
  -H "Authorization: Bearer $OWNER_TOKEN" -H "Content-Type: application/json" \
  -d '{"login":"alice","ttlMinutes":10080}'

# metadata for every issued token (no hashes, no secrets)
curl -sS http://127.0.0.1:8650/access/tokens -H "Authorization: Bearer $OWNER_TOKEN"

# rotate a single token: issues a replacement, then revokes the old id
curl -sS -X POST http://127.0.0.1:8650/access/tokens/<token-id>/rotate \
  -H "Authorization: Bearer $OWNER_TOKEN" -H "Content-Type: application/json" -d '{}'

# revoke one token
curl -sS -X DELETE http://127.0.0.1:8650/access/tokens/<token-id> \
  -H "Authorization: Bearer $OWNER_TOKEN"

# revoke a principal and every token it holds
curl -sS -X DELETE http://127.0.0.1:8650/access/principals/alice \
  -H "Authorization: Bearer $OWNER_TOKEN"
```

The token value is `rst_…`. Use it as the MCP bearer token (`OMP_SPEC_REGISTRY_TOKEN` in host configs). Tokens do not carry roles or scopes of their own. Roles are `owner`, `writer`, `reader`; `projects` must name configured projects. Revocation and expiry are checked on every request. The bootstrap token itself is an owner token created from the operator environment; after cutover issue a normal owner token for the operator and remove the bootstrap variables.

## Moving from a YouTrack-mode deployment

`auth.mode: "youtrack"` and the in-core `/idp/*`, `/onboarding/token`, `/local/token` and projection routes were removed. YouTrack auth/projection now belong to an external connector and are not part of this service.

1. Back up `projects.json`, `.env` and `registry.db`.
2. Replace `auth` with `{ "mode": "registry" }`; remove `tenants`, `idpPolicy` and YouTrack-related env variables. Keep the bindings.
3. Set `SPEC_REGISTRY_BOOTSTRAP_TOKEN` (and optional login/projects), start the service on SQLite and prove MCP with the bootstrap token (`tools/list`, one `spec_catalog` call).
4. Create an owner principal for the operator (if it is not the bootstrap login) and issue one normal owner token for the hosts. Issue narrower tokens for other users/agents.
5. Update host MCP configs/environment (`OMP_SPEC_REGISTRY_TOKEN`) to the new token, restart the hosts and verify each one.
6. Remove `SPEC_REGISTRY_BOOTSTRAP_TOKEN` (and login/role/projects) from the environment, restart and verify the old bootstrap token fails and the normal token still works.

Existing SQLite databases created while registry tokens still carried role/projects are upgraded in place: on boot one principal per login is seeded from the newest token's role/projects, the snapshot columns are then dropped, and already-issued registry tokens keep working against the principal grant. YouTrack permanent tokens and JSONL store files are not imported; recreate their credentials/principals on SQLite.

## Errors

- anonymous request: `401 MISSING_TOKEN` with `nextAction` telling the caller to ask the registry owner for a principal grant and token, then set `OMP_SPEC_REGISTRY_TOKEN` and restart the host
- unknown, revoked, expired token or revoked principal: `401 INVALID_TOKEN` / `401 UNAUTHORIZED` with the same owner-directed `nextAction`
- missing token in host/session setup: the plugin session warning, DSH `/spec-kit-doctor` and the host installers name the missing environment variable and point to this guide's owner administration procedure
- insufficient role or scope: `403 FORBIDDEN` / `403 FORBIDDEN_ROLE`
- owner-only `/access/*`: non-owner gets `403 FORBIDDEN_ROLE`
- missing/invalid principal or grant: `400 INVALID_REQUEST`
- registry access on JSONL or without a usable token: startup fails with an access configuration error

Agents and hosts never self-issue registry tokens. When `OMP_SPEC_REGISTRY_TOKEN` is absent or rejected, the caller must ask the registry owner/operator to create or update the principal grant (`POST /access/principals`) and issue or rotate a token (`POST /access/tokens` or `POST /access/tokens/:id/rotate`). The current owner administration contract has no browser UI; it is the owner-only JSON API above (for example, via curl or an operator CLI). YouTrack's old Spec Service onboarding page and the registry `/onboarding/token`, `/local/token` and `/idp/*` routes are gone in 4.1.0 and must not be used as token-acquisition instructions.
