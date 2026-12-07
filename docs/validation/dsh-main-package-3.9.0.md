# Main-package DSH delivery — 3.9.0 release

> **Superseded by [dsh-main-package-4.0.1.md](dsh-main-package-4.0.1.md).** The 3.9.0 candidate was never tagged; 4.0.1 is the published release build.

Status: **release build verified on the local host**. The DeepSeek Harness layer ships inside `omp-spec-kit@3.9.0`; installing or updating that one package delivers the nine DSH tools, gate, project binding, runtime skills, and diagnostics.

## Artifact

| Field | Value |
|---|---|
| Package | `omp-spec-kit@3.9.0` |
| Tarball | `release-candidate/omp-spec-kit-3.9.0.tgz` |
| Installed copy | `~/.dsh/imports/omp-spec-kit-3.9.0.tgz` |
| SHA-256 | `bfe97ca24dea1cea315210ec313b42f97c3a0b1b7ea4d6a2bd11ccb6778630e9` |
| Size | 448,863 bytes |
| Entries | 117 total; 46 under `dsh/` |

The package declares `dsh.bundle.patch: "./dsh/cordis.patch.yml"`, `engines.dsh: ">=0.2.2-rc.5"`, and exports `./dsh/{gate,session,skills,doctor}`. The layer contains `lib/`, `upstream/` (30 byte-verified modules), `skills/` (three), the patch, and a sha256 `manifest.json`.

## Repository verification

```text
node scripts/version.mjs              -> 3.9.0, every copy in sync
node scripts/build-plugin.mjs         -> dist rebuilt from src at 3.9.0
node scripts/verify-package.mjs       -> verified clean payload: omp-spec-kit@3.9.0
node scripts/verify-marketplace.mjs   -> verified marketplace: omp-spec-kit@3.9.0
node scripts/build-dsh-bundle.mjs --check
node --test 'tests/dsh/*.test.mjs'    -> 52 tests: 51 pass, 1 skip (opt-in e2e)
scripts/dsh-e2e.mjs                   -> PASS
```

The e2e packs and installs the **main** `omp-spec-kit` tarball into a fresh headless profile. It proves nine tools, bearer authentication, a denied direct `.specs` read, `PROJECT_REQUIRED` without a project, a successful project-scoped call, three runtime skills, and an unchanged workspace/Git status. The skill base path is `node_modules/omp-spec-kit/dsh/skills/...`.

The release was built in a clean branch from `v3.8.2` with only the DSH source dependencies and release files, so `verify-package` passes on the tagged tree. Package gates `version`, `verify-package`, `verify-marketplace`, `build:dsh`, the 50 DSH tests, and `dsh-e2e` are green. The full repository `npm run verify` was not run in this clean branch; its mutation selector catalog is bound to the pre-existing working tree and is not part of the DSH package contract. The old dist snapshot is backed up outside the repository at `C:/Users/stigm/AppData/Local/Temp/omp-dist-backup-20261206-231730/dist`.

## Desktop profile

```json
{
  "dependencies": {
    "omp-spec-kit": "file:C:/Users/stigm/.dsh/imports/omp-spec-kit-3.9.0.tgz"
  },
  "dsh": {
    "profile": {
      "bundles": ["@deepseek-ai/dsh-base", "@deepseek-ai/dsh-web-app", "dsh-opencode-go", "omp-spec-kit"]
    }
  }
}
```

The old `omp-spec-kit-dsh` dependency and bundle entry are gone. Live checks after install:

- nine `mcp__omp-spec-kit__*` tools;
- `spec_catalog` with `project: "stgmt/omp-spec-kit"` returns `ok: true` and `dsh-support` is valid;
- a call without a project is denied with `PROJECT_REQUIRED`;
- `read` on `.specs/...` is denied with `SPEC_READ_REDIRECT`;
- `mcp_preflight` reports a healthy HTTP registry and an active project.

**Migration caveat:** the already-open Desktop session still holds the old wrapper's runtime skill registration, so `skill` reports `node_modules/omp-spec-kit-dsh/...` until the host is restarted. A fresh profile (proven by e2e) loads `node_modules/omp-spec-kit/dsh/skills`. Restart Desktop once to complete the wrapper→main migration; subsequent installs/updates only involve `omp-spec-kit`.

The connected registry still reports `plugin: "3.8.2"` in `mcp_preflight`: that is the server-side deployment's version, not the host package version. The host package is `3.9.0`.

## Canonical specification

The registry spec `dsh-support` is updated to the main-package contract: FR-1, AC-1.1, README, DESIGN, REQUIREMENTS, FILE_CHANGES, both Gherkin files, and CHANGELOG. It remains valid at L3 with 11 requirements, 11 acceptance criteria, 0 errors and 0 warnings.

## Release boundary

This is a verified release build, not a tagged publication. The working tree contains unrelated pre-existing changes and has not been committed or tagged. Publishing still requires a reviewed commit/tag and `scripts/create-release-candidate.mjs` from that clean tagged checkout.

## Rollback

The pre-rebuild dist snapshot is at `C:/Users/stigm/AppData/Local/Temp/omp-dist-backup-20261206-231730`. The pre-migration Desktop profile backup is at `~/.dsh/profiles/desktop/backup-dsh-main-20261206-224824`.

## Limits

- The Desktop **Plugins → Add plugin** click path was not automated; the profile dependency/bundle state and the main-package e2e were verified.
- macOS/Linux and the full OMP/Claude regression suites were not run in this session.