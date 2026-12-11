#!/usr/bin/env node
// A source mutation gate. Each mutant gets a fresh independent project copy.
// See docs/validation/mutation-gate.md for the evidence and calibration rules.
import { createHash, randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import { cp, lstat, mkdir, mkdtemp, open, readFile, readdir, rename, rm, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { MUTANTS, TEST_FILE, LEGACY_FILE } from "./tool-surface-mutation-catalog.mjs";
import { assessGateVerdict, assessTestRun, runWorkerPool, terminateProcessTree, cleanupWorkerIfSafe } from "./tool-surface-mutation-core.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const REPORTER = "scripts/tool-surface-test-reporter.mjs";
const RUNNER_TEST = "tests/tool-surface-mutation-runner.test.mjs";
const REGRESSION_TEST = "tests/tool-surface-mutation-regressions.test.mjs";
const SAFETY_TEST = "tests/tool-surface-mutation-safety.test.mjs";
const SELECTORS = path.join(ROOT, "docs/validation/mutation-selector-catalog.json");
const RECEIPT = path.join(ROOT, "docs/validation/mutation-gate-receipt.json");
const LOCK = path.join(ROOT, "docs/validation/mutation-gate.lock");
const COPY_PARTS = ["src", "package.json", "scripts/measure-mcp-tool-blast.mjs", REPORTER,
  "scripts/check-tool-surface-mutations.mjs", "scripts/tool-surface-mutation-catalog.mjs",
  "scripts/tool-surface-mutation-core.mjs", RUNNER_TEST, REGRESSION_TEST, SAFETY_TEST, TEST_FILE, LEGACY_FILE];
const WORKERS = 4;
const TIMEOUT_MS = 30000;
const REMOVE_OPTIONS = { recursive: true, force: true, maxRetries: 20, retryDelay: 250 };
const sha256 = (data) => createHash("sha256").update(data).digest("hex");
const fingerprintMutant = (m) => sha256(JSON.stringify([m.file, m.original, m.replacement, m.test, m.group]));
const exactPattern = (s) => `^${s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`;

export async function fileManifest(root, parts) {
  const result = [];
  async function visit(relative) {
    const absolute = path.join(root, relative);
    const stat = await lstat(absolute);
    if (stat.isSymbolicLink()) throw new Error(`refusing symbolic link in snapshot: ${relative}`);
    if (stat.isDirectory()) {
      result.push([relative.replaceAll("\\", "/"), null, stat.mode & 0o777]);
      for (const name of (await readdir(absolute)).sort()) await visit(path.join(relative, name));
    } else if (stat.isFile()) result.push([relative.replaceAll("\\", "/"), sha256(await readFile(absolute)), stat.mode & 0o777]);
    else throw new Error(`unsupported snapshot item: ${relative}`);
  }
  for (const part of parts) await visit(part);
  return result.sort((a, b) => a[0].localeCompare(b[0]));
}

export function insideOwned(parent, target) {
  const base = path.resolve(parent);
  const absolute = path.resolve(target);
  const relative = path.relative(base, absolute);
  return !!relative && !relative.startsWith("..") && !path.isAbsolute(relative);
}

export async function cleanupOwned(scratch, target, infrastructure) {
  const base = path.resolve(scratch);
  const absolute = path.resolve(target);
  const isRoot = absolute === base && path.dirname(base) === path.resolve(tmpdir()) && path.basename(base).startsWith("omp-surface-mutation-");
  if (!isRoot && !insideOwned(base, absolute)) {
    infrastructure.push({ stage: "cleanup", path: absolute, error: "refusing path outside task-owned scratch" });
    return;
  }
  try {
    const stat = await lstat(absolute).catch((error) => error.code === "ENOENT" ? null : Promise.reject(error));
    if (stat?.isSymbolicLink()) throw new Error("refusing to recursively remove a symbolic link");
    if (stat) await rm(absolute, REMOVE_OPTIONS);
  } catch (error) {
    // Cleanup is never mutation evidence and does not turn an otherwise green
    // gate red; report it separately after the required retries.
    infrastructure.push({ stage: "cleanup", path: absolute, error: error.message });
  }
}

export async function atomicJson(target, value) {
  await mkdir(path.dirname(target), { recursive: true });
  const temporary = `${target}.${process.pid}.${randomUUID()}.tmp`;
  try {
    await writeFile(temporary, JSON.stringify(value, null, 2) + "\n", { encoding: "utf8", flag: "wx" });
    await rename(temporary, target);
  } catch (error) {
    await unlink(temporary).catch(() => {});
    throw error;
  }
}

async function readCatalog() {
  try {
    const catalog = JSON.parse(await readFile(SELECTORS, "utf8"));
    if (catalog.schema !== "omp-mutation-selectors@1" || !Array.isArray(catalog.entries)) throw new Error("invalid selector catalog");
    if (new Set(catalog.entries.map((e) => e.id)).size !== catalog.entries.length) throw new Error("duplicate selector IDs");
    return catalog;
  } catch (error) {
    if (error.code === "ENOENT") return { schema: "omp-mutation-selectors@1", entries: [] };
    throw error;
  }
}

async function validateInventory() {
  const inventory = JSON.parse(await readFile(path.join(ROOT, LEGACY_FILE), "utf8"));
  const groups = Object.entries(inventory.groups ?? {});
  const ids = groups.flatMap(([, value]) => value);
  if (inventory.legacyReceiptCount !== 173 || ids.length !== 173 || new Set(ids).size !== 173 || groups.length !== 19) {
    throw new Error("legacy inventory is incomplete or has duplicate IDs");
  }
  const mutantIds = new Set();
  const names = new Set();
  for (const m of MUTANTS) {
    if (mutantIds.has(m.id) || names.has(m.test)) throw new Error(`duplicate mutant ID or selector: ${m.id}`);
    mutantIds.add(m.id); names.add(m.test);
    if (!inventory.groups[String(m.group)]?.length) throw new Error(`mutant ${m.id} does not cover a legacy group`);
  }
  for (let i = 1; i <= 19; i += 1) {
    if (!inventory.groups[String(i)]?.length || !MUTANTS.some((m) => m.group === i)) throw new Error(`legacy group ${i} has no real mutation`);
  }
  // Historical cases map to the contract-test loop for their group. Metadata
  // and target-resolution groups use different tests for different cases.
  return groups.flatMap(([group, cases]) => cases.map((id) => {
    let candidates = MUTANTS.filter((m) => m.group === Number(group));
    if (Number(group) === 15) candidates = candidates.filter((m) => m.id === (id.startsWith("missing-oneof-") ? "branch-metadata" : "discriminator-metadata"));
    if (Number(group) === 19) candidates = candidates.filter((m) => m.id === (id.startsWith("omit-") ? "internal-targets" : id.startsWith("unconditional-") ? "missing-spec-root" : "future-spec-path"));
    return { id, group: Number(group), selectors: candidates.map((m) => m.test), mutants: candidates.map((m) => m.id) };
  }));
}

async function checkAnchors(root) {
  const files = new Map();
  for (const m of MUTANTS) {
    if (!files.has(m.file)) files.set(m.file, await readFile(path.join(root, m.file), "utf8"));
    const content = files.get(m.file);
    const occurrences = content.split(m.original).length - 1;
    if (occurrences !== 1 || m.original === m.replacement) throw new Error(`anchor ${m.id}: expected one occurrence, got ${occurrences}`);
  }
}

async function copyParts(source, dest) {
  await mkdir(dest, { recursive: true });
  for (const part of COPY_PARTS) {
    const target = path.join(dest, part);
    await mkdir(path.dirname(target), { recursive: true });
    await cp(path.join(source, part), target, { recursive: true, force: false, errorOnExist: true });
  }
}

function killTree(pid) {
  if (!pid) return Promise.resolve({ ok: false, reason: "child has no PID" });
  if (process.platform === "win32") {
    return new Promise((resolve) => {
      const killer = spawn("taskkill.exe", ["/PID", String(pid), "/T", "/F"], { windowsHide: true, stdio: "ignore" });
      let finished = false;
      const finish = (outcome) => { if (!finished) { finished = true; clearTimeout(timer); resolve(outcome); } };
      const timer = setTimeout(() => {
        killer.kill("SIGKILL");
        killer.unref();
        finish({ ok: false, reason: "taskkill timed out" });
      }, 2000);
      killer.on("error", (error) => finish({ ok: false, reason: `taskkill: ${error.message}` }));
      killer.on("close", (code) => finish({ ok: code === 0, reason: code === 0 ? null : `taskkill exit ${code}` }));
    });
  } else {
    try { process.kill(-pid, "SIGKILL"); return Promise.resolve({ ok: true }); }
    catch (error) { return Promise.resolve({ ok: false, reason: `process group: ${error.message}` }); }
  }
}

export async function runTests(cwd, selector = null, testFile = TEST_FILE, { timeoutMs = TIMEOUT_MS } = {}) {
    const args = ["--test", `--test-reporter=./${REPORTER}`];
    if (selector) args.push(`--test-name-pattern=${exactPattern(selector)}`);
    args.push(testFile);
    const env = { ...process.env };
    delete env.NODE_TEST_CONTEXT;
    const child = spawn(process.execPath, args, { cwd, env, windowsHide: true, detached: process.platform !== "win32", stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "", stderr = "", error = null, stopReason = null, stop;
    const aborted = new Promise((resolve) => { stop = (reason) => { if (!stopReason) { stopReason = reason; resolve({ aborted: true }); } }; });
    const closed = new Promise((resolve) => child.on("close", (exitCode, signal) => resolve({ exitCode, signal })));
    child.on("error", (e) => { error = e.message; });
    child.stdout?.on("data", (chunk) => { if (stdout.length <= 2_000_000) stdout += String(chunk).slice(0, 2_000_001 - stdout.length); if (stdout.length > 2_000_000) stop("test output exceeded limit"); });
    child.stderr?.on("data", (chunk) => { if (stderr.length <= 2_000_000) stderr += String(chunk).slice(0, 2_000_001 - stderr.length); if (stderr.length > 2_000_000) stop("test output exceeded limit"); });
    const timer = setTimeout(() => stop("timeout"), timeoutMs);
    const first = await Promise.race([closed, aborted]);
    clearTimeout(timer);
    let result = first, termination = null;
    if (first.aborted) {
      termination = await terminateProcessTree({ child, closed, killTree, killExact: (processChild) => processChild.kill("SIGKILL") });
      result = termination.closeResult ?? { exitCode: null, signal: null };
      if (!termination.closed) { child.stdout?.destroy(); child.stderr?.destroy(); child.unref(); }
    }
    let events = [], parseError = null;
    try { events = stdout.split(/\r?\n/u).filter(Boolean).map((line) => JSON.parse(line)); }
    catch { parseError = "invalid structured test-runner output"; }
    return { ...result, error: error ?? (stopReason && stopReason !== "timeout" ? stopReason : null), timedOut: stopReason === "timeout",
      parseError, events, stderr, preserveWorker: !!termination && !termination.cleanupSafe, terminationReason: termination?.reason };
}

function verdict(run, names, worker, mutant = null) {
  return assessTestRun(run, {
    names, testFile: path.join(worker, TEST_FILE), mutant: !!mutant,
    decidingName: mutant?.test, marker: mutant?.test,
  });
}

export function statusOf(m, catalog, testHash, targetHash) {
  const entry = catalog.entries.find((e) => e.id === m.id);
  if (!entry) return "MISSING";
  if (entry.testHash !== testHash || entry.targetHash !== targetHash || entry.mutantHash !== fingerprintMutant(m) || entry.referenceTestHash !== testHash || entry.referenceTargetHash !== targetHash || entry.referenceMutantHash !== fingerprintMutant(m) || entry.test !== m.test || entry.file !== TEST_FILE || entry.code !== "ERR_ASSERTION" || entry.baseline !== "PASS" || JSON.stringify(entry.baselineLeaves) !== JSON.stringify([m.test]) || entry.fullReference !== "MATCHED" || entry.referenceProtocol !== "same-leaf-assertion-location@1" || typeof entry.assertionLocation !== "string" || entry.assertionLocation.trim() === "") return "STALE";
  return "CURRENT";
}

async function acquireLock() {
  const token = `${process.pid}-${randomUUID()}`;
  const handle = await open(LOCK, "wx");
  await handle.writeFile(token);
  return async () => {
    await handle.close();
    if (await readFile(LOCK, "utf8").catch(() => null) === token) await unlink(LOCK);
  };
}

function options(args) {
  const calibrate = args.includes("--calibrate");
  const stale = args.includes("--calibrate-stale");
  const anchorCheck = args.includes("--check-anchors");
  const filterArgs = args.filter((arg) => arg.startsWith("--ids="));
  if (Number(calibrate) + Number(stale) + Number(anchorCheck) > 1 || filterArgs.length > 1 || args.some((arg) => !["--calibrate", "--calibrate-stale", "--check-anchors"].includes(arg) && !arg.startsWith("--ids="))) throw new Error("use --check-anchors, --calibrate [--ids=a,b], or --calibrate-stale [--ids=a,b]");
  if (filterArgs.length && !calibrate && !stale) throw new Error("--ids is only valid during calibration");
  const filter = filterArgs.length ? filterArgs[0].slice(6).split(",").filter(Boolean) : null;
  if (filter && (!filter.length || new Set(filter).size !== filter.length || filter.some((id) => !MUTANTS.some((m) => m.id === id)))) throw new Error("unknown or duplicate mutant IDs");
  return { calibrate, stale, anchorCheck, filter };
}

async function main() {
  const opts = options(process.argv.slice(2));
  if (opts.anchorCheck) {
    const mapping = await validateInventory();
    await checkAnchors(ROOT);
    console.log(`OK: ${MUTANTS.length} unique anchors, ${mapping.length} legacy cases in 19 groups`);
    return;
  }
  const releaseLock = await acquireLock();
  const infrastructure = [];
  const preservedFolders = new Set();
  let preserveScratch = false;
  let scratch = null;
  let writeQueue = Promise.resolve();
  async function finishScratch() {
    if (!scratch) return;
    if (preserveScratch) infrastructure.push({ stage: "cleanup", path: scratch, error: "scratch preserved because a subprocess tree could still be alive" });
    else await cleanupOwned(scratch, scratch, infrastructure);
    scratch = null;
  }
  async function ownedRun(cwd, owner, selector = null, testFile = TEST_FILE) {
    const run = await runTests(cwd, selector, testFile);
    if (run.preserveWorker) {
      preserveScratch = true;
      preservedFolders.add(owner);
      infrastructure.push({ stage: "process", path: owner, error: run.terminationReason ?? "subprocess tree termination was not confirmed" });
    }
    return run;
  }
  try {
    const mapping = await validateInventory();
    await checkAnchors(ROOT);
    const catalog = await readCatalog();
    const testHash = sha256(await readFile(path.join(ROOT, TEST_FILE)));
    const initialTargetHashes = new Map(await Promise.all([...new Set(MUTANTS.map((m) => m.file))].map(async (file) => [file, sha256(await readFile(path.join(ROOT, file)))])));
    const currentStatus = (m) => statusOf(m, catalog, testHash, initialTargetHashes.get(m.file));
    let selected = MUTANTS.filter((m) => !opts.filter || opts.filter.includes(m.id));
    if (opts.stale) selected = selected.filter((m) => currentStatus(m) !== "CURRENT");
    if (!opts.calibrate && !opts.stale) {
      const stale = MUTANTS.filter((m) => currentStatus(m) !== "CURRENT");
      if (stale.length) throw new Error(`selector catalog incomplete or stale: ${stale.map((m) => `${m.id}:${currentStatus(m)}`).join(", ")}; calibrate first`);
    }
    if ((opts.calibrate || opts.stale) && !catalog.entries.length && selected.length > 3) throw new Error("initial calibration requires --ids with 1–3 mutants");
    if (!selected.length) throw new Error("no selected stale mutants; run the full gate for a verdict");
    scratch = await mkdtemp(path.join(tmpdir(), "omp-surface-mutation-"));
    const snapshot = path.join(scratch, "snapshot");
    const before = await fileManifest(ROOT, COPY_PARTS);
    await copyParts(ROOT, snapshot);
    const snapshotManifest = await fileManifest(snapshot, COPY_PARTS);
    if (JSON.stringify(before) !== JSON.stringify(snapshotManifest) || JSON.stringify(before) !== JSON.stringify(await fileManifest(ROOT, COPY_PARTS))) throw new Error("source changed while snapshot was being copied");
    const snapshotHashes = new Map(snapshotManifest);
    if (snapshotHashes.get(TEST_FILE) !== testHash || [...initialTargetHashes].some(([file, hash]) => snapshotHashes.get(file) !== hash)) throw new Error("source changed before the snapshot was captured");
    const selfTest = assessTestRun(await ownedRun(snapshot, snapshot, null, RUNNER_TEST), {
      names: ["only the expected deciding assertion is a kill", "timeouts, empty selectors, crashes and skipped tests are not kills",
        "the baseline must pass and a passing mutant survives", "real Node reporter distinguishes assertions, import errors and syntax errors",
        "worker allocation failure drains delayed workers before shared cleanup", "unexpected worker rejection still drains other workers",
        "failed tree kill uses exact PID fallback and preserves a live worker"],
      testFile: path.join(snapshot, RUNNER_TEST),
    });
    if (selfTest.status !== "PASS") throw new Error(`mutation runner self-test: ${selfTest.reason ?? selfTest.status}`);
    const regressionTest = assessTestRun(await ownedRun(snapshot, snapshot, null, REGRESSION_TEST), {
      names: ["synchronous module loading failure wrapped by assert.throws", "ESM module loading failure wrapped by assert.rejects"],
      testFile: path.join(snapshot, REGRESSION_TEST),
    });
    if (regressionTest.status !== "PASS") throw new Error(`mutation reporter regression: ${regressionTest.reason ?? regressionTest.status}`);
    const safetyTest = assessTestRun(await ownedRun(snapshot, snapshot, null, SAFETY_TEST), {
      names: ["cleanup refuses paths outside the owned scratch", "cleanup preserves a link and the directory it points to",
        "snapshot manifest refuses links instead of following them", "atomic JSON replacement preserves the destination on failure",
        "selector proof becomes stale when any required evidence changes", "gate verdict fails closed on incomplete or unsafe runs"],
      testFile: path.join(snapshot, SAFETY_TEST),
    });
    if (safetyTest.status !== "PASS") throw new Error(`mutation safety self-test: ${safetyTest.reason ?? safetyTest.status}`);
    if (JSON.stringify(snapshotManifest) !== JSON.stringify(await fileManifest(snapshot, COPY_PARTS))) throw new Error("runner self-test modified the snapshot");
    const snapshotHash = sha256(JSON.stringify(snapshotManifest));
    const allNames = MUTANTS.map((m) => m.test);
    const workerPaths = new Set();
    const save = (entry) => {
      writeQueue = writeQueue.then(async () => {
        const index = catalog.entries.findIndex((e) => e.id === entry.id);
        if (index >= 0) catalog.entries[index] = { ...entry, previousProofs: [...(catalog.entries[index].previousProofs ?? []), { ...catalog.entries[index], previousProofs: undefined }] };
        else catalog.entries.push(entry);
        await atomicJson(SELECTORS, catalog);
      });
      return writeQueue;
    };
    const { results, workerFailures } = await runWorkerPool({
      items: selected,
      workers: WORKERS,
      scratch,
      createScratch: mkdtemp,
      cleanup: (folder) => cleanupWorkerIfSafe(folder, !preservedFolders.has(folder),
        (target) => cleanupOwned(scratch, target, infrastructure),
        (target) => infrastructure.push({ stage: "cleanup", path: target, error: "worker preserved because its subprocess tree may still be alive" })),
      onCleanupError: (error, folder) => infrastructure.push({ stage: "cleanup", path: folder, error: error.message }),
      onResult: (result) => console.log(`${result.id}: ${result.status}${result.reason ? ` (${result.reason})` : ""}`),
      execute: async (m, workerScratch, result) => {
          const workerRoot = path.resolve(workerScratch, "project");
          const workerKey = process.platform === "win32" ? workerRoot.toLowerCase() : workerRoot;
          if (!path.isAbsolute(workerRoot) || !insideOwned(scratch, workerRoot) || workerPaths.has(workerKey)) {
            throw new Error("worker path is not unique, absolute and inside the owned scratch");
          }
          workerPaths.add(workerKey);
          await cp(snapshot, workerRoot, { recursive: true, force: false, errorOnExist: true });
          if (JSON.stringify(snapshotManifest) !== JSON.stringify(await fileManifest(workerRoot, COPY_PARTS))) throw new Error("worker copy is not pristine");
          const baseline = verdict(await ownedRun(workerRoot, workerScratch, m.test), [m.test], workerRoot);
          if (baseline.status !== "PASS") throw new Error(`focused baseline: ${baseline.reason ?? baseline.status}`);
          const mustReference = opts.calibrate || opts.stale;
          if (mustReference) {
            const fullBaseline = verdict(await ownedRun(workerRoot, workerScratch), allNames, workerRoot);
            if (fullBaseline.status !== "PASS") throw new Error(`full baseline: ${fullBaseline.reason ?? fullBaseline.status}`);
          }
          if (JSON.stringify(snapshotManifest) !== JSON.stringify(await fileManifest(workerRoot, COPY_PARTS))) throw new Error("baseline modified the pristine worker");
          const target = path.join(workerRoot, m.file);
          const original = await readFile(target, "utf8");
          if (original.split(m.original).length !== 2) throw new Error("worker mutation anchor is not unique");
          await writeFile(target, original.replace(m.original, m.replacement), "utf8");
          const focused = verdict(await ownedRun(workerRoot, workerScratch, m.test), [m.test], workerRoot, m);
          result = { ...result, status: focused.status, reason: focused.reason, leaf: focused.leaf, assertion: focused.assertion };
          if (focused.status === "KILLED" && mustReference) {
            const reference = verdict(await ownedRun(workerRoot, workerScratch), allNames, workerRoot, m);
            if (reference.status !== "KILLED" || reference.leaf !== focused.leaf || reference.assertion !== focused.assertion || reference.location !== focused.location) throw new Error(`full-suite reference differs: ${reference.status} ${reference.reason ?? ""}`);
          }
          const expectedAfter = snapshotManifest.map(([file, hash, mode]) => [file, file === m.file ? sha256(original.replace(m.original, m.replacement)) : hash, mode]);
          if (JSON.stringify(expectedAfter) !== JSON.stringify(await fileManifest(workerRoot, COPY_PARTS))) throw new Error("test modified the worker copy beyond the intended mutation");
          if (focused.status === "KILLED" && (opts.calibrate || opts.stale)) {
            await save({ id: m.id, group: m.group, file: TEST_FILE, test: m.test, testHash,
              target: m.file, targetHash: initialTargetHashes.get(m.file), mutantHash: fingerprintMutant(m), snapshotHash,
              baseline: "PASS", baselineLeaves: baseline.leaves, code: focused.code, assertion: focused.assertion, assertionLocation: focused.location,
              fullReference: "MATCHED", referenceProtocol: "same-leaf-assertion-location@1", referenceAt: new Date().toISOString(),
              referenceTestHash: testHash, referenceTargetHash: initialTargetHashes.get(m.file), referenceMutantHash: fingerprintMutant(m),
              provedAt: new Date().toISOString() });
          }
          return result;
      },
    });
    for (const error of workerFailures) infrastructure.push({ stage: "worker", error: error?.message ?? String(error) });
    await writeQueue;
    const sourceUnchanged = JSON.stringify(snapshotManifest) === JSON.stringify(await fileManifest(ROOT, COPY_PARTS));
    if (!sourceUnchanged) infrastructure.push({ stage: "snapshot", error: "source or tests changed during the gate; the verdict is incomplete" });
    const missing = MUTANTS.filter((m) => currentStatus(m) !== "CURRENT").map((m) => `${m.id}:${currentStatus(m)}`);
    await finishScratch();
    const { passed, incomplete } = assessGateVerdict({ results, expectedCount: MUTANTS.length, missingSelectors: missing,
      sourceUnchanged, infrastructure, workerFailures });
    const report = { schema: "omp-spec-kit-mutation-gate@2", timestamp: new Date().toISOString(),
      runtime: { node: process.version, platform: process.platform, arch: process.arch },
      workers: WORKERS, independentWorkerCopies: workerPaths.size, selfTest: "PASS", snapshotHash, legacyCases: mapping.length, legacyGroups: 19, mapping,
      totalMutants: MUTANTS.length, executed: results.length, killed: results.filter((r) => r.status === "KILLED").length,
      passed, incomplete, missingSelectors: missing, results,
      infrastructure };
    await atomicJson(RECEIPT, report);
    console.log(`Mutation gate: ${report.killed}/${report.totalMutants} killed; ${missing.length} missing/stale selectors; ${passed ? "PASS" : "INCOMPLETE/FAIL"}`);
    for (const issue of infrastructure) console.error(`Infrastructure (${issue.stage}): ${issue.error}`);
    if (!passed) process.exitCode = 1;
  } catch (error) {
    // A previous successful receipt must never look like the result of this
    // failed run. Keep selector proofs intact and record this failure as such.
    await finishScratch();
    await atomicJson(RECEIPT, { schema: "omp-spec-kit-mutation-gate@2", timestamp: new Date().toISOString(),
      passed: false, incomplete: true, error: error.message, infrastructure }).catch((writeError) => {
      console.error(`Infrastructure (receipt): ${writeError.message}`);
    });
    for (const issue of infrastructure) console.error(`Infrastructure (${issue.stage}): ${issue.error}`);
    throw error;
  } finally {
    await finishScratch();
    await releaseLock().catch((error) => { console.error(`Infrastructure (lock cleanup): ${error.message}`); });
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => { console.error(`Mutation gate failed closed: ${error.message}`); process.exitCode = 1; });
}
