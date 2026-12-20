import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";

const repositoryRoot = path.resolve(import.meta.dirname, "..", "..", "..");
const installer = path.join(repositoryRoot, "scripts", "install-codex-guard.mjs");

// cpSync must not introduce links into the disposable destination: a later
// installer operation could otherwise follow one outside the checked root.
function assertTreeHasNoLinks(root) {
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    const file = path.join(root, entry.name);
    const stat = lstatSync(file);
    assert.equal(stat.isSymbolicLink(), false, "fixture source must not contain links");
    if (stat.isDirectory()) assertTreeHasNoLinks(file);
  }
}

const preload = String.raw`
import fs from "node:fs";
import path from "node:path";
import child from "node:child_process";
import { syncBuiltinESMExports } from "node:module";

const root = fs.realpathSync(process.env.OMP_TEST_ALLOWED_ROOT);
const marker = path.resolve(process.env.OMP_TEST_MARKER);
function check(target) {
  const resolved = path.resolve(String(target));
  const relative = path.relative(root, resolved);
  if (!relative || relative === ".." || relative.startsWith(".." + path.sep) || path.isAbsolute(relative))
    throw new Error("blocked filesystem operation outside test root");
  let current = root;
  for (const part of relative.split(path.sep)) {
    current = path.join(current, part);
    let stat;
    try { stat = fs.lstatSync(current); } catch (error) {
      if (error.code === "ENOENT") break;
      throw error;
    }
    if (stat.isSymbolicLink()) throw new Error("blocked link in test path");
    const actual = fs.realpathSync(current);
    const inside = path.relative(root, actual);
    if (!inside || inside === ".." || inside.startsWith(".." + path.sep) || path.isAbsolute(inside))
      throw new Error("blocked resolved path outside test root");
  }
}
for (const name of ["rmSync", "mkdirSync", "writeFileSync", "appendFileSync", "chmodSync", "unlinkSync", "rmdirSync"]) {
  const original = fs[name];
  fs[name] = function (target, ...args) { check(target); return original.call(fs, target, ...args); };
}
for (const name of ["copyFileSync", "cpSync"]) {
  const original = fs[name];
  fs[name] = function (source, destination, ...args) { check(destination); return original.call(fs, source, destination, ...args); };
}
const renameSync = fs.renameSync;
fs.renameSync = function (source, destination, ...args) { check(source); check(destination); return renameSync.call(fs, source, destination, ...args); };
const originalSpawnSync = child.spawnSync;
child.spawnSync = function (command, args = [], options = {}) {
  if (command === "git" && args.length === 4 && args[0] === "-C" && args[2] === "rev-parse" && args[3] === "--show-toplevel") {
    check(args[1]);
    return originalSpawnSync(command, args, options);
  }
  if (command === "powershell") {
    fs.appendFileSync(marker, "read\n");
    return { status: 0, stdout: process.env.OMP_TEST_STORED_VALUE, stderr: "" };
  }
  if (command === "setx") {
    if (args[0] !== "OMP_SPEC_REGISTRY_TOKEN" || args[1] !== "fixture-new-value") throw new Error("unexpected setx arguments");
    fs.appendFileSync(marker, "write\n");
    return { status: 0, stdout: "", stderr: "" };
  }
  throw new Error("blocked unexpected subprocess");
};
Object.defineProperty(process, "platform", { value: "win32", configurable: true });
syncBuiltinESMExports();
`;

test("Codex installer boolean flags are position independent and never write the real Windows environment", async (t) => {
  const tempParent = realpathSync(tmpdir());
  const root = realpathSync(mkdtempSync(path.join(tempParent, "omp-codex-flags-")));
  assert.equal(path.dirname(root), tempParent);
  assert.match(path.basename(root), /^omp-codex-flags-[A-Za-z0-9]+$/u);
  t.after(() => {
    assert.equal(lstatSync(root).isSymbolicLink(), false);
    assert.equal(realpathSync(root), root);
    assert.equal(path.dirname(root), tempParent);
    assert.match(path.basename(root), /^omp-codex-flags-[A-Za-z0-9]+$/u);
    rmSync(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
  });
  for (const source of [path.join(repositoryRoot, "plugins", "omp-spec-kit", "dist"),
    path.join(repositoryRoot, "plugins", "omp-spec-kit", "skills")]) assertTreeHasNoLinks(source);
  const preloadPath = path.join(root, "guard.mjs");
  writeFileSync(preloadPath, preload);
  const cases = [
    { label: "no-persist last", flag: "--no-persist-env", last: true, stored: "", expected: "" },
    { label: "no-persist first", flag: "--no-persist-env", last: false, stored: "", expected: "" },
    { label: "overwrite last", flag: "--overwrite-env", last: true, stored: "fixture-old-value", expected: "read\nwrite\n" },
    { label: "overwrite first", flag: "--overwrite-env", last: false, stored: "fixture-old-value", expected: "read\nwrite\n" },
    { label: "default preserves existing", flag: null, stored: "fixture-old-value", expected: "read\n" },
    { label: "no-persist overrides overwrite", flag: "--no-persist-env", last: true, extra: ["--overwrite-env"], stored: "", expected: "" },
  ];
  for (const [index, item] of cases.entries()) await t.test(item.label, () => {
    const caseRoot = path.join(root, `case-${index}`);
    const codexHome = path.join(caseRoot, "codex");
    const workspace = path.join(caseRoot, "workspace");
    mkdirSync(codexHome, { recursive: true });
    mkdirSync(workspace, { recursive: true });
    execFileSync("git", ["-C", workspace, "init", "-q"], { stdio: "ignore" });
    execFileSync("git", ["-C", workspace, "remote", "add", "origin", "https://github.com/stgmt/omp-spec-kit.git"], { stdio: "ignore" });
    assert.equal(realpathSync(codexHome), codexHome);
    assert.equal(realpathSync(workspace), workspace);
    const marker = path.join(caseRoot, "calls.txt");
    const common = ["--url", "http://127.0.0.1:1/mcp", "--token", "fixture-new-value",
      "--project", "stgmt/flag-test", "--workspace", workspace, "--codex-home", codexHome, ...(item.extra ?? [])];
    const flags = item.flag ? (item.last ? [...common, item.flag] : [item.flag, ...common]) : common;
    const env = { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, WINDIR: process.env.WINDIR,
      HOME: caseRoot, USERPROFILE: caseRoot, APPDATA: caseRoot, XDG_CONFIG_HOME: caseRoot,
      TEMP: root, TMP: root, OMP_TEST_ALLOWED_ROOT: root,
      OMP_TEST_MARKER: marker, OMP_TEST_STORED_VALUE: item.stored };
    const child = spawnSync(process.execPath, ["--import", pathToFileURL(preloadPath).href, installer, ...flags],
      { cwd: workspace, env, encoding: "utf8", timeout: 30_000, windowsHide: true });
    assert.equal(child.status, 0, `${item.label}: ${child.stderr}`);
    assert.equal(existsSync(marker) ? readFileSync(marker, "utf8") : "", item.expected);
  });
});
