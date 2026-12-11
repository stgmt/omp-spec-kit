import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { lstat, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { createStore } from "../../../src/service/ledger.js";
import { GitClient } from "../../../src/service/git.js";
import { createIsolatedGitWorktree } from "../../../src/service/isolated-git.js";
import { openScratchWrite, recordScratchTree, recordScratchCommit, confirmScratchWrite, releaseScratchProtection } from "../../../src/service/write-intent.js";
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
