import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { execFile, spawn } from "node:child_process";
import { once } from "node:events";
import { mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { createInterface } from "node:readline";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { test } from "node:test";
import { createStore } from "../../../src/service/ledger.js";
import { isRetryable, safeErrorCode } from "../../../src/authoring/error-codes.js";
import { trustedPreservedMigration } from "../../../src/service/migration-preservation.js";
import { holdAuthorityLock } from "../../service/lib/hold-authority-lock.mjs";

const cleanup = { recursive: true, force: true, maxRetries: 20, retryDelay: 250 };
const digest = (char) => char.repeat(64), oid = (char) => char.repeat(40);
const scope = { project: "team/project", repository: digest("a"), spec: "demo", topic: null };
const semantic = { ...scope, sectionSha256: digest("b"), commit: oid("c"), reviewer: digest("d") };
const preservation = { ...scope, requestHash: digest("1"), sourceSnapshot: digest("2"), mappingHash: digest("3"),
  baseCommit: oid("4"), targetCommit: oid("5"), targetTree: oid("6"), guideSetHash: digest("7"), principal: digest("8") };
const ledgerUrl = new URL("../../../src/service/ledger.js", import.meta.url).href;
const exec = promisify(execFile);

test("preservation storage and confirmation errors keep their retryable public codes", () => {
  for (const code of ["PRESERVATION_STORE_UNAVAILABLE", "PRESERVATION_CONFIRM_UNAVAILABLE"]) {
    assert.equal(safeErrorCode(code), code);
    assert.equal(isRetryable(code), true);
  }
});

test("legacy trust reads stay fail-closed while strict callers receive storage errors", async () => {
  const problem = Object.assign(new Error("store unavailable"), { code: "SEMANTIC_STORE_BUSY" });
  const args = { ...scope, head: preservation.targetCommit, tree: preservation.targetTree,
    store: { getPreservedMigration: async () => { throw problem; } } };
  assert.equal(await trustedPreservedMigration(args), null);
  await assert.rejects(() => trustedPreservedMigration({ ...args, strict: true }), (error) => error === problem);
});

async function heldFixture(t) {
  const root = await mkdtemp(path.join(tmpdir(), "legacy-jsonl-lock-"));
  const file = path.join(root, "registry.db");
  const program = `import { createStore } from ${JSON.stringify(ledgerUrl)};
    const store = await createStore({ file: process.env.LOCK_TEST_FILE, driver: "jsonl" });
    const semantic = JSON.parse(process.env.LOCK_TEST_SEMANTIC), preservation = JSON.parse(process.env.LOCK_TEST_PRESERVATION);
    await store.recordSemanticReview(semantic);
    await store.reservePreservedMigration(preservation);
    await store.confirmPreservedMigration(preservation, preservation.requestHash, preservation.principal);
    const released = new Promise((resolve) => process.stdin.once("data", () => { process.stdin.destroy(); resolve(); }));
    await store.withAuthorityLock(store.authorityPath("semantic", semantic), async () => {
      process.stdout.write("locked\\n"); await released;
    });
    await store.close();`;
  const child = spawn(process.execPath, ["--input-type=module", "-e", program], { env: { ...process.env,
    LOCK_TEST_FILE: file, LOCK_TEST_SEMANTIC: JSON.stringify(semantic), LOCK_TEST_PRESERVATION: JSON.stringify(preservation) },
    stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
  const exited = once(child, "exit");
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  const store = await createStore({ file, driver: "jsonl" });
  t.after(async () => { child.kill(); await exited; await store.close(); await rm(root, cleanup); });
  assert.equal((await lines.next()).value, "locked");
  return { child, exited, store };
}

test("JSONL readers recover persisted receipts after the lock holder dies", async (t) => {
  const { child, exited, store } = await heldFixture(t);
  child.kill("SIGKILL");
  await exited;
  const [review, receipt, listed] = await Promise.all([
    store.getSemanticReview(scope), store.getPreservedMigration(scope, preservation.requestHash), store.getPreservedMigration(scope),
  ]);
  assert.deepEqual(review, semantic);
  assert.equal(receipt?.state, "confirmed");
  assert.equal(receipt?.requestHash, preservation.requestHash);
  assert.deepEqual(listed, [receipt]);
});

test("JSONL readers wait for a live lock and then observe the persisted receipt", async (t) => {
  const { child, exited, store } = await heldFixture(t);
  const reads = Promise.all([store.getSemanticReview(scope), store.getPreservedMigration(scope, preservation.requestHash), store.getPreservedMigration(scope)]);
  const marker = Symbol("waiting");
  assert.equal(await Promise.race([reads, new Promise((resolve) => setTimeout(() => resolve(marker), 150))]), marker,
    "a live lock is not proof that an already-persisted receipt is missing");
  child.stdin.end("release\n");
  await exited;
  const [review, receipt, listed] = await reads;
  assert.deepEqual(review, semantic);
  assert.equal(receipt.state, "confirmed");
  assert.deepEqual(listed, [receipt]);
});

test("native lock failures and damaged receipts are not reported as missing", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "legacy-jsonl-unknown-"));
  const store = await createStore({ file: path.join(root, "registry.db"), driver: "jsonl" });
  t.after(async () => { await store.close(); await rm(root, cleanup); });
  await store.recordSemanticReview(semantic);
  await store.reservePreservedMigration(preservation);
  const semanticFile = store.authorityPath("semantic", semantic);
  const preservationFile = store.authorityPath("preservation", preservation, preservation.requestHash);
  const native = createRequire(import.meta.url)("fs-native-extensions");
  const tryLock = native.tryLock;
  native.tryLock = () => { throw new Error("unsupported native lock"); };
  let attempts;
  try { attempts = await Promise.allSettled([
    store.getSemanticReview(scope), store.getPreservedMigration(scope, preservation.requestHash), store.getPreservedMigration(scope),
  ]); } finally { native.tryLock = tryLock; }
  for (const result of attempts) {
    assert.equal(result.status, "rejected", "a native lock failure cannot be reported as an absent receipt");
    assert.equal(result.reason.code, "AUTHORITY_LOCK_UNAVAILABLE");
  }
  assert.deepEqual(await store.getSemanticReview(scope), semantic);
  assert.equal((await store.getPreservedMigration(scope, preservation.requestHash)).state, "pending");
  await writeFile(semanticFile, "{broken");
  await assert.rejects(() => store.getSemanticReview(scope));
  await writeFile(semanticFile, "null");
  await assert.rejects(() => store.getSemanticReview(scope));
  await writeFile(preservationFile, "null");
  await assert.rejects(() => store.getPreservedMigration(scope, preservation.requestHash));
  await assert.rejects(() => store.getPreservedMigration(scope));
  await writeFile(preservationFile, JSON.stringify({ project: scope.project }));
  await assert.rejects(() => store.getPreservedMigration(scope, preservation.requestHash));
  await assert.rejects(() => store.getPreservedMigration(scope));
});

