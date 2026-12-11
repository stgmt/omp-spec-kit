import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { lstat, mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { promisify } from "node:util";
import { startService } from "../../src/service/index.js";
import { isolateGitEnvironment } from "../helpers/git-env.mjs";
import { seedDeliveryDemo } from "../helpers/delivery-demo.mjs";
import { assertDogfoodLineage } from "../e2e/lib/dogfood-lineage.mjs";
import { dogfoodFixtureSlugs } from "../e2e/lib/dogfood-video-context.mjs";
import { startMigrationAuthMock } from "./lib/migration-http-auth.mjs";

const exec = promisify(execFile);

test("typed roadmap fixture preserves both cross-spec chains and refuses a collision", { timeout: 300_000 }, async (t) => {
  isolateGitEnvironment();
  const tempParent = await realpath(tmpdir());
  const root = await mkdtemp(path.join(tempParent, "omp-lineage-http-"));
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
    const info = await lstat(root);
    assert.equal(info.isSymbolicLink(), false);
    assert.equal(info.isDirectory(), true);
    const actual = await realpath(root);
    assert.equal(path.dirname(actual), tempParent);
    assert.match(path.basename(actual), /^omp-lineage-http-[A-Za-z0-9]+$/u);
    await rm(actual, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
  });
  const id = randomBytes(16).toString("hex"), specs = dogfoodFixtureSlugs(id), project = "acme/gamma";
  const bare = path.join(root, "specs.git");
  await exec("git", ["init", "--bare", "--initial-branch=main", bare]);
  // An unrelated pre-existing branch is a preservation control.
  const control = `lineage-control-${id.slice(0, 16)}`;
  for (const [index, spec] of [control].entries()) {
    const work = path.join(root, `seed-${index}`), specDir = path.join(work, ".specs", spec);
    await mkdir(specDir, { recursive: true });
    await writeFile(path.join(work, ".spec-kit.json"), JSON.stringify({ schema: "omp-spec-kit/spec-binding@1",
      project, spec, repo: bare, branch: `spec-${spec}`, owner: "acme", createdAt: "2026-10-30T00:00:00.000Z" }));
    await writeFile(path.join(specDir, "README.md"), "# Existing demo fixture\n\nStatus: DRAFT\n");
    await writeFile(path.join(specDir, "FR.md"), "# Functional Requirements\n\n## FR-1: Existing fixture requirement\n\nA demo requirement.\n");
    await exec("git", ["-C", work, "init", "--initial-branch", `spec-${spec}`]);
    await exec("git", ["-C", work, "config", "user.email", "fixture@example.invalid"]);
    await exec("git", ["-C", work, "config", "user.name", "Fixture"]);
    await exec("git", ["-C", work, "add", "."]);
    await exec("git", ["-C", work, "commit", "-m", "seed fixture"]);
    await exec("git", ["-C", work, "push", bare, `HEAD:refs/heads/spec-${spec}`]);
  }
  const git = async (...args) => (await exec("git", ["--git-dir", bare, ...args])).stdout.trim();
  const controlHead = await git("rev-parse", `refs/heads/spec-${control}`);
  const configPath = path.join(root, "config.json");
  await writeFile(configPath, JSON.stringify(auth.config(project, bare)));
  service = await startService({ configPath, cloneDir: path.join(root, "clone"), storeFile: path.join(root, "registry.db"), port: 0,
    identity: { name: "fixture-bot", email: "fixture@example.invalid" }, logger: () => {},
    env: { ...process.env, SPEC_REGISTRY_YT_URL: auth.url, SPEC_REGISTRY_YT_SERVICE_TOKEN: "service-token-0123456789", SPEC_REGISTRY_PROJECTION: "0" } });
  const calls = [];
  const call = async (name, args) => {
    const response = await fetch(`http://127.0.0.1:${service.server.address().port}/mcp`, { method: "POST", headers: {
      "content-type": "application/json", accept: "application/json, text/event-stream", authorization: `Bearer ${auth.owner}`,
    }, body: JSON.stringify({ jsonrpc: "2.0", id: calls.length + 1, method: "tools/call", params: { name, arguments: args } }) });
    const frame = await response.json();
    assert.ok(frame.result?.structuredContent, JSON.stringify(frame.error ?? frame));
    calls.push({ name, args, result: frame.result.structuredContent });
    return frame.result.structuredContent;
  };
  // Use the same typed creation and explicit fixture-only BDD/semantic review
  // as the actual video, so cross-spec task admission does not rely on stubs.
  for (const spec of [specs.existing, specs.created]) {
    let childProof;
    const child = await seedDeliveryDemo({ call, project, spec, onCreated: (proof) => { childProof = proof; } });
    assert.deepEqual(child.pendingReviews, []);
    assert.equal(childProof?.spec, spec);
  }
  const originalHeads = await Promise.all([specs.existing, specs.created].map((spec) => git("rev-parse", `refs/heads/spec-${spec}`)));
  let creation;
  const result = await seedDeliveryDemo({ call, project, spec: specs.roadmap, onCreated: (proof) => { creation = proof; } });
  assert.deepEqual(result.pendingReviews, []);
  assert.equal(creation?.spec, specs.roadmap);
  const head = await git("rev-parse", `refs/heads/spec-${specs.roadmap}`);
  const tasks = await git("show", `spec-${specs.roadmap}:.specs/${specs.roadmap}/TASKS.md`);
  assert.match(tasks, new RegExp(`${specs.existing}:FR-1`, "u"));
  assert.match(tasks, new RegExp(`${specs.created}:FR-1`, "u"));
  const confirmed = calls.filter(({ name, args, result: row }) => name === "spec_patch" && args.spec === specs.roadmap && args.intent === "confirmTaskCreation" &&
    args.dryRun === false && row.data?.outcome === "APPLIED");
  assert.deepEqual(confirmed.map(({ args }) => args.entity).sort(), ["TASK-1", "TASK-2"]);
  assert.ok(confirmed.every(({ args }) => Array.isArray(args.instructionReceipts) && args.instructionReceipts.length > 0));
  const review = calls.find(({ name, args, result: row }) => name === "spec_patch" && args.spec === specs.roadmap && args.intent === "reviewSemantic" &&
    args.dryRun === false && row.data?.outcome === "APPLIED");
  assert.ok(review?.args.decisions.every(({ reason }) => reason.includes("generated delivery test fixture; not a user approval")));
  const board = await call("spec_graph", { project, view: "board", specSlugs: [] });
  assert.equal(board.ok, true, JSON.stringify(board.error));
  assertDogfoodLineage(board.data, specs);
  const beforeCollision = calls.length;
  let collisionProof;
  await assert.rejects(seedDeliveryDemo({ call, project, spec: specs.roadmap, onCreated: (proof) => { collisionProof = proof; } }),
    /refusing to approve an existing specification/u);
  assert.equal(collisionProof, undefined);
  assert.ok(!calls.slice(beforeCollision).some(({ name }) => name === "spec_patch" || name === "spec_branch"));
  assert.equal(await git("rev-parse", `refs/heads/spec-${specs.roadmap}`), head);
  assert.deepEqual(await Promise.all([specs.existing, specs.created].map((spec) => git("rev-parse", `refs/heads/spec-${spec}`))), originalHeads);
  assert.equal(await git("rev-parse", `refs/heads/spec-${control}`), controlHead);
});
