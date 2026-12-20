import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { test } from "node:test";
import { createStore } from "../../../src/service/ledger.js";
import { GitClient } from "../../../src/service/git.js";
import { repositoryBindingId } from "../../../src/service/migration-snapshot.js";
import { specWorkBranchName } from "../../../src/service/spec-binding.js";
import { confirmPreservedMigration, reservePreservedMigration, trustedPreservedMigration } from "../../../src/service/migration-preservation.js";

const exec = promisify(execFile);
const cleanup = { recursive: true, force: true, maxRetries: 20, retryDelay: 250 };
const git = async (cwd, ...args) => (await exec("git", args, { cwd, windowsHide: true })).stdout.trim();
const digest = (letter) => letter.repeat(64);
const oid = (letter) => letter.repeat(40);
const scope = { project: "stgmt/project", repository: digest("a"), spec: "demo", topic: "draft" };
const entry = { ...scope, requestHash: digest("b"), sourceSnapshot: digest("c"), mappingHash: digest("d"),
  baseCommit: oid("e"), targetCommit: oid("f"), targetTree: oid("1"), guideSetHash: digest("2"), principal: digest("6") };

for (const driver of ["sqlite", "jsonl"]) {
  test(`${driver} preserves pending and confirmed migration receipts across restart and rejects changed replay`, async (t) => {
    const directory = await mkdtemp(path.join(tmpdir(), "migration-preservation-store-"));
    const file = path.join(directory, "registry.db");
    let store = await createStore({ file, driver });
    t.after(async () => { await store.close(); await rm(directory, cleanup); });
    const first = await store.reservePreservedMigration(entry);
    assert.equal(first.ok, true);
    assert.equal(first.reused, false);
    assert.equal((await store.getPreservedMigration(scope, entry.requestHash)).state, "pending");
    const repeat = await store.reservePreservedMigration({ ...entry });
    assert.equal(repeat.ok, true);
    assert.equal(repeat.reused, true);
    for (const [field, altered] of Object.entries({ sourceSnapshot: digest("3"), mappingHash: digest("3"),
      baseCommit: oid("3"), targetCommit: oid("3"), targetTree: oid("3"), guideSetHash: digest("3"), principal: digest("7") })) {
      const changed = await store.reservePreservedMigration({ ...entry, [field]: altered });
      assert.equal(changed.ok, false, field);
      assert.equal(changed.code, "PRESERVATION_REQUEST_CONFLICT", field);
    }
    const other = { ...entry, requestHash: digest("4"), targetCommit: oid("2"), targetTree: oid("3") };
    assert.equal((await store.reservePreservedMigration(other)).ok, true);
    assert.equal((await store.getPreservedMigration(scope)).length, 2);
    await store.close();
    store = await createStore({ file, driver });
    assert.equal((await store.getPreservedMigration(scope, entry.requestHash)).state, "pending");
    assert.equal((await store.confirmPreservedMigration(scope, entry.requestHash, digest("7"))).code, "PRESERVATION_PRINCIPAL_MISMATCH");
    assert.equal((await store.confirmPreservedMigration(scope, entry.requestHash, entry.principal)).ok, true);
    assert.equal((await store.confirmPreservedMigration(scope, entry.requestHash, entry.principal)).reused, true);
    await store.close();
    store = await createStore({ file, driver });
    assert.equal((await store.getPreservedMigration(scope, entry.requestHash)).state, "confirmed");
    assert.equal((await store.getPreservedMigration({ ...scope, topic: "other" }, entry.requestHash)), null);
    assert.equal((await store.getPreservedMigration(scope, other.requestHash)).state, "pending");
  });
}