test("missing or unloadable native binary disables JSONL authority without affecting SQLite", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "authority-native-unavailable-"));
  const jsonlFile = path.join(root, "registry-jsonl.db");
  const sqliteFile = path.join(root, "registry-sqlite.db");
  const loaderFile = path.join(root, "reject-native.mjs");
  const store = await createStore({ file: jsonlFile, driver: "jsonl" });
  t.after(async () => { await store.close(); await rm(root, cleanup); });
  await store.recordSemanticReview(semantic);
  await store.close();
  await writeFile(loaderFile, `export async function resolve(specifier, context, nextResolve) {
    if (specifier === "fs-native-extensions") throw Object.assign(new Error("simulated native module failure"), {code:process.env.LOCK_FAILURE});
    return nextResolve(specifier, context);
  }`);
  const program = `import assert from "node:assert/strict";
    import { createStore } from ${JSON.stringify(ledgerUrl)};
    const semantic = JSON.parse(process.env.LOCK_TEST_SEMANTIC);
    const sqlite = await createStore({file:process.env.LOCK_SQLITE,driver:"sqlite"});
    await sqlite.recordSemanticReview(semantic);
    assert.deepEqual(await sqlite.getSemanticReview(semantic),semantic);
    await sqlite.close();
    const jsonl = await createStore({file:process.env.LOCK_JSONL,driver:"jsonl"});
    await assert.rejects(() => jsonl.getSemanticReview(semantic), error =>
      error.code === "AUTHORITY_LOCK_UNAVAILABLE" && error.cause?.code === process.env.LOCK_FAILURE);
    const missing = {...semantic,spec:"missing"};
    await assert.rejects(() => jsonl.getSemanticReview(missing), {code:"AUTHORITY_LOCK_UNAVAILABLE"});
    await assert.rejects(() => jsonl.getPreservedMigration(missing), {code:"AUTHORITY_LOCK_UNAVAILABLE"});
    assert.equal((await jsonl.getScopedAuthority("bdd", missing, "a".repeat(64))).status,"unavailable");
    await jsonl.close();`;
  for (const failure of ["ERR_MODULE_NOT_FOUND", "ERR_DLOPEN_FAILED"]) {
    await exec(process.execPath, ["--experimental-sqlite", "--experimental-loader", pathToFileURL(loaderFile).href, "--input-type=module", "-e", program], {
      env: { ...process.env, LOCK_FAILURE: failure, LOCK_TEST_SEMANTIC: JSON.stringify(semantic), LOCK_SQLITE: sqliteFile, LOCK_JSONL: jsonlFile },
      windowsHide: true,
    });
  }
  assert.deepEqual(await store.getSemanticReview(scope), semantic, "failed loading must preserve the persisted JSONL record");
});

