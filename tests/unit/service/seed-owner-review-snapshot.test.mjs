import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { reviewDemo } from "../../../skills/spec-stack-setup/review-demo.mjs";

async function fixture(t, { mode = "normal", content = "# Example\n" } = {}) {
  const directory = await mkdtemp(path.join(tmpdir(), "omp-seed-review-"));
  t.after(() => rm(directory, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 }));
  await mkdir(path.join(directory, "demo"));
  await writeFile(path.join(directory, "demo", "spec.json"), JSON.stringify({ slug: "demo", bddCoverage: { schema: "test", outcomes: {}, scopes: {} } }));
  const digest = "a".repeat(64), sha = createHash("sha256").update(content).digest("hex");
  const calls = [], output = [];
  let prompts = 0;
  const mcp = { async callTool(request) {
    calls.push(request);
    const { name, arguments: args } = request;
    const ok = (data) => ({ structuredContent: { ok: true, data } });
    if (name === "spec_catalog") return ok({ specs: ["demo"] });
    if (name === "spec_claim" || name === "spec_release") return ok({});
    if (name === "spec_patch" && args.intent === "approveBddCoverage" && args.dryRun) return ok({
      outcome: "PREVIEW", baseGenerationSha256: "generation", baseSpecSnapshotSha256: digest,
      bddAuthority: { status: "missing" }, operations: [{ beforeSha256: "old", afterSha256: "new" }],
    });
    if (name === "spec_documents" && args.action === "list") return ok({ snapshot: "snapshot-a",
      snapshotDigest: mode === "different-preview" ? "b".repeat(64) : digest,
      files: [{ path: "FR.md", bytes: Buffer.byteLength(content), sha256: sha }] });
    if (name === "spec_documents" && args.action === "read") {
      if (mode === "raced" && args.snapshot) return { structuredContent: { ok: false,
        error: { code: "CONFLICT", causeCode: "SPEC_SNAPSHOT_MISMATCH", message: "snapshot changed" } } };
      return ok({ snapshot: args.snapshot, sha256: sha, totalBytes: Buffer.byteLength(content),
        startByte: 0, endByte: Buffer.byteLength(content), truncated: false, content });
    }
    throw new Error(`unexpected request ${name}`);
  } };
  return { directory, calls, output, mcp, ask: async () => { prompts++; return ""; }, get prompts() { return prompts; } };
}

test("owner review refuses a changed snapshot before asking for approval", async (t) => {
  const testCase = await fixture(t, { mode: "raced" });
  await assert.rejects(reviewDemo({ mcp: testCase.mcp, project: "demo/stack", templateDir: testCase.directory,
    ask: testCase.ask, write: (text) => testCase.output.push(text) }), /CONFLICT/u);
  const read = testCase.calls.find(({ name, arguments: args }) => name === "spec_documents" && args.action === "read");
  assert.equal(read.arguments.snapshot, "snapshot-a");
  assert.equal(testCase.prompts, 0);
  assert.equal(testCase.calls.some(({ name, arguments: args }) => name === "spec_patch" && args.dryRun === false), false);
});

test("owner review refuses documents from a different preview snapshot", async (t) => {
  const testCase = await fixture(t, { mode: "different-preview" });
  await assert.rejects(reviewDemo({ mcp: testCase.mcp, project: "demo/stack", templateDir: testCase.directory,
    ask: testCase.ask, write: (text) => testCase.output.push(text) }), /preview and document snapshot differ/u);
  assert.equal(testCase.prompts, 0);
  assert.equal(testCase.calls.some(({ name, arguments: args }) => name === "spec_documents" && args.action === "read"), false);
});

test("owner sees terminal control characters escaped and may defer without approval", async (t) => {
  const testCase = await fixture(t, { content: "# Example\n\u001b[2Jdanger\n" });
  const result = await reviewDemo({ mcp: testCase.mcp, project: "demo/stack", templateDir: testCase.directory,
    ask: testCase.ask, write: (text) => testCase.output.push(text) });
  assert.equal(result[0].status, "bdd-deferred");
  assert.match(testCase.output.join(""), /\\u001b\[2Jdanger/u);
  assert.doesNotMatch(testCase.output.join(""), /\u001b/u);
  assert.equal(testCase.calls.some(({ name, arguments: args }) => name === "spec_patch" && args.dryRun === false), false);
});
