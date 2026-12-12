import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { lstat, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { createStore } from "../../../src/service/ledger.js";
import { GitClient } from "../../../src/service/git.js";
import { createIsolatedGitWorktree } from "../../../src/service/isolated-git.js";
import { openScratchWrite, recordScratchTree, recordScratchCommit, recordReconciledScratchCommit, recordReconciledBase, readScratchCommit, confirmScratchWrite, releaseScratchProtection } from "../../../src/service/write-intent.js";
import { isolateGitEnvironment } from "../../helpers/git-env.mjs";

isolateGitEnvironment();

for (const driver of ["sqlite", "jsonl"]) {
  test(`${driver} scratch write intent binds request, exact tree and remote commit`, async (t) => {
    const parent = await realpath(tmpdir());
    const root = await mkdtemp(path.join(parent, "omp-write-intent-"));
    let store;
    t.after(async () => {
      await store?.close();
      const stat = await lstat(root);
      assert.ok(stat.isDirectory() && !stat.isSymbolicLink());
      const actual = await realpath(root);
      assert.equal(path.dirname(actual), parent);
      assert.ok(path.basename(actual).startsWith("omp-write-intent-"));
      await rm(actual, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
    });
    const source = path.join(root, "source"), mirror = path.join(root, "mirror.git");
    await mkdir(path.join(source, ".specs", "demo"), { recursive: true });
    await writeFile(path.join(source, ".specs", "demo", "README.md"), "# Before\n");
    const run = (cwd, ...args) => execFileSync("git", args, { cwd, windowsHide: true, encoding: "utf8" }).trim();
    run(source, "init", "-q", "-b", "spec-demo");
    run(source, "config", "user.name", "Fixture");
    run(source, "config", "user.email", "fixture@example.invalid");
    run(source, "add", ".");
    run(source, "commit", "-q", "-m", "seed");
    run(root, "clone", "-q", "--bare", source, mirror);
    const head = run(mirror, "rev-parse", "HEAD");
    const git = new GitClient({ defaultCwd: mirror });
    const mount = { cwd: root, mirrorDir: mirror, repoUrl: mirror, git, key: "fixture" };
    const scratch = await createIsolatedGitWorktree({ mount, project: "team/project", spec: "demo", branch: "spec-demo",
      ref: "refs/remotes/origin/spec-demo", head });
    const scope = { project: "team/project", repository: "a".repeat(64), spec: "demo", topic: null };
    const file = path.join(root, "registry");
    store = await createStore({ file, driver });
    const args = { store, scope, requestId: "request-1", requestHash: "b".repeat(64), principal: "c".repeat(64), baseCommit: head };
    let intent = await openScratchWrite(args);
    assert.equal(intent.value.state, "preparing");
    await assert.rejects(openScratchWrite({ ...args, requestHash: "d".repeat(64) }), { code: "WRITE_INTENT_CONFLICT" });
    await writeFile(path.join(scratch.cwd, ".specs", "demo", "README.md"), "# After\n");
    await scratch.git.add([".specs/demo/README.md"], { cwd: scratch.cwd });
    const tree = (await scratch.git.run(["write-tree"], { cwd: scratch.cwd })).stdout.trim();
    intent = await recordScratchTree({ store, scope, intent, worktree: scratch, tree, response: { outcome: "APPLIED" } });
    assert.equal(run(mirror, "rev-parse", `refs/omp-spec-kit/prepared-write/${intent.key}/tree`), tree);
    await assert.rejects(recordScratchTree({ store, scope, intent, worktree: scratch, tree: "f".repeat(40), response: { outcome: "APPLIED" } }), { code: "WRITE_INTENT_CONFLICT" });
    await scratch.git.commit({ message: "fixture write", authorName: "Fixture", authorEmail: "fixture@example.invalid", cwd: scratch.cwd });
    const commit = await scratch.git.revParse("HEAD", { cwd: scratch.cwd });
    intent = await recordScratchCommit({ store, scope, intent, worktree: scratch, commit });
    assert.equal(run(mirror, "rev-parse", `refs/omp-spec-kit/prepared-write/${intent.key}/commit`), commit);
    await assert.rejects(confirmScratchWrite({ store, scope, intent, worktree: scratch }), { code: "WRITE_INTENT_CONFLICT" });
    assert.equal(run(mirror, "rev-parse", "refs/heads/spec-demo"), head);
    await scratch.git.run(["push", "origin", "HEAD:refs/heads/spec-demo"], { cwd: scratch.cwd });
    intent = await confirmScratchWrite({ store, scope, intent, worktree: scratch });
    assert.equal(intent.value.state, "confirmed");
    await releaseScratchProtection({ store, scope, intent, worktree: scratch });
    assert.equal(run(mirror, "for-each-ref", "--format=%(refname)", `refs/omp-spec-kit/prepared-write/${intent.key}`), "");
    await store.close();
    store = await createStore({ file, driver });
    const replay = await openScratchWrite({ ...args, store, baseCommit: commit });
    assert.equal(replay.value.commit, commit);
    assert.equal(await readFile(path.join(source, ".specs", "demo", "README.md"), "utf8"), "# Before\n");
  });
}

async function intentFixture(t, driver = "sqlite") {
  const parent = await realpath(tmpdir());
  const root = await mkdtemp(path.join(parent, "omp-write-intent-reconciled-"));
  let store;
  t.after(async () => {
    await store?.close();
    const stat = await lstat(root);
    assert.ok(stat.isDirectory() && !stat.isSymbolicLink());
    const actual = await realpath(root);
    assert.equal(path.dirname(actual), parent);
    assert.ok(path.basename(actual).startsWith("omp-write-intent-reconciled-"));
    await rm(actual, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
  });
  const source = path.join(root, "source"), mirror = path.join(root, "mirror.git");
  await mkdir(path.join(source, ".specs", "demo"), { recursive: true });
  await writeFile(path.join(source, ".specs", "demo", "README.md"), "# Before\n");
  await writeFile(path.join(source, "OTHER.txt"), "v1\n");
  const run = (cwd, ...args) => execFileSync("git", args, { cwd, windowsHide: true, encoding: "utf8" }).trim();
  run(source, "init", "-q", "-b", "spec-demo");
  run(source, "config", "user.name", "Fixture");
  run(source, "config", "user.email", "fixture@example.invalid");
  run(source, "add", ".");
  run(source, "commit", "-q", "-m", "seed");
  run(root, "clone", "-q", "--bare", source, mirror);
  const head = run(mirror, "rev-parse", "HEAD");
  const git = new GitClient({ defaultCwd: mirror });
  const mount = { cwd: root, mirrorDir: mirror, repoUrl: mirror, git, key: "fixture" };
  const scratch = await createIsolatedGitWorktree({ mount, project: "team/project", spec: "demo", branch: "spec-demo",
    ref: "refs/remotes/origin/spec-demo", head });
  const scope = { project: "team/project", repository: "a".repeat(64), spec: "demo", topic: null };
  store = await createStore({ file: path.join(root, "registry"), driver });
  return { root, source, mirror, scratch, scope, store, run, head };
}

test("reconciled archive write records by archive destination and confirms after rebase", async (t) => {
  const { root, source, mirror, scratch, scope, store, run, head } = await intentFixture(t);
  const receipt = { archive: { destination: ".specs/archive/demo" }, changedDocuments: [] };
  let intent = await openScratchWrite({ store, scope, requestId: "archive-1", requestHash: "b".repeat(64), principal: "c".repeat(64), baseCommit: head });
  // Archive move staged in the scratch tree.
  await mkdir(path.join(scratch.cwd, ".specs", "archive", "demo"), { recursive: true });
  await scratch.git.run(["mv", ".specs/demo/README.md", ".specs/archive/demo/README.md"], { cwd: scratch.cwd });
  await scratch.git.add([".specs/archive/demo/README.md"], { cwd: scratch.cwd });
  const tree = (await scratch.git.run(["write-tree"], { cwd: scratch.cwd })).stdout.trim();
  intent = await recordScratchTree({ store, scope, intent, worktree: scratch, tree, response: { outcome: "APPLIED", receipt } });
  await scratch.git.commit({ message: "archive fixture", authorName: "Fixture", authorEmail: "fixture@example.invalid", cwd: scratch.cwd });
  const botCommit = await scratch.git.revParse("HEAD", { cwd: scratch.cwd });
  intent = await recordScratchCommit({ store, scope, intent, worktree: scratch, commit: botCommit });
  // Remote advances out of band (root file only); rebase replays the archive
  // commit onto it, then the reconciled recording must accept the new commit
  // because the archived subtree is byte-identical.
  await writeFile(path.join(source, "OTHER.txt"), "v2\n");
  run(source, "add", ".");
  run(source, "commit", "-q", "-m", "operator move");
  const moved = run(source, "rev-parse", "HEAD");
  run(source, "push", "-q", mirror, "HEAD:refs/heads/spec-demo");
  run(mirror, "fetch", "-q", "origin", "spec-demo");
  await scratch.git.fetch({ cwd: scratch.cwd });
  await scratch.git.run(["-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "rebase", `origin/spec-demo`], { cwd: scratch.cwd });
  const rebased = await scratch.git.revParse("HEAD", { cwd: scratch.cwd });
  assert.notEqual(rebased, botCommit);
  const allowedPaths = [".specs/archive/demo/", ".specs/demo/", ".spec-kit.json"];
  intent = await recordReconciledScratchCommit({ store, scope, intent, worktree: scratch, commit: rebased, rebasedOnto: moved, allowedPaths });
  assert.equal(intent.value.commit, rebased);
  assert.equal(intent.value.reconciled, true);
  // Mutation guard: a rebased commit whose archived subtree differs from the
  // staged tree must be refused (kills removal of the subtree comparison).
  await writeFile(path.join(scratch.cwd, ".specs", "archive", "demo", "README.md"), "# Tampered\n");
  await scratch.git.add([".specs/archive/demo/README.md"], { cwd: scratch.cwd });
  const tamperedTree = (await scratch.git.run(["write-tree"], { cwd: scratch.cwd })).stdout.trim();
  const tampered = (await scratch.git.run(["-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid",
    "commit-tree", tamperedTree, "-p", head, "-m", "tampered archive"], { cwd: scratch.cwd })).stdout.trim();
  await assert.rejects(
    recordReconciledScratchCommit({ store, scope, intent, worktree: scratch, commit: tampered, rebasedOnto: moved, allowedPaths }),
    { code: "WRITE_INTENT_CONFLICT" },
  );
  await scratch.git.run(["reset", "--hard", rebased], { cwd: scratch.cwd });
  // Mutation guard: an intent recorded against a commit whose archived
  // subtree differs must not confirm even when the remote tip equals that
  // commit — only the subtree comparison refuses it.
  await scratch.git.run(["push", "--force", "origin", `${tampered}:refs/heads/spec-demo`], { cwd: scratch.cwd });
  const tamperedValue = { ...intent.value, commit: tampered };
  const savedTampered = await store.compareAndSetScopedAuthority("write-intent", scope, intent.key, intent.digest, tamperedValue);
  assert.equal(savedTampered.ok, true);
  await assert.rejects(
    confirmScratchWrite({ store, scope, intent: { key: intent.key, status: "present", digest: savedTampered.digest, value: tamperedValue }, worktree: scratch }),
    { code: "WRITE_INTENT_CONFLICT" },
  );
  await scratch.git.run(["push", "--force", "origin", `${rebased}:refs/heads/spec-demo`], { cwd: scratch.cwd });
  const restored = await store.compareAndSetScopedAuthority("write-intent", scope, intent.key, savedTampered.digest, intent.value);
  assert.equal(restored.ok, true);
  intent = await confirmScratchWrite({ store, scope, intent: { ...intent, digest: restored.digest }, worktree: scratch });
  assert.equal(intent.value.state, "confirmed");
  assert.equal(run(mirror, "rev-parse", "refs/heads/spec-demo"), rebased);
});

test("recordReconciledBase advances a tree-state intent to a descendant replay tip", async (t) => {
  const { mirror, scratch, scope, store, run, head } = await intentFixture(t);
  let intent = await openScratchWrite({ store, scope, requestId: "replay-1", requestHash: "b".repeat(64), principal: "c".repeat(64), baseCommit: head });
  await writeFile(path.join(scratch.cwd, ".specs", "demo", "README.md"), "# After\n");
  await scratch.git.add([".specs/demo/README.md"], { cwd: scratch.cwd });
  const tree = (await scratch.git.run(["write-tree"], { cwd: scratch.cwd })).stdout.trim();
  intent = await recordScratchTree({ store, scope, intent, worktree: scratch, tree, response: { outcome: "APPLIED" } });
  assert.equal(intent.value.state, "tree");
  await scratch.git.commit({ message: "fixture write", authorName: "Fixture", authorEmail: "fixture@example.invalid", cwd: scratch.cwd });
  const descendant = await scratch.git.revParse("HEAD", { cwd: scratch.cwd });
  intent = await recordReconciledBase({ store, scope, intent, worktree: scratch, commit: descendant });
  assert.equal(intent.value.baseCommit, descendant);
  assert.equal(intent.value.state, "tree");
  assert.equal(intent.value.reconciled, true);
  // A commit from outside the recorded base chain is refused.
  const other = run(mirror, "rev-parse", "HEAD");
  assert.notEqual(other, descendant);
  await assert.rejects(
    recordReconciledBase({ store, scope, intent, worktree: scratch, commit: other }),
    { code: "WRITE_INTENT_CONFLICT" },
  );
  // A retry replays the same local commits onto the same origin and gets a
  // sibling tip (new committer time): recording it must succeed and keep
  // the original replay origin.
  await scratch.git.run(["reset", "--hard", head], { cwd: scratch.cwd });
  await writeFile(path.join(scratch.cwd, ".specs", "demo", "README.md"), "# After\n");
  await scratch.git.add([".specs/demo/README.md"], { cwd: scratch.cwd });
  await scratch.git.commit({ message: "fixture write retry", authorName: "Fixture", authorEmail: "fixture@example.invalid", cwd: scratch.cwd });
  const sibling = await scratch.git.revParse("HEAD", { cwd: scratch.cwd });
  assert.notEqual(sibling, descendant);
  intent = await recordReconciledBase({ store, scope, intent, worktree: scratch, commit: sibling });
  assert.equal(intent.value.baseCommit, sibling);
  assert.equal(intent.value.replayOrigin, head);
  // Once the prepared commit is recorded, the base may no longer move.
  intent = await recordScratchCommit({ store, scope, intent, worktree: scratch, commit: sibling });
  assert.equal(intent.value.state, "commit");
  await assert.rejects(
    recordReconciledBase({ store, scope, intent, worktree: scratch, commit: descendant }),
    { code: "WRITE_INTENT_CONFLICT" },
  );
});

test("reconciled recording refuses paths outside the reviewed write", async (t) => {
  const { source, mirror, scratch, scope, store, run, head } = await intentFixture(t);
  let intent = await openScratchWrite({ store, scope, requestId: "paths-1", requestHash: "b".repeat(64), principal: "c".repeat(64), baseCommit: head });
  await writeFile(path.join(scratch.cwd, ".specs", "demo", "README.md"), "# After\n");
  await scratch.git.add([".specs/demo/README.md"], { cwd: scratch.cwd });
  const tree = (await scratch.git.run(["write-tree"], { cwd: scratch.cwd })).stdout.trim();
  intent = await recordScratchTree({ store, scope, intent, worktree: scratch, tree, response: { outcome: "APPLIED" } });
  await scratch.git.commit({ message: "fixture write", authorName: "Fixture", authorEmail: "fixture@example.invalid", cwd: scratch.cwd });
  const botCommit = await scratch.git.revParse("HEAD", { cwd: scratch.cwd });
  intent = await recordScratchCommit({ store, scope, intent, worktree: scratch, commit: botCommit });
  // Remote moves (root file only); rebase replays the bot commit onto it.
  await writeFile(path.join(source, "OTHER.txt"), "v2\n");
  run(source, "add", ".");
  run(source, "commit", "-q", "-m", "operator move");
  const moved = run(source, "rev-parse", "HEAD");
  run(source, "push", "-q", mirror, "HEAD:refs/heads/spec-demo");
  await scratch.git.fetch({ cwd: scratch.cwd });
  await scratch.git.run(["-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "rebase", "origin/spec-demo"], { cwd: scratch.cwd });
  const rebased = await scratch.git.revParse("HEAD", { cwd: scratch.cwd });
  // A commit with the correct sole parent (moved) but an extra path outside
  // the reviewed write must be refused at record time.
  await mkdir(path.join(scratch.cwd, ".specs", "other"), { recursive: true });
  await writeFile(path.join(scratch.cwd, ".specs", "other", "README.md"), "# Other\n");
  await scratch.git.add([".specs/other/README.md"], { cwd: scratch.cwd });
  const badTree = (await scratch.git.run(["write-tree"], { cwd: scratch.cwd })).stdout.trim();
  const bad = (await scratch.git.run(["-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid",
    "commit-tree", badTree, "-p", moved, "-m", "outside paths"], { cwd: scratch.cwd })).stdout.trim();
  const allowedPaths = [".specs/demo/"];
  await assert.rejects(
    recordReconciledScratchCommit({ store, scope, intent, worktree: scratch, commit: bad, rebasedOnto: moved, allowedPaths }),
    { code: "WRITE_INTENT_CONFLICT" },
  );
  intent = await recordReconciledScratchCommit({ store, scope, intent, worktree: scratch, commit: rebased, rebasedOnto: moved, allowedPaths });
  assert.equal(intent.value.commit, rebased);
  assert.deepEqual(intent.value.allowedPaths, allowedPaths);
  // Pointing the protected ref at the correct-parent but outside-paths commit
  // must refuse on resume and on confirm (only the diff binding refuses).
  run(mirror, "update-ref", `refs/omp-spec-kit/prepared-write/${intent.key}/commit`, bad);
  await assert.rejects(readScratchCommit({ intent, worktree: scratch }), { code: "WRITE_INTENT_CONFLICT" });
  run(mirror, "update-ref", "refs/heads/spec-demo", bad);
  const badValue = { ...intent.value, commit: bad };
  const savedBad = await store.compareAndSetScopedAuthority("write-intent", scope, intent.key, intent.digest, badValue);
  assert.equal(savedBad.ok, true);
  await assert.rejects(
    confirmScratchWrite({ store, scope, intent: { key: intent.key, status: "present", digest: savedBad.digest, value: badValue }, worktree: scratch }),
    { code: "WRITE_INTENT_CONFLICT" },
  );
});