test("scope locks do not multiply for random missing keys or allow nested acquisition", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "authority-scope-lock-"));
  const store = await createStore({ file: path.join(root, "registry.db"), driver: "jsonl" });
  t.after(async () => { await store.close(); await rm(root, cleanup); });
  const absent = { ...scope, spec: "absent" };
  for (let n = 0; n < 24; n += 1) {
    assert.equal((await store.getScopedAuthority("bdd", absent, n.toString(16).padStart(64, "0"))).status, "missing");
  }
  await assert.rejects(() => stat(store.authorityDirectory(absent)), (error) => error.code === "ENOENT");
  await store.recordSemanticReview(semantic);
  for (let n = 0; n < 24; n += 1) {
    assert.equal((await store.getScopedAuthority("bdd", scope, n.toString(16).padStart(64, "0"))).status, "missing");
  }
  const directory = store.authorityDirectory(scope);
  assert.deepEqual((await readdir(directory)).filter((name) => name === ".authority-guard"), [".authority-guard"]);
  assert.equal((await readdir(directory)).length, 2, "missing keys must not create per-request lock files");
  const first = store.authorityPath("semantic", semantic);
  const second = store.authorityPath("preservation", preservation, preservation.requestHash);
  let entered = false;
  await store.withAuthorityLock(first, async () => {
    await assert.rejects(() => store.withAuthorityLock(second, async () => { entered = true; }),
      (error) => error.code === "SEMANTIC_STORE_BUSY");
  });
  assert.equal(entered, false, "a nested acquisition of the same scope must not enter");
  assert.deepEqual(await store.getSemanticReview(scope), semantic);
});

