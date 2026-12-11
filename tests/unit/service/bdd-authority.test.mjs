import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { createStore } from "../../../src/service/ledger.js";
import { replaceCoverageRegion } from "../../../src/authoring/bdd-coverage.js";
import { GitClient } from "../../../src/service/git.js";
import { repositoryBindingId } from "../../../src/service/migration-snapshot.js";
import { specBranchName, specWorkBranchName } from "../../../src/service/spec-binding.js";
import { readBddCoverageAuthority, recordTrustedBddCoverage, revokeTrustedBddCoverage, trustedBddCoverage } from "../../../src/service/bdd-authority.js";

const exec = promisify(execFile);
const git = async (cwd, ...args) => (await exec("git", args, { cwd, windowsHide: true })).stdout.trim();
const cleanup = { recursive: true, force: true, maxRetries: 20, retryDelay: 250 };
const hash = (letter) => letter.repeat(64);
const scope = { project: "stgmt/project", repository: hash("a"), spec: "demo", topic: "draft" };
const map = { schema: "omp-spec-kit/bdd-coverage@1", outcomes: { visible: {
  requirements: ["FR-1"], criteria: [], scenario: "SCEN-demo", approvedSourceSha256: hash("b"),
  approvedExamples: [{ ref: "SCEN-demo", sha256: hash("c") }],
} }, scopes: {} };
const review = hash("d");

for (const driver of ["sqlite", "jsonl"]) {
  test(`${driver} scoped CAS is durable, idempotent and never restores older decisions`, async (t) => {
    const root = await mkdtemp(path.join(tmpdir(), "bdd-cas-"));
    const file = path.join(root, "registry.db");
    let store = await createStore({ file, driver });
    t.after(async () => { await store.close(); await rm(root, cleanup); });
    const key = hash("1");
    assert.equal((await store.getScopedAuthority("bdd", scope, key)).status, "missing");
    const first = await store.compareAndSetScopedAuthority("bdd", scope, key, null, { state: "approved", value: 1 });
    assert.equal(first.ok, true);
    assert.equal((await store.compareAndSetScopedAuthority("bdd", scope, key, null, { value: 1, state: "approved" })).reused, true);
    const second = await store.compareAndSetScopedAuthority("bdd", scope, key, first.digest, { state: "revoked", value: 2 });
    assert.equal(second.ok, true);
    assert.equal((await store.compareAndSetScopedAuthority("bdd", scope, key, first.digest, { state: "approved", value: 1 })).conflict, true);
    assert.equal((await store.getScopedAuthority("bdd", { ...scope, topic: "other" }, key)).status, "missing");
    await store.close();
    store = await createStore({ file, driver });
    const result = await store.getScopedAuthority("bdd", scope, key);
    assert.equal(result.digest, second.digest);
    assert.equal(result.value.state, "revoked");
    await assert.rejects(() => store.compareAndSetScopedAuthority("unexpected", scope, key, null, {}));
  });
}

test("independent JSONL processes serialize conflicting scoped CAS writes", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "bdd-process-cas-"));
  t.after(() => rm(root, cleanup));
  const file = path.join(root, "registry.db");
  const moduleUrl = pathToFileURL(path.resolve("src/service/ledger.js")).href;
  const program = `import {createStore} from ${JSON.stringify(moduleUrl)};
    const store=await createStore({file:process.env.BDD_TEST_FILE,driver:"jsonl"});
    const result=await store.compareAndSetScopedAuthority("bdd",JSON.parse(process.env.BDD_TEST_SCOPE),"1".repeat(64),null,{value:process.env.BDD_TEST_VALUE});
    process.stdout.write(result.ok?"ok":"conflict");`;
  const children = ["one", "two"].map((value) => new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ["--input-type=module", "-e", program], {
      env: { ...process.env, BDD_TEST_FILE: file, BDD_TEST_SCOPE: JSON.stringify(scope), BDD_TEST_VALUE: value },
      windowsHide: true, stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "", stderr = "";
    child.stdout.on("data", (chunk) => { stdout += chunk; });
    child.stderr.on("data", (chunk) => { stderr += chunk; });
    child.on("error", reject);
    child.on("close", (code) => code === 0 ? resolve(stdout) : reject(new Error(stderr)));
  }));
  assert.deepEqual((await Promise.all(children)).sort(), ["conflict", "ok"]);
});

