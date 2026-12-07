# Project binding centralization — 4.0.2

Status: source change, tests in progress.

## Problem

The 4.0.1 tree still had two binding paths:

- the canonical user configuration `omp-spec-kit/config.json` was read by the OMP context helper but **not written** by any installer;
- the installer wrote `<workspace>/.omp-spec-kit/project.json`, and OMP/Codex/OpenCode/DSH kept reading it as a fallback;
- DSH additionally owned `~/.agents/omp-spec-kit/projects.json`;
- no path migrated or removed the legacy files.

That is the "slop" that made a repository-local record compete with the user-level store.

## Fix

- One write path: `bindProjectToUserConfig` (and the repository-only helper used by the DSH migration) writes `repositories[<canonical git origin>] = { project }` in the user config.
- Every host resolves through `workspaceGitContext` / `resolveWorkspaceProject`; the repo-local record is never a routing source.
- `migrateLegacyProjectBinding` reads a repo-local record, writes the user config, and deletes the file (and an empty `.omp-spec-kit` directory) only after success. A conflicting existing binding is reported, never overwritten.
- DSH migrates `~/.agents/omp-spec-kit/projects.json` entries to the same config and removes the old store when every entry migrated.
- Installer `--project` now writes the user config and removes the legacy record. `--project` remains required.
- Codex/OpenCode/OMP attach the configured project, or the Git origin for registry auto-selection; an explicit per-call `project` still wins.

## Tests updated

- `tests/dsh/binding.test.mjs`: config write/read, cross-worktree key, legacy migration, old DSH store migration, conflict/corrupt handling, lock timeout, no repo directory.
- `tests/dsh/session.test.mjs`, `tests/dsh/doctor.test.mjs`, `tests/dsh/dsh-release-coverage.test.mjs`: session migration, doctor bind/unbind, config source.
- `tests/codex/hook.test.mjs`, `tests/opencode/hook.test.mjs`, `tests/hosts/omp-project-injection.test.mjs`: host reads user config, no repo-local fixture.
- `tests/unit/service/install-host.test.mjs`: installer writes config, deletes legacy.
- `tests/unit/service/setup-warning.test.mjs`: user-config advice, no JSON record prescription.

## Boundaries

- `stgmt/tokenplan` was not modified by this change.
- Existing legacy records are migrated only when a host/installer/doctor touches that workspace; no background scan of unrelated repositories is performed.
- A workspace without a Git origin cannot be bound by repository identity; the refusal names that condition.