for (const phase of ["opened", "held"]) {
  test(`native scope lock survives a process killed after ${phase}`, async (t) => {
    const root = await mkdtemp(path.join(tmpdir(), `native-scope-${phase}-`));
    const file = path.join(root, "registry.db");
    const store = await createStore({ file, driver: "jsonl" });
    await store.recordSemanticReview(semantic);
    const guard = path.join(store.authorityDirectory(scope), ".authority-guard");
    const inode = (await stat(guard)).ino;
    const program = `import { createRequire } from "node:module";
      import { writeSync } from "node:fs";
      import { createStore } from ${JSON.stringify(ledgerUrl)};
      const store = await createStore({ file: process.env.LOCK_TEST_FILE, driver: "jsonl" });
      const entry = JSON.parse(process.env.LOCK_TEST_SEMANTIC);
      if (process.env.LOCK_TEST_PHASE === "opened") {
        const native = createRequire(import.meta.url)("fs-native-extensions");
        native.tryLock = () => { writeSync(1, "opened\\n"); Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0); };
        await store.getSemanticReview(entry);
      } else {
        await store.withAuthorityLock(store.authorityPath("semantic", entry), async () => {
          writeSync(1, "held\\n"); setInterval(() => {}, 1000); await new Promise(() => {});
        });
      }`;
    const env = { ...process.env, LOCK_TEST_FILE: file, LOCK_TEST_SEMANTIC: JSON.stringify(semantic), LOCK_TEST_PHASE: phase };
    const child = spawn(process.execPath, ["--input-type=module", "-e", program], { env, stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
    const exited = once(child, "exit");
    t.after(async () => { child.kill(); await exited; await store.close(); await rm(root, cleanup); });
    const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
    assert.equal((await lines.next()).value, phase);
    child.kill("SIGKILL");
    await exited;
    const reader = `import { createStore } from ${JSON.stringify(ledgerUrl)};
      const store=await createStore({file:process.env.LOCK_TEST_FILE,driver:"jsonl"});
      const result=await store.getSemanticReview(JSON.parse(process.env.LOCK_TEST_SEMANTIC));
      process.stdout.write(JSON.stringify(result)); await store.close();`;
    const reads = await Promise.all(Array.from({ length: 4 }, () => exec(process.execPath,
      ["--input-type=module", "-e", reader], { env, windowsHide: true })));
    for (const read of reads) assert.deepEqual(JSON.parse(read.stdout), semantic);
    assert.equal((await stat(guard)).ino, inode, "recovery keeps the same lock inode");
  });
}

test("guarded CAS locks a scope only once when several records share it", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "authority-same-scope-"));
  const store = await createStore({ file: path.join(root, "registry.db"), driver: "jsonl" });
  t.after(async () => { await store.close(); await rm(root, cleanup); });
  const first = await store.compareAndSetScopedAuthority("bdd", scope, digest("a"), null, { state: "first" });
  const second = await store.compareAndSetScopedAuthority("semantic", scope, digest("b"), null, { state: "second" });
  assert.equal(first.ok, true);
  assert.equal(second.ok, true);
  const result = await store.compareAndSetScopedAuthorityWithGuards({ guards: [
    { kind: "bdd", scope, key: digest("a"), expectedDigest: first.digest },
    { kind: "semantic", scope, key: digest("b"), expectedDigest: second.digest },
  ], kind: "bdd-review", scope, key: digest("c"), expectedDigest: null, value: { state: "recorded" } });
  assert.equal(result.ok, true, JSON.stringify(result));
});

test("opposed multi-scope guarded writes do not deadlock or transfer stale authority", { timeout: 15000 }, async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "authority-opposed-cas-"));
  const store = await createStore({ file: path.join(root, "registry.db"), driver: "jsonl" });
  t.after(async () => { await store.close(); await rm(root, cleanup); });
  const a = scope;
  const b = { ...scope, project: "team/other", repository: digest("f"), spec: "other" };
  const key = digest("a");
  const firstA = await store.compareAndSetScopedAuthority("bdd", a, key, null, { state: "a0" });
  const firstB = await store.compareAndSetScopedAuthority("bdd", b, key, null, { state: "b0" });
  assert.equal(firstA.ok, true); assert.equal(firstB.ok, true);
  const [toB, toA] = await Promise.all([
    store.compareAndSetScopedAuthorityWithGuards({ guards: [{ kind: "bdd", scope: a, key, expectedDigest: firstA.digest }],
      kind: "bdd", scope: b, key, expectedDigest: firstB.digest, value: { state: "b1" } }),
    store.compareAndSetScopedAuthorityWithGuards({ guards: [{ kind: "bdd", scope: b, key, expectedDigest: firstB.digest }],
      kind: "bdd", scope: a, key, expectedDigest: firstA.digest, value: { state: "a1" } }),
  ]);
  assert.equal([toA, toB].filter((result) => result.ok).length, 1);
  assert.equal([toA, toB].filter((result) => result.conflict).length, 1);
  const currentA = await store.getScopedAuthority("bdd", a, key);
  const currentB = await store.getScopedAuthority("bdd", b, key);
  assert.deepEqual([currentA.value.state, currentB.value.state], toB.ok ? ["a0", "b1"] : ["a1", "b0"]);
});

