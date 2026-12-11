#!/usr/bin/env node
/**
 * End-to-end proof for the DSH bundle against a stub Streamable HTTP registry.
 *
 * It creates isolated DSH, agent and user configuration homes, a headless profile, a temporary Git
 * workspace with a legacy project binding, installs the bundle, boots the real
 * DSH runtime with a probe plugin, and asserts:
 *   - the nine mcp__omp-spec-kit__* tools registered;
 *   - the bearer header reached the stub;
 *   - a direct .specs read is denied;
 *   - a spec call without project is denied with PROJECT_REQUIRED (legacy binding);
 *   - a spec call with project reaches the stub;
 *   - the three runtime skills are visible;
 *   - the documented legacy binding migration preserves the project and changes no other workspace files.
 *
 * This is opt-in because it needs an installed DeepSeek Harness:
 *
 *   DSH_E2E=1 \
 *   DSH_EXE="C:/.../DeepSeek Harness.exe" \
 *   DSH_BIN="C:/.../resources/app.asar/dsh/node_modules/@deepseek-ai/dsh/lib/bin.js" \
 *   node scripts/dsh-e2e.mjs
 *
 * On Windows, DSH_BIN is run through DSH_EXE with ELECTRON_RUN_AS_NODE=1.
 * Without both variables, a `dsh` executable on PATH is used.
 */
import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { SPEC_TOOLS } from "../hosts/dsh/omp-spec-kit-dsh/lib/tool-names.js";

const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const packageRoot = path.join(repositoryRoot, "plugins", "omp-spec-kit");
const fixtureRoot = path.join(repositoryRoot, "tests", "dsh", "fixtures");
const profileName = "dsh-e2e";
const token = "test-token";

function fail(message) {
  throw new Error(`dsh-e2e: ${message}`);
}

function assert(condition, message) {
  if (!condition) fail(message);
}

function walk(root) {
  const files = [];
  function visit(directory, relativeDirectory) {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      if (entry.name === ".git") continue;
      const relative = relativeDirectory === "" ? entry.name : `${relativeDirectory}/${entry.name}`;
      const absolute = path.join(directory, entry.name);
      if (entry.isDirectory()) visit(absolute, relative);
      else if (entry.isFile()) files.push(relative);
    }
  }
  visit(root, "");
  return files.sort();
}

