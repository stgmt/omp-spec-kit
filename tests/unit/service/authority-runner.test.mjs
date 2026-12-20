import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { once } from "node:events";
import { access, lstat, mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { hostname, tmpdir } from "node:os";
import path from "node:path";
import { createInterface } from "node:readline";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { createStore } from "../../../src/service/ledger.js";
import { assertAuthorityRunnerLease, withAuthorityRunnerLease } from "../../../src/service/authority-runner.js";
import { GitClient } from "../../../src/service/git.js";
import { repositoryBindingId } from "../../../src/service/migration-snapshot.js";

const cleanup = { recursive: true, force: true, maxRetries: 20, retryDelay: 250 };
async function removeOwned(root) {
  const parent = await realpath(tmpdir());
  const stat = await lstat(root);
  assert.ok(stat.isDirectory() && !stat.isSymbolicLink());
  const resolved = await realpath(root);
  assert.equal(path.dirname(resolved), parent);
  assert.ok(path.basename(resolved).startsWith("authority-"));
  await rm(resolved, cleanup);
}
const scope = { project: "team/project", repository: "a".repeat(64), spec: "demo", topic: null };
const requestHash = "b".repeat(64);
const ref = "refs/heads/spec-demo", baseCommit = "c".repeat(40), targetCommit = "d".repeat(40);
const git = async (cwd, ...args) => (await promisify(execFile)("git", args, { cwd, windowsHide: true })).stdout.trim();

test("runner lease excludes a live duplicate and releases after ordinary work", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "authority-runner-live-"));
  const store = await createStore({ file: path.join(root, "registry"), driver: "jsonl" });
  t.after(async () => { await store.close(); await removeOwned(root); });
  let started, release;
  const waiting = new Promise((resolve) => { started = resolve; });
  const blocked = new Promise((resolve) => { release = resolve; });
  const args = { store, scope, requestHash, ref, baseCommit, targetCommit };
  const first = withAuthorityRunnerLease(args, async () => { started(); await blocked; return "done"; });
  await waiting;
  await assert.rejects(() => withAuthorityRunnerLease(args, async () => {}), (error) => error.code === "AUTHORITY_RUNNER_BUSY");
  release();
  assert.equal(await first, "done");
  assert.equal(await withAuthorityRunnerLease(args, async () => "again"), "again");
  await assert.rejects(() => withAuthorityRunnerLease({ ...args, targetCommit: "e".repeat(40) }, async () => {}),
    (error) => error.code === "AUTHORITY_RUNNER_CONFLICT");
});

for (const phase of ["before-push", "pushing", "after-push"]) {
  test(`killed runner ${phase}: recover only when push is known not to be in flight`, async (t) => {
    const root = await mkdtemp(path.join(tmpdir(), `authority-runner-${phase}-`));
    const file = path.join(root, "registry");
    const ledgerUrl = pathToFileURL(path.resolve("src/service/ledger.js")).href;
    const runnerUrl = pathToFileURL(path.resolve("src/service/authority-runner.js")).href;
    const program = `import { createStore } from ${JSON.stringify(ledgerUrl)};
      import { withAuthorityRunnerLease } from ${JSON.stringify(runnerUrl)};
      const store=await createStore({file:process.env.RUNNER_TEST_FILE,driver:"jsonl"});
      const input=JSON.parse(process.env.RUNNER_TEST_INPUT);
      await withAuthorityRunnerLease({store,...input},async lease=>{
        if(process.env.RUNNER_TEST_PHASE==="pushing") await lease.runPush(async()=>{process.stdout.write("ready\\n");setInterval(()=>{},1000);await new Promise(()=>{});});
        if(process.env.RUNNER_TEST_PHASE==="after-push") await lease.runPush(async()=>true);
        process.stdout.write("ready\\n");setInterval(()=>{},1000);await new Promise(()=>{});
      });`;
    const child = spawn(process.execPath, ["--input-type=module", "-e", program], {
      env: { ...process.env, RUNNER_TEST_FILE: file, RUNNER_TEST_PHASE: phase,
        RUNNER_TEST_INPUT: JSON.stringify({ scope, requestHash, ref, baseCommit, targetCommit }) },
      stdio: ["ignore", "pipe", "pipe"], windowsHide: true,
    });
    t.after(async () => { child.kill(); await removeOwned(root); });
    const exited = once(child, "exit");
    const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
    assert.equal((await lines.next()).value, "ready");
    child.kill("SIGKILL");
    await exited;
    const store = await createStore({ file, driver: "jsonl" });
    t.after(() => store.close());
    const args = { store, scope, requestHash, ref, baseCommit, targetCommit };
    if (phase === "pushing") {
      await assert.rejects(() => withAuthorityRunnerLease(args, async () => {}), (error) =>
        error.code === "AUTHORITY_RUNNER_RECONCILE_REQUIRED" && error.ref === ref &&
        error.baseCommit === baseCommit && error.targetCommit === targetCommit &&
        /Do not remove the lease blindly/u.test(error.action));
    } else {
      assert.equal(await withAuthorityRunnerLease(args, async () => "recovered"), "recovered");
    }
  });
}