test("one scope keeps write order and recovers its queue after a failed write", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "authority-ordered-writes-"));
  const store = await createStore({ file: path.join(root, "registry.db"), driver: "jsonl" });
  t.after(async () => { await store.close(); await rm(root, cleanup); });
  const persist = store.persistAuthority.bind(store);
  let entered, release;
  const started = new Promise((resolve) => { entered = resolve; });
  const blocked = new Promise((resolve) => { release = resolve; });
  store.persistAuthority = async (filename, value) => {
    if (value.reviewer === semantic.reviewer) { entered(); await blocked; throw new Error("injected failed write"); }
    return persist(filename, value);
  };
  const failed = store.recordSemanticReview(semantic).then(() => null, (error) => error);
  await started;
  const second = { ...semantic, reviewer: digest("e") };
  const third = { ...semantic, reviewer: digest("f") };
  const succeeding = [store.recordSemanticReview(second), store.recordSemanticReview(third)];
  release();
  assert.match((await failed).message, /injected failed write/u);
  await Promise.all(succeeding);
  assert.deepEqual(await store.getSemanticReview(scope), third);
});

test("a locked preservation reservation is not omitted from a directory scan before its file exists", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "legacy-jsonl-new-lock-"));
  const store = await createStore({ file: path.join(root, "registry.db"), driver: "jsonl" });
  t.after(async () => { await store.close(); await rm(root, cleanup); });
  let entered, release;
  const acquired = new Promise((resolve) => { entered = resolve; });
  const blocked = new Promise((resolve) => { release = resolve; });
  const persist = store.persistAuthority.bind(store);
  store.persistAuthority = async (...args) => { entered(); await blocked; return persist(...args); };
  const writing = store.reservePreservedMigration(preservation);
  await acquired;
  const reading = store.getPreservedMigration(scope);
  const marker = Symbol("waiting");
  let written;
  try {
    assert.equal(await Promise.race([reading, new Promise((resolve) => setTimeout(() => resolve(marker), 150))]), marker);
  } finally { release(); written = await writing; }
  assert.equal(written.ok, true);
  const rows = await reading;
  assert.equal(rows.length, 1);
  assert.equal(rows[0].requestHash, preservation.requestHash);
});

test("preservation lists isolate live locks and corrupt records across projects", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "legacy-jsonl-scopes-"));
  const file = path.join(root, "registry.db");
  const first = await createStore({ file, driver: "jsonl" });
  const second = await createStore({ file, driver: "jsonl" });
  t.after(async () => { await first.close(); await second.close(); await rm(root, cleanup); });
  const scopeA = { project: "team/alpha", repository: digest("a"), spec: "alpha", topic: null };
  const scopeB = { project: "team/beta", repository: digest("b"), spec: "beta", topic: null };
  const scopeC = { ...scopeA, topic: "work" };
  const entryA = { ...preservation, ...scopeA, requestHash: digest("9") };
  const entryB = { ...preservation, ...scopeB, requestHash: digest("a") };
  const entryC = { ...preservation, ...scopeC, requestHash: digest("b") };
  assert.equal((await first.reservePreservedMigration(entryA)).ok, true);
  assert.equal((await second.reservePreservedMigration(entryB)).ok, true);
  assert.equal((await second.reservePreservedMigration(entryC)).ok, true);
  const storedB = await second.getPreservedMigration(scopeB, entryB.requestHash);
  const storedC = await second.getPreservedMigration(scopeC, entryC.requestHash);
  const fileA = first.authorityPath("preservation", scopeA, entryA.requestHash);
  const fileB = second.authorityPath("preservation", scopeB, entryB.requestHash);
  const originalB = await readFile(fileB);
  let entered, release;
  const acquired = new Promise((resolve) => { entered = resolve; });
  const blocked = new Promise((resolve) => { release = resolve; });
  const held = first.withAuthorityLock(fileA, async () => { entered(); await blocked; });
  await acquired;
  const reading = Promise.all([second.getPreservedMigration(scopeB), second.getPreservedMigration(scopeC)]);
  const marker = Symbol("blocked by other project");
  try {
    const result = await Promise.race([reading, new Promise((resolve) => setTimeout(() => resolve(marker), 1000))]);
    assert.notEqual(result, marker, "another scope's live lock must not delay this scope");
    assert.deepEqual(result, [[storedB], [storedC]]);
  } finally { release(); await held; await reading.catch(() => {}); }
  await writeFile(fileA, "{corrupt other project");
  assert.deepEqual(await second.getPreservedMigration(scopeB), [storedB]);
  assert.deepEqual(await second.getPreservedMigration(scopeC), [storedC]);
  assert.deepEqual(await second.getPreservedMigration(scopeB, entryB.requestHash), storedB);
  await assert.rejects(() => first.getPreservedMigration(scopeA));
  await assert.rejects(() => first.getPreservedMigration(scopeA, entryA.requestHash));
  assert.deepEqual(await readFile(fileB), originalB);
  let enteredNew, releaseNew;
  const acquiredNew = new Promise((resolve) => { enteredNew = resolve; });
  const blockedNew = new Promise((resolve) => { releaseNew = resolve; });
  const newFile = first.authorityPath("preservation", scopeA, digest("f"));
  const heldNew = first.withAuthorityLock(newFile, async () => { enteredNew(); await blockedNew; });
  await acquiredNew;
  try {
    assert.deepEqual(await second.getPreservedMigration(scopeB), [storedB]);
    assert.deepEqual(await second.getPreservedMigration(scopeC), [storedC]);
  } finally { releaseNew(); await heldNew; }
});

