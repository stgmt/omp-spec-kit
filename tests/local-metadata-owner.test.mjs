import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { readFile, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { test } from "node:test";
import { promisify } from "node:util";
import { removeTempRepo } from "./helpers/kernel-world.mjs";
import { createMetadataFixture, metadataOriginal as original, metadataSpec as spec } from "./helpers/local-metadata-pty-fixture.mjs";
import { spawnMcpServer } from "./helpers/mcp-world.mjs";
import { patchWithMcpInstructions } from "./helpers/instruction-client.mjs";

const exec = promisify(execFile);
const command = path.resolve("src/mcp/review-owner.js");
async function fixture(t) {
  const root = await createMetadataFixture();
  t.after(() => removeTempRepo(root));
  return root;
}

async function session(root, refs, run) {
  const server = spawnMcpServer({ serverPath: path.resolve("src/mcp/server.js"), root, cwd: root,
    env: { OMP_SPEC_KIT_APPROVED_COVERAGE_REFS: refs } });
  try {
    await server.request("initialize", { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "local-metadata-test", version: "1" } });
    const call = async (name, args) => (await server.request("tools/call", { name, arguments: args })).result.structuredContent;
    const patch = (args) => patchWithMcpInstructions(`${root}\0${refs}`, call, args);
    return await run(patch, call);
  } finally { await server.close(); }
}

function interactive(root, answer, beforeConfirm = null) {
  const quote = (value) => `'${value.replace(/'/gu, "'\\''")}'`;
  const shellCommand = [process.execPath, command, "--spec", spec, "--normalize-metadata"].map(quote).join(" ");
  const child = spawn("script", ["-q", "-e", "-c", shellCommand, "/dev/null"], { cwd: root, stdio: ["pipe", "pipe", "pipe"] });
  let output = "", scanned = 0;
  child.stderr.on("data", (chunk) => { output += chunk.toString("utf8"); });
  child.stdout.on("data", (chunk) => {
    output += chunk.toString("utf8");
    for (;;) {
      const rest = output.slice(scanned);
      const prompts = [
        { text: "Accept [a], reject [r], skip [s]:", reply: `${answer}\n` },
        { text: "Reason for this decision:", reply: "Synthetic fixture reviewed\n" },
        { text: "Type REVIEW to confirm:", reply: "REVIEW\n" },
      ].map((item) => ({ ...item, index: rest.indexOf(item.text) })).filter((item) => item.index >= 0).sort((a, b) => a.index - b.index);
      if (!prompts.length) break;
      const prompt = prompts[0];
      scanned += prompt.index + prompt.text.length;
      if (prompt.text === "Type REVIEW to confirm:" && beforeConfirm) {
        Promise.resolve(beforeConfirm()).then(() => child.stdin.write(prompt.reply), (error) => { output += String(error); child.kill(); });
      } else child.stdin.write(prompt.reply);
    }
  });
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => { child.kill(); reject(new Error("Interactive metadata review timed out")); }, 90_000);
    child.once("error", reject);
    child.once("exit", (code) => { clearTimeout(timeout); resolve({ code, output }); });
  });
}

test("local metadata owner command refuses a noninteractive caller", async () => {
  await assert.rejects(exec(process.execPath, [command, "--spec", spec, "--normalize-metadata"]),
    (error) => /interactive terminal/u.test(error.stderr));
});

test("local owner reviews the exact normalized ACTIVE snapshot before stdio MCP trusts it",
  { skip: process.platform === "win32" ? "Windows PTY is exercised separately using the real terminal" : false }, async (t) => {
    const root = await fixture(t);
    const readmePath = path.join(root, ".specs", spec, "README.md");
    await session(root, "{}", async (patch) => {
      const refused = await patch({ intent: "setSpecStatus", spec, status: "active", requestId: "untrusted-normalization", reason: "Require owner", dryRun: false });
      assert.equal(refused.error?.causeCode, "SPEC_METADATA_OWNER_REQUIRED", JSON.stringify(refused));
    });
    const denied = await interactive(root, "r");
    assert.notEqual(denied.code, 0, denied.output);
    assert.match(denied.output, /Accept every target/u);
    assert.deepEqual(await readFile(readmePath), Buffer.from(original));
    const addedPath = path.join(root, ".specs", spec, "FR.md");
    const raced = await interactive(root, "a", () => writeFile(addedPath, "# Requirements\n\nConcurrent draft.\n"));
    assert.notEqual(raced.code, 0, raced.output);
    assert.match(raced.output, /snapshot changed/iu);
    assert.deepEqual(await readFile(readmePath), Buffer.from(original));
    await unlink(addedPath);
    const accepted = await interactive(root, "a");
    assert.equal(accepted.code, 0, accepted.output);
    assert.match(accepted.output, /Original README SHA-256:/u);
    assert.match(accepted.output, /Proposed README SHA-256:/u);
    const result = (await readFile(readmePath, "utf8"));
    assert.match(result, /^Status: ACTIVE\r?$/mu);
    assert.match(result, /^Version: 1\.2\.3\r?$/mu);
    assert.match(result, /A reviewed example\./u);
    await exec("git", ["add", ".specs"], { cwd: root });
    await exec("git", ["-c", "user.name=Owner", "-c", "user.email=owner@example.invalid", "-c", "commit.gpgsign=false",
      "commit", "--quiet", "-m", "Review normalized metadata"], { cwd: root });
    const head = (await exec("git", ["rev-parse", "HEAD"], { cwd: root })).stdout.trim();
    await session(root, JSON.stringify({ [spec]: head }), async (_patch, call) => {
      const inspected = await call("spec_patch", { intent: "reviewSemantic", spec, reason: "Inspect trusted result", requestId: "read-owner-review", dryRun: true });
      assert.equal(inspected.data?.outcome, "REVIEW_TARGETS", JSON.stringify(inspected));
      assert.deepEqual(inspected.data.findings, []);
    });
  });
