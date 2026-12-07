# DSH bundle 0.1.0 — release validation

> **Superseded by [dsh-main-package-3.8.2.md](dsh-main-package-3.8.2.md).** This record covers the historical standalone wrapper; canonical DSH delivery now ships inside `omp-spec-kit`.

Status: **released candidate verified on the local host**. The package is installed in the Desktop profile and loaded by the running host; the Desktop UI click path itself was not automated.

## Artifact

| Field | Value |
|---|---|
| Package | `omp-spec-kit-dsh@0.1.0` |
| Tarball | `release-candidate/omp-spec-kit-dsh-0.1.0.tgz` |
| Installed copy | `~/.dsh/imports/omp-spec-kit-dsh-0.1.0.tgz` |
| SHA-256 | `d64c1ad20afa1ebf59f2406dc1f55fcd6a062f9036d0c41639713d6415e8fcfe` |
| Size | 203,858 bytes |
| Entries | 48 |
| Host | DeepSeek Harness `0.2.2-rc.5`, Node 24 |

The tarball contains `lib/`, `upstream/` (30 byte-verified modules), `skills/` (three skills), `cordis.patch.yml`, `README.md`, `LICENSE`, and `package.json`. It declares `dsh.bundle.patch`, `engines.dsh: >=0.2.2-rc.5`, and exports `./gate`, `./session`, `./skills`, `./doctor`.

## Repository verification

```text
node scripts/build-dsh-bundle.mjs --check   -> 30 modules, 3 skills
node scripts/verify-dsh-bundle.mjs          -> verified omp-spec-kit-dsh@0.1.0
node --test 'tests/dsh/*.test.mjs'          -> 49 tests: 48 pass, 1 skip (opt-in e2e)
```

The skipped test is `tests/dsh/e2e.test.mjs`; it runs when `DSH_E2E=1` and a DSH runtime is available. It was executed separately with the installed Electron runtime and passed: nine tools, three runtime skills, bearer authentication, a denied direct `.specs` read, `PROJECT_REQUIRED` with a legacy binding, a successful project-scoped call, and an unchanged workspace/Git status.

`scripts/version.mjs`, `scripts/verify-marketplace.mjs`, and `scripts/check-no-root-specs.mjs` are green. `scripts/verify-package.mjs` remains red on the pre-existing dirty tree because `src/` contains newer enforcement modules than `plugins/omp-spec-kit/dist`; the DSH bundle copies `src/` and does not touch that payload.

## Desktop profile installation

Profile: `~/.dsh/profiles/desktop` (owned by Electron; `dsh --profile desktop ...` refuses by design).

Before installation the profile files were backed up to `~/.dsh/profiles/desktop/backup-dsh-release-20261206-221634`.

Final profile state:

```json
{
  "dependencies": {
    "omp-spec-kit-dsh": "file:C:/Users/stigm/.dsh/imports/omp-spec-kit-dsh-0.1.0.tgz"
  },
  "dsh": {
    "profile": {
      "bundles": [
        "@deepseek-ai/dsh-base",
        "@deepseek-ai/dsh-web-app",
        "dsh-opencode-go",
        "omp-spec-kit-dsh"
      ]
    }
  }
}
```

The installed `node_modules/omp-spec-kit-dsh/lib/skills.js` hash equals the release source. The profile patch contains no temporary installer rows.

### Installation note

The package was installed through the host's `PluginManager.installBundle` service. The package and dependency were written successfully, but the first enable attempt returned `operation-error: HMR transactions cannot be nested` because the temporary in-process installer called the manager from inside the profile's HMR transaction. The bundle was then selected in `dsh.profile.bundles` and the running host recomposed it; the live checks below prove the load. The Desktop **Plugins → Add plugin** path is the intended user path and does not use an in-process HMR caller.

## Live Desktop checks

Performed in the running Desktop session after the profile recomposed:

- **MCP tool surface:** the session exposes the nine tools
  `mcp__omp-spec-kit__{mcp_preflight,spec_catalog,spec_entities,spec_graph,spec_documents,spec_inspect,spec_tasks,spec_markdown,spec_patch}`.
- **Authenticated registry call:** `spec_catalog` with `project: "stgmt/omp-spec-kit"` returned `ok: true`; the target spec `dsh-support` is `valid: true`, 14 documents, 0 errors, 0 warnings.
- **Project requirement:** `spec_catalog` with no project was denied with
  `PROJECT_REQUIRED: the spec call must include "project": "stgmt/omp-spec-kit"` and identified the legacy binding as the source.
- **Specification gate:** `read` on `.specs/does-not-exist.md` was denied with
  `SPEC_READ_REDIRECT` and named `spec_catalog` / `spec_documents`.
- **Runtime skills:** `spec-inventory` loaded from provider `omp-spec-kit` at
  `~/.dsh/profiles/desktop/node_modules/omp-spec-kit-dsh/skills/spec-inventory`, with the mapped `mcp__omp-spec-kit__spec_catalog` name. The same registration covers live and newly created agents, so a same-name user copy in `~/.agents/skills` no longer shadows the package guidance.
- **Diagnostics:** the bundle's session row observes the row effect through the nine-tool family; the MCP row remains `mcp-omp-spec-kit`, server name `omp-spec-kit`.

## Canonical specification

The product contract is in the registry: project `stgmt/omp-spec-kit`, slug `dsh-support`, branch `spec-dsh-support`, status `DRAFT`. It has 14 canonical documents, readiness `L3`, 11 requirements and 11 acceptance criteria, 0 errors, 0 warnings, and 0 unresolved references.

## Rollback

1. Remove the bundle in **Plugins** or with the host's plugin manager.
2. To restore the profile files from before this installation:

```text
~/.dsh/profiles/desktop/backup-dsh-release-20261206-221634/package.json
~/.dsh/profiles/desktop/backup-dsh-release-20261206-221634/pnpm-lock.yaml
~/.dsh/profiles/desktop/backup-dsh-release-20261206-221634/cordis.patch.yml
~/.dsh/profiles/desktop/backup-dsh-release-20261206-221634/pnpm-workspace.yaml
```

3. The user-level binding store `~/.agents/omp-spec-kit/projects.json` is outside the profile and is not modified by installation or removal.

## Limits

- Full `npm run verify` and the OMP/Claude regression suites were not run; the working tree has no complete root dependency install and `verify-package` is pre-existing red.
- The Desktop **Plugins → Add plugin** UI click path and macOS/Linux hosts were not executed. The package was installed through the same `PluginManager.installBundle` service and profile bundle selection that the UI uses.
- The gate is a barrier, not a sandbox; the server-side hash-checked `spec_patch` remains the authority.