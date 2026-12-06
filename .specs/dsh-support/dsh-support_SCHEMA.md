# DeepSeek Harness support schema

## SCHEMA-1: User binding store

`~/.agents/omp-spec-kit/projects.json` is JSON with `schema: "omp-spec-kit/dsh-projects@1"` and a `bindings` object. Keys are `git:<canonical-repository>` when a Git origin exists, otherwise `dir:<canonical-workspace>` (case-folded on Windows). Each value carries `project` (`owner/project`), optional `repository`, optional `workspace`, and optional `updatedAt`. Unknown fields, malformed project ids, and a nonmatching schema are invalid. Writes use a temporary file, fsync, an exclusive lock file, and rename; the lock is stale after ten seconds and times out after five seconds.

## SCHEMA-2: MCP row and tool names

The row has `serverName: "omp-spec-kit"`, `transport: "streamable-http"`, `url` set to the credential reference for `OMP_SPEC_REGISTRY_URL`, `headers.Authorization` set to a `Bearer` prefix followed by the credential reference for `OMP_SPEC_REGISTRY_TOKEN`, `expandTemplates: true`, `startupTimeoutMs: 10000`, `toolCallTimeoutMs: 60000`, and `failOnStartupError: false`. The model-facing name is `mcp__omp-spec-kit__<rawName>`; the raw names are the nine upstream tools. A project-scoped call carries a nonempty string `project` or `gitRepository`; `declaredWorktree` is accepted as explicit context. Null, empty, and whitespace-only values are absent.

## SCHEMA-3: Gate decisions

The gate returns the DSH decision `{ kind: "allow" }` or `{ kind: "deny", reason }`. Denials use the upstream codes `SPEC_READ_REDIRECT`, `RAW_SPEC_WRITE`, `TARGET_INDETERMINATE`, `UNREGISTERED_AUTHORING_CALL`, `AMBIGUOUS_TOOL_AUTHORITY`, `PROJECT_REQUIRED`, or the local fail-closed code `SPEC_GATE_FAILED`. Refusals name the qualified tool route (`mcp__omp-spec-kit__spec_catalog`, `mcp__omp-spec-kit__spec_documents`, `mcp__omp-spec-kit__spec_patch`) and are bounded.