test("confirmation checks actual remote branch head and Git tree; trailers and pending records are not authority", async (t) => {
  const directory = await mkdtemp(path.join(tmpdir(), "migration-preservation-git-"));
  const bare = path.join(directory, "remote.git");
  const cwd = path.join(directory, "work");
  const file = path.join(directory, "registry.db");
  let store = await createStore({ file, driver: "sqlite" });
  t.after(async () => { await store.close(); await rm(directory, cleanup); });
  await git(directory, "init", "--bare", bare);
  await git(directory, "clone", bare, cwd);
  const branch = specWorkBranchName("demo", "draft");
  await git(cwd, "checkout", "-b", branch);
  await git(cwd, "config", "user.name", "Test Reviewer");
  await git(cwd, "config", "user.email", "reviewer@example.invalid");
  await mkdir(path.join(cwd, ".specs", "demo"), { recursive: true });
  await writeFile(path.join(cwd, ".specs", "demo", "README.md"), "# Demo\nStatus: ACTIVE\n");
  await git(cwd, "add", ".");
  await git(cwd, "commit", "-m", "legacy baseline");
  const baseCommit = await git(cwd, "rev-parse", "HEAD");
  await git(cwd, "push", "origin", `${branch}:${branch}`);
  await writeFile(path.join(cwd, ".specs", "demo", "demo-user-stories.feature"), "Feature: Demo\n");
  await git(cwd, "add", ".");
  await git(cwd, "commit", "-m", `migration\n\nSpec-Migration-Request: ${digest("b")}`);
  const targetCommit = await git(cwd, "rev-parse", "HEAD");
  const targetTree = await git(cwd, "rev-parse", `${targetCommit}:.specs/demo`);
  const repository = repositoryBindingId(bare);
  const actualScope = { ...scope, repository };
  const proposal = { ...entry, ...actualScope, baseCommit, targetCommit, targetTree };
  const worktree = { repoUrl: bare, cwd, git: new GitClient({ defaultCwd: cwd }) };
  assert.equal(await trustedPreservedMigration({ store, ...actualScope, head: targetCommit, tree: targetTree }), null);
  const reserved = await reservePreservedMigration({ store, ...proposal });
  assert.equal(reserved.ok, true);
  assert.equal(await trustedPreservedMigration({ store, ...actualScope, head: targetCommit, tree: targetTree }), null);
  const premature = await confirmPreservedMigration({ store, ...actualScope, requestHash: entry.requestHash, principal: entry.principal, worktree });
  assert.equal(premature.ok, false);
  assert.equal((await store.getPreservedMigration(actualScope, entry.requestHash)).state, "pending");
  await git(cwd, "push", "origin", `${branch}:${branch}`);
  const wrongTree = { ...proposal, requestHash: digest("5"), targetTree: oid("9") };
  assert.equal((await reservePreservedMigration({ store, ...wrongTree })).ok, true);
  const wrongTreeResult = await confirmPreservedMigration({ store, ...actualScope, requestHash: wrongTree.requestHash, principal: entry.principal, worktree });
  assert.equal(wrongTreeResult.code, "PRESERVATION_TREE_MISMATCH");
  assert.equal((await store.getPreservedMigration(actualScope, wrongTree.requestHash)).state, "pending");
  const wrongRepo = await confirmPreservedMigration({ store, ...actualScope, repository: digest("4"), requestHash: entry.requestHash, principal: entry.principal, worktree });
  assert.equal(wrongRepo.ok, false);
  const wrongPrincipal = await confirmPreservedMigration({ store, ...actualScope, requestHash: entry.requestHash, principal: digest("7"), worktree });
  assert.equal(wrongPrincipal.code, "PRESERVATION_PRINCIPAL_MISMATCH");
  // Simulate a crash after the remote push but before durable confirmation.
  await store.close();
  store = await createStore({ file, driver: "sqlite" });
  const confirmed = await confirmPreservedMigration({ store, ...actualScope, requestHash: entry.requestHash, principal: entry.principal, worktree });
  assert.equal(confirmed.ok, true);
  assert.equal((await confirmPreservedMigration({ store, ...actualScope, requestHash: entry.requestHash, principal: entry.principal, worktree })).reused, true);
  assert.equal((await trustedPreservedMigration({ store, ...actualScope, head: targetCommit, tree: targetTree })).requestHash, entry.requestHash);
  assert.equal(await trustedPreservedMigration({ store, ...actualScope, topic: "other", head: targetCommit, tree: targetTree }), null);
  assert.equal(await trustedPreservedMigration({ store, ...actualScope, head: targetCommit, tree: oid("9") }), null);
  await store.close();
  store = await createStore({ file, driver: "sqlite" });
  assert.equal((await trustedPreservedMigration({ store, ...actualScope, head: targetCommit, tree: targetTree })).state, "confirmed");
});

test("jsonl never exposes a reservation that is still pending persistence or whose write fails", async (t) => {
  const directory = await mkdtemp(path.join(tmpdir(), "migration-preservation-race-"));
  const store = await createStore({ file: path.join(directory, "registry"), driver: "jsonl" });
  t.after(async () => { await store.close(); await rm(directory, cleanup); });
  const original = store.persistAuthority.bind(store);
  let release;
  const blocked = new Promise((resolve) => { release = resolve; });
  let entered;
  const started = new Promise((resolve) => { entered = resolve; });
  let calls = 0;
  store.persistAuthority = async (filename, state) => {
    if (calls++ === 0) { entered(); await blocked; throw new Error("injected persistence failure"); }
    return original(filename, state);
  };
  const saving = store.reservePreservedMigration(entry);
  await started;
  const otherScope = { ...scope, topic: "other" };
  const other = { ...entry, ...otherScope, requestHash: digest("4"), targetCommit: oid("2"), targetTree: oid("3") };
  const savingOther = store.reservePreservedMigration(other);
  const firstRead = store.getPreservedMigration(scope, entry.requestHash);
  assert.equal((await savingOther).ok, true);
  assert.equal((await store.getPreservedMigration(otherScope, other.requestHash)).state, "pending");
  release();
  await assert.rejects(saving, /injected persistence failure/u);
  assert.equal(await firstRead, null);
  assert.equal(await store.getPreservedMigration(scope, entry.requestHash), null);
  assert.equal((await store.getPreservedMigration(otherScope, other.requestHash)).state, "pending");
  assert.equal((await store.reservePreservedMigration(entry)).ok, true);
});

