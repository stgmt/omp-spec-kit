import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { lstat, mkdir, mkdtemp, readFile, readdir, realpath, rm, symlink, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { test } from "node:test";
import { startService } from "../../src/service/index.js";
import { GitClient } from "../../src/service/git.js";
import { seedSpecBranch } from "./lib/spec-repo.mjs";
import { startMigrationAuthMock } from "./lib/migration-http-auth.mjs";
import { isolateGitEnvironment } from "../helpers/git-env.mjs";

const exec = promisify(execFile);
const project = "stgmt/alpha";
const spec = "retained-demo";
const branch = `spec-${spec}`;
const identity = { name: "spec-bot", email: "bot@example.invalid" };
const git = async (cwd, args) => (await exec("git", args, { cwd })).stdout.trim();

async function assertNoLinks(dir) {
  for (const entry of await readdir(dir)) {
    const target = path.join(dir, entry);
    const stat = await lstat(target);
    assert.equal(stat.isSymbolicLink(), false, `unexpected link in test fixture: ${target}`);
    if (stat.isDirectory()) await assertNoLinks(target);
  }
}

async function setup(t, { files = { "README.md": `# ${spec}\n\nStatus: DRAFT\n` } } = {}) {
  isolateGitEnvironment();
  const tempRoot = await realpath(tmpdir());
  const base = await mkdtemp(path.join(tempRoot, "spec-branch-safety-"));
  const bare = path.join(base, "specs.git");
  const auth = await startMigrationAuthMock();
  let service;
  t.after(async () => {
    service?.sync?.stop();
    service?.store?.close?.();
    if (service?.server) { service.server.closeAllConnections?.(); await new Promise((resolve) => service.server.close(resolve)); }
    await auth.close();
    const actual = await realpath(base);
    assert.equal(path.dirname(actual), tempRoot);
    assert.ok(path.basename(actual).startsWith("spec-branch-safety-"));
    await assertNoLinks(actual);
    await rm(actual, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
  });
  await exec("git", ["init", "--bare", "--initial-branch=main", bare]);
  await seedSpecBranch(bare, { project, spec, extra: { demo: true }, files });
  const configPath = path.join(base, "config.json");
  await writeFile(configPath, JSON.stringify(auth.config(project, bare)));
  const env = { ...process.env, SPEC_REGISTRY_YT_URL: auth.url, SPEC_REGISTRY_YT_SERVICE_TOKEN: "service-token-0123456789", SPEC_REGISTRY_PROJECTION: "0" };
  service = await startService({ configPath, cloneDir: path.join(base, "clone"), storeFile: path.join(base, "registry.db"), port: 0, identity, logger: () => {}, env });
  await auth.provision(`http://127.0.0.1:${service.server.address().port}`, [project]);
  const url = `http://127.0.0.1:${service.server.address().port}/mcp`;
  const call = async (args) => {
    const response = await fetch(url, { method: "POST", headers: { "content-type": "application/json", accept: "application/json, text/event-stream", authorization: `Bearer ${auth.owner}` },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "spec_branch", arguments: { project, spec, ...args } } }) });
    const body = await response.json();
    assert.ok(body.result?.structuredContent, JSON.stringify(body));
    return body.result.structuredContent;
  };
  return { service, bare, call };
}