for (const driver of ["sqlite", "jsonl"]) {
  test(`${driver} Git authority distinguishes legacy, trusted, tampered and explicitly revoked coverage`, async (t) => {
    const root = await mkdtemp(path.join(tmpdir(), "bdd-authority-git-"));
    const bare = path.join(root, "remote.git"), cwd = path.join(root, "work"), file = path.join(root, "registry.db");
    let store = await createStore({ file, driver });
    t.after(async () => { await store.close(); await rm(root, cleanup); });
    await git(root, "init", "--bare", bare);
    await git(root, "clone", bare, cwd);
    const branch = specBranchName("demo"), topicBranch = specWorkBranchName("demo", "draft");
    await git(cwd, "checkout", "-b", branch);
    await git(cwd, "config", "user.name", "Test Owner");
    await git(cwd, "config", "user.email", "owner@example.invalid");
    const directory = path.join(cwd, ".specs", "demo");
    await mkdir(directory, { recursive: true });
    const criteria = path.join(directory, "ACCEPTANCE_CRITERIA.md");
    await writeFile(criteria, replaceCoverageRegion("# Criteria\n", map));
    await git(cwd, "add", ".");
    await git(cwd, "commit", "-m", "old owner map");
    const firstCommit = await git(cwd, "rev-parse", "HEAD");
    await git(cwd, "push", "origin", `${branch}:${branch}`);
    const worktree = { repoUrl: bare, cwd, head: firstCommit, git: new GitClient({ defaultCwd: cwd }) };
    const args = { store, project: scope.project, spec: scope.spec, topic: null, worktree };
    const legacy = await readBddCoverageAuthority(args);
    assert.equal(legacy.status, "legacy");
    assert.deepEqual(legacy.map, map);
    assert.equal(await trustedBddCoverage(args), null);
    assert.equal((await readBddCoverageAuthority({ ...args, topic: "draft" })).status, "missing");
    const recorded = await recordTrustedBddCoverage({ ...args, commit: firstCommit, reviewer: review, requestHash: hash("1"), expectedDigest: null });
    assert.equal(recorded.ok, true);
    assert.equal((await readBddCoverageAuthority(args)).status, "trusted");
    assert.deepEqual(await trustedBddCoverage(args), map);
    await store.close();
    store = await createStore({ file, driver });
    args.store = store;
    assert.equal((await readBddCoverageAuthority(args)).status, "trusted");
    const previous = await store.getScopedAuthority("bdd", { ...scope, topic: null, repository: repositoryBindingId(bare) }, hash("0"));
    assert.equal((await revokeTrustedBddCoverage({ ...args, commit: firstCommit, reviewer: review, requestHash: hash("2"), expectedDigest: previous.digest })).ok, true);
    const revoked = await readBddCoverageAuthority(args);
    assert.equal(revoked.status, "invalid");
    assert.equal(revoked.reason, "revoked");
    assert.equal((await store.compareAndSetScopedAuthority("bdd", { ...scope, topic: null, repository: repositoryBindingId(bare) }, hash("0"), previous.digest, previous.value)).conflict, true);
    assert.equal((await recordTrustedBddCoverage({ ...args, commit: firstCommit, reviewer: review, requestHash: hash("1"), expectedDigest: null })).code, "BDD_REQUEST_REPLAYED");
    assert.equal((await recordTrustedBddCoverage({ ...args, commit: firstCommit, reviewer: review, requestHash: hash("3"), expectedDigest: revoked.authorityDigest })).ok, true);
    const altered = structuredClone(map);
    altered.outcomes.visible.approvedExamples[0].sha256 = hash("e");
    await writeFile(criteria, replaceCoverageRegion("# Criteria\n", altered));
    await git(cwd, "add", ".");
    await git(cwd, "commit", "-m", "untrusted coverage alteration");
    const changed = await git(cwd, "rev-parse", "HEAD");
    await git(cwd, "push", "origin", `${branch}:${branch}`);
    worktree.head = changed;
    assert.equal((await readBddCoverageAuthority(args)).status, "invalid");
    assert.equal((await recordTrustedBddCoverage({ ...args, commit: firstCommit, reviewer: review, requestHash: hash("4"), expectedDigest: revoked.authorityDigest })).ok, false);
    const current = await store.getScopedAuthority("bdd", { ...scope, topic: null, repository: repositoryBindingId(bare) }, hash("0"));
    assert.equal((await recordTrustedBddCoverage({ ...args, commit: changed, reviewer: review, requestHash: hash("5"), expectedDigest: current.digest })).ok, true);
    assert.equal((await readBddCoverageAuthority(args)).status, "trusted");
    await git(cwd, "checkout", "-b", topicBranch);
    await git(cwd, "push", "origin", `${topicBranch}:${topicBranch}`);
    assert.equal((await readBddCoverageAuthority({ ...args, topic: "draft" })).status, "missing");
  });
}