test("a locked project does not queue unrelated authority and snapshot writes", { timeout: 30000 }, async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "authority-write-scopes-"));
  const file = path.join(root, "registry.db");
  const store = await createStore({ file, driver: "jsonl" });
  t.after(async () => { await store.close(); await rm(root, cleanup); });
  const other = { ...preservation, project: "team/other", repository: digest("f"), spec: "other", requestHash: digest("e") };
  const release = await holdAuthorityLock(t, file, scope, preservation.requestHash);
  const waiting = store.reservePreservedMigration(preservation).then(
    (result) => ({ result }), (error) => ({ error }));
  const independent = Promise.all([
    store.reservePreservedMigration(other),
    store.putClaim({ specKey: "team/other/demo", holder: "alice" }),
  ]);
  const timeout = Symbol("unrelated writes waited for a foreign scope");
  let early, blocked;
  try {
    early = await Promise.race([independent, new Promise((resolve) => setTimeout(() => resolve(timeout), 1200))]);
    blocked = await waiting; // Keep the foreign process holding its lock through the complete retry window.
  } finally { await release(); }
  const finished = await independent;
  assert.equal(blocked.error?.code, "SEMANTIC_STORE_BUSY");
  assert.notEqual(early, timeout, "scope B and legacy snapshot must complete while scope A is still locked");
  assert.equal(finished[0].ok, true);
  assert.equal((await store.getPreservedMigration(other, other.requestHash)).state, "pending");
  assert.equal(JSON.parse(await readFile(`${file}.json`, "utf8")).claims[0].holder, "alice");
  assert.equal((await store.reservePreservedMigration(preservation)).ok, true, "scope A is writable after release");
});

test("released JSONL ledger remains readable and unpublished trial receipts are not removed", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "released-jsonl-compat-"));
  const file = path.join(root, "registry.db");
  const stateFile = `${file}.json`;
  const oldLedger = { specKey: "team/project/demo", version: "1.0.0", digest: "prior-digest", publishedAt: "2024-01-02T00:00:00.000Z" };
  const oldClaim = { specKey: "team/project/demo", holder: "alice" };
  const originalState = JSON.stringify({ claims: [oldClaim], ledger: [oldLedger], access_log: [], repo_bindings: [],
    repo_credentials: [], project_registrations: [], idp_bindings: [], idp_credentials: [] });
  await writeFile(stateFile, originalState);
  const legacyHash = createHash("sha256").update(JSON.stringify(["preservation", scope.project, scope.repository,
    scope.spec, scope.topic, preservation.requestHash])).digest("hex");
  const oldDirectory = `${stateFile}.authority`;
  await mkdir(oldDirectory, { recursive: true });
  const oldTrial = path.join(oldDirectory, `preservation-${legacyHash}.json`);
  const trialBytes = JSON.stringify({ ...preservation, state: "confirmed", createdAt: "2024-01-02T00:00:00.000Z", confirmedAt: "2024-01-02T00:00:01.000Z" });
  await writeFile(oldTrial, trialBytes);
  await writeFile(`${oldTrial}.lock`, "unknown trial holder");
  await writeFile(`${oldTrial}.lock.recovery`, "unknown recovery holder");
  let store = await createStore({ file, driver: "jsonl" });
  t.after(async () => { await store.close(); await rm(root, cleanup); });
  assert.deepEqual(store.getLedger(oldLedger.specKey), [oldLedger]);
  assert.deepEqual(store.getClaim(oldClaim.specKey), oldClaim);
  assert.equal(await store.getPreservedMigration(scope, preservation.requestHash), null);
  assert.equal((await store.reservePreservedMigration(preservation)).ok, true);
  assert.equal(await readFile(stateFile, "utf8"), originalState);
  assert.equal(await readFile(oldTrial, "utf8"), trialBytes);
  assert.equal(await readFile(`${oldTrial}.lock`, "utf8"), "unknown trial holder");
  assert.equal(await readFile(`${oldTrial}.lock.recovery`, "utf8"), "unknown recovery holder");
  await store.close();
  store = await createStore({ file, driver: "jsonl" });
  assert.deepEqual(store.getLedger(oldLedger.specKey), [oldLedger]);
  assert.deepEqual(store.getClaim(oldClaim.specKey), oldClaim);
  assert.equal((await store.getPreservedMigration(scope, preservation.requestHash)).state, "pending");
  assert.equal(await readFile(oldTrial, "utf8"), trialBytes);
});

