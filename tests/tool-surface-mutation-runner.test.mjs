import assert from "node:assert/strict";
import { test } from "node:test";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { mkdtemp, rm, writeFile, access, readdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { assessTestRun, runWorkerPool, terminateProcessTree, cleanupWorkerIfSafe } from "../scripts/tool-surface-mutation-core.mjs";

const testFile = path.resolve("tests", "example.test.mjs");
const opts = { names: ["expected leaf"], testFile, mutant: true, decidingName: "expected leaf", marker: "deciding assertion" };
const leaf = (overrides = {}) => ({ event: "test:fail", type: "test", name: "expected leaf", file: testFile,
  failureType: "testCodeFailure", code: "ERR_ASSERTION", message: "deciding assertion", stack: `at ${testFile}:1`, wrappedErrors: [], ...overrides });
const run = (event, overrides = {}) => ({ exitCode: 1, events: [event], ...overrides });

test("only the expected deciding assertion is a kill", () => {
  assert.equal(assessTestRun(run(leaf()), opts).status, "KILLED");
  for (const event of [leaf({ code: "ERR_MODULE_NOT_FOUND" }), leaf({ failureType: "testTimeoutFailure" }),
    leaf({ message: "some other assertion" }), leaf({ stack: "at product.js:1" }), leaf({ wrappedErrors: [{ code: "MODULE_NOT_FOUND" }] }),
    leaf({ stack: `Error\n  at product.js:1\n  at ${testFile}:1` }), leaf({ name: "different leaf" })]) {
    assert.equal(assessTestRun(run(event), opts).status, "INFRASTRUCTURE");
  }
});

test("timeouts, empty selectors, crashes and skipped tests are not kills", () => {
  for (const result of [run(leaf(), { timedOut: true }), run(leaf(), { signal: "SIGKILL" }),
    run(leaf(), { exitCode: 2 }), run(leaf(), { events: [] }), run(leaf({ skip: "skipped" })),
    run(leaf(), { parseError: "invalid reporter output" })]) {
    assert.equal(assessTestRun(result, opts).status, "INFRASTRUCTURE");
  }
});

test("the baseline must pass and a passing mutant survives", () => {
  const passing = { ...leaf(), event: "test:pass", code: undefined, failureType: undefined };
  assert.equal(assessTestRun(run(passing, { exitCode: 0 }), { ...opts, mutant: false }).status, "PASS");
  assert.equal(assessTestRun(run(leaf()), { ...opts, mutant: false }).status, "INFRASTRUCTURE");
  assert.equal(assessTestRun(run(passing, { exitCode: 0 }), opts).status, "SURVIVED");
});

test("real Node reporter distinguishes assertions, import errors and syntax errors", async (t) => {
  const root = path.resolve(await mkdtemp(path.join(tmpdir(), "omp-mut-runner-")));
  t.after(async () => {
    if (path.dirname(root) !== path.resolve(tmpdir()) || !path.basename(root).startsWith("omp-mut-runner-")) throw new Error("unsafe test scratch");
    await rm(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
  });
  const fixture = path.join(root, "fixture.test.mjs");
  const reporter = new URL("../scripts/tool-surface-test-reporter.mjs", import.meta.url).href;
  const assess = async (source, mutant = true) => {
    await writeFile(fixture, source);
    const env = { ...process.env };
    delete env.NODE_TEST_CONTEXT;
    const child = spawnSync(process.execPath, ["--test", `--test-reporter=${reporter}`, fixture], { encoding: "utf8", timeout: 10000, windowsHide: true, env });
    let events;
    try { events = child.stdout.split(/\r?\n/u).filter(Boolean).map((line) => JSON.parse(line)); }
    catch { events = null; }
    return { ...assessTestRun({ exitCode: child.status, signal: child.signal, error: child.error?.message, events },
      { names: ["expected leaf"], testFile: fixture, mutant, decidingName: "expected leaf", marker: "deciding assertion" }),
    diagnostic: child.stderr };
  };
  const assertion = "import { test } from 'node:test'; import assert from 'node:assert/strict'; test('expected leaf', () => assert.equal(1, 2, 'deciding assertion'));";
  const expected = await assess(assertion);
  assert.equal(expected.status, "KILLED", JSON.stringify(expected));
  assert.equal((await assess("import 'omp-nonexistent-test-package';")).status, "INFRASTRUCTURE");
  assert.equal((await assess("import { ;")).status, "INFRASTRUCTURE");
  const domainFixture = (value) => `import { test } from 'node:test'; import assert from 'node:assert/strict';
    test('expected leaf', () => { let message = ''; try { throw new Error('Invariants failed: ' + ${JSON.stringify(value)}); }
      catch (error) { if (error.constructor !== Error || error.code !== undefined || !error.message.startsWith('Invariants failed:')) throw error; message = error.message; }
      assert.match(message, /expected domain/, 'deciding assertion'); });`;
  assert.equal((await assess(domainFixture("expected domain"), false)).status, "PASS");
  assert.equal((await assess(domainFixture("wrong domain"))).status, "KILLED");
});

test("worker allocation failure drains delayed workers before shared cleanup", async (t) => {
  const scratch = path.resolve(await mkdtemp(path.join(tmpdir(), "omp-mut-pool-")));
  let release;
  let started;
  let failed;
  const hold = new Promise((resolve) => { release = resolve; });
  const heldStarted = new Promise((resolve) => { started = resolve; });
  const failureReported = new Promise((resolve) => { failed = resolve; });
  let allocation = 0;
  let settled = false;
  let heldFolder;
  const pool = runWorkerPool({
    items: [{ id: "allocation-fails" }, { id: "held" }, { id: "other-a" }, { id: "other-b" }], workers: 4, scratch,
    createScratch: async (prefix) => {
      if (++allocation === 1) throw Object.assign(new Error("controlled EACCES"), { code: "EACCES" });
      return mkdtemp(prefix);
    },
    execute: async (item, folder, result) => {
      if (item.id === "held") { heldFolder = folder; started(); await hold; await access(folder); }
      return { ...result, status: "SURVIVED" };
    },
    cleanup: async (folder) => {
      const relative = path.relative(scratch, path.resolve(folder));
      assert.ok(relative && !relative.startsWith("..") && !path.isAbsolute(relative));
      await rm(folder, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
    },
    onCleanupError: (error) => { throw error; },
    onResult: (result) => { if (result.id === "allocation-fails") failed(result); },
  }).then((result) => { settled = true; return result; });
  t.after(async () => {
    release();
    await pool;
    if (path.dirname(scratch) !== path.resolve(tmpdir()) || !path.basename(scratch).startsWith("omp-mut-pool-")) throw new Error("unsafe test scratch");
    await rm(scratch, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
  });
  await Promise.all([heldStarted, failureReported]);
  assert.equal(settled, false, "the pool must not return while the other worker is active");
  await access(heldFolder);
  await access(scratch);
  release();
  const outcome = await pool;
  assert.deepEqual(outcome.workerFailures, []);
  assert.equal(outcome.results.length, 4);
  assert.equal(outcome.results.find((r) => r.id === "allocation-fails").status, "INFRASTRUCTURE");
  assert.match(outcome.results.find((r) => r.id === "allocation-fails").reason, /EACCES/);
  assert.equal(outcome.results.filter((r) => r.status === "KILLED").length, 0);
  assert.deepEqual(await readdir(scratch), [], "only owned worker directories were cleaned before the shared root");
});

test("unexpected worker rejection still drains other workers", async (t) => {
  const scratch = path.resolve(await mkdtemp(path.join(tmpdir(), "omp-mut-drain-")));
  let release;
  let started;
  const hold = new Promise((resolve) => { release = resolve; });
  const heldStarted = new Promise((resolve) => { started = resolve; });
  let settled = false;
  const pool = runWorkerPool({ items: [{ id: "reject" }, { id: "held" }], workers: 2, scratch, createScratch: mkdtemp,
    execute: async (item, folder, result) => { if (item.id === "held") { started(); await hold; await access(folder); } return { ...result, status: "SURVIVED" }; },
    cleanup: async (folder) => {
      const relative = path.relative(scratch, path.resolve(folder));
      assert.ok(relative && !relative.startsWith("..") && !path.isAbsolute(relative));
      await rm(folder, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
    },
    onCleanupError: (error) => { throw error; },
    onResult: (result) => { if (result.id === "reject") throw new Error("controlled worker rejection"); },
  }).then((result) => { settled = true; return result; });
  t.after(async () => {
    release();
    await pool;
    if (path.dirname(scratch) !== path.resolve(tmpdir()) || !path.basename(scratch).startsWith("omp-mut-drain-")) throw new Error("unsafe test scratch");
    await rm(scratch, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
  });
  await heldStarted;
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(settled, false, "other workers must finish before the caller resumes");
  release();
  const outcome = await pool;
  assert.equal(outcome.workerFailures.length, 1);
  assert.match(outcome.workerFailures[0].message, /controlled worker rejection/);
  assert.deepEqual(await readdir(scratch), []);
});

test("failed tree kill uses exact PID fallback and preserves a live worker", async (t) => {
  const root = path.resolve(await mkdtemp(path.join(tmpdir(), "omp-mut-live-")));
  const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { cwd: root, stdio: "ignore", windowsHide: true });
  const closed = new Promise((resolve) => child.once("close", (exitCode, signal) => resolve({ exitCode, signal })));
  t.after(async () => {
    if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
    let timer;
    const result = await Promise.race([closed, new Promise((resolve) => { timer = setTimeout(() => resolve(null), 3000); })]);
    clearTimeout(timer);
    if (!result) throw new Error("test child still alive; preserving worker directory");
    if (path.dirname(root) !== path.resolve(tmpdir()) || !path.basename(root).startsWith("omp-mut-live-")) throw new Error("unsafe test scratch");
    await rm(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
  });
  await new Promise((resolve, reject) => { child.once("spawn", resolve); child.once("error", reject); });
  let fallback = 0;
  const started = Date.now();
  const outcome = await terminateProcessTree({ child, closed, killTree: async () => ({ ok: false, reason: "taskkill exit 1" }),
    killExact: () => { fallback += 1; return false; }, graceMs: 100 });
  assert.equal(fallback, 1, "failure of taskkill must trigger the exact child PID fallback");
  assert.equal(outcome.closed, false);
  assert.equal(outcome.cleanupSafe, false);
  assert.ok(Date.now() - started < 2000, "unconfirmed termination must not hang the gate");
  assert.doesNotThrow(() => process.kill(child.pid, 0));
  let removed = false;
  let preserved = false;
  await cleanupWorkerIfSafe(root, outcome.cleanupSafe, async () => { removed = true; }, () => { preserved = true; });
  assert.equal(removed, false);
  assert.equal(preserved, true);
  await access(root);
  const recovered = await terminateProcessTree({ child, closed, killTree: async () => ({ ok: false, reason: "taskkill exit 1" }),
    killExact: (target) => target.kill("SIGKILL"), graceMs: 2000 });
  assert.equal(recovered.fallback, true);
  assert.equal(recovered.closed, true);
  assert.equal(recovered.cleanupSafe, false, "unconfirmed descendants still require preservation");
});
