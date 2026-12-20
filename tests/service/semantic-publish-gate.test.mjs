import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { test } from "node:test";
import { startService } from "../../src/service/index.js";
import { seedSpecBranch } from "./lib/spec-repo.mjs";
import { serviceKernelFixture } from "./lib/service-kernel-fixture.mjs";
import { startMigrationAuthMock } from "./lib/migration-http-auth.mjs";
import { isolateGitEnvironment } from "../helpers/git-env.mjs";
import { withDefaultReviewBrief } from "../helpers/review-brief.mjs";

const exec = promisify(execFile);
const project = "stgmt/alpha";
const spec = "spec-kernel";

test("hosted MCP reports a readable ACTIVE draft; background publication refuses without trusted review", async (t) => {
  isolateGitEnvironment();
  const base = await mkdtemp(path.join(tmpdir(), "spec-semantic-publication-"));
  const auth = await startMigrationAuthMock();
  let service;
  t.after(async () => {
    service?.sync?.stop();
    service?.store?.close?.();
    if (service?.server) {
      service.server.closeAllConnections?.();
      await new Promise((resolve) => service.server.close(resolve));
    }
    await auth.close();
    await rm(base, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
  });
  const bare = path.join(base, "specs.git");
  await exec("git", ["init", "--bare", "--initial-branch=main", bare]);
  const files = await serviceKernelFixture();
  files["README.md"] = "# Example\n\nStatus: ACTIVE\nVersion: 1.0.0\n";
  await seedSpecBranch(bare, { project, spec, files });
  const configPath = path.join(base, "config.json");
  await writeFile(configPath, JSON.stringify(auth.config(project, bare)));
  service = await startService({ configPath, cloneDir: path.join(base, "clone"), storeFile: path.join(base, "registry.db"), port: 0,
    identity: { name: "spec-bot", email: "bot@example.invalid" }, logger: () => {},
    env: { ...process.env, SPEC_REGISTRY_YT_URL: auth.url, SPEC_REGISTRY_YT_SERVICE_TOKEN: "service-token-0123456789", SPEC_REGISTRY_PROJECTION: "0" } });
  await auth.provision(`http://127.0.0.1:${service.server.address().port}`, [project]);
  const url = `http://127.0.0.1:${service.server.address().port}/mcp`;
  const call = async (name, args, token = auth.owner) => {
    args = withDefaultReviewBrief(args);
    const response = await fetch(url, { method: "POST", headers: { "content-type": "application/json", accept: "application/json, text/event-stream", authorization: `Bearer ${token}` },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }) });
    const body = await response.json();
    assert.ok(body.result?.structuredContent, JSON.stringify(body.error));
    return body.result.structuredContent;
  };
  const catalog = await call("spec_catalog", { view: "specs", project });
  assert.equal(catalog.ok, true);
  assert.ok(catalog.data.specs.includes(spec));
  const result = await service.publisher.publishSpec(project, spec);
  assert.equal(result.outcome, "rejected", JSON.stringify(result));
  assert.equal(result.code, "SEMANTIC_REVIEW_REQUIRED", JSON.stringify(result));
  assert.equal((await exec("git", ["tag", "-l"], { cwd: bare })).stdout.trim(), "");

  // Issue real owner decisions through the public MCP, rather than injecting
  // a synthetic trust record into the service store.
  const baseArgs = { intent: "reviewSemantic", project, spec, requestId: "review-for-publication",
    reason: "Review the specification for publication", clientContext: "owner-review" };
  const targets = await call("spec_patch", { ...baseArgs, dryRun: true });
  assert.equal(targets.data?.outcome, "REVIEW_TARGETS", JSON.stringify(targets.error));
  const decisions = targets.data.targets.map(({ id, sha256 }) => ({ id, sha256, decision: "accept", reason: "Owner reviewed the content" }));
  const input = { ...baseArgs, decisions };
  const required = await call("spec_patch", { ...input, dryRun: true });
  assert.equal(required.error?.code, "INSTRUCTION_REQUIRED", JSON.stringify(required.error));
  const receipts = [];
  for (const selector of required.error.requiredSelectors) {
    const guide = await call("spec_catalog", { view: "instruction", ...selector, project, spec,
      snapshot: required.error.instructionSnapshot, clientContext: baseArgs.clientContext });
    assert.equal(guide.ok, true, JSON.stringify(guide.error));
    receipts.push(guide.data.receipt);
  }
  const supplied = { ...input, instructionReceipts: receipts };
  const preview = await call("spec_patch", { ...supplied, dryRun: true });
  assert.equal(preview.data?.outcome, "PREVIEW", JSON.stringify(preview.error));
  const applied = await call("spec_patch", { ...supplied, instructionPreview: preview.data.instructionPreview, dryRun: false });
  assert.equal(applied.data?.outcome, "APPLIED", JSON.stringify(applied.error ?? applied.data));
  const afterReview = await service.publisher.publishSpec(project, spec);
  assert.ok(["published", "noop"].includes(afterReview.outcome), JSON.stringify(afterReview));
  assert.match((await exec("git", ["tag", "-l"], { cwd: bare })).stdout, /spec\/stgmt\/alpha\/spec-kernel\/1\.0\.0/u);

  // An out-of-band edit keeps the authentic section and its historical commit
  // ancestor, but must not make the changed content reviewed.
  const clone = path.join(base, "external-edit");
  await exec("git", ["clone", "--branch", `spec-${spec}`, bare, clone]);
  const readme = path.join(clone, ".specs", spec, "README.md");
  const requirement = path.join(clone, ".specs", spec, "FR.md");
  await writeFile(readme, (await readFile(readme, "utf8")).replace("Version: 1.0.0", "Version: 1.0.1"));
  await writeFile(requirement, `${await readFile(requirement, "utf8")}\nChanged behavior without review.\n`);
  await exec("git", ["-C", clone, "add", "."]);
  await exec("git", ["-C", clone, "-c", "user.name=external", "-c", "user.email=external@example.invalid", "commit", "-m", "unreviewed change"]);
  await exec("git", ["-C", clone, "push", "origin", `HEAD:refs/heads/spec-${spec}`]);
  await service.mounts.ensureRepo(project, { fetch: true, strict: true });
  const stale = await service.publisher.publishSpec(project, spec);
  assert.equal(stale.outcome, "rejected", JSON.stringify(stale));
  assert.equal(stale.code, "SEMANTIC_REVIEW_REQUIRED", JSON.stringify(stale));
  assert.doesNotMatch((await exec("git", ["tag", "-l"], { cwd: bare })).stdout, /1\.0\.1/u);
});