test("opening corrupt or unreadable existing legacy JSONL state never replaces it", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "legacy-jsonl-corrupt-"));
  t.after(async () => { await rm(root, cleanup); });
  for (const [index, bytes] of ["{broken", "null", "[]"].entries()) {
    const file = path.join(root, `registry-${index}.db`);
    await writeFile(`${file}.json`, bytes);
    await assert.rejects(() => createStore({ file, driver: "jsonl" }));
    assert.equal(await readFile(`${file}.json`, "utf8"), bytes);
  }
  const inaccessible = path.join(root, "existing-directory.db");
  await mkdir(`${inaccessible}.json`);
  await assert.rejects(() => createStore({ file: inaccessible, driver: "jsonl" }));
  assert.equal((await stat(`${inaccessible}.json`)).isDirectory(), true);
  const fresh = await createStore({ file: path.join(root, "new.db"), driver: "jsonl" });
  await fresh.putClaim({ specKey: "new/spec", holder: "alice" });
  await fresh.close();
  assert.equal(JSON.parse(await readFile(path.join(root, "new.db.json"), "utf8")).claims[0].holder, "alice");
});

test("default driver rejects corrupt SQLite rather than creating an empty JSONL store", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "legacy-bad-sqlite-"));
  const file = path.join(root, "registry.db");
  t.after(async () => { await rm(root, cleanup); });
  const original = "this is a damaged sqlite file";
  await writeFile(file, original);
  await assert.rejects(() => createStore({ file }));
  assert.equal(await readFile(file, "utf8"), original);
  await assert.rejects(() => stat(`${file}.json`), { code: "ENOENT" });
});

test("default driver reopens a JSONL-only legacy store instead of creating SQLite", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "legacy-jsonl-default-"));
  const file = path.join(root, "registry.db");
  t.after(async () => { await rm(root, cleanup); });
  const original = JSON.stringify({ claims: [{ specKey: "legacy/spec", holder: "alice" }], ledger: [] });
  await writeFile(`${file}.json`, original);
  const store = await createStore({ file });
  try {
    assert.equal(store.driver, "jsonl");
    assert.equal(store.getClaim("legacy/spec").holder, "alice");
  } finally { await store.close(); }
  assert.equal(await readFile(`${file}.json`, "utf8"), original);
  await assert.rejects(() => stat(file), { code: "ENOENT" });
});

test("default driver refuses two existing stores without choosing or combining them", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "legacy-two-drivers-"));
  const file = path.join(root, "registry.db");
  t.after(async () => { await rm(root, cleanup); });
  const sqlite = await createStore({ file, driver: "sqlite" });
  await sqlite.putClaim({ specKey: "sqlite/spec", holder: "bob", expiresAtMs: Date.now() + 60000 });
  await sqlite.close();
  const sqliteBytes = await readFile(file);
  const jsonBytes = JSON.stringify({ claims: [{ specKey: "jsonl/spec", holder: "alice" }], ledger: [] });
  await writeFile(`${file}.json`, jsonBytes);
  await assert.rejects(() => createStore({ file }), { code: "STORE_DRIVER_AMBIGUOUS" });
  assert.deepEqual(await readFile(file), sqliteBytes);
  assert.equal(await readFile(`${file}.json`, "utf8"), jsonBytes);
  for (const [driver, key, holder] of [["sqlite", "sqlite/spec", "bob"], ["jsonl", "jsonl/spec", "alice"]]) {
    const store = await createStore({ file, driver });
    try { assert.equal(store.getClaim(key).holder, holder); } finally { await store.close(); }
  }
});

