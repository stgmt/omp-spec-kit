#!/usr/bin/env node
/**
 * Build the DeepSeek Harness bundle payload from the single source of truth.
 *
 * The same generated layer is written into the main `omp-spec-kit` package
 * (`plugins/omp-spec-kit/dsh`) and the deprecated compatibility wrapper
 * (`hosts/dsh/omp-spec-kit-dsh`). The main package declares
 * `dsh.bundle.patch`, so installing or updating `omp-spec-kit` delivers DSH
 * with the OMP/Claude payload. This script copies the upstream classifier graph
 * and the three bundled skills byte-for-byte (LF-normalized), so OMP, Claude
 * Code and DSH share one classifier and one set of instructions.
 *
 *   node scripts/build-dsh-bundle.mjs           write `upstream/` and `skills/`
 *   node scripts/build-dsh-bundle.mjs --check   verify they are current
 */
import { createHash } from "node:crypto";
import { lstat, mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { importedSpecifiers } from "./lib/esm-specifiers.mjs";

const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const packageRoot = path.join(repositoryRoot, "hosts", "dsh", "omp-spec-kit-dsh");
const upstreamRoot = path.join(packageRoot, "upstream");
const skillsRoot = path.join(packageRoot, "skills");
const pluginRoot = path.join(repositoryRoot, "plugins", "omp-spec-kit");
const bundledRoot = path.join(pluginRoot, "dsh");
const sourceRoot = path.join(repositoryRoot, "src");

const ROOT_SOURCES = Object.freeze([
  "src/enforcement/classifier.js",
  "src/enforcement/project-binding.js",
  "src/enforcement/user-config.js",
  "src/kernel/repository-identity.js",
  "src/kernel/project-id.js",
]);
const SKILL_NAMES = Object.freeze(["spec-inventory", "spec-elicitation", "engineering-anti-bike", "bpmn-process-authoring", "spec-grill"]);
const MANIFEST_SCHEMA = "omp-spec-kit-dsh-upstream@1";
const BUNDLED_MANIFEST_SCHEMA = "omp-spec-kit-dsh-bundle@1";

function fail(message) {
  throw new Error(`build-dsh-bundle: ${message}`);
}

function toPosix(value) {
  return value.split(path.sep).join("/");
}

function sha256(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

async function readText(filePath) {
  const cr = String.fromCharCode(13);
  const lf = String.fromCharCode(10);
  return (await readFile(filePath, "utf8")).replaceAll(cr + lf, lf).replaceAll(cr, lf);
}

/** Recursively collect the local ESM graph below the declared roots. */
async function collectGraph() {
  const files = new Map();
  async function visit(absolute) {
    const relative = toPosix(path.relative(repositoryRoot, absolute));
    if (files.has(relative)) return;
    if (!relative.startsWith("src/")) fail(`graph escaped src/: ${relative}`);
    const text = await readText(absolute);
    files.set(relative, Buffer.from(text, "utf8"));
    for (const specifier of importedSpecifiers(text)) {
      if (specifier.startsWith("node:")) continue;
      if (!specifier.startsWith(".")) fail(`${relative} imports a bare specifier: ${specifier}`);
      const target = path.resolve(path.dirname(absolute), specifier);
      const stats = await lstat(target).catch(() => undefined);
      if (stats === undefined || !stats.isFile()) fail(`${relative} imports a missing file: ${specifier}`);
      await visit(target);
    }
  }
  for (const relative of ROOT_SOURCES) {
    const absolute = path.join(repositoryRoot, relative);
    const stats = await lstat(absolute).catch(() => undefined);
    if (stats === undefined || !stats.isFile()) fail(`missing source: ${relative}`);
    await visit(absolute);
  }
  return new Map([...files.entries()].sort(([left], [right]) => (left < right ? -1 : 1)));
}

async function pluginVersion() {
  const text = await readText(path.join(sourceRoot, "adapters", "plugin-version.js"));
  const match = /export const PLUGIN_VERSION = "([^"]+)";/u.exec(text);
  if (match === null) fail("cannot read PLUGIN_VERSION from src/adapters/plugin-version.js");
  return match[1];
}

async function skillSources() {
  const entries = [];
  for (const name of SKILL_NAMES) {
    const file = path.join(pluginRoot, "skills", name, "SKILL.md");
    const stats = await lstat(file).catch(() => undefined);
    if (stats === undefined || !stats.isFile()) fail(`missing bundled skill: ${name}`);
    entries.push({ name, bytes: Buffer.from(await readText(file), "utf8") });
  }
  return entries;
}

