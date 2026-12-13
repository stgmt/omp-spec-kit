import assert from "node:assert/strict";
import { execFile as execFileCallback } from "node:child_process";
import { lstat, mkdtemp, mkdir, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { spawn } from "node:child_process";
import path from "node:path";
import { promisify } from "node:util";
import { createInterface } from "node:readline";
import { parseArgs } from "node:util";
import { writeStagedCorpus } from "../tests/helpers/kernel-world.mjs";
import { ALL_TOOL_NAMES, runToolE2E, prepareToolE2EFixtures } from "../tests/helpers/tool-e2e.mjs";

const execFile = promisify(execFileCallback);
const repositoryRoot = path.resolve(import.meta.dirname, "..");
const EXPECTED_TOOLS = Object.freeze([...ALL_TOOL_NAMES].sort());

const { values } = parseArgs({ options: { archive: { type: "string" } }, strict: true });
if (!values.archive) throw new Error("--archive is required");
const expectedTools = EXPECTED_TOOLS;
const archivePath = path.resolve(values.archive);
const tempRoot = await mkdtemp(path.join(tmpdir(), "omp-spec-kit-release-smoke-"));
const packageRoot = path.join(tempRoot, "package");
const projectRoot = path.join(tempRoot, "project");
let outsideRoot = null;

async function checkedTempRoot() {
  const info = await lstat(tempRoot);
  assert.equal(info.isSymbolicLink(), false, "smoke cleanup root must not be a link");
  assert.equal(info.isDirectory(), true, "smoke cleanup root must be a directory");
  const resolved = await realpath(tempRoot);
  const tempParent = await realpath(tmpdir());
  assert.equal(path.dirname(resolved), tempParent, "smoke cleanup root must be inside the real temporary directory");
  assert.match(path.basename(resolved), /^omp-spec-kit-release-smoke-[A-Za-z0-9]+$/u, "unexpected smoke cleanup root");
  return resolved;
}

async function cleanupSmoke() {
  if (outsideRoot) {
    const root = await checkedTempRoot();
    const info = await lstat(outsideRoot).catch((error) => {
      if (error?.code === "ENOENT") return null;
      throw error;
    });
    if (info) {
      assert.equal(info.isSymbolicLink(), false, "smoke outside fixture must not be a link");
      assert.equal(info.isDirectory(), true, "smoke outside fixture must be a directory");
      const outside = await realpath(outsideRoot);
      assert.equal(outside, path.join(root, "project-outside"), "smoke outside fixture must be the expected child");
      await rm(outside, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
    }
  }
  // fs.rm removes nested symlinks/junctions themselves without following them.
  const root = await checkedTempRoot();
  await rm(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
}

function createArchiveClient(command, args, cwd, env) {
  const child = spawn(command, args, { cwd, env, stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
  const stderr = [];
  child.stderr.setEncoding("utf8");
  child.stderr.on("data", (chunk) => stderr.push(chunk));
  const pending = [];
  const unsolicited = [];
  let nextId = 0;
  const lineReader = createInterface({ input: child.stdout });
  lineReader.on("line", (line) => {
    let frame;
    try { frame = JSON.parse(line); } catch { unsolicited.push(line); return; }
    const waiter = pending.shift();
    if (waiter) waiter.resolve(frame);
    else unsolicited.push(frame);
  });
  function send(method, params) {
    const id = ++nextId;
    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error(`MCP response timeout; stderr=${stderr.join("")}`)), 30000);
      pending.push({ resolve: (frame) => { clearTimeout(timeout); resolve(frame); }, reject });
      child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
    });
  }
  async function close() {
    lineReader.close();
    if (child.stdin.writable) child.stdin.end();
    await new Promise((resolve) => child.once("exit", resolve));
  }
  return { child, send, close, unsolicited };
}

let client;
// The packaged .mcp.json declares the hosted registry endpoint. Independently
// smoke the packaged stdio entrypoint from the extracted archive, without a shell.
const PLUGIN_ROOT_PLACEHOLDER = "$" + "{CLAUDE_PLUGIN_ROOT}";
const SERVER_ENTRY = ["dist", "mcp", "server.js"];
const serverEntryPath = path.join(packageRoot, ...SERVER_ENTRY);
try {
  await mkdir(packageRoot, { recursive: true });
  await mkdir(projectRoot, { recursive: true });
  await writeStagedCorpus(projectRoot, repositoryRoot);
  await prepareToolE2EFixtures(projectRoot);
  outsideRoot = path.join(path.dirname(projectRoot), path.basename(projectRoot) + "-outside");
  await mkdir(outsideRoot, { recursive: true });
  await mkdir(path.join(projectRoot, ".omp-spec-kit", "containment"), { recursive: true });
  await writeFile(path.join(outsideRoot, "secret.md"), "outside secret", "utf8");
  await writeFile(path.join(outsideRoot, "secret.bin"), Buffer.from("outside-bytes", "utf8"));
  await symlink(outsideRoot, path.join(projectRoot, ".omp-spec-kit", "containment", "outside-link"), "junction");
  const env = { ...process.env };
  delete env.OMP_SPEC_KIT_STAGE;
  delete env.OMP_SPEC_KIT_PACKAGE_ROOT;
  delete env.OMP_SPEC_KIT_ROOT;
  await execFile("tar", ["-xf", path.basename(archivePath), "-C", packageRoot], { cwd: path.dirname(archivePath) });
  const packageManifest = JSON.parse(await readFile(path.join(packageRoot, "package.json"), "utf8"));
  const mcpConfig = JSON.parse(await readFile(path.join(packageRoot, ".mcp.json"), "utf8"));
  const declaredServer = mcpConfig?.mcpServers?.[packageManifest.name];
  assert.equal(declaredServer?.type, "http", "the archived .mcp.json must declare the registry endpoint");
  assert.equal(declaredServer?.url, "${OMP_SPEC_REGISTRY_URL}", "the archived .mcp.json must take the endpoint from the environment");
  assert.equal(declaredServer?.headers?.Authorization, "Bearer ${OMP_SPEC_REGISTRY_TOKEN}", "the archived .mcp.json must take the token from the environment");
  assert.deepEqual(Object.keys(declaredServer?.headers ?? {}), ["Authorization"], "the archived .mcp.json carries no connection-wide project");
  assert.equal(declaredServer?.command, undefined, "the archive must not ship a stdio launch");
  const start = () => createArchiveClient(process.execPath, [serverEntryPath], projectRoot, env);
  client = start();
  const initialize = await client.send("initialize", { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "release-archive-smoke", version: "1" } });
  assert.equal(initialize.error, undefined, JSON.stringify(initialize));
  const listed = await client.send("tools/list", {});
  const toolNames = listed.result.tools.map((tool) => tool.name).sort();
  assert.deepEqual(toolNames, expectedTools, "the archived server must expose the single 9-tool surface");

  {
    const listTools = async () => client.send("tools/list", {});
    const callTool = async (name, arguments_) => {
      const response = await client.send("tools/call", { name, arguments: arguments_ });
      assert.equal(response.error, undefined, JSON.stringify(response));
      return response;
    };
    await runToolE2E({
      listTools,
      callTool,
      projectRoot,
      repositoryRoot,
    });
  }
  assert.equal(client.unsolicited.length, 0, "the archived server must not emit unsolicited stdout frames");
  console.log(JSON.stringify({ result: "passed", packageVersion: packageManifest.version, toolCount: toolNames.length, toolNames }));
} finally {
  if (client) await client.close().catch(() => {});
  await cleanupSmoke();
}
