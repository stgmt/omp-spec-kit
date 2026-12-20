import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { test } from "node:test";
import { seedSpecBranch } from "./lib/spec-repo.mjs";
import { startMigrationAuthMock } from "./lib/migration-http-auth.mjs";
import { isolateGitEnvironment } from "../helpers/git-env.mjs";
import { withDefaultReviewBrief } from "../helpers/review-brief.mjs";

const exec = promisify(execFile);
const project = "stgmt/alpha", spec = "jsonl-shared-review";

function nextMessage(child, type) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => done(new Error(`Timed out waiting for child ${type}`)), 30000);
    const onMessage = (message) => {
      if (message.type === "error") done(new Error(message.message));
      else if (message.type === type) done(null, message);
    };
    const onExit = (code) => done(new Error(`Child exited before ${type}: ${code}`));
    function done(error, value) {
      clearTimeout(timer); child.off("message", onMessage); child.off("exit", onExit);
      if (error) reject(error); else resolve(value);
    }
    child.on("message", onMessage); child.on("exit", onExit);
  });
}

test("separate hosted processes sharing JSONL block a pending decision and observe a later rejection", async (t) => {
  isolateGitEnvironment();
  const base = await mkdtemp(path.join(tmpdir(), "semantic-jsonl-http-"));
  const auth = await startMigrationAuthMock();
  const children = [];
  t.after(async () => {
    for (const child of children) {
      if (child.connected) { child.send({ type: "resume" }); child.send({ type: "stop" }); }
      if (child.exitCode === null) await new Promise((resolve) => {
        const timer = setTimeout(() => { child.kill(); resolve(); }, 10000);
        child.once("exit", () => { clearTimeout(timer); resolve(); });
      });
    }
    await auth.close();
    await rm(base, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
  });
  const bare = path.join(base, "specs.git");
  await exec("git", ["init", "--bare", "--initial-branch=main", bare]);
  await seedSpecBranch(bare, { project, spec, files: {
    "README.md": "# JSONL review\n\nStatus: DRAFT\n",
    "FR.md": "# Requirements\n\n## FR-1: Preview\n\nShow a preview.\n",
    [`${spec}-user-stories.feature`]: "Feature: Stories\n",
    [`${spec}-use-cases.feature`]: "Feature: Cases\n",
  } });
  const configPath = path.join(base, "config.json");
  await writeFile(configPath, JSON.stringify(auth.config(project, bare)));
  async function start(name) {
    const child = spawn(process.execPath, ["--experimental-sqlite", path.resolve("tests/service/lib/authority-http-child.mjs")],
      { stdio: ["ignore", "ignore", "pipe", "ipc"] });
    children.push(child);
    const ready = nextMessage(child, "ready");
    child.send({ type: "start", options: { configPath, cloneDir: path.join(base, name, "clone"), storeFile: path.join(base, "registry.db"),
      identity: { name: "spec-bot", email: "bot@example.invalid" }, env: {
        SPEC_REGISTRY_STORE_DRIVER: "jsonl", SPEC_REGISTRY_YT_URL: auth.url,
        SPEC_REGISTRY_YT_SERVICE_TOKEN: "service-token-0123456789", SPEC_REGISTRY_PROJECTION: "0", SPEC_REGISTRY_FETCH_TTL_MS: "0",
      } } });
    const result = await ready;
    assert.equal(result.driver, "jsonl");
    return { child, url: `http://127.0.0.1:${result.port}/mcp` };
  }
  const first = await start("first"), second = await start("second");
  async function call(server, name, args) {
    args = withDefaultReviewBrief(args);
    const response = await fetch(server.url, { method: "POST",
      headers: { "content-type": "application/json", accept: "application/json, text/event-stream", authorization: `Bearer ${auth.owner}` },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }) });
    const body = await response.json();
    assert.ok(body.result?.structuredContent, JSON.stringify(body.error));
    return body.result.structuredContent;
  }
  async function prepare(server, requestId, decision) {
    const input = { intent: "reviewSemantic", project, spec, requestId, reason: "Owner reviews the draft", clientContext: requestId };
    const listing = await call(server, "spec_patch", { ...input, dryRun: true });
    assert.equal(listing.data?.outcome, "REVIEW_TARGETS", JSON.stringify(listing));
    const targets = decision === "reject" ? listing.data.targets.filter(({ id }) => id === `${spec}:FR-1`) : listing.data.targets;
    const args = { ...input, decisions: targets.map(({ id, sha256 }) => ({ id, sha256, decision, reason: `Owner ${decision}` })) };
    const required = await call(server, "spec_patch", { ...args, dryRun: true });
    assert.equal(required.error?.code, "INSTRUCTION_REQUIRED", JSON.stringify(required));
    const receipts = [];
    for (const selector of required.error.requiredSelectors) {
      const guide = await call(server, "spec_catalog", { view: "instruction", ...selector, project, spec,
        snapshot: required.error.instructionSnapshot, clientContext: requestId });
      assert.equal(guide.ok, true, JSON.stringify(guide));
      receipts.push(guide.data.receipt);
    }
    const supplied = { ...args, instructionReceipts: receipts };
    const preview = await call(server, "spec_patch", { ...supplied, dryRun: true });
    assert.equal(preview.data?.outcome, "PREVIEW", JSON.stringify(preview));
    return { ...supplied, instructionPreview: preview.data.instructionPreview, dryRun: false };
  }
  const accept = await prepare(first, "first-accept", "accept");
  const armed = nextMessage(first.child, "armed");
  first.child.send({ type: "pause-semantic-confirm" });
  await armed;
  const paused = nextMessage(first.child, "paused");
  const inFlight = call(first, "spec_patch", accept);
  await paused;
  const rejectWhilePending = await prepare(second, "second-pending-reject", "reject");
  const blocked = await call(second, "spec_patch", rejectWhilePending);
  assert.equal(blocked.error?.causeCode, "SEMANTIC_REVIEW_BUSY", JSON.stringify(blocked));
  first.child.send({ type: "resume" });
  const applied = await inFlight;
  assert.equal(applied.data?.outcome, "APPLIED", JSON.stringify(applied));
  const reject = await prepare(second, "second-reject", "reject");
  const rejected = await call(second, "spec_patch", reject);
  assert.equal(rejected.data?.outcome, "APPLIED", JSON.stringify(rejected));
  const listing = await call(first, "spec_patch", { intent: "reviewSemantic", project, spec, requestId: "observe-rejection",
    reason: "Inspect the decision from the other service", clientContext: "observe", dryRun: true });
  assert.equal(listing.data?.outcome, "REVIEW_TARGETS", JSON.stringify(listing));
  assert.ok(listing.data.findings.some(({ id, reason }) => id === `${spec}:FR-1` && reason === "rejected"), JSON.stringify(listing));
});
