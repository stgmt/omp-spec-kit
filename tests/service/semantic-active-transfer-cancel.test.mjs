import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { test } from "node:test";
import { startService } from "../../src/service/index.js";
import { repositoryBindingId } from "../../src/service/migration-snapshot.js";
import { readSemanticReviewAuthority } from "../../src/service/semantic-authority.js";
import { seedSpecBranch } from "./lib/spec-repo.mjs";
import { serviceKernelFixture } from "./lib/service-kernel-fixture.mjs";
import { startMigrationAuthMock } from "./lib/migration-http-auth.mjs";
import { isolateGitEnvironment } from "../helpers/git-env.mjs";
import { withDefaultReviewBrief } from "../helpers/review-brief.mjs";

const exec = promisify(execFile);
const project = "stgmt/alpha";
const spec = "active-cancel";

test("ACTIVE transfer cancellation protects the tag, exact owner and unknown push", async (t) => {
  isolateGitEnvironment();
  const base = await mkdtemp(path.join(tmpdir(), "spec-active-cancel-"));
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
  const files = await serviceKernelFixture(spec);
  files["README.md"] = "# Example\n\nStatus: DRAFT\nVersion: 2.0.0\n";
  await seedSpecBranch(bare, { project, spec, files });
  const configPath = path.join(base, "config.json");
  await writeFile(configPath, JSON.stringify(auth.config(project, bare)));
  service = await startService({ configPath, cloneDir: path.join(base, "clone"), storeFile: path.join(base, "registry.db"), port: 0,
    identity: { name: "spec-bot", email: "bot@example.invalid" }, logger: () => {},
    env: { ...process.env, SPEC_REGISTRY_YT_URL: auth.url, SPEC_REGISTRY_YT_SERVICE_TOKEN: "service-token-0123456789", SPEC_REGISTRY_PROJECTION: "0", SPEC_REGISTRY_FETCH_TTL_MS: "0" } });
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
  const topic = "activate";
  const branch = await call("spec_branch", { action: "create", project, spec, topic });
  assert.equal(branch.ok, true, JSON.stringify(branch.error));
  const external = path.join(base, "topic");
  await exec("git", ["clone", "--branch", branch.data.branch, bare, external]);
  const readme = path.join(external, ".specs", spec, "README.md");
  await writeFile(readme, (await readFile(readme, "utf8")).replace("Status: DRAFT", "Status: ACTIVE"));
  await exec("git", ["-C", external, "add", "."]);
  await exec("git", ["-C", external, "-c", "user.name=writer", "-c", "user.email=writer@example.invalid", "commit", "-m", "prepare activation"]);
  await exec("git", ["-C", external, "push", "origin", `HEAD:refs/heads/${branch.data.branch}`]);
  await service.mounts.ensureRepo(project, { fetch: true, strict: true });
  const review = { intent: "reviewSemantic", project, spec, topic, requestId: "active-owner-review", reason: "Review activation", clientContext: "active-owner" };
  const targets = await call("spec_patch", { ...review, dryRun: true });
  assert.equal(targets.data?.outcome, "REVIEW_TARGETS", JSON.stringify(targets.error));
  const requested = { ...review, decisions: targets.data.targets.map(({ id, sha256 }) => ({ id, sha256, decision: "accept", reason: "Reviewed by owner" })) };
  const required = await call("spec_patch", { ...requested, dryRun: true });
  assert.equal(required.error?.code, "INSTRUCTION_REQUIRED", JSON.stringify(required.error));
  const receipts = [];
  for (const selector of required.error.requiredSelectors) {
    const guide = await call("spec_catalog", { view: "instruction", ...selector, project, spec, topic,
      snapshot: required.error.instructionSnapshot, clientContext: review.clientContext });
    assert.equal(guide.ok, true, JSON.stringify(guide.error));
    receipts.push(guide.data.receipt);
  }
  const input = { ...requested, instructionReceipts: receipts };
  const preview = await call("spec_patch", { ...input, dryRun: true });
  assert.equal(preview.data?.outcome, "PREVIEW", JSON.stringify(preview.error));
  const applied = await call("spec_patch", { ...input, instructionPreview: preview.data.instructionPreview, dryRun: false });
  assert.equal(applied.data?.outcome, "APPLIED", JSON.stringify(applied.error ?? applied.data));

  const request = { action: "merge", project, spec, topic, transferReviews: true, requestId: "active-transfer" };
  const canonical = `refs/heads/spec-${spec}`;
  const baseCommit = (await exec("git", ["rev-parse", canonical], { cwd: bare })).stdout.trim();
  const scopedCas = service.store.compareAndSetScopedAuthority.bind(service.store);
  let stopBeforePush = true;
  service.store.compareAndSetScopedAuthority = async (kind, scope, key, digest, value) => {
    if (stopBeforePush && kind === "authority-runner" && value?.phase === "pushing") {
      stopBeforePush = false; throw new Error("injected ACTIVE stop before push");
    }
    return scopedCas(kind, scope, key, digest, value);
  };
  const interrupted = await call("spec_branch", request);
  assert.ok(["GIT_MERGE_FAILED", "AUTHORITY_RUNNER_UNAVAILABLE"].includes(interrupted.error?.code), JSON.stringify(interrupted.error));
  service.store.compareAndSetScopedAuthority = scopedCas;
  const worktree = await service.mounts.worktreeFor(project, spec, { strict: true, preserveChanges: true });
  // The authority runner journal, not the resettable checkout HEAD or a commit
  // trailer, is the durable source of the exact transfer request identity.
  const runnerRow = service.store.db.prepare(`SELECT record_key FROM scoped_authority_records
    WHERE kind='authority-runner' AND project=? AND spec=? AND topic=''`).get(project, spec);
  assert.ok(runnerRow?.record_key, "the interrupted transfer must persist its authority runner journal");
  const requestHash = runnerRow.record_key;
  const scope = { project, repository: repositoryBindingId(worktree.repoUrl), spec, topic: null };
  const initialRunner = await service.store.getScopedAuthority("authority-runner", scope, requestHash);
  assert.equal(initialRunner.status, "present");
  const commit = initialRunner.value.targetCommit;
  assert.match(commit, /^[a-f0-9]{40,64}$/u);
  const publication = service.store.getPublicationReservation(`${project}/${spec}`, "2.0.0");
  assert.ok(publication);
  const authority = () => readSemanticReviewAuthority({ store: service.store, project, spec, topic: null, worktree: { ...worktree, head: baseCommit } });
  assert.equal((await authority()).status, "pending");
  const cancel = { ...request, action: "cancelTransfer" };
  const wrongOwner = await call("spec_branch", cancel, auth.secondOwner);
  assert.equal(wrongOwner.error?.code, "BRANCH_TRANSFER_NOT_FOUND", JSON.stringify(wrongOwner.error));
  const wrongPayload = await call("spec_branch", { ...cancel, withdrawals: [{ id: `${spec}:DEC-99`, sha256: "0".repeat(64), reason: "different request" }] });
  assert.equal(wrongPayload.error?.code, "BRANCH_TRANSFER_NOT_FOUND", JSON.stringify(wrongPayload.error));
  assert.equal(service.store.getPublicationReservation(`${project}/${spec}`, "2.0.0").token, publication.token);
  assert.equal((await authority()).status, "pending");

  // Persist the same phase a runner writes immediately before spawning Git.
  // A live process/child cannot be assumed stopped from remote state alone.
  const pushing = { ...initialRunner.value, state: "held", phase: "pushing", pushMode: "bounded" };
  const injected = await scopedCas("authority-runner", scope, requestHash, initialRunner.digest, pushing);
  assert.equal(injected.ok, true);
  const unknown = await call("spec_branch", cancel);
  assert.equal(unknown.error?.code, "AUTHORITY_RUNNER_RECONCILE_REQUIRED", JSON.stringify(unknown.error));
  assert.equal(unknown.error.phase, "pushing");
  assert.equal(service.store.getPublicationReservation(`${project}/${spec}`, "2.0.0").token, publication.token);
  assert.equal((await authority()).status, "pending");
  const restored = await scopedCas("authority-runner", scope, requestHash, injected.digest, initialRunner.value);
  assert.equal(restored.ok, true);

  const tag = `spec/${project}/${spec}/2.0.0`;
  await exec("git", ["tag", tag, baseCommit], { cwd: bare });
  const foreignTag = await call("spec_branch", cancel);
  assert.equal(foreignTag.error?.code, "BRANCH_TRANSFER_REMOTE_CHANGED", JSON.stringify(foreignTag.error));
  assert.equal((await exec("git", ["rev-parse", `refs/tags/${tag}`], { cwd: bare })).stdout.trim(), baseCommit);
  assert.equal((await authority()).status, "pending");
  assert.equal(service.store.getPublicationReservation(`${project}/${spec}`, "2.0.0").token, publication.token);
  await exec("git", ["tag", "-d", tag], { cwd: bare });
  const fetchedTag = await exec("git", ["-C", worktree.cwd, "rev-parse", `refs/tags/${tag}`]).then((result) => result.stdout.trim(), () => null);
  if (fetchedTag) {
    assert.equal(fetchedTag, baseCommit);
    await exec("git", ["-C", worktree.cwd, "update-ref", "-d", `refs/tags/${tag}`, fetchedTag]);
  }

  const canonicalWork = path.join(base, "canonical-external");
  await exec("git", ["clone", "--branch", `spec-${spec}`, bare, canonicalWork]);
  const foreignReadme = path.join(canonicalWork, ".specs", spec, "README.md");
  await writeFile(foreignReadme, `${await readFile(foreignReadme, "utf8")}\nExternal update.\n`);
  await exec("git", ["-C", canonicalWork, "add", "."]);
  await exec("git", ["-C", canonicalWork, "-c", "user.name=external", "-c", "user.email=external@example.invalid", "commit", "-m", "external canonical update"]);
  await exec("git", ["-C", canonicalWork, "push", "origin", `HEAD:${canonical}`]);
  const foreignCommit = (await exec("git", ["rev-parse", canonical], { cwd: bare })).stdout.trim();
  const changedRemote = await call("spec_branch", cancel);
  assert.equal(changedRemote.error?.code, "BRANCH_TRANSFER_REMOTE_CHANGED", JSON.stringify(changedRemote.error));
  assert.equal((await exec("git", ["rev-parse", canonical], { cwd: bare })).stdout.trim(), foreignCommit);
  assert.equal((await authority()).status, "pending");
  assert.equal(service.store.getPublicationReservation(`${project}/${spec}`, "2.0.0").token, publication.token);
  await exec("git", ["update-ref", `refs/omp-spec-kit/test-external/${requestHash}`, foreignCommit], { cwd: bare });
  await exec("git", ["update-ref", canonical, baseCommit, foreignCommit], { cwd: bare });

  const cancelled = await call("spec_branch", cancel);
  assert.equal(cancelled.ok, true, JSON.stringify(cancelled.error));
  assert.equal(cancelled.data.checkoutRestored, true);
  assert.equal((await exec("git", ["-C", worktree.cwd, "rev-parse", cancelled.data.recoveryRef])).stdout.trim(), commit);
  assert.equal(service.store.getPublicationReservation(`${project}/${spec}`, "2.0.0"), null);
  assert.notEqual((await authority()).status, "pending");
  assert.equal((await exec("git", ["rev-parse", canonical], { cwd: bare })).stdout.trim(), baseCommit);
  assert.equal((await exec("git", ["tag", "-l"], { cwd: bare })).stdout.trim(), "");
  const published = await call("spec_branch", { ...request, requestId: "fresh-active-transfer" });
  assert.equal(published.ok, true, JSON.stringify(published.error));
  assert.equal((await exec("git", ["rev-parse", `refs/tags/${tag}^{}`], { cwd: bare })).stdout.trim(), published.data.commit);
});
