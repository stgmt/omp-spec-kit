import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { access, cp, mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { test } from "node:test";
import { spawnMcpServer } from "./helpers/mcp-world.mjs";
import { removeTempRepo } from "./helpers/kernel-world.mjs";

const exec = promisify(execFile);
test("the built plugin exposes the same real MCP authoring behavior", async (t) => {
  const staged = await mkdtemp(path.join(tmpdir(), "omp-instructions-package-"));
  t.after(() => removeTempRepo(staged));
  await mkdir(path.join(staged, "scripts"));
  await mkdir(path.join(staged, "src"));
  await mkdir(path.join(staged, "plugins", "omp-spec-kit"), { recursive: true });
  await cp(path.resolve("package.json"), path.join(staged, "package.json"));
  await cp(path.resolve("scripts/build-plugin.mjs"), path.join(staged, "scripts", "build-plugin.mjs"));
  for (const tree of ["v0.1", "kernel", "adapters", "mcp", "authoring", "enforcement", "gate", "service"]) {
    await cp(path.resolve("src", tree), path.join(staged, "src", tree), { recursive: true });
  }
  await exec(process.execPath, [path.join(staged, "scripts", "build-plugin.mjs")], { cwd: staged });
  const serverPath = path.join(staged, "plugins", "omp-spec-kit", "dist", "mcp", "server.js");
  const childEnv = { ...process.env, OMP_INSTRUCTION_TEST_SERVER: serverPath };
  delete childEnv.NODE_TEST_CONTEXT;
  const run = await exec(process.execPath, ["--import", "./tests/helpers/isolate-git-env.mjs", "--test",
    "tests/instructions-mcp.test.mjs", "tests/instructions-task-example.test.mjs"], {
    cwd: process.cwd(), env: childEnv, maxBuffer: 1024 * 1024,
  });
  assert.match(run.stdout, /fail 0/u);

  const project = path.join(staged, "test-project");
  await mkdir(path.join(project, ".specs"), { recursive: true });
  let server = spawnMcpServer({ serverPath, root: project, cwd: project });
  const initialize = () => server.request("initialize", { protocolVersion: "2025-11-25", capabilities: {},
    clientInfo: { name: "package-version-test", version: "1" } });
  const call = async (name, args) => (await server.request("tools/call", { name, arguments: args })).result.structuredContent;
  await initialize();
  const input = { intent: "createSpec", requestId: "version-test", reason: "Test guide version",
    spec: "version-test", clientContext: "version-client", dryRun: true };
  const required = await call("spec_patch", input);
  assert.equal(required.error?.code, "INSTRUCTION_REQUIRED");
  const selector = required.error.requiredSelectors[0];
  const guideArgs = { view: "instruction", ...selector, spec: input.spec,
    clientContext: input.clientContext, snapshot: required.error.instructionSnapshot };
  const originalGuide = await call("spec_catalog", guideArgs);
  assert.equal(originalGuide.ok, true);
  const oldReceipt = originalGuide.data.receipt;
  const preview = await call("spec_patch", { ...input, instructionReceipts: [oldReceipt] });
  assert.equal(preview.data?.outcome, "PREVIEW");
  const oldPreview = preview.data.instructionPreview;
  await server.close();

  const guideFile = path.join(staged, "plugins", "omp-spec-kit", "dist", "authoring", "instruction-guides.js");
  const originalSource = await readFile(guideFile, "utf8");
  const revisedSource = originalSource.replace("omp-instruction-guides@1", "omp-instruction-guides@2")
    .replace("const COMMON = `", "const COMMON = `Updated guidance.\\n\\n");
  assert.notEqual(revisedSource, originalSource);
  await writeFile(guideFile, revisedSource);
  server = spawnMcpServer({ serverPath, root: project, cwd: project });
  await initialize();
  try {
    const newGuide = await call("spec_catalog", guideArgs);
    assert.equal(newGuide.ok, true);
    assert.notEqual(newGuide.data.guide.version, originalGuide.data.guide.version);
    assert.notEqual(newGuide.data.guide.sha256, originalGuide.data.guide.sha256);
    const stale = await call("spec_patch", { ...input, instructionReceipts: [oldReceipt], instructionPreview: oldPreview, dryRun: false });
    assert.equal(stale.error?.code, "CONFLICT");
    await assert.rejects(access(path.join(project, ".specs", input.spec)), { code: "ENOENT" });
    const refreshed = await call("spec_patch", { ...input, instructionReceipts: [newGuide.data.receipt] });
    assert.equal(refreshed.data?.outcome, "PREVIEW", JSON.stringify(refreshed.error));
  } finally { await server.close(); }
});
