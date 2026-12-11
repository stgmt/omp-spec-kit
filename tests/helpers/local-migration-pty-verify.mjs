// Verify an owner-operated synthetic local review through the real stdio MCP.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { spawnMcpServer } from "./mcp-world.mjs";
import { patchWithMcpInstructions } from "./instruction-client.mjs";

const [root, commit] = process.argv.slice(2);
assert.ok(root && /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/u.test(commit ?? ""));
const input = JSON.parse(await readFile(path.join(root, "migration-proposal.json"), "utf8"));
const expectedMissingApproval = input.operations.some((operation) => operation.document === "README.md") ? "PATH_FORBIDDEN" : "SEMANTIC_REVIEW_REQUIRED";
const git = promisify(execFile);
const originalHead = (await git("git", ["rev-parse", "HEAD"], { cwd: root })).stdout.trim();
const sourceBefore = await readFile(path.join(root, ".specs", input.spec, `${input.spec}.feature`), "utf8");
const originalStatus = (await git("git", ["status", "--porcelain=v1", "--untracked-files=all"], { cwd: root })).stdout;
assert.equal(originalStatus.trim(), "?? migration-proposal.json");
const refs = (await git("git", ["for-each-ref", "--format=%(objectname)", `refs/omp-spec-kit/reviews/${input.spec}/`], { cwd: root })).stdout.trim().split(/\r?\n/u);
assert.ok(refs.includes(commit));
const reviewedHead = (await git("git", ["rev-parse", `${commit}^`], { cwd: root })).stdout.trim();
assert.equal(reviewedHead, originalHead);

async function session(refsEnv, run) {
  const server = spawnMcpServer({ serverPath: path.resolve("src/mcp/server.js"), root, cwd: root,
    env: { OMP_SPEC_KIT_APPROVED_COVERAGE_REFS: refsEnv } });
  try {
    await server.request("initialize", { protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "local-owner-e2e", version: "1" } });
    const call = async (name, args) => (await server.request("tools/call", { name, arguments: args })).result.structuredContent;
    const patch = (args) => patchWithMcpInstructions(`${root}\0${refsEnv}`, call, args);
    await run(patch, call);
  } finally { await server.close(); }
}

await session("{}", async (patch) => {
  const denied = await patch({ ...input, dryRun: true });
  assert.equal(denied.error?.code, expectedMissingApproval, JSON.stringify(denied));
});
await session(JSON.stringify({ [input.spec]: commit }), async (patch, call) => {
  const changed = { ...input, fieldDecisions: input.fieldDecisions.map((decision, index) => index ? decision : { ...decision, reason: "Different owner decision" }) };
  const denied = await patch({ ...changed, dryRun: true });
  assert.equal(denied.error?.code, expectedMissingApproval, JSON.stringify(denied));
  const preview = await patch({ ...input, dryRun: true });
  assert.equal(preview.data?.outcome, "PREVIEW", JSON.stringify(preview));
  const applied = await patch({ ...input, expectedProposalHash: preview.data.proposalHash, dryRun: false });
  assert.equal(applied.data?.outcome, "APPLIED", JSON.stringify(applied));
  const after = await call("spec_documents", { action: "read", spec: input.spec, doc: `${input.spec}-user-stories.feature` });
  assert.equal(after.ok, true, JSON.stringify(after));
  assert.match(after.data.content, /@spec-ready/u);
});
assert.equal((await git("git", ["rev-parse", "HEAD"], { cwd: root })).stdout.trim(), originalHead);
assert.ok(sourceBefore.includes("@spec-ready"));
process.stdout.write("Local TTY owner review → immutable Git ref → exact stdio MCP migration passed; changed decision rejected.\n");
