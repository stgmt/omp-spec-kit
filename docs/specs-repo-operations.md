# Spec branches — operator runbook

Each project's specifications live on orphan `spec-<slug>` branches in the
project's own Git repository. `.spec-kit.json` at the branch root binds the
branch to its `project`, `spec`, `repo`, and `branch`; the corpus is
`.specs/<slug>/`. `spec-registryd` is the only writer; consumers reach the
corpus exclusively through the service (MCP tools; there is no REST listing surface).

There is no shared default repository and no single configured branch. A spec
branch contains only `.spec-kit.json` and `.specs/<slug>/**`; work branches
(`spec-<slug>--<topic>`) hold unmerged changes and are merged by
`spec_branch merge`, never indexed or projected. Contributors with repository
access push to a work branch with normal git credentials; hosted MCP agents have
no git access, and `spec_patch` always writes the canonical branch.

## Archived specifications

Archiving is a read-only terminal state, not a branch deletion. `spec_patch`
with `intent: "archiveSpec"` moves `.specs/<slug>/` to
`.specs/archive/<slug>/` on the same `spec-<slug>` branch and commits the move
with an `archive` marker in the branch's `.spec-kit.json`:

```json
"archive": {
  "at": "2026-11-21T00:00:00.000Z",
  "by": "alice",
  "path": ".specs/archive/<slug>",
  "reason": "optional request reason"
}
```

The branch and its history are retained. An archived spec is excluded from
every active surface: the corpus graph, catalog views, inventory, branch list,
drift, publish, projection, and writes. Direct writes fail with
`SPEC_ARCHIVED`; merging into or deleting an archived canonical branch is also
refused.

The only access path is explicit:

- `spec_catalog` with `view: "branches"` and `includeArchived: true` returns
  the archived branch with `archived: true` and its `archive` marker;
- `spec_documents` with `action: "read"` and `includeArchived: true` reads a
  document from `.specs/archive/<slug>/` on the retained branch.

Without `includeArchived`, archived specs and documents are not served. A
restore flow is not part of this surface yet; the archive commit and the
retained branch are the source for a future restore.

## Threat model

| Actor | Can write canonical? | How it is bounded |
|---|---|---|
| `spec-registryd` (bot identity) | Yes | The only legitimate writer. Commits carry `Spec-Author`/`Spec-Request-Id` trailers and are bot-authored. |
| Registry principals / agents | No | No git access at all. Writes go through `spec_patch`; concurrency is serialized by the project write lock plus `expectedSha`/`repositoryRootFingerprint` guards — losers get a retryable `CONFLICT`. |
| Operators (humans with repo access) | Break-glass only | Any non-bot commit on a canonical `spec-*` branch is drift: it appears in the `spec_drift` tool result as `non-bot-commit` with author and paths, and the next sync reports it. |
| Foreign commits inside the service worktree | Never published | The write path refuses to push any commit not authored by the bot identity (`FOREIGN_COMMITS`, non-retryable). |

## Verifying repository posture

Repository hardening is per bound project, not per stack. Apply a ruleset to
the project repository that restricts pushes to `refs/heads/spec-*` to the
service bot, and keep each repository private unless the project owner chooses
public specs. `GET /repos/bindings` and `GET /me` report the active binding;
`GET /status` reports whether a project still needs setup.

## Break-glass procedure

Use only when the service is down and a spec change cannot wait.

1. Clone the project repository with an operator credential.
2. Commit and push to the `spec-<slug>` branch (never `main`).
3. Record what was done (commit SHA, reason) — the change is now drift.
4. On the next sync tick (or the `spec_drift` tool), the service
   fetches the remote and reports a `non-bot-commit` event naming your author
   identity and the divergent paths. This is expected, not a failure.
5. Decide: keep the change (nothing to do — the service reconciles its mirror
   on top of it) or revert it with a follow-up push. Do not force-push: the
   service's mirror history is used for drift accounting.
6. Re-apply the `spec-*` ruleset if collaborator or token posture changed.

## Concurrency notes

Simultaneous writes to one project serialize on the write lock: one writer
lands, the rest receive `CONFLICT` with `retryable: true` and land on retry —
a linear, bot-only history. Different projects proceed independently. There is
no queue that users wait in; refusal-then-retry is the designed behaviour.

## Project repositories (TASK-17)

Every project is bound to its own repository; the binding is server-side state
(`repo_bindings`/`repo_credentials` in the store file), and clients never carry
repo URLs or tokens in `.mcp.json`.

- `GET /me` — caller's scopes with the repo each resolves to (`bound`,
  `status`: `required`/`migrating`/`active`/`error`). An unbound project is
  `required`, never `default`.
- `GET /repos/bindings` — binding rows visible in the caller's scopes.
- `POST /repos/probe` `{project, repoUrl, token, username?}` — reachability +
  credential check (`ls-remote`), persists nothing.
- `POST /repos/bind` `{project, repoUrl, branch?, token}` — owner/writer only,
  project must be in the caller's scopes. The target repository must already
  contain canonical `spec-<slug>` branches with valid `.spec-kit.json`; the
  service attaches them and never copies a corpus or creates a skeleton on
  `main`. The response carries `migrated: null`.
- `POST /repos/unbind` `{project}` — the project returns to `required`. There
  is no default repository to fall back to; reads and writes refuse with
  `REPO_BINDING_REQUIRED` until a new binding exists. Published versions stay
  readable from the ledger's recorded repo/commit.

Semantics:

- Re-binding the same `(repoUrl, branch)` is an idempotent no-op. Re-binding a
  different repository makes it the new source of truth immediately; content
  that was not already on `spec-*` branches there is not copied.
- While a binding is `migrating`, reads still hit the previous repo and writes
  are refused with retryable `SPEC_MIGRATING`.
- Credentials: `token` is sealed with AES-256-GCM (key from
  `SPEC_REGISTRY_SECRETS_KEY`, ≥16 chars) before it reaches the store. It is
  never logged, returned, or placed in config. A credential only
  authenticates the repo it was bound to — never reused across remotes.
- URL policy (`repoPolicy.allowedHosts`): https on public hosts; http/git
  only on private hosts (compose, on-prem); `file://` only when `"file"` is
  explicitly listed. An empty allowlist means any https public host.
- The same threat model applies per repo: the service is the only writer on
  canonical `spec-*` branches; non-bot commits there surface as
  `non-bot-commit` drift with the repo attached, and an unreachable bound repo
  surfaces as `repo-unreachable` without stalling sync for the others.

## Spec Board project selection (v7)

The board reads the root `SPEC:SYNC-STATE` index and loads a signed
`SPEC:SYNC-STATE:<project>` pointer for the selected project. The selector
offers `All projects`, each indexed project, and `Unassigned`; an unknown
selection resolves to `Unassigned`, never to the aggregate. A marker without a
v7 index fails closed with `PROJECTION_INDEX_REQUIRED`.

The selection persists through the host storage/cache. `?project=` is honored
only when the widget location exposes it; in a dashboard the widget runs in a
sandboxed `about:srcdoc` iframe where `localStorage` and `window.parent.location`
are blocked. Do not promise URL persistence for dashboard widgets.

The marker issues are service-owned: only the `spec-registryd` account (and
tracker administrators) may edit them; dashboard readers are read-only. See
`docs/decisions/widget-marker-trust.md`.

