# Main-package DSH delivery — 3.8.2 integration candidate

> **Superseded by [dsh-main-package-3.9.0.md](dsh-main-package-3.9.0.md).** This record covers the pre-version-bump integration candidate.

Status: **integration candidate verified**. The DeepSeek Harness layer now ships inside `omp-spec-kit`; installing or updating that one package delivers the DSH tools, gate, skills, diagnostics, and canonical-spec access.

## Artifact

| Field | Value |
|---|---|
| Package | `omp-spec-kit@3.8.2` (integration candidate; version bump pending release decision) |
| Tarball | `release-candidate/omp-spec-kit-3.8.2-dsh.tgz` |
| Installed copy | `~/.dsh/imports/omp-spec-kit-3.8.2-dsh.tgz` |
| SHA-256 | `d5c6bad22ccb30c8469f691c7048e66d0e4e6b2f6f8f352303aa4f465681ab48` |
| Size | 543,389 bytes |
| Entries | 131 (46 in the `dsh/` layer) |

The package declares `dsh.bundle.patch: "./dsh/cordis.patch.yml"`, `engines.dsh: ">=0.2.2-rc.5"`, and exports `./dsh/{gate,session,skills,doctor}`. The `dsh/` layer contains `lib/`, `upstream/` (30 byte-verified modules), `skills/` (three), `cordis.patch.yml`, and a sha256 `manifest.json`.

## Repository verification

```text
node scripts/build-dsh-bundle.mjs --check   -> 30 modules, 3 skills, bundled main-package layer
node scripts/verify-dsh-bundle.mjs          -> verified omp-spec-kit-dsh@0.1.0 (compatibility wrapper)
node --test 'tests/dsh/*.test.mjs'          -> 50 tests: 49 pass, 1 skip (opt-in e2e)
scripts/dsh-e2e.mjs                         -> PASS
```

The e2e packs and installs the **main** `omp-spec-kit` tarball into a fresh headless profile. It proves nine tools, bearer authentication, a denied direct `.specs` read, `PROJECT_REQUIRED` without a project, a successful project-scoped call, three runtime skills, and an unchanged workspace/Git status. The skill provider is `omp-spec-kit` and the base path is the main package's `node_modules/omp-spec-kit/dsh/skills/...`, not the compatibility wrapper.

`node scripts/verify-package.mjs` now verifies the exact `dsh/` tree, its manifest hashes, `exports`, `dsh`, and `engines.dsh`. It remains red on this dirty checkout only because three pre-existing `dist/` files ( `dist/enforcement/user-config.js`, `dist/kernel/project-id.js`, `dist/kernel/repository-identity.js`) are missing relative to `src/`; that mismatch predates this change and the DSH layer does not touch `dist/`.

## Desktop profile

The Desktop profile now depends on the main package and selects one bundle:

```json
{
  "dependencies": {
    "omp-spec-kit": "file:C:/Users/stigm/.dsh/imports/omp-spec-kit-3.8.2-dsh.tgz"
  },
  "dsh": {
    "profile": {
      "bundles": ["@deepseek-ai/dsh-base", "@deepseek-ai/dsh-web-app", "dsh-opencode-go", "omp-spec-kit"]
    }
  }
}
```

The old `omp-spec-kit-dsh` dependency and bundle entry were removed. Live checks in the running Desktop session:

- nine `mcp__omp-spec-kit__*` tools are available;
- `spec_catalog` with `project: "stgmt/omp-spec-kit"` returns `ok: true` and the `dsh-support` spec is valid;
- a call without a project is denied with `PROJECT_REQUIRED`;
- `read` on `.specs/...` is denied with `SPEC_READ_REDIRECT`;
- the registry tools/rows continue to work after the wrapper removal.

**Migration note:** the currently running host still holds the old wrapper's runtime skill registration for this already-open session, so `skill` reports the wrapper path until the host is restarted. A fresh profile (proven by e2e) loads the main package's `dsh/skills`. Restart the Desktop app once to finish the wrapper→main migration; subsequent installs/updates use only `omp-spec-kit`.

## Canonical specification

The registry spec `dsh-support` was updated to the main-package contract: FR-1, AC-1.1, README, DESIGN, REQUIREMENTS, FILE_CHANGES, both Gherkin files, and CHANGELOG now say that installing or updating `omp-spec-kit` delivers the DSH layer; `omp-spec-kit-dsh` is a deprecated compatibility wrapper. The spec remains valid at L3, 11 requirements / 11 acceptance criteria, 0 errors and 0 warnings.

## Rollback

The pre-migration Desktop profile is backed up at `~/.dsh/profiles/desktop/backup-dsh-main-20261206-224824`. The earlier wrapper release record is `docs/validation/dsh-release-0.1.0.md` (superseded).

## Limits

- The package version is still `3.8.2`; a real release needs a version bump, a rebuilt `dist` and a release candidate from a tagged checkout.
- The Desktop **Plugins → Add plugin** click path was not automated; the same profile dependency/bundle state and the main-package e2e were verified.
- macOS/Linux and the full OMP/Claude regression suites were not run in this session.