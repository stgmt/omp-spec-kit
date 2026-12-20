import { KERNEL_SCHEMA_VERSION } from "../../src/kernel/index.js";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { access, cp, mkdtemp, readFile, readdir, writeFile } from "node:fs/promises";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import path from "node:path";
import { Given, When, Then, After } from "@cucumber/cucumber";
import { classifyToolCall, DIRECT_PATH_READ_TOOLS } from "../../src/enforcement/classifier.js";
import { commitDocuments, withWriteLock } from "../../src/authoring/transactions.js";
import { createTempRepo, loadAuthoringRealCorpus, plantDirectoryJunction, removeTempRepo, sha256Hex, writeCorpus } from "../helpers/kernel-world.mjs";
import { runExtensionProbe, spawnMcpServer } from "../helpers/mcp-world.mjs";
import { patchWithMcpInstructions, previewWithInstructions } from "../helpers/instruction-client.mjs";
import { buildKernelGraph } from "../../plugins/omp-spec-kit/dist/kernel/index.js";
import { readRepositorySpecs } from "../../plugins/omp-spec-kit/dist/kernel/adapters/fs.js";
import { approveSemanticReviews, replaceSemanticReviewRegion } from "../../plugins/omp-spec-kit/dist/authoring/semantic-review.js";

const REPOSITORY_ROOT = path.resolve(import.meta.dirname, "..", "..");
const SERVER_PATH = path.join(REPOSITORY_ROOT, "plugins", "omp-spec-kit", "dist", "mcp", "server.js");
const SCHEMA_VERSION = KERNEL_SCHEMA_VERSION;
const PACKAGE_VERSION = JSON.parse(await readFile(path.join(REPOSITORY_ROOT, "plugins", "omp-spec-kit", "package.json"), "utf8")).version;

let requestSequence = 0;

async function rawCall(world, name, arguments_ = {}) {
  const response = await world.server.request("tools/call", {
    name,
    arguments: { schemaVersion: SCHEMA_VERSION, requestId: `safe-${name}-${++requestSequence}`, ...arguments_ },
  });
  const envelope = response.result.structuredContent;
  if (name === "spec_catalog" && arguments_.view === "instruction" && envelope.ok) {
    const guide = envelope.data?.guide;
    assert.equal(typeof guide?.text, "string", JSON.stringify(envelope));
    assert.ok(guide.text.trim(), "the calling agent receives the full guide text");
    assert.equal(typeof guide.version, "string");
    assert.equal(guide.sha256, sha256Hex(Buffer.from(guide.text, "utf8")));
    assert.deepEqual(guide.selector, {
      documentKind: arguments_.documentKind,
      entityKind: arguments_.entityKind ?? null,
      action: arguments_.action,
    });
    assert.equal(typeof envelope.data?.receipt, "string");
  }
  return envelope;
}

async function call(world, name, arguments_ = {}) {
  const request = { schemaVersion: SCHEMA_VERSION, requestId: `safe-${name}-${++requestSequence}`, ...arguments_ };
  if (name === "spec_patch") {
    return patchWithMcpInstructions(world.root, (tool, args) => rawCall(world, tool, args), request);
  }
  return rawCall(world, name, request);
}

async function preparedApply(world, arguments_) {
  const prepared = await previewWithInstructions(
    (args) => rawCall(world, "spec_patch", args),
    (args) => rawCall(world, "spec_catalog", args),
    arguments_,
  );
  assert.equal(prepared.result.ok, true, JSON.stringify(prepared.result));
  assert.equal(prepared.result.data?.outcome, "PREVIEW", JSON.stringify(prepared.result));
  return { ...arguments_, dryRun: false, clientContext: prepared.args.clientContext,
    instructionReceipts: prepared.args.instructionReceipts,
    instructionPreview: prepared.result.data.instructionPreview };
}

// Establish a deliberately reviewed test fixture through the same local
// immutable-Git trust boundary that the owner CLI uses. This does not grant a
// production caller any approval or bypass the BDD coverage check.
async function approveFixtureSemantics(world, spec) {
  const inspection = await call(world, "spec_patch", {
    intent: "reviewSemantic", spec, reason: "Inspect reviewed BDD test fixture", dryRun: true,
  });
  assert.equal(inspection.ok, true, JSON.stringify(inspection));
  assert.equal(inspection.data?.outcome, "REVIEW_TARGETS", JSON.stringify(inspection));
  const repository = await readRepositorySpecs({ root: world.root });
  assert.equal(repository.error, undefined, JSON.stringify(repository.error));
  const { graph } = buildKernelGraph({ files: repository.files });
  const reviewed = approveSemanticReviews({
    graph, files: repository.files, spec, scope: inspection.data.scope,
    reviewer: sha256Hex(Buffer.from("isolated BDD fixture owner", "utf8")),
    decisions: inspection.data.targets.map(({ id, sha256 }) => ({
      id, sha256, decision: "accept", reason: "Reviewed isolated BDD fixture",
    })),
  });
  assert.equal(reviewed.ok, true, JSON.stringify(reviewed));
  const readme = path.join(world.root, ".specs", spec, "README.md");
  const content = await readFile(readme, "utf8");
  await world.server.close();
  await writeFile(readme, replaceSemanticReviewRegion(content, reviewed.map));
  const git = (args) => {
    const result = spawnSync("git", args, { cwd: world.root, encoding: "utf8", windowsHide: true,
      env: { ...process.env, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: path.join(world.root, ".isolated-gitconfig") } });
    assert.equal(result.status, 0, `git ${args[0]} failed: ${result.stderr}`);
    return result.stdout.trim();
  };
  git(["init", "-q"]);
  git(["add", "-f", "--", ".specs"]);
  git(["-c", "user.name=BDD fixture owner", "-c", "user.email=bdd-fixture@example.invalid",
    "-c", `core.hooksPath=${path.join(world.root, ".no-hooks")}`, "-c", "commit.gpgsign=false",
    "commit", "-q", "-m", "Review isolated BDD fixture"]);
  const commit = git(["rev-parse", "HEAD"]);
  assert.match(commit, /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/u);
  world.server = spawnMcpServer({ serverPath: SERVER_PATH, root: world.root, cwd: world.root,
    env: { OMP_SPEC_KIT_APPROVED_COVERAGE_REFS: JSON.stringify({ [spec]: commit }) } });
}

async function overview(world) {
  return call(world, "spec_catalog", { view: "overview", specSlugs: [] });
}

function proposalArgs(world, fingerprint, requestId, text = "safe authoring marker") {
  return {
    schemaVersion: SCHEMA_VERSION,
    requestId,
    intent: "patch",
    repositoryRootFingerprint: fingerprint,
    spec: "plugin-distribution",
    reason: "safe authoring scenario",
    operations: [{ kind: "insert_at_eof", document: "README.md", text }],
  };
}

function expectedDocuments(proposal) {
  return proposal.data.operations.map((operation) => ({ path: operation.path, beforeSha256: operation.beforeSha256 }));
}

