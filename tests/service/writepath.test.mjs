import { serviceKernelFixture } from "./lib/service-kernel-fixture.mjs";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { lstat, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { after, describe, it } from "node:test";
import { startService } from "../../src/service/index.js";
import { createWritePipeline } from "../../src/service/writepath.js";
import { loadLiveFixture } from "../e2e/lib/live-fixture.mjs";
import { seedSpecBranch } from "./lib/spec-repo.mjs";
import { patchWithMcpInstructions } from "../helpers/instruction-client.mjs";
import { GitClient } from "../../src/service/git.js";
import { createStore } from "../../src/service/ledger.js";
import { ensureMirror } from "../../src/service/spec-checkouts.js";
import { repositoryBindingId } from "../../src/service/migration-snapshot.js";
import { instructionPrincipal } from "../../src/service/instruction-context.js";
import { canonicalJson, sha256 } from "../../src/authoring/transactions.js";
import { scratchWriteKey } from "../../src/service/write-intent.js";
import { authorityScope } from "../../src/service/authority-scope.js";

const execFileAsync = promisify(execFile);
const IDENTITY = { name: "spec-bot", email: "bot@example.invalid" };
const SPEC_BRANCH = "spec-spec-kernel";
const servers = [];
const services = [];
const tempDirs = [];
after(async () => {
  for (const service of services) {
    service.sync?.stop();
    service.store?.close?.();
  }
  await Promise.all(servers.map((server) => new Promise((resolve) => server.close(resolve))));
  for (const { dir, parent, prefix } of tempDirs) {
    const stat = await lstat(dir).catch((error) => {
      if (error?.code === "ENOENT") return null;
      throw error;
    });
    if (!stat) continue;
    assert.ok(stat.isDirectory() && !stat.isSymbolicLink());
    const target = await realpath(dir);
    assert.equal(path.dirname(target), parent);
    assert.ok(path.basename(target).startsWith(prefix));
    await rm(target, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
  }
});

async function tempDir(prefix) {
  const parent = await realpath(tmpdir());
  const dir = await mkdtemp(path.join(parent, prefix));
  tempDirs.push({ dir, parent, prefix });
  return dir;
}

async function git(cwd, args) {
  return (await execFileAsync("git", args, { cwd })).stdout.trim();
}

async function setup() {
  const fixture = await loadLiveFixture();
  const base = await tempDir("spec-write-");
  const bare = path.join(base, "specs.git");
  await execFileAsync("git", ["init", "--bare", "--initial-branch=main", bare]);
  await seedSpecBranch(bare, { project: "stgmt/alpha", spec: "spec-kernel", files: await serviceKernelFixture() });

  const configPath = await fixture.writeServiceConfig(bare);
  const service = await startService({ configPath, cloneDir: path.join(base, "clone"), port: 0, identity: IDENTITY, logger: () => {} });
  servers.push(service.server);
  services.push(service);
  const api = `http://127.0.0.1:${service.server.address().port}`;
  await fixture.activateService({ api, projects: ["stgmt/alpha"] });
  const worktree = await service.mounts.worktreeFor("stgmt/alpha", "spec-kernel");
  return {
    fixture,
    bare,
    service,
    worktree,
    cloneDir: worktree.cwd,
    projectRoot: await service.mounts.projectRoot("stgmt/alpha"),
    url: `${api}/mcp`,
    tokens: {
      alice: await fixture.userToken("alice"),
      erin: await fixture.userToken("erin"),
      carol: await fixture.userToken("carol"),
    },
  };
}



function patchArgs(overrides = {}) {
  return {
    intent: "patch",
    spec: "spec-kernel",
    reason: "e2e write path",
    dryRun: false,
    operations: [{ kind: "insert_at_eof", document: "TASKS.md", text: "\ne2e write marker\n" }],
    requestId: "w1",
    ...overrides,
  };
}

async function rawTool(url, token, name, args) {
  const response = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json, text/event-stream", authorization: `Bearer ${token}` },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
  });
  const json = await response.json();
  if (!json?.result) throw new Error(`tool call failed (${response.status}): ${JSON.stringify(json).slice(0, 200)}`);
  return json.result;
}

async function callTool(url, token, name, args, clientKeySuffix = "") {
  if (name !== "spec_patch") return rawTool(url, token, name, args);
  let lastResult;
  await patchWithMcpInstructions(`${url}\0${token}\0${clientKeySuffix}`, async (toolName, toolArgs) => {
    lastResult = await rawTool(url, token, toolName, toolArgs);
    return lastResult.structuredContent;
  }, args);
  return lastResult;
}

