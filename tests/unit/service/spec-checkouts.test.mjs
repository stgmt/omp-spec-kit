import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { GitClient } from "../../../src/service/git.js";
import { ensureMirror, ensureWorktree } from "../../../src/service/spec-checkouts.js";

let root;
let source;
let mirror;
let worktree;
let git;

function run(cwd, ...args) {
  return execFileSync("git", args, { cwd, encoding: "utf8", windowsHide: true });
}

before(() => {
  root = mkdtempSync(path.join(tmpdir(), "omp-spec-checkouts-"));
  source = path.join(root, "source");
  mirror = path.join(root, "mirror.git");
  worktree = path.join(root, "worktrees", "teams-task-sync");
  execFileSync("git", ["init", "-q", "-b", "main", source], { windowsHide: true });
  run(source, "config", "user.name", "test");
  run(source, "config", "user.email", "test@example.invalid");
  writeFileSync(path.join(source, "README.md"), "# code\n");
  run(source, "add", "README.md");
  run(source, "commit", "-q", "-m", "main");
  run(source, "checkout", "-q", "--orphan", "spec-teams-task-sync");
  run(source, "rm", "-rf", "--ignore-unmatch", ".");
  writeFileSync(path.join(source, ".spec-kit.json"), '{"schema":"omp-spec-kit/spec-binding@1"}\n');
  run(source, "add", "-A");
  run(source, "commit", "-q", "-m", "spec");
  run(source, "checkout", "-q", "main");
  git = new GitClient({ defaultCwd: root });
});