async function collectFiles(rootDirectory) {
  const files = [];
  async function visit(directory, relativeDirectory) {
    const entries = await readdir(directory, { withFileTypes: true });
    for (const entry of entries) {
      const relative = relativeDirectory === "" ? entry.name : `${relativeDirectory}/${entry.name}`;
      const absolute = path.join(directory, entry.name);
      const stats = await lstat(absolute);
      if (stats.isSymbolicLink()) fail(`symlink forbidden: ${toPosix(path.relative(packageRoot, absolute))}`);
      if (stats.isDirectory()) await visit(absolute, relative);
      else if (stats.isFile()) files.push(relative);
      else fail(`non-regular entry forbidden: ${relative}`);
    }
  }
  await visit(rootDirectory, "");
  return files.sort();
}

function manifestText(version, files) {
  const manifest = {
    schema: MANIFEST_SCHEMA,
    source: "omp-spec-kit",
    generatedBy: "scripts/build-dsh-bundle.mjs",
    upstreamVersion: version,
    files: Object.fromEntries([...files.entries()].map(([relative, bytes]) => [relative.replace(/^src\//u, ""), { sha256: sha256(bytes) }])),
  };
  return `${JSON.stringify(manifest, null, 2)}\n`;
}

function bundledPatchText(wrapperPatch) {
  return wrapperPatch.replaceAll("omp-spec-kit-dsh/", "omp-spec-kit/dsh/");
}

function bundledManifestText(files) {
  const manifest = {
    schema: BUNDLED_MANIFEST_SCHEMA,
    source: "hosts/dsh/omp-spec-kit-dsh",
    generatedBy: "scripts/build-dsh-bundle.mjs",
    files: Object.fromEntries([...files.entries()]
      .sort(([left], [right]) => (left < right ? -1 : 1))
      .map(([relative, bytes]) => [relative, { sha256: sha256(bytes) }])),
  };
  return `${JSON.stringify(manifest, null, 2)}\n`;
}

async function writeBundled() {
  await rm(bundledRoot, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
  const files = new Map();
  for (const relative of await collectFiles(path.join(packageRoot, "lib"))) {
    files.set(`lib/${relative}`, await readFile(path.join(packageRoot, "lib", ...relative.split("/"))));
  }
  for (const relative of await collectFiles(upstreamRoot)) {
    files.set(`upstream/${relative}`, await readFile(path.join(upstreamRoot, ...relative.split("/"))));
  }
  for (const relative of await collectFiles(skillsRoot)) {
    files.set(`skills/${relative}`, await readFile(path.join(skillsRoot, ...relative.split("/"))));
  }
  const wrapperPatch = await readText(path.join(packageRoot, "cordis.patch.yml"));
  files.set("cordis.patch.yml", Buffer.from(bundledPatchText(wrapperPatch), "utf8"));
  for (const [relative, bytes] of files) {
    const destination = path.join(bundledRoot, ...relative.split("/"));
    await mkdir(path.dirname(destination), { recursive: true });
    await writeFile(destination, bytes);
  }
  await writeFile(path.join(bundledRoot, "manifest.json"), bundledManifestText(files), "utf8");
}

async function checkBundled(problems) {
  const expected = [
    ...(await collectFiles(path.join(packageRoot, "lib"))).map((relative) => `lib/${relative}`),
    ...(await collectFiles(upstreamRoot)).map((relative) => `upstream/${relative}`),
    ...(await collectFiles(skillsRoot)).map((relative) => `skills/${relative}`),
    "cordis.patch.yml",
    "manifest.json",
  ].sort();
  const actual = (await collectFiles(bundledRoot)).sort();
  if (expected.length !== actual.length || expected.some((name, index) => name !== actual[index])) {
    problems.push(`bundled file set drift: expected [${expected.join(", ")}], found [${actual.join(", ")}]`);
  }
  const files = new Map();
  for (const relative of expected) {
    if (relative === "manifest.json") continue;
    const bytes = await readFile(path.join(bundledRoot, ...relative.split("/"))).catch(() => undefined);
    if (bytes === undefined) {
      problems.push(`missing bundled file: ${relative}`);
      continue;
    }
    const sourcePath = relative.startsWith("upstream/")
      ? path.join(upstreamRoot, ...relative.slice("upstream/".length).split("/"))
      : relative.startsWith("skills/")
        ? path.join(skillsRoot, ...relative.slice("skills/".length).split("/"))
        : relative.startsWith("lib/")
          ? path.join(packageRoot, ...relative.split("/"))
          : path.join(packageRoot, "cordis.patch.yml");
    let sourceBytes = await readFile(sourcePath);
    if (relative === "cordis.patch.yml") sourceBytes = Buffer.from(bundledPatchText(sourceBytes.toString("utf8")), "utf8");
    if (!bytes.equals(sourceBytes)) problems.push(`bundled file differs from its source: ${relative}`);
    files.set(relative, bytes);
  }
  const manifest = await readFile(path.join(bundledRoot, "manifest.json"), "utf8").catch(() => "");
  if (manifest !== bundledManifestText(files)) problems.push("bundled manifest.json is not canonical");
}

async function writePayload(graph, skills, version) {
  await rm(upstreamRoot, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
  await rm(skillsRoot, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
  for (const [relative, bytes] of graph) {
    const destination = path.join(packageRoot, "upstream", ...relative.replace(/^src\//u, "").split("/"));
    await mkdir(path.dirname(destination), { recursive: true });
    await writeFile(destination, bytes);
  }
  await mkdir(upstreamRoot, { recursive: true });
  await writeFile(path.join(upstreamRoot, "manifest.json"), manifestText(version, graph), "utf8");
  for (const skill of skills) {
    const destination = path.join(skillsRoot, skill.name, "SKILL.md");
    await mkdir(path.dirname(destination), { recursive: true });
    await writeFile(destination, skill.bytes);
  }
  await writeBundled();
}

async function checkPayload(graph, skills, version) {
  const problems = [];
  const expectedUpstream = [...graph.keys()].map((relative) => relative.replace(/^src\//u, ""));
  expectedUpstream.push("manifest.json");
  const actualUpstream = (await collectFiles(upstreamRoot)).sort();
  const wantedUpstream = [...expectedUpstream].sort();
  if (actualUpstream.length !== wantedUpstream.length || actualUpstream.some((name, index) => name !== wantedUpstream[index])) {
    problems.push(`upstream file set drift: expected [${wantedUpstream.join(", ")}], found [${actualUpstream.join(", ")}]`);
  }
  for (const [relative, bytes] of graph) {
    const destinationRelative = relative.replace(/^src\//u, "");
    const destination = path.join(upstreamRoot, ...destinationRelative.split("/"));
    const actual = await readFile(destination).catch(() => undefined);
    if (actual === undefined) problems.push(`missing upstream file: ${destinationRelative}`);
    else if (!actual.equals(bytes)) problems.push(`upstream file differs from ${relative}: ${destinationRelative}`);
  }
  const manifest = JSON.parse(await readFile(path.join(upstreamRoot, "manifest.json"), "utf8"));
  if (manifest.schema !== MANIFEST_SCHEMA) problems.push(`manifest schema must be ${MANIFEST_SCHEMA}`);
  if (manifest.upstreamVersion !== version) problems.push(`manifest upstreamVersion must be ${version}`);
  const manifestTextNow = manifestText(version, graph);
  const manifestActual = await readFile(path.join(upstreamRoot, "manifest.json"), "utf8");
  if (manifestActual !== manifestTextNow) problems.push("upstream/manifest.json is not canonical");
  for (const skill of skills) {
    const destination = path.join(skillsRoot, skill.name, "SKILL.md");
    const actual = await readFile(destination).catch(() => undefined);
    if (actual === undefined) problems.push(`missing skill: ${skill.name}`);
    else if (!actual.equals(skill.bytes)) problems.push(`skill differs from the plugin payload: ${skill.name}`);
  }
  const actualSkillFiles = (await collectFiles(skillsRoot)).sort();
  const wantedSkillFiles = skills.map((skill) => `${skill.name}/SKILL.md`).sort();
  if (actualSkillFiles.length !== wantedSkillFiles.length || actualSkillFiles.some((name, index) => name !== wantedSkillFiles[index])) {
    problems.push(`skill file set drift: expected [${wantedSkillFiles.join(", ")}], found [${actualSkillFiles.join(", ")}]`);
  }
  await checkBundled(problems);
  if (problems.length > 0) {
    for (const problem of problems) console.error(`build-dsh-bundle --check: ${problem}`);
    process.exitCode = 1;
    return false;
  }
  console.log(`verified DSH bundle payload: ${graph.size} upstream modules, ${skills.length} skills, bundled main-package layer`);
  return true;
}

async function main(argv) {
  const check = argv.includes("--check");
  const graph = await collectGraph();
  const skills = await skillSources();
  const version = await pluginVersion();
  if (check) {
    await checkPayload(graph, skills, version);
    return;
  }
  await writePayload(graph, skills, version);
  console.log(`built DSH bundle payload: ${graph.size} upstream modules, ${skills.length} skills (upstream ${version})`);
}

await main(process.argv.slice(2));
