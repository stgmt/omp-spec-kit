#!/usr/bin/env node
/**
 * Verify the DSH bundle without DSH or node_modules.
 *
 *   1. Run the generator in --check mode (upstream graph + skills are current).
 *   2. Enforce the closed package layout and the package.json contract.
 *   3. Enforce the MCP row and the runtime plugin rows in cordis.patch.yml.
 *   4. Enforce dependency-free runtime imports (node: builtins and relative
 *      modules only), because a DSH profile does not install this package's
 *      dependencies.
 */
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { existsSync, lstatSync, readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { importedSpecifiers } from "./lib/esm-specifiers.mjs";

const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const packageRoot = path.join(repositoryRoot, "hosts", "dsh", "omp-spec-kit-dsh");
const manifestPath = path.join(packageRoot, "upstream", "manifest.json");

const EXPECTED_LIB = Object.freeze([
  "binding.js",
  "context.js",
  "credentials.js",
  "doctor.js",
  "gate.js",
  "index.js",
  "normalize.js",
  "session.js",
  "skills.js",
  "tool-names.js",
  "update.js",
]);
const EXPECTED_ROWS = Object.freeze([
  { id: "mcp-omp-spec-kit", name: "@deepseek-ai/dsh-mcp-client" },
  { id: "omp-spec-kit-gate", name: "omp-spec-kit-dsh/gate" },
  { id: "omp-spec-kit-session", name: "omp-spec-kit-dsh/session" },
  { id: "omp-spec-kit-skills", name: "omp-spec-kit-dsh/skills" },
  { id: "omp-spec-kit-doctor", name: "omp-spec-kit-dsh/doctor" },
  { id: "omp-spec-kit-update", name: "omp-spec-kit-dsh/update" },
]);
const EXPECTED_PATCH_IDS = Object.freeze([
  "credentials",
  "mcp-omp-spec-kit",
  "omp-spec-kit-gate",
  "omp-spec-kit-session",
  "omp-spec-kit-skills",
  "omp-spec-kit-doctor",
  "omp-spec-kit-update",
]);
const EXPECTED_PATCH_NAMES = Object.freeze([
  "@deepseek-ai/dsh-credentials-local",
  "@deepseek-ai/dsh-mcp-client",
  "omp-spec-kit-dsh/gate",
  "omp-spec-kit-dsh/session",
  "omp-spec-kit-dsh/skills",
  "omp-spec-kit-dsh/doctor",
  "omp-spec-kit-dsh/update",
]);
const EXPECTED_PATCH_LINES = Object.freeze([
  "serverName: omp-spec-kit",
  "transport: streamable-http",
  "inject: [credentials]",
  "url: '${credential:OMP_SPEC_REGISTRY_URL}'",
  "Authorization: 'Bearer ${credential:OMP_SPEC_REGISTRY_TOKEN}'",
  "expandTemplates: true",
  "startupTimeoutMs: 10000",
  "toolCallTimeoutMs: 60000",
  "failOnStartupError: false",
]);
const SKILLS = Object.freeze(["spec-inventory", "spec-elicitation", "engineering-anti-bike", "bpmn-process-authoring", "spec-grill"]);

function fail(message) {
  throw new Error(`verify-dsh-bundle: ${message}`);
}

function toPosix(value) {
  return value.split(path.sep).join("/");
}

function normalizeText(buffer) {
  const cr = String.fromCharCode(13);
  const lf = String.fromCharCode(10);
  return buffer.toString("utf8").replaceAll(cr + lf, lf).replaceAll(cr, lf);
}

function sha256(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

function collectFiles(root) {
  const files = [];
  function visit(directory, relativeDirectory) {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const relative = relativeDirectory === "" ? entry.name : `${relativeDirectory}/${entry.name}`;
      const absolute = path.join(directory, entry.name);
      const stats = lstatSync(absolute);
      if (stats.isSymbolicLink()) fail(`symlink forbidden: ${relative}`);
      if (stats.isDirectory()) visit(absolute, relative);
      else if (stats.isFile()) files.push(relative);
      else fail(`non-regular entry forbidden: ${relative}`);
    }
  }
  visit(root, "");
  return files.sort();
}

function readJson(file) {
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch (error) {
    fail(`invalid JSON in ${toPosix(path.relative(packageRoot, file))}: ${error.message}`);
  }
}

function verifyGeneratedPayload() {
  try {
    execFileSync(process.execPath, [path.join(repositoryRoot, "scripts", "build-dsh-bundle.mjs"), "--check"], {
      cwd: repositoryRoot,
      stdio: "pipe",
    });
  } catch (error) {
    const output = `${error.stdout?.toString() ?? ""}${error.stderr?.toString() ?? ""}`.trim();
    fail(`generated payload is stale; run npm run build:dsh${output === "" ? "" : `: ${output}`}`);
  }
}

function verifyManifest() {
  const manifest = readJson(manifestPath);
  if (manifest.schema !== "omp-spec-kit-dsh-upstream@1") fail("upstream manifest schema mismatch");
  if (manifest.source !== "omp-spec-kit") fail("upstream manifest source mismatch");
  if (manifest.generatedBy !== "scripts/build-dsh-bundle.mjs") fail("upstream manifest generatedBy mismatch");
  const version = /export const PLUGIN_VERSION = "([^"]+)";/u.exec(
    normalizeText(readFileSync(path.join(repositoryRoot, "src", "adapters", "plugin-version.js"))),
  )?.[1];
  if (version === undefined) fail("cannot read upstream PLUGIN_VERSION");
  if (manifest.upstreamVersion !== version) fail(`upstreamVersion must be ${version}`);
  const entries = Object.entries(manifest.files ?? {}).sort(([left], [right]) => (left < right ? -1 : 1));
  if (entries.length === 0) fail("upstream manifest lists no files");
  const actual = collectFiles(path.join(packageRoot, "upstream"));
  const expected = [...entries.map(([relative]) => relative), "manifest.json"].sort();
  if (actual.length !== expected.length || actual.some((name, index) => name !== expected[index])) {
    fail(`upstream file set drift: expected [${expected.join(", ")}], found [${actual.join(", ")}]`);
  }
  for (const [relative, value] of entries) {
    if (!/^[a-z0-9/._-]+$/u.test(relative)) fail(`invalid upstream relative path: ${relative}`);
    const destination = path.join(packageRoot, "upstream", ...relative.split("/"));
    const bytes = readFileSync(destination);
    if (value?.sha256 !== sha256(bytes)) fail(`upstream hash mismatch: ${relative}`);
    const source = path.join(repositoryRoot, "src", ...relative.split("/"));
    if (!existsSync(source)) fail(`upstream source missing: src/${relative}`);
    if (normalizeText(readFileSync(source)) !== normalizeText(bytes)) {
      fail(`upstream copy differs from src/${relative}`);
    }
  }
}