describe("write path over POST /mcp (live-verified identity)", () => {
  it("lands a remote spec_patch as a bot commit with the verified login trailer", async () => {
    const { bare, url, tokens } = await setup();
    const result = await callTool(url, tokens.alice, "spec_patch", patchArgs());
    assert.equal(result.isError, false, JSON.stringify(result?.structuredContent?.error ?? {}));
    assert.equal(result.structuredContent.data.outcome, "APPLIED");

    const body = await git(bare, ["log", "--format=%B", "-1", SPEC_BRANCH]);
    assert.match(body, /spec\(stgmt\/alpha\): apply/u);
    assert.match(body, /Spec-Author: alice/u, "the trailer must carry the registry-verified login");
    assert.match(body, /Spec-Request-Id: w1/u);
    assert.equal(await git(bare, ["log", "--format=%an", "-1", SPEC_BRANCH]), "spec-bot");

    const remoteTasks = await git(bare, ["show", `${SPEC_BRANCH}:.specs/spec-kernel/TASKS.md`]);
    assert.match(remoteTasks, /e2e write marker/u);
  });

  it("lands archiveSpec as a bot commit that removes the source tree", async () => {
    const { bare, url, tokens } = await setup();
    const result = await callTool(url, tokens.alice, "spec_patch", {
      intent: "archiveSpec",
      spec: "spec-kernel",
      reason: "archive the fixture",
      dryRun: false,
      requestId: "w-archive",

    });
    assert.equal(result.isError, false, JSON.stringify(result.structuredContent?.error ?? result.structuredContent?.data?.error ?? {}));
    assert.equal(result.structuredContent.data.outcome, "APPLIED");

    const body = await git(bare, ["log", "--format=%B", "-1", SPEC_BRANCH]);
    assert.match(body, /spec\(stgmt\/alpha\): archive/u, "the archive must land as a bot commit");
    assert.match(body, /Spec-Author: alice/u);
    const tree = await git(bare, ["ls-tree", "-r", "--name-only", SPEC_BRANCH, ".specs"]);
    assert.ok(!tree.split("\n").includes(".specs/spec-kernel/README.md"), "the source tree must be removed on the branch");
    assert.ok(tree.split("\n").includes(".specs/archive/spec-kernel/README.md"), "the archived documents must be committed");
    const binding = JSON.parse(await git(bare, ["show", `${SPEC_BRANCH}:.spec-kit.json`]));
    assert.equal(binding.archive.path, ".specs/archive/spec-kernel");
    assert.equal(binding.archive.by, "alice");
  });

  it("hides an archived spec until includeArchived and keeps it read-only", async () => {
    const { bare, url, tokens } = await setup();
    const archived = await callTool(url, tokens.alice, "spec_patch", {
      intent: "archiveSpec",
      spec: "spec-kernel",
      reason: "archive for visibility",
      dryRun: false,
      requestId: "w-archive-visibility",

    });
    assert.equal(archived.isError, false, JSON.stringify(archived.structuredContent?.error ?? archived.structuredContent?.data?.error ?? {}));

    const hidden = await callTool(url, tokens.alice, "spec_catalog", { view: "branches", requestId: "archive-hidden" });
    assert.equal(hidden.isError, false, JSON.stringify(hidden.structuredContent?.error ?? {}));
    assert.equal(hidden.structuredContent.data.branches.some((entry) => entry.spec === "spec-kernel"), false, "archived specs stay out of the normal branch list");

    const shown = await callTool(url, tokens.alice, "spec_catalog", { view: "branches", includeArchived: true, requestId: "archive-shown" });
    assert.equal(shown.isError, false, JSON.stringify(shown.structuredContent?.error ?? {}));
    const entry = shown.structuredContent.data.branches.find((candidate) => candidate.spec === "spec-kernel");
    assert.ok(entry, "includeArchived must expose the archived branch");
    assert.equal(entry.archived, true);
    assert.equal(entry.archive.path, ".specs/archive/spec-kernel");

    const doc = await callTool(url, tokens.alice, "spec_documents", {
      action: "read",
      spec: "spec-kernel",
      doc: "README.md",
      includeArchived: true,
      requestId: "archive-doc",
    });
    assert.equal(doc.isError, false, JSON.stringify(doc.structuredContent?.error ?? {}));
    assert.equal(doc.structuredContent.data.archived.path, ".specs/archive/spec-kernel");
    assert.ok(doc.structuredContent.data.content.length > 0);

    const hiddenDoc = await callTool(url, tokens.alice, "spec_documents", {
      action: "read",
      spec: "spec-kernel",
      doc: "README.md",
      requestId: "archive-doc-hidden",
    });
    assert.equal(hiddenDoc.isError, true, "the archived document must not be readable without the flag");

    const write = await callTool(url, tokens.alice, "spec_patch", patchArgs({ requestId: "archive-write" }));
    assert.equal(write.isError, true);
    assert.equal(write.structuredContent.error.code, "SPEC_ARCHIVED");

    const claim = await callTool(url, tokens.alice, "spec_claim", { spec: "spec-kernel", requestId: "archive-claim" });
    assert.equal(claim.isError, true);
    assert.equal(claim.structuredContent.error.code, "SPEC_ARCHIVED");

    const branchDelete = await callTool(url, tokens.carol, "spec_branch", {
      action: "deleteSpec",
      spec: "spec-kernel",
      requestId: "archive-branch-delete",
    });
    assert.equal(branchDelete.isError, true);
    assert.equal(branchDelete.structuredContent.error.code, "SPEC_ARCHIVED");
  });

  it("replays a successful patch with the same requestId without a second effect", async () => {
    const { bare, url, tokens } = await setup();
    const args = patchArgs({
      requestId: "w-patch-replay",
      operations: [{ kind: "insert_at_eof", document: "TASKS.md", text: "\nreplay marker\n" }],
    });
    const first = await callTool(url, tokens.alice, "spec_patch", args);
    assert.equal(first.isError, false, JSON.stringify(first.structuredContent?.error ?? first.structuredContent?.data?.error ?? {}));
    assert.equal(first.structuredContent.data.outcome, "APPLIED");
    const before = await git(bare, ["rev-parse", SPEC_BRANCH]);

    const replay = await callTool(url, tokens.alice, "spec_patch", args);
    assert.equal(replay.isError, false, JSON.stringify(replay.structuredContent ?? {}).slice(0, 1000));
    assert.equal(replay.structuredContent.data.outcome, "APPLIED");
    assert.equal(await git(bare, ["rev-parse", SPEC_BRANCH]), before, "a replay must not create another commit");
    const remoteTasks = await git(bare, ["show", `${SPEC_BRANCH}:.specs/spec-kernel/TASKS.md`]);
    assert.equal(remoteTasks.split("replay marker").length - 1, 1, "a replay must not apply the patch twice");
  });

  it("replays a successful archive with the same requestId as APPLIED", async () => {
    const { bare, url, tokens } = await setup();
    const args = {
      intent: "archiveSpec",
      spec: "spec-kernel",
      reason: "archive the fixture",
      dryRun: false,
      requestId: "w-archive-replay",

    };
    const first = await callTool(url, tokens.alice, "spec_patch", args);
    assert.equal(first.isError, false, JSON.stringify(first.structuredContent?.error ?? first.structuredContent?.data?.error ?? {}));
    assert.equal(first.structuredContent.data.outcome, "APPLIED");
    const before = await git(bare, ["rev-parse", SPEC_BRANCH]);

    const replay = await callTool(url, tokens.alice, "spec_patch", args);
    assert.equal(replay.isError, false, JSON.stringify(replay.structuredContent ?? {}).slice(0, 1000));
    assert.equal(replay.structuredContent.data.outcome, "APPLIED");
    assert.equal(await git(bare, ["rev-parse", SPEC_BRANCH]), before, "a replay must not create another commit");
  });

  it("reconciles a diverged clone so a moved remote never blocks the next write", async () => {
    const { bare, cloneDir, url, tokens } = await setup();
    // Simulate a push that was rejected earlier: the clone carries a local
    // commit of its own while the remote moves ahead out of band.
    await git(cloneDir, ["config", "user.email", "bot@example.invalid"]);
    await git(cloneDir, ["config", "user.name", "spec-bot"]);
    await git(cloneDir, ["commit", "--allow-empty", "-m", "local-only: simulated rejected push"]);

    const operator = await tempDir("spec-write-operator-");
    await execFileAsync("git", ["clone", bare, operator]);
    await git(operator, ["checkout", "-B", SPEC_BRANCH, `origin/${SPEC_BRANCH}`]);
    await git(operator, ["config", "user.email", "operator@example.invalid"]);
    await git(operator, ["config", "user.name", "operator"]);
    await writeFile(path.join(operator, "BREAK-GLASS.md"), "# break-glass\n\nOperator pushed directly.\n");
    await execFileAsync("git", ["-C", operator, "add", "."]);
    await execFileAsync("git", ["-C", operator, "commit", "-m", "chore: operator break-glass note"]);
    await execFileAsync("git", ["-C", operator, "push", "-q", "origin", `HEAD:refs/heads/${SPEC_BRANCH}`]);
    await rm(operator, { recursive: true, force: true });

    const result = await callTool(url, tokens.alice, "spec_patch", patchArgs({ requestId: "w-reconcile" }));
    assert.equal(result.isError, false, JSON.stringify(result?.structuredContent?.error ?? {}));
    assert.equal(result.structuredContent.data.outcome, "APPLIED", "the write must land even though the remote moved");

    const log = await git(bare, ["log", "--format=%s", "-4", SPEC_BRANCH]);
    assert.match(log, /operator break-glass note/u, "the out-of-band commit must stay on the remote");
    assert.match(log, /local-only: simulated rejected push/u, "the local commit must be replayed, not dropped");
    assert.match(log, /apply/u, "the bot commit must land on top of both");
    assert.match(await git(bare, ["show", `${SPEC_BRANCH}:.specs/spec-kernel/TASKS.md`]), /e2e write marker/u);
  });

  it("keeps the local commit and stays up when a break-glass rewrite conflicts", async () => {
    const { bare, cloneDir, url, tokens } = await setup();
    await git(cloneDir, ["config", "user.email", "bot@example.invalid"]);
    await git(cloneDir, ["config", "user.name", "spec-bot"]);
    // A local commit rewriting a document the remote will rewrite too.
    await writeFile(
      path.join(cloneDir, ".specs", "spec-kernel", "TASKS.md"),
      "# Tasks\n\nStatus: DRAFT\n\n## TASK-77 — local only\n- **Status:** todo\n",
    );
    await git(cloneDir, ["add", "."]);
    await git(cloneDir, ["commit", "-m", "local-only: conflicting write"]);

    const operator = await tempDir("spec-write-conflict-");
    await execFileAsync("git", ["clone", bare, operator]);
    await git(operator, ["checkout", "-B", SPEC_BRANCH, `origin/${SPEC_BRANCH}`]);
    await git(operator, ["config", "user.email", "operator@example.invalid"]);
    await git(operator, ["config", "user.name", "operator"]);
    await writeFile(
      path.join(operator, ".specs", "spec-kernel", "TASKS.md"),
      "# Tasks\n\nStatus: DRAFT\n\n## TASK-78 — operator rewrite\n- **Status:** todo\n",
    );
    await execFileAsync("git", ["-C", operator, "add", "."]);
    await execFileAsync("git", ["-C", operator, "commit", "-m", "chore: operator rewrite of TASKS.md"]);
    await execFileAsync("git", ["-C", operator, "push", "-q", "origin", `HEAD:refs/heads/${SPEC_BRANCH}`]);
    await rm(operator, { recursive: true, force: true });

    const result = await callTool(url, tokens.alice, "spec_patch", patchArgs({ requestId: "w-conflict" }));
    assert.equal(result.isError, true, "a conflicting divergence must surface as an error, not a crash");
    assert.equal(result.structuredContent.error.retryable, true);
    assert.equal(result.structuredContent.error.causeCode, "GIT_PUSH_FAILED");
    // The local commits are never dropped, and no rebase is left half-done.
    const subjects = await git(cloneDir, ["log", "--format=%s", "-3"]);
    assert.match(subjects, /local-only: conflicting write/u, "the local commit must survive the aborted rebase");
    const status = await git(cloneDir, ["status", "--porcelain"]);
    assert.ok(!status.includes("rebase"), `no rebase must be left in progress: ${status}`);
    assert.equal(await git(cloneDir, ["rev-parse", "--abbrev-ref", "HEAD"]), "work/spec-spec-kernel");
  });

  it("refuses to publish commits the service did not author", async () => {
    const { bare, cloneDir, url, tokens } = await setup();
    await git(cloneDir, ["config", "user.email", "bot@example.invalid"]);
    await git(cloneDir, ["config", "user.name", "spec-bot"]);
    // A foreign commit inside the clone — what a hijacked git context or an
    // operator committing into the clone looks like.
    await writeFile(path.join(cloneDir, "FOREIGN.md"), "# foreign\n");
    await git(cloneDir, ["add", "."]);
    await git(cloneDir, ["-c", "user.email=intruder@example.invalid", "-c", "user.name=intruder", "commit", "-m", "foreign: not the service"]);

    const remoteBefore = await git(bare, ["rev-parse", `refs/heads/${SPEC_BRANCH}`]);
    const result = await callTool(url, tokens.alice, "spec_patch", patchArgs({ requestId: "w-foreign" }));
    assert.equal(result.isError, true, "a foreign author must be refused, not published");
    assert.equal(result.structuredContent.error.causeCode, "FOREIGN_COMMITS");
    assert.equal(result.structuredContent.error.retryable, false);
    assert.equal(await git(bare, ["rev-parse", `refs/heads/${SPEC_BRANCH}`]), remoteBefore, "nothing may reach the remote");
    assert.match(await git(bare, ["log", "--format=%s", "-1", SPEC_BRANCH]), /seed/u);
  });

  it("keeps the foreign-commit refusal non-retryable when it surfaces after a reconcile", async () => {
    const { bare, cloneDir, url, tokens } = await setup();
    await git(cloneDir, ["config", "user.email", "bot@example.invalid"]);
    await git(cloneDir, ["config", "user.name", "spec-bot"]);
    // A foreign commit in the clone AND a moved remote: the first push is
    // rejected, the reconcile replays both sides, and the retry must still
    // refuse on authorship — as a policy refusal, not a transient failure.
    await writeFile(path.join(cloneDir, "FOREIGN.md"), "# foreign\n");
    await git(cloneDir, ["add", "."]);
    await git(cloneDir, ["-c", "user.email=intruder@example.invalid", "-c", "user.name=intruder", "commit", "-m", "foreign: not the service"]);

    const operator = await tempDir("spec-write-foreign-");
    await execFileAsync("git", ["clone", bare, operator]);
    await git(operator, ["checkout", "-B", SPEC_BRANCH, `origin/${SPEC_BRANCH}`]);
    await git(operator, ["config", "user.email", "operator@example.invalid"]);
    await git(operator, ["config", "user.name", "operator"]);
    await writeFile(path.join(operator, "BREAK-GLASS.md"), "# break-glass\n");
    await execFileAsync("git", ["-C", operator, "add", "."]);
    await execFileAsync("git", ["-C", operator, "commit", "-m", "chore: operator note"]);
    await execFileAsync("git", ["-C", operator, "push", "-q", "origin", `HEAD:refs/heads/${SPEC_BRANCH}`]);
    await rm(operator, { recursive: true, force: true });

    const result = await callTool(url, tokens.alice, "spec_patch", patchArgs({ requestId: "w-foreign-retry" }));
    assert.equal(result.isError, true);
    assert.equal(result.structuredContent.error.causeCode, "FOREIGN_COMMITS", JSON.stringify(result.structuredContent.error));
    assert.equal(result.structuredContent.error.retryable, false, "a policy refusal must never be reported as retryable");
  });

  it("refuses a stale fingerprint with CONFLICT retryable", async () => {
    const { url, tokens } = await setup();
    const result = await callTool(url, tokens.alice, "spec_patch", patchArgs({ repositoryRootFingerprint: "stale-fingerprint", requestId: "w2" }));
    assert.equal(result.isError, true);
    assert.equal(result.structuredContent.data.outcome, "REFUSED");
    assert.equal(result.structuredContent.data.error.code, "CONFLICT");
    assert.equal(result.structuredContent.data.error.retryable, true);
  });

  it("enforces claim discipline and owner-only force with verified logins", async () => {
    const { url, tokens } = await setup();
    const claim = await callTool(url, tokens.alice, "spec_claim", { spec: "spec-kernel", ttlMinutes: 30, requestId: "c1" });
    assert.equal(claim.isError, false, JSON.stringify(claim.structuredContent?.error ?? {}));
    assert.equal(claim.structuredContent.data.holder, "alice", "claim holder is the verified login");

    const blocked = await callTool(url, tokens.erin, "spec_patch", patchArgs({ requestId: "w3" }));
    assert.equal(blocked.isError, true);
    assert.equal(blocked.structuredContent.error.code, "CLAIM_HELD");
    assert.equal(blocked.structuredContent.error.holder, "alice");

    const writerForce = await callTool(url, tokens.erin, "spec_patch", patchArgs({ requestId: "w4", force: true }));
    assert.equal(writerForce.isError, true);
    assert.match(writerForce.structuredContent.error.message, /force requires owner role/);

    const ownerForce = await callTool(url, tokens.carol, "spec_patch", patchArgs({ requestId: "w5", force: true, dryRun: true }));
    assert.equal(ownerForce.isError, false, JSON.stringify(ownerForce.structuredContent?.error ?? {}));
  });

  it("serializes concurrent writes on one spec into a linear bot-only history", async () => {
    const { bare, url, tokens } = await setup();
    const N = 6;
    const before = Number(await git(bare, ["rev-list", "--count", `refs/heads/${SPEC_BRANCH}`]));
    // Ten-users-at-once, scaled to the CI box: the writes race through HTTP at
    // the same instant; the write lock and the serialized git queue must turn
    // them into a linear sequence — never interleaved, never dropped.
    const attempt = (i, refresh = false) =>
      callTool(url, tokens.alice, "spec_patch", patchArgs({
        requestId: `w-concurrent-${i}`,
        // A plain marker, not a task heading: the admission gate refuses a raw
        // heading in TASKS.md, and this case is about the write queue, not the
        // corpus rules.
        operations: [{ kind: "insert_at_eof", document: "TASKS.md", text: `concurrent write ${i}\n` }],
      }), refresh ? `retry-${i}` : "");
    const results = await Promise.all(Array.from({ length: N }, (_, i) => attempt(i)));

    const refusals = results.filter((r) => r.isError === true);
    assert.ok(results.some((r) => r.isError === false), "at least the first writer must land");
    for (const refusal of refusals) {
      // Kernel refusals carry data.error; service-level errors carry error.
      const error = refusal.structuredContent.error ?? refusal.structuredContent.data?.error;
      assert.equal(error?.retryable, true, `a loser of the race must be retryable, not destructive: ${JSON.stringify(refusal.structuredContent)}`);
    }
    // Losers retry as any client would (CONFLICT is retryable by contract):
    // every refused write must land on top of the winner's commit.
    for (let i = 0; i < N; i += 1) {
      if (results[i].isError !== true) continue;
      const retried = await attempt(i, true);
      assert.equal(retried.isError, false, `retry of ${i}: ${JSON.stringify(retried.structuredContent?.error ?? retried.structuredContent?.data?.error)}`);
      assert.equal(retried.structuredContent.data.outcome, "APPLIED");
      results[i] = retried;
    }

    const after = Number(await git(bare, ["rev-list", "--count", `refs/heads/${SPEC_BRANCH}`]));
    assert.equal(after - before, N, "exactly one commit per write — no merge commits, no lost writes");
    const authors = await git(bare, ["log", `--format=%ae`, `-${N}`, SPEC_BRANCH]);
    for (const author of authors.split("\n")) {
      assert.equal(author, IDENTITY.email, "every landed commit is bot-authored");
    }
    const remoteTasks = await git(bare, ["show", `${SPEC_BRANCH}:.specs/spec-kernel/TASKS.md`]);
    for (let i = 0; i < N; i += 1) {
      assert.match(remoteTasks, new RegExp(`concurrent write ${i}`, "u"), `write ${i} must reach the remote`);
    }
  });

  it("creates a canonical branch when createSpec targets a new slug", async () => {
    const { bare, url, tokens } = await setup();
    const result = await callTool(url, tokens.alice, "spec_patch", {
      intent: "createSpec",
      spec: "created-spec",
      title: "Created Spec",
      reason: "branch bootstrap",
      dryRun: false,
      requestId: "create-spec-1",
    });
    const retried = result.isError
      ? await callTool(url, tokens.alice, "spec_patch", {
          intent: "createSpec",
          spec: "created-spec",
          title: "Created Spec",
          reason: "branch bootstrap",
          dryRun: false,
          requestId: "create-spec-2",
        })
      : result;
    if (retried.isError) assert.fail(JSON.stringify(retried.structuredContent ?? {}).slice(0, 1500));
    assert.equal(retried.isError, false, JSON.stringify(retried.structuredContent ?? {}).slice(0, 1500));
    assert.equal(retried.structuredContent.data.outcome, "APPLIED");
    assert.equal(await git(bare, ["rev-parse", "--verify", "refs/heads/spec-created-spec"]).then(() => true), true);
    const metadata = JSON.parse(await git(bare, ["show", "spec-created-spec:.spec-kit.json"]));
    assert.equal(metadata.project, "stgmt/alpha");
    assert.equal(metadata.spec, "created-spec");
  });

  it("reports a push failure as retryable and keeps the commit on the clone", async () => {
    const { bare, cloneDir, url, tokens } = await setup();
    const stat = await lstat(bare);
    assert.ok(stat.isDirectory() && !stat.isSymbolicLink());
    const parent = await realpath(path.dirname(bare));
    const target = await realpath(bare);
    assert.equal(path.relative(parent, target), "specs.git");
    await rm(target, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
    const result = await callTool(url, tokens.alice, "spec_patch", patchArgs({ requestId: "w6" }));
    assert.equal(result.isError, true);
    assert.equal(result.structuredContent.error.code, "INTERNAL_ERROR");
    assert.equal(result.structuredContent.error.causeCode, "GIT_PUSH_FAILED");
    assert.equal(result.structuredContent.error.retryable, true);
    assert.match(await git(cloneDir, ["log", "--format=%s", "-1"]), /spec\(stgmt\/alpha\): apply/u);
    assert.equal(await git(cloneDir, ["diff", "--cached", "--name-only"]), "", "mirror landing must leave the clone index reconciled to HEAD");
  });

  it("preserves uncommitted clone edits when the mirror fallback cannot land the bot commit", async () => {
    const { bare, cloneDir, url, tokens } = await setup();
    await git(cloneDir, ["config", "user.email", "bot@example.invalid"]);
    await git(cloneDir, ["config", "user.name", "spec-bot"]);
    // Local commit rewriting TASKS.md the bot patch also touches, so the
    // mirror cherry-pick of the scratch bot commit conflicts mid-merge.
    await writeFile(
      path.join(cloneDir, ".specs", "spec-kernel", "TASKS.md"),
      "# Tasks\n\nStatus: DRAFT\n\n## TASK-77 — local only\n- **Status:** todo\n",
    );
    await git(cloneDir, ["add", "."]);
    await git(cloneDir, ["commit", "-m", "local-only: conflicting write"]);
    const headBefore = await git(cloneDir, ["rev-parse", "HEAD"]);
    // Uncommitted operator edit to the very file the bot patch touches: the
    // mirror cherry-pick is blocked by the dirty file and the guarded reset
    // must never discard the edit.
    const editedReadme = path.join(cloneDir, ".specs", "spec-kernel", "TASKS.md");
    const editedTasks = "# Tasks\n\nStatus: DRAFT\n\n## TASK-77 — local only\n- **Status:** todo\n\nUncommitted operator tail\n";
    await writeFile(editedReadme, editedTasks);
    // Push target disappears, as in the push-failure test above.
    const parent = await realpath(path.dirname(bare));
    const target = await realpath(bare);
    assert.equal(path.relative(parent, target), "specs.git");
    await rm(target, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });

    const result = await callTool(url, tokens.alice, "spec_patch", patchArgs({ requestId: "w-mirror-guard" }));
    assert.equal(result.isError, true, JSON.stringify(result.structuredContent ?? {}).slice(0, 800));
    assert.equal(result.structuredContent.error.causeCode, "GIT_PUSH_FAILED");
    // The mirror must not land a foreign history: HEAD either stays at the
    // local commit or advances only to a descendant of it (soft-reset land
    // when the replayed tip happens to share the local SHA).
    const headAfter = await git(cloneDir, ["rev-parse", "HEAD"]);
    const headIsDescendant = headAfter === headBefore || await execFileAsync("git", ["merge-base", "--is-ancestor", headBefore, headAfter], { cwd: cloneDir })
      .then(() => true).catch(() => false);
    assert.ok(headIsDescendant, "clone HEAD must not move to an unrelated commit");
    assert.equal(await readFile(editedReadme, "utf8"), editedTasks, "uncommitted edit must survive byte-for-byte");
    const cherryPickHead = await execFileAsync("git", ["rev-parse", "--verify", "-q", "CHERRY_PICK_HEAD"], { cwd: cloneDir })
      .then(() => true).catch(() => false);
    assert.equal(cherryPickHead, false, "no cherry-pick may be left in progress");
  });

  it("reconciles only the service index delta after a mirror landing, preserving operator staging", async () => {
    const { bare, cloneDir, url, tokens } = await setup();
    const tasksPath = path.join(cloneDir, ".specs", "spec-kernel", "TASKS.md");
    const readmePath = path.join(cloneDir, ".specs", "spec-kernel", "README.md");
    const parent = await realpath(path.dirname(bare));
    const target = await realpath(bare);
    assert.equal(path.relative(parent, target), "specs.git");
    await rm(target, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
    // During the failed push: stage an operator edit to the very file the
    // bot patch touches (TASKS.md) plus an unrelated staged README edit.
    const original = GitClient.prototype.run;
    let stagedTasks = null;
    GitClient.prototype.run = async function (command, options) {
      if (stagedTasks === null && command[0] === "ls-remote") {
        stagedTasks = `${await readFile(tasksPath, "utf8")}\nOperator staged tail\n`;
        await writeFile(tasksPath, stagedTasks);
        await execFileAsync("git", ["-C", cloneDir, "add", "--", ".specs/spec-kernel/TASKS.md"]);
        await writeFile(readmePath, `${await readFile(readmePath, "utf8")}\nOperator README tail\n`);
        await execFileAsync("git", ["-C", cloneDir, "add", "--", ".specs/spec-kernel/README.md"]);
      }
      return original.call(this, command, options);
    };
    let result;
    try {
      result = await callTool(url, tokens.alice, "spec_patch", patchArgs({ requestId: "w-mirror-index" }));
    } finally {
      GitClient.prototype.run = original;
    }
    assert.equal(result.isError, true, JSON.stringify(result.structuredContent ?? {}).slice(0, 800));
    assert.equal(result.structuredContent.error.causeCode, "GIT_PUSH_FAILED");
    assert.match(await git(cloneDir, ["log", "--format=%s", "-1"]), /spec\(stgmt\/alpha\): apply/u, "mirror must land the bot commit by soft reset");
    // git cherry-pick --abort restores conflicted worktree files from the
    // index by design; the operator staging itself (the index entry) is
    // what per-path reconcile must preserve.
    assert.ok(stagedTasks !== null, "injection must have staged the operator edits");
    const stagedPaths = (await git(cloneDir, ["diff", "--cached", "--name-only"])).split(/\r?\n/u).filter(Boolean);
    assert.deepEqual([...stagedPaths].sort(), [".specs/spec-kernel/README.md", ".specs/spec-kernel/TASKS.md"], `only operator staging may remain staged, got ${JSON.stringify(stagedPaths)}`);
    assert.ok(stagedPaths.includes(".specs/spec-kernel/README.md"), `operator README staging must remain staged, got ${JSON.stringify(stagedPaths)}`);
  });

  it("clears the landed service delta from the clone index after a soft-reset mirror landing", async () => {
    const { bare, cloneDir, url, tokens } = await setup();
    const tasksPath = path.join(cloneDir, ".specs", "spec-kernel", "TASKS.md");
    const operatorEdit = `${await readFile(tasksPath, "utf8")}\nOperator unstaged tail\n`;
    await writeFile(tasksPath, operatorEdit);
    const parent = await realpath(path.dirname(bare));
    const target = await realpath(bare);
    assert.equal(path.relative(parent, target), "specs.git");
    await rm(target, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
    const result = await callTool(url, tokens.alice, "spec_patch", patchArgs({ requestId: "w-mirror-reset" }));
    assert.equal(result.isError, true, JSON.stringify(result.structuredContent ?? {}).slice(0, 800));
    assert.equal(result.structuredContent.error.causeCode, "GIT_PUSH_FAILED");
    assert.match(await git(cloneDir, ["log", "--format=%s", "-1"]), /spec\(stgmt\/alpha\): apply/u, "mirror must land the bot commit by soft reset");
    assert.equal(await git(cloneDir, ["diff", "--cached", "--name-only"]), "", "landed service delta must be reconciled out of the clone index");
    assert.equal(await readFile(tasksPath, "utf8"), operatorEdit, "operator unstaged worktree bytes must survive the landing");
  });

  it("refuses the archive mirror landing safely when reset obstacles remain, preserving operator staging", async () => {
    const { bare, cloneDir, url, tokens } = await setup();
    const tasksPath = path.join(cloneDir, ".specs", "spec-kernel", "TASKS.md");
    const parent = await realpath(path.dirname(bare));
    const target = await realpath(bare);
    assert.equal(path.relative(parent, target), "specs.git");
    await rm(target, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
    // During the failed push: stage an operator edit to TASKS.md (a path
    // the archive bot commit deletes) so the mirror cherry-pick is blocked.
    // Sync materialized the archived tree in the main worktree, so the
    // reset-obstacle guard refuses the soft-reset fallback by design (the
    // target introduces paths already on disk); the landing must not occur
    // and the operator staging must survive untouched.
    const original = GitClient.prototype.run;
    let stagedTasks = null;
    GitClient.prototype.run = async function (command, options) {
      if (stagedTasks === null && command[0] === "ls-remote") {
        stagedTasks = `${await readFile(tasksPath, "utf8")}\nOperator staged tail\n`;
        await writeFile(tasksPath, stagedTasks);
        await execFileAsync("git", ["-C", cloneDir, "add", "--", ".specs/spec-kernel/TASKS.md"]);
        // Make the reset obstacle explicit: the archive destination already
        // exists on disk (materialized by sync before the failed push).
        const archiveObstacle = path.join(cloneDir, ".specs", "archive", "spec-kernel", "README.md");
        await mkdir(path.dirname(archiveObstacle), { recursive: true });
        await writeFile(archiveObstacle, "Operator archive obstacle\n");
      }
      return original.call(this, command, options);
    };
    let result;
    try {
      result = await callTool(url, tokens.alice, "spec_patch", {
        intent: "archiveSpec",
        spec: "spec-kernel",
        reason: "archive the fixture through a failed push",
        dryRun: false,
        requestId: "w-archive-mirror",
      });
    } finally {
      GitClient.prototype.run = original;
    }
    assert.ok(stagedTasks !== null, "injection must have staged the operator edit");
    assert.equal(result.isError, true, JSON.stringify(result.structuredContent ?? {}).slice(0, 800));
    assert.equal(result.structuredContent.error.causeCode, "GIT_PUSH_FAILED");
    assert.equal(await git(cloneDir, ["log", "--format=%s", "-1"]), "seed spec-spec-kernel", "no partial landing may occur when the obstacle guard refuses");
    const stagedPaths = (await git(cloneDir, ["diff", "--cached", "--name-only"])).split(/\r?\n/u).filter(Boolean);
    assert.deepEqual(stagedPaths, [".specs/spec-kernel/TASKS.md"], "operator staging must survive untouched");
    const indexTree = await git(cloneDir, ["ls-files", "--stage", "--", ".specs/archive/spec-kernel"]);
    assert.equal(indexTree, "", "archive documents must not be indexed without a landing");
  });

  it("preserves an operator mode-only staged change across a soft-reset mirror landing", async () => {
    const { bare, cloneDir, url, tokens } = await setup();
    const tasksPath = path.join(cloneDir, ".specs", "spec-kernel", "TASKS.md");
    const readmeRel = ".specs/spec-kernel/README.md";
    const parent = await realpath(path.dirname(bare));
    const target = await realpath(bare);
    assert.equal(path.relative(parent, target), "specs.git");
    await rm(target, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
    const original = GitClient.prototype.run;
    let injected = false;
    GitClient.prototype.run = async function (command, options) {
      if (!injected && command[0] === "ls-remote") {
        injected = true;
        await writeFile(tasksPath, `${await readFile(tasksPath, "utf8")}\nOperator unstaged tail\n`);
        await execFileAsync("git", ["-C", cloneDir, "update-index", "--chmod=+x", "--", readmeRel]);
      }
      return original.call(this, command, options);
    };
    let result;
    try {
      result = await callTool(url, tokens.alice, "spec_patch", patchArgs({ requestId: "w-mode-mirror" }));
    } finally {
      GitClient.prototype.run = original;
    }
    assert.ok(injected, "injection must have staged the operator mode change");
    assert.equal(result.isError, true, JSON.stringify(result.structuredContent ?? {}).slice(0, 800));
    assert.equal(result.structuredContent.error.causeCode, "GIT_PUSH_FAILED");
    assert.match(await git(cloneDir, ["log", "--format=%s", "-1"]), /spec\(stgmt\/alpha\): apply/u, "mirror must land the bot commit by soft reset");
    const stagedPaths = (await git(cloneDir, ["diff", "--cached", "--name-only"])).split(/\r?\n/u).filter(Boolean);
    assert.deepEqual(stagedPaths, [readmeRel], "only the operator mode-only staging may remain staged after reconcile");
    const readmeEntry = (await git(cloneDir, ["ls-files", "--stage", "--", readmeRel])).trim();
    assert.match(readmeEntry, /^100755 /u, "operator mode change must survive the landing");
  });

  it("reconciles a mode-only staged entry on a bot-modified path after a soft-reset mirror landing", async () => {
    const { bare, cloneDir, url, tokens } = await setup();
    const tasksRel = ".specs/spec-kernel/TASKS.md";
    const parent = await realpath(path.dirname(bare));
    const target = await realpath(bare);
    assert.equal(path.relative(parent, target), "specs.git");
    await rm(target, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
    const original = GitClient.prototype.run;
    let injected = false;
    GitClient.prototype.run = async function (command, options) {
      if (!injected && command[0] === "ls-remote") {
        injected = true;
        await execFileAsync("git", ["-C", cloneDir, "update-index", "--chmod=+x", "--", tasksRel]);
      }
      return original.call(this, command, options);
    };
    let result;
    try {
      result = await callTool(url, tokens.alice, "spec_patch", patchArgs({ requestId: "w-mode-botpath" }));
    } finally {
      GitClient.prototype.run = original;
    }
    assert.ok(injected, "injection must have staged the operator mode change");
    assert.equal(result.isError, true, JSON.stringify(result.structuredContent ?? {}).slice(0, 800));
    assert.equal(result.structuredContent?.error?.causeCode, "GIT_PUSH_FAILED");
    assert.match(await git(cloneDir, ["log", "--format=%s", "-1"]), /spec\(stgmt\/alpha\): apply/u, "mirror must land the bot commit by soft reset");
    const stagedPaths = (await git(cloneDir, ["diff", "--cached", "--name-only"])).split(/\r?\n/u).filter(Boolean);
    assert.deepEqual(stagedPaths, [tasksRel], "only the operator mode-only staging may remain staged after reconcile");
    const tasksEntry = (await git(cloneDir, ["ls-files", "--stage", "--", tasksRel])).trim();
    const headOid = (await git(cloneDir, ["rev-parse", `HEAD:${tasksRel}`])).trim();
    assert.equal(tasksEntry, `100755 ${headOid} 0\t${tasksRel}`, "index TASKS entry must carry bot content with the operator mode restored");
  });

  it("replays a clone commit whose content already landed on the remote under another SHA", async () => {
    const { bare, cloneDir, url, tokens } = await setup();
    await git(cloneDir, ["config", "user.email", "bot@example.invalid"]);
    await git(cloneDir, ["config", "user.name", "spec-bot"]);
    await writeFile(path.join(cloneDir, "ALREADY.md"), "# already landed\n");
    await git(cloneDir, ["add", "."]);
    await git(cloneDir, ["commit", "-m", "local-only: already landed content"]);

    const operator = await tempDir("spec-write-already-");
    await execFileAsync("git", ["clone", bare, operator]);
    await git(operator, ["checkout", "-B", SPEC_BRANCH, `origin/${SPEC_BRANCH}`]);
    await git(operator, ["config", "user.email", "operator@example.invalid"]);
    await git(operator, ["config", "user.name", "operator"]);
    await writeFile(path.join(operator, "ALREADY.md"), "# already landed\n");
    await execFileAsync("git", ["-C", operator, "add", "."]);
    await git(operator, ["commit", "-m", "chore: same content landed out of band"]);
    await execFileAsync("git", ["-C", operator, "push", "-q", "origin", `HEAD:refs/heads/${SPEC_BRANCH}`]);
    await rm(operator, { recursive: true, force: true });

    const result = await callTool(url, tokens.alice, "spec_patch", patchArgs({ requestId: "w-already-replay" }));
    assert.equal(result.isError, false, JSON.stringify(result.structuredContent ?? {}).slice(0, 800));
    assert.equal(result.structuredContent.data.outcome, "APPLIED");
    const log = await git(bare, ["log", "--format=%s", "-4", SPEC_BRANCH]);
    assert.match(log, /local-only: already landed content/u, "the became-empty replay must be preserved as an empty commit");
    assert.match(log, /apply/u, "the bot commit must land on top");
  });

  it("surfaces a clone-index reset failure during a failed-push mirror landing", async () => {
    const { bare, cloneDir, url, tokens } = await setup();
    const tasksPath = path.join(cloneDir, ".specs", "spec-kernel", "TASKS.md");
    await writeFile(tasksPath, `${await readFile(tasksPath, "utf8")}\nOperator unstaged tail\n`);
    const parent = await realpath(path.dirname(bare));
    const target = await realpath(bare);
    assert.equal(path.relative(parent, target), "specs.git");
    await rm(target, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
    const original = GitClient.prototype.run;
    let injected = false;
    GitClient.prototype.run = async function (command, options) {
      if (!injected && command[0] === "reset" && command.includes("--")
        && command.includes(".specs/spec-kernel/TASKS.md")) {
        injected = true;
        throw new Error("injected mirror index reset failure");
      }
      return original.call(this, command, options);
    };
    let result;
    try {
      result = await callTool(url, tokens.alice, "spec_patch", patchArgs({ requestId: "w-mirror-reset-failure" }));
    } finally {
      GitClient.prototype.run = original;
    }
    assert.ok(injected, "the mirror landing must attempt the per-path index reset");
    assert.equal(result.isError, true, JSON.stringify(result.structuredContent ?? {}).slice(0, 800));
    assert.equal(result.structuredContent.error.causeCode, "GIT_PUSH_FAILED");
    assert.equal(result.structuredContent.error.message,
      "write applied locally but the mirror landing could not reconcile the clone index: index reset failed for .specs/spec-kernel/TASKS.md: injected mirror index reset failure");
  });

  it("surfaces a mode-restore failure after an operator mode-only stage", async () => {
    const { bare, cloneDir, url, tokens } = await setup();
    const tasksRel = ".specs/spec-kernel/TASKS.md";
    const parent = await realpath(path.dirname(bare));
    const target = await realpath(bare);
    assert.equal(path.relative(parent, target), "specs.git");
    await rm(target, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
    const original = GitClient.prototype.run;
    let staged = false;
    let failedRestore = false;
    GitClient.prototype.run = async function (command, options) {
      if (!staged && command[0] === "ls-remote") {
        staged = true;
        await execFileAsync("git", ["-C", cloneDir, "update-index", "--chmod=+x", "--", tasksRel]);
      }
      if (staged && !failedRestore && command[0] === "update-index" && command.includes("--cacheinfo")
        && command.some((argument) => typeof argument === "string" && argument.includes(tasksRel))) {
        failedRestore = true;
        throw new Error("injected mirror update-index failure");
      }
      return original.call(this, command, options);
    };
    let result;
    try {
      result = await callTool(url, tokens.alice, "spec_patch", patchArgs({ requestId: "w-mirror-mode-failure" }));
    } finally {
      GitClient.prototype.run = original;
    }
    assert.ok(staged, "the operator mode change must be staged before the landing");
    assert.ok(failedRestore, "the mirror landing must attempt the operator mode restore");
    assert.equal(result.isError, true, JSON.stringify(result.structuredContent ?? {}).slice(0, 800));
    assert.equal(result.structuredContent.error.causeCode, "GIT_PUSH_FAILED");
    assert.equal(result.structuredContent.error.message,
      "write applied locally but the mirror landing could not reconcile the clone index: operator mode restore failed for .specs/spec-kernel/TASKS.md: injected mirror update-index failure");
  });

  it("surfaces a soft-reset failure during a failed-push mirror landing", async () => {
    const { bare, cloneDir, url, tokens } = await setup();
    const tasksPath = path.join(cloneDir, ".specs", "spec-kernel", "TASKS.md");
    await writeFile(tasksPath, `${await readFile(tasksPath, "utf8")}\nOperator unstaged tail\n`);
    const parent = await realpath(path.dirname(bare));
    const target = await realpath(bare);
    assert.equal(path.relative(parent, target), "specs.git");
    await rm(target, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
    const original = GitClient.prototype.run;
    let injected = false;
    GitClient.prototype.run = async function (command, options) {
      if (!injected && command[0] === "reset" && command[1] === "--soft") {
        injected = true;
        throw new Error("injected mirror soft reset failure");
      }
      return original.call(this, command, options);
    };
    let result;
    try {
      result = await callTool(url, tokens.alice, "spec_patch", patchArgs({ requestId: "w-mirror-soft-failure" }));
    } finally {
      GitClient.prototype.run = original;
    }
    assert.ok(injected, "the mirror landing must attempt the guarded soft reset");
    assert.equal(result.isError, true, JSON.stringify(result.structuredContent ?? {}).slice(0, 800));
    assert.equal(result.structuredContent.error.causeCode, "GIT_PUSH_FAILED");
    assert.equal(result.structuredContent.error.message,
      "write applied locally but the mirror landing could not reconcile the clone index: soft reset failed: injected mirror soft reset failure");
  });

  it("reconciles a bot-added document absent from the pre-landing index after a soft-reset mirror landing", async () => {
    const { bare, cloneDir, url, tokens } = await setup();
    const addedRel = ".specs/spec-kernel/GLOSSARY.yaml";
    const before = await git(cloneDir, ["ls-files", "--", addedRel]);
    assert.equal(before, "", "fixture must not have the new document in the pre-landing index");
    const tasksPath = path.join(cloneDir, ".specs", "spec-kernel", "TASKS.md");
    const operatorEdit = `${await readFile(tasksPath, "utf8")}\nOperator unstaged tail\n`;
    await writeFile(tasksPath, operatorEdit);
    const parent = await realpath(path.dirname(bare));
    const target = await realpath(bare);
    assert.equal(path.relative(parent, target), "specs.git");
    await rm(target, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
    const addition = "schema: omp-spec-kit/glossary@1\nterms: {}\n";
    // The dirty TASKS.md blocks the cherry-pick of a bot commit that both
    // edits TASKS.md and adds GLOSSARY.yaml; the guarded soft reset then
    // lands the new document while GLOSSARY.yaml is absent from the
    // pre-landing index and from disk, exercising the bot-added reconcile arm.
    const result = await callTool(url, tokens.alice, "spec_patch", patchArgs({
      requestId: "w-mirror-added-document",
      operations: [
        { kind: "replace_document", document: "GLOSSARY.yaml", content: addition },
        { kind: "insert_at_eof", document: "TASKS.md", text: "\nbot added-document marker\n" },
      ],
    }));
    assert.equal(result.isError, true, JSON.stringify(result.structuredContent ?? {}).slice(0, 800));
    assert.equal(result.structuredContent.error.causeCode, "GIT_PUSH_FAILED");
    assert.match(await git(cloneDir, ["log", "--format=%s", "-1"]), /spec\(stgmt\/alpha\): apply/u,
      "mirror must land the bot commit by soft reset");
    const headPath = await git(cloneDir, ["ls-tree", "-r", "--name-only", "HEAD", "--", addedRel]);
    assert.equal(headPath, addedRel, "the bot-added document must exist in the landed HEAD");
    const staged = await git(cloneDir, ["diff", "--cached", "--name-only"]);
    assert.equal(staged, "",
      "the bot-added path must reconcile out of the clone index instead of remaining a staged deletion");
    const indexed = await git(cloneDir, ["ls-files", "--", addedRel]);
    assert.equal(indexed, addedRel, "the bot-added document must be present in the clone index after reconciliation");
    assert.equal(await readFile(tasksPath, "utf8"), operatorEdit, "operator worktree bytes must survive the landing");
    const followUp = await callTool(url, tokens.alice, "spec_patch", patchArgs({ requestId: "w-after-added-document" }));
    assert.equal(followUp.structuredContent?.error?.causeCode, "GIT_PUSH_FAILED",
      "a follow-up write must pass the staged-main guard and fail only on the missing remote");
  });

  it("refuses a replay that deletes a file the moved remote modified, preserving the clone", async () => {
    const { bare, cloneDir, url, tokens } = await setup();
    await git(cloneDir, ["config", "user.email", "bot@example.invalid"]);
    await git(cloneDir, ["config", "user.name", "spec-bot"]);
    await execFileAsync("git", ["rm", "-q", ".specs/spec-kernel/FR.md"], { cwd: cloneDir });
    await git(cloneDir, ["commit", "-m", "local-only: delete FR"]);
    const headBefore = await git(cloneDir, ["rev-parse", "HEAD"]);

    const operator = await tempDir("spec-write-modify-");
    await execFileAsync("git", ["clone", bare, operator]);
    await git(operator, ["checkout", "-B", SPEC_BRANCH, `origin/${SPEC_BRANCH}`]);
    await git(operator, ["config", "user.email", "operator@example.invalid"]);
    await git(operator, ["config", "user.name", "operator"]);
    const frPath = path.join(operator, ".specs", "spec-kernel", "FR.md");
    await writeFile(frPath, `${await readFile(frPath, "utf8")}\noperator tail\n`);
    await execFileAsync("git", ["-C", operator, "add", "."]);
    await git(operator, ["commit", "-m", "chore: modify FR"]);
    await execFileAsync("git", ["-C", operator, "push", "-q", "origin", `HEAD:refs/heads/${SPEC_BRANCH}`]);
    await rm(operator, { recursive: true, force: true });

    const result = await callTool(url, tokens.alice, "spec_patch", patchArgs({ requestId: "w-replay-conflict" }));
    assert.equal(result.isError, true, JSON.stringify(result.structuredContent ?? {}).slice(0, 800));
    assert.equal(result.structuredContent.error.causeCode, "GIT_PUSH_FAILED");
    assert.equal(await git(cloneDir, ["rev-parse", "HEAD"]), headBefore, "clone HEAD must not move on a conflicting replay");
    assert.match(await git(cloneDir, ["log", "--format=%s", "-1"]), /local-only: delete FR/u);
  });

  it("replays a landed reconciled write from the recovery pre-flight instead of refusing it", async () => {
    const { bare, service, worktree, url, tokens } = await setup();
    const args = patchArgs({
      requestId: "w-reconciled-replay",
      operations: [{ kind: "insert_at_eof", document: "TASKS.md", text: "\nreconciled replay marker\n" }],
    });
    const first = await callTool(url, tokens.alice, "spec_patch", args);
    assert.equal(first.isError, false, JSON.stringify(first.structuredContent?.error ?? {}));
    assert.equal(first.structuredContent.data.outcome, "APPLIED");
    const commit = await git(bare, ["rev-parse", SPEC_BRANCH]);
    const parent = await git(bare, ["rev-parse", `${SPEC_BRANCH}^`]);
    const parentTree = await git(bare, ["rev-parse", `${parent}^{tree}`]);
    // Rewrite the journal record into the shape a reconcile-retry landing
    // leaves behind: rebased commit, pre-rebase staged tree retained,
    // reconciled binding fields recorded.
    const scope = authorityScope({ project: "stgmt/alpha", spec: "spec-kernel", topic: null, worktree });
    const key = scratchWriteKey("w-reconciled-replay", scope);
    const saved = await service.store.getScopedAuthority("write-intent", scope, key);
    assert.equal(saved.status, "present", "write intent must be journaled");
    const reconciledValue = { ...saved.value, state: "confirmed", reconciled: true,
      allowedPaths: [".specs/spec-kernel/"], baseCommit: parent, tree: parentTree };
    const rewritten = await service.store.compareAndSetScopedAuthority("write-intent", scope, key, saved.digest, reconciledValue);
    assert.equal(rewritten.ok, true);
    const before = await git(bare, ["rev-parse", SPEC_BRANCH]);
    const replay = await callTool(url, tokens.alice, "spec_patch", args);
    assert.equal(replay.isError, false, JSON.stringify(replay.structuredContent ?? {}).slice(0, 800));
    assert.equal(replay.structuredContent.data.outcome, "APPLIED");
    assert.equal(await git(bare, ["rev-parse", SPEC_BRANCH]), before, "a reconciled replay must not create another commit");
    assert.equal(commit, before);
  });

  it("clears a bot-deleted document from the clone index after a soft-reset mirror landing", async () => {
    const { bare, cloneDir, url, tokens } = await setup();
    const deletedRel = ".specs/spec-kernel/FILE_CHANGES.md";
    const tasksPath = path.join(cloneDir, ".specs", "spec-kernel", "TASKS.md");
    const operatorEdit = `${await readFile(tasksPath, "utf8")}\nOperator unstaged tail\n`;
    await writeFile(tasksPath, operatorEdit);
    const parent = await realpath(path.dirname(bare));
    const target = await realpath(bare);
    assert.equal(path.relative(parent, target), "specs.git");
    await rm(target, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
    const result = await callTool(url, tokens.alice, "spec_patch", patchArgs({
      requestId: "w-mirror-delete",
      operations: [
        { kind: "delete_document", document: "FILE_CHANGES.md" },
        { kind: "insert_at_eof", document: "TASKS.md", text: "\nbot delete-landing marker\n" },
      ],
    }));
    assert.equal(result.isError, true, JSON.stringify(result.structuredContent ?? {}).slice(0, 800));
    assert.equal(result.structuredContent.error.causeCode, "GIT_PUSH_FAILED", JSON.stringify(result.structuredContent ?? {}).slice(0, 1200));
    assert.match(await git(cloneDir, ["log", "--format=%s", "-1"]), /spec\(stgmt\/alpha\): apply/u, "mirror must land the deleting bot commit by soft reset");
    assert.equal(await git(cloneDir, ["ls-tree", "-r", "--name-only", "HEAD", "--", deletedRel]), "", "landed HEAD must no longer contain the deleted document");
    assert.equal(await git(cloneDir, ["diff", "--cached", "--name-only"]), "", "deleted-path index entry must reconcile out of the clone index");
    assert.equal(await git(cloneDir, ["ls-files", "--", deletedRel]), "", "deleted document must be absent from the clone index");
    assert.equal(await readFile(tasksPath, "utf8"), operatorEdit, "operator worktree bytes must survive the landing");
    const followUp = await callTool(url, tokens.alice, "spec_patch", patchArgs({ requestId: "w-after-deleted-document" }));
    assert.equal(followUp.structuredContent?.error?.causeCode, "GIT_PUSH_FAILED",
      "a follow-up write must pass the staged-main guard and fail only on the missing remote");
  });

  it("surfaces a pre-landing HEAD read failure during a failed-push mirror landing", async () => {
    const { bare, cloneDir, url, tokens } = await setup();
    const tasksPath = path.join(cloneDir, ".specs", "spec-kernel", "TASKS.md");
    await writeFile(tasksPath, `${await readFile(tasksPath, "utf8")}\nOperator unstaged tail\n`);
    const parent = await realpath(path.dirname(bare));
    const target = await realpath(bare);
    assert.equal(path.relative(parent, target), "specs.git");
    await rm(target, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
    const headBefore = await git(cloneDir, ["rev-parse", "HEAD"]);
    const originalRun = GitClient.prototype.run;
    const originalRevParse = GitClient.prototype.revParse;
    let pickAborted = false;
    let injected = false;
    GitClient.prototype.run = async function (command, options) {
      if (command[0] === "cherry-pick" && command.includes("--abort")) pickAborted = true;
      return originalRun.call(this, command, options);
    };
    GitClient.prototype.revParse = async function (ref, options) {
      if (pickAborted && !injected && ref === "HEAD") {
        injected = true;
        throw new Error("injected mirror pre-landing HEAD failure");
      }
      return originalRevParse.call(this, ref, options);
    };
    let result;
    try {
      result = await callTool(url, tokens.alice, "spec_patch", patchArgs({ requestId: "w-mirror-head-read-failure" }));
    } finally {
      GitClient.prototype.run = originalRun;
      GitClient.prototype.revParse = originalRevParse;
    }
    assert.ok(injected, "the mirror landing must read the pre-landing HEAD");
    assert.equal(result.isError, true, JSON.stringify(result.structuredContent ?? {}).slice(0, 800));
    assert.equal(result.structuredContent.error.causeCode, "GIT_PUSH_FAILED");
    assert.equal(result.structuredContent.error.message,
      "write applied locally but the mirror landing could not reconcile the clone index: pre-landing HEAD read failed: injected mirror pre-landing HEAD failure");
    assert.equal(await git(cloneDir, ["rev-parse", "HEAD"]), headBefore, "a failed pre-landing read must not move HEAD");
  });

  it("surfaces an index enumeration failure during a failed-push mirror landing", async () => {
    const { bare, cloneDir, url, tokens } = await setup();
    const tasksPath = path.join(cloneDir, ".specs", "spec-kernel", "TASKS.md");
    await writeFile(tasksPath, `${await readFile(tasksPath, "utf8")}\nOperator unstaged tail\n`);
    const parent = await realpath(path.dirname(bare));
    const target = await realpath(bare);
    assert.equal(path.relative(parent, target), "specs.git");
    await rm(target, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
    const originalRun = GitClient.prototype.run;
    let softReset = false;
    let injected = false;
    GitClient.prototype.run = async function (command, options) {
      const output = await originalRun.call(this, command, options);
      if (command[0] === "reset" && command[1] === "--soft") softReset = true;
      if (softReset && !injected && command[0] === "ls-files" && command.includes("--stage") && command.includes("--")) {
        injected = true;
        throw new Error("injected mirror index enumeration failure");
      }
      return output;
    };
    let result;
    try {
      result = await callTool(url, tokens.alice, "spec_patch", patchArgs({ requestId: "w-mirror-index-enumeration-failure" }));
    } finally {
      GitClient.prototype.run = originalRun;
    }
    assert.ok(injected, "the mirror landing must enumerate the landed index");
    assert.equal(result.isError, true, JSON.stringify(result.structuredContent ?? {}).slice(0, 800));
    assert.equal(result.structuredContent.error.causeCode, "GIT_PUSH_FAILED");
    assert.equal(result.structuredContent.error.message,
      "write applied locally but the mirror landing could not reconcile the clone index: index enumeration failed: injected mirror index enumeration failure");
  });

  it("surfaces a tree enumeration failure during a failed-push mirror landing", async () => {
    const { bare, cloneDir, url, tokens } = await setup();
    const tasksPath = path.join(cloneDir, ".specs", "spec-kernel", "TASKS.md");
    await writeFile(tasksPath, `${await readFile(tasksPath, "utf8")}\nOperator unstaged tail\n`);
    const parent = await realpath(path.dirname(bare));
    const target = await realpath(bare);
    assert.equal(path.relative(parent, target), "specs.git");
    await rm(target, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
    const originalRun = GitClient.prototype.run;
    let softReset = false;
    let injected = false;
    GitClient.prototype.run = async function (command, options) {
      const output = await originalRun.call(this, command, options);
      if (command[0] === "reset" && command[1] === "--soft") softReset = true;
      if (softReset && !injected && command[0] === "ls-tree" && command.includes("--")) {
        injected = true;
        throw new Error("injected mirror tree enumeration failure");
      }
      return output;
    };
    let result;
    try {
      result = await callTool(url, tokens.alice, "spec_patch", patchArgs({ requestId: "w-mirror-tree-enumeration-failure" }));
    } finally {
      GitClient.prototype.run = originalRun;
    }
    assert.ok(injected, "the mirror landing must enumerate the landed bot tree");
    assert.equal(result.isError, true, JSON.stringify(result.structuredContent ?? {}).slice(0, 800));
    assert.equal(result.structuredContent.error.causeCode, "GIT_PUSH_FAILED");
    assert.match(result.structuredContent.error.message,
      /^write applied locally but the mirror landing could not reconcile the clone index: tree enumeration failed for [0-9a-f]{40}: injected mirror tree enumeration failure$/u);
  });
});

const ARCHIVE_RECEIPT = Object.freeze({
  proposalHash: "a".repeat(64),
  archive: { spec: "demo", destination: ".specs/archive/demo", fileCount: 1 },
  changedDocuments: [{ path: ".specs/demo/README.md", beforeSha256: sha256("# live\n"), afterSha256: null }],
});

async function pipelineFixture({
  receipt = ARCHIVE_RECEIPT,
  commitError = null,
  staged = true,
  branchArchived = false,
  readArchive = true,
  worktreeArchived = false,
  applied = false,
} = {}) {
  const base = await tempDir("spec-pipeline-");
  const readRoot = path.join(base, "read");
  const worktreeDir = path.join(base, "worktree");
  const bare = path.join(base, "remote.git");
  const mountDir = path.join(base, "mount");
  const mirrorDir = path.join(mountDir, "mirror.git");
  if (readArchive) {
    await mkdir(path.join(readRoot, ".specs", "archive", "demo"), { recursive: true });
    await writeFile(path.join(readRoot, ".specs", "archive", "demo", "README.md"), "# archived\n");
  }
  await mkdir(path.join(worktreeDir, ".specs", "demo"), { recursive: true });
  await writeFile(path.join(worktreeDir, ".specs", "demo", "README.md"), "# live\n");
  const binding = {
    schema: "omp-spec-kit/spec-binding@1",
    project: "stgmt/alpha",
    spec: "demo",
    repo: bare,
    branch: "spec-demo",
    createdAt: "2026-11-21T00:00:00.000Z",
  };
  await writeFile(path.join(worktreeDir, ".spec-kit.json"), `${JSON.stringify(binding, null, 2)}\n`);
  await git(base, ["init", "--bare", bare]);
  await git(worktreeDir, ["init", "-b", "spec-demo"]);
  await git(worktreeDir, ["config", "user.name", IDENTITY.name]);
  await git(worktreeDir, ["config", "user.email", IDENTITY.email]);
  await git(worktreeDir, ["remote", "add", "origin", bare]);
  await git(worktreeDir, ["add", "."]);
  await git(worktreeDir, ["commit", "-m", "fixture"]);
  const baseHead = await git(worktreeDir, ["rev-parse", "HEAD"]);
  if (branchArchived) {
    await mkdir(path.join(worktreeDir, ".specs", "archive"), { recursive: true });
    await git(worktreeDir, ["mv", ".specs/demo", ".specs/archive/demo"]);
    binding.archive = { at: "2026-11-21T00:00:00.000Z", by: "alice", path: ".specs/archive/demo", reason: "archive the demo" };
    await writeFile(path.join(worktreeDir, ".spec-kit.json"), `${JSON.stringify(binding, null, 2)}\n`);
    await git(worktreeDir, ["add", "."]);
    await git(worktreeDir, ["commit", "-m", "archived fixture"]);
  }
  await git(worktreeDir, ["push", "origin", "HEAD:refs/heads/spec-demo"]);
  const head = await git(worktreeDir, ["rev-parse", "HEAD"]);
  const gitClient = new GitClient();
  await ensureMirror({ git: gitClient, repoUrl: bare, mirrorDir, cwd: mountDir });
  const store = await createStore({ file: path.join(base, "ledger"), driver: "jsonl" });
  const calls = [];
  const refreshes = [];
  const forgotten = [];
  const input = { intent: "archiveSpec", spec: "demo", dryRun: false, requestId: "pipeline-1", reason: "archive the demo" };
  const ctx = { identity: { login: "alice" }, role: "owner" };
  if (branchArchived && !staged) {
    const scope = { project: "stgmt/alpha", repository: repositoryBindingId(bare), spec: "demo", topic: null };
    const key = scratchWriteKey(input.requestId, scope), principal = instructionPrincipal(ctx);
    const requestHash = sha256(canonicalJson({ project: "stgmt/alpha", spec: "demo", topic: null, args: input, principal }));
    const tree = await git(worktreeDir, ["rev-parse", `${head}^{tree}`]);
    const saved = await store.compareAndSetScopedAuthority("write-intent", scope, key, null, {
      schema: "omp-spec-kit/scratch-write-intent@1", scope, key, requestHash, principal, baseCommit: baseHead,
      state: "confirmed", tree, commit: head, response: { outcome: "APPLIED", proposalHash: receipt.proposalHash, receipt },
    });
    assert.equal(saved.ok, true);
  }
  const add = GitClient.prototype.add, commit = GitClient.prototype.commit, runBounded = GitClient.prototype.runBounded;
  GitClient.prototype.add = async function (paths, options) { calls.push({ op: "add", paths }); return add.call(this, paths, options); };
  GitClient.prototype.commit = async function (...args) { calls.push({ op: "commit" }); if (commitError) throw commitError; return commit.apply(this, args); };
  GitClient.prototype.runBounded = async function (args, options) { if (args[0] === "push") calls.push({ op: "push" }); return runBounded.call(this, args, options); };
  const pipeline = createWritePipeline({
    mounts: {
      acquireWriteLock: async () => () => {},
      worktreeFor: async () => ({ git: gitClient, cwd: worktreeDir, mirrorDir, repoUrl: bare, head, ref: "refs/remotes/origin/spec-demo", key: "fixture", branch: "spec-demo", archived: worktreeArchived }),
      projectRoot: async () => readRoot,
      serviceFor: () => ({
        runQuery: async () => ({ ok: true, data: { outcome: "APPLIED", receipt } }),
        forgetApplied: (requestId) => { forgotten.push(requestId); },
        hasApplied: () => applied,
      }),
      refreshProject: async () => { refreshes.push("refresh"); },
    },
    claims: { get: () => null },
    identity: IDENTITY,
    logger: () => {},
    store,
    checkoutFaultInjector: readArchive ? null : (point) => { if (point === "before-swap") throw new Error("injected staging failure"); },
  });
  try {
    const result = await pipeline.specPatch({ args: input, ctx, project: "stgmt/alpha", requestId: "pipeline-1" });
    return { result, calls, refreshes, forgotten, worktreeDir, bare, head };
  } finally {
    GitClient.prototype.add = add;
    GitClient.prototype.commit = commit;
    GitClient.prototype.runBounded = runBounded;
    await store.close();
  }
}

describe("write pipeline archive staging", () => {
  it("stages the archive move instead of copying the source the kernel removed", async () => {
    const { result, calls, worktreeDir, bare } = await pipelineFixture();
    assert.equal(result.envelope.ok, true, JSON.stringify(result.envelope.error ?? {}));
    assert.deepEqual(calls[0], { op: "add", paths: [".spec-kit.json", ".specs/demo", ".specs/archive/demo"] });
    assert.equal(await git(bare, ["show", "spec-demo:.specs/archive/demo/README.md"]), "# live");
    const marker = JSON.parse(await git(bare, ["show", "spec-demo:.spec-kit.json"]));
    assert.equal(marker.archive.by, "alice");
    assert.equal(marker.archive.path, ".specs/archive/demo");
    assert.equal(marker.archive.reason, "archive the demo");
    await assert.rejects(git(bare, ["cat-file", "-e", "spec-demo:.specs/demo/README.md"]));
    assert.equal(await readFile(path.join(worktreeDir, ".specs", "demo", "README.md"), "utf8"), "# live\n");
    assert.equal(calls.filter((call) => call.op === "commit").length, 1);
    assert.equal(calls.filter((call) => call.op === "push").length, 1);
  });

  it("reports a failed commit instead of a successful push of an empty range", async () => {
    const { result, calls, refreshes, forgotten } = await pipelineFixture({ commitError: new Error("index is corrupt") });
    assert.equal(result.envelope.ok, false);
    assert.equal(result.envelope.error.causeCode, "GIT_COMMIT_FAILED");
    assert.equal(result.envelope.error.stage, "commit");
    assert.equal(result.envelope.error.retryable, true);
    assert.equal(calls.some((call) => call.op === "push"), false, "an uncommitted apply must never be pushed as success");
    assert.deepEqual(refreshes, ["refresh"], "the materialised root must be rebuilt from the branches");
    assert.deepEqual(forgotten, ["pipeline-1"], "a failed commit must drop the APPLIED memo so a retry can recompile");
  });

  it("reports a failed staging step with its own cause code", async () => {
    const { result, calls, refreshes, forgotten } = await pipelineFixture({ readArchive: false });
    assert.equal(result.envelope.ok, false);
    assert.equal(result.envelope.error.causeCode, "WRITE_STAGING_FAILED");
    assert.equal(result.envelope.error.stage, "sync");
    assert.equal(calls.some((call) => call.op === "commit"), false);
    assert.equal(calls.some((call) => call.op === "push"), false);
    assert.deepEqual(refreshes, ["refresh"]);
    assert.deepEqual(forgotten, ["pipeline-1"]);
  });

  it("returns APPLIED without a second commit when the archive already landed", async () => {
    const { result, calls, forgotten, bare, head } = await pipelineFixture({ branchArchived: true, staged: false });
    assert.equal(result.envelope.ok, true, JSON.stringify(result.envelope.error ?? {}));
    assert.equal(calls.some((call) => call.op === "commit"), false, "a replay must not create another commit");
    assert.equal(calls.some((call) => call.op === "push"), false, "a confirmed replay must not push again");
    assert.equal(await git(bare, ["rev-parse", "spec-demo"]), head);
    assert.deepEqual(forgotten, []);
  });

  it("refuses a write on an archived spec before the kernel sees it", async () => {
    const { result, calls } = await pipelineFixture({ worktreeArchived: true, applied: false });
    assert.equal(result.envelope.ok, false);
    assert.equal(result.envelope.error.code, "SPEC_ARCHIVED");
    assert.equal(result.envelope.error.retryable, false);
    assert.deepEqual(calls, [], "an archived spec must not reach git");
  });

  it("refuses an archive receipt that names a destination outside the archive root", async () => {
    const { result, calls, refreshes } = await pipelineFixture({
      receipt: { proposalHash: "a".repeat(64), archive: { spec: "demo", destination: ".specs/elsewhere" } },
    });
    assert.equal(result.envelope.ok, false);
    assert.equal(result.envelope.error.causeCode, "ARCHIVE_DESTINATION_INVALID");
    assert.deepEqual(calls, []);
    assert.deepEqual(refreshes, ["refresh"]);
  });
});