async function requireRuntimeFixture() {
  const runtimeRoot = path.join(REPOSITORY_ROOT, "tests", "fixtures", "omp-discovery-runtime", "node_modules", "@oh-my-pi", "pi-coding-agent");
  try {
    await access(path.join(runtimeRoot, "package.json"));
  } catch {
    throw new Error(
      "the OMP runtime fixture is not installed — run `cd tests/fixtures/omp-discovery-runtime && bun install --frozen-lockfile --ignore-scripts --no-progress`",
    );
  }
  return runtimeRoot;
}

async function runCandidateManagerE2E() {
  if (process.platform !== "linux" || process.env.OMP_SPEC_KIT_BDD_CONTAINER !== "1" || !existsSync("/.dockerenv")) {
    throw new Error("The OMP manager scenario requires the disposable BDD container");
  }
  const runtimeRoot = await requireRuntimeFixture();
  const probeRoot = await mkdtemp(path.join(tmpdir(), "omp-safe-manager-project-"));
  const probeHome = await mkdtemp(path.join(tmpdir(), "omp-safe-manager-home-"));
  try {
    await cp(path.join(REPOSITORY_ROOT, "tests", "fixtures", "kernel", "authoring-real-corpus", ".specs"), path.join(probeRoot, ".specs"), { recursive: true });
    const digest = async (file) => createHash("sha256").update(await readFile(file)).digest("hex");
    const env = { ...process.env, PI_CONFIG_DIR: `.omp-safe-authoring-${path.basename(probeHome)}`, PI_CODING_AGENT_DIR: path.join(probeHome, "agent"), OMP_PROFILE: "safe-authoring-e2e" };
    delete env.OMP_SPEC_KIT_STAGE;
    delete env.OMP_SPEC_KIT_ROOT;
    const result = spawnSync("bun", [
      path.join(REPOSITORY_ROOT, "scripts", "probe-omp-discovery-v18.0.11.mjs"),
      "--runtime-root", runtimeRoot,
      "--cwd", probeRoot,
      "--package-root", path.join(REPOSITORY_ROOT, "plugins", "omp-spec-kit"),
      "--phase-mode", "bounded",
      "--phase-timeout-ms", "30000",
      "--expected-dist-manifest-sha256", await digest(path.join(REPOSITORY_ROOT, "plugins", "omp-spec-kit", "dist", "manifest.json")),
      "--expected-mcp-config-sha256", await digest(path.join(REPOSITORY_ROOT, "plugins", "omp-spec-kit", ".mcp.json")),
    ], { cwd: probeRoot, env, encoding: "utf8", windowsHide: true, timeout: 120000 });
    if (result.status !== 0) {
      let detail = String(result.stderr);
      try {
        const receipt = JSON.parse(result.stdout);
        const phase = receipt.phaseMode?.terminalPhase;
        const checkpoint = receipt.phaseMode?.checkpoints?.[phase];
        detail = checkpoint?.error?.message ?? detail;
        detail += "\ncheckpoint=" + JSON.stringify(checkpoint);
      } catch {}
      assert.equal(result.status, 0, detail);
    }
    return JSON.parse(result.stdout);
  } finally {
    await removeTempRepo(probeRoot);
    await removeTempRepo(probeHome);
  }
}
Given("a disposable real authoring corpus and live MCP server", async function () {
  this.root = await createTempRepo();
  this.corpus = await loadAuthoringRealCorpus(REPOSITORY_ROOT);
  await writeCorpus(this.root, this.corpus.files);
  this.server = spawnMcpServer({
    serverPath: SERVER_PATH,
    root: this.root,
    cwd: this.root,
    env: {},
  });
});

