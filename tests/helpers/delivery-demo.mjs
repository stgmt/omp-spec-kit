import assert from "node:assert/strict";
import { lstat, mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { randomUUID } from "node:crypto";
import { seedDemo } from "../../skills/spec-stack-setup/seed-demo.mjs";
import { applyGuidedPatch, patchError, prepareGuidedPatch, requireApplied, requireMcpData } from "../../src/mcp/guided-client.js";
import { canonicalDocumentKind } from "../../src/kernel/types.js";
import { coverageRegion } from "../../src/authoring/bdd-coverage.js";
import { applyTypedGherkinCreate } from "../../src/authoring/typed-gherkin.js";
import { templateGherkin } from "../../src/mcp/template-gherkin.js";
import { verifyOwnedContour } from "../e2e/lib/owned-contour.mjs";

const fixtureDirectory = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../skills/spec-stack-setup/template/roadmap-demo");
const reason = "Automated acceptance of the generated delivery test fixture; not a user approval";

export function lineageRoadmapTasks(suffix) {
  assert.match(suffix, /^[a-f0-9]{16}$/u, "lineage fixture requires a unique owned run ID");
  const existing = `delivery-demo-e-${suffix}:FR-1`;
  const created = `delivery-demo-n-${suffix}:FR-1`;
  return `# Tasks\n\n## TASK-1: Existing demo milestone\n\n**Status:** todo\n\n**Requirements:** ${existing}\n\n**Implements:** ${existing}\n\n**Done When:** The existing demo requirement is tracked.\n\n## TASK-2: New demo milestone\n\n**Status:** todo\n\n**Requirements:** ${created}\n\n**Implements:** ${created}\n\n**Done When:** The new demo requirement is tracked.\n`;
}

export function requireOwnedDeliveryContour(options = {}) {
  try { return verifyOwnedContour(options); }
  catch (cause) { throw new Error("delivery-live requires a verified isolated run-owned Docker contour; the legacy shared contour cannot be bootstrapped safely", { cause }); }
}
export async function runOwnedDeliveryBootstrap(bootstrap, options = {}) {
  requireOwnedDeliveryContour(options);
  return bootstrap();
}

// `deleteInIsolatedRepository` is provided only by an isolated test fixture
// that owns the entire repo. A create receipt alone cannot make deleteSpec
// safe against a concurrent writer because that API has no caller expectedHead.
export async function cleanupFailedDeliveryDemo({ state, deleteInIsolatedRepository = null }) {
  const proof = state?.demoCreation;
  if (!state?.demoSpec) return { outcome: "none" };
  if (!proof || proof.spec !== state.demoSpec || proof.branch !== `spec-${state.demoSpec}` ||
      typeof proof.project !== "string" || !/^[a-f0-9]{40,64}$/u.test(proof.commit ?? "") ||
      typeof proof.requestId !== "string") return { outcome: "preserved", reason: "creation-unproved" };
  if (typeof deleteInIsolatedRepository !== "function") return { outcome: "preserved", reason: "isolation-unproved" };
  await deleteInIsolatedRepository(proof);
  state.demoSpec = null;
  state.demoCreation = null;
  return { outcome: "deleted" };
}

function hostedSnapshotTree(snapshot, project, spec) {
  assert.match(snapshot, /^snapshot-v1\./u);
  const value = JSON.parse(Buffer.from(snapshot.slice("snapshot-v1.".length), "base64url").toString("utf8"));
  assert.equal(value.project, project);
  assert.equal(value.spec, spec);
  assert.equal(value.topic, null);
  assert.match(value.tree, /^[a-f0-9]{64}$/u);
  return value.tree;
}

async function removeOwnTemplate(root, tempParent) {
  const info = await lstat(root);
  assert.equal(info.isSymbolicLink(), false);
  assert.equal(info.isDirectory(), true);
  const actual = await realpath(root);
  assert.equal(path.dirname(actual), tempParent);
  assert.match(path.basename(actual), /^omp-delivery-demo-[A-Za-z0-9]+$/u);
  await rm(actual, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
}

async function testPatch(call, input, expectedSnapshot) {
  const prepared = await prepareGuidedPatch(call, { ...input, requestId: randomUUID(), reason });
  const current = requireMcpData(await call("spec_documents", { action: "list", project: input.project,
    spec: input.spec, includeSnapshot: true }));
  assert.equal(current.snapshot, expectedSnapshot, "fixture changed between inspection and preview");
  const request = prepared.preview.baseGenerationSha256 && input.intent === "approveBddCoverage"
    ? { ...prepared.request, repositoryRootFingerprint: prepared.preview.baseGenerationSha256 }
    : prepared.request;
  let applied = await applyGuidedPatch(call, { ...prepared, request });
  if (patchError(applied)?.code === "ELICITATION_REQUIRED") applied = await applyGuidedPatch(call, { ...prepared, request });
  return requireApplied(applied);
}

/** Test-only fixture: it never accepts a decision on a real user's spec. */
export async function seedDeliveryDemo({ call, project, spec, resume = false, onCreated = () => {} }) {
  const roadmap = /^roadmap-demo-([a-f0-9]{16})$/u.exec(spec);
  assert.ok(/^delivery-demo-[a-z0-9-]+$/u.test(spec) || roadmap, "only generated demo fixtures can be reviewed");
  const catalog = requireMcpData(await call("spec_catalog", { view: "specs", project }));
  assert.equal(catalog.specs.includes(spec), resume, resume
    ? "only an existing delivery fixture can be resumed" : "refusing to approve an existing specification");
  if (!resume) {
    const requestId = randomUUID();
    const response = await call("spec_branch", { action: "create", project, spec, demo: true, requestId });
    const created = requireMcpData(response);
    assert.equal(response.requestId, requestId, "creation response must belong to this request");
    assert.equal(created.action, "create");
    assert.equal(created.kind, "spec");
    assert.equal(created.spec, spec);
    assert.equal(created.branch, `spec-${spec}`);
    assert.equal(created.topic, null);
    assert.match(created.commit, /^[a-f0-9]{40,64}$/u);
    onCreated(Object.freeze({ project, spec, branch: created.branch, commit: created.commit, requestId }));
  }
  const tempParent = await realpath(tmpdir());
  const root = await mkdtemp(path.join(tempParent, "omp-delivery-demo-"));
  try {
    const rootInfo = await lstat(root);
    assert.equal(rootInfo.isSymbolicLink(), false);
    assert.equal(path.dirname(await realpath(root)), tempParent);
    const templates = path.join(root, "templates");
    const destination = path.join(templates, spec);
    await mkdir(destination, { recursive: true });
    let metadata;
    const expected = new Map();
    for (const entry of await readdir(fixtureDirectory, { withFileTypes: true })) {
      if (!entry.isFile() || entry.isSymbolicLink()) throw new Error(`Unexpected delivery template entry: ${entry.name}`);
      const source = await readFile(path.join(fixtureDirectory, entry.name), "utf8");
      const name = entry.name.replaceAll("roadmap-demo", spec);
      if (entry.name !== "spec.json" && !canonicalDocumentKind(name, spec)) continue;
      let content = source.replaceAll("roadmap-demo", spec);
      if (roadmap && entry.name === "TASKS.md") content = lineageRoadmapTasks(roadmap[1]);
      if (entry.name === "spec.json") {
        metadata = { ...JSON.parse(content), slug: spec };
        content = `${JSON.stringify(metadata, null, 2)}\n`;
      }
      else expected.set(name, content.replace(/\r\n/gu, "\n"));
      await writeFile(path.join(destination, name), content, { flag: "wx" });
    }
    assert.ok(metadata?.bddCoverage, "the checked-in fixture must have BDD coverage");
    const mcp = { callTool: async ({ name, arguments: args }) => {
      const structuredContent = await call(name, args);
      return { structuredContent, content: [{ type: "text", text: JSON.stringify(structuredContent) }] };
    } };
    const seed = () => seedDemo({ mcp, project, templateDir: templates, collectPendingReview: true });
    let result = await seed();
    if (!result.pendingReviews.length) return result;
    assert.deepEqual(result.pendingReviews, [{ spec, code: "BDD_REVIEW_REQUIRED" }]);

    // This helper accepts only a newly generated test spec. Read every fixture
    // document against one MCP snapshot before the test owner accepts it.
    const inspect = async () => {
      const inventory = requireMcpData(await call("spec_documents", { action: "list", project, spec, includeSnapshot: true }));
      for (const [document, source] of expected) {
        const read = requireMcpData(await call("spec_documents", { action: "read", project, spec, doc: document, snapshot: inventory.snapshot }));
        assert.equal(read.snapshot, inventory.snapshot, `${document} was not read from the same snapshot`);
        if (document.endsWith(".feature")) {
          const template = templateGherkin(document, spec, source);
          let wanted = template.skeleton;
          for (const operation of template.operations) {
            const rendered = applyTypedGherkinCreate({ operation, currentText: wanted, spec });
            assert.equal(rendered.ok, true, `could not render ${document}: ${rendered.message ?? "unknown error"}`);
            wanted = rendered.text;
          }
          assert.equal(read.content.replace(/\r\n/gu, "\n"), wanted, `${document} differs from the test fixture`);
        } else if (document === "TASKS.md") {
          assert.ok(["# Tasks\n", `# ${spec}\n\nStatus: DRAFT\n`].includes(read.content),
            "the test review happens before task creation");
        } else {
          const region = document === "ACCEPTANCE_CRITERIA.md" ? coverageRegion(read.content) : null;
          const wanted = region?.material ? `${source.trimEnd()}\n\n${region.material}\n` : source;
          assert.equal(read.content.replace(/\r\n/gu, "\n"), wanted, `${document} differs from the test fixture`);
        }
      }
      return inventory.snapshot;
    };
    const bddSnapshot = await inspect();
    requireMcpData(await call("spec_claim", { project, spec, requestId: randomUUID() }));
    try {
      await testPatch(call, { intent: "approveBddCoverage", project, spec, map: metadata.bddCoverage }, bddSnapshot);
      const reviewSnapshot = await inspect();
      const reviewBase = { intent: "reviewSemantic", project, spec, requestId: randomUUID(), reason, clientContext: `fixture-review-${randomUUID()}` };
      const targets = requireMcpData(await call("spec_patch", { ...reviewBase, dryRun: true }));
      assert.equal(targets.outcome, "REVIEW_TARGETS");
      assert.equal(targets.baseSpecSnapshotSha256, hostedSnapshotTree(reviewSnapshot, project, spec),
        "review targets do not match the inspected snapshot");
      assert.ok(targets.targets.some((target) => target.entityKind === "USER_STORY"));
      assert.ok(targets.targets.some((target) => target.entityKind === "USE_CASE"));
      const decisions = targets.targets.map(({ id, sha256 }) => ({ id, sha256, decision: "accept", reason }));
      await testPatch(call, { ...reviewBase, decisions }, reviewSnapshot);
    } finally {
      requireMcpData(await call("spec_release", { project, spec, requestId: randomUUID() }));
    }
    result = await seed();
    assert.deepEqual(result.pendingReviews, []);
    return result;
  } finally {
    await removeOwnTemplate(root, tempParent);
  }
}
