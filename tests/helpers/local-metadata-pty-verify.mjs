import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { spawnMcpServer } from "./mcp-world.mjs";

const [root] = process.argv.slice(2);
assert.ok(root && path.isAbsolute(root) && path.basename(root).startsWith("omp-local-metadata-owner-"));
const spec = "local-metadata", git = promisify(execFile);
const readme = await readFile(path.join(root, ".specs", spec, "README.md"), "utf8");
assert.match(readme, /^Status: ACTIVE\r?$/mu);
assert.match(readme, /^Version: 1\.2\.3\r?$/mu);
async function inspect(refs) {
  const server = spawnMcpServer({ serverPath: path.resolve("src/mcp/server.js"), root, cwd: root,
    env: { OMP_SPEC_KIT_APPROVED_COVERAGE_REFS: refs } });
  try {
    await server.request("initialize", { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "local-metadata-test", version: "1" } });
    return (await server.request("tools/call", { name: "spec_patch", arguments: {
      intent: "reviewSemantic", spec, reason: "Inspect the owner decision", requestId: "inspect-owner", dryRun: true,
    } })).result.structuredContent;
  } finally { await server.close(); }
}
const untrusted = await inspect("{}");
assert.equal(untrusted.data?.outcome, "REVIEW_TARGETS", JSON.stringify(untrusted));
assert.ok(untrusted.data.findings.length > 0, "an unconfigured worktree decision must not be trusted");
await git("git", ["add", ".specs"], { cwd: root });
await git("git", ["-c", "user.name=Owner", "-c", "user.email=owner@example.invalid", "-c", "commit.gpgsign=false",
  "commit", "--quiet", "-m", "Review normalized metadata"], { cwd: root });
const head = (await git("git", ["rev-parse", "HEAD"], { cwd: root })).stdout.trim();
const trusted = await inspect(JSON.stringify({ [spec]: head }));
assert.equal(trusted.data?.outcome, "REVIEW_TARGETS", JSON.stringify(trusted));
assert.deepEqual(trusted.data.findings, []);
process.stdout.write("Local PTY owner metadata review, immutable Git ref, and stdio MCP verification passed.\n");
