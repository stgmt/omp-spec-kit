import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { access, lstat, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { GitClient } from "../../../src/service/git.js";
import { hasPendingRetirement, noResetObstacles, protectedWorktreeDigest, safeAbsentWorktreePath } from "../../../src/service/worktree-safety.js";
import { sha256 } from "../../../src/authoring/transactions.js";
import { isolateGitEnvironment } from "../../helpers/git-env.mjs";

isolateGitEnvironment();

async function fixture(t) {
  const parent = await realpath(tmpdir());
  const root = await mkdtemp(path.join(parent, "omp-worktree-safety-"));
  t.after(async () => {
    const stat = await lstat(root);
    assert.ok(stat.isDirectory() && !stat.isSymbolicLink());
    const target = await realpath(root);
    assert.equal(path.dirname(target), parent);
    assert.ok(path.basename(target).startsWith("omp-worktree-safety-"));
    await rm(target, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
  });
  const run = (...args) => execFileSync("git", args, { cwd: root, encoding: "utf8", windowsHide: true }).trim();
  run("init", "-q", "-b", "main");
  run("config", "user.name", "fixture");
  run("config", "user.email", "fixture@example.invalid");
  run("config", "core.autocrlf", "false");
  await mkdir(path.join(root, ".specs", "demo"), { recursive: true });
  await writeFile(path.join(root, ".gitignore"), "*.ignored\n");
  await writeFile(path.join(root, "outside.txt"), "original\n");
  await writeFile(path.join(root, ".specs", "demo", "README.md"), "# Demo\n");
  await writeFile(path.join(root, ".specs", "demo", "legacy.ignored"), "old tracked\n");
  await writeFile(path.join(root, "outside.ignored"), "old outside\n");
  run("add", ".gitignore", "outside.txt", ".specs/demo/README.md");
  run("add", "-f", ".specs/demo/legacy.ignored", "outside.ignored");
  run("commit", "-q", "-m", "base");
  const base = run("rev-parse", "HEAD");
  run("rm", "-q", ".specs/demo/legacy.ignored", "outside.ignored");
  run("commit", "-q", "-m", "target");
  const git = new GitClient({ defaultCwd: root });
  return { root, run, git, base, options: { git, cwd: root, spec: "demo" } };
}

for (const flag of ["assume-unchanged", "skip-worktree"]) {
  test(`raw checkout guard rejects ${flag} and preserves outside bytes`, async (t) => {
    const f = await fixture(t);
    assert.match(await protectedWorktreeDigest(f.options), /^[0-9a-f]{64}$/u);
    f.run("update-index", `--${flag}`, "outside.txt");
    await writeFile(path.join(f.root, "outside.txt"), "user content\r\n");
    assert.equal(await protectedWorktreeDigest(f.options), null);
    assert.equal(await readFile(path.join(f.root, "outside.txt"), "utf8"), "user content\r\n");
    assert.match(f.run("ls-files", "-v", "outside.txt"), flag === "skip-worktree" ? /^S /u : /^[a-z] /u);
  });
}

test("ignored files in the spec and on either target-tree path block destructive restoration", async (t) => {
  const f = await fixture(t);
  const local = path.join(f.root, ".specs", "demo", "extra.ignored");
  await writeFile(local, "private\n");
  assert.equal(await protectedWorktreeDigest(f.options), null);
  await rm(local);
  for (const file of [path.join(f.root, ".specs", "demo", "legacy.ignored"), path.join(f.root, "outside.ignored")]) {
    await writeFile(file, "new ignored bytes\n");
    assert.equal(f.run("status", "--porcelain=v1", "--untracked-files=all"), "");
    assert.equal(await noResetObstacles({ git: f.git, cwd: f.root, target: f.base }), false);
    assert.equal(await readFile(file, "utf8"), "new ignored bytes\n");
    await rm(file);
  }
  assert.equal(await noResetObstacles({ git: f.git, cwd: f.root, target: f.base }), true);
});

test("a configured smudge or clean filter is rejected without executing either", async (t) => {
  const f = await fixture(t);
  const marker = path.join(f.root, "filter-executed");
  await writeFile(path.join(f.root, ".gitattributes"), "*.md filter=probe\n");
  f.run("add", ".gitattributes");
  f.run("commit", "-q", "-m", "attributes");
  const command = `node -e "require('fs').writeFileSync(${JSON.stringify(marker)}, 'executed')"`;
  f.run("config", "filter.probe.smudge", command);
  f.run("config", "filter.probe.clean", command);
  assert.equal(await protectedWorktreeDigest(f.options), null);
  await assert.rejects(access(marker), { code: "ENOENT" });
});

test("an incomplete checkout retirement blocks only the exact branch", async (t) => {
  const f = await fixture(t);
  const directory = path.join(f.root, "retirement-pending");
  assert.equal(await hasPendingRetirement({ cwd: f.root, branch: "spec-demo" }), false);
  await mkdir(directory);
  await writeFile(path.join(directory, `${sha256("spec-demo")}.json`), "pending");
  assert.equal(await hasPendingRetirement({ cwd: f.root, branch: "spec-demo" }), true);
  assert.equal(await hasPendingRetirement({ cwd: f.root, branch: "spec-other" }), false);
});

test("new archive paths must be absent and contained in the checkout", async (t) => {
  const f = await fixture(t);
  assert.equal(await safeAbsentWorktreePath({ cwd: f.root, relative: ".specs/archive/demo" }), true);
  assert.equal(await safeAbsentWorktreePath({ cwd: f.root, relative: ".specs/demo/README.md" }), false);
  assert.equal(await safeAbsentWorktreePath({ cwd: f.root, relative: "../outside" }), false);
});