test("a rejected push remains uncertain instead of being cancelled by timeout or PID guessing", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "authority-runner-uncertain-"));
  const store = await createStore({ file: path.join(root, "registry"), driver: "jsonl" });
  t.after(async () => { await store.close(); await removeOwned(root); });
  const args = { store, scope, requestHash, ref, baseCommit, targetCommit };
  await assert.rejects(() => withAuthorityRunnerLease(args, async (lease) => lease.runPush(async () => {
    throw new Error("injected unknown child outcome");
  })), (error) => error.code === "AUTHORITY_RUNNER_RECONCILE_REQUIRED" && error.phase === "pushing");
  await assert.rejects(() => withAuthorityRunnerLease(args, async () => {}), (error) => error.code === "AUTHORITY_RUNNER_RECONCILE_REQUIRED");
});

test("bounded push resets onto a moved remote and retries under the same lease", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "authority-runner-reconcile-"));
  const store = await createStore({ file: path.join(root, "registry"), driver: "jsonl" });
  t.after(async () => { await store.close(); await removeOwned(root); });
  const repoUrl = path.join(root, "remote.git"), actualScope = { ...scope, repository: repositoryBindingId(repoUrl) };
  const newBase = "e".repeat(40), newTarget = "f".repeat(40);
  let remoteTip = baseCommit;
  let pushes = 0;
  const fake = {
    // Parent of the reconciled target is a replayed intermediate commit,
    // not the moved tip itself: reset must accept ancestry, not sole parentage.
    run: async (args) => (args[0] === "show" ? { stdout: `${"1".repeat(40)}\n` } : { stdout: "" }),
    objectId: async () => "9".repeat(40),
    lsRemote: async () => new Map([[ref, remoteTip]]),
    runBounded: async (args) => {
      if (args[0] === "ls-remote") return { stdout: `${remoteTip}\t${ref}\n` };
      if (args[0] === "push") {
        pushes += 1;
        if (pushes === 1) throw Object.assign(new Error("synthetic stale push"), { exitCode: 1, stdout: "" });
        return { stdout: "" };
      }
      throw new Error(`unexpected bounded command ${args[0]}`);
    },
  };
  const worktree = { repoUrl, cwd: root, git: fake };
  const args = { store, scope: actualScope, requestHash, ref, baseCommit, targetCommit, targetTree: "9".repeat(40), worktree };
  await withAuthorityRunnerLease(args, async (lease) => {
    await assert.rejects(() => lease.runBoundedPush({ git: fake, cwd: root }), (error) => error.message === "synthetic stale push");
    // Settled rejection with the remote still at base is proven nothing
    // landed, so the lease resets to before-push immediately.
    const pushing = await store.getScopedAuthority("authority-runner", actualScope, requestHash);
    assert.equal(pushing.value.phase, "before-push");
    remoteTip = newBase;
    await lease.resetPushForReconcile({ rebasedOnto: newBase, targetCommit: newTarget, targetTree: "9".repeat(40) });
    const reset = await store.getScopedAuthority("authority-runner", actualScope, requestHash);
    assert.equal(reset.value.phase, "before-push");
    assert.equal(reset.value.baseCommit, newBase);
    assert.equal(reset.value.targetCommit, newTarget);
    await lease.runBoundedPush({ git: fake, cwd: root });
  });
  assert.equal(pushes, 2);
  const released = await store.getScopedAuthority("authority-runner", actualScope, requestHash);
  assert.equal(released.value.state, "released");
  assert.equal(released.value.phase, "after-push");
});

test("bounded push timeout keeps the pushing barrier instead of resetting", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "authority-runner-timeout-"));
  const store = await createStore({ file: path.join(root, "registry"), driver: "jsonl" });
  t.after(async () => { await store.close(); await removeOwned(root); });
  const repoUrl = path.join(root, "remote.git"), actualScope = { ...scope, repository: repositoryBindingId(repoUrl) };
  const fake = {
    run: async () => ({ stdout: "" }),
    objectId: async () => "9".repeat(40),
    lsRemote: async () => new Map([[ref, baseCommit]]),
    runBounded: async (args) => {
      if (args[0] === "push") throw Object.assign(new Error("synthetic push timeout"), { exitCode: "TIMEOUT", stdout: "" });
      throw new Error(`unexpected bounded command ${args[0]}`);
    },
  };
  const worktree = { repoUrl, cwd: root, git: fake };
  const args = { store, scope: actualScope, requestHash, ref, baseCommit, targetCommit, targetTree: "9".repeat(40), worktree };
  await assert.rejects(
    () => withAuthorityRunnerLease(args, (lease) => lease.runBoundedPush({ git: fake, cwd: root })),
    (error) => error.code === "AUTHORITY_RUNNER_RECONCILE_REQUIRED" && error.phase === "pushing" && error.verifiedAtomicRejection !== true,
  );
  assert.equal((await store.getScopedAuthority("authority-runner", actualScope, requestHash)).value.phase, "pushing");
});

