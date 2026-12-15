# Registry-issued access

The registry can authenticate callers without YouTrack. In `auth.mode: "registry"` every bearer token is issued by the registry itself, stored only as a SHA-256 hash, and checked locally on each request. The registry never contacts YouTrack to boot, authenticate, read, write or publish.

`auth.mode: "youtrack"` remains available for existing deployments. The two modes are mutually exclusive per deployment.

## First start

Generate an owner bootstrap credential and pass it to the service. It is an operator-local secret, not a YouTrack token.

```bash
export SPEC_REGISTRY_BOOTSTRAP_TOKEN="$(openssl rand -base64 32)"
export SPEC_REGISTRY_BOOTSTRAP_LOGIN="owner"          # optional, default owner
export SPEC_REGISTRY_BOOTSTRAP_ROLE="owner"           # optional, default owner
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

On boot the registry stores only the token hash. The clear token is never logged. After the first start, issue per-agent tokens and remove `SPEC_REGISTRY_BOOTSTRAP_TOKEN` from the environment if it is no longer needed.

## Issue, list and revoke

Only an owner token can call these routes. The issued token is returned once; later reads return metadata only.

```bash
# issue a writer token for one project
curl -sS -X POST http://127.0.0.1:8650/access/tokens \
  -H "Authorization: Bearer $OWNER_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"login":"alice","role":"writer","projects":["acme/specs"],"ttlMinutes":10080}'

# metadata for every issued token (no hashes, no secrets)
curl -sS http://127.0.0.1:8650/access/tokens \
  -H "Authorization: Bearer $OWNER_TOKEN"

# revoke immediately
curl -sS -X DELETE http://127.0.0.1:8650/access/tokens/<token-id> \
  -H "Authorization: Bearer $OWNER_TOKEN"
```

The token value is `rst_…`. Use it as the MCP bearer token (`OMP_SPEC_REGISTRY_TOKEN` in host configs). Roles are `owner`, `writer`, `reader`; `projects` scopes the token to configured projects. `ttlMinutes` is optional; omit it for no expiry. Revocation and expiry are checked on every request.

## Moving from YouTrack

1. Add `"auth": { "mode": "registry" }` and a bootstrap token; start the registry with YouTrack stopped.
2. Prove MCP with the bootstrap token (`tools/list`, one `spec_catalog` call).
3. Issue one token per agent or operator, with the narrowest role and project list.
4. Update host MCP configs to the new token, then remove the bootstrap token.
5. Keep `auth.mode: "youtrack"` only while an old deployment still depends on it; the YouTrack connector and projection are separate optional services.

Issuing, listing and revoking are owner-only. A non-owner token receives `403 FORBIDDEN_ROLE`, an anonymous request `401 MISSING_TOKEN`, and a revoked or expired token `401 UNAUTHORIZED`.