function verifySkills() {
  const actual = collectFiles(path.join(packageRoot, "skills"));
  const expected = SKILLS.map((name) => `${name}/SKILL.md`).sort();
  if (actual.length !== expected.length || actual.some((name, index) => name !== expected[index])) {
    fail(`skill file set drift: expected [${expected.join(", ")}], found [${actual.join(", ")}]`);
  }
  for (const name of SKILLS) {
    const copy = readFileSync(path.join(packageRoot, "skills", name, "SKILL.md"));
    const source = readFileSync(path.join(repositoryRoot, "plugins", "omp-spec-kit", "skills", name, "SKILL.md"));
    if (normalizeText(copy) !== normalizeText(source)) fail(`skill copy differs from the plugin payload: ${name}`);
  }
}

function verifyLicense() {
  const copy = readFileSync(path.join(packageRoot, "LICENSE"));
  const root = readFileSync(path.join(repositoryRoot, "LICENSE"));
  if (!copy.equals(root)) fail("LICENSE must match the repository LICENSE byte-for-byte");
}

function verifyPackageJson() {
  const manifest = readJson(path.join(packageRoot, "package.json"));
  if (manifest.name !== "omp-spec-kit-dsh") fail("package name must be omp-spec-kit-dsh");
  if (!/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/u.test(manifest.version ?? "")) fail("package version must be semver");
  if (manifest.type !== "module") fail("package type must be module");
  if (manifest.license !== "MIT") fail("package license must be MIT");
  if (typeof manifest.description !== "string" || manifest.description.trim() === "") fail("description is required");
  if (manifest.engines?.dsh === undefined) fail("engines.dsh is required");
  if (manifest.engines?.node === undefined) fail("engines.node is required");
  if (manifest.dsh?.bundle?.patch !== "./cordis.patch.yml") fail("dsh.bundle.patch must be ./cordis.patch.yml");
  if (manifest.dependencies !== undefined || manifest.peerDependencies !== undefined) {
    fail("the bundle must stay dependency-free at runtime; declare no dependencies or peerDependencies");
  }
  for (const subpath of [".", "./gate", "./session", "./skills", "./doctor", "./update", "./package.json"]) {
    const target = manifest.exports?.[subpath];
    if (typeof target !== "string") fail(`missing export: ${subpath}`);
    const file = path.join(packageRoot, ...target.replace(/^\.\//u, "").split("/"));
    if (!existsSync(file)) fail(`export target does not exist: ${subpath} -> ${target}`);
  }
  for (const entry of ["lib/", "upstream/", "skills/", "cordis.patch.yml", "README.md", "LICENSE"]) {
    if (!Array.isArray(manifest.files) || !manifest.files.includes(entry)) fail(`package files must include ${entry}`);
  }
}

function verifyLayout() {
  const actual = collectFiles(packageRoot);
  const manifest = readJson(manifestPath);
  const upstream = Object.keys(manifest.files ?? {}).map((relative) => `upstream/${relative}`);
  const expected = [
    "LICENSE",
    "README.md",
    "cordis.patch.yml",
    "package.json",
    ...EXPECTED_LIB.map((name) => `lib/${name}`),
    ...upstream,
    "upstream/manifest.json",
    ...SKILLS.map((name) => `skills/${name}/SKILL.md`),
  ].sort();
  if (actual.length !== expected.length || actual.some((name, index) => name !== expected[index])) {
    fail(`package file set drift:\nexpected [${expected.join(", ")}]\nfound    [${actual.join(", ")}]`);
  }
}

function verifyPatch() {
  const text = normalizeText(readFileSync(path.join(packageRoot, "cordis.patch.yml")));
  for (const row of EXPECTED_ROWS) {
    const pattern = new RegExp(`id: ${row.id}\n\\s+name: '${row.name.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&")}'`, "u");
    if (!pattern.test(text)) fail(`cordis.patch.yml is missing row ${row.id} -> ${row.name}`);
  }
  for (const line of EXPECTED_PATCH_LINES) {
    if (!text.includes(line)) fail(`cordis.patch.yml is missing: ${line}`);
  }
  for (const forbidden of ["stdio", "command:", "args:", "cwd:", "OMP_SPEC_KIT_ROOT"]) {
    if (text.includes(forbidden)) fail(`cordis.patch.yml must not contain ${forbidden}`);
  }
  if (!/^- id: credentials\n  name: '@deepseek-ai\/dsh-credentials-local'$/mu.test(text)) {
    fail("cordis.patch.yml must restore the credentials row for headless profiles");
  }
  const body = text.split("\n").filter((line) => !line.trimStart().startsWith("#")).join("\n").trim();
  if (!body.includes("- insert:")) fail("cordis.patch.yml must contain one insert list");
  const ids = [...text.matchAll(/^\s*- id: (\S+)$/gmu)].map((match) => match[1]).sort();
  const wantedIds = [...EXPECTED_PATCH_IDS].sort();
  if (ids.length !== wantedIds.length || ids.some((value, index) => value !== wantedIds[index])) {
    fail(`cordis.patch.yml row ids must be exactly [${wantedIds.join(", ")}]; found [${ids.join(", ")}]`);
  }
  const names = [...text.matchAll(/^\s+name: '([^']+)'$/gmu)].map((match) => match[1]).sort();
  const wantedNames = [...EXPECTED_PATCH_NAMES].sort();
  if (names.length !== wantedNames.length || names.some((value, index) => value !== wantedNames[index])) {
    fail(`cordis.patch.yml row names must be exactly [${wantedNames.join(", ")}]; found [${names.join(", ")}]`);
  }
  const disabled = [...text.matchAll(/^\s*disabled:\s*(\S+)$/gmu)].map((match) => match[1]);
  if (disabled.length !== 1 || disabled[0] !== "false") {
    fail("cordis.patch.yml must enable exactly the credentials row and disable no other row");
  }
}

function verifyImports() {
  for (const relative of collectFiles(packageRoot)) {
    if (!relative.endsWith(".js")) continue;
    const source = readFileSync(path.join(packageRoot, ...relative.split("/")), "utf8");
    if (/\brequire\s*\(/u.test(source)) fail(`${relative} uses CommonJS require`);
    for (const specifier of importedSpecifiers(source)) {
      if (specifier.startsWith("node:")) continue;
      if (!specifier.startsWith(".")) fail(`${relative} imports a bare specifier: ${specifier}`);
      const target = path.resolve(path.dirname(path.join(packageRoot, ...relative.split("/"))), specifier);
      if (!existsSync(target)) fail(`${relative} imports a missing file: ${specifier}`);
    }
  }
}

verifyGeneratedPayload();
verifyManifest();
verifySkills();
verifyLicense();
verifyPackageJson();
verifyLayout();
verifyPatch();
verifyImports();
console.log(`verified DSH bundle: ${readJson(path.join(packageRoot, "package.json")).name}@${readJson(path.join(packageRoot, "package.json")).version}`);
