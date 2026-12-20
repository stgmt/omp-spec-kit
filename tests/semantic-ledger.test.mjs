import assert from "node:assert/strict";
import { spawn, execFile } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { createInterface } from "node:readline";
import { promisify } from "node:util";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { createStore } from "../src/service/ledger.js";

for (const driver of ["sqlite", "jsonl"]) {
  test(`semantic review authority persists and rejects wrong scopes using ${driver}`, async (t) => {
    const base = await mkdtemp(path.join(tmpdir(), "omp-semantic-ledger-"));
    t.after(() => rm(base, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 }));
    const file = path.join(base, "registry.db");
    const entry = { project: "team/project", repository: "repository-hash", spec: "demo", topic: null,
      sectionSha256: "a".repeat(64), commit: "b".repeat(40), reviewer: "c".repeat(64) };
    const first = await createStore({ file, driver });
    assert.equal(await first.getSemanticReview(entry), null);
    await first.recordSemanticReview(entry);
    if (driver === "sqlite") {
      const independent = await createStore({ file, driver });
      assert.deepEqual(await independent.getSemanticReview(entry), entry);
      independent.close();
    }
    first.close();
    const reopened = await createStore({ file, driver });
    assert.deepEqual(await reopened.getSemanticReview(entry), entry);
    assert.equal(await reopened.getSemanticReview({ ...entry, topic: "other" }), null);
    assert.equal(await reopened.getSemanticReview({ ...entry, repository: "other" }), null);
    const rejected = { ...entry, sectionSha256: "d".repeat(64), reviewer: "e".repeat(64) };
    await reopened.recordSemanticReview(rejected);
    assert.deepEqual(await reopened.getSemanticReview(entry), rejected);
    await assert.rejects(async () => reopened.recordSemanticReview({ ...entry, reviewer: "forged" }));
    reopened.close();
  });
}

test("JSONL never exposes a review until persistence succeeds, even with a concurrent write", async (t) => {
  const base = await mkdtemp(path.join(tmpdir(), "omp-semantic-pending-"));
  t.after(() => rm(base, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 }));
  const store = await createStore({ file: path.join(base, "registry.db"), driver: "jsonl" });
  const entry = { project: "team/project", repository: "repository-hash", spec: "demo", topic: null,
    sectionSha256: "a".repeat(64), commit: "b".repeat(40), reviewer: "c".repeat(64) };
  let release, started;
  const blocked = new Promise((resolve) => { release = resolve; });
  const waiting = new Promise((resolve) => { started = resolve; });
  const actual = store.persistAuthority.bind(store);
  let calls = 0;
  store.persistAuthority = async (filename, state) => {
    if (calls++ === 0) { started(); await blocked; throw new Error("injected persistence failure"); }
    return actual(filename, state);
  };
  const first = store.recordSemanticReview(entry);
  await waiting;
  const firstRead = store.getSemanticReview(entry);
  const other = { ...entry, topic: "other", sectionSha256: "d".repeat(64) };
  const second = store.recordSemanticReview(other);
  await second;
  assert.deepEqual(await store.getSemanticReview(other), other);
  release();
  await assert.rejects(first, /injected/u);
  assert.equal(await firstRead, null);
  assert.equal(await store.getSemanticReview(entry), null);
  assert.deepEqual(await store.getSemanticReview(other), other);
  store.close();
  const reopened = await createStore({ file: path.join(base, "registry.db"), driver: "jsonl" });
  assert.equal(await reopened.getSemanticReview(entry), null);
  assert.deepEqual(await reopened.getSemanticReview(other), other);
  reopened.close();
});

