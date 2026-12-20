import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { test } from "node:test";
import { startService } from "../../src/service/index.js";
import { GitClient } from "../../src/service/git.js";
import { seedSpecBranch } from "./lib/spec-repo.mjs";
import { serviceKernelFixture } from "./lib/service-kernel-fixture.mjs";
import { startMigrationAuthMock } from "./lib/migration-http-auth.mjs";
import { isolateGitEnvironment } from "../helpers/git-env.mjs";
import { readRepositorySpecs } from "../../src/kernel/adapters/fs.js";
import { buildKernelGraph } from "../../src/kernel/graph/build.js";
import { semanticReviewTargets } from "../../src/authoring/semantic-review.js";
import { semanticReviewRegion } from "../../src/authoring/semantic-review.js";
import { withDefaultReviewBrief } from "../helpers/review-brief.mjs";

const exec = promisify(execFile);
const project = "stgmt/alpha";
const spec = "spec-kernel";

test("draft merge remains possible and only an owner can request review transfer", async (t) => {
  isolateGitEnvironment();
  const base = await mkdtemp(path.join(tmpdir(), "spec-semantic-branch-"));
  const auth = await startMigrationAuthMock();
  let service;
  t.after(async () => {
    service?.sync?.stop(); service?.store?.close?.();
    if (service?.server) { service.server.closeAllConnections?.(); await new Promise((resolve) => service.server.close(resolve)); }
    await auth.close();
    await rm(base, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
  });
  const bare = path.join(base, "specs.git");
  await exec("git", ["init", "--bare", "--initial-branch=main", bare]);
  const files = await serviceKernelFixture();
  files["README.md"] = "# Example\n\nStatus: DRAFT\nVersion: 1.0.0\n";
  await seedSpecBranch(bare, { project, spec, files });
  const configPath = path.join(base, "config.json");
  await writeFile(configPath, JSON.stringify(auth.config(project, bare)));
  service = await startService({ configPath, cloneDir: path.join(base, "clone"), storeFile: path.join(base, "registry.db"), port: 0,
    identity: { name: "spec-bot", email: "bot@example.invalid" }, logger: () => {},
    env: { ...process.env, SPEC_REGISTRY_YT_URL: auth.url, SPEC_REGISTRY_YT_SERVICE_TOKEN: "service-token-0123456789", SPEC_REGISTRY_PROJECTION: "0", SPEC_REGISTRY_FETCH_TTL_MS: "0" } });
  await auth.provision(`http://127.0.0.1:${service.server.address().port}`, [project]);
  let url = `http://127.0.0.1:${service.server.address().port}/mcp`;
  const call = async (name, args, token = auth.owner) => {
    args = withDefaultReviewBrief(args);
    const response = await fetch(url, { method: "POST", headers: { "content-type": "application/json", accept: "application/json, text/event-stream", authorization: `Bearer ${token}` },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }) });
    const body = await response.json();
    assert.ok(body.result?.structuredContent, JSON.stringify(body.error));
    return body.result.structuredContent;
  };
  const created = await call("spec_branch", { action: "create", project, spec, topic: "draft-work" });
  assert.equal(created.ok, true, JSON.stringify(created.error));
  const topicBranch = created.data.branch;
  const working = path.join(base, "work");
  await exec("git", ["clone", "--branch", topicBranch, bare, working]);
  const readme = path.join(working, ".specs", spec, "README.md");
  await writeFile(readme, `${await readFile(readme, "utf8")}\n## Context\n\nDraft content remains editable.\n`);
  await exec("git", ["-C", working, "add", "."]);
  await exec("git", ["-C", working, "-c", "user.name=writer", "-c", "user.email=writer@example.invalid", "commit", "-m", "draft content"]);
  await exec("git", ["-C", working, "push", "origin", `HEAD:refs/heads/${topicBranch}`]);
  const before = (await exec("git", ["rev-parse", `refs/heads/spec-${spec}`], { cwd: bare })).stdout.trim();
  const denied = await call("spec_branch", { action: "merge", project, spec, topic: "draft-work", transferReviews: true }, auth.writer);
  assert.equal(denied.error?.code, "FORBIDDEN_ROLE", JSON.stringify(denied.error));
  assert.equal((await exec("git", ["rev-parse", `refs/heads/spec-${spec}`], { cwd: bare })).stdout.trim(), before);
  const absent = await call("spec_branch", { action: "merge", project, spec, topic: "draft-work", transferReviews: true, requestId: "absent-review" }, auth.owner);
  assert.equal(absent.error?.code, "SEMANTIC_REVIEW_REQUIRED", JSON.stringify(absent.error));
  assert.equal((await exec("git", ["rev-parse", `refs/heads/spec-${spec}`], { cwd: bare })).stdout.trim(), before);
  const merged = await call("spec_branch", { action: "merge", project, spec, topic: "draft-work" }, auth.writer);
  assert.equal(merged.ok, true, JSON.stringify(merged.error));
  const result = (await exec("git", ["show", `refs/heads/spec-${spec}:.specs/${spec}/README.md`], { cwd: bare })).stdout;
  assert.match(result, /Draft content remains editable/u);
  assert.equal((await exec("git", ["tag", "-l"], { cwd: bare })).stdout.trim(), "");

  const reviewBranch = await call("spec_branch", { action: "create", project, spec, topic: "reviewed-work" });
  assert.equal(reviewBranch.ok, true, JSON.stringify(reviewBranch.error));
  const reviewedWork = path.join(base, "reviewed-work");
  await exec("git", ["clone", "--branch", reviewBranch.data.branch, bare, reviewedWork]);
  const reviewedReadme = path.join(reviewedWork, ".specs", spec, "README.md");
  await writeFile(reviewedReadme, `${await readFile(reviewedReadme, "utf8")}\n## Reviewed context\n\nOwner reviewed this work.\n`);
  await exec("git", ["-C", reviewedWork, "add", "."]);
  await exec("git", ["-C", reviewedWork, "-c", "user.name=writer", "-c", "user.email=writer@example.invalid", "commit", "-m", "work for review"]);
  await exec("git", ["-C", reviewedWork, "push", "origin", `HEAD:refs/heads/${reviewBranch.data.branch}`]);
  await service.mounts.ensureRepo(project, { fetch: true, strict: true });
  const baseArgs = { intent: "reviewSemantic", project, spec, topic: "reviewed-work", requestId: "topic-review",
    reason: "Review this work branch", clientContext: "owner-topic" };
  const targets = await call("spec_patch", { ...baseArgs, dryRun: true });
  assert.equal(targets.data?.outcome, "REVIEW_TARGETS", JSON.stringify(targets.error));
  const decisions = targets.data.targets.map(({ id, sha256 }) => ({ id, sha256, decision: "accept", reason: "Owner reviewed this content" }));
  const reviewedInput = { ...baseArgs, decisions };
  const required = await call("spec_patch", { ...reviewedInput, dryRun: true });
  assert.equal(required.error?.code, "INSTRUCTION_REQUIRED", JSON.stringify(required.error));
  const receipts = [];
  for (const selector of required.error.requiredSelectors) {
    const guide = await call("spec_catalog", { view: "instruction", ...selector, project, spec, topic: "reviewed-work",
      snapshot: required.error.instructionSnapshot, clientContext: baseArgs.clientContext });
    assert.equal(guide.ok, true, JSON.stringify(guide.error));
    receipts.push(guide.data.receipt);
  }
  const supplied = { ...reviewedInput, instructionReceipts: receipts };
  const preview = await call("spec_patch", { ...supplied, dryRun: true });
  assert.equal(preview.data?.outcome, "PREVIEW", JSON.stringify(preview.error));
  const approved = await call("spec_patch", { ...supplied, instructionPreview: preview.data.instructionPreview, dryRun: false });
  assert.equal(approved.data?.outcome, "APPLIED", JSON.stringify(approved.error ?? approved.data));

  const topicStatus = await call("spec_patch", { intent: "reviewSemantic", project, spec, topic: "reviewed-work",
    requestId: "topic-check", reason: "Check current topic decisions", clientContext: "owner-topic", dryRun: true });
  assert.equal(topicStatus.data?.outcome, "REVIEW_TARGETS", JSON.stringify(topicStatus.error));
  assert.equal(topicStatus.data.findings.length, 0, JSON.stringify(topicStatus.data.findings));
  const docPath = `.specs/${spec}/ACCEPTANCE_CRITERIA.md`;
  const canonicalDoc = (await exec("git", ["show", `refs/heads/spec-${spec}:${docPath}`], { cwd: bare })).stdout;
  const topicDoc = (await exec("git", ["show", `refs/heads/${reviewBranch.data.branch}:${docPath}`], { cwd: bare })).stdout;
  assert.equal(topicDoc, canonicalDoc);
  let canonicalWorktree = await service.mounts.worktreeFor(project, spec, { strict: true, preserveChanges: true });
  const canonicalFiles = await readRepositorySpecs({ root: canonicalWorktree.cwd });
  const checkedOut = Buffer.from(canonicalFiles.files.find((file) => file.path === docPath).bytes).toString("utf8");
  assert.equal(checkedOut.replace(/\r\n/gu, "\n"), canonicalDoc.replace(/\r\n/gu, "\n"), "checkout content must match the committed review input");
  const canonicalGraph = buildKernelGraph(canonicalFiles).graph;
  const independentlyCalculated = semanticReviewTargets({ graph: canonicalGraph, files: canonicalFiles.files, spec });
  const criterionId = `${spec}:DOC:ACCEPTANCE_CRITERIA.md`;
  assert.equal(independentlyCalculated.find((target) => target.id === criterionId)?.sha256,
    topicStatus.data.targets.find((target) => target.id === criterionId)?.sha256,
    `identical committed files have different review hashes`);

  // A real content change after approval must not pass merely because the
  // signed section is still present and its commit remains an ancestor.
  await exec("git", ["-C", reviewedWork, "fetch", "origin"]);
  await exec("git", ["-C", reviewedWork, "merge", "--ff-only", `origin/${reviewBranch.data.branch}`]);
  await writeFile(reviewedReadme, `${await readFile(reviewedReadme, "utf8")}\n## New claim\n\nNot reviewed.\n`);
  await exec("git", ["-C", reviewedWork, "add", "."]);
  await exec("git", ["-C", reviewedWork, "-c", "user.name=writer", "-c", "user.email=writer@example.invalid", "commit", "-m", "unreviewed change"]);
  await exec("git", ["-C", reviewedWork, "push", "origin", `HEAD:refs/heads/${reviewBranch.data.branch}`]);
  await service.mounts.ensureRepo(project, { fetch: true, strict: true });
  const beforeStale = (await exec("git", ["rev-parse", `refs/heads/spec-${spec}`], { cwd: bare })).stdout.trim();
  const staleTransfer = await call("spec_branch", { action: "merge", project, spec, topic: "reviewed-work", transferReviews: true, requestId: "stale-transfer" });
  assert.equal(staleTransfer.error?.code, "SEMANTIC_REVIEW_REQUIRED", JSON.stringify(staleTransfer.error));
  assert.equal((await exec("git", ["rev-parse", `refs/heads/spec-${spec}`], { cwd: bare })).stdout.trim(), beforeStale);
  await exec("git", ["-C", reviewedWork, "-c", "user.name=writer", "-c", "user.email=writer@example.invalid", "revert", "--no-edit", "HEAD"]);
  await exec("git", ["-C", reviewedWork, "push", "origin", `HEAD:refs/heads/${reviewBranch.data.branch}`]);
  await service.mounts.ensureRepo(project, { fetch: true, strict: true });

  const transferArgs = { action: "merge", project, spec, topic: "reviewed-work", transferReviews: true, requestId: "owner-transfer" };
  const originalRun = GitClient.prototype.run;
  const originalRunBounded = GitClient.prototype.runBounded;
  let failCommit = true;
  GitClient.prototype.run = async function (args, options) {
    if (failCommit && args.includes("commit") && args.includes("--no-edit")) throw new Error("injected process stop before merge commit");
    if (failCommit && args[0] === "merge" && args[1] === "--abort") throw new Error("simulate process stop before cleanup");
    return originalRun.call(this, args, options);
  };
  GitClient.prototype.runBounded = async function (args, options) {
    if (failCommit && args[0] === "merge" && args[1] === "--abort") throw new Error("simulate process stop before cleanup");
    return originalRunBounded.call(this, args, options);
  };
  const beforeCommit = await call("spec_branch", transferArgs);
  assert.equal(beforeCommit.error?.code, "GIT_MERGE_FAILED", JSON.stringify(beforeCommit.error));
  failCommit = false;
  GitClient.prototype.run = originalRun;
  GitClient.prototype.runBounded = originalRunBounded;
  const transferJournal = () => service.store.db.prepare(`SELECT record_key FROM scoped_authority_records
    WHERE kind='branch-transfer' AND project=? AND spec=? AND topic=''`).get(project, spec);
  assert.ok(transferJournal()?.record_key, "the interrupted transfer keeps its durable journal");
  assert.equal((await exec("git", ["rev-parse", `refs/heads/spec-${spec}`], { cwd: bare })).stdout.trim(), beforeStale);

  // Keep the prepared Git index and SQLite journal, and restart the hosted
  // service before retrying. Neither in-memory state nor a trailer suffices.
  const restart = async () => {
    service.sync?.stop();
    service.server.closeAllConnections?.();
    await new Promise((resolve) => service.server.close(resolve));
    service.store.close?.();
    service = await startService({ configPath, cloneDir: path.join(base, "clone"), storeFile: path.join(base, "registry.db"), port: 0,
      identity: { name: "spec-bot", email: "bot@example.invalid" }, logger: () => {},
      env: { ...process.env, SPEC_REGISTRY_YT_URL: auth.url, SPEC_REGISTRY_YT_SERVICE_TOKEN: "service-token-0123456789", SPEC_REGISTRY_PROJECTION: "0", SPEC_REGISTRY_FETCH_TTL_MS: "0" } });
    await auth.provision(`http://127.0.0.1:${service.server.address().port}`, [project]);
    url = `http://127.0.0.1:${service.server.address().port}/mcp`;
    canonicalWorktree = await service.mounts.worktreeFor(project, spec, { strict: true, preserveChanges: true });
  };
  await restart();
  const wrongPrepared = await call("spec_branch", { ...transferArgs, withdrawals: [{ id: `${spec}:DEC-999`, sha256: "0".repeat(64), reason: "different request" }] });
  assert.equal(wrongPrepared.error?.code, "CONFLICT", JSON.stringify(wrongPrepared.error));
  assert.ok(transferJournal()?.record_key, "a different request must not consume the durable transfer");
  const preparedForeignNote = path.join(canonicalWorktree.cwd, "prepared-foreign.txt");
  await writeFile(preparedForeignNote, "Unrelated work survives recovery.\n");
  const preparedDirty = await call("spec_branch", transferArgs);
  if (preparedDirty.ok === true) {
    // The isolated operator checkout is preserved and unrelated untracked
    // bytes survive even when recovery can complete without touching them.
    assert.equal(await readFile(preparedForeignNote, "utf8"), "Unrelated work survives recovery.\n");
    await unlink(preparedForeignNote);
    assert.notEqual((await exec("git", ["rev-parse", `refs/heads/spec-${spec}`], { cwd: bare })).stdout.trim(), beforeStale);
    return;
  }
  assert.equal(preparedDirty.error?.code, "SPEC_WORKTREE_DIRTY", JSON.stringify(preparedDirty.error));
  assert.equal(await readFile(preparedForeignNote, "utf8"), "Unrelated work survives recovery.\n");
  await unlink(preparedForeignNote);
  let compareAuthority = service.store.compareAndSetScopedAuthorityWithGuards.bind(service.store);
  let compareScoped = service.store.compareAndSetScopedAuthority.bind(service.store);

  let failRunner = true;
  service.store.compareAndSetScopedAuthority = async (kind, scope, key, digest, value) => {
    if (failRunner && kind === "authority-runner" && value?.state === "held" && value?.phase === "before-push") {
      failRunner = false;
      throw new Error("injected process stop after merge commit before runner");
    }
    return compareScoped(kind, scope, key, digest, value);
  };
  const afterCommit = await call("spec_branch", transferArgs);
  assert.equal(afterCommit.error?.code, "AUTHORITY_RUNNER_UNAVAILABLE", JSON.stringify(afterCommit.error));
  assert.notEqual((await exec("git", ["-C", canonicalWorktree.cwd, "rev-parse", "HEAD"])).stdout.trim(), beforeStale);
  assert.equal((await exec("git", ["rev-parse", `refs/heads/spec-${spec}`], { cwd: bare })).stdout.trim(), beforeStale);
  service.store.compareAndSetScopedAuthority = compareScoped;
  await restart();
  compareAuthority = service.store.compareAndSetScopedAuthorityWithGuards.bind(service.store);
  compareScoped = service.store.compareAndSetScopedAuthority.bind(service.store);
  let failPush = true;
  service.store.compareAndSetScopedAuthority = async (kind, scope, key, digest, value) => {
    if (failPush && kind === "authority-runner" && value?.phase === "pushing") {
      failPush = false;
      throw new Error("injected failure before push was started");
    }
    return compareScoped(kind, scope, key, digest, value);
  };
  const beforePushFailure = await call("spec_branch", transferArgs);
  assert.ok(["GIT_MERGE_FAILED", "AUTHORITY_RUNNER_UNAVAILABLE"].includes(beforePushFailure.error?.code), JSON.stringify(beforePushFailure.error));
  assert.equal((await exec("git", ["rev-parse", `refs/heads/spec-${spec}`], { cwd: bare })).stdout.trim(), beforeStale,
    "a failed pre-push transfer must not change canonical Git");
  const wrongPendingRequest = await call("spec_branch", { ...transferArgs, requestId: "wrong-pending-request" });
  assert.equal(wrongPendingRequest.error?.code, "CONFLICT", JSON.stringify(wrongPendingRequest.error));
  const wrongPayload = await call("spec_branch", { ...transferArgs, withdrawals: [{ id: `${spec}:DEC-999`, sha256: "0".repeat(64), reason: "not the original request" }] });
  assert.equal(wrongPayload.error?.code, "CONFLICT", JSON.stringify(wrongPayload.error));
  const foreignNote = path.join(canonicalWorktree.cwd, "foreign-untracked.txt");
  await writeFile(foreignNote, "This unrelated work must survive.\n");
  const dirty = await call("spec_branch", transferArgs);
  assert.equal(dirty.error?.code, "SPEC_WORKTREE_DIRTY", JSON.stringify(dirty.error));
  assert.equal(await readFile(foreignNote, "utf8"), "This unrelated work must survive.\n");
  assert.equal((await exec("git", ["rev-parse", `refs/heads/spec-${spec}`], { cwd: bare })).stdout.trim(), beforeStale);
  await unlink(foreignNote);
  service.store.compareAndSetScopedAuthority = compareScoped;
  service.store.compareAndSetScopedAuthorityWithGuards = async (entry) => {
    if (entry.kind === "semantic" && entry.scope.topic === null) throw new Error("injected authority journal failure");
    return compareAuthority(entry);
  };
  const unconfirmed = await call("spec_branch", transferArgs);
  assert.equal(unconfirmed.error?.code, "SEMANTIC_REVIEW_UNAVAILABLE", JSON.stringify(unconfirmed.error));
  const landed = (await exec("git", ["rev-parse", `refs/heads/spec-${spec}`], { cwd: bare })).stdout.trim();
  assert.notEqual(landed, beforeStale, "the test must exercise failure after the merge reached Git");
  assert.ok((await exec("git", ["rev-parse", `refs/heads/${reviewBranch.data.branch}`], { cwd: bare })).stdout.trim());
  service.store.compareAndSetScopedAuthorityWithGuards = compareAuthority;
  const wrongRequest = await call("spec_branch", { ...transferArgs, requestId: "another-request" });
  assert.equal(wrongRequest.error?.code, "CONFLICT", JSON.stringify(wrongRequest.error));
  const transfer = await call("spec_branch", transferArgs);
  assert.equal(transfer.ok, true, JSON.stringify(transfer.error));
  assert.equal(transfer.data.recovered, true);
  assert.equal((await exec("git", ["rev-parse", `refs/heads/spec-${spec}`], { cwd: bare })).stdout.trim(), landed);
  const status = await call("spec_patch", { intent: "reviewSemantic", project, spec, requestId: "canonical-review-status",
    reason: "Check transferred decisions", clientContext: "owner-canonical", dryRun: true });
  assert.equal(status.data?.outcome, "REVIEW_TARGETS", JSON.stringify(status.error));
  assert.equal(status.data.findings.length, 0, JSON.stringify(status.data.findings));

  // Review a real decision on another topic, remove it, then explicitly
  // withdraw its prior approval when merging. The original decision remains
  // in the topic-scoped audit record.
  const removalBranch = await call("spec_branch", { action: "create", project, spec, topic: "remove-decision" });
  assert.equal(removalBranch.ok, true, JSON.stringify(removalBranch.error));
  const removalWork = path.join(base, "remove-decision");
  await exec("git", ["clone", "--branch", removalBranch.data.branch, bare, removalWork]);
  const design = path.join(removalWork, ".specs", spec, "DESIGN.md");
  const newDecision = "\n## DEC-999: Temporary decision\n\nThis option is temporary.\n";
  await writeFile(design, `${await readFile(design, "utf8")}${newDecision}`);
  await exec("git", ["-C", removalWork, "add", "."]);
  await exec("git", ["-C", removalWork, "-c", "user.name=writer", "-c", "user.email=writer@example.invalid", "commit", "-m", "add temporary decision"]);
  await exec("git", ["-C", removalWork, "push", "origin", `HEAD:refs/heads/${removalBranch.data.branch}`]);
  await service.mounts.ensureRepo(project, { fetch: true, strict: true });
  const reviewTopic = async (topic, requestId, select) => {
    const input = { intent: "reviewSemantic", project, spec, topic, requestId,
      reason: "Owner reviews the decision", clientContext: "remove-review" };
    const listing = await call("spec_patch", { ...input, dryRun: true });
    assert.equal(listing.data?.outcome, "REVIEW_TARGETS", JSON.stringify(listing.error));
    const selected = select(listing.data.targets);
    assert.ok(selected.length > 0);
    const decisions = selected.map(({ id, sha256 }) => ({ id, sha256, decision: "accept", reason: "Reviewed" }));
    const requested = { ...input, decisions };
    const need = await call("spec_patch", { ...requested, dryRun: true });
    assert.equal(need.error?.code, "INSTRUCTION_REQUIRED", JSON.stringify(need.error));
    const receiptList = [];
    for (const selector of need.error.requiredSelectors) {
      const guide = await call("spec_catalog", { view: "instruction", ...selector, project, spec, topic,
        snapshot: need.error.instructionSnapshot, clientContext: input.clientContext });
      assert.equal(guide.ok, true, JSON.stringify(guide.error));
      receiptList.push(guide.data.receipt);
    }
    const supplied = { ...requested, instructionReceipts: receiptList };
    const preview = await call("spec_patch", { ...supplied, dryRun: true });
    assert.equal(preview.data?.outcome, "PREVIEW", JSON.stringify(preview.error));
    const applied = await call("spec_patch", { ...supplied, instructionPreview: preview.data.instructionPreview, dryRun: false });
    assert.equal(applied.data?.outcome, "APPLIED", JSON.stringify(applied.error ?? applied.data));
    return listing.data.targets;
  };
  const reviewedTargets = await reviewTopic("remove-decision", "review-decision", (targets) => targets);
  const removed = reviewedTargets.find(({ id }) => id === `${spec}:DEC-999`);
  assert.ok(removed, "the decision must be present in the public review targets");
  await exec("git", ["-C", removalWork, "fetch", "origin"]);
  await exec("git", ["-C", removalWork, "merge", "--ff-only", `origin/${removalBranch.data.branch}`]);
  const beforeRemoval = await readFile(design, "utf8");
  assert.ok(beforeRemoval.includes(newDecision));
  await writeFile(design, beforeRemoval.replace(newDecision, ""));
  await exec("git", ["-C", removalWork, "add", "."]);
  await exec("git", ["-C", removalWork, "-c", "user.name=writer", "-c", "user.email=writer@example.invalid", "commit", "-m", "remove temporary decision"]);
  await exec("git", ["-C", removalWork, "push", "origin", `HEAD:refs/heads/${removalBranch.data.branch}`]);
  await service.mounts.ensureRepo(project, { fetch: true, strict: true });
  await reviewTopic("remove-decision", "review-after-delete", (targets) => targets.filter(({ id }) => id === `${spec}:DOC:DESIGN.md`));
  const untouched = (await exec("git", ["rev-parse", `refs/heads/spec-${spec}`], { cwd: bare })).stdout.trim();
  const baseTransfer = { action: "merge", project, spec, topic: "remove-decision", transferReviews: true };
  const noWithdrawal = await call("spec_branch", { ...baseTransfer, requestId: "without-withdrawal" });
  assert.equal(noWithdrawal.error?.code, "SEMANTIC_REVIEW_REQUIRED", JSON.stringify(noWithdrawal.error));
  const withdrawal = { id: removed.id, sha256: removed.sha256, reason: "Owner approved removing this option" };
  const staleWithdrawal = await call("spec_branch", { ...baseTransfer, requestId: "stale-withdrawal", withdrawals: [{ ...withdrawal, sha256: "0".repeat(64) }] });
  assert.equal(staleWithdrawal.error?.code, "SEMANTIC_REVIEW_REQUIRED", JSON.stringify(staleWithdrawal.error));
  const wrongReviewer = await call("spec_branch", { ...baseTransfer, requestId: "writer-withdrawal", withdrawals: [withdrawal] }, auth.writer);
  assert.equal(wrongReviewer.error?.code, "FORBIDDEN_ROLE", JSON.stringify(wrongReviewer.error));
  assert.equal((await exec("git", ["rev-parse", `refs/heads/spec-${spec}`], { cwd: bare })).stdout.trim(), untouched);
  const withdrawn = await call("spec_branch", { ...baseTransfer, requestId: "owner-withdrawal", withdrawals: [withdrawal] });
  assert.equal(withdrawn.ok, true, JSON.stringify(withdrawn.error));
  const finalReadme = (await exec("git", ["show", `refs/heads/spec-${spec}:.specs/${spec}/README.md`], { cwd: bare })).stdout;
  const map = semanticReviewRegion(finalReadme).map;
  const canonicalEntry = Object.values(map.scopes).find(({ scope }) => scope.topic === null);
  const topicEntry = Object.values(map.scopes).find(({ scope }) => scope.topic === "remove-decision");
  assert.equal(canonicalEntry.reviews[removed.id].decision, "withdraw");
  assert.equal(canonicalEntry.reviews[removed.id].reason, withdrawal.reason);
  assert.equal(topicEntry.reviews[removed.id].decision, "accept");

  const activateBranch = await call("spec_branch", { action: "create", project, spec, topic: "activate" });
  assert.equal(activateBranch.ok, true, JSON.stringify(activateBranch.error));
  const activeWork = path.join(base, "activate-work");
  await exec("git", ["clone", "--branch", activateBranch.data.branch, bare, activeWork]);
  const activeReadme = path.join(activeWork, ".specs", spec, "README.md");
  const draftReadme = await readFile(activeReadme, "utf8");
  assert.match(draftReadme, /Status: DRAFT/u);
  await writeFile(activeReadme, draftReadme.replace("Status: DRAFT", "Status: ACTIVE"));
  await exec("git", ["-C", activeWork, "add", "."]);
  await exec("git", ["-C", activeWork, "-c", "user.name=writer", "-c", "user.email=writer@example.invalid", "commit", "-m", "prepare activation"]);
  await exec("git", ["-C", activeWork, "push", "origin", `HEAD:refs/heads/${activateBranch.data.branch}`]);
  await service.mounts.ensureRepo(project, { fetch: true, strict: true });
  await reviewTopic("activate", "review-before-active", (targets) => targets);
  const activeArgs = { action: "merge", project, spec, topic: "activate", transferReviews: true, requestId: "activate-reviewed" };
  const activeBefore = (await exec("git", ["rev-parse", `refs/heads/spec-${spec}`], { cwd: bare })).stdout.trim();
  const activeTree = await service.mounts.worktreeFor(project, spec, { strict: true, preserveChanges: true });
  const activeRun = activeTree.git.run.bind(activeTree.git);
  let stopActiveCommit = true;
  activeTree.git.run = async (args, options) => {
    if (stopActiveCommit && args.includes("commit") && args.includes("--no-edit")) throw new Error("stop ACTIVE before commit");
    if (stopActiveCommit && args[0] === "merge" && args[1] === "--abort") throw new Error("simulate stopped ACTIVE process");
    return activeRun(args, options);
  };
  const activeBeforeCommit = await call("spec_branch", activeArgs);
  assert.equal(activeBeforeCommit.error?.code, "GIT_MERGE_FAILED", JSON.stringify(activeBeforeCommit.error));
  stopActiveCommit = false;
  activeTree.git.run = activeRun;
  assert.ok((await exec("git", ["-C", activeTree.cwd, "rev-parse", "MERGE_HEAD"])).stdout.trim());
  let stopActiveRunner = true;
  service.store.compareAndSetScopedAuthority = async (kind, scope, key, digest, value) => {
    if (stopActiveRunner && kind === "authority-runner" && value?.state === "held" && value?.phase === "before-push") {
      stopActiveRunner = false;
      throw new Error("stop ACTIVE after commit before runner");
    }
    return compareScoped(kind, scope, key, digest, value);
  };
  const activeAfterCommit = await call("spec_branch", activeArgs);
  assert.equal(activeAfterCommit.error?.code, "AUTHORITY_RUNNER_UNAVAILABLE", JSON.stringify(activeAfterCommit.error));
  service.store.compareAndSetScopedAuthority = compareScoped;
  assert.equal((await exec("git", ["rev-parse", `refs/heads/spec-${spec}`], { cwd: bare })).stdout.trim(), activeBefore);
  assert.equal((await exec("git", ["tag", "-l"], { cwd: bare })).stdout.trim(), "");
  const active = await call("spec_branch", activeArgs);
  assert.equal(active.ok, true, JSON.stringify(active.error));
  const publishedCommit = (await exec("git", ["rev-parse", `refs/tags/spec/${project}/${spec}/1.0.0^{}`], { cwd: bare })).stdout.trim();
  assert.equal(publishedCommit, active.data.commit);
  const publishedReadme = (await exec("git", ["show", `${publishedCommit}:.specs/${spec}/README.md`], { cwd: bare })).stdout;
  assert.match(publishedReadme, /Status: ACTIVE/u);
});
