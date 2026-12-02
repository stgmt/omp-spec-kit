# Research

## RF-1: User decision and observed implementation

The owner selected matching the Git remote in the ordinary hosted MCP request. The client must discover the current Git working tree, including nested directories and linked worktrees, and must not require a separate project file per working copy. Sources: owner decision on 2026-12-02; `src/enforcement/project-binding.js`; `src/service/dispatch.js`; `src/service/repos.js`; `docs/decisions/spec-per-branch-2026-10-31.md`.

The registry already stores active project-to-repository bindings. One repository may host more than one project, so zero or multiple authorized matches cannot be silently resolved. The original implementation read a workspace-local selection file and some installers wrote host configuration in that workspace. A user-level configuration must preserve unrelated host entries and credentials.

## RISK-1: Credential and routing safety

Git remotes may contain credentials, different hosts may have the same repository name, and a fork may use another origin. Do not send credentials or local paths; compare full repository identity and never fall back to a different project. No claim is made that every Git hosting alias can be inferred.
