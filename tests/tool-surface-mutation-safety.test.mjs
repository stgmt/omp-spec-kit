import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { lstat, mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { atomicJson, cleanupOwned, fileManifest, statusOf } from "../scripts/check-tool-surface-mutations.mjs";
import { MUTANTS, TEST_FILE } from "../scripts/tool-surface-mutation-catalog.mjs";
import { assessGateVerdict } from "../scripts/tool-surface-mutation-core.mjs";

async function fixture(t) {
  const root = await mkdtemp(path.join(tmpdir(), "omp-mutation-safety-test-"));
  const relative = path.relative(tmpdir(), root);
  assert.ok(relative && !relative.startsWith("..") && !path.isAbsolute(relative));
  t.after(() => rm(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 }));
  const scratch = path.join(root, "scratch");
  const victim = path.join(root, "victim");
  await Promise.all([mkdir(scratch), mkdir(victim)]);
  await writeFile(path.join(victim, "keep.txt"), "preserve me");
  return { root, scratch, victim };
}

test("cleanup refuses paths outside the owned scratch", async (t) => {
  const { scratch, victim } = await fixture(t);
  const infrastructure = [];
  await cleanupOwned(scratch, path.join(scratch, "..", "victim"), infrastructure);
  const preserved = await readFile(path.join(victim, "keep.txt"), "utf8")
    .catch((error) => error.code === "ENOENT" ? null : Promise.reject(error));
  assert.equal(preserved, "preserve me", "cleanup refuses paths outside the owned scratch");
  assert.equal(infrastructure[0]?.stage, "cleanup");
  assert.match(infrastructure[0]?.error ?? "", /outside task-owned scratch/u);
});

test("cleanup preserves a link and the directory it points to", async (t) => {
  const { scratch, victim } = await fixture(t);
  const link = path.join(scratch, "link");
  await symlink(victim, link, process.platform === "win32" ? "junction" : "dir");
  const infrastructure = [];
  await cleanupOwned(scratch, link, infrastructure);
  const linkPreserved = await lstat(link).then((entry) => entry.isSymbolicLink(), (error) => {
    if (error.code === "ENOENT") return false;
    throw error;
  });
  assert.equal(linkPreserved, true, "cleanup preserves a link and the directory it points to");
  assert.equal(await readFile(path.join(victim, "keep.txt"), "utf8"), "preserve me");
  assert.match(infrastructure[0]?.error ?? "", /symbolic link/u);
});

test("snapshot manifest refuses links instead of following them", async (t) => {
  const { scratch, victim } = await fixture(t);
  await symlink(victim, path.join(scratch, "link"), process.platform === "win32" ? "junction" : "dir");
  let errorMessage = null;
  try { await fileManifest(scratch, ["link"]); }
  catch (error) { errorMessage = error.message; }
  assert.equal(errorMessage?.includes("refusing symbolic link in snapshot"), true,
    "snapshot manifest refuses links instead of following them");
  assert.equal(await readFile(path.join(victim, "keep.txt"), "utf8"), "preserve me");
});

test("atomic JSON replacement preserves the destination on failure", async (t) => {
  const { root } = await fixture(t);
  const target = path.join(root, "catalog.json");
  await atomicJson(target, { version: 1 });
  await atomicJson(target, { version: 2 });
  assert.deepEqual(JSON.parse(await readFile(target, "utf8")), { version: 2 });
  const directory = path.join(root, "directory");
  await mkdir(directory);
  await assert.rejects(atomicJson(directory, { version: 3 }));
  assert.equal((await lstat(directory)).isDirectory(), true);
  assert.equal((await readdir(root)).some((name) => name.startsWith("directory.") && name.endsWith(".tmp")), false);
});

test("selector proof becomes stale when any required evidence changes", () => {
  const mutant = MUTANTS[0];
  const fingerprint = createHash("sha256").update(JSON.stringify([
    mutant.file, mutant.original, mutant.replacement, mutant.test, mutant.group,
  ])).digest("hex");
  const record = {
    id: mutant.id, testHash: "test-hash", targetHash: "target-hash", mutantHash: fingerprint,
    referenceTestHash: "test-hash", referenceTargetHash: "target-hash", referenceMutantHash: fingerprint,
    test: mutant.test, file: TEST_FILE, code: "ERR_ASSERTION", baseline: "PASS",
    baselineLeaves: [mutant.test], fullReference: "MATCHED",
    referenceProtocol: "same-leaf-assertion-location@1", assertionLocation: "at test:1:1",
  };
  const evaluate = (entry) => statusOf(mutant, { entries: entry ? [entry] : [] }, "test-hash", "target-hash");
  assert.equal(evaluate(record), "CURRENT", "selector proof becomes stale when any required evidence changes");
  assert.equal(evaluate(null), "MISSING");
  for (const [field, invalid] of Object.entries({
    testHash: "changed", targetHash: "changed", mutantHash: "changed", test: "other",
    file: "other", code: "OTHER", baseline: "FAIL", baselineLeaves: [],
    fullReference: "UNPROVEN", referenceProtocol: "other", assertionLocation: "",
    referenceTestHash: "old", referenceTargetHash: "old", referenceMutantHash: "old",
  })) {
    assert.equal(evaluate({ ...record, [field]: invalid }), "STALE",
      `selector proof becomes stale when any required evidence changes: ${field}`);
  }
});

test("gate verdict fails closed on incomplete or unsafe runs", () => {
  const results = Array.from({ length: 25 }, (_, id) => ({ id: String(id), status: "KILLED" }));
  const input = { results, expectedCount: 25, missingSelectors: [], sourceUnchanged: true, infrastructure: [], workerFailures: [] };
  assert.deepEqual(assessGateVerdict(input), { passed: true, incomplete: false });
  assert.deepEqual(assessGateVerdict({ ...input, infrastructure: [{ stage: "cleanup", error: "retry exhausted" }] }),
    { passed: true, incomplete: false });
  for (const change of [
    { sourceUnchanged: false },
    { infrastructure: [{ stage: "process", error: "worker may still be alive" }] },
    { workerFailures: [new Error("worker failed")] },
    { results: results.slice(0, 24) },
    { results: [...results.slice(0, 24), results[0]] },
    { missingSelectors: ["missing"] },
    { results: results.map((r, i) => i === 0 ? { ...r, status: "INFRASTRUCTURE" } : r) },
  ]) {
    assert.deepEqual(assessGateVerdict({ ...input, ...change }), { passed: false, incomplete: true },
      "gate verdict fails closed on incomplete or unsafe runs");
  }
  assert.deepEqual(assessGateVerdict({ ...input, results: results.map((r, i) => i === 0 ? { ...r, status: "SURVIVED" } : r) }),
    { passed: false, incomplete: false });
});