test("two SQLite service instances cannot replace the same request with a different source", async (t) => {
  const directory = await mkdtemp(path.join(tmpdir(), "migration-preservation-two-"));
  const file = path.join(directory, "registry.db");
  const first = await createStore({ file, driver: "sqlite" });
  const second = await createStore({ file, driver: "sqlite" });
  t.after(async () => { await first.close(); await second.close(); await rm(directory, cleanup); });
  const outcomes = await Promise.all([
    first.reservePreservedMigration(entry),
    second.reservePreservedMigration({ ...entry, mappingHash: digest("3") }),
  ]);
  assert.equal(outcomes.filter((result) => result.ok).length, 1);
  assert.equal(outcomes.filter((result) => result.code === "PRESERVATION_REQUEST_CONFLICT").length, 1);
  assert.deepEqual(await first.getPreservedMigration(scope, entry.requestHash), await second.getPreservedMigration(scope, entry.requestHash));
});

test("old database rows without an authenticated principal remain untrusted after schema upgrade", async (t) => {
  const directory = await mkdtemp(path.join(tmpdir(), "migration-preservation-old-"));
  const file = path.join(directory, "registry.db");
  const { DatabaseSync } = await import("node:sqlite");
  const db = new DatabaseSync(file);
  db.exec(`CREATE TABLE preserved_migration_receipts (
    project TEXT NOT NULL, repository TEXT NOT NULL, spec TEXT NOT NULL, topic TEXT NOT NULL,
    request_hash TEXT NOT NULL, source_snapshot TEXT NOT NULL, mapping_hash TEXT NOT NULL,
    base_commit TEXT NOT NULL, target_commit TEXT NOT NULL, target_tree TEXT NOT NULL,
    guide_set_hash TEXT NOT NULL, state TEXT NOT NULL, created_at TEXT NOT NULL, confirmed_at TEXT,
    PRIMARY KEY (project, repository, spec, topic, request_hash)
  )`);
  db.prepare("INSERT INTO preserved_migration_receipts VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'confirmed', ?, ?)")
    .run(entry.project, entry.repository, entry.spec, entry.topic, entry.requestHash, entry.sourceSnapshot,
      entry.mappingHash, entry.baseCommit, entry.targetCommit, entry.targetTree, entry.guideSetHash,
      new Date().toISOString(), new Date().toISOString());
  db.close();
  const store = await createStore({ file, driver: "sqlite" });
  t.after(async () => { await store.close(); await rm(directory, cleanup); });
  assert.throws(() => store.getPreservedMigration(scope, entry.requestHash), /invalid stored preservation receipt/u);
  assert.equal(await trustedPreservedMigration({ store, ...scope, head: entry.targetCommit, tree: entry.targetTree }), null);
});

test("confirmation does not mark a reservation trusted when the remote ref changes during verification", async (t) => {
  const directory = await mkdtemp(path.join(tmpdir(), "migration-preservation-moved-"));
  const store = await createStore({ file: path.join(directory, "registry"), driver: "jsonl" });
  t.after(async () => { await store.close(); await rm(directory, cleanup); });
  const repository = repositoryBindingId("file:///repo");
  const actualScope = { ...scope, repository };
  const value = { ...entry, ...actualScope };
  assert.equal((await reservePreservedMigration({ store, ...value })).ok, true);
  let reads = 0;
  const worktree = { repoUrl: "file:///repo", cwd: directory, git: {
    async lsRemote(ref) { return new Map([[ref, reads++ === 0 ? value.targetCommit : oid("9")]]); },
    async objectId() { return value.targetTree; },
  } };
  const result = await confirmPreservedMigration({ store, ...actualScope, requestHash: value.requestHash,
    principal: value.principal, worktree });
  assert.equal(result.code, "PRESERVATION_REMOTE_MISMATCH");
  assert.equal((await store.getPreservedMigration(actualScope, value.requestHash)).state, "pending");
  assert.equal(await trustedPreservedMigration({ store, ...actualScope, head: value.targetCommit, tree: value.targetTree }), null);
});
