// Classify evidence from Node's test runner, rather than arbitrary exceptions.
import path from "node:path";

export function assessGateVerdict({ results, expectedCount, missingSelectors, sourceUnchanged, infrastructure, workerFailures }) {
  const fullRun = expectedCount > 0 && results.length === expectedCount && new Set(results.map((r) => r.id)).size === expectedCount;
  const incomplete = !fullRun || workerFailures.length > 0 || infrastructure.some((issue) => issue.stage !== "cleanup") ||
    missingSelectors.length > 0 || !sourceUnchanged || results.some((r) => r.status === "INFRASTRUCTURE");
  return { passed: !incomplete && results.every((r) => r.status === "KILLED"), incomplete };
}

function samePath(a, b) {
  if (typeof a !== "string" || typeof b !== "string") return false;
  const normalize = (p) => process.platform === "win32" ? path.resolve(p).toLowerCase() : path.resolve(p);
  return normalize(a) === normalize(b);
}

export function assessTestRun(run, { names, testFile, mutant = false, decidingName = null, marker = null }) {
  if (run.error || run.timedOut || run.signal || run.parseError || !Array.isArray(run.events)) {
    return { status: "INFRASTRUCTURE", reason: run.error ?? run.parseError ?? (run.timedOut ? "timeout" : `signal ${run.signal}`) };
  }
  if (![0, 1].includes(run.exitCode)) return { status: "INFRASTRUCTURE", reason: `test runner exit ${run.exitCode}` };
  const events = run.events;
  if (events.some((e) => e.type !== "test" || !samePath(e.file, testFile) || e.skip || e.todo || !["test:pass", "test:fail"].includes(e.event))) {
    return { status: "INFRASTRUCTURE", reason: "non-leaf, skipped, todo, foreign or malformed test result" };
  }
  const expected = [...names].sort();
  const actual = events.map((e) => e.name).sort();
  if (expected.length === 0 || expected.length !== actual.length || expected.some((name, i) => name !== actual[i])) {
    return { status: "INFRASTRUCTURE", reason: `expected leaves ${expected.join(", ")}; executed ${actual.join(", ")}` };
  }
  const failures = events.filter((e) => e.event === "test:fail");
  if ((run.exitCode === 0) !== (failures.length === 0)) return { status: "INFRASTRUCTURE", reason: "exit status contradicts test results" };
  if (!mutant) return failures.length === 0 ? { status: "PASS", leaves: actual } : { status: "INFRASTRUCTURE", reason: "baseline failed" };
  if (!failures.length) return { status: "SURVIVED", leaves: actual };
  const firstFrame = (failure) => failure.stack?.split("\n").find((line) => line.trim().startsWith("at "));
  if (failures.some((f) => f.failureType !== "testCodeFailure" || f.code !== "ERR_ASSERTION" || !firstFrame(f)?.includes(path.basename(testFile)))) {
    return { status: "INFRASTRUCTURE", reason: "failure was not an assertion in the selected test file" };
  }
  if (failures.some((f) => !Array.isArray(f.wrappedErrors) || f.wrappedErrors.length > 0)) {
    return { status: "INFRASTRUCTURE", reason: "assertion wrapped an error or reporter did not preserve wrapped errors" };
  }
  const deciding = failures.find((e) => e.name === decidingName);
  if (!deciding) return { status: "SURVIVED", reason: "expected leaf passed; a different assertion failed" };
  if (typeof deciding.message !== "string" || !deciding.message.includes(marker)) {
    return { status: "INFRASTRUCTURE", reason: "assertion does not match the expected deciding assertion" };
  }
  return { status: "KILLED", leaf: deciding.name, assertion: deciding.message, code: deciding.code, location: firstFrame(deciding), leaves: actual };
}

// A worker may fail before it has a directory or after a result is recorded.
// Always drain every worker before the caller can remove the shared scratch or
// write its final receipt. Each individual worker cleans only its own copy.
export async function runWorkerPool({ items, workers, scratch, createScratch, execute, cleanup, onResult, onCleanupError }) {
  const results = [];
  let cursor = 0;
  async function worker() {
    while (cursor < items.length) {
      const item = items[cursor++];
      let folder = null;
      let result = { id: item.id, group: item.group, status: "INFRASTRUCTURE" };
      try {
        folder = path.resolve(await createScratch(path.join(scratch, "worker-")));
        result = await execute(item, folder, result);
      } catch (error) {
        result = { ...result, status: "INFRASTRUCTURE", reason: error.message };
      } finally {
        if (folder !== null) {
          try { await cleanup(folder); }
          catch (error) { onCleanupError(error, folder); }
        }
      }
      results.push(result);
      onResult(result);
    }
  }
  const settled = await Promise.allSettled(Array.from({ length: workers }, () => worker()));
  const workerFailures = settled.filter((entry) => entry.status === "rejected").map((entry) => entry.reason);
  return { results, workerFailures };
}

async function within(promise, milliseconds) {
  let timer;
  try {
    return await Promise.race([
      promise,
      new Promise((resolve) => { timer = setTimeout(() => resolve(null), milliseconds); }),
    ]);
  } finally { clearTimeout(timer); }
}

// A failed tree kill cannot establish that descendants are gone, even if the
// exact child PID subsequently exits. Preserve its worker in that case.
export async function terminateProcessTree({ child, closed, killTree, killExact, graceMs = 2000 }) {
  let tree;
  try { tree = await within(Promise.resolve().then(() => killTree(child.pid)), graceMs); }
  catch (error) { tree = { ok: false, reason: error.message }; }
  if (!tree) tree = { ok: false, reason: "tree termination timed out" };
  let fallback = false;
  if (!tree.ok) {
    fallback = true;
    try { killExact(child); } catch { /* failure is reported below */ }
  }
  let closeResult = await within(closed, graceMs);
  if (!closeResult && !fallback) {
    fallback = true;
    try { killExact(child); } catch { /* failure is reported below */ }
    closeResult = await within(closed, graceMs);
  }
  return { closed: closeResult !== null, closeResult, cleanupSafe: tree.ok === true && closeResult !== null,
    fallback, reason: tree.reason ?? (closeResult === null ? "child did not exit within termination deadline" : null) };
}

export async function cleanupWorkerIfSafe(folder, safe, cleanup, onPreserved) {
  if (!safe) { onPreserved(folder); return false; }
  await cleanup(folder);
  return true;
}
