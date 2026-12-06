# Fixtures

## FIXTURE-1: Stub Streamable HTTP registry

`tests/dsh/fixtures/stub-mcp.mjs` serves `initialize`, `notifications/initialized`, `tools/list`, and `tools/call` over JSON-RPC on a loopback port. It advertises the nine upstream tools and rejects a `tools/call` whose `Authorization` header is not the expected bearer value. It records every request for assertion.

## FIXTURE-2: Isolated workspace and profile

`scripts/dsh-e2e.mjs` creates a temporary Git workspace containing `README.md`, `.specs/spec.md`, and a legacy `.omp-spec-kit/project.json`, commits it, and snapshots the file list and `git status`. It creates a temporary `$DSH_HOME`, a headless profile, packs and installs the tarball, and boots the profile with a probe plugin. The probe waits for nine tools, executes a denied direct read, an allowed unrelated read, a denied spec call without project, and a successful spec call with project, and reports the skill catalog.

## FIXTURE-3: Negative and boundary cases

Unit fixtures cover an unbound workspace, a repository-keyed binding shared by two workspaces, a corrupt binding store, a held lock, `project: null`, an empty project, hosted operations, an unknown `mcp__omp-spec-kit__*` name, a classifier exception, and non-ASCII context truncation.