test("default driver reports a locked existing SQLite instead of falling back to JSONL", { timeout: 20000 }, async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "legacy-locked-sqlite-"));
  const file = path.join(root, "registry.db");
  const sqlite = await createStore({ file, driver: "sqlite" });
  await sqlite.putClaim({ specKey: "locked/spec", holder: "alice", expiresAtMs: Date.now() + 60000 });
  await sqlite.close();
  const program = `import { DatabaseSync } from "node:sqlite";
    const db = new DatabaseSync(process.env.LOCK_SQLITE);
    db.exec("BEGIN EXCLUSIVE"); process.stdout.write("locked\\n");
    await new Promise(resolve => process.stdin.once("data", resolve));
    db.exec("ROLLBACK"); db.close(); process.stdin.destroy();`;
  const child = spawn(process.execPath, ["--experimental-sqlite", "--input-type=module", "-e", program], {
    env: { ...process.env, LOCK_SQLITE: file }, stdio: ["pipe", "pipe", "pipe"], windowsHide: true,
  });
  const exited = once(child, "exit");
  t.after(async () => { if (child.exitCode === null && child.signalCode === null) child.kill(); await exited; await rm(root, cleanup); });
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  assert.equal((await lines.next()).value, "locked");
  try {
    await assert.rejects(() => createStore({ file }), (error) => /locked/u.test(error.message));
    await assert.rejects(() => stat(`${file}.json`), { code: "ENOENT" });
  } finally { child.stdin.end("release\n"); await exited; }
  const reopened = await createStore({ file });
  try { assert.equal(reopened.getClaim("locked/spec").holder, "alice"); } finally { await reopened.close(); }
});

test("a missing node:sqlite selects JSONL only for a new or JSONL-only store", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "legacy-no-sqlite-"));
  t.after(async () => { await rm(root, cleanup); });
  const loader = path.join(root, "reject-sqlite.mjs");
  await writeFile(loader, `export async function resolve(specifier, context, nextResolve) {
    if (specifier === "node:sqlite") throw Object.assign(new Error("No such built-in module: node:sqlite"), {code:"ERR_UNKNOWN_BUILTIN_MODULE"});
    return nextResolve(specifier, context);
  }`);
  const program = `import assert from "node:assert/strict";
    import { readFile, stat, writeFile } from "node:fs/promises";
    import path from "node:path";
    import { createStore } from ${JSON.stringify(ledgerUrl)};
    const root = process.env.LOCK_TEST_ROOT;
    const fresh = path.join(root, "fresh.db");
    const store = await createStore({file:fresh});
    assert.equal(store.driver,"jsonl"); await store.putClaim({specKey:"fresh",holder:"alice"}); await store.close();
    assert.equal(JSON.parse(await readFile(fresh+".json","utf8")).claims[0].holder,"alice");
    await assert.rejects(() => stat(fresh), {code:"ENOENT"});
    const reopened = await createStore({file:fresh}); assert.equal(reopened.getClaim("fresh").holder,"alice"); await reopened.close();
    const sqlite = path.join(root,"existing.db"); await writeFile(sqlite,"existing sqlite bytes");
    await assert.rejects(() => createStore({file:sqlite}), {code:"ERR_UNKNOWN_BUILTIN_MODULE"});
    assert.equal(await readFile(sqlite,"utf8"),"existing sqlite bytes");
    await assert.rejects(() => stat(sqlite+".json"), {code:"ENOENT"});`;
  await exec(process.execPath, ["--experimental-loader", pathToFileURL(loader).href, "--input-type=module", "-e", program], {
    env: { ...process.env, LOCK_TEST_ROOT: root }, windowsHide: true,
  });
});
