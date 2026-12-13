#!/usr/bin/env node
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { lstatSync, mkdtempSync, mkdirSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, rmdirSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const repository = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const commit = "2938389e34e2d06bdd497291ed01e0a2d89146c9";
const prefix = "plugins/omp-spec-kit/";
const requiredStep = "the v0.3.2 prior release extracted by build-tagged-candidate";
const digest = (bytes) => createHash("sha256").update(bytes).digest("hex");

export function selectionNeedsPrior(text) {
  const pickles = new Map(), selected = [];
  for (const [index, line] of text.split(/\r?\n/u).entries()) {
    if (line === "") continue;
    let row;
    try { row = JSON.parse(line); } catch { throw new Error(`invalid Cucumber selection message at line ${index + 1}`); }
    if (row.pickle) pickles.set(row.pickle.id, row.pickle);
    if (row.testCase) selected.push(row.testCase.pickleId);
  }
  if (selected.length === 0) throw new Error("BDD selection contains no scenarios");
  const scenarios = selected.map((id) => {
    const pickle = pickles.get(id);
    if (!pickle || !Array.isArray(pickle.steps)) throw new Error("BDD selection references an unknown scenario");
    return pickle;
  });
  return scenarios.some((pickle) => pickle.steps.some((step) => step.text === requiredStep));
}

function checkedFiles(root, relative = "") {
  const directory = path.join(root, relative), result = [];
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const name = path.join(relative, entry.name), file = path.join(root, name), info = lstatSync(file);
    if (info.isSymbolicLink()) throw new Error("refusing a symlink in the historical fixture");
    if (info.isDirectory()) result.push(...checkedFiles(root, name));
    else if (info.isFile()) result.push(name.split(path.sep).join("/"));
    else throw new Error("historical fixture contains a non-regular file");
  }
  return result.sort();
}

export function verifyPriorFixture(fixtureRoot, manifestSha, priorRoot = path.join(fixtureRoot, "prior")) {
  if (lstatSync(priorRoot).isSymbolicLink() || !lstatSync(priorRoot).isDirectory()) throw new Error("historical fixture root is not a regular directory");
  const bytes = readFileSync(path.join(fixtureRoot, "manifest.json"));
  if (!/^[a-f0-9]{64}$/u.test(manifestSha) || digest(bytes) !== manifestSha) throw new Error("historical fixture manifest hash differs");
  const manifest = JSON.parse(bytes);
  if (manifest.schema !== "omp-spec-kit-bdd-prior@1" || manifest.commit !== commit || !manifest.files || typeof manifest.files !== "object" || Array.isArray(manifest.files)) {
    throw new Error("historical fixture manifest is invalid");
  }
  const files = Object.keys(manifest.files).sort();
  if (files.length !== 32 || JSON.stringify(checkedFiles(priorRoot)) !== JSON.stringify(files)) throw new Error("historical fixture file set differs");
  for (const file of files) {
    if (path.isAbsolute(file) || file.split("/").some((part) => part === ".." || part === "")) throw new Error("historical fixture path is invalid");
    if (digest(readFileSync(path.join(priorRoot, ...file.split("/")))) !== manifest.files[file]) throw new Error(`historical fixture file differs: ${file}`);
  }
}

export function cleanupPriorFixture(root) {
  const info = lstatSync(root);
  if (info.isSymbolicLink() || !info.isDirectory()) throw new Error("refusing non-directory fixture cleanup");
  const resolved = realpathSync(root), temp = realpathSync(tmpdir());
  if (path.dirname(resolved) !== temp || !/^omp-spec-kit-bdd-v032-[A-Za-z0-9]+$/u.test(path.basename(resolved))) {
    throw new Error("refusing fixture cleanup outside its owned temp directory");
  }
  checkedFiles(resolved);
  rmSync(resolved, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
}

export function preparePriorFixture(selectionPath) {
  if (!selectionNeedsPrior(readFileSync(selectionPath, "utf8"))) return { required: false };
  const git = (args, options = {}) => execFileSync("git", args, { cwd: repository, maxBuffer: 64 * 1024 * 1024, ...options });
  const resolved = git(["rev-parse", "v0.3.2^{commit}"], { encoding: "utf8" }).trim();
  if (resolved !== commit) throw new Error("v0.3.2 does not resolve to the pinned historical commit");
  const entries = git(["ls-tree", "-r", "-z", commit, "--", "plugins/omp-spec-kit"]).toString("utf8").split("\0").filter(Boolean).map((record) => {
    const match = /^(100644|100755) blob ([a-f0-9]{40})\t(.+)$/u.exec(record);
    if (!match || !match[3].startsWith(prefix)) throw new Error("historical tag contains an unsupported entry");
    const relative = match[3].slice(prefix.length);
    if (!relative || relative.split("/").some((part) => part === ".." || part === "")) throw new Error("historical tag contains an unsafe path");
    return { object: match[2], file: relative };
  });
  if (entries.length !== 32 || new Set(entries.map((entry) => entry.file)).size !== 32) throw new Error("historical tag does not contain the expected 32 files");
  const root = mkdtempSync(path.join(tmpdir(), "omp-spec-kit-bdd-v032-"));
  try {
    const archive = path.join(root, "fixture.tar"), unpacked = path.join(root, "unpacked");
    writeFileSync(archive, git(["archive", "--format=tar", commit, "--", "plugins/omp-spec-kit"]));
    mkdirSync(unpacked);
    const names = execFileSync("tar", ["-tf", "fixture.tar"], { cwd: root, encoding: "utf8" }).split(/\r?\n/u).filter(Boolean);
    if (names.some((name) => name.startsWith("/") || name.includes("\\") || name.split("/").includes("..") ||
        !(name === "plugins/" || name === "plugins/omp-spec-kit/" || name.startsWith(prefix)))) throw new Error("historical archive contains an unsafe path");
    execFileSync("tar", ["-xf", "fixture.tar", "-C", "unpacked"], { cwd: root });
    renameSync(path.join(unpacked, "plugins", "omp-spec-kit"), path.join(root, "prior"));
    rmdirSync(path.join(unpacked, "plugins"));
    rmdirSync(unpacked);
    unlinkSync(archive);
    const files = {};
    for (const entry of entries.sort((a, b) => a.file.localeCompare(b.file))) {
      const bytes = readFileSync(path.join(root, "prior", ...entry.file.split("/")));
      const original = git(["cat-file", "blob", entry.object]);
      if (!bytes.equals(original)) throw new Error(`historical archive differs from Git: ${entry.file}`);
      files[entry.file] = digest(bytes);
    }
    const manifest = Buffer.from(`${JSON.stringify({ schema: "omp-spec-kit-bdd-prior@1", commit, files })}\n`);
    writeFileSync(path.join(root, "manifest.json"), manifest, { flag: "wx" });
    const manifestSha256 = digest(manifest);
    verifyPriorFixture(root, manifestSha256);
    return { required: true, root, manifestSha256 };
  } catch (error) {
    cleanupPriorFixture(root);
    throw error;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  try {
    const [action, ...args] = process.argv.slice(2);
    if (action === "prepare" && args.length === 1) process.stdout.write(JSON.stringify(preparePriorFixture(args[0])));
    else if (action === "verify" && (args.length === 2 || args.length === 3)) verifyPriorFixture(...args);
    else if (action === "cleanup" && args.length === 1) cleanupPriorFixture(args[0]);
    else throw new Error("usage: prepare <selection> | verify <fixture> <manifest-sha256> [prior-dir] | cleanup <fixture>");
  } catch (error) {
    console.error(`OMP prior fixture: ${error.message}`);
    process.exitCode = 1;
  }
}
