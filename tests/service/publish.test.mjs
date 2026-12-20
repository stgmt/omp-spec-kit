import { callTool as baseCallTool, rpc } from "./lib/scoped-service.mjs";
import { applyGuidedPatch, prepareGuidedPatch } from "../../src/mcp/guided-client.js";
import { serviceKernelFixture, copyServiceKernelFixture } from "./lib/service-kernel-fixture.mjs";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { after, describe, it } from "node:test";
import { startService } from "../../src/service/index.js";
import { RequestScope } from "../../src/service/scope.js";
import { loadLiveFixture } from "../e2e/lib/live-fixture.mjs";
import { seedSpecBranch } from "./lib/spec-repo.mjs";

const execFileAsync = promisify(execFile);
const IDENTITY = { name: "spec-bot", email: "bot@example.invalid" };
const SPEC_KEY = "stgmt/alpha/spec-kernel";
const SPEC_BRANCH = "spec-spec-kernel";
const servers = [];
const services = [];
const tempDirs = [];
let ownerToken = null;
let currentService = null;
let lastFixturePublish = null;
after(async () => {
  for (const service of services) {
    service.sync?.stop();
    service.store?.close?.();
  }
  await Promise.all(servers.map((server) => new Promise((resolve) => server.close(resolve))));
  await Promise.all(tempDirs.map((dir) => rm(dir, { recursive: true, force: true }).catch(() => {})));
});