test("bounded push settled rejection keeps the pushing barrier when the remote moved past base", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "authority-runner-moved-"));
  const store = await createStore({ file: path.join(root, "registry"), driver: "jsonl" });
  t.after(async () => { await store.close(); await removeOwned(root); });
  const repoUrl = path.join(root, "remote.git"), actualScope = { ...scope, repository: repositoryBindingId(repoUrl) };
  const fake = {
    run: async () => ({ stdout: "" }),
    objectId: async () => "9".repeat(40),
    lsRemote: async () => new Map([[ref, "e".repeat(40)]]),
    runBounded: async (args) => {
      if (args[0] === "push") throw Object.assign(new Error("synthetic stale rejection"), { exitCode: 1, stdout: "" });
      throw new Error(`unexpected bounded command ${args[0]}`);
    },
  };
  const worktree = { repoUrl, cwd: root, git: fake };
  const args = { store, scope: actualScope, requestHash, ref, baseCommit, targetCommit, targetTree: "9".repeat(40), worktree };
  await assert.rejects(
    () => withAuthorityRunnerLease(args, (lease) => lease.runBoundedPush({ git: fake, cwd: root })),
    (error) => error.code === "AUTHORITY_RUNNER_RECONCILE_REQUIRED" && error.phase === "pushing" && error.verifiedAtomicRejection !== true,
  );
  assert.equal((await store.getScopedAuthority("authority-runner", actualScope, requestHash)).value.phase, "pushing");
});

for (const condition of ["partial", "missing-done", "timeout", "output-limit", "remote-failure", "contradictory", "remote-moved"]) {
  test(`publication rejection remains locked for ${condition}`, async (t) => {
    const root = await mkdtemp(path.join(tmpdir(), "authority-publication-uncertain-"));
    const store = await createStore({ file: path.join(root, "registry"), driver: "jsonl" });
    t.after(async () => { await store.close(); await removeOwned(root); });
    const repoUrl = path.join(root, "remote.git"), actualScope = { ...scope, repository: repositoryBindingId(repoUrl) };
    const tag = { ref: "refs/tags/spec/team/project/demo/1.0.1", object: "e".repeat(40) };
    const expected = `To isolated\n!\t${targetCommit}:${ref}\t[remote rejected] (atomic transaction failed)\n` +
      `!\t${tag.object}:${tag.ref}\t[remote rejected] (atomic transaction failed)\nDone\n`;
    let probes = 0;
    const fake = {
      revParse: async () => targetCommit,
      objectId: async () => "9".repeat(40),
      run: async () => ({ stdout: "" }),
      runBounded: async (args, options) => {
        if (args[0] === "ls-remote") { probes += 1; return { stdout: `${targetCommit}\t${ref}\n${"f".repeat(40)}\t${tag.ref}\n` }; }
        assert.equal((await store.getScopedAuthority("authority-runner", actualScope, requestHash)).value.phase, "before-push");
        await options.beforeSpawn();
        assert.equal((await store.getScopedAuthority("authority-runner", actualScope, requestHash)).value.phase, "pushing");
        const stdout = condition === "partial" ? expected.split("\n").filter((line) => !line.includes(tag.ref)).join("\n")
          : condition === "missing-done" ? expected.replace("Done\n", "")
          : condition === "remote-failure" ? expected.replaceAll("remote rejected", "remote failure")
          : condition === "contradictory" ? expected + `=\t${targetCommit}:${ref}\t[up to date]\n` : expected;
        throw Object.assign(new Error("synthetic push failure"), { exitCode: condition === "timeout" ? "TIMEOUT" : condition === "output-limit" ? "OUTPUT_LIMIT" : 1, stdout });
      },
    };
    const worktree = { repoUrl, cwd: root, git: fake };
    const args = { store, scope: actualScope, requestHash, ref, baseCommit, targetCommit, worktree };
    await assert.rejects(() => withAuthorityRunnerLease(args, (lease) => lease.runPublicationPush({ git: fake, cwd: root, tag })),
      (error) => error.code === "AUTHORITY_RUNNER_RECONCILE_REQUIRED" && error.phase === "pushing");
    assert.equal((await store.getScopedAuthority("authority-runner", actualScope, requestHash)).value.phase, "pushing");
    assert.equal(probes, condition === "remote-moved" ? 4 : (condition === "timeout" || condition === "output-limit" ? 0 : 2));
  });
}

for (const tagOnSecondProbe of [false, true]) {
  test(`publication fallback ${tagOnSecondProbe ? "refuses when the tag appears on the second probe" : "verifies rejection when both probes show only the base branch"}`, async (t) => {
    const root = await mkdtemp(path.join(tmpdir(), "authority-publication-fallback-"));
    const store = await createStore({ file: path.join(root, "registry"), driver: "jsonl" });
    t.after(async () => { await store.close(); await removeOwned(root); });
    const repoUrl = path.join(root, "remote.git"), actualScope = { ...scope, repository: repositoryBindingId(repoUrl) };
    const tag = { ref: "refs/tags/spec/team/project/demo/1.0.1", object: "e".repeat(40) };
    let probes = 0;
    const fake = {
      revParse: async () => targetCommit,
      objectId: async () => "9".repeat(40),
      run: async () => ({ stdout: "" }),
      runBounded: async (args, options) => {
        if (args[0] === "ls-remote") {
          probes += 1;
          const tagLine = tagOnSecondProbe && probes >= 2 ? `${"f".repeat(40)}\t${tag.ref}\n` : "";
          return { stdout: `${baseCommit}\t${ref}\n${tagLine}` };
        }
        await options.beforeSpawn();
        throw Object.assign(new Error("synthetic hook decline"), { exitCode: 1, stdout: "" });
      },
    };
    const worktree = { repoUrl, cwd: root, git: fake };
    const args = { store, scope: actualScope, requestHash, ref, baseCommit, targetCommit, worktree };
    if (!tagOnSecondProbe) {
      await assert.rejects(() => withAuthorityRunnerLease(args, (lease) => lease.runPublicationPush({ git: fake, cwd: root, tag })),
        (error) => error.message === "synthetic hook decline" && error.verifiedAtomicRejection === true);
      const stored = await store.getScopedAuthority("authority-runner", actualScope, requestHash);
      assert.equal(stored.value.state, "released");
      assert.equal(stored.value.phase, "before-push");
      assert.equal(stored.value.tag ?? "absent", "absent");
      assert.equal(probes, 2);
    } else {
      await assert.rejects(() => withAuthorityRunnerLease(args, (lease) => lease.runPublicationPush({ git: fake, cwd: root, tag })),
        (error) => error.code === "AUTHORITY_RUNNER_RECONCILE_REQUIRED" && error.phase === "pushing");
      assert.equal((await store.getScopedAuthority("authority-runner", actualScope, requestHash)).value.phase, "pushing");
      assert.equal(probes, 2);
    }
  });
}

