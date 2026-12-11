import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { cp, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { runTests } from "../scripts/check-tool-surface-mutations.mjs";
import { MUTANTS } from "../scripts/tool-surface-mutation-catalog.mjs";
import { assessTestRun } from "../scripts/tool-surface-mutation-core.mjs";

const root = path.resolve(import.meta.dirname, "..");
const reporter = "scripts/tool-surface-test-reporter.mjs";
async function scratch(t, cleanupState = { safe: true }) {
  const folder = await mkdtemp(path.join(tmpdir(), "omp-gate-integration-"));
  const relative = path.relative(tmpdir(), folder);
  assert.ok(relative && !relative.startsWith("..") && !path.isAbsolute(relative));
  t.after(() => {
    if (!cleanupState.safe) throw new Error(`child termination unconfirmed; preserving ${folder}`);
    return rm(folder, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
  });
  return folder;
}

async function gateFixture(t, cleanupState) {
  const folder = await scratch(t, cleanupState);
  const files = ["package.json", "scripts/check-tool-surface-mutations.mjs", "scripts/tool-surface-mutation-catalog.mjs",
    "scripts/tool-surface-mutation-core.mjs", reporter, "scripts/measure-mcp-tool-blast.mjs",
    "tests/tool-surface-mutation-contract.test.mjs", "tests/tool-surface-mutation-runner.test.mjs",
    "tests/tool-surface-mutation-regressions.test.mjs", "tests/tool-surface-mutation-safety.test.mjs",
    "docs/validation/mutation-legacy-case-inventory.json", "docs/validation/mutation-selector-catalog.json"];
  await cp(path.join(root, "src"), path.join(folder, "src"), { recursive: true });
  for (const file of files) await put(folder, file, await readFile(path.join(root, file)));
  const temp = path.join(folder, "owned-temp");
  await mkdir(temp);
  return { folder, temp, catalogPath: path.join(folder, "docs/validation/mutation-selector-catalog.json") };
}

function launchGate(folder, temp, args = []) {
  const env = { ...process.env, TMPDIR: temp, TMP: temp, TEMP: temp };
  delete env.NODE_TEST_CONTEXT;
  const child = spawn(process.execPath, ["scripts/check-tool-surface-mutations.mjs", ...args], {
    cwd: folder, env, windowsHide: true, detached: process.platform !== "win32", stdio: ["ignore", "pipe", "pipe"],
  });
  let stdout = "", stderr = "", settled = false;
  child.on("error", (error) => { stderr += error.message; });
  child.stdout.on("data", (part) => { stdout += part; });
  child.stderr.on("data", (part) => { stderr += part; });
  const closed = new Promise((resolve) => child.on("close", (status, signal) => {
    settled = true;
    resolve({ status, signal, stdout, stderr });
  }));
  return { child, closed, isSettled: () => settled };
}

async function awaitGate(gate, cleanupState) {
  let timer;
  const timeout = new Promise((resolve) => { timer = setTimeout(() => resolve(null), 60000); });
  let result = await Promise.race([gate.closed, timeout]);
  clearTimeout(timer);
  if (result !== null) return result;
  let stopped = false;
  try {
    if (process.platform === "win32") stopped = spawnSync("taskkill.exe", ["/PID", String(gate.child.pid), "/T", "/F"], { windowsHide: true }).status === 0;
    else { process.kill(-gate.child.pid, "SIGKILL"); stopped = true; }
  } catch { /* preserve the directory if termination is unconfirmed */ }
  if (!stopped) { cleanupState.safe = false; throw new Error("gate process tree termination failed"); }
  result = await Promise.race([gate.closed, new Promise((resolve) => setTimeout(() => resolve(null), 5000))]);
  if (result === null) { cleanupState.safe = false; throw new Error("gate child did not close"); }
  throw new Error("gate test exceeded its deadline");
}
async function put(folder, relative, contents) {
  const destination = path.join(folder, relative);
  await mkdir(path.dirname(destination), { recursive: true });
  await writeFile(destination, contents);
}

test("the source mutation inventory retains its complete coverage", () => {
  assert.equal(MUTANTS.length, 25, "the source mutation inventory retains its complete coverage");
  assert.equal(new Set(MUTANTS.map((m) => m.id)).size, 25);
  assert.equal(new Set(MUTANTS.map((m) => m.test)).size, 25);
  assert.deepEqual([...new Set(MUTANTS.map((m) => m.group))].sort((a, b) => a - b), Array.from({ length: 19 }, (_, i) => i + 1));
  assert.deepEqual([...new Set(MUTANTS.map((m) => m.file))].sort(), [
    "scripts/measure-mcp-tool-blast.mjs", "src/adapters/tool-contracts.js", "src/enforcement/resolve-targets.js",
    "src/kernel/query/service.js", "src/kernel/types.js",
  ].sort());
});

test("test runner stops and classifies a hanging child", async (t) => {
  const folder = await scratch(t);
  await put(folder, reporter, await readFile(path.join(root, reporter)));
  const file = "tests/hang.test.mjs";
  await put(folder, file, 'import { test } from "node:test"; setInterval(() => {}, 1000); test("hang", () => new Promise(() => {}));');
  const start = Date.now();
  const run = await runTests(folder, null, file, { timeoutMs: 1200 });
  assert.equal(run.timedOut, true);
  assert.equal(run.preserveWorker, false);
  assert.ok(Date.now() - start < 10000, "test runner stops and classifies a hanging child");
  assert.equal(assessTestRun(run, { names: ["hang"], testFile: path.join(folder, file) }).status, "INFRASTRUCTURE");
});

test("test runner bounds output and reaps a noisy child", async (t) => {
  const folder = await scratch(t);
  await put(folder, reporter, 'setInterval(() => {}, 1000); export default async function* (source) { for await (const event of source) { if (event.type === "test:pass") { yield "x".repeat(2100001); await new Promise(() => {}); } } }');
  const file = "tests/noisy.test.mjs";
  await put(folder, file, 'import { test } from "node:test"; test("noisy", () => {});');
  const run = await runTests(folder, null, file, { timeoutMs: 10000 });
  assert.equal(run.error, "test output exceeded limit", "test runner bounds output and reaps a noisy child");
  assert.equal(run.preserveWorker, false);
  assert.equal(assessTestRun(run, { names: ["noisy"], testFile: path.join(folder, file) }).status, "INFRASTRUCTURE");
});

test("a stale selector stops the gate before allocating workers", async (t) => {
  const folder = await scratch(t);
  const files = ["scripts/check-tool-surface-mutations.mjs", "scripts/tool-surface-mutation-catalog.mjs",
    "scripts/tool-surface-mutation-core.mjs", "scripts/measure-mcp-tool-blast.mjs", "tests/tool-surface-mutation-contract.test.mjs",
    "docs/validation/mutation-legacy-case-inventory.json", "docs/validation/mutation-selector-catalog.json"];
  await cp(path.join(root, "src"), path.join(folder, "src"), { recursive: true });
  for (const file of files) await put(folder, file, await readFile(path.join(root, file)));
  const catalogPath = path.join(folder, "docs/validation/mutation-selector-catalog.json");
  const catalog = JSON.parse(await readFile(catalogPath, "utf8"));
  catalog.entries[0].testHash = "stale-test-hash";
  await writeFile(catalogPath, JSON.stringify(catalog));
  const temp = path.join(folder, "owned-temp");
  await mkdir(temp);
  const env = { ...process.env, TMPDIR: temp, TMP: temp, TEMP: temp };
  delete env.NODE_TEST_CONTEXT;
  const result = spawnSync(process.execPath, ["scripts/check-tool-surface-mutations.mjs"], { cwd: folder, env, encoding: "utf8", timeout: 60000 });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /selector catalog incomplete or stale/u, "a stale selector stops the gate before allocating workers");
  const receipt = JSON.parse(await readFile(path.join(folder, "docs/validation/mutation-gate-receipt.json"), "utf8"));
  assert.equal(receipt.passed, false);
  assert.equal(receipt.incomplete, true);
  assert.deepEqual(await readdir(temp), []);
});

test("a source change during workers makes the gate incomplete", async (t) => {
  const cleanupState = { safe: true };
  const { folder, temp } = await gateFixture(t, cleanupState);
  const gate = launchGate(folder, temp);
  const completion = awaitGate(gate, cleanupState);
  let changed = false;
  try {
    const deadline = Date.now() + 30000;
    while (!gate.isSettled() && Date.now() < deadline) {
      const entries = await readdir(temp, { withFileTypes: true });
      const roots = entries.filter((entry) => entry.isDirectory() && entry.name.startsWith("omp-surface-mutation-"));
      for (const entry of roots) {
        const children = await readdir(path.join(temp, entry.name)).catch(() => []);
        if (children.some((name) => name.startsWith("worker-"))) {
          const file = path.join(folder, "src/service/index.js");
          await writeFile(file, `${await readFile(file, "utf8")}\n// Concurrent change for drift verification.\n`);
          changed = true;
          break;
        }
      }
      if (changed) break;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
  } finally {
    const result = await completion;
    assert.equal(changed, true, "a source change during workers makes the gate incomplete");
    assert.notEqual(result.status, 0, "a source change during workers makes the gate incomplete");
  }
  const receipt = JSON.parse(await readFile(path.join(folder, "docs/validation/mutation-gate-receipt.json"), "utf8"));
  assert.equal(receipt.passed, false, "a source change during workers makes the gate incomplete");
  assert.equal(receipt.incomplete, true);
  assert.ok(receipt.infrastructure.some((issue) => issue.stage === "snapshot"));
});

test("calibration saves a selector only after a matching full-suite reference", async (t) => {
  for (const mismatch of [false, true]) {
    const cleanupState = { safe: true };
    const { folder, temp, catalogPath } = await gateFixture(t, cleanupState);
    const contractPath = path.join(folder, "tests/tool-surface-mutation-contract.test.mjs");
    if (mismatch) {
      let text = await readFile(contractPath, "utf8");
      const first = 'test("contract-count", () => {';
      const second = 'test("duplicate-tool-name", () => {';
      assert.equal(text.split(first).length, 2);
      assert.equal(text.split(second).length, 2);
      const helper = 'function fixtureMutantActive() { return !assertContractInvariants.toString().includes("contracts.length !== 9"); }\n';
      text = text.replace(first, `${helper}${first}\n  if (!process.execArgv.some((arg) => arg.startsWith("--test-name-pattern")) && fixtureMutantActive()) return;`);
      text = text.replace(second, `${second}\n  if (!process.execArgv.some((arg) => arg.startsWith("--test-name-pattern")) && fixtureMutantActive()) assert.fail("different reference leaf");`);
      await writeFile(contractPath, text);
    }
    const before = JSON.parse(await readFile(catalogPath, "utf8"));
    const original = before.entries.find((entry) => entry.id === "contract-count");
    const result = await awaitGate(launchGate(folder, temp, ["--calibrate", "--ids=contract-count"]), cleanupState);
    const after = JSON.parse(await readFile(catalogPath, "utf8"));
    const entry = after.entries.find((item) => item.id === "contract-count");
    assert.equal(result.status, 1, "a filtered calibration has no full-gate verdict");
    if (mismatch) {
      assert.match(result.stdout, /full-suite reference differs/u, "calibration saves a selector only after a matching full-suite reference");
      assert.deepEqual(entry, original, "calibration saves a selector only after a matching full-suite reference");
    } else {
      assert.equal(entry.fullReference, "MATCHED");
      assert.equal(entry.referenceTestHash, entry.testHash);
      assert.equal(entry.referenceTargetHash, entry.targetHash);
      assert.equal(entry.referenceMutantHash, entry.mutantHash);
      assert.ok(entry.provedAt);
      assert.equal(entry.previousProofs.length, (original.previousProofs?.length ?? 0) + 1);
    }
  }
});