async function tempDir(prefix) {
  const dir = await mkdtemp(path.join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

async function git(cwd, args) {
  return (await execFileAsync("git", args, { cwd })).stdout.trim();
}

async function cloneSpec(bare, dir) {
  await execFileAsync("git", ["clone", bare, dir]);
  await git(dir, ["checkout", "-B", SPEC_BRANCH, `origin/${SPEC_BRANCH}`]);
}

async function setup({ syncIntervalMs = 0 } = {}) {
  const fixture = await loadLiveFixture();
  const base = await tempDir("spec-publish-");
  const bare = path.join(base, "specs.git");
  await execFileAsync("git", ["init", "--bare", "--initial-branch=main", bare]);
  await seedSpecBranch(bare, { project: "stgmt/alpha", spec: "spec-kernel", files: await serviceKernelFixture() });

  const configPath = await fixture.writeServiceConfig(bare);
  const service = await startService({ configPath, cloneDir: path.join(base, "clone"), port: 0, identity: IDENTITY, logger: () => {}, syncIntervalMs });
  currentService = service;
  servers.push(service.server);
  services.push(service);
  const api = `http://127.0.0.1:${service.server.address().port}`;
  await fixture.activateService({ api, projects: ["stgmt/alpha"] });
  ownerToken = await fixture.userToken("carol");
  const worktree = await service.mounts.worktreeFor("stgmt/alpha", "spec-kernel");
  return {
    fixture,
    service,
    bare,
    cloneDir: worktree.cwd,
    url: `${api}/mcp`,
    tokens: { alice: await fixture.userToken("alice") },
  };
}

async function reviewCurrent(url, token, topic = null) {
  const call = async (tool, input) => {
    const { status, json } = await rpc(url, token, { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: tool, arguments: input } });
    if (!json?.result) throw new Error(`review tool call failed (${status}): ${JSON.stringify(json).slice(0, 200)}`);
    return json.result.structuredContent;
  };
  const request = { intent: "reviewSemantic", project: "stgmt/alpha", spec: "spec-kernel", ...(topic ? { topic } : {}),
    requestId: `publish-owner-review-${randomUUID()}`, reason: "Fixture owner reviews the publishable content" };
  const inspected = await call("spec_patch", { ...request, dryRun: true });
  if (inspected.data?.outcome !== "REVIEW_TARGETS") return;
  const missing = new Set(inspected.data.findings.map(({ id }) => id));
  const decisions = inspected.data.targets.filter(({ id }) => missing.has(id)).map(({ id, sha256 }) => ({
    id, sha256, decision: "accept", reason: "Fixture owner reviewed this exact publishable target" }));
  if (decisions.length === 0) return;
  const prepared = await prepareGuidedPatch(call, { ...request, decisions });
  const applied = await applyGuidedPatch(call, prepared);
  if (applied.ok !== true || applied.data?.outcome !== "APPLIED") throw new Error(JSON.stringify(applied.error ?? applied.data));
}

async function patchThroughReviewedTopic(url, token, args) {
  const topic = `publish-fixture-${randomUUID().slice(0, 8)}`;
  const created = await baseCallTool(url, ownerToken, "spec_branch", {
    action: "create", project: "stgmt/alpha", spec: "spec-kernel", topic, requestId: `create-${topic}`,
  });
  if (created.structuredContent?.ok !== true) throw new Error(JSON.stringify(created.structuredContent?.error ?? created.structuredContent));
  const applied = await baseCallTool(url, ownerToken, "spec_patch", { ...args, topic, requestId: `${args.requestId}-${topic}` });
  if (applied.structuredContent?.data?.outcome !== "APPLIED") throw new Error(`topic patch failed: ${JSON.stringify(applied.structuredContent?.error ?? applied.structuredContent)}`);
  await reviewCurrent(url, ownerToken, topic);
  const merged = await baseCallTool(url, ownerToken, "spec_branch", {
    action: "merge", project: "stgmt/alpha", spec: "spec-kernel", topic,
    requestId: `merge-${topic}`, transferReviews: true,
  });
  if (merged.structuredContent?.ok !== true) throw new Error(JSON.stringify(merged.structuredContent?.error ?? merged.structuredContent));
  // The topic patch is applied canonically by the merge; expose the same
  // APPLIED shape as the direct patch would have produced.
  return applied;
}

async function callTool(url, token, name, args, headers = {}) {
  let result = await baseCallTool(url, token, name, args, headers);
  if (name === "spec_patch" && args?.dryRun === false && result.structuredContent?.error?.code === "SEMANTIC_REVIEW_REQUIRED") {
    // Changing canonical ACTIVE content or its lifecycle requires the real
    // owner-reviewed work-topic flow: patch the topic, review it, then merge.
    result = await patchThroughReviewedTopic(url, token, args);
  }
  if (name === "spec_patch" && args?.dryRun === false && result.structuredContent?.data?.outcome === "APPLIED") {
    await reviewCurrent(url, ownerToken);
    // The write path attempted publication before this post-write owner review
    // existed. Re-run the real publication pipeline with the current review.
    lastFixturePublish = await currentService.publisher.publishSpec("stgmt/alpha", "spec-kernel").catch((error) => ({ error: String(error) }));
  }
  return result;
}

function patchArgs(overrides = {}) {
  return {
    intent: "patch",
    spec: "spec-kernel",
    reason: "publish test",
    dryRun: false,
    operations: [{ kind: "insert_at_eof", document: "README.md", text: "\nStatus: ACTIVE\nVersion: 1.0.0\n" }],
    requestId: "p1",
    ...overrides,
  };
}

async function flipActive(url, token, version) {
  await reviewCurrent(url, ownerToken);
  const current = await callTool(url, token, "spec_documents", { action: "read", spec: "spec-kernel", doc: "README.md", readForEdit: true });
  assert.equal(current.structuredContent?.data?.content !== undefined, true, JSON.stringify(current.structuredContent?.error));
  let content = current.structuredContent.data.content;
  if (!/^Status: /mu.test(content)) content = content.replace(/^(#[^\r\n]*\r?\n)/u, `$1\nStatus: DRAFT\nVersion: ${version}\n`);
  else if (/^Version: /mu.test(content)) content = content.replace(/^Version: .*$/mu, `Version: ${version}`);
  else content = content.replace(/^Status: [^\r\n]*\r?\n/mu, (line) => `${line}Version: ${version}\n`);
  const versioned = await callTool(url, token, "spec_patch", patchArgs({
    operations: [{ kind: "replace_document", document: "README.md", content }],
    requestId: `version-${version}`,
  }));
  assert.equal(versioned.structuredContent.data.outcome, "APPLIED", JSON.stringify(versioned.structuredContent.error));
  await reviewCurrent(url, ownerToken);
  const result = await callTool(url, token, "spec_patch", {
    intent: "setSpecStatus", project: "stgmt/alpha", spec: "spec-kernel", status: "active",
    reason: "Fixture owner activates the reviewed version", requestId: `flip-${version}`, dryRun: false,
  });
  assert.equal(result.isError, false, JSON.stringify(result.structuredContent?.error ?? result.structuredContent?.data?.error ?? {}));
  assert.equal(result.structuredContent.data.outcome, "APPLIED");
}

const TAG = "spec/stgmt/alpha/spec-kernel";

describe("publish pipeline (TASK-9): ACTIVE → immutable tag + ledger", () => {
  it("tags and ledgers a spec flipped to ACTIVE, and is a no-op on repeat", async () => {
    const { bare, service, url, tokens } = await setup();
    await flipActive(url, tokens.alice, "1.0.0");

    const head = await git(bare, ["rev-parse", `refs/heads/${SPEC_BRANCH}`]);
    const tags = await git(bare, ["tag", "-l"]);
    assert.match(tags, new RegExp(`^${TAG.replaceAll("/", "\\/")}\\/1\\.0\\.0$`, "m"),
      `remote tags: ${tags}; rejected=${JSON.stringify(service.store.listAccess({ resultPrefix: "publish-rejected:", limit: 5 }))}; fixturePublish=${JSON.stringify(lastFixturePublish)}`);
    // The tag peels to the exact commit the spec went ACTIVE on.
    const tagCommit = await git(bare, ["rev-parse", `refs/tags/${TAG}/1.0.0^{}`]);
    assert.equal(tagCommit, head);
    // Annotated tag carries the bot identity — that is the attestation.
    const tagger = await git(bare, ["for-each-ref", `refs/tags/${TAG}/1.0.0`, "--format=%(taggeremail)"]);
    assert.equal(tagger, `<${IDENTITY.email}>`);

    const rows = service.store.getLedger(SPEC_KEY);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].version, "1.0.0");
    assert.equal(rows[0].commitSha, head);
    // The digest is the tree hash of the spec dir at that commit.
    const tree = await git(bare, ["rev-parse", `${head}:.specs/spec-kernel`]);
    assert.equal(rows[0].digest, tree);

    const again = await service.publisher.publishSpec("stgmt/alpha", "spec-kernel");
    assert.equal(again.outcome, "noop");
    assert.equal(service.store.getLedger(SPEC_KEY).length, 1);
    assert.equal((await git(bare, ["tag", "-l"])).split("\n").filter(Boolean).length, 1);
  });

  it("does not skip a spec while its project snapshot is being rebuilt", async () => {
    const { service } = await setup();
    const mounts = service.mounts;
    const mount = mounts.readableRepo("stgmt/alpha");
    const originalRoot = mounts.projectRoot.bind(mounts);
    const originalRun = mount.git.run.bind(mount.git);
    let releaseRebuild;
    let notifyPaused;
    let notifyRoot;
    let startRebuild;
    const resume = new Promise((resolve) => { releaseRebuild = resolve; });
    const paused = new Promise((resolve) => { notifyPaused = resolve; });
    const rootSeen = new Promise((resolve) => { notifyRoot = resolve; });
    const started = new Promise((resolve) => { startRebuild = resolve; });
    let rebuild;
    let armRoot = true;
    let armGit = true;
    mount.git.run = async (args, ...rest) => {
      if (armGit && args[0] === "ls-tree") {
        armGit = false;
        notifyPaused();
        await resume;
      }
      return originalRun(args, ...rest);
    };
    mounts.projectRoot = async (...args) => {
      const root = await originalRoot(...args);
      if (armRoot && args[0] === "stgmt/alpha") {
        armRoot = false;
        notifyRoot();
        await started;
        await Promise.race([paused, new Promise((resolve) => setTimeout(resolve, 1500))]);
      }
      return root;
    };
    const timer = setTimeout(() => releaseRebuild(), 6000);
    try {
      const publishing = service.publisher.publishAll();
      await rootSeen;
      rebuild = mounts.refreshProject("stgmt/alpha");
      startRebuild();
      const results = await publishing;
      assert.equal(results.length, 1, "the draft spec must remain visible during snapshot replacement");
      assert.equal(results[0].outcome, "skipped");
    } finally {
      clearTimeout(timer);
      releaseRebuild();
      await rebuild;
      mounts.projectRoot = originalRoot;
      mount.git.run = originalRun;
    }
  });

  it("reports an unreadable project instead of silently publishing nothing", async () => {
    const { service, cloneDir } = await setup();
    const originalRoot = service.mounts.projectRoot;
    service.mounts.projectRoot = async () => path.join(cloneDir, "nonexistent-publish-root");
    try {
      const results = await service.publisher.publishAll();
      assert.equal(results.length, 1);
      assert.equal(results[0].outcome, "error");
    } finally {
      service.mounts.projectRoot = originalRoot;
    }
  });

  it("leaves DRAFT specs unpublished", async () => {
    const { bare, service, url, tokens } = await setup();
    const result = await callTool(url, tokens.alice, "spec_patch", patchArgs({
      operations: [{ kind: "insert_at_eof", document: "TASKS.md", text: "\ndraft edit marker\n" }],
      requestId: "draft-1",
    }));
    assert.equal(result.structuredContent.data.outcome, "APPLIED");
    const results = await service.publisher.publishAll();
    assert.ok(results.every((r) => r.outcome === "skipped"));
    assert.equal(await git(bare, ["tag", "-l"]), "");
    assert.equal(service.store.getLedger(SPEC_KEY).length, 0);
  });

  it("publishes a bumped version as a second tag without touching the first", async () => {
    const { bare, service, url, tokens } = await setup();
    await flipActive(url, tokens.alice, "1.0.0");
    // Bump the version in place: replace the README wholesale.
    const readme = await git(bare, ["show", `${SPEC_BRANCH}:.specs/spec-kernel/README.md`]);
    const bumped = readme.replace("Version: 1.0.0", "Version: 1.1.0");
    const result = await callTool(url, tokens.alice, "spec_patch", patchArgs({
      operations: [{ kind: "replace_document", document: "README.md", content: bumped }],
      requestId: "bump-1.1",
    }));
    assert.equal(result.structuredContent.data.outcome, "APPLIED");

    const tags = (await git(bare, ["tag", "-l"])).split("\n").sort();
    assert.deepEqual(tags, [`${TAG}/1.0.0`, `${TAG}/1.1.0`]);
    const rows = service.store.getLedger(SPEC_KEY);
    assert.equal(rows.length, 2);
    assert.equal(rows[0].version, "1.1.0");
    // The old tag still resolves to its original commit — immutable.
    const first = rows.find((r) => r.version === "1.0.0");
    assert.equal(await git(bare, ["rev-parse", `refs/tags/${TAG}/1.0.0^{}`]), first.commitSha);
  });

  it("rejects different content under an existing version and surfaces it in /drift", async () => {
    const { bare, cloneDir, service, url, tokens } = await setup();
    await flipActive(url, tokens.alice, "1.0.0");
    const publishedTag = await git(bare, ["rev-parse", `refs/tags/${TAG}/1.0.0^{}`]);

    // A break-glass operator silently rewrites the specification while
    // keeping the published version. Reconciling with owner review must refuse
    // to move the immutable tag for different content under the same version.
    const operator = await tempDir("spec-pub-squat-");
    const work = path.join(operator, "work");
    await cloneSpec(bare, work);
    await git(work, ["config", "user.email", "operator@example.invalid"]);
    await git(work, ["config", "user.name", "operator"]);
    const tasksPath = path.join(work, ".specs", "spec-kernel", "TASKS.md");
    await writeFile(tasksPath, `${await readFile(tasksPath, "utf8")}\nSilent rewrite under the same version.\n`);
    await execFileAsync("git", ["-C", work, "add", "."]);
    await execFileAsync("git", ["-C", work, "commit", "-m", "operator silently rewrites the published content"]);
    await execFileAsync("git", ["-C", work, "push", "-q", "origin", `HEAD:refs/heads/${SPEC_BRANCH}`]);
    await execFileAsync("git", ["-C", cloneDir, "fetch", "origin"]);
    await execFileAsync("git", ["-C", cloneDir, "merge", "--ff-only", `origin/${SPEC_BRANCH}`]);
    await reviewCurrent(url, ownerToken);
    const result = await service.publisher.publishSpec("stgmt/alpha", "spec-kernel");
    assert.equal(result.outcome, "rejected", JSON.stringify(result));
    assert.equal(result.code, "VERSION_EXISTS");

    assert.equal(service.store.getLedger(SPEC_KEY).length, 1, "no second ledger row");
    assert.equal(await git(bare, ["rev-parse", `refs/tags/${TAG}/1.0.0^{}`]), publishedTag, "the tag is never moved");

    const drift = await service.driftReport({ scope: new RequestScope({ projects: ["stgmt/alpha"] }) });
    const rejected = drift.events.filter((event) => event.kind === "publish-rejected");
    assert.ok(rejected.some((event) => event.spec === "spec-kernel"), `drift must surface the rejection: ${JSON.stringify(drift.events)}`);
  });

  it("serves versioned reads from the tagged commit, not the moved HEAD", async () => {
    const { bare, cloneDir, service, url, tokens } = await setup();
    await flipActive(url, tokens.alice, "1.0.0");

    // A break-glass operator moves the canonical document after publishing.
    // Live reads follow the moved HEAD; versioned reads stay on the tag.
    const operator = await tempDir("spec-pub-versioned-move-");
    const work = path.join(operator, "work");
    await cloneSpec(bare, work);
    await git(work, ["config", "user.email", "operator@example.invalid"]);
    await git(work, ["config", "user.name", "operator"]);
    const tasksPath = path.join(work, ".specs", "spec-kernel", "TASKS.md");
    await writeFile(tasksPath, `${await readFile(tasksPath, "utf8")}\nafter publish marker\n`);
    await execFileAsync("git", ["-C", work, "add", "."]);
    await execFileAsync("git", ["-C", work, "commit", "-m", "operator moves the live document"]);
    await execFileAsync("git", ["-C", work, "push", "-q", "origin", `HEAD:refs/heads/${SPEC_BRANCH}`]);
    await execFileAsync("git", ["-C", cloneDir, "fetch", "origin"]);
    await execFileAsync("git", ["-C", cloneDir, "merge", "--ff-only", `origin/${SPEC_BRANCH}`]);
    await service.mounts.ensureRepo("stgmt/alpha", { fetch: true, strict: true });
    await service.mounts.refreshProject("stgmt/alpha");

    const live = await callTool(url, tokens.alice, "spec_documents", { action: "read", spec: "spec-kernel", doc: "TASKS.md" });
    assert.match(live.structuredContent.data.content, /after publish marker/u, "live read sees the moved HEAD");

    const frozen = await callTool(url, tokens.alice, "spec_documents", { action: "read", spec: "spec-kernel", doc: "TASKS.md", version: "1.0.0" });
    assert.equal(frozen.isError, false, JSON.stringify(frozen.structuredContent?.error ?? {}));
    assert.ok(!frozen.structuredContent.data.content.includes("after publish marker"), "versioned read returns the published snapshot");
    assert.equal(frozen.structuredContent.data.published.version, "1.0.0");
    assert.equal(frozen.structuredContent.data.published.commit, service.store.getLedger(SPEC_KEY)[0].commitSha);

    const missing = await callTool(url, tokens.alice, "spec_documents", { action: "read", spec: "spec-kernel", doc: "TASKS.md", version: "9.9.9" });
    assert.equal(missing.isError, true);
    assert.equal(missing.structuredContent.error.code, "VERSION_NOT_FOUND");
  });

  it("concurrent publishes of one spec produce exactly one tag and one row", async () => {
    const { bare, cloneDir, service, url } = await setup();
    // An ACTIVE spec lands out-of-band so no publish has run yet — then two
    // callers race the same publish path (post-push and post-reconcile style).
    const operator = await tempDir("spec-pub-race-");
    const work = path.join(operator, "work");
    await cloneSpec(bare, work);
    await git(work, ["config", "user.email", "operator@example.invalid"]);
    await git(work, ["config", "user.name", "operator"]);
    await copyServiceKernelFixture(path.join(work, ".specs", "spec-kernel"));
    await writeFile(path.join(work, ".specs", "spec-kernel", "README.md"), "# Spec Kernel\n\nStatus: ACTIVE\nVersion: 1.0.0\n");
    await execFileAsync("git", ["-C", work, "add", "."]);
    await execFileAsync("git", ["-C", work, "commit", "-m", "break-glass: activate spec-kernel"]);
    await execFileAsync("git", ["-C", work, "push", "-q", "origin", `HEAD:refs/heads/${SPEC_BRANCH}`]);
    await execFileAsync("git", ["-C", cloneDir, "fetch", "origin"]);
    await execFileAsync("git", ["-C", cloneDir, "merge", "--ff-only", `origin/${SPEC_BRANCH}`]);
    await reviewCurrent(url, ownerToken);

    const [a, b] = await Promise.all([
      service.publisher.publishSpec("stgmt/alpha", "spec-kernel"),
      service.publisher.publishSpec("stgmt/alpha", "spec-kernel"),
    ]);
    const outcomes = [a.outcome, b.outcome].sort();
    assert.ok(outcomes.every((o) => ["published", "adopted", "noop"].includes(o)), JSON.stringify([a, b]));
    assert.equal((await git(bare, ["tag", "-l"])).split("\n").filter(Boolean).length, 1);
    assert.equal(service.store.getLedger(SPEC_KEY).length, 1);
  });

  it("refuses versioned reads that escape the spec directory", async () => {
    const { service, url, tokens } = await setup();
    await flipActive(url, tokens.alice, "1.0.0");
    for (const bad of ["../../package.json", "..\\..\\secrets.txt", "/etc/passwd", "a//b.md"]) {
      const result = await callTool(url, tokens.alice, "spec_documents", { action: "read", spec: "spec-kernel", doc: bad, version: "1.0.0" });
      assert.equal(result.isError, true, `doc ${bad} must be refused`);
      assert.equal(result.structuredContent.error.code, "PATH_FORBIDDEN");
    }
    const badSpec = await callTool(url, tokens.alice, "spec_documents", { action: "read", spec: "../alpha", doc: "README.md", version: "1.0.0" });
    assert.equal(badSpec.isError, true);
    assert.equal(badSpec.structuredContent.error.code, "PATH_FORBIDDEN");
    void service;
  });

  it("refuses versioned reads of directories and binary blobs", async () => {
    const { bare, cloneDir, service, url, tokens } = await setup();
    // Plant a subdirectory and a binary blob inside the spec, then flip ACTIVE.
    const operator = await tempDir("spec-pub-types-");
    const work = path.join(operator, "work");
    await cloneSpec(bare, work);
    await git(work, ["config", "user.email", "operator@example.invalid"]);
    await git(work, ["config", "user.name", "operator"]);
    const specDir = path.join(work, ".specs", "spec-kernel");
    await execFileAsync("git", ["-C", work, "checkout", "-q", SPEC_BRANCH]);
    await mkdir(path.join(specDir, "docs"), { recursive: true });
    await writeFile(path.join(specDir, "docs", "nested.md"), "# nested\n");
    await writeFile(path.join(specDir, "blob.bin"), Buffer.from([0x89, 0x50, 0x00, 0x0d]));
    await execFileAsync("git", ["-C", work, "add", "."]);
    await execFileAsync("git", ["-C", work, "commit", "-m", "add dir and binary"]);
    await execFileAsync("git", ["-C", work, "push", "-q", "origin", `HEAD:refs/heads/${SPEC_BRANCH}`]);
    await execFileAsync("git", ["-C", cloneDir, "fetch", "origin"]);
    await execFileAsync("git", ["-C", cloneDir, "merge", "--ff-only", `origin/${SPEC_BRANCH}`]);
    await flipActive(url, tokens.alice, "1.0.0");

    for (const doc of ["docs", "docs/nested.md/../../spec-kernel.feature", "blob.bin"]) {
      const result = await callTool(url, tokens.alice, "spec_documents", { action: "read", spec: "spec-kernel", doc, version: "1.0.0" });
      assert.equal(result.isError, true, `doc ${doc} must be refused`);
      assert.equal(result.structuredContent.error.code === "DOCUMENT_NOT_FOUND" || result.structuredContent.error.code === "PATH_FORBIDDEN", true, `${doc}: ${JSON.stringify(result.structuredContent.error)}`);
    }
    // Sanity: a real document still reads fine at the same version.
    const good = await callTool(url, tokens.alice, "spec_documents", { action: "read", spec: "spec-kernel", doc: "README.md", version: "1.0.0" });
    assert.equal(good.isError, false, JSON.stringify(good.structuredContent?.error));
  });

  it("rejects a ref-unsafe version without stalling the rest of the publish pass", async () => {
    const { bare, cloneDir, service } = await setup();
    // A break-glass operator publishes an ACTIVE spec with a ref-unsafe
    // version. The reconciler must reject only this spec, not throw.
    const operator = await tempDir("spec-pub-bad-version-");
    const work = path.join(operator, "work");
    await cloneSpec(bare, work);
    await git(work, ["config", "user.email", "operator@example.invalid"]);
    await git(work, ["config", "user.name", "operator"]);
    await copyServiceKernelFixture(path.join(work, ".specs", "spec-kernel"));
    await writeFile(path.join(work, ".specs", "spec-kernel", "README.md"), "# Spec Kernel\n\nStatus: ACTIVE\nVersion: 1.0..0\n");
    await execFileAsync("git", ["-C", work, "add", "."]);
    await execFileAsync("git", ["-C", work, "commit", "-m", "operator activates an invalid version"]);
    await execFileAsync("git", ["-C", work, "push", "-q", "origin", `HEAD:refs/heads/${SPEC_BRANCH}`]);
    await execFileAsync("git", ["-C", cloneDir, "fetch", "origin"]);
    await execFileAsync("git", ["-C", cloneDir, "merge", "--ff-only", `origin/${SPEC_BRANCH}`]);
    const results = await service.publisher.publishAll();
    const entry = results.find((r) => r.spec === SPEC_KEY);
    assert.equal(entry.outcome, "rejected");
    assert.equal(entry.code, "VERSION_INVALID");
    assert.equal(await git(bare, ["tag", "-l"]), "", "no tag for a bad version");
    const drift = await service.driftReport({ scope: new RequestScope({ projects: ["stgmt/alpha"] }) });
    assert.ok(drift.events.some((e) => e.kind === "publish-rejected" && e.spec === "spec-kernel"));
  });

  it("refuses adopting an unreviewed remote tag after the owner review moves the content", async () => {
    const { bare, cloneDir, service, url } = await setup();
    // Operator creates the tag out-of-band at current HEAD — no ledger row.
    const head = await git(bare, ["rev-parse", `refs/heads/${SPEC_BRANCH}`]);
    await execFileAsync("git", ["-C", cloneDir, "config", "user.email", IDENTITY.email]);
    await execFileAsync("git", ["-C", cloneDir, "config", "user.name", IDENTITY.name]);
    const work = await tempDir("spec-pub-tagger-");
    const wc = path.join(work, "wc");
    await cloneSpec(bare, wc);
    await git(wc, ["config", "user.email", "operator@example.invalid"]);
    await git(wc, ["config", "user.name", "operator"]);
    await copyServiceKernelFixture(path.join(wc, ".specs", "spec-kernel"));
    await writeFile(path.join(wc, ".specs", "spec-kernel", "README.md"), "# Spec Kernel\n\nStatus: ACTIVE\nVersion: 1.0.0\n");
    await execFileAsync("git", ["-C", wc, "add", "."]);
    await execFileAsync("git", ["-C", wc, "commit", "-m", "activate"]);
    await execFileAsync("git", ["-C", wc, "tag", "-a", "-m", "published", `${TAG}/1.0.0`]);
    await execFileAsync("git", ["-C", wc, "push", "-q", "origin", `HEAD:refs/heads/${SPEC_BRANCH}`, `refs/tags/${TAG}/1.0.0`]);
    await execFileAsync("git", ["-C", cloneDir, "fetch", "origin"]);
    await execFileAsync("git", ["-C", cloneDir, "merge", "--ff-only", `origin/${SPEC_BRANCH}`]);
    await reviewCurrent(url, ownerToken);

    const result = await service.publisher.publishSpec("stgmt/alpha", "spec-kernel");
    assert.equal(result.outcome, "rejected", JSON.stringify(result));
    assert.equal(result.code, "VERSION_EXISTS");
    assert.equal(service.store.getLedger(SPEC_KEY).length, 0, "no ledger row is invented for a different reviewed tree");
    const remoteSha = (await execFileAsync("git", ["ls-remote", bare, `refs/tags/${TAG}/1.0.0^{}`])).stdout.trim().split("\t")[0];
    assert.equal(remoteSha, head, "the operator tag is left untouched");
  });

  it("owner review of an out-of-band ACTIVE push publishes its tag without leaving a wedge", async () => {
    const { bare, cloneDir, service, url } = await setup();
    // Reproduce a crashed publish: ACTIVE spec + local tag, remote never got it.
    const operator = await tempDir("spec-pub-wedge-");
    const work = path.join(operator, "work");
    await cloneSpec(bare, work);
    await git(work, ["config", "user.email", "operator@example.invalid"]);
    await git(work, ["config", "user.name", "operator"]);
    await copyServiceKernelFixture(path.join(work, ".specs", "spec-kernel"));
    await writeFile(path.join(work, ".specs", "spec-kernel", "README.md"), "# Spec Kernel\n\nStatus: ACTIVE\nVersion: 1.0.0\n");
    await execFileAsync("git", ["-C", work, "add", "."]);
    await execFileAsync("git", ["-C", work, "commit", "-m", "activate"]);
    await execFileAsync("git", ["-C", work, "push", "-q", "origin", `HEAD:refs/heads/${SPEC_BRANCH}`]);
    await execFileAsync("git", ["-C", cloneDir, "fetch", "origin"]);
    await execFileAsync("git", ["-C", cloneDir, "merge", "--ff-only", `origin/${SPEC_BRANCH}`]);
    await reviewCurrent(url, ownerToken);

    const result = await service.publisher.publishSpec("stgmt/alpha", "spec-kernel");
    assert.ok(["published", "noop"].includes(result.outcome), `the reviewed tag must exist, not be wedged: ${JSON.stringify(result)}`);
    const remoteSha = (await execFileAsync("git", ["ls-remote", bare, `refs/tags/${TAG}/1.0.0^{}`])).stdout.trim().split("\t")[0];
    assert.equal(remoteSha, await git(bare, ["rev-parse", `refs/heads/${SPEC_BRANCH}`]));
    assert.equal(service.store.getLedger(SPEC_KEY).length, 1);
  });

  it("rejects when the remote tag diverged from the ledger row", async () => {
    const { bare, service, url, tokens } = await setup();
    await flipActive(url, tokens.alice, "1.0.0");
    // Break-glass operator deletes the published tag and re-creates it elsewhere.
    const operator = await tempDir("spec-pub-diverge-");
    const work = path.join(operator, "work");
    await cloneSpec(bare, work);
    await git(work, ["config", "user.email", "operator@example.invalid"]);
    await git(work, ["config", "user.name", "operator"]);
    await execFileAsync("git", ["-C", work, "commit", "--allow-empty", "-m", "operator commit"]);
    await execFileAsync("git", ["-C", work, "push", "-q", "origin", `:${`refs/tags/${TAG}/1.0.0`}`]);
    await execFileAsync("git", ["-C", work, "tag", "-f", "-a", "-m", "hijacked", `${TAG}/1.0.0`]);
    await execFileAsync("git", ["-C", work, "push", "-q", "origin", `refs/tags/${TAG}/1.0.0`]);

    const result = await service.publisher.publishSpec("stgmt/alpha", "spec-kernel");
    assert.equal(result.outcome, "rejected", `divergent remote tag must surface, not noop: ${JSON.stringify(result)}`);
    assert.equal(result.code, "VERSION_EXISTS");
    const drift = await service.driftReport({ scope: new RequestScope({ projects: ["stgmt/alpha"] }) });
    assert.ok(drift.events.some((e) => e.kind === "publish-rejected" && e.spec === "spec-kernel"));
    // The divergent tag is left untouched — the service never force-overwrites.
    const remoteSha = (await execFileAsync("git", ["ls-remote", bare, `refs/tags/${TAG}/1.0.0^{}`])).stdout.trim().split("\t")[0];
    assert.equal(remoteSha, await git(work, ["rev-parse", "HEAD"]));
  });

  it("publishes an ACTIVE spec that arrived by an out-of-band push after reconcile", async () => {
    const { bare, cloneDir, service, url, tokens } = await setup({ syncIntervalMs: 0 });
    // Operator pushes an ACTIVE spec straight to the remote (break-glass).
    const operator = await tempDir("spec-pub-operator-");
    const work = path.join(operator, "work");
    await cloneSpec(bare, work);
    await git(work, ["config", "user.email", "operator@example.invalid"]);
    await git(work, ["config", "user.name", "operator"]);
    await copyServiceKernelFixture(path.join(work, ".specs", "spec-kernel"));
    await writeFile(path.join(work, ".specs", "spec-kernel", "README.md"), "# Spec Kernel\n\nStatus: ACTIVE\nVersion: 2.0.0\n");
    await execFileAsync("git", ["-C", work, "add", "."]);
    await execFileAsync("git", ["-C", work, "commit", "-m", "break-glass: activate spec-kernel 2.0.0"]);
    await execFileAsync("git", ["-C", work, "push", "-q", "origin", `HEAD:refs/heads/${SPEC_BRANCH}`]);

    // Reconcile the clone, then run the publish pass the sync loop would run.
    await execFileAsync("git", ["-C", cloneDir, "fetch", "origin"]);
    await execFileAsync("git", ["-C", cloneDir, "merge", "--ff-only", `origin/${SPEC_BRANCH}`]);
    await reviewCurrent(url, ownerToken);
    const results = await service.publisher.publishAll();
    assert.ok(results.some((r) => ["published", "noop"].includes(r.outcome) && r.version === "2.0.0"), JSON.stringify(results));
    const tagCommit = await git(bare, ["rev-parse", `refs/tags/${TAG}/2.0.0^{}`]);
    assert.equal(tagCommit, await git(bare, ["rev-parse", `refs/heads/${SPEC_BRANCH}`]));
    assert.equal(service.store.getLedger(SPEC_KEY).length, 1);
    void tokens; void url;
  });
});