test("publication fallback refuses when both probes show a moved branch and no tag", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "authority-publication-fallback-moved-"));
  const store = await createStore({ file: path.join(root, "registry"), driver: "jsonl" });
  t.after(async () => { await store.close(); await removeOwned(root); });
  const repoUrl = path.join(root, "remote.git"), actualScope = { ...scope, repository: repositoryBindingId(repoUrl) };
  const tag = { ref: "refs/tags/spec/team/project/demo/1.0.1", object: "e".repeat(40) };
  let probes = 0;
  const fake = {
    revParse: async () => targetCommit,
    objectId: async () => "9".repeat(40),
    run: async () => ({ stdout: "" }),
    runBounded: async (args, options) => {
      if (args[0] === "ls-remote") {
        probes += 1;
        return { stdout: `${"d".repeat(40)}\t${ref}\n` };
      }
      await options.beforeSpawn();
      throw Object.assign(new Error("synthetic hook decline"), { exitCode: 1, stdout: "" });
    },
  };
  const worktree = { repoUrl, cwd: root, git: fake };
  const args = { store, scope: actualScope, requestHash, ref, baseCommit, targetCommit, worktree };
  await assert.rejects(() => withAuthorityRunnerLease(args, (lease) => lease.runPublicationPush({ git: fake, cwd: root, tag })),
    (error) => error.code === "AUTHORITY_RUNNER_RECONCILE_REQUIRED" && error.phase === "pushing" && error.verifiedAtomicRejection !== true);
  assert.equal((await store.getScopedAuthority("authority-runner", actualScope, requestHash)).value.phase, "pushing");
  assert.equal(probes, 2);
});

test("bounded push settled rejection keeps the pushing barrier when the remote probe fails", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "authority-runner-probe-fail-"));
  const store = await createStore({ file: path.join(root, "registry"), driver: "jsonl" });
  t.after(async () => { await store.close(); await removeOwned(root); });
  const repoUrl = path.join(root, "remote.git"), actualScope = { ...scope, repository: repositoryBindingId(repoUrl) };
  const fake = {
    run: async () => ({ stdout: "" }),
    objectId: async () => "9".repeat(40),
    lsRemote: async () => { throw new Error("synthetic ls-remote failure"); },
    runBounded: async (args) => {
      if (args[0] === "push") throw Object.assign(new Error("synthetic stale rejection"), { exitCode: 1, stdout: "" });
      throw new Error(`unexpected bounded command ${args[0]}`);
    },
  };
  const worktree = { repoUrl, cwd: root, git: fake };
  const args = { store, scope: actualScope, requestHash, ref, baseCommit, targetCommit, targetTree: "9".repeat(40), worktree };
  await assert.rejects(
    () => withAuthorityRunnerLease(args, (lease) => lease.runBoundedPush({ git: fake, cwd: root })),
    (error) => error.code === "AUTHORITY_RUNNER_RECONCILE_REQUIRED" && error.phase === "pushing" && error.verifiedAtomicRejection !== true,
  );
  assert.equal((await store.getScopedAuthority("authority-runner", actualScope, requestHash)).value.phase, "pushing");
});

test("bounded push with a landed tag keeps the pushing barrier despite the branch at base", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "authority-runner-tag-landed-"));
  const store = await createStore({ file: path.join(root, "registry"), driver: "jsonl" });
  t.after(async () => { await store.close(); await removeOwned(root); });
  const repoUrl = path.join(root, "remote.git"), actualScope = { ...scope, repository: repositoryBindingId(repoUrl) };
  const tag = { ref: "refs/tags/spec/team/project/demo/1.0.1", object: "e".repeat(40) };
  const fake = {
    run: async () => ({ stdout: "" }),
    objectId: async () => "9".repeat(40),
    lsRemote: async (pattern) => pattern === tag.ref
      ? new Map([[tag.ref, tag.object]])
      : new Map([[ref, baseCommit]]),
    runBounded: async (args) => {
      if (args[0] === "push") throw Object.assign(new Error("synthetic stale rejection"), { exitCode: 1, stdout: "" });
      throw new Error(`unexpected bounded command ${args[0]}`);
    },
  };
  const worktree = { repoUrl, cwd: root, git: fake };
  const args = { store, scope: actualScope, requestHash, ref, baseCommit, targetCommit, targetTree: "9".repeat(40), tag, worktree };
  await assert.rejects(
    () => withAuthorityRunnerLease(args, (lease) => lease.runBoundedPush({ git: fake, cwd: root })),
    (error) => error.code === "AUTHORITY_RUNNER_RECONCILE_REQUIRED" && error.phase === "pushing" && error.verifiedAtomicRejection !== true,
  );
  assert.equal((await store.getScopedAuthority("authority-runner", actualScope, requestHash)).value.phase, "pushing");
});

