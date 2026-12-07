# Main-package DSH delivery — 4.0.1

Status: **release build verified**. This is the new 4.x release; the previous 3.9.0 candidate was not tagged.

## Artifact

| Field | Value |
|---|---|
| Package | `omp-spec-kit@4.0.1` |
| Tarball | `release-candidate/omp-spec-kit-4.0.1.tgz` |
| SHA-256 | `68135221edc395f8a62a416a87f1385521086b40d7e1d0e99bb8550bf88af0e4` |
| Size | 434,091 bytes |
| Entries | 117 total; 46 under `dsh/` |

## What changed

- DSH session context now uses `source: { kind: "plugin:omp-spec-kit" }`. DSH v4 rejects the retired `{ kind: "plugin", plugin: "..." }` wrapper and previously dropped the injected context.
- The DSH layer remains inside the main package: `dsh.bundle.patch`, `engines.dsh`, and exports `./dsh/{gate,session,skills,doctor}`.
- The hook and DSH normalizer share one glob implementation: `plugins/omp-spec-kit/hooks/normalize.mjs` imports `globStart/globTargets/searchRoot` from `dsh/lib/normalize.js`.

## Verification

```text
node scripts/version.mjs              -> 4.0.1, every copy in sync
node scripts/build-plugin.mjs         -> dist rebuilt at 4.0.1
node scripts/verify-package.mjs       -> verified clean payload: omp-spec-kit@4.0.1
node scripts/verify-marketplace.mjs   -> verified marketplace: omp-spec-kit@4.0.1
node scripts/build-dsh-bundle.mjs --check
node --test 'tests/dsh/*.test.mjs'    -> 60 tests: 59 pass, 1 skip (opt-in e2e)
scripts/dsh-e2e.mjs                   -> PASS
```

The e2e installs the packed main package into a fresh headless DSH profile and proves nine tools, three runtime skills, gate denials, `PROJECT_REQUIRED`, a successful project-scoped call, and an unchanged workspace. The DSH regression test asserts `source.kind === "plugin:omp-spec-kit"`.

The release branch is cut from `v3.8.2` and contains only the DSH layer and its source dependencies; it does not include the unrelated 4.0 working-tree changes. `verify-package` is green on this branch.

Full repository `npm run verify` was not run on this clean branch; its mutation selector catalog is bound to the unrelated main working tree. Package gates above are the release gates for this artifact.

## Desktop

After local validation the profile is installable with:

```text
dsh plugin --profile <name> add <absolute>/omp-spec-kit-4.0.1.tgz
```

Desktop uses **Plugins → Add plugin** because the `desktop` profile is owned by Electron. The already-open session may retain the previous plugin registration until the host is restarted.

## Release boundary

This record proves the build and package gates. Tagging and publishing require the reviewed release commit; no tag or GitHub release exists until that commit passes the repository review hook.