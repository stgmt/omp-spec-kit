import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { lstatSync, mkdtempSync, mkdirSync, readFileSync, realpathSync, rmSync, symlinkSync, truncateSync, writeFileSync } from "node:fs";
import { access, readFile, readdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { GitClient } from "../../../src/service/git.js";
import { cleanupIsolatedGitWorktree, createIsolatedGitWorktree } from "../../../src/service/isolated-git.js";
import { noResetObstacles, protectedWorktreeDigest } from "../../../src/service/worktree-safety.js";
import { isolateGitEnvironment } from "../../helpers/git-env.mjs";

isolateGitEnvironment();

function fixture(t, attributes = "") {
  const parent = realpathSync(tmpdir());
  const root = mkdtempSync(path.join(parent, "omp-isolated-git-"));
  t.after(() => {
    assert.ok(lstatSync(root).isDirectory() && !lstatSync(root).isSymbolicLink());
    const resolved = realpathSync(root);
    assert.equal(path.dirname(resolved), parent);
    assert.ok(path.basename(resolved).startsWith("omp-isolated-git-"));
    rmSync(resolved, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
  });
  const source = path.join(root, "source");
  const mirror = path.join(root, "mirror.git");
  const hooks = path.join(root, "outside-hooks");
  const marker = path.join(root, "filter-or-hook-ran");
  mkdirSync(source); mkdirSync(hooks);
  const run = (cwd, ...args) => execFileSync("git", args, { cwd, encoding: "utf8", windowsHide: true }).trim();
  run(source, "init", "-q", "-b", "main");
  run(source, "config", "user.name", "fixture");
  run(source, "config", "user.email", "fixture@example.invalid");
  mkdirSync(path.join(source, ".specs", "demo"), { recursive: true });
  writeFileSync(path.join(source, ".specs", "demo", "README.md"), "# Demo\n");
  writeFileSync(path.join(source, ".gitignore"), "private.ignored\n");
  writeFileSync(path.join(source, ".specs", "demo", "FR.md"), Buffer.from([0, 255, 13, 10]));
  writeFileSync(path.join(source, "outside.bin"), "outside data\n");
  run(source, "add", ".");
  if (attributes) {
    writeFileSync(path.join(source, ".gitattributes"), attributes);
    run(source, "add", ".gitattributes");
  }
  run(source, "commit", "-q", "-m", "source");
  run(root, "clone", "-q", "--bare", source, mirror);
  const head = run(mirror, "rev-parse", "HEAD");
  const config = path.join(root, "user-config");
  const hookText = `#!/bin/sh\nprintf ran > '${marker.replaceAll("\\", "/")}'\n`;
  writeFileSync(path.join(hooks, "post-checkout"), hookText, { mode: 0o755 });
  writeFileSync(config, `[core]\n\thooksPath = ${hooks.replaceAll("\\", "/")}\n[filter "trap"]\n\tsmudge = false\n\tclean = false\n`);
  const env = { ...process.env, GIT_CONFIG_GLOBAL: config, GIT_CONFIG_PARAMETERS: "'filter.trap.smudge=false'",
    GIT_EXTERNAL_DIFF: "false", GIT_ATTR_SOURCE: "malicious", GIT_CONFIG_COUNT: "1",
    GIT_CONFIG_KEY_0: "filter.inherited.smudge", GIT_CONFIG_VALUE_0: "false" };
  const git = new GitClient({ defaultCwd: mirror, env, gitAuth: { token: "fixture-secret", url: "https://example.invalid" } });
  const mount = { cwd: root, mirrorDir: mirror, repoUrl: source, git, key: "fixture" };
  return { root, source, mirror, head, marker, config, run, mount };
}

test("scratch checkout isolates config and hooks while sharing only the Git objects", async (t) => {
  const f = fixture(t);
  const beforeConfig = readFileSync(f.config);
  const beforeRefs = f.run(f.mirror, "for-each-ref", "--format=%(refname):%(objectname)");
  let batches = 0;
  const originalBatch = GitClient.prototype.catFileBatch;
  const originalShow = GitClient.prototype.showBytes;
  GitClient.prototype.catFileBatch = function (...args) { batches += 1; return originalBatch.apply(this, args); };
  GitClient.prototype.showBytes = async () => { throw new Error("per-file Git reads are forbidden in this fixture"); };
  let scratch;
  try {
    scratch = await createIsolatedGitWorktree({ mount: f.mount, project: "demo", spec: "demo", branch: "spec-demo",
      ref: "refs/remotes/origin/spec-demo", head: f.head });
  } finally {
    GitClient.prototype.catFileBatch = originalBatch;
    GitClient.prototype.showBytes = originalShow;
  }
  assert.equal(batches, 1);
  assert.equal(await readFile(path.join(scratch.cwd, ".specs", "demo", "README.md"), "utf8"), "# Demo\n");
  assert.deepEqual(await readFile(path.join(scratch.cwd, ".specs", "demo", "FR.md")), Buffer.from([0, 255, 13, 10]));
  await assert.rejects(access(path.join(scratch.cwd, "outside.bin")), { code: "ENOENT" });
  await assert.rejects(access(f.marker), { code: "ENOENT" });
  const childEnv = scratch.git.childEnv();
  assert.equal(childEnv.GIT_CONFIG_NOSYSTEM, "1");
  assert.equal(childEnv.GIT_CONFIG_PARAMETERS, undefined);
  assert.equal(childEnv.GIT_EXTERNAL_DIFF, undefined);
  assert.equal(childEnv.GIT_ATTR_SOURCE, undefined);
  assert.equal(childEnv.GIT_CONFIG_COUNT, "1", "trusted Git auth remains available without inherited config");
  assert.notEqual(childEnv.GIT_CONFIG_KEY_0, "filter.inherited.smudge");
  assert.equal(childEnv.GIT_OBJECT_DIRECTORY, realpathSync(path.join(f.mirror, "objects")));
  writeFileSync(path.join(scratch.cwd, ".specs", "demo", "README.md"), "# Changed\n");
  await scratch.git.run(["add", ".specs/demo/README.md"], { cwd: scratch.cwd });
  await scratch.git.run(["-c", "user.name=fixture", "-c", "user.email=fixture@example.invalid", "commit", "-m", "scratch"], { cwd: scratch.cwd });
  const commit = await scratch.git.revParse("HEAD", { cwd: scratch.cwd });
  assert.equal(f.run(f.mirror, "cat-file", "-t", commit), "commit");
  assert.equal(f.run(f.mirror, "for-each-ref", "--format=%(refname):%(objectname)"), beforeRefs);
  assert.deepEqual(readFileSync(f.config), beforeConfig);
});

test("scratch supports long Windows paths without changing user Git configuration", async (t) => {
  const f = fixture(t);
  const slug = `long-spec-${"a".repeat(28)}`;
  const directory = path.join(f.source, ".specs", slug);
  mkdirSync(directory, { recursive: true });
  const name = `${slug}-use-cases.feature`;
  const content = "Feature: Long path\n  Scenario: Read\n    Given a document\n    Then it is visible\n";
  writeFileSync(path.join(directory, name), content);
  f.run(f.source, "add", ".");
  f.run(f.source, "commit", "-q", "-m", "long specification");
  const longRoot = path.join(f.root, "x".repeat(110));
  mkdirSync(longRoot);
  const mirror = path.join(longRoot, "mirror.git");
  f.run(f.root, "clone", "-q", "--bare", f.source, mirror);
  const head = f.run(mirror, "rev-parse", "HEAD");
  const configBefore = readFileSync(f.config);
  const scratch = await createIsolatedGitWorktree({ mount: { ...f.mount, cwd: longRoot, mirrorDir: mirror },
    project: "demo", spec: slug, branch: `spec-${slug}`, ref: `refs/remotes/origin/spec-${slug}`, head });
  const target = path.join(scratch.cwd, ".specs", slug, name);
  if (process.platform === "win32") assert.ok(target.length > 260, `fixture path length ${target.length}`);
  assert.equal(await readFile(target, "utf8"), content);
  assert.equal((await scratch.git.run(["status", "--porcelain"], { cwd: scratch.cwd })).stdout.trim(), "");
  writeFileSync(target, `${content}# edited\n`);
  await scratch.git.run(["add", `./.specs/${slug}/${name}`], { cwd: scratch.cwd });
  await scratch.git.run(["-c", "user.name=fixture", "-c", "user.email=fixture@example.invalid", "commit", "-m", "long path"], { cwd: scratch.cwd });
  const commit = await scratch.git.revParse("HEAD", { cwd: scratch.cwd });
  assert.equal(await scratch.git.show(commit, `.specs/${slug}/${name}`, { cwd: scratch.cwd }), `${content}# edited\n`);
  assert.deepEqual(readFileSync(f.config), configBefore);
});

async function publishedScratch(t) {
  const f = fixture(t);
  f.run(f.mirror, "update-ref", "refs/heads/spec-demo", f.head);
  const scratch = await createIsolatedGitWorktree({ mount: { ...f.mount, repoUrl: f.mirror }, project: "demo", spec: "demo", branch: "spec-demo",
    ref: "refs/remotes/origin/spec-demo", head: f.head });
  writeFileSync(path.join(scratch.cwd, ".specs", "demo", "README.md"), "# Published\n");
  await scratch.git.run(["add", ".specs/demo/README.md"], { cwd: scratch.cwd });
  await scratch.git.run(["-c", "user.name=fixture", "-c", "user.email=fixture@example.invalid", "commit", "-m", "published"], { cwd: scratch.cwd });
  const commit = await scratch.git.revParse("HEAD", { cwd: scratch.cwd });
  await scratch.git.run(["push", "origin", "HEAD:refs/heads/spec-demo"], { cwd: scratch.cwd });
  return { f, scratch, commit };
}

test("published, durably confirmed, fully known scratch can be cleaned safely", async (t) => {
  const { scratch, commit } = await publishedScratch(t);
  let calls = 0;
  const result = await cleanupIsolatedGitWorktree({ worktree: scratch, commit, expectedRefs: { [scratch.ref]: commit }, verifyDurable: async () => { calls += 1; return true; } });
  assert.deepEqual(result, { ok: true, removed: true });
  assert.equal(calls, 2);
  await assert.rejects(access(scratch.scratchRoot), { code: "ENOENT" });
});

for (const kind of ["ignored", "git-private", "unconfirmed"]) {
  test(`scratch with ${kind} data is retained`, async (t) => {
    const { scratch, commit } = await publishedScratch(t);
    let file = null;
    if (kind === "ignored") file = path.join(scratch.cwd, ".specs", "demo", "private.ignored");
    if (kind === "git-private") file = path.join(scratch.cwd, ".git", "user-private.txt");
    if (file) writeFileSync(file, "keep me\n");
    const result = await cleanupIsolatedGitWorktree({ worktree: scratch, commit, expectedRefs: { [scratch.ref]: commit }, verifyDurable: async () => kind !== "unconfirmed" });
    assert.equal(result.ok, false, JSON.stringify(result));
    assert.equal(result.code, kind === "unconfirmed" ? "SCRATCH_DURABLE_UNCONFIRMED" : "SCRATCH_CONTAINS_LOCAL_DATA");
    if (file) assert.equal(await readFile(file, "utf8"), "keep me\n");
    await access(scratch.scratchRoot);
  });
}

test("scratch rejects the total byte budget before writing checkout files", async (t) => {
  const f = fixture(t);
  await assert.rejects(createIsolatedGitWorktree({ mount: f.mount, project: "demo", spec: "demo", branch: "spec-demo",
    ref: "refs/remotes/origin/spec-demo", head: f.head, limits: { maxTotalBytes: 4 } }),
  { code: "SPEC_WORKTREE_STATE_UNKNOWN", causeCode: "SCRATCH_LIMIT_EXCEEDED" });
  const root = path.join(f.root, "write-scratch");
  const operations = await readdir(root);
  assert.equal(operations.length, 1);
  await assert.rejects(access(path.join(root, operations[0], "checkout", ".specs")), { code: "ENOENT" });
});

for (const attributes of ["*.md filter=trap\n", "*.md working-tree-encoding=UTF-16\n"]) {
  test(`scratch refuses unsupported attributes: ${attributes.trim()}`, async (t) => {
    const f = fixture(t, attributes);
    await assert.rejects(createIsolatedGitWorktree({ mount: f.mount, project: "demo", spec: "demo", branch: "spec-demo",
      ref: "refs/remotes/origin/spec-demo", head: f.head }), { code: "SPEC_WORKTREE_STATE_UNKNOWN" });
    await assert.rejects(access(f.marker), { code: "ENOENT" });
  });
}

test("scratch rejects a linked mirror before running Git", async (t) => {
  const f = fixture(t);
  const alias = path.join(f.root, "mirror-alias.git");
  try { symlinkSync(f.mirror, alias, process.platform === "win32" ? "junction" : "dir"); }
  catch (error) { if (["EPERM", "EACCES"].includes(error?.code)) return t.skip("creating a test link is not permitted"); throw error; }
  let invoked = false;
  const original = f.mount.git.run.bind(f.mount.git);
  f.mount.git.run = (...args) => { invoked = true; return original(...args); };
  await assert.rejects(createIsolatedGitWorktree({ mount: { ...f.mount, mirrorDir: alias }, project: "demo", spec: "demo", branch: "spec-demo",
    ref: "refs/remotes/origin/spec-demo", head: f.head }), { code: "SPEC_WORKTREE_STATE_UNKNOWN" });
  assert.equal(invoked, false);
  await assert.rejects(access(f.marker), { code: "ENOENT" });
});

for (const mode of ["120000", "160000"]) {
  test(`scratch retains unrelated Git tree mode ${mode} without checking it out`, async (t) => {
    const f = fixture(t);
    const object = mode === "160000" ? f.head : f.run(f.source, "hash-object", "-w", ".specs/demo/FR.md");
    f.run(f.source, "update-index", "--add", "--cacheinfo", `${mode},${object},unsafe-entry`);
    f.run(f.source, "commit", "-q", "-m", "unsafe tree");
    f.run(f.source, "push", "-q", f.mirror, "HEAD:refs/heads/main");
    const head = f.run(f.mirror, "rev-parse", "refs/heads/main");
    const scratch = await createIsolatedGitWorktree({ mount: f.mount, project: "demo", spec: "demo", branch: "spec-demo",
      ref: "refs/remotes/origin/spec-demo", head });
    await assert.rejects(access(path.join(scratch.cwd, "unsafe-entry")), { code: "ENOENT" });
    assert.match((await scratch.git.run(["ls-files", "-v", "unsafe-entry"], { cwd: scratch.cwd })).stdout, /^S /u);
    assert.equal(await scratch.git.run(["write-tree"], { cwd: scratch.cwd }).then((result) => result.stdout.trim()),
      f.run(f.mirror, "rev-parse", `${head}^{tree}`));
    await assert.rejects(access(f.marker), { code: "ENOENT" });
  });
}

test("scratch merge retains large unrelated blobs, links and submodules without materializing them", async (t) => {
  const f = fixture(t);
  const large = path.join(f.source, "large-unrelated.bin");
  writeFileSync(large, "");
  truncateSync(large, 33 * 1024 * 1024);
  f.run(f.source, "add", "large-unrelated.bin");
  const huge = f.run(f.source, "rev-parse", ":large-unrelated.bin");
  const blob = f.run(f.source, "hash-object", "-w", ".specs/demo/FR.md");
  f.run(f.source, "update-index", "--add", "--cacheinfo", `120000,${blob},outside-link`);
  f.run(f.source, "update-index", "--add", "--cacheinfo", `160000,${f.head},outside-submodule`);
  f.run(f.source, "update-index", "--add", "--cacheinfo", `100644,${huge},.specs/demo/assets/large.bin`);
  f.run(f.source, "update-index", "--add", "--cacheinfo", `120000,${blob},.specs/demo/assets/link`);
  f.run(f.source, "commit", "-q", "-m", "base with unrelated entries");
  const base = f.run(f.source, "rev-parse", "HEAD");
  f.run(f.source, "push", "-q", f.mirror, "HEAD:refs/heads/main");
  writeFileSync(path.join(f.source, ".specs", "demo", "README.md"), "# Topic\n");
  f.run(f.source, "add", ".specs/demo/README.md");
  f.run(f.source, "commit", "-q", "-m", "topic");
  const topic = f.run(f.source, "rev-parse", "HEAD");
  f.run(f.source, "push", "-q", f.mirror, "HEAD:refs/heads/topic");
  f.run(f.mirror, "update-ref", "refs/heads/spec-demo", base);
  const scratch = await createIsolatedGitWorktree({ mount: { ...f.mount, repoUrl: f.mirror }, project: "demo", spec: "demo", branch: "spec-demo",
    ref: "refs/remotes/origin/spec-demo", head: base, purpose: "merge" });
  assert.match(await protectedWorktreeDigest({ git: scratch.git, cwd: scratch.cwd, spec: "demo" }), /^[0-9a-f]{64}$/u);
  assert.equal(await noResetObstacles({ git: scratch.git, cwd: scratch.cwd, target: topic }), true);
  const untouched = ["large-unrelated.bin", "outside-link", "outside-submodule", ".specs/demo/assets/large.bin", ".specs/demo/assets/link"];
  for (const name of untouched) {
    await assert.rejects(access(path.join(scratch.cwd, name)), { code: "ENOENT" });
    assert.match((await scratch.git.run(["ls-files", "-v", name], { cwd: scratch.cwd })).stdout, /^S /u);
  }
  await scratch.git.run(["-c", "user.name=fixture", "-c", "user.email=fixture@example.invalid", "merge", "--no-ff", "--no-commit", topic], { cwd: scratch.cwd });
  const tree = (await scratch.git.run(["write-tree"], { cwd: scratch.cwd })).stdout.trim();
  for (const name of untouched) {
    assert.equal(await scratch.git.revParse(`${tree}:${name}`, { cwd: scratch.cwd }), f.run(f.mirror, "rev-parse", `${base}:${name}`));
    await assert.rejects(access(path.join(scratch.cwd, name)), { code: "ENOENT" });
  }
  await scratch.git.run(["-c", "user.name=fixture", "-c", "user.email=fixture@example.invalid", "commit", "-m", "merge"], { cwd: scratch.cwd });
  assert.match(await protectedWorktreeDigest({ git: scratch.git, cwd: scratch.cwd, spec: "demo" }), /^[0-9a-f]{64}$/u);
  writeFileSync(path.join(scratch.cwd, ".specs", "demo", "README.md"), "# Follow-up\n");
  await scratch.git.add([".specs/demo"], { cwd: scratch.cwd });
  await scratch.git.commit({ message: "scoped follow-up", authorName: "fixture", authorEmail: "fixture@example.invalid", cwd: scratch.cwd });
  const commit = await scratch.git.revParse("HEAD", { cwd: scratch.cwd });
  await scratch.git.run(["push", "origin", "HEAD:refs/heads/spec-demo"], { cwd: scratch.cwd });
  const cleaned = await cleanupIsolatedGitWorktree({ worktree: scratch, commit, expectedRefs: { [scratch.ref]: commit }, verifyDurable: async () => true });
  assert.deepEqual(cleaned, { ok: true, removed: true });
  for (const name of untouched) {
    assert.equal(f.run(f.mirror, "rev-parse", `${commit}:${name}`), f.run(f.mirror, "rev-parse", `${base}:${name}`));
  }
});