test("bounded push with an absent tag resets to before-push on a settled rejection", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "authority-runner-tag-absent-"));
  const store = await createStore({ file: path.join(root, "registry"), driver: "jsonl" });
  t.after(async () => { await store.close(); await removeOwned(root); });
  const repoUrl = path.join(root, "remote.git"), actualScope = { ...scope, repository: repositoryBindingId(repoUrl) };
  const tag = { ref: "refs/tags/spec/team/project/demo/1.0.1", object: "e".repeat(40) };
  const fake = {
    run: async () => ({ stdout: "" }),
    objectId: async () => "9".repeat(40),
    lsRemote: async (pattern) => pattern === ref
      ? new Map([[ref, baseCommit]])
      : new Map(),
    runBounded: async (args) => {
      if (args[0] === "push") throw Object.assign(new Error("synthetic stale rejection"), { exitCode: 1, stdout: "" });
      throw new Error(`unexpected bounded command ${args[0]}`);
    },
  };
  const worktree = { repoUrl, cwd: root, git: fake };
  const args = { store, scope: actualScope, requestHash, ref, baseCommit, targetCommit, targetTree: "9".repeat(40), tag, worktree };
  await assert.rejects(
    () => withAuthorityRunnerLease(args, (lease) => lease.runBoundedPush({ git: fake, cwd: root })),
    (error) => error.message === "synthetic stale rejection" && error.verifiedAtomicRejection === true,
  );
  const stored = await store.getScopedAuthority("authority-runner", actualScope, requestHash);
  assert.equal(stored.value.phase, "before-push");
  assert.equal(stored.value.pushMode, "none");
});

test("publication fallback refuses when the fallback probe itself fails", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "authority-publication-probe-fail-"));
  const store = await createStore({ file: path.join(root, "registry"), driver: "jsonl" });
  t.after(async () => { await store.close(); await removeOwned(root); });
  const repoUrl = path.join(root, "remote.git"), actualScope = { ...scope, repository: repositoryBindingId(repoUrl) };
  const tag = { ref: "refs/tags/spec/team/project/demo/1.0.1", object: "e".repeat(40) };
  let probes = 0;
  const fake = {
    revParse: async () => targetCommit,
    objectId: async () => "9".repeat(40),
    run: async () => ({ stdout: "" }),
    runBounded: async (args, options) => {
      if (args[0] === "ls-remote") {
        probes += 1;
        throw new Error("synthetic probe failure");
      }
      await options.beforeSpawn();
      throw Object.assign(new Error("synthetic hook decline"), { exitCode: 1, stdout: "" });
    },
  };
  const worktree = { repoUrl, cwd: root, git: fake };
  const args = { store, scope: actualScope, requestHash, ref, baseCommit, targetCommit, worktree };
  await assert.rejects(() => withAuthorityRunnerLease(args, (lease) => lease.runPublicationPush({ git: fake, cwd: root, tag })),
    (error) => error.code === "AUTHORITY_RUNNER_RECONCILE_REQUIRED" && error.phase === "pushing" && error.verifiedAtomicRejection !== true);
  assert.equal((await store.getScopedAuthority("authority-runner", actualScope, requestHash)).value.phase, "pushing");
  assert.equal(probes, 1);
});

test("a timeout during the queued pre-spawn hook never starts Git or leaves a pushing lease", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "authority-pre-spawn-timeout-"));
  const store = await createStore({ file: path.join(root, "registry"), driver: "jsonl" });
  t.after(async () => { await store.close(); await removeOwned(root); });
  const repoUrl = path.join(root, "remote.git"), actualScope = { ...scope, repository: repositoryBindingId(repoUrl) };
  const tag = { ref: "refs/tags/spec/team/project/demo/1.0.1", object: "e".repeat(40) };
  const client = new GitClient({ defaultCwd: root });
  const trace = path.join(root, "git-trace.log");
  client.childEnv = () => ({ ...process.env, GIT_TRACE: trace });
  client.revParse = async () => targetCommit;
  client.objectId = async () => "9".repeat(40);
  client.run = async () => ({ stdout: "" });
  const original = store.compareAndSetScopedAuthority.bind(store);
  store.compareAndSetScopedAuthority = async (...args) => {
    if (args[4]?.phase === "pushing") await new Promise((resolve) => setTimeout(resolve, 60));
    return original(...args);
  };
  const worktree = { repoUrl, cwd: root, git: client };
  await assert.rejects(() => withAuthorityRunnerLease({ store, scope: actualScope, requestHash, ref, baseCommit, targetCommit, worktree },
    (lease) => lease.runPublicationPush({ git: client, cwd: root, tag, timeoutMs: 10 })),
  (error) => error.exitCode === "TIMEOUT_BEFORE_SPAWN" && error.verifiedNoPush === true);
  const saved = await store.getScopedAuthority("authority-runner", actualScope, requestHash);
  assert.equal(saved.value.state, "released");
  assert.equal(saved.value.phase, "before-push");
  await assert.rejects(access(trace), (error) => error.code === "ENOENT");
});

