import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { lstatSync, mkdtempSync, mkdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { readFile, readdir, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { commitDocuments, recoverInterruptedTransactions, sha256, withWriteLock } from "../../../src/authoring/transactions.js";

function fixture(t) {
  const parent = realpathSync(tmpdir());
  const root = mkdtempSync(path.join(parent, "omp-transactions-safety-"));
  const spec = "demo";
  const dir = path.join(root, ".specs", spec);
  mkdirSync(dir, { recursive: true });
  const target = path.join(dir, "README.md");
  writeFileSync(target, "original\n");
  t.after(() => {
    assert.ok(lstatSync(root).isDirectory() && !lstatSync(root).isSymbolicLink());
    const resolved = realpathSync(root);
    assert.equal(path.dirname(resolved), parent);
    assert.ok(path.basename(resolved).startsWith("omp-transactions-safety-"));
    rmSync(resolved, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
  });
  const original = Buffer.from("original\n");
  const change = { spec, document: "README.md", beforeBytes: original, beforeMissing: false, afterBytes: Buffer.from("approved\n") };
  return { root, dir, target, change };
}

test("a changed preimage is restored, not replaced, during a transaction", async (t) => {
  const f = fixture(t);
  await assert.rejects(withWriteLock(f.root, "preimage", () => commitDocuments(f.root, "preimage", [f.change], {
    faultInjector(point) { if (point === "before-swap") writeFileSync(f.target, "external edit\n"); },
  })));
  assert.equal(await readFile(f.target, "utf8"), "external edit\n");
});

for (const code of ["EPERM", "EXDEV"]) {
  test(`unsupported hard links (${code}) refuse before moving the original`, async (t) => {
    const f = fixture(t);
    await assert.rejects(withWriteLock(f.root, `link-${code}`, () => commitDocuments(f.root, `link-${code}`, [f.change], {
      linkFile: async () => { throw Object.assign(new Error("fixture link refused"), { code }); },
    })), { code: "UNAVAILABLE", retryable: true });
    assert.equal(await readFile(f.target, "utf8"), "original\n");
  });
}

test("a new target during swap is never overwritten by rollback or later recovery", async (t) => {
  const f = fixture(t);
  await assert.rejects(withWriteLock(f.root, "collision", () => commitDocuments(f.root, "collision", [f.change], {
    faultInjector(point) { if (point === "during-swap") writeFileSync(f.target, "external new file\n"); },
  })), { code: "ROLLBACK_FAILED" });
  assert.equal(await readFile(f.target, "utf8"), "external new file\n");
  await assert.rejects(recoverInterruptedTransactions(f.root, null, null), { code: "RECOVERY_REQUIRED" });
  assert.equal(await readFile(f.target, "utf8"), "external new file\n");
  const stage = path.join(f.root, ".specs", ".omp-spec-kit-staging");
  assert.ok((await readdir(stage)).length > 0, "the ambiguous journal must remain available");
});

test("unknown data inside a journal is retained instead of being recursively removed", async (t) => {
  const f = fixture(t);
  const stage = path.join(f.root, ".specs", ".omp-spec-kit-staging", sha256("extra-journal").slice(0, 32));
  const unknown = path.join(stage, "private-data.txt");
  await assert.rejects(withWriteLock(f.root, "extra-journal", () => commitDocuments(f.root, "extra-journal", [f.change], {
    faultInjector(point) { if (point === "before-swap") writeFileSync(unknown, "keep this journal data\n"); },
  })), { code: "ROLLBACK_FAILED" });
  assert.equal(await readFile(unknown, "utf8"), "keep this journal data\n");
  assert.equal(await readFile(f.target, "utf8"), "original\n");
});

test("archive preserves an ignored file inserted during the swap", async (t) => {
  const f = fixture(t);
  const extra = path.join(f.dir, "private.ignored");
  const archive = { ...f.change, afterBytes: Buffer.alloc(0), deleteAfter: true,
    destination: ".specs/archive/demo/README.md", preview: { beforeSha256: sha256(f.change.beforeBytes) } };
  await withWriteLock(f.root, "archive", () => commitDocuments(f.root, "archive", [archive], {
    faultInjector(point) { if (point === "before-swap") writeFileSync(extra, "private data\n"); },
  }));
  assert.equal(await readFile(extra, "utf8"), "private data\n");
  assert.equal(await readFile(path.join(f.root, archive.destination), "utf8"), "original\n");
});

test("archive refuses a linked destination parent without touching external data", async (t) => {
  const f = fixture(t);
  const outside = path.join(f.root, "outside");
  mkdirSync(outside);
  const archiveRoot = path.join(f.root, ".specs", "archive");
  mkdirSync(archiveRoot);
  try { await symlink(outside, path.join(archiveRoot, "demo"), process.platform === "win32" ? "junction" : "dir"); }
  catch (error) { if (["EPERM", "EACCES"].includes(error?.code)) return t.skip("creating a test symlink is not permitted"); throw error; }
  writeFileSync(path.join(outside, "README.md"), "outside data\n");
  const archive = { ...f.change, afterBytes: Buffer.alloc(0), deleteAfter: true,
    destination: ".specs/archive/demo/README.md", preview: { beforeSha256: sha256(f.change.beforeBytes) } };
  await assert.rejects(withWriteLock(f.root, "linked", () => commitDocuments(f.root, "linked", [archive])));
  assert.equal(await readFile(path.join(outside, "README.md"), "utf8"), "outside data\n");
  assert.equal(await readFile(f.target, "utf8"), "original\n");
});

for (const point of ["during-swap", "after-install", "journal-before-rename:installing"]) {
  test(`a killed process at ${point} recovers the recorded preimage`, async (t) => {
    const f = fixture(t);
    const moduleUrl = pathToFileURL(path.resolve("src/authoring/transactions.js")).href;
    const script = `import {commitDocuments,withWriteLock} from ${JSON.stringify(moduleUrl)}; const root=process.argv[1]; const change={spec:'demo',document:'README.md',beforeBytes:Buffer.from('original\\n'),beforeMissing:false,afterBytes:Buffer.from('approved\\n')}; await withWriteLock(root,'crash',()=>commitDocuments(root,'crash',[change],{faultInjector(p){if(p===${JSON.stringify(point)}) process.exit(37)}}));`;
    const child = spawnSync(process.execPath, ["--input-type=module", "-e", script, f.root], { cwd: process.cwd(), windowsHide: true, encoding: "utf8" });
    assert.equal(child.status, 37, child.stderr);
    await withWriteLock(f.root, "recovery", async () => {});
    assert.equal(await readFile(f.target, "utf8"), "original\n");
  });
}

for (const point of ["during-swap", "after-install"]) {
  test(`a killed archive process at ${point} restores the original and retains unrelated files`, async (t) => {
    const f = fixture(t);
    const extra = path.join(f.dir, "private.ignored");
    writeFileSync(extra, "private data\n");
    const moduleUrl = pathToFileURL(path.resolve("src/authoring/transactions.js")).href;
    const script = `import {commitDocuments,withWriteLock} from ${JSON.stringify(moduleUrl)}; const root=process.argv[1]; const change={spec:'demo',document:'README.md',beforeBytes:Buffer.from('original\\n'),beforeMissing:false,afterBytes:Buffer.alloc(0),deleteAfter:true,destination:'.specs/archive/demo/README.md'}; await withWriteLock(root,'archive-crash',()=>commitDocuments(root,'archive-crash',[change],{faultInjector(p){if(p===${JSON.stringify(point)}) process.exit(37)}}));`;
    const child = spawnSync(process.execPath, ["--input-type=module", "-e", script, f.root], { cwd: process.cwd(), windowsHide: true, encoding: "utf8" });
    assert.equal(child.status, 37, child.stderr);
    await withWriteLock(f.root, "archive-recovery", async () => {});
    assert.equal(await readFile(f.target, "utf8"), "original\n");
    assert.equal(await readFile(extra, "utf8"), "private data\n");
  });
}

test("a new file after a crash prevents recovery from overwriting it", async (t) => {
  const f = fixture(t);
  const moduleUrl = pathToFileURL(path.resolve("src/authoring/transactions.js")).href;
  const script = `import {commitDocuments,withWriteLock} from ${JSON.stringify(moduleUrl)}; const root=process.argv[1]; const change={spec:'demo',document:'README.md',beforeBytes:Buffer.from('original\\n'),beforeMissing:false,afterBytes:Buffer.from('approved\\n')}; await withWriteLock(root,'crash',()=>commitDocuments(root,'crash',[change],{faultInjector(p){if(p==='during-swap') process.exit(37)}}));`;
  const child = spawnSync(process.execPath, ["--input-type=module", "-e", script, f.root], { cwd: process.cwd(), windowsHide: true, encoding: "utf8" });
  assert.equal(child.status, 37, child.stderr);
  writeFileSync(f.target, "new owner data\n");
  await assert.rejects(withWriteLock(f.root, "recover-external", async () => {}), { code: "RECOVERY_REQUIRED" });
  assert.equal(await readFile(f.target, "utf8"), "new owner data\n");
  assert.ok((await readdir(path.join(f.root, ".specs", ".omp-spec-kit-staging"))).length > 0);
});

test("an unreadable pending journal is retained for reconciliation", async (t) => {
  const f = fixture(t);
  const moduleUrl = pathToFileURL(path.resolve("src/authoring/transactions.js")).href;
  const script = `import {commitDocuments,withWriteLock} from ${JSON.stringify(moduleUrl)}; const root=process.argv[1]; const change={spec:'demo',document:'README.md',beforeBytes:Buffer.from('original\\n'),beforeMissing:false,afterBytes:Buffer.from('approved\\n')}; await withWriteLock(root,'crash',()=>commitDocuments(root,'crash',[change],{faultInjector(p){if(p==='journal-before-rename:installing') process.exit(37)}}));`;
  const child = spawnSync(process.execPath, ["--input-type=module", "-e", script, f.root], { cwd: process.cwd(), windowsHide: true, encoding: "utf8" });
  assert.equal(child.status, 37, child.stderr);
  const stageParent = path.join(f.root, ".specs", ".omp-spec-kit-staging");
  const [stage] = await readdir(stageParent);
  const pending = path.join(stageParent, stage, ".journal.pending");
  writeFileSync(pending, "incomplete journal\n");
  await assert.rejects(withWriteLock(f.root, "recover-malformed", async () => {}), { code: "RECOVERY_REQUIRED" });
  assert.equal(await readFile(pending, "utf8"), "incomplete journal\n");
  assert.equal(await readFile(f.target, "utf8"), "original\n");
});