test("independent JSONL processes observe revocation and serialize conflicting preservation reservations", async (t) => {
  const base = await mkdtemp(path.join(tmpdir(), "omp-semantic-processes-"));
  t.after(() => rm(base, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 }));
  const file = path.join(base, "registry.db");
  const moduleUrl = pathToFileURL(path.resolve("src/service/ledger.js")).href;
  const entry = { project: "team/project", repository: "a".repeat(64), spec: "demo", topic: null,
    sectionSha256: "b".repeat(64), commit: "c".repeat(40), reviewer: "d".repeat(64) };
  const readProgram = `import { createStore } from ${JSON.stringify(moduleUrl)}; import { createInterface } from "node:readline";
    const store=await createStore({file:process.env.LEDGER_TEST_FILE,driver:"jsonl"});
    const entry=JSON.parse(process.env.LEDGER_TEST_ENTRY);
    for await (const line of createInterface({input:process.stdin})) {
      if (line === "read") process.stdout.write((await store.getSemanticReview(entry))?.sectionSha256+"\\n");
      if (line === "exit") break;
    }`;
  const env = { ...process.env, LEDGER_TEST_FILE: file, LEDGER_TEST_ENTRY: JSON.stringify(entry) };
  const reader = spawn(process.execPath, ["--input-type=module", "-e", readProgram], { env, stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
  const exited = once(reader, "exit");
  t.after(() => { reader.kill(); });
  const lines = createInterface({ input: reader.stdout })[Symbol.asyncIterator]();
  const exec = promisify(execFile);
  const writeProgram = `import { createStore } from ${JSON.stringify(moduleUrl)};
    const store=await createStore({file:process.env.LEDGER_TEST_FILE,driver:"jsonl"});
    await store.recordSemanticReview(JSON.parse(process.env.LEDGER_TEST_ENTRY));`;
  await exec(process.execPath, ["--input-type=module", "-e", writeProgram], { env });
  reader.stdin.write("read\n");
  assert.equal((await lines.next()).value, entry.sectionSha256);
  const revoked = { ...entry, sectionSha256: "e".repeat(64) };
  await exec(process.execPath, ["--input-type=module", "-e", writeProgram], { env: { ...env, LEDGER_TEST_ENTRY: JSON.stringify(revoked) } });
  reader.stdin.write("read\n");
  assert.equal((await lines.next()).value, revoked.sectionSha256);
  reader.stdin.end("exit\n");
  await exited;

  const reservation = { project: entry.project, repository: entry.repository, spec: entry.spec, topic: null,
    requestHash: "1".repeat(64), sourceSnapshot: "2".repeat(64), mappingHash: "3".repeat(64),
    baseCommit: "4".repeat(40), targetCommit: "5".repeat(40), targetTree: "6".repeat(40),
    guideSetHash: "7".repeat(64), principal: "8".repeat(64) };
  const reserveProgram = `import { createStore } from ${JSON.stringify(moduleUrl)};
    const store=await createStore({file:process.env.LEDGER_TEST_FILE,driver:"jsonl"});
    const result=await store.reservePreservedMigration(JSON.parse(process.env.LEDGER_TEST_ENTRY));
    process.stdout.write(result.ok?"ok":result.code);`;
  const attempts = await Promise.all([reservation, { ...reservation, targetCommit: "9".repeat(40) }].map((value) =>
    exec(process.execPath, ["--input-type=module", "-e", reserveProgram], { env: { ...env, LEDGER_TEST_ENTRY: JSON.stringify(value) } })));
  assert.deepEqual(attempts.map((result) => result.stdout).sort(), ["PRESERVATION_REQUEST_CONFLICT", "ok"]);
});

test("JSONL recovers a lock held by a killed local process without removing a live holder", async (t) => {
  const base = await mkdtemp(path.join(tmpdir(), "omp-authority-crash-"));
  t.after(() => rm(base, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 }));
  const file = path.join(base, "registry.db");
  const moduleUrl = pathToFileURL(path.resolve("src/service/ledger.js")).href;
  const entry = { project: "team/project", repository: "a".repeat(64), spec: "demo", topic: null,
    sectionSha256: "b".repeat(64), commit: "c".repeat(40), reviewer: "d".repeat(64) };
  const program = `import { createStore } from ${JSON.stringify(moduleUrl)};
    const store=await createStore({file:process.env.LEDGER_TEST_FILE,driver:"jsonl"});
    store.persistAuthority=async()=>{process.stdout.write("locked\\n"); setInterval(()=>{},1000); await new Promise(()=>{});};
    await store.recordSemanticReview(JSON.parse(process.env.LEDGER_TEST_ENTRY));`;
  const holder = spawn(process.execPath, ["--input-type=module", "-e", program], {
    env: { ...process.env, LEDGER_TEST_FILE: file, LEDGER_TEST_ENTRY: JSON.stringify(entry) },
    stdio: ["ignore", "pipe", "pipe"], windowsHide: true,
  });
  t.after(() => { holder.kill(); });
  const exited = once(holder, "exit");
  const lines = createInterface({ input: holder.stdout })[Symbol.asyncIterator]();
  assert.equal((await lines.next()).value, "locked");
  const store = await createStore({ file, driver: "jsonl" });
  const lock = path.join(path.dirname(store.authorityPath("semantic", entry)), ".authority-guard");
  const before = await stat(lock);
  const read = store.getSemanticReview(entry);
  const waiting = Symbol("waiting");
  assert.equal(await Promise.race([read, new Promise((resolve) => setTimeout(() => resolve(waiting), 150))]), waiting);
  holder.kill("SIGKILL");
  await exited;
  assert.equal(await read, null);
  await store.recordSemanticReview(entry);
  assert.deepEqual(await store.getSemanticReview(entry), entry);
  assert.equal((await stat(lock)).ino, before.ino);
  store.close();
});