test("complete atomic stale-tag porcelain with two remote checks proves a rejected push", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "authority-stale-tag-"));
  const store = await createStore({ file: path.join(root, "registry"), driver: "jsonl" });
  t.after(async () => { await store.close(); await removeOwned(root); });
  const repoUrl = path.join(root, "remote.git"), actualScope = { ...scope, repository: repositoryBindingId(repoUrl) };
  const tag = { ref: "refs/tags/spec/team/project/demo/1.0.1", object: "e".repeat(40) };
  let probes = 0;
  const fake = {
    revParse: async () => targetCommit, objectId: async () => "9".repeat(40), run: async () => ({ stdout: "" }),
    lsRemote: async () => new Map([[ref, baseCommit]]),
    runBounded: async (args, options) => {
      if (args[0] === "ls-remote") { probes += 1; return { stdout: `${baseCommit}\t${ref}\n${"f".repeat(40)}\t${tag.ref}\n` }; }
      await options.beforeSpawn();
      throw Object.assign(new Error("tag exists"), { exitCode: 1,
        stdout: `To isolated\n!\t${targetCommit}:${ref}\t[rejected] (atomic push failed)\n!\t${tag.object}:${tag.ref}\t[rejected] (stale info)\nDone\n` });
    },
  };
  const worktree = { repoUrl, cwd: root, git: fake };
  await assert.rejects(() => withAuthorityRunnerLease({ store, scope: actualScope, requestHash, ref, baseCommit, targetCommit, worktree },
    (lease) => lease.runPublicationPush({ git: fake, cwd: root, tag })), (error) => error.verifiedAtomicRejection === true);
  assert.equal(probes, 2);
  assert.equal((await store.getScopedAuthority("authority-runner", actualScope, requestHash)).value.state, "released");
});

for (const publish of [false, true]) {
  test(`bounded ${publish ? "ACTIVE atomic tag" : "DRAFT"} push recovers only an exact landed target`, async (t) => {
    const root = await mkdtemp(path.join(tmpdir(), "authority-bounded-git-"));
    const bare = path.join(root, "remote.git"), cwd = path.join(root, "work"), file = path.join(root, "registry.db");
    const store = await createStore({ file, driver: "jsonl" });
    t.after(async () => { await store.close(); await removeOwned(root); });
    await git(root, "init", "--bare", bare);
    await git(root, "clone", bare, cwd);
    await git(cwd, "checkout", "-b", "spec-demo");
    await git(cwd, "config", "user.name", "Test Owner");
    await git(cwd, "config", "user.email", "owner@example.invalid");
    await mkdir(path.join(cwd, ".specs", "demo"), { recursive: true });
    const readme = path.join(cwd, ".specs", "demo", "README.md");
    await writeFile(readme, "# Demo\nStatus: DRAFT\n");
    await git(cwd, "add", "."); await git(cwd, "commit", "-m", "base");
    const base = await git(cwd, "rev-parse", "HEAD");
    await git(cwd, "push", "origin", "HEAD:refs/heads/spec-demo");
    await writeFile(readme, "# Reviewed\nStatus: DRAFT\n");
    await git(cwd, "add", "."); await git(cwd, "commit", "-m", "target");
    const target = await git(cwd, "rev-parse", "HEAD"), tree = await git(cwd, "rev-parse", `${target}:.specs/demo`);
    let tag = null;
    if (publish) {
      await git(cwd, "tag", "-a", "v1-test", "-m", "reviewed", target);
      tag = { ref: "refs/tags/v1-test", object: await git(cwd, "rev-parse", "refs/tags/v1-test") };
    }
    const actualScope = { ...scope, repository: repositoryBindingId(bare) };
    const worktree = { repoUrl: bare, cwd, git: new GitClient({ defaultCwd: cwd }) };
    const args = { store, scope: actualScope, requestHash, ref, baseCommit: base, targetCommit: target, targetTree: tree, tag, worktree };
    // Recreate a crash with an already-dead service PID while the bounded push
    // is marked in flight. The remote initially remains at the base commit.
    const dead = spawn(process.execPath, ["-e", ""], { windowsHide: true, stdio: "ignore" });
    const pid = dead.pid;
    await once(dead, "exit");
    const saved = { schema: "omp-spec-kit/authority-runner@1", state: "held", phase: "pushing", host: hostname(), pid,
      nonce: "f".repeat(32), requestHash, ref, baseCommit: base, targetCommit: target, targetTree: tree, tag, pushMode: "bounded" };
    assert.equal((await store.compareAndSetScopedAuthority("authority-runner", actualScope, requestHash, null, saved)).ok, true);
    let pushAttempts = 0, resumed = false;
    const originalRun = worktree.git.run.bind(worktree.git);
    worktree.git.run = async (argv, options) => {
      if (argv[0] === "push") pushAttempts += 1;
      return originalRun(argv, options);
    };
    const originalRunBounded = worktree.git.runBounded.bind(worktree.git);
    worktree.git.runBounded = async (argv, options) => {
      if (argv[0] === "push") pushAttempts += 1;
      return originalRunBounded(argv, options);
    };
    await assert.rejects(() => withAuthorityRunnerLease(args, async () => { resumed = true; }), (error) =>
      error.code === "AUTHORITY_RUNNER_RECONCILE_REQUIRED" && error.phase === "pushing" && error.ref === ref);
    assert.equal(resumed, false, "an uncertain push must not reacquire the lease");
    assert.equal(pushAttempts, 0, "recovery must not issue another push");
    assert.equal(await git(bare, "rev-parse", ref), base);
    const unchanged = await store.getScopedAuthority("authority-runner", actualScope, requestHash);
    assert.equal(unchanged.status, "present");
    assert.deepEqual(unchanged.value, saved);

    // Once the exact push is known to have landed, recovery confirms it
    // without issuing a second push.
    if (publish) {
      await git(cwd, "push", "--atomic", `--force-with-lease=${ref}:${base}`, `--force-with-lease=${tag.ref}:`, "origin", `${target}:${ref}`, `${tag.object}:${tag.ref}`);
    } else await git(cwd, "push", "origin", `${target}:${ref}`);
    assert.equal(await withAuthorityRunnerLease(args, async (lease) => {
      assert.equal(await assertAuthorityRunnerLease(lease, { store, scope: actualScope, requestHash }), "after-push");
      await assert.rejects(() => lease.runBoundedPush({ git: worktree.git, cwd }), (error) => error.code === "AUTHORITY_RUNNER_INVALID");
      return "confirmed without another push";
    }), "confirmed without another push");
    assert.equal(pushAttempts, 0, "confirming an already landed push must not send it again");
    // A late copy of that exact push cannot undo a later non-force commit or
    // overwrite the immutable tag after the operation has completed.
    await writeFile(readme, "# Later\nStatus: DRAFT\n");
    await git(cwd, "add", "."); await git(cwd, "commit", "-m", "later");
    const later = await git(cwd, "rev-parse", "HEAD");
    await git(cwd, "push", "origin", `HEAD:${ref}`);
    const oldPush = publish
      ? ["push", "--atomic", `--force-with-lease=${ref}:${base}`, `--force-with-lease=${tag.ref}:`, "origin", `${target}:${ref}`, `${tag.object}:${tag.ref}`]
      : ["push", `--force-with-lease=${ref}:${base}`, "origin", `${target}:${ref}`];
    await assert.rejects(() => git(cwd, ...oldPush));
    assert.equal(await git(bare, "rev-parse", ref), later);
    if (publish) assert.equal(await git(bare, "rev-parse", tag.ref), tag.object);
  });
}