function git(workspace, ...args) {
  return execFileSync("git", ["-C", workspace, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
}

function dshCommand() {
  const dshExe = process.env.DSH_EXE;
  const dshBin = process.env.DSH_BIN;
  if (dshExe !== undefined && dshBin !== undefined) {
    return { command: dshExe, prefix: [dshBin] };
  }
  return { command: "dsh", prefix: [] };
}

function runDsh(args, { home, cwd = repositoryRoot, env = {} } = {}) {
  const { command, prefix } = dshCommand();
  try {
    return execFileSync(command, [...prefix, ...args], {
      cwd,
      encoding: "utf8",
      timeout: 240_000,
      maxBuffer: 64 * 1024 * 1024,
      env: {
        ...process.env,
        ELECTRON_RUN_AS_NODE: "1",
        DSH_HOME: home,
        HOME: home,
        USERPROFILE: home,
        APPDATA: path.join(home, "AppData", "Roaming"),
        LOCALAPPDATA: path.join(home, "AppData", "Local"),
        XDG_CONFIG_HOME: path.join(home, ".config"),
        DSH_AGENTS_HOME: path.join(home, ".agents"),
        ...env,
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
  } catch (error) {
    const stderr = error.stderr?.toString() ?? "";
    const stdout = error.stdout?.toString() ?? "";
    fail(`dsh ${args.join(" ")} failed: ${(stderr || stdout || error.message).slice(-4000)}`);
  }
}

function packBundle(destination) {
  mkdirSync(destination, { recursive: true });
  const args = ["pack", packageRoot, "--pack-destination", destination, "--json"];
  const output = process.platform === "win32"
    ? execFileSync(process.env.ComSpec ?? "cmd.exe", [
      "/d",
      "/s",
      "/c",
      `npm ${args.map((value) => /[\s"]/u.test(value) ? `"${value.replaceAll('"', '""')}"` : value).join(" ")}`,
    ], { encoding: "utf8", timeout: 120_000, maxBuffer: 16 * 1024 * 1024 })
    : execFileSync("npm", args, { encoding: "utf8", timeout: 120_000, maxBuffer: 16 * 1024 * 1024 });
  const packed = JSON.parse(output);
  const filename = packed[0]?.filename;
  if (typeof filename !== "string") fail("npm pack did not return a filename");
  return path.join(destination, filename);
}

function waitForPort(file, timeoutMs = 15_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (existsSync(file)) {
      const value = readFileSync(file, "utf8").trim();
      if (/^\d+$/u.test(value)) return Number(value);
    }
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100);
  }
  fail("stub MCP server did not print a port");
}

async function main() {
  const dshExe = process.env.DSH_EXE;
  const dshBin = process.env.DSH_BIN;
  if ((dshExe === undefined) !== (dshBin === undefined)) fail("set both DSH_EXE and DSH_BIN, or neither");
  if (dshExe !== undefined && !existsSync(dshExe)) fail(`DSH_EXE does not exist: ${dshExe}`);
  // A normal Node cannot stat inside app.asar; the Electron runtime resolves it.
  if (dshBin !== undefined && !dshBin.includes(".asar") && !existsSync(dshBin)) fail(`DSH_BIN does not exist: ${dshBin}`);

  const base = path.join(tmpdir(), `dsh-spec-e2e-${process.pid}-${Date.now()}`);
  const home = path.join(base, "home");
  const workspace = path.join(base, "workspace");
  const requests = path.join(base, "requests.ndjson");
  const portFile = path.join(base, "port.txt");
  mkdirSync(home, { recursive: true });
  mkdirSync(path.join(workspace, ".specs"), { recursive: true });
  mkdirSync(path.join(workspace, ".omp-spec-kit"), { recursive: true });
  writeFileSync(path.join(workspace, ".specs", "spec.md"), "# Spec\n");
  writeFileSync(path.join(workspace, "README.md"), "# Readme\n");
  writeFileSync(
    path.join(workspace, ".omp-spec-kit", "project.json"),
    `${JSON.stringify({ schema: "omp-spec-kit/project-binding@1", project: "owner/project" }, null, 2)}\n`,
  );
  git(workspace, "init", "-q");
  git(workspace, "config", "user.email", "e2e@example.invalid");
  git(workspace, "config", "user.name", "DSH E2E");
  git(workspace, "remote", "add", "origin", "https://github.com/owner/project.git");
  git(workspace, "add", "-A");
  git(workspace, "commit", "-qm", "e2e fixture");
  const before = walk(workspace);
  const beforeStatus = git(workspace, "status", "--porcelain");

  const stub = spawn(process.execPath, [path.join(fixtureRoot, "stub-mcp.mjs")], {
    env: { ...process.env, E2E_LOG: requests, E2E_PORT_FILE: portFile, E2E_TOKEN: token },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let stubError = "";
  stub.stderr.on("data", (chunk) => { stubError += chunk.toString(); });

  let passed = false;
  try {
    const port = waitForPort(portFile);
    console.log(`dsh-e2e: stub registry on 127.0.0.1:${port}`);

    runDsh(["--profile", profileName, "--from-default-profile", "headless", "--dump-config"], { home });
    const tarball = packBundle(path.join(base, "pack"));
    runDsh(["plugin", "--profile", profileName, "add", tarball], { home });
    const dump = runDsh(["--profile", profileName, "--dump-config"], { home });
    for (const needle of [
      "- id: credentials",
      "disabled: false",
      "- id: mcp-omp-spec-kit",
      "serverName: omp-spec-kit",
      "transport: streamable-http",
      "inject:",
      "expandTemplates: true",
      "credential:OMP_SPEC_REGISTRY_URL",
      "- id: omp-spec-kit-gate",
      "- id: omp-spec-kit-session",
      "- id: omp-spec-kit-skills",
      "- id: omp-spec-kit-doctor",
    ]) {
      assert(dump.includes(needle), `composed profile is missing: ${needle}`);
    }

    const probeYml = path.join(base, "probe.yml");
    writeFileSync(
      probeYml,
      `- insert:\n    - id: dsh-e2e-probe\n      name: '${path.join(fixtureRoot, "probe.mjs").replaceAll("\\", "/")}'\n`,
    );

    const output = runDsh(
      ["--profile", profileName, "--patch", probeYml, "--json", "e2e"],
      {
        home,
        cwd: workspace,
        env: {
          OMP_SPEC_REGISTRY_URL: `http://127.0.0.1:${port}/mcp`,
          OMP_SPEC_REGISTRY_TOKEN: token,
          DSH_PERMISSION_MODE: "workspace-write",
        },
      },
    );
    const line = output.split(/\r?\n/u).find((entry) => entry.startsWith("E2E_RESULT "));
    if (line === undefined) {
      const failure = output.split(/\r?\n/u).find((entry) => entry.startsWith("E2E_FAIL "));
      fail(`probe produced no result${failure === undefined ? "" : `: ${failure}`}`);
    }
    const result = JSON.parse(line.slice("E2E_RESULT ".length));

    const expectedTools = SPEC_TOOLS.map((name) => `mcp__omp-spec-kit__${name}`).sort();
    assert(JSON.stringify(result.tools) === JSON.stringify(expectedTools), `tool sync mismatch: ${JSON.stringify(result.tools)}`);
    assert(result.skills.length === 3, `runtime skills missing: ${JSON.stringify(result.skills)}`);
    for (const skill of result.skills) {
      assert(skill.provider === "omp-spec-kit", `skill ${skill.name} provider is ${skill.provider}`);
      assert(typeof skill.base === "string" && skill.base.replaceAll("\\", "/").includes("omp-spec-kit/dsh/skills"), `skill ${skill.name} base is ${skill.base}`);
    }
    assert(result.denyRead.isError === true && result.denyRead.text.includes("SPEC_READ_REDIRECT"), "direct .specs read was not denied");
    assert(result.allowRead.isError === false, "ordinary read was denied");
    assert(
      result.denySpec.isError === true
        && result.denySpec.text.startsWith("Error: PROJECT_REQUIRED:")
        && result.denySpec.text.includes('"project": "owner/project"'),
      `missing PROJECT_REQUIRED with the legacy binding: ${JSON.stringify(result.denySpec)}`,
    );
    assert(
      result.allowSpec.isError === false && result.allowSpec.text.startsWith("stub:spec_catalog:"),
      `authenticated spec call did not reach the stub: ${JSON.stringify(result.allowSpec)}`,
    );

    const log = readFileSync(requests, "utf8").trim().split(/\r?\n/u).filter(Boolean).map((entry) => JSON.parse(entry));
    const calls = log.filter((entry) => {
      try {
        return JSON.parse(entry.body).method === "tools/call";
      } catch {
        return false;
      }
    });
    assert(calls.length > 0, "the stub saw no tools/call");
    assert(
      calls.every((entry) => entry.headers.authorization === `Bearer ${token}`),
      "a tools/call did not carry the bearer token",
    );

    const after = walk(workspace);
    const migratedPath = ".omp-spec-kit/project.json";
    assert(JSON.stringify(after) === JSON.stringify(before.filter((file) => file !== migratedPath)), `unexpected workspace changes: ${JSON.stringify({ before, after })}`);
    assert(beforeStatus === "", "fixture must start clean");
    assert(git(workspace, "status", "--porcelain") === `D ${migratedPath}`, "only the migrated binding may be removed");
    const configPath = process.platform === "win32"
      ? path.join(home, "AppData", "Roaming", "omp-spec-kit", "config.json")
      : process.platform === "darwin"
        ? path.join(home, "Library", "Application Support", "omp-spec-kit", "config.json")
      : path.join(home, ".config", "omp-spec-kit", "config.json");
    const config = JSON.parse(readFileSync(configPath, "utf8"));
    assert(config.repositories?.["github.com/owner/project"]?.project === "owner/project", "legacy project must be preserved in the isolated user config");
    assert(!existsSync(path.join(workspace, ".omp-spec-kit", "projects.json")), "the bundle wrote a binding into the workspace");

    passed = true;
    console.log("dsh-e2e: PASS");
    console.log(JSON.stringify({ tools: result.tools.length, skills: result.skills, calls: calls.length }, null, 2));
  } finally {
    stub.kill();
    if (stubError.trim() !== "") console.error(stubError.trim());
    if (passed) {
      rmSync(base, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    } else {
      console.error(`dsh-e2e: kept the failed run at ${base}`);
    }
  }
}

await main();