after(() => {
  const tempRoot = realpathSync(tmpdir());
  assert.ok(lstatSync(root).isDirectory() && !lstatSync(root).isSymbolicLink());
  const target = realpathSync(root);
  assert.equal(path.dirname(target), tempRoot);
  assert.ok(path.basename(target).startsWith("omp-spec-checkouts-"));
  rmSync(target, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
});

describe("per-spec mirror and worktree", () => {
  it("clones a mirror and checks out the spec branch", async () => {
    const created = await ensureMirror({ git, repoUrl: source, mirrorDir: mirror, cwd: root });
    assert.equal(created.created, true);
    const checked = await ensureWorktree({ git, mirrorDir: mirror, worktreeDir: worktree, branch: "spec-teams-task-sync", cwd: root });
    assert.equal(checked.reused, false);
    assert.equal(readFileSync(path.join(worktree, ".spec-kit.json"), "utf8").includes("spec-binding"), true);
  });

  it("mirrors only spec branches, not the host repository's main", async () => {
    const refs = execFileSync("git", ["--git-dir", mirror, "for-each-ref", "--format=%(refname)", "refs/remotes/origin"], { cwd: root, encoding: "utf8", windowsHide: true });
    const names = refs.trim().split(/\r?\n/u);
    assert.deepEqual(names, ["refs/remotes/origin/spec-teams-task-sync"]);
    assert.ok(!names.includes("refs/remotes/origin/main"), "main must NOT be mirrored");
  });

  it("reuses an existing worktree on the same branch", async () => {
    const checked = await ensureWorktree({ git, mirrorDir: mirror, worktreeDir: worktree, branch: "spec-teams-task-sync", cwd: root });
    assert.equal(checked.reused, true);
  });

  it("preserves unrelated refs and a unique checked-out commit when refreshing a mirror", async () => {
    run(mirror, "update-ref", "refs/remotes/origin/main", "refs/remotes/origin/spec-teams-task-sync");
    run(mirror, "update-ref", "refs/heads/main", "refs/remotes/origin/spec-teams-task-sync");
    run(worktree, "config", "user.email", "test@example.invalid");
    run(worktree, "config", "user.name", "test");
    run(worktree, "checkout", "-q", "-b", "foreign-fixture");
    writeFileSync(path.join(worktree, "foreign.txt"), "unique user content\n");
    run(worktree, "add", "foreign.txt");
    run(worktree, "commit", "-q", "-m", "user commit");
    const unique = run(worktree, "rev-parse", "HEAD").trim();
    await ensureMirror({ git, repoUrl: source, mirrorDir: mirror, cwd: root });
    const refs = run(mirror, "for-each-ref", "--format=%(refname)", "refs/remotes/origin", "refs/heads").trim().split(/\r?\n/u).filter(Boolean);
    assert.ok(refs.includes("refs/remotes/origin/main"));
    assert.ok(refs.includes("refs/heads/main"));
    assert.ok(refs.includes("refs/heads/foreign-fixture"));
    assert.equal(run(worktree, "rev-parse", "HEAD").trim(), unique);
    assert.equal(run(mirror, "rev-parse", "refs/heads/foreign-fixture").trim(), unique);
    assert.equal(readFileSync(path.join(worktree, "foreign.txt"), "utf8"), "unique user content\n");
    run(worktree, "checkout", "-q", "spec-teams-task-sync");
  });

  it("commits in the worktree and pushes back to the source", async () => {
    writeFileSync(path.join(worktree, "README.md"), "# spec change\n");
    run(worktree, "config", "user.email", "test@example.invalid");
    run(worktree, "config", "user.name", "test");
    run(worktree, "add", "README.md");
    run(worktree, "commit", "-q", "-m", "spec change");
    run(worktree, "push", "-q", "origin", "HEAD:spec-teams-task-sync");
    const log = run(source, "log", "--format=%s", "-1", "spec-teams-task-sync").trim();
    assert.equal(log, "spec change");
  });

  it("preserves tracked, untracked and ignored bytes on reads or a branch mismatch", async () => {
    const tracked = path.join(worktree, ".spec-kit.json");
    const untracked = path.join(worktree, "local-note.txt");
    const ignored = path.join(worktree, "private-note.ignored");
    const excludes = path.join(root, "local-excludes");
    writeFileSync(excludes, "*.ignored\n");
    run(worktree, "config", "core.excludesFile", excludes);
    writeFileSync(tracked, "tracked user bytes\r\n");
    writeFileSync(untracked, "untracked user bytes\n");
    writeFileSync(ignored, "ignored user bytes\n");
    const expected = [tracked, untracked, ignored].map((file) => readFileSync(file));
    const args = { git, mirrorDir: mirror, worktreeDir: worktree, cwd: root };
    assert.equal((await ensureWorktree({ ...args, branch: "spec-teams-task-sync" })).reused, true);
    await assert.rejects(ensureWorktree({ ...args, branch: "spec-other" }), { code: "SPEC_WORKTREE_CONFLICT" });
    for (const [index, file] of [tracked, untracked, ignored].entries()) assert.deepEqual(readFileSync(file), expected[index]);
  });

  it("preserves files when existing worktree metadata is corrupt", async () => {
    const corrupt = path.join(root, "corrupt-worktree");
    mkdirSync(corrupt);
    const marker = path.join(corrupt, ".git");
    const userFile = path.join(corrupt, "private-note.ignored");
    writeFileSync(marker, "gitdir: invalid-existing-metadata\n");
    writeFileSync(userFile, "preserve me\n");
    await assert.rejects(ensureWorktree({ git, mirrorDir: mirror, worktreeDir: corrupt, branch: "spec-teams-task-sync", cwd: root }));
    assert.equal(readFileSync(marker, "utf8"), "gitdir: invalid-existing-metadata\n");
    assert.equal(readFileSync(userFile, "utf8"), "preserve me\n");
  });

  it("serializes concurrent mirror initialization before another reader fetches", async () => {
    const directory = path.join(root, "concurrent-init");
    const target = path.join(directory, "mirror.git");
    let started, release;
    const initialized = new Promise((resolve) => { started = resolve; });
    const paused = new Promise((resolve) => { release = resolve; });
    const hooked = Object.create(git);
    hooked.run = async (args, options) => {
      const result = await git.run(args, options);
      if (args[0] === "init" && args[2] === target) { started(); await paused; }
      return result;
    };
    const first = ensureMirror({ git: hooked, repoUrl: source, mirrorDir: target, cwd: directory });
    await initialized;
    let settled = false;
    const second = ensureMirror({ git, repoUrl: source, mirrorDir: target, cwd: directory }).finally(() => { settled = true; });
    try {
      await new Promise((resolve) => setTimeout(resolve, 100));
      assert.equal(settled, false, "the second reader must wait for origin and fetch");
    } finally { release(); }
    const [created, refreshed] = await Promise.all([first, second]);
    assert.equal(created.created, true);
    assert.equal(refreshed.created, false);
    assert.match(run(target, "rev-parse", "refs/remotes/origin/spec-teams-task-sync").trim(), /^[0-9a-f]{40,64}$/u);
  });

  it("does not rewrite a partial mirror with no verified origin", async () => {
    const directory = path.join(root, "partial-init"), target = path.join(directory, "mirror.git");
    mkdirSync(directory);
    run(directory, "init", "--bare", target);
    const config = path.join(target, "config");
    const before = readFileSync(config);
    await assert.rejects(ensureMirror({ git, repoUrl: source, mirrorDir: target, cwd: directory }), { code: "SPEC_MIRROR_STATE_UNKNOWN" });
    assert.deepEqual(readFileSync(config), before);
  });

  it("refuses a linked mirror before running Git", async (t) => {
    const directory = path.join(root, "linked-init"), target = path.join(directory, "mirror.git");
    mkdirSync(directory);
    try { symlinkSync(mirror, target, process.platform === "win32" ? "junction" : "dir"); }
    catch (error) { if (["EPERM", "EACCES"].includes(error?.code)) return t.skip("creating a test link is not permitted"); throw error; }
    const before = readFileSync(path.join(mirror, "config"));
    let ran = false;
    const guarded = Object.create(git);
    guarded.run = async () => { ran = true; throw new Error("Git must not run"); };
    await assert.rejects(ensureMirror({ git: guarded, repoUrl: source, mirrorDir: target, cwd: directory }), { code: "SPEC_MIRROR_STATE_UNKNOWN" });
    assert.equal(ran, false);
    assert.deepEqual(readFileSync(path.join(mirror, "config")), before);
  });
});