test("bounded runner pushes only the reserved descendant of the exact base", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "authority-bounded-push-"));
  const bare = path.join(root, "remote.git"), cwd = path.join(root, "work");
  const store = await createStore({ file: path.join(root, "registry"), driver: "jsonl" });
  t.after(async () => { await store.close(); await removeOwned(root); });
  await git(root, "init", "--bare", bare); await git(root, "clone", bare, cwd);
  await git(cwd, "checkout", "-b", "spec-demo");
  await git(cwd, "config", "user.name", "Test Owner"); await git(cwd, "config", "user.email", "owner@example.invalid");
  await mkdir(path.join(cwd, ".specs", "demo"), { recursive: true });
  const readme = path.join(cwd, ".specs", "demo", "README.md");
  await writeFile(readme, "# Base\n"); await git(cwd, "add", "."); await git(cwd, "commit", "-m", "base");
  const base = await git(cwd, "rev-parse", "HEAD"); await git(cwd, "push", "origin", `HEAD:${ref}`);
  await writeFile(readme, "# Target\n"); await git(cwd, "add", "."); await git(cwd, "commit", "-m", "target");
  const target = await git(cwd, "rev-parse", "HEAD"), tree = await git(cwd, "rev-parse", `${target}:.specs/demo`);
  const actualScope = { ...scope, repository: repositoryBindingId(bare) };
  const worktree = { repoUrl: bare, cwd, git: new GitClient({ defaultCwd: cwd }) };
  let boundedPushes = 0;
  const runBounded = worktree.git.runBounded.bind(worktree.git);
  worktree.git.runBounded = async (argv, options) => {
    if (argv[0] === "push") boundedPushes += 1;
    return runBounded(argv, options);
  };
  await withAuthorityRunnerLease({ store, scope: actualScope, requestHash, ref, baseCommit: base, targetCommit: target,
    targetTree: tree, worktree }, async (lease) => lease.runBoundedPush({ git: worktree.git, cwd }));
  assert.equal(boundedPushes, 1, "the observer counts the real bounded push");
  assert.equal(await git(bare, "rev-parse", ref), target);
});