for (const kind of ["assume-unchanged", "skip-worktree", "ignored", "untracked", "local-commit", "other-branch"]) {
  test(`deleting a demo preserves ${kind} work before contacting the remote`, async (t) => {
    const { service, bare, call } = await setup(t);
    const worktree = await service.mounts.worktreeFor(project, spec, { strict: true, preserveChanges: true });
    const originalHead = await git(bare, ["rev-parse", `refs/heads/${branch}`]);
    const binding = path.join(worktree.cwd, ".spec-kit.json");
    let file = binding;
    if (kind === "assume-unchanged" || kind === "skip-worktree") {
      await git(worktree.cwd, ["update-index", `--${kind}`, ".spec-kit.json"]);
      await writeFile(file, "private local binding bytes\n");
      assert.equal(await git(worktree.cwd, ["status", "--porcelain=v1"]), "");
    } else if (kind === "ignored") {
      await writeFile(path.join(worktree.mirrorDir, "info", "exclude"), "ignored-user-data.txt\n");
      file = path.join(worktree.cwd, "ignored-user-data.txt");
      await writeFile(file, "private ignored data\n");
      assert.equal(await git(worktree.cwd, ["status", "--porcelain=v1"]), "");
    } else if (kind === "untracked") {
      file = path.join(worktree.cwd, "untracked-user-data.txt");
      await writeFile(file, "private untracked data\n");
    } else if (kind === "local-commit") {
      await writeFile(binding, (await readFile(binding, "utf8")) + "local commit data\n");
      await git(worktree.cwd, ["-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "commit", "-am", "local data"]);
    } else {
      await git(worktree.cwd, ["checkout", "-b", "foreign-fixture"]);
      file = path.join(worktree.cwd, "foreign-data.txt");
      await writeFile(file, "foreign checkout data\n");
    }
    const before = await readFile(file);
    const localHead = await git(worktree.cwd, ["rev-parse", "HEAD"]);
    const result = await call({ action: "deleteSpec", requestId: `delete-${kind}` });
    assert.equal(result.ok, false, JSON.stringify(result));
    assert.ok(["SPEC_WORKTREE_DIRTY", "SPEC_WORKTREE_AHEAD", "SPEC_WORKTREE_STATE_UNKNOWN"].includes(result.error.code), JSON.stringify(result.error));
    assert.equal(await git(bare, ["rev-parse", `refs/heads/${branch}`]), originalHead);
    assert.equal(await git(worktree.cwd, ["rev-parse", "HEAD"]), localHead);
    assert.deepEqual(await readFile(file), before);
  });
}

test("a clean demo can be deleted and recreated while its old checkout and ref stay recoverable", async (t) => {
  const { service, bare, call } = await setup(t);
  const worktree = await service.mounts.worktreeFor(project, spec, { strict: true, preserveChanges: true });
  const readme = path.join(worktree.cwd, ".specs", spec, "README.md");
  const before = await readFile(readme);
  const oldHead = await git(worktree.cwd, ["rev-parse", "HEAD"]);
  const deleted = await call({ action: "deleteSpec", requestId: "delete-clean" });
  assert.equal(deleted.ok, true, JSON.stringify(deleted.error));
  assert.equal(deleted.data.retainedCheckout, true);
  assert.deepEqual(await readFile(readme), before);
  assert.equal(await git(worktree.cwd, ["rev-parse", "HEAD"]), oldHead);
  assert.equal(await git(bare, ["ls-remote", "--heads", bare, `refs/heads/${branch}`]), "");

  const created = await call({ action: "create", demo: true, requestId: "recreate-clean" });
  assert.equal(created.ok, true, JSON.stringify(created.error));
  const retained = created.data.retainedCheckout;
  assert.ok(retained?.branch?.startsWith("retained/"));
  assert.equal(await git(worktree.mirrorDir, ["rev-parse", `refs/heads/${retained.branch}`]), oldHead);
  assert.deepEqual(await readFile(path.join(retained.worktree, ".specs", spec, "README.md")), before);
  const fresh = await service.mounts.worktreeFor(project, spec, { strict: true, preserveChanges: true });
  assert.equal(await git(fresh.cwd, ["rev-parse", "HEAD"]), await git(bare, ["rev-parse", `refs/heads/${branch}`]));
  assert.notEqual(await git(fresh.cwd, ["rev-parse", "HEAD"]), oldHead);
});

test("canonical creation retains a private temp repo if unexpected data appears", async (t) => {
  const { service, call } = await setup(t);
  const worktree = await service.mounts.worktreeFor(project, spec, { strict: true, preserveChanges: true });
  assert.equal((await call({ action: "deleteSpec", requestId: "delete-before-temp-unknown" })).ok, true);
  const run = worktree.git.run.bind(worktree.git);
  let temporary;
  t.after(async () => {
    if (!temporary) return;
    const tempRoot = await realpath(tmpdir());
    const stat = await lstat(temporary);
    const actual = await realpath(temporary);
    assert.ok(stat.isDirectory() && !stat.isSymbolicLink());
    assert.equal(path.dirname(actual), tempRoot);
    assert.ok(path.basename(actual).startsWith("spec-branch-"));
    await assertNoLinks(actual);
    await rm(actual, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
  });
  worktree.git.run = async (args, options) => {
    const result = await run(args, options);
    if (args[0] === "-C" && args[2] === "push") {
      temporary = args[1];
      await writeFile(path.join(temporary, "unexpected-user-data.txt"), "preserve this temp data\n");
    }
    return result;
  };
  let created;
  try { created = await call({ action: "create", demo: true, requestId: "recreate-temp-unknown" }); }
  finally { worktree.git.run = run; }
  assert.equal(created.ok, true, JSON.stringify(created.error));
  assert.ok(temporary);
  assert.equal(await readFile(path.join(temporary, "unexpected-user-data.txt"), "utf8"), "preserve this temp data\n");
});

test("deleting and recreating a clean topic retains its old checkout and commits", async (t) => {
  const { service, bare, call } = await setup(t);
  assert.equal((await call({ action: "create", topic: "edit", requestId: "create-topic" })).ok, true);
  const worktree = await service.mounts.worktreeFor(project, spec, { topic: "edit", strict: true, preserveChanges: true });
  const before = await readFile(path.join(worktree.cwd, ".specs", spec, "README.md"));
  const head = await git(worktree.cwd, ["rev-parse", "HEAD"]);
  const deleted = await call({ action: "delete", topic: "edit", requestId: "delete-topic" });
  assert.equal(deleted.ok, true, JSON.stringify(deleted.error));
  const recreated = await call({ action: "create", topic: "edit", requestId: "recreate-topic" });
  assert.equal(recreated.ok, true, JSON.stringify(recreated.error));
  assert.equal(await git(worktree.mirrorDir, ["rev-parse", `refs/heads/${recreated.data.retainedCheckout.branch}`]), head);
  assert.deepEqual(await readFile(path.join(recreated.data.retainedCheckout.worktree, ".specs", spec, "README.md")), before);
  assert.equal(await git(bare, ["rev-parse", `refs/heads/${branch}--edit`]), head);
});

test("creating a topic does not advance a branch created concurrently at an older commit", async (t) => {
  const { service, bare, call } = await setup(t, { files: {
    "README.md": `# ${spec}\n\nStatus: DRAFT\n`,
    [`${spec}-user-stories.feature`]: "Feature: Stories\n",
    [`${spec}-use-cases.feature`]: "Feature: Use cases\n",
  } });
  const worktree = await service.mounts.worktreeFor(project, spec, { strict: true, preserveChanges: true });
  const oldHead = await git(worktree.cwd, ["rev-parse", "HEAD"]);
  const readme = path.join(worktree.cwd, ".specs", spec, "README.md");
  await writeFile(readme, `${await readFile(readme, "utf8")}\nNew canonical content.\n`);
  await git(worktree.cwd, ["-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "commit", "-am", "advance canonical"]);
  await git(worktree.cwd, ["push", "-q", "origin", `HEAD:refs/heads/${branch}`]);
  const currentHead = await git(worktree.cwd, ["rev-parse", "HEAD"]);
  await git(worktree.mirrorDir, ["fetch", "--prune", "origin"]);
  const run = worktree.git.run.bind(worktree.git);
  const remoteRef = `refs/heads/${branch}--raced`;
  let injected = false;
  worktree.git.run = async (args, options) => {
    if (!injected && args.includes("push") && args.some((value) => value.endsWith(`:${remoteRef}`))) {
      injected = true;
      await git(bare, ["update-ref", remoteRef, oldHead, "0".repeat(oldHead.length)]);
    }
    return run(args, options);
  };
  let created;
  try { created = await call({ action: "create", topic: "raced", requestId: "create-topic-race" }); }
  finally { worktree.git.run = run; }
  assert.equal(injected, true);
  assert.equal(created.ok, false, JSON.stringify(created));
  assert.equal(await git(bare, ["rev-parse", remoteRef]), oldHead);
  assert.equal(await git(bare, ["rev-parse", `refs/heads/${branch}`]), currentHead);
  assert.equal(await git(worktree.cwd, ["rev-parse", "HEAD"]), currentHead);
});

for (const kind of ["same-head", "lost-response"]) {
  test(`creating a topic reports an unknown outcome for ${kind}`, async (t) => {
    const { service, bare, call } = await setup(t);
    const worktree = await service.mounts.worktreeFor(project, spec, { strict: true, preserveChanges: true });
    const head = await git(worktree.cwd, ["rev-parse", "HEAD"]);
    const remoteRef = `refs/heads/${branch}--collision`;
    const run = worktree.git.run.bind(worktree.git);
    let injected = false;
    worktree.git.run = async (args, options) => {
      if (!injected && args.includes("push") && args.some((value) => value.endsWith(`:${remoteRef}`))) {
        injected = true;
        if (kind === "same-head") await git(bare, ["update-ref", remoteRef, head, "0".repeat(head.length)]);
        const result = await run(args, options);
        if (kind === "lost-response") throw new Error("synthetic lost response after push");
        return result;
      }
      return run(args, options);
    };
    let result;
    try { result = await call({ action: "create", topic: "collision", requestId: `create-${kind}` }); }
    finally { worktree.git.run = run; }
    assert.equal(injected, true);
    assert.equal(result.error?.code, "BRANCH_CREATE_UNKNOWN", JSON.stringify(result));
    assert.equal(await git(bare, ["rev-parse", remoteRef]), head);
    assert.equal(await git(worktree.cwd, ["rev-parse", "HEAD"]), head);
  });
}

test("a topic with ignored data cannot be deleted or merged remotely", async (t) => {
  const { service, bare, call } = await setup(t);
  assert.equal((await call({ action: "create", topic: "edit", requestId: "create-dirty-topic" })).ok, true);
  const worktree = await service.mounts.worktreeFor(project, spec, { topic: "edit", strict: true, preserveChanges: true });
  const topicRef = `refs/heads/${branch}--edit`;
  const remoteHead = await git(bare, ["rev-parse", topicRef]);
  await writeFile(path.join(worktree.mirrorDir, "info", "exclude"), "private-ignored.txt\n");
  const ignored = path.join(worktree.cwd, "private-ignored.txt");
  await writeFile(ignored, "private topic data\n");
  const deleted = await call({ action: "delete", topic: "edit", requestId: "delete-dirty-topic" });
  assert.equal(deleted.error?.code, "SPEC_WORKTREE_DIRTY", JSON.stringify(deleted));
  const merged = await call({ action: "merge", topic: "edit", requestId: "merge-dirty-topic" });
  assert.equal(merged.error?.code, "SPEC_WORKTREE_DIRTY", JSON.stringify(merged));
  assert.equal(await git(bare, ["rev-parse", topicRef]), remoteHead);
  assert.equal(await readFile(ignored, "utf8"), "private topic data\n");
});

for (const kind of ["ignored", "assume-unchanged"]) {
  test(`merging in isolation preserves ${kind} data created after checkout verification`, async (t) => {
    const { service, bare, call } = await setup(t, { files: {
      "README.md": `# ${spec}\n\nStatus: DRAFT\n`,
      [`${spec}-user-stories.feature`]: "Feature: Stories\n",
      [`${spec}-use-cases.feature`]: "Feature: Use cases\n",
    } });
    assert.equal((await call({ action: "create", topic: "late", requestId: `create-late-${kind}` })).ok, true);
    const canonical = await service.mounts.worktreeFor(project, spec, { strict: true, preserveChanges: true });
    const topic = await service.mounts.worktreeFor(project, spec, { topic: "late", strict: true, preserveChanges: true });
    const relative = kind === "ignored" ? `.specs/${spec}/late-ignored.txt` : `.specs/${spec}/README.md`;
    const topicPath = path.join(topic.cwd, ...relative.split("/"));
    if (kind === "ignored") {
      await writeFile(path.join(canonical.mirrorDir, "info", "exclude"), `${relative}\n`);
      await writeFile(topicPath, "incoming committed content\n");
      await git(topic.cwd, ["add", "-f", "--", relative]);
    } else {
      await writeFile(topicPath, `${await readFile(topicPath, "utf8")}\nIncoming change.\n`);
      await git(topic.cwd, ["add", "--", relative]);
    }
    await git(topic.cwd, ["-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "commit", "-qm", `topic ${kind}`]);
    await git(topic.cwd, ["push", "-q", "origin", `HEAD:refs/heads/${branch}--late`]);
    await git(canonical.mirrorDir, ["fetch", "--prune", "origin"]);
    const beforeHead = await git(canonical.cwd, ["rev-parse", "HEAD"]);
    const userPath = path.join(canonical.cwd, ...relative.split("/"));
    const run = GitClient.prototype.run;
    let injected = false;
    GitClient.prototype.run = async function (args, options) {
      if (!injected && args.includes("merge") && args.includes("--no-commit")) {
        injected = true;
        if (kind === "assume-unchanged") await git(canonical.cwd, ["update-index", "--assume-unchanged", "--", relative]);
        await writeFile(userPath, `private late ${kind} data\n`);
      }
      return run.call(this, args, options);
    };
    let merged;
    try { merged = await call({ action: "merge", topic: "late", requestId: `merge-late-${kind}` }); }
    finally { GitClient.prototype.run = run; }
    assert.equal(injected, true);
    assert.equal(merged.ok, true, JSON.stringify(merged.error));
    assert.equal(await readFile(userPath, "utf8"), `private late ${kind} data\n`);
    assert.equal(await git(canonical.cwd, ["rev-parse", "HEAD"]), beforeHead);
    assert.equal(await git(canonical.mirrorDir, ["rev-parse", `refs/heads/work/${branch}`]), beforeHead);
    assert.equal(await git(bare, ["rev-parse", `refs/heads/${branch}`]), merged.data.commit);
    assert.notEqual(merged.data.commit, beforeHead);
    if (kind === "assume-unchanged") assert.equal(await git(canonical.cwd, ["status", "--porcelain=v1"]), "");
  });
}

test("isolated merge preserves unrelated large blobs, symlinks and gitlinks in the Git tree", async (t) => {
  const { service, bare, call } = await setup(t, { files: {
    "README.md": `# ${spec}\n\nStatus: DRAFT\n`,
    [`${spec}-user-stories.feature`]: "Feature: Stories\n",
    [`${spec}-use-cases.feature`]: "Feature: Use cases\n",
  } });
  const root = path.dirname(bare);
  const canonicalClone = path.join(root, "canonical-external");
  await git(root, ["clone", "--branch", branch, bare, canonicalClone]);
  const originalCommit = await git(canonicalClone, ["rev-parse", "HEAD"]);
  const big = path.join(canonicalClone, "unrelated-large.bin");
  await writeFile(big, Buffer.alloc(33 * 1024 * 1024, 0x61));
  await git(canonicalClone, ["add", "--", "unrelated-large.bin"]);
  const linkContents = path.join(root, "synthetic-link-target.txt");
  await writeFile(linkContents, "external-target\n");
  const linkObject = await git(canonicalClone, ["hash-object", "-w", linkContents]);
  await git(canonicalClone, ["update-index", "--add", "--cacheinfo", `120000,${linkObject},unrelated-link`]);
  await git(canonicalClone, ["update-index", "--add", "--cacheinfo", `160000,${originalCommit},unrelated-submodule`]);
  await git(canonicalClone, ["-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "commit", "-qm", "add unrelated files"]);
  await git(canonicalClone, ["push", "-q", "origin", `HEAD:refs/heads/${branch}`]);
  const originalTree = await git(bare, ["ls-tree", `refs/heads/${branch}`, "--", "unrelated-large.bin", "unrelated-link", "unrelated-submodule"]);
  assert.match(originalTree, /120000 blob [a-f0-9]+\tunrelated-link/u);
  assert.match(originalTree, /160000 commit [a-f0-9]+\tunrelated-submodule/u);
  const created = await call({ action: "create", topic: "external-tree", requestId: "create-external-tree" });
  assert.equal(created.ok, true, JSON.stringify(created.error));
  const topicClone = path.join(root, "topic-external");
  await git(root, ["-c", "core.symlinks=false", "clone", "--branch", created.data.branch, bare, topicClone]);
  const readme = path.join(topicClone, ".specs", spec, "README.md");
  await writeFile(readme, `${await readFile(readme, "utf8")}\nUpdated scoped content.\n`);
  await git(topicClone, ["add", "--", `.specs/${spec}/README.md`]);
  await git(topicClone, ["-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "commit", "-qm", "change spec only"]);
  await git(topicClone, ["push", "-q", "origin", `HEAD:refs/heads/${created.data.branch}`]);
  await service.mounts.ensureRepo(project, { fetch: true, strict: true });
  const merged = await call({ action: "merge", topic: "external-tree", requestId: "merge-external-tree" });
  assert.equal(merged.ok, true, JSON.stringify(merged.error));
  const mergedTree = await git(bare, ["ls-tree", `refs/heads/${branch}`, "--", "unrelated-large.bin", "unrelated-link", "unrelated-submodule"]);
  assert.equal(mergedTree, originalTree);
  const size = await git(bare, ["cat-file", "-s", `${merged.data.commit}:unrelated-large.bin`]);
  assert.equal(Number(size), 33 * 1024 * 1024);
});

test("recreating a deleted demo refuses a retained checkout with new ignored data", async (t) => {
  const { service, bare, call } = await setup(t);
  const worktree = await service.mounts.worktreeFor(project, spec, { strict: true, preserveChanges: true });
  const oldHead = await git(worktree.cwd, ["rev-parse", "HEAD"]);
  assert.equal((await call({ action: "deleteSpec", requestId: "delete-before-local-work" })).ok, true);
  await writeFile(path.join(worktree.mirrorDir, "info", "exclude"), "new-ignored.txt\n");
  const ignored = path.join(worktree.cwd, "new-ignored.txt");
  await writeFile(ignored, "new user data after deletion\n");
  const recreated = await call({ action: "create", demo: true, requestId: "recreate-with-local-work" });
  assert.equal(recreated.error?.code, "SPEC_WORKTREE_DIRTY", JSON.stringify(recreated));
  assert.equal(await git(bare, ["ls-remote", "--heads", bare, `refs/heads/${branch}`]), "");
  assert.equal(await git(worktree.cwd, ["rev-parse", "HEAD"]), oldHead);
  assert.equal(await readFile(ignored, "utf8"), "new user data after deletion\n");
});

test("a failed checkout move keeps its renamed ref and bytes and prevents recreation", async (t) => {
  const { service, bare, call } = await setup(t);
  const worktree = await service.mounts.worktreeFor(project, spec, { strict: true, preserveChanges: true });
  const readme = path.join(worktree.cwd, ".specs", spec, "README.md");
  const before = await readFile(readme);
  const oldHead = await git(worktree.cwd, ["rev-parse", "HEAD"]);
  assert.equal((await call({ action: "deleteSpec", requestId: "delete-before-move-failure" })).ok, true);
  const run = worktree.git.run.bind(worktree.git);
  let injected = false;
  worktree.git.run = async (args, options) => {
    if (args[0] === "worktree" && args[1] === "move") { injected = true; throw new Error("synthetic move failure"); }
    return run(args, options);
  };
  let failed;
  try { failed = await call({ action: "create", demo: true, requestId: "recreate-move-failure" }); }
  finally { worktree.git.run = run; }
  assert.equal(injected, true);
  assert.equal(failed.error?.code, "SPEC_WORKTREE_STATE_UNKNOWN", JSON.stringify(failed));
  const retainedRef = await git(worktree.cwd, ["symbolic-ref", "HEAD"]);
  assert.match(retainedRef, /^refs\/heads\/retained\//u);
  assert.equal(await git(worktree.mirrorDir, ["rev-parse", retainedRef]), oldHead);
  assert.deepEqual(await readFile(readme), before);
  await assert.rejects(service.mounts.worktreeFor(project, spec, { strict: true }), (error) => error.code === "SPEC_WORKTREE_STATE_UNKNOWN");
  const retry = await call({ action: "create", demo: true, requestId: "recreate-after-move-failure" });
  assert.equal(retry.error?.code, "SPEC_WORKTREE_STATE_UNKNOWN", JSON.stringify(retry));
  assert.equal(await git(bare, ["ls-remote", "--heads", bare, `refs/heads/${branch}`]), "");
  assert.equal(await git(worktree.mirrorDir, ["rev-parse", retainedRef]), oldHead);
  assert.deepEqual(await readFile(readme), before);
});

test("an interrupted recreation after the move keeps its checkout and blocks a retry", async (t) => {
  const { service, bare, call } = await setup(t);
  const worktree = await service.mounts.worktreeFor(project, spec, { strict: true, preserveChanges: true });
  const before = await readFile(path.join(worktree.cwd, ".specs", spec, "README.md"));
  const oldHead = await git(worktree.cwd, ["rev-parse", "HEAD"]);
  assert.equal((await call({ action: "deleteSpec", requestId: "delete-before-create-failure" })).ok, true);
  const run = worktree.git.run.bind(worktree.git);
  let injected = false;
  worktree.git.run = async (args, options) => {
    if (args[0] === "init" && args[1] === "-q") { injected = true; throw new Error("synthetic failure after move"); }
    return run(args, options);
  };
  let failed;
  try { failed = await call({ action: "create", demo: true, requestId: "recreate-after-move" }); }
  finally { worktree.git.run = run; }
  assert.equal(injected, true);
  assert.equal(failed.ok, false, JSON.stringify(failed));
  const root = path.resolve(worktree.cwd, "..", "..");
  const retainedRoot = path.join(root, "retired-worktrees");
  const entries = await readdir(retainedRoot);
  assert.equal(entries.length, 1);
  const retained = path.join(retainedRoot, entries[0]);
  const retainedRef = await git(retained, ["symbolic-ref", "HEAD"]);
  assert.equal(await git(worktree.mirrorDir, ["rev-parse", retainedRef]), oldHead);
  assert.deepEqual(await readFile(path.join(retained, ".specs", spec, "README.md")), before);
  await assert.rejects(service.mounts.worktreeFor(project, spec, { strict: true }), (error) => error.code === "SPEC_WORKTREE_STATE_UNKNOWN");
  const retry = await call({ action: "create", demo: true, requestId: "retry-after-move" });
  assert.equal(retry.error?.code, "SPEC_WORKTREE_STATE_UNKNOWN", JSON.stringify(retry));
  assert.equal(await git(bare, ["ls-remote", "--heads", bare, `refs/heads/${branch}`]), "");
  assert.equal(await git(worktree.mirrorDir, ["rev-parse", retainedRef]), oldHead);
  assert.deepEqual(await readFile(path.join(retained, ".specs", spec, "README.md")), before);
});

test("a destination created during retirement keeps the claim and both checkouts' bytes", async (t) => {
  const { service, bare, call } = await setup(t);
  const worktree = await service.mounts.worktreeFor(project, spec, { strict: true, preserveChanges: true });
  const before = await readFile(path.join(worktree.cwd, ".specs", spec, "README.md"));
  const oldHead = await git(worktree.cwd, ["rev-parse", "HEAD"]);
  assert.equal((await call({ action: "deleteSpec", requestId: "delete-before-destination-race" })).ok, true);
  const run = worktree.git.run.bind(worktree.git);
  let destination;
  worktree.git.run = async (args, options) => {
    if (args[0] === "worktree" && args[1] === "move" && !destination) {
      destination = args[3];
      await mkdir(destination);
      await writeFile(path.join(destination, "external.txt"), "another actor's data\n");
    }
    return run(args, options);
  };
  let result;
  try { result = await call({ action: "create", demo: true, requestId: "recreate-destination-race" }); }
  finally { worktree.git.run = run; }
  assert.equal(result.error?.code, "SPEC_WORKTREE_STATE_UNKNOWN", JSON.stringify(result));
  assert.ok(destination);
  assert.equal(await readFile(path.join(destination, "external.txt"), "utf8"), "another actor's data\n");
  const nested = path.join(destination, path.basename(worktree.cwd));
  assert.deepEqual(await readFile(path.join(nested, ".specs", spec, "README.md")), before);
  const retainedRef = await git(nested, ["symbolic-ref", "HEAD"]);
  assert.match(retainedRef, /^refs\/heads\/retained\//u);
  assert.equal(await git(worktree.mirrorDir, ["rev-parse", retainedRef]), oldHead);
  const registrations = (await git(worktree.mirrorDir, ["worktree", "list", "--porcelain", "-z"])).split("\0\0");
  const entry = registrations.find((record) => record.split("\0").includes(`branch ${retainedRef}`));
  assert.ok(entry);
  assert.equal(await realpath(entry.split("\0").find((field) => field.startsWith("worktree ")).slice(9)), await realpath(nested));
  await assert.rejects(service.mounts.worktreeFor(project, spec, { strict: true }), (error) => error.code === "SPEC_WORKTREE_STATE_UNKNOWN");
  assert.equal((await call({ action: "create", demo: true, requestId: "retry-destination-race" })).error?.code, "SPEC_WORKTREE_STATE_UNKNOWN");
  assert.equal(await git(bare, ["ls-remote", "--heads", bare, `refs/heads/${branch}`]), "");
  assert.equal(await readFile(path.join(destination, "external.txt"), "utf8"), "another actor's data\n");
  assert.deepEqual(await readFile(path.join(nested, ".specs", spec, "README.md")), before);
});

test("a redirected checkout path cannot authorize remote deletion", async (t) => {
  const { service, bare, call } = await setup(t);
  const worktree = await service.mounts.worktreeFor(project, spec, { strict: true, preserveChanges: true });
  const root = await realpath(worktree.cwd + path.sep + ".." + path.sep + "..");
  const oldHead = await git(worktree.cwd, ["rev-parse", "HEAD"]);
  const before = await readFile(path.join(worktree.cwd, ".specs", spec, "README.md"));
  const moved = path.join(root, "moved-fixture");
  assert.equal(path.dirname(moved), root);
  await git(worktree.mirrorDir, ["worktree", "move", worktree.cwd, moved]);
  await symlink(moved, worktree.cwd, process.platform === "win32" ? "junction" : "dir");
  try {
    const result = await call({ action: "deleteSpec", requestId: "delete-symlink" });
    assert.equal(result.error?.code, "SPEC_WORKTREE_STATE_UNKNOWN", JSON.stringify(result));
    assert.equal(await git(bare, ["rev-parse", `refs/heads/${branch}`]), oldHead);
    assert.equal(await git(moved, ["rev-parse", "HEAD"]), oldHead);
    assert.deepEqual(await readFile(path.join(moved, ".specs", spec, "README.md")), before);
  } finally {
    const link = await lstat(worktree.cwd);
    assert.equal(link.isSymbolicLink(), true);
    await unlink(worktree.cwd);
  }
});