When("the scenario {string} runs", { timeout: 120000 }, async function (scenario) {
  if (scenario === "inventory") {
    const listed = await this.server.request("tools/list");
    const names = listed.result.tools.map((tool) => tool.name).sort();
    assert.equal(names.length, 9, "single surface exposes exactly 9 tools");
    for (const name of ["spec_patch", "spec_catalog"]) assert.equal(names.includes(name), true, name + " must be registered");
    for (const removed of ["spec_propose_patch", "apply_proposed_patch", "propose_patch", "create_spec", "spec_overview", "spec_inventory", "list_specs", "apply_spec_change", "apply_spec_transaction", "apply_spec_repairs", "append_to_section", "insert_after_heading", "insert_at_eof", "replace_in_section", "propose_spec_change", "propose_spec_repairs", "list_phase_tasks", "propose_requirement_contract"]) assert.equal(names.includes(removed), false, removed + " must be gone");
    this.result = true;
    return;
  }
  if (scenario === "proposal") {
    const before = await readFile(path.join(this.root, ".specs/plugin-distribution/README.md"));
    const graph = await overview(this);
    const first = await previewWithInstructions(
      (args) => rawCall(this, "spec_patch", args),
      (args) => rawCall(this, "spec_catalog", args),
      { ...proposalArgs(this, graph.graph.fingerprint, "safe-proposal-a"), dryRun: true },
    );
    // Keep dryRun omitted on this actual MCP call: the test asserts the
    // default, not just two copies of an explicitly selected preview.
    const second = await rawCall(this, "spec_patch", { ...proposalArgs(this, graph.graph.fingerprint, "safe-proposal-b"),
      clientContext: first.args.clientContext, instructionReceipts: first.args.instructionReceipts });
    assert.equal(first.result.ok, true, JSON.stringify(first.result));
    assert.equal(second.ok, true, JSON.stringify(second));
    assert.equal(first.result.data.outcome, "PREVIEW");
    assert.equal(second.data.outcome, "PREVIEW");
    assert.deepEqual(first.result.data.operations, second.data.operations);
    assert.equal(sha256Hex(before), sha256Hex(await readFile(path.join(this.root, ".specs/plugin-distribution/README.md"))));
    this.result = true;
    return;
  }
  if (scenario === "invalid-preview") {
    const graph = await overview(this);
    const args = proposalArgs(this, graph.graph.fingerprint, "safe-invalid", "invalid");
    args.operations = [{ kind: "insert_at_eof", document: "README.md", text: "a" }, { kind: "insert_at_eof", document: "README.md", text: "b" }];
    const invalid = await this.server.request("tools/call", { name: "spec_patch", arguments: args });
    assert.equal(invalid.result.structuredContent.ok, false, JSON.stringify(invalid));
    assert.equal(["INVALID_REQUEST", "VALIDATION_FAILED"].includes(invalid.result.structuredContent.error.code), true);
    this.result = true;
    return;
  }
  if (scenario === "access-gate") {
    const blocked = classifyToolCall({ toolName: "read", cwd: this.root, input: { path: ".specs/plugin-distribution/README.md" } }, { root: this.root });
    const direct = classifyToolCall({ toolName: "write", cwd: this.root, input: { path: ".specs/plugin-distribution/README.md" } }, { root: this.root });
    const allowed = classifyToolCall({ toolName: "mcp__omp_spec_kit_spec_patch", input: {} }, { root: this.root });
    const rawDirect = classifyToolCall({ toolName: "spec_patch", input: {} }, { root: this.root });
    assert.equal(blocked.code, "SPEC_READ_REDIRECT");
    assert.equal(direct.code, "RAW_SPEC_WRITE");
    assert.equal(allowed.code, "AUTHORING_TOOL_ALLOWED");
    assert.equal(rawDirect.code, "UNREGISTERED_AUTHORING_CALL");
    assert.ok(Buffer.byteLength(blocked.reason, "utf8") <= 512);
    this.result = true;
    return;
  }
  if (scenario === "apply-cas") {
    const graph = await overview(this);
    const applyArgs = { ...proposalArgs(this, graph.graph.fingerprint, "safe-apply"), dryRun: false };
    const applied = await call(this, "spec_patch", applyArgs);
    const replay = await call(this, "spec_patch", applyArgs);
    assert.equal(applied.ok, true, JSON.stringify(applied));
    assert.equal(applied.data.outcome, "APPLIED", JSON.stringify(applied));
    assert.equal(replay.data.outcome, "APPLIED", JSON.stringify(replay));
    assert.ok((await readFile(path.join(this.root, ".specs/plugin-distribution/README.md"), "utf8")).includes("safe authoring marker"));
    this.result = true;
    return;
  }
  if (scenario === "concurrent-conflict") {
    const graph = await overview(this);
    const aArgs = { ...proposalArgs(this, graph.graph.fingerprint, "safe-race-a", "race-a"), dryRun: false };
    const bArgs = { ...proposalArgs(this, graph.graph.fingerprint, "safe-race-b", "race-b"), dryRun: false };
    // Both previews bind to the same initial snapshot before the writes race.
    const a = await preparedApply(this, aArgs);
    const b = await preparedApply(this, bArgs);
    const [first, second] = await Promise.all([rawCall(this, "spec_patch", a), rawCall(this, "spec_patch", b)]);
    const outcomes = [first.data.outcome, second.data.outcome].sort();
    assert.deepEqual(outcomes, ["APPLIED", "REFUSED"], JSON.stringify([first, second]));
    const conflict = [first, second].find((response) => response.data.error?.code === "CONFLICT");
    assert.ok(conflict, JSON.stringify([first, second]));
    const finalText = await readFile(path.join(this.root, ".specs/plugin-distribution/README.md"), "utf8");
    assert.equal(finalText.includes("race-a") || finalText.includes("race-b"), true);
    assert.equal(finalText.includes("race-a") && finalText.includes("race-b"), false);
    this.result = true;
    return;
  }
  if (scenario === "fault-rollback") {
    const target = path.join(this.root, ".specs/plugin-distribution/TASKS.md");
    const before = await readFile(target);
    for (const faultAt of ["after-staging", "during-swap", "during-cleanup"]) {
      await assert.rejects(withWriteLock(this.root, `safe-fault-${faultAt}`, () => commitDocuments(this.root, `safe-fault-${faultAt}`, [{ spec: "plugin-distribution", document: "TASKS.md", beforeBytes: before, afterBytes: Buffer.from(`${before}\nFAULT`), deleteAfter: false }], { faultAt })), /deterministic transaction fault/);
      assert.equal(sha256Hex(before), sha256Hex(await readFile(target)));
    }
    try { await access(path.join(this.root, ".specs", ".omp-spec-kit-staging")); assert.fail("staging residue"); } catch (error) { assert.equal(error.code, "ENOENT"); }
    this.result = true;
    return;
  }
  if (scenario === "redaction") {
    const graph = await overview(this);
    const redactionArgs = proposalArgs(this, graph.graph.fingerprint, "safe-redaction", "redacted marker");
    redactionArgs.reason = "SECRET / absolute C:\\private\\secret";
    const proposal = await call(this, "spec_patch", redactionArgs);
    const serialized = JSON.stringify(proposal);
    assert.equal(serialized.includes("SECRET"), false);
    assert.equal(serialized.includes("C:\\\\private"), false);
    assert.equal(serialized.includes("proposalSha256"), false);
    this.result = true;
    return;
  }
  if (scenario === "provenance") {
    assert.equal(this.corpus.manifest.schema, "omp-spec-kit-authoring-real-corpus@2");
    assert.equal(this.corpus.manifest.documentCount, 42);
    assert.equal(this.corpus.files.length, 42);
    assert.equal(this.corpus.graph.valid, true);
    this.result = true;
    return;
  }
  if (scenario === "installed-factory") {
    const receipt = await runExtensionProbe({ extensionPath: path.join(REPOSITORY_ROOT, "plugins/omp-spec-kit/dist/extension.js"), cwd: this.root, env: {} });
    const names = receipt.tools.map((tool) => tool.name).sort();
    assert.equal(receipt.exports.pluginVersion, PACKAGE_VERSION);
    assert.equal(names.length, 0, "installed extension must register 0 direct tools in MCP-only architecture");
    assert.ok(receipt.registeredEvents?.includes("tool_call"), "extension must register tool_call hook");
    assert.equal(receipt.labels[0], "OMP Spec Kit");
    this.result = true;
    return;
  }
  if (scenario === "future-hidden") {
    const listed = await this.server.request("tools/list");
    const names = listed.result.tools.map((tool) => tool.name);
    assert.equal(names.includes("spec_patch"), true);
    assert.equal(names.includes("spec_propose_patch"), false);
    assert.equal(names.includes("apply_proposed_patch"), false);
    assert.equal(names.includes("propose_patch"), false);
    for (const removed of ["spec_propose_patch", "apply_proposed_patch", "apply_spec_change", "apply_spec_transaction", "apply_spec_repairs", "append_to_section", "insert_after_heading", "insert_at_eof", "replace_in_section", "propose_spec_change", "propose_spec_repairs", "list_phase_tasks", "propose_requirement_contract"]) assert.equal(names.includes(removed), false, removed + " must stay unknown");
    const unknown = await this.server.request("tools/call", { name: "apply_spec_change", arguments: { schemaVersion: KERNEL_SCHEMA_VERSION, requestId: "safe-removed-verb" } });
    assert.equal(unknown.error?.code, -32602, "removed tools must be unknown, not gated");
    const propRetired = await this.server.request("tools/call", { name: "spec_propose_patch", arguments: {} });
    assert.equal(propRetired.error?.code, -32602);
    assert.equal(propRetired.error?.message, "Unknown tool: spec_propose_patch");
    const applyRetired = await this.server.request("tools/call", { name: "apply_proposed_patch", arguments: {} });
    assert.equal(applyRetired.error?.code, -32602);
    assert.equal(applyRetired.error?.message, "Unknown tool: apply_proposed_patch");
    this.result = true;
    return;
  }
  if (scenario === "multi-document") {
    const graph = await overview(this);
    const documents = ["README.md", "REQUIREMENTS.md", "TASKS.md"];
    const pfx = "." + "specs/plugin-distribution/";
    const before = new Map(await Promise.all(documents.map(async (document) => [document, sha256Hex(await readFile(path.join(this.root, pfx, document)))])));
    const patchArgs = {
      ...proposalArgs(this, graph.graph.fingerprint, "safe-multi-patch"),
      dryRun: false,
      operations: documents.map((document) => ({ kind: "insert_at_eof", document, text: "multi-document-" + document })),
    };
    const applied = await call(this, "spec_patch", patchArgs);
    assert.equal(applied.data.outcome, "APPLIED", JSON.stringify(applied));
    for (const document of documents) assert.equal((await readFile(path.join(this.root, pfx, document), "utf8")).includes("multi-document-" + document), true);
    for (const [document, digest] of before) assert.notEqual(sha256Hex(await readFile(path.join(this.root, pfx, document))), digest);
    assert.equal((await overview(this)).graph.valid, true);
    this.result = true;
    return;
  }
  if (scenario === "mutation-edges") {
    const graph = await overview(this);
    const target = path.join(this.root, ".specs/plugin-distribution/README.md");
    const before = sha256Hex(await readFile(target));
    const cases = [
      ["empty operations", "INVALID_REQUEST", { operations: [] }],
      ["empty reason", "INVALID_REQUEST", { reason: "" }],
      ["bad fingerprint", "CONFLICT", { repositoryRootFingerprint: "bad-fingerprint" }],
      ["unknown document", "PATH_FORBIDDEN", { operations: [{ kind: "insert_at_eof", document: "MISSING.md", text: "x" }] }],
      ["unsupported operation", "INVALID_REQUEST", { operations: [{ kind: "bogus_edit", document: "README.md" }] }],
      ["duplicate target", "INVALID_REQUEST", { operations: [{ kind: "insert_at_eof", document: "README.md", text: "a" }, { kind: "insert_at_eof", document: "README.md", text: "b" }] }],
      ["cross-spec path", "PATH_FORBIDDEN", { operations: [{ kind: "insert_at_eof", document: "../spec-mcp-access-gate/README.md", text: "x" }] }],
    ];
    for (const [label, expectedCode, overrides] of cases) {
      const args = { ...proposalArgs(this, graph.graph.fingerprint, "safe-edge-" + label.replaceAll(" ", "-")), ...overrides };
      const response = (await this.server.request("tools/call", { name: "spec_patch", arguments: args })).result.structuredContent;
      assert.equal(response.ok, false, label + ": " + JSON.stringify(response));
      assert.equal(response.error.code, expectedCode, label + ": " + JSON.stringify(response));
      assert.equal(sha256Hex(await readFile(target)), before, label + " changed bytes");
    }
    try { await access(path.join(this.root, ".specs", ".omp-spec-kit-staging")); assert.fail("staging residue"); } catch (error) { assert.equal(error.code, "ENOENT"); }
    this.result = true;
    return;
  }
  if (scenario === "access-edges") {
    const specPath = ".specs/plugin-distribution/README.md";
    const absoluteSpecPath = path.join(this.root, specPath);
    const blocked = [
      { toolName: "read", input: { path: specPath }, code: "SPEC_READ_REDIRECT" },
      { toolName: "grep", input: { path: specPath }, code: "SPEC_READ_REDIRECT" },
      { toolName: "glob", input: { path: specPath }, code: "SPEC_READ_REDIRECT" },
      { toolName: "write", input: { path: absoluteSpecPath }, code: "RAW_SPEC_WRITE" },
      { toolName: "edit", input: { path: "" }, code: "TARGET_INDETERMINATE" },
      { toolName: "shell", input: { path: String.fromCharCode(0) }, code: "TARGET_INDETERMINATE" },
    ];
    for (const testCase of blocked) {
      const result = classifyToolCall(testCase, { root: this.root });
      assert.equal(result.code, testCase.code, JSON.stringify(result));
      assert.ok(Buffer.byteLength(result.reason, "utf8") <= 512);
    }
    const linkPath = path.join(this.root, "spec-link");
    await plantDirectoryJunction(linkPath, path.join(this.root, ".specs"));
    const linked = classifyToolCall({ toolName: "write", cwd: this.root, input: { path: path.join(linkPath, "plugin-distribution", "README.md") } }, { root: this.root });
    assert.equal(linked.code, "RAW_SPEC_WRITE", JSON.stringify(linked));
    const unregistered = classifyToolCall({ toolName: "spec_patch", cwd: this.root, input: {} }, { root: this.root });
    assert.equal(unregistered.code, "UNREGISTERED_AUTHORING_CALL", JSON.stringify(unregistered));
    this.result = true;
    return;
  }
  if (scenario === "path-root-regressions") {
    const tempNoSpecs = await mkdtemp(path.join(tmpdir(), "omp-no-specs-test-"));
    try {
      // 1. Non-spec write in a project without spec root
      const noteTarget = "notes.txt";
      const noteWrite = classifyToolCall({ toolName: "write", cwd: tempNoSpecs, input: { path: noteTarget } }, { root: tempNoSpecs });
      assert.equal(noteWrite.action, "continue", JSON.stringify(noteWrite));
      assert.equal(noteWrite.code, "NON_SPEC_ALLOWED", JSON.stringify(noteWrite));
      assert.equal(noteWrite.touchesSpecs, false, JSON.stringify(noteWrite));

      // 2. Future spec target in a project without spec root
      const futureSpecPath = path.join(".specs", "future", "FR.md");
      const futureWrite = classifyToolCall({ toolName: "write", cwd: tempNoSpecs, input: { path: futureSpecPath } }, { root: tempNoSpecs });
      assert.equal(futureWrite.action, "block", JSON.stringify(futureWrite));
      assert.equal(futureWrite.code, "RAW_SPEC_WRITE", JSON.stringify(futureWrite));
      assert.equal(futureWrite.touchesSpecs, true, JSON.stringify(futureWrite));
      let futureExists = false;
      try {
        await access(path.join(tempNoSpecs, futureSpecPath));
        futureExists = true;
      } catch (err) {
        assert.equal(err.code, "ENOENT");
      }
      assert.equal(futureExists, false, "future spec file must not be created");

      // 3. Valid OMP internal URIs (16 schemes) for read and write
      const internalReadTargets = [
        "omp://",
        "agent://missing",
        "artifact://missing",
        "memory://",
        "local://missing",
        "vault://",
        "skill://plain-russian-progress",
        "rule://missing",
        "security://",
        "mcp://",
        "issue://1",
        "pr://1",
        "history://main",
        "ssh://host/path",
        "xd://propose",
        "SKILL://plain-russian-progress",
      ];
      for (const target of internalReadTargets) {
        const readResult = classifyToolCall({ toolName: "read", cwd: tempNoSpecs, input: { path: target } }, { root: tempNoSpecs });
        assert.equal(readResult.action, "continue", target + ": " + JSON.stringify(readResult));
        assert.equal(readResult.touchesSpecs, false, target + ": " + JSON.stringify(readResult));
      }

      const internalWriteTargets = [
        "local://plan.md",
        "vault://notes/test",
        "ssh://host/path",
        "xd://propose",
        "conflict://1",
      ];
      for (const target of internalWriteTargets) {
        const writeResult = classifyToolCall({ toolName: "write", cwd: tempNoSpecs, input: { path: target } }, { root: tempNoSpecs });
        assert.equal(writeResult.action, "continue", target + ": " + JSON.stringify(writeResult));
        assert.equal(writeResult.code, "NON_SPEC_ALLOWED", target + ": " + JSON.stringify(writeResult));
        assert.equal(writeResult.touchesSpecs, false, target + ": " + JSON.stringify(writeResult));
      }

      // 4. Malformed xd and other URI schemes, NUL, ADS, inaccessible ancestor
      const indeterminateTargets = [
        "xd://bad/name",
        "xd://bad?query",
        "https://example.test",
        "file://target",
        "s3://bucket/key",
        "custom://resource",
        "invalid\u0000path",
      ];
      if (process.platform === "win32") {
        indeterminateTargets.push("outside.txt:secret");
      }
      for (const target of indeterminateTargets) {
        const indResult = classifyToolCall({ toolName: "write", cwd: tempNoSpecs, input: { path: target } }, { root: tempNoSpecs });
        assert.equal(indResult.action, "block", target + ": " + JSON.stringify(indResult));
        assert.equal(indResult.code, "TARGET_INDETERMINATE", target + ": " + JSON.stringify(indResult));
      }

      const nonExistentRoot = path.join(tempNoSpecs, "does-not-exist", "deeper");
      const badAncestor = classifyToolCall({ toolName: "write", cwd: nonExistentRoot, input: { path: "file.txt" } }, { root: nonExistentRoot });
      assert.equal(badAncestor.action, "block", JSON.stringify(badAncestor));
      assert.equal(badAncestor.code, "TARGET_INDETERMINATE", JSON.stringify(badAncestor));

      // 5. Preserve filesystem protection for relative, absolute paths
      const absNote = path.join(tempNoSpecs, "abs-note.txt");
      const absWrite = classifyToolCall({ toolName: "write", cwd: tempNoSpecs, input: { path: absNote } }, { root: tempNoSpecs });
      assert.equal(absWrite.action, "continue", JSON.stringify(absWrite));
      assert.equal(absWrite.code, "NON_SPEC_ALLOWED", JSON.stringify(absWrite));

      const absSpec = path.join(tempNoSpecs, ".specs", "abs-future.md");
      const absSpecWrite = classifyToolCall({ toolName: "write", cwd: tempNoSpecs, input: { path: absSpec } }, { root: tempNoSpecs });
      assert.equal(absSpecWrite.action, "block", JSON.stringify(absSpecWrite));
      assert.equal(absSpecWrite.code, "RAW_SPEC_WRITE", JSON.stringify(absSpecWrite));
    } finally {
      await removeTempRepo(tempNoSpecs);
    }
    this.result = true;
    return;
  }
  if (scenario === "read-selectors") {
    const outsidePath = path.join(this.root, "outside-readable.txt");
    await writeFile(outsidePath, "safe file\n", "utf8");
    const externalPath = path.join(REPOSITORY_ROOT, "src", "enforcement", "classifier.js");
    const specPath = path.join(this.root, ".specs", "plugin-distribution", "README.md");
    const selectors = [":1", ":5", ":1-2", ":10-10", ":1+2", ":1-", ":1..2", ":L1", ":L1-L5", ":1-2,5", ":raw", ":conflicts", ":raw:1-2", ":1-2:raw", ":raw:L1-2", ":L1-2:raw"];
    // Every read-only path tool shares one selector grammar; none of them may diverge.
    const readTools = [...DIRECT_PATH_READ_TOOLS];
    for (const toolName of readTools) {
      const label = toolName + " ";
      for (const basePath of [outsidePath, externalPath]) {
        for (const suffix of selectors) {
          const safe = classifyToolCall({ toolName, cwd: this.root, input: { path: basePath + suffix } }, { root: this.root });
          assert.equal(safe.action, "continue", label + basePath + suffix + ": " + JSON.stringify(safe));
          assert.equal(safe.touchesSpecs, false, label + basePath + suffix + ": " + JSON.stringify(safe));
        }
      }
      for (const suffix of selectors) {
        const spec = classifyToolCall({ toolName, cwd: this.root, input: { path: specPath + suffix } }, { root: this.root });
        assert.equal(spec.code, "SPEC_READ_REDIRECT", label + suffix + ": " + JSON.stringify(spec));
        assert.equal(spec.action, "block", label + suffix + ": " + JSON.stringify(spec));
        assert.match(spec.reason, /spec_documents\(action: "read"/u, label + suffix + ": " + JSON.stringify(spec));
        assert.equal(spec.reason.includes(path.resolve(this.root)), false, label + suffix + ": absolute path leaked");
      }
      for (const internalTarget of ["skill://plain-russian-progress:1-2", "local://missing:raw"]) {
        const safe = classifyToolCall({ toolName, cwd: this.root, input: { path: internalTarget } }, { root: this.root });
        assert.equal(safe.action, "continue", label + internalTarget + ": " + JSON.stringify(safe));
        assert.equal(safe.touchesSpecs, false, label + internalTarget + ": " + JSON.stringify(safe));
      }
      // A block must name the target that was rejected, never one that resolved.
      const mixed = classifyToolCall({ toolName, cwd: this.root, input: { paths: ["src", "http://example.com/x"] } }, { root: this.root });
      assert.equal(mixed.code, "TARGET_INDETERMINATE", label + JSON.stringify(mixed));
      assert.match(mixed.reason, /target=http:\/\/example\.com\/x/u, label + JSON.stringify(mixed));
      assert.equal(mixed.reason.includes("target=src "), false, label + "named a target that resolved: " + JSON.stringify(mixed));
    }
    const directWrite = classifyToolCall({ toolName: "write", cwd: this.root, input: { path: outsidePath + ":1-2" } }, { root: this.root });
    if (process.platform === "win32") {
      assert.equal(directWrite.code, "TARGET_INDETERMINATE", JSON.stringify(directWrite));
      for (const toolName of readTools) {
        const alternateDataStream = classifyToolCall({ toolName, cwd: this.root, input: { path: outsidePath + ":secret" } }, { root: this.root });
        assert.equal(alternateDataStream.code, "TARGET_INDETERMINATE", toolName + ": " + JSON.stringify(alternateDataStream));
        const invalidSelector = classifyToolCall({ toolName, cwd: this.root, input: { path: outsidePath + ":0" } }, { root: this.root });
        assert.equal(invalidSelector.code, "TARGET_INDETERMINATE", toolName + ": " + JSON.stringify(invalidSelector));
      }
      const mixedWrite = classifyToolCall({ toolName: "write", cwd: this.root, input: { paths: ["src", "src/foo.js:1-5"] } }, { root: this.root });
      assert.equal(mixedWrite.code, "TARGET_INDETERMINATE", JSON.stringify(mixedWrite));
      assert.match(mixedWrite.reason, /target=src\/foo\.js:1-5/u, JSON.stringify(mixedWrite));
    }
    this.result = true;
    return;
  }
  if (scenario === "execution-edges") {
    const specPath = path.join(this.root, ".specs", "plugin-distribution", "README.md");
    const blocked = [
      { toolName: "eval", input: { code: `readFile(${JSON.stringify(specPath)})` } },
      { toolName: "mcp__context_mode_ctx_execute", input: { code: `open(${JSON.stringify(specPath)})` } },
      { toolName: "bash", input: { command: `type "${specPath}"` } },
      { toolName: "bash", input: { command: "root=.specs && type \"$root/plugin-distribution/README.md\"" } },
      { toolName: "eval", input: { args: { code: "open " + specPath } } },
    ];
    for (const event of blocked) {
      const result = classifyToolCall(event, { root: this.root });
      assert.equal(result.action, "block", JSON.stringify(result));
      assert.equal(result.code, "RAW_SPEC_WRITE", JSON.stringify(result));
      assert.equal(result.touchesSpecs, true, JSON.stringify(result));
    }
    const allowed = [
      { toolName: "eval", input: { code: "return 1" } },
      { toolName: "mcp__context_mode_ctx_execute", input: { code: "console.log(1)" } },
      { toolName: "bash", input: { command: "node --version" } },
      { toolName: "bash", input: { command: "npm run check:spec-port" } },
      { toolName: "bash", input: { command: 'npm run "check:spec-port"' } },
      { toolName: "bash", input: { command: "npm run check:spec-port | cat" } },
    ];
    for (const event of allowed) {
      const result = classifyToolCall(event, { root: this.root });
      assert.equal(result.action, "continue", JSON.stringify(result));
      assert.equal(result.touchesSpecs, false, JSON.stringify(result));
    }
    this.result = true;
    return;
  }
  if (scenario === "omp-manager-authoring") {
    const receipt = await runCandidateManagerE2E();
    if (receipt.result !== "completed") {
      const phase = receipt.phaseMode?.terminalPhase;
      const detail = receipt.phaseMode?.checkpoints?.[phase]?.error?.message ?? "unknown manager failure";
      assert.equal(receipt.result, "completed", detail);
    }
    assert.equal(receipt.provenance.runtime.version, "18.0.11");
    assert.deepEqual(receipt.manager.connectionResult.connectedServers, ["omp-spec-kit:omp-spec-kit"]);
    assert.equal(receipt.manager.connectionResult.toolCount, 9);
    assert.deepEqual(receipt.manager.connectionResult.managedAuthoring.toolNames, ["spec_catalog", "spec_patch"]);
    const delivered = receipt.manager.connectionResult.managedAuthoring.instructionGuides;
    assert.ok(Array.isArray(delivered) && delivered.length > 0, "OMP manager must receive the authoring guide");
    assert.ok(delivered.some(({ selector, version, sha256, textBytes }) =>
      selector?.documentKind === "README" && selector?.entityKind === "DOCUMENT" && selector?.action === "update" &&
      typeof version === "string" && version.length > 0 && /^[a-f0-9]{64}$/u.test(sha256) && textBytes > 0));
    assert.equal(receipt.manager.connectionResult.managedAuthoring.applyOutcome, "APPLIED");
    assert.equal(receipt.manager.connectionResult.managedAuthoring.finalDocumentContainsMarker, true);
    assert.equal(receipt.manager.connectionResult.managedAuthoring.finalGraphValid, true);
    this.result = true;
    return;
  }
  if (scenario === "elicitation-first-refusal") {
    const beforeGraph = (await overview(this)).graph.fingerprint;
    const beforeRootEntries = (await readdir(this.root)).sort();
    const res = await call(this, "spec_patch", {
      intent: "createSpec",
      spec: "new-feature-a",
      title: "New Feature A",
      reason: "first write test",
      dryRun: false,
    });
    assert.equal(res.ok, true, JSON.stringify(res));
    assert.equal(res.data?.outcome, "REFUSED", JSON.stringify(res));
    assert.equal(res.data?.error?.code, "ELICITATION_REQUIRED", JSON.stringify(res));
    assert.equal(res.data?.error?.retryable, false, JSON.stringify(res));
    assert.equal(res.data?.error?.skill, "skill://spec-elicitation", JSON.stringify(res));
    assert.equal(res.data?.receipt, undefined, JSON.stringify(res));
    assert.match(res.data?.error?.message ?? "", /^Before creating a specification Markdown document, load the spec-elicitation skill of the active plugin/u);
    assert.match(res.data?.error?.message ?? "", /first creation/iu);
    assert.match(res.data?.error?.message ?? "", /retry is allowed/iu);
    assert.ok(Array.isArray(res.data?.error?.documents) && res.data.error.documents.length > 0);
    const sorted = [...res.data.error.documents].sort((left, right) => (left < right ? -1 : left > right ? 1 : 0));
    assert.deepEqual(res.data.error.documents, sorted);
    assert.ok(res.data.error.documents.every((d) => d.endsWith(".md")));
    let fileCount = 0;
    try {
      const files = await readdir(path.join(this.root, ".specs", "new-feature-a"));
      fileCount = files.length;
    } catch (e) {
      if (e.code !== "ENOENT") throw e;
    }
    assert.equal(fileCount, 0, "no files written on refusal");
    assert.deepEqual((await readdir(this.root)).sort(), beforeRootEntries, "no root side effects on refusal");
    assert.equal((await overview(this)).graph.fingerprint, beforeGraph, "graph is unchanged on refusal");
    this.result = true;
    return;
  }
  if (scenario === "elicitation-retry-and-later-edits") {
    const first = await call(this, "spec_patch", {
      intent: "createSpec",
      spec: "retry-feature",
      title: "Retry Feature",
      reason: "retry test",
      dryRun: false,
    });
    assert.equal(first.ok, true, JSON.stringify(first));
    assert.equal(first.data?.outcome, "REFUSED", JSON.stringify(first));
    assert.equal(first.data?.error?.code, "ELICITATION_REQUIRED", JSON.stringify(first));

    const second = await call(this, "spec_patch", {
      intent: "createSpec",
      spec: "retry-feature",
      title: "Retry Feature",
      reason: "retry test",
      dryRun: false,
    });
    assert.equal(second.ok, true, JSON.stringify(second));
    assert.equal(second.data?.outcome, "APPLIED", JSON.stringify(second));
    assert.ok(Array.isArray(second.data?.receipt?.changedDocuments));

    const onDisk = await readdir(path.join(this.root, ".specs", "retry-feature"));
    assert.ok(onDisk.includes("README.md"));
    assert.ok(onDisk.includes("FR.md"));
    assert.ok(onDisk.includes("retry-feature-user-stories.feature"));
    assert.ok(onDisk.includes("retry-feature-use-cases.feature"));
    assert.ok(onDisk.includes("retry-feature_SCHEMA.md"));

    const third = await call(this, "spec_patch", {
      intent: "patch",
      spec: "retry-feature",
      reason: "later edit",
      dryRun: false,
      operations: [{ kind: "insert_at_eof", document: "README.md", text: "\n## Substantive edit\n" }],
    });
    assert.equal(third.ok, true, JSON.stringify(third));
    assert.equal(third.data?.outcome, "APPLIED", JSON.stringify(third));
    this.result = true;
    return;
  }
  if (scenario === "elicitation-preview-and-existing") {
    const preview = await call(this, "spec_patch", {
      intent: "createSpec",
      spec: "preview-feature",
      title: "Preview Feature",
      reason: "preview test",
      dryRun: true,
    });
    assert.equal(preview.ok, true, JSON.stringify(preview));
    assert.equal(preview.data?.outcome, "PREVIEW", JSON.stringify(preview));

    let previewFiles = 0;
    try {
      const files = await readdir(path.join(this.root, ".specs", "preview-feature"));
      previewFiles = files.length;
    } catch (e) {
      if (e.code !== "ENOENT") throw e;
    }
    assert.equal(previewFiles, 0, "no files created on preview");

    const applyAfterPreview = await call(this, "spec_patch", {
      intent: "createSpec",
      spec: "preview-feature",
      title: "Preview Feature",
      reason: "apply after preview test",
      dryRun: false,
    });
    assert.equal(applyAfterPreview.ok, true, JSON.stringify(applyAfterPreview));
    assert.equal(applyAfterPreview.data?.outcome, "REFUSED", JSON.stringify(applyAfterPreview));
    assert.equal(applyAfterPreview.data?.error?.code, "ELICITATION_REQUIRED", JSON.stringify(applyAfterPreview));

    const existingEdit = await call(this, "spec_patch", {
      intent: "patch",
      spec: "plugin-distribution",
      reason: "edit existing doc",
      dryRun: false,
      operations: [{ kind: "insert_at_eof", document: "README.md", text: "\n## Another edit\n" }],
    });
    assert.equal(existingEdit.ok, true, JSON.stringify(existingEdit));
    assert.equal(existingEdit.data?.outcome, "APPLIED", JSON.stringify(existingEdit));
    this.result = true;
    return;
  }
  if (scenario === "elicitation-preservation-and-multidoc") {
    const computeSpecsDigest = async () => {
      const hashes = [];
      const walk = async (dir) => {
        try {
          const entries = await readdir(dir, { withFileTypes: true });
          for (const entry of entries) {
            const full = path.join(dir, entry.name);
            if (entry.isDirectory()) await walk(full);
            else if (entry.isFile()) {
              const content = await readFile(full);
              hashes.push(`${full}:${sha256Hex(content)}`);
            }
          }
        } catch (e) {
          if (e.code !== "ENOENT") throw e;
        }
      };
      await walk(path.join(this.root, ".specs"));
      hashes.sort();
      return hashes.join("\n");
    };

    const digestBefore = await computeSpecsDigest();

    const multidoc = await call(this, "spec_patch", {
      intent: "createSpec",
      spec: "multidoc-feature",
      title: "Multidoc Feature",
      reason: "multidoc test",
      dryRun: false,
    });
    assert.equal(multidoc.ok, true, JSON.stringify(multidoc));
    assert.equal(multidoc.data?.outcome, "REFUSED", JSON.stringify(multidoc));
    assert.equal(multidoc.data?.error?.code, "ELICITATION_REQUIRED", JSON.stringify(multidoc));
    assert.equal(multidoc.data?.error?.documents?.length, 12, "refusal covers all 12 markdown targets");
    assert.ok(multidoc.data?.error?.documents?.every((doc) => doc.endsWith(".md")));

    const digestAfter = await computeSpecsDigest();
    assert.equal(digestAfter, digestBefore, "refusal preserves exact bytes in .specs");

    const retryMultidoc = await call(this, "spec_patch", {
      intent: "createSpec",
      spec: "multidoc-feature",
      title: "Multidoc Feature",
      reason: "multidoc test",
      dryRun: false,
    });
    assert.equal(retryMultidoc.ok, true, JSON.stringify(retryMultidoc));
    assert.equal(retryMultidoc.data?.outcome, "APPLIED", JSON.stringify(retryMultidoc));
    const createdFiles = await readdir(path.join(this.root, ".specs", "multidoc-feature"));
    assert.equal(createdFiles.length, 15, "the retry creates all Markdown documents, the BPMN template and the Gherkin pair");
    this.result = true;
    return;
  }
  if (scenario === "elicitation-changed-retry") {
    const first = await call(this, "spec_patch", {
      requestId: "safe-changed-1",
      intent: "createSpec",
      spec: "changed-retry-feature",
      title: "Original title",
      reason: "original payload",
      dryRun: false,
    });
    assert.equal(first.data?.outcome, "REFUSED", JSON.stringify(first));
    assert.equal(first.data?.error?.code, "ELICITATION_REQUIRED", JSON.stringify(first));
    const changed = await call(this, "spec_patch", {
      requestId: "safe-changed-2",
      intent: "createSpec",
      spec: "changed-retry-feature",
      title: "Changed title",
      reason: "changed payload",
      dryRun: false,
    });
    assert.equal(changed.data?.outcome, "APPLIED", JSON.stringify(changed));
    const replayFirst = await call(this, "spec_patch", {
      requestId: "safe-refusal-replay",
      intent: "createSpec",
      spec: "refusal-replay-feature",
      title: "Refusal Replay Feature",
      reason: "replay refusal",
      dryRun: false,
    });
    assert.equal(replayFirst.data?.outcome, "REFUSED", JSON.stringify(replayFirst));
    assert.equal(replayFirst.data?.receipt, undefined, JSON.stringify(replayFirst));
    const replaySecond = await call(this, "spec_patch", {
      requestId: "safe-refusal-replay",
      intent: "createSpec",
      spec: "refusal-replay-feature",
      title: "Refusal Replay Feature",
      reason: "replay refusal",
      dryRun: false,
    });
    assert.equal(replaySecond.data?.outcome, "APPLIED", JSON.stringify(replaySecond));
    this.result = true;
    return;
  }
  if (scenario === "elicitation-real-restart") {
    const input = {
      intent: "createSpec",
      spec: "real-restart-feature",
      title: "Real Restart Feature",
      reason: "restart payload",
      dryRun: false,
    };
    const first = await call(this, "spec_patch", { ...input, requestId: "safe-restart-1" });
    assert.equal(first.data?.outcome, "REFUSED", JSON.stringify(first));
    assert.equal(first.data?.error?.code, "ELICITATION_REQUIRED", JSON.stringify(first));
    await this.server.close();
    this.server = spawnMcpServer({ serverPath: SERVER_PATH, root: this.root, cwd: this.root, env: {} });
    const afterRestart = await call(this, "spec_patch", { ...input, requestId: "safe-restart-2" });
    assert.equal(afterRestart.data?.outcome, "REFUSED", JSON.stringify(afterRestart));
    assert.equal(afterRestart.data?.error?.code, "ELICITATION_REQUIRED", JSON.stringify(afterRestart));
    const retry = await call(this, "spec_patch", { ...input, requestId: "safe-restart-3" });
    assert.equal(retry.data?.outcome, "APPLIED", JSON.stringify(retry));
    this.result = true;
    return;
  }
  if (scenario === "elicitation-single-document-boundaries") {
    for (const dryRun of [true, false]) {
      const incomplete = await call(this, "spec_patch", {
        requestId: `safe-incomplete-new-${dryRun}`,
        intent: "patch",
        spec: "incomplete-new",
        reason: "reject a new specification without the Gherkin pair",
        dryRun,
        operations: [{ kind: "replace_document", document: "README.md", content: "# Incomplete\n" }],
      });
      assert.equal(incomplete.error?.code, "VALIDATION_FAILED", JSON.stringify(incomplete));
      assert.equal(incomplete.error?.causeCode, "INCOMPLETE_GHERKIN_PAIR", JSON.stringify(incomplete));
      await assert.rejects(access(path.join(this.root, ".specs", "incomplete-new")), { code: "ENOENT" });
    }
    await writeCorpus(this.root, ["user-stories", "use-cases"].map((kind) => ({
      path: `.specs/single-document-feature/single-document-feature-${kind}.feature`,
      bytes: Buffer.from("Feature: Single document\n"),
    })));
    const first = await call(this, "spec_patch", {
      requestId: "safe-single-1",
      intent: "patch",
      spec: "single-document-feature",
      reason: "single missing document",
      dryRun: false,
      operations: [{ kind: "replace_document", document: "README.md", content: "# Single document\n" }],
    });
    assert.equal(first.data?.outcome, "REFUSED", JSON.stringify(first));
    assert.equal(first.data?.error?.code, "ELICITATION_REQUIRED", JSON.stringify(first));
    const retry = await call(this, "spec_patch", {
      requestId: "safe-single-2",
      intent: "patch",
      spec: "single-document-feature",
      reason: "changed single document",
      dryRun: false,
      operations: [{ kind: "replace_document", document: "README.md", content: "# Changed single document\n" }],
    });
    assert.equal(retry.data?.outcome, "APPLIED", JSON.stringify(retry));
    const featureOnly = await call(this, "spec_patch", {
      requestId: "safe-feature-only-1",
      intent: "patch",
      spec: "feature-only",
      reason: "feature boundary",
      dryRun: false,
      operations: [{ kind: "replace_document", document: "feature-only-user-stories.feature", content: "Feature: Feature only\n" }],
    });
    assert.equal(featureOnly.error?.code, "VALIDATION_FAILED", JSON.stringify(featureOnly));
    assert.equal(featureOnly.error?.causeCode, "INCOMPLETE_GHERKIN_PAIR", JSON.stringify(featureOnly));
    await assert.rejects(access(path.join(this.root, ".specs", "feature-only", "feature-only-user-stories.feature")), { code: "ENOENT" });
    const pair = await call(this, "spec_patch", {
      requestId: "safe-feature-pair",
      intent: "patch",
      spec: "feature-only",
      reason: "create the complete Gherkin pair",
      dryRun: false,
      operations: ["user-stories", "use-cases"].map((kind) => ({
        kind: "replace_document", document: `feature-only-${kind}.feature`, content: "Feature: Feature only\n",
      })),
    });
    assert.equal(pair.data?.outcome, "APPLIED", JSON.stringify(pair));
    const noncanonical = await call(this, "spec_patch", {
      requestId: "safe-noncanonical-1",
      intent: "patch",
      spec: "plugin-distribution",
      reason: "noncanonical boundary",
      dryRun: false,
      operations: [{ kind: "replace_document", document: "notes.md", content: "# Must not write\n" }],
    });
    assert.equal(noncanonical.ok, false, JSON.stringify(noncanonical));
    assert.equal(noncanonical.error?.code, "PATH_FORBIDDEN", JSON.stringify(noncanonical));
    this.result = true;
    return;
  }
  if (scenario === "elicitation-concurrent-first-applies") {
    await writeCorpus(this.root, ["user-stories", "use-cases"].map((kind) => ({
      path: `.specs/concurrent-feature/concurrent-feature-${kind}.feature`,
      bytes: Buffer.from("Feature: Concurrent feature\n"),
    })));
    const common = {
      schemaVersion: SCHEMA_VERSION,
      intent: "patch",
      spec: "concurrent-feature",
      reason: "concurrent first apply",
      dryRun: false,
      operations: [{ kind: "replace_document", document: "README.md", content: "# Concurrent feature\n" }],
    };
    const left = await preparedApply(this, { ...common, requestId: "safe-concurrent-1" });
    const right = await preparedApply(this, { ...common, requestId: "safe-concurrent-2" });
    const results = await Promise.all([rawCall(this, "spec_patch", left), rawCall(this, "spec_patch", right)]);
    const refusals = results.filter((result) => result.data?.error?.code === "ELICITATION_REQUIRED");
    assert.equal(refusals.length, 1, JSON.stringify(results));
    assert.equal(results.filter((result) => result.data?.error?.code === "CONFLICT").length, 1, JSON.stringify(results));
    const retry = await call(this, "spec_patch", { ...common, requestId: "safe-concurrent-retry" });
    assert.equal(retry.data?.outcome, "APPLIED", JSON.stringify(retry));
    const files = await readdir(path.join(this.root, "." + "specs", "concurrent-feature"));
    assert.ok(files.includes("README.md"));
    this.result = true;
    return;
  }
  if (scenario === "bdd-approval-gate") {
    const featureDoc = "plugin-distribution-user-stories.feature";
    const featurePath = path.join(this.root, ".specs", "plugin-distribution", featureDoc);
    const before = await readFile(featurePath, "utf8");
    const draft = `\n  @contract
  Rule: Preview isolates the proposed write
    @feature1 @AC-1.1 @id:SCEN-design-review-gate-proof
    Scenario: Preview displays the proposed document change
      Given a current specification document
      When the author previews a change
      Then the preview includes the proposed edit
      And the existing document keeps its original bytes
`;
    const proposal = await call(this, "spec_patch", {
      intent: "patch", spec: "plugin-distribution", reason: "store the draft example",
      dryRun: false, requestId: "safe-dr-draft", operations: [{ kind: "insert_at_eof", document: featureDoc, text: draft }],
    });
    assert.equal(proposal.data?.outcome, "APPLIED", JSON.stringify(proposal));
    const stored = await readFile(featurePath, "utf8");
    assert.equal(stored, before + draft);
    await approveFixtureSemantics(this, "plugin-distribution");
    const scenarioContent = stored.replace("@id:SCEN-design-review-gate-proof", "@id:SCEN-design-review-gate-proof @spec-ready");
    const baseArgs = {
      intent: "patch",
      spec: "plugin-distribution",
      reason: "design review gate scenario",
      dryRun: false,
      operations: [{ kind: "replace_document", document: featureDoc, content: scenarioContent }],
    };
    const preflight = classifyToolCall({ toolName: "mcp__omp_spec_kit_spec_patch", input: { ...baseArgs, requestId: "safe-bdd-preflight" } }, { root: this.root });
    assert.equal(preflight.action, "allow", JSON.stringify(preflight));
    const refused = await call(this, "spec_patch", { ...baseArgs, requestId: "safe-bdd-unapproved" });
    assert.equal(refused.error?.code, "BDD_COVERAGE_INCOMPLETE", JSON.stringify(refused));
    assert.equal(await readFile(featurePath, "utf8"), stored);
    this.result = true;
    return;
  }
  throw new Error("unknown safe-authoring scenario: " + scenario);
});

Then("the scenario passes", function () {
  assert.equal(this.result, true);
});

After({ tags: "@safe-authoring" }, async function () {
  if (this.server) await this.server.close();
  await removeTempRepo(this.root ?? null);
});