test("bounded runner refuses a changed remote even when it is the merge's second parent", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "authority-merge-lease-"));
  const bare = path.join(root, "remote.git"), cwd = path.join(root, "work");
  const store = await createStore({ file: path.join(root, "registry"), driver: "jsonl" });
  t.after(async () => { await store.close(); await removeOwned(root); });
  await git(root, "init", "--bare", bare); await git(root, "clone", bare, cwd);
  await git(cwd, "checkout", "-b", "spec-demo");
  await git(cwd, "config", "user.name", "Test Owner"); await git(cwd, "config", "user.email", "owner@example.invalid");
  await mkdir(path.join(cwd, ".specs", "demo"), { recursive: true });
  const readme = path.join(cwd, ".specs", "demo", "README.md");
  await writeFile(readme, "# Base\n"); await git(cwd, "add", "."); await git(cwd, "commit", "-m", "base");
  const base = await git(cwd, "rev-parse", "HEAD"); await git(cwd, "push", "origin", `HEAD:${ref}`);
  await git(cwd, "checkout", "-b", "topic");
  await writeFile(readme, "# Topic\n"); await git(cwd, "add", "."); await git(cwd, "commit", "-m", "topic");
  const secondParent = await git(cwd, "rev-parse", "HEAD");
  await git(cwd, "checkout", "spec-demo"); await git(cwd, "merge", "--no-ff", "-m", "merge", "topic");
  const target = await git(cwd, "rev-parse", "HEAD"), tree = await git(cwd, "rev-parse", `${target}:.specs/demo`);
  // The advanced remote is still an ancestor of target, so a plain non-force
  // push would wrongly accept it. The reviewed canonical base is no longer HEAD.
  await git(cwd, "push", "origin", `${secondParent}:${ref}`);
  const actualScope = { ...scope, repository: repositoryBindingId(bare) };
  const worktree = { repoUrl: bare, cwd, git: new GitClient({ defaultCwd: cwd }) };
  await assert.rejects(() => withAuthorityRunnerLease({ store, scope: actualScope, requestHash, ref,
    baseCommit: base, targetCommit: target, targetTree: tree, worktree }, async (lease) =>
    lease.runBoundedPush({ git: worktree.git, cwd })), (error) => error.code === "AUTHORITY_RUNNER_RECONCILE_REQUIRED");
  assert.equal(await git(bare, "rev-parse", ref), secondParent);
});

test("archive recovery checks the exact archive tree and rejects a mismatched tree", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "authority-archive-recovery-"));
  const store = await createStore({ file: path.join(root, "registry"), driver: "jsonl" });
  t.after(async () => { await store.close(); await removeOwned(root); });
  const repoUrl = path.join(root, "remote.git"), actualScope = { ...scope, repository: repositoryBindingId(repoUrl) };
  const tree = "9".repeat(40);
  const dead = spawn(process.execPath, ["-e", ""], { windowsHide: true, stdio: "ignore" });
  const pid = dead.pid;
  await once(dead, "exit");
  const saved = { schema: "omp-spec-kit/authority-runner@1", state: "held", phase: "pushing", host: hostname(), pid,
    nonce: "f".repeat(32), requestHash, ref, baseCommit, targetCommit, targetTree: tree,
    targetKind: "archive", tag: null, pushMode: "bounded" };
  assert.equal((await store.compareAndSetScopedAuthority("authority-runner", actualScope, requestHash, null, saved)).ok, true);
  let exact = false;
  const paths = [];
  const fake = { run: async () => ({ stdout: "" }), lsRemote: async () => new Map([[ref, targetCommit]]),
    objectId: async (_commit, name) => { paths.push(name); return exact ? tree : "8".repeat(40); } };
  const worktree = { repoUrl, cwd: root, git: fake };
  const args = { store, scope: actualScope, requestHash, ref, baseCommit, targetCommit, targetTree: tree, targetKind: "archive", worktree };
  await assert.rejects(() => withAuthorityRunnerLease(args, async () => {}), { code: "AUTHORITY_RUNNER_RECONCILE_REQUIRED" });
  assert.deepEqual(paths, [".specs/archive/demo"]);
  exact = true;
  assert.equal(await withAuthorityRunnerLease(args, async (lease) => assertAuthorityRunnerLease(lease, { store, scope: actualScope, requestHash })), "after-push");
});

test("bounded push tagged rejection keeps the pushing barrier when the tag probe fails", async (t) => {
  for (const mode of ["reject", "null"]) {
    const root = await mkdtemp(path.join(tmpdir(), `authority-runner-tag-probe-${mode}-`));
    const store = await createStore({ file: path.join(root, "registry"), driver: "jsonl" });
    t.after(async () => { await store.close(); await removeOwned(root); });
    const repoUrl = path.join(root, "remote.git"), actualScope = { ...scope, repository: repositoryBindingId(repoUrl) };
    const tag = { ref: "refs/tags/spec/team/project/demo/1.0.1", object: "e".repeat(40) };
    const fake = {
      run: async () => ({ stdout: "" }),
      objectId: async () => "9".repeat(40),
      lsRemote: async (pattern) => {
        if (pattern === tag.ref) {
          if (mode === "reject") throw new Error("synthetic tag ls-remote failure");
          return null;
        }
        return new Map([[ref, baseCommit]]);
      },
      runBounded: async (args) => {
        if (args[0] === "push") throw Object.assign(new Error("synthetic stale rejection"), { exitCode: 1, stdout: "" });
        throw new Error(`unexpected bounded command ${args[0]}`);
      },
    };
    const worktree = { repoUrl, cwd: root, git: fake };
    const args = { store, scope: actualScope, requestHash, ref, baseCommit, targetCommit, targetTree: "9".repeat(40), tag, worktree };
    await assert.rejects(
      () => withAuthorityRunnerLease(args, (lease) => lease.runBoundedPush({ git: fake, cwd: root })),
      (error) => error.code === "AUTHORITY_RUNNER_RECONCILE_REQUIRED" && error.phase === "pushing" && error.verifiedAtomicRejection !== true,
    );
    assert.equal((await store.getScopedAuthority("authority-runner", actualScope, requestHash)).value.phase, "pushing");
  }
});
