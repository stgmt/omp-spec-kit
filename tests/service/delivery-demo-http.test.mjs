import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { lstat, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { promisify } from "node:util";
import { startService } from "../../src/service/index.js";
import { isolateGitEnvironment } from "../helpers/git-env.mjs";
import { cleanupFailedDeliveryDemo, runOwnedDeliveryBootstrap, seedDeliveryDemo } from "../helpers/delivery-demo.mjs";
import { assertDemoAbsentFromMcp } from "../helpers/delivery-visibility.mjs";
import { applyGuidedPatch, prepareGuidedPatch, requireApplied, requireMcpData } from "../../src/mcp/guided-client.js";
import { startMigrationAuthMock } from "./lib/migration-http-auth.mjs";
import { seedSpecBranch } from "./lib/spec-repo.mjs";

const exec = promisify(execFile);
const project = "stgmt/alpha";
const spec = "delivery-demo-http";

test("the shared live contour stops before the bootstrap callback", async () => {
  let started = false;
  await assert.rejects(runOwnedDeliveryBootstrap(async () => { started = true; }, { env: {} }), /verified isolated run-owned Docker contour/u);
  assert.equal(started, false);
  for (const workflow of ["release.yml", "verify.yml"]) {
    const source = await readFile(new URL(`../../.github/workflows/${workflow}`, import.meta.url), "utf8");
    const prepare = source.indexOf("- name: Prepare run-owned live contour");
    const proof = source.indexOf("- name: Verify run-owned live contour");
    const bootstrap = source.indexOf("- name: Bootstrap the live contour");
    const teardown = source.indexOf("- name: Tear down the live contour");
    assert.ok(prepare >= 0 && prepare < proof && proof < bootstrap && bootstrap < teardown, `${workflow} must prepare and guard bootstrap first`);
    assert.match(source.slice(teardown, teardown + 250), /always\(\) && steps\.delivery_contour\.outputs\.owned == 'true'/u);
    assert.match(source.slice(teardown, teardown + 250), /node scripts\/cleanup-owned-delivery\.mjs/u);
    assert.doesNotMatch(source.slice(teardown, teardown + 250), /docker compose|down -v/u);
  }
});

test("the delivery demo uses typed creation and exact test review through hosted MCP", { timeout: 300_000 }, async (t) => {
  isolateGitEnvironment();
  const tempParent = await realpath(tmpdir());
  const root = await mkdtemp(path.join(tempParent, "omp-delivery-http-"));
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
    assert.match(path.basename(actual), /^omp-delivery-http-[A-Za-z0-9]+$/u);
    await rm(actual, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
  });
  const bare = path.join(root, "specs.git");
  await exec("git", ["init", "--bare", "--initial-branch=main", bare]);
  await seedSpecBranch(bare, { project, spec: "existing", files: {
    "README.md": "# Existing\n\nStatus: DRAFT\n\nKeep this content.\n",
    "existing-user-stories.feature": "Feature: Existing stories\n",
    "existing-use-cases.feature": "Feature: Existing cases\n",
  } });
  const git = async (...args) => (await exec("git", ["--git-dir", bare, ...args])).stdout.trim();
  const existingHead = await git("rev-parse", "refs/heads/spec-existing");
  const configPath = path.join(root, "config.json");
  await writeFile(configPath, JSON.stringify(auth.config(project, bare)));
  service = await startService({ configPath, cloneDir: path.join(root, "clone"),
    storeFile: path.join(root, "registry.db"), port: 0,
    identity: { name: "spec-bot", email: "bot@example.invalid" }, logger: () => {},
    env: { ...process.env, SPEC_REGISTRY_YT_URL: auth.url,
      SPEC_REGISTRY_YT_SERVICE_TOKEN: "service-token-0123456789", SPEC_REGISTRY_PROJECTION: "0" } });
  const calls = [];
  const callAs = async (token, name, args) => {
    const response = await fetch(`http://127.0.0.1:${service.server.address().port}/mcp`, { method: "POST", headers: {
      "content-type": "application/json", accept: "application/json, text/event-stream", authorization: `Bearer ${token}`,
    }, body: JSON.stringify({ jsonrpc: "2.0", id: calls.length + 1, method: "tools/call", params: { name, arguments: args } }) });
    const frame = await response.json();
    assert.ok(frame.result?.structuredContent, JSON.stringify(frame.error ?? frame));
    const result = frame.result.structuredContent;
    calls.push({ name, args, result });
    return result;
  };
  const call = (name, args) => callAs(auth.owner, name, args);

  const state = { demoSpec: spec, demoCreation: null };
  const first = await seedDeliveryDemo({ call, project, spec, onCreated: (proof) => { state.demoCreation = proof; } });
  assert.deepEqual(first.pendingReviews, []);
  assert.equal(state.demoCreation?.spec, spec);
  assert.equal(state.demoCreation?.project, project);
  const head = await git("rev-parse", `refs/heads/spec-${spec}`);
  const stories = await git("show", `spec-${spec}:.specs/${spec}/${spec}-user-stories.feature`);
  const cases = await git("show", `spec-${spec}:.specs/${spec}/${spec}-use-cases.feature`);
  const tasks = await git("show", `spec-${spec}:.specs/${spec}/TASKS.md`);
  assert.match(stories, /@story:US-1/u);
  assert.match(cases, /@case:UC-1\s+@story:US-1/u);
  assert.match(tasks, /TASK-1[\s\S]*TASK-2/u);
  const operations = calls.flatMap(({ name, args }) => name === "spec_patch" ? args.operations ?? [] : []);
  assert.ok(operations.some(({ kind }) => kind === "create_user_story"));
  assert.ok(operations.some(({ kind }) => kind === "create_use_case"));
  assert.ok(!operations.some(({ kind, document, content }) => kind === "replace_document" &&
    document?.endsWith(".feature") && /@(?:story:|case:)/u.test(content ?? "")));
  assert.ok(calls.some(({ name, args, result }) => name === "spec_catalog" && args.view === "instruction" && result.data?.guide?.text));
  const bddApply = calls.find(({ name, args, result }) => name === "spec_patch" && args.intent === "approveBddCoverage" &&
    args.dryRun === false && result.data?.outcome === "APPLIED");
  const bddPreview = calls.find(({ name, args, result }) => name === "spec_patch" && args.intent === "approveBddCoverage" &&
    args.dryRun === true && args.clientContext === bddApply?.args.clientContext && result.data?.outcome === "PREVIEW");
  assert.ok(bddPreview && bddApply);
  assert.equal(bddApply.args.repositoryRootFingerprint, bddPreview.result.data.baseGenerationSha256);
  assert.deepEqual(bddApply.args.map, bddPreview.args.map);
  const listing = calls.find(({ name, args, result }) => name === "spec_patch" && args.intent === "reviewSemantic" &&
    args.dryRun === true && !args.decisions && result.data?.outcome === "REVIEW_TARGETS");
  const review = calls.find(({ name, args, result }) => name === "spec_patch" && args.intent === "reviewSemantic" &&
    args.dryRun === false && result.data?.outcome === "APPLIED");
  assert.ok(listing && review);
  assert.deepEqual(review.args.decisions.map(({ id, sha256 }) => ({ id, sha256 })),
    listing.result.data.targets.map(({ id, sha256 }) => ({ id, sha256 })));
  assert.ok(review.args.decisions.every(({ reason }) => reason.includes("generated delivery test fixture; not a user approval")));
  const beforeRefusal = calls.length;
  const existingDemoReadme = await git("show", `spec-${spec}:.specs/${spec}/README.md`);
  const collision = { demoSpec: spec, demoCreation: null };
  await assert.rejects(seedDeliveryDemo({ call, project, spec, onCreated: (proof) => { collision.demoCreation = proof; } }),
    /refusing to approve an existing specification/u);
  let attemptedUnsafeDelete = false;
  const removeInFixture = async (proof) => {
    attemptedUnsafeDelete = true;
    const deleted = await call("spec_branch", { action: "deleteSpec", project, spec: proof.spec, requestId: "delete-generated-fixture" });
    assert.equal(deleted.ok, true, JSON.stringify(deleted.error ?? deleted.data));
  };
  assert.deepEqual(await cleanupFailedDeliveryDemo({ state: collision, deleteInIsolatedRepository: removeInFixture }),
    { outcome: "preserved", reason: "creation-unproved" });
  assert.equal(attemptedUnsafeDelete, false);
  assert.ok(!calls.slice(beforeRefusal).some(({ name }) => name === "spec_patch"));
  assert.equal(await git("rev-parse", `refs/heads/spec-${spec}`), head);
  assert.equal(await git("show", `spec-${spec}:.specs/${spec}/README.md`), existingDemoReadme);
  const beforeRepeat = calls.length;
  const second = await seedDeliveryDemo({ call, project, spec, resume: true });
  assert.deepEqual(second.pendingReviews, []);
  assert.equal(await git("rev-parse", `refs/heads/spec-${spec}`), head, "reseed must not change the committed demo");
  assert.equal(await git("rev-parse", "refs/heads/spec-existing"), existingHead, "another specification must remain unchanged");
  assert.ok(!calls.slice(beforeRepeat).some(({ name, args }) => name === "spec_patch" &&
    args.dryRun === false && ["reviewSemantic", "approveBddCoverage"].includes(args.intent)));
  const board = await call("spec_graph", { project, view: "board", specSlugs: [spec] });
  assert.equal(board.ok, true, JSON.stringify(board.error));
  const kinds = new Set(board.data.nodes.map(({ kind }) => kind));
  for (const kind of ["USER_STORY", "USE_CASE", "FUNCTIONAL_REQUIREMENT", "NON_FUNCTIONAL_REQUIREMENT",
    "ACCEPTANCE_CRITERION", "TASK", "SCENARIO"]) assert.ok(kinds.has(kind), `missing ${kind}`);
  const beforeDeleteCatalog = await call("spec_catalog", { project, view: "specs" });
  assert.ok(beforeDeleteCatalog.data.specs.includes(spec), "negative control requires the real demo in the catalog");
  assert.ok(board.data.nodes.some((node) => node.specSlug === spec), "negative control requires real demo graph nodes");
  assert.throws(() => assertDemoAbsentFromMcp({ spec, catalog: beforeDeleteCatalog, board }), /remains in the catalog/u);
  const catalogWithoutDemo = { ...beforeDeleteCatalog, data: { ...beforeDeleteCatalog.data,
    specs: beforeDeleteCatalog.data.specs.filter((slug) => slug !== spec) } };
  assert.throws(() => assertDemoAbsentFromMcp({ spec, catalog: catalogWithoutDemo, board }), /remains in the MCP graph/u);
  assert.deepEqual(await cleanupFailedDeliveryDemo({ state }), { outcome: "preserved", reason: "isolation-unproved" });
  assert.equal(await git("rev-parse", `refs/heads/spec-${spec}`), head);
  const deletedDemoSpec = state.demoSpec;
  assert.deepEqual(await cleanupFailedDeliveryDemo({ state, deleteInIsolatedRepository: removeInFixture }), { outcome: "deleted" });
  assert.equal(attemptedUnsafeDelete, true);
  assert.equal(state.demoSpec, null);
  assert.equal(deletedDemoSpec, spec);
  const afterDelete = await call("spec_catalog", { project, view: "specs" });
  const graphAfterDelete = await call("spec_graph", { project, view: "board", specSlugs: [] });
  assertDemoAbsentFromMcp({ spec: deletedDemoSpec, catalog: afterDelete, board: graphAfterDelete });
  assert.equal(await git("rev-parse", "refs/heads/spec-existing"), existingHead);

  // Another owner creates the slug after catalog was read but before our
  // create call. Even though seedDemo tolerates SPEC_EXISTS, this helper must
  // stop before seed/claim and After must preserve the competing demo.
  const raceSpec = "delivery-demo-create-race";
  const raceState = { demoSpec: raceSpec, demoCreation: null };
  let raced = false, raceHead, raceReadme;
  const raceCall = async (name, args) => {
    const result = await call(name, args);
    if (!raced && name === "spec_catalog" && args.view === "specs") {
      raced = true;
      const competing = await callAs(auth.secondOwner, "spec_branch", { action: "create", project, spec: raceSpec,
        demo: true, requestId: "competing-create" });
      assert.equal(competing.ok, true, JSON.stringify(competing.error));
      raceHead = await git("rev-parse", `refs/heads/spec-${raceSpec}`);
      raceReadme = await git("show", `spec-${raceSpec}:.specs/${raceSpec}/README.md`);
    }
    return result;
  };
  const beforeRace = calls.length;
  await assert.rejects(seedDeliveryDemo({ call: raceCall, project, spec: raceSpec,
    onCreated: (proof) => { raceState.demoCreation = proof; } }), /SPEC_EXISTS/u);
  attemptedUnsafeDelete = false;
  assert.deepEqual(await cleanupFailedDeliveryDemo({ state: raceState, deleteInIsolatedRepository: removeInFixture }),
    { outcome: "preserved", reason: "creation-unproved" });
  assert.equal(attemptedUnsafeDelete, false);
  assert.ok(!calls.slice(beforeRace).some(({ name, args }) => name === "spec_patch" && args.spec === raceSpec));
  assert.ok(!calls.slice(beforeRace).some(({ name, args }) => name === "spec_claim" && args.spec === raceSpec));
  assert.equal(await git("rev-parse", `refs/heads/spec-${raceSpec}`), raceHead);
  assert.equal(await git("show", `spec-${raceSpec}:.specs/${raceSpec}/README.md`), raceReadme);

  // If the create response is lost, the caller cannot prove ownership even
  // though the server may have created the branch. The hook must retain it.
  const uncertainSpec = "delivery-demo-unknown-create";
  const uncertainState = { demoSpec: uncertainSpec, demoCreation: null };
  let uncertainHead;
  const lostResponse = async (name, args) => {
    const result = await call(name, args);
    if (name === "spec_branch" && args.action === "create" && args.spec === uncertainSpec) {
      assert.equal(result.ok, true, JSON.stringify(result.error));
      uncertainHead = await git("rev-parse", `refs/heads/spec-${uncertainSpec}`);
      throw new Error("injected lost create response");
    }
    return result;
  };
  await assert.rejects(seedDeliveryDemo({ call: lostResponse, project, spec: uncertainSpec,
    onCreated: (proof) => { uncertainState.demoCreation = proof; } }), /injected lost create response/u);
  attemptedUnsafeDelete = false;
  assert.deepEqual(await cleanupFailedDeliveryDemo({ state: uncertainState, deleteInIsolatedRepository: removeInFixture }),
    { outcome: "preserved", reason: "creation-unproved" });
  assert.equal(attemptedUnsafeDelete, false);
  assert.equal(await git("rev-parse", `refs/heads/spec-${uncertainSpec}`), uncertainHead);
  const beforeFault = calls.length;
  const staleSpec = "delivery-demo-stale";
  const staleReview = async (name, args) => {
    const result = await call(name, args);
    if (name === "spec_patch" && args.intent === "reviewSemantic" && args.dryRun &&
        !args.decisions && result.data?.outcome === "REVIEW_TARGETS") {
      return { ...result, data: { ...result.data, baseSpecSnapshotSha256: "f".repeat(64) } };
    }
    return result;
  };
  await assert.rejects(seedDeliveryDemo({ call: staleReview, project, spec: staleSpec }),
    /review targets do not match the inspected snapshot/u);
  assert.ok(!calls.slice(beforeFault).some(({ name, args }) => name === "spec_patch" && args.spec === staleSpec &&
    args.intent === "reviewSemantic" && args.dryRun === false), "a mismatched snapshot must not be accepted");
  const staleReadme = await git("show", `spec-${staleSpec}:.specs/${staleSpec}/README.md`);
  assert.doesNotMatch(staleReadme, /## Semantic reviews/u);

  // A different authenticated writer can edit an existing story as text. If
  // that happens after seed but before review, no test-owner decision may
  // accept the additional Feature prose or create tasks from that snapshot.
  const tamperedSpec = "delivery-demo-tampered";
  const tamperedDoc = `${tamperedSpec}-user-stories.feature`;
  const beforeTamper = calls.length;
  let tamperedHead = null;
  const withConcurrentWriter = async (name, args) => {
    const result = await call(name, args);
    if (name === "spec_release" && args.spec === tamperedSpec && tamperedHead === null) {
      const writer = (tool, input) => callAs(auth.writer, tool, input);
      requireMcpData(await writer("spec_claim", { project, spec: tamperedSpec, requestId: "tamper-claim" }));
      try {
        const document = requireMcpData(await writer("spec_documents", { action: "read", project, spec: tamperedSpec,
          doc: tamperedDoc, readForEdit: true }));
        const content = document.content.replace(/^(Feature:[^\r\n]*\r?\n)/u, "$1  UNREVIEWED_FREEFORM_CONTENT\n");
        assert.notEqual(content, document.content);
        const prepared = await prepareGuidedPatch(writer, { intent: "patch", project, spec: tamperedSpec,
          requestId: "tamper-feature", reason: "Test a concurrent fixture edit",
          operations: [{ kind: "replace_document", document: tamperedDoc, content, expectedSha: document.sha256 }] });
        requireApplied(await applyGuidedPatch(writer, prepared));
        tamperedHead = await git("rev-parse", `refs/heads/spec-${tamperedSpec}`);
      } finally {
        requireMcpData(await writer("spec_release", { project, spec: tamperedSpec, requestId: "tamper-release" }));
      }
    }
    return result;
  };
  await assert.rejects(seedDeliveryDemo({ call: withConcurrentWriter, project, spec: tamperedSpec }),
    /user-stories\.feature differs from the test fixture/u);
  assert.ok(tamperedHead, "the concurrent writer must actually have committed the edit");
  assert.equal(await git("rev-parse", `refs/heads/spec-${tamperedSpec}`), tamperedHead,
    "the test owner must not commit after the unreviewed change");
  assert.ok(!calls.slice(beforeTamper).some(({ name, args }) => name === "spec_patch" && args.spec === tamperedSpec &&
    args.dryRun === false && ["approveBddCoverage", "reviewSemantic", "confirmTaskCreation"].includes(args.intent)));
  const tamperedReadme = await git("show", `spec-${tamperedSpec}:.specs/${tamperedSpec}/README.md`);
  const tamperedTasks = await git("show", `spec-${tamperedSpec}:.specs/${tamperedSpec}/TASKS.md`);
  assert.doesNotMatch(tamperedReadme, /## Semantic reviews/u);
  assert.doesNotMatch(tamperedTasks, /TASK-1/u);
  assert.equal(await git("rev-parse", "refs/heads/spec-existing"), existingHead);
  assert.ok(auth.calls.every(({ method }) => method === "GET"), "the mock tracker must be read-only");
});
