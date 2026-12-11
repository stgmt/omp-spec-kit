import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { after, describe, it } from "node:test";
import { MountManager, parseProjectsConfig } from "../../../src/service/mounts.js";
import { createDispatcher } from "../../../src/service/dispatch.js";
import { scopeFromContext } from "../../../src/service/scope.js";
import { BRANCH_CONTRACTS, createBranchOps } from "../../../src/service/ops/branch.js";
import { createSpecBranchManager } from "../../../src/service/spec-branches.js";
import { publishTagName } from "../../../src/service/publish.js";
import { buildServiceStack } from "../../../src/service/index.js";
import { seedDemo } from "../../../skills/spec-stack-setup/seed-demo.mjs";
import { reviewDemo } from "../../../skills/spec-stack-setup/review-demo.mjs";
import { fileURLToPath } from "node:url";
import { once } from "node:events";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { createServiceApp } from "../../../src/service/http.js";
import { createStore } from "../../../src/service/ledger.js";
import { commitToSpecBranch } from "../../service/lib/spec-repo.mjs";
import { parseGherkinDocument } from "../../../src/kernel/parsers/gherkin.js";
import { HttpMcpClient, HttpTaskStatusWriteback } from "../../../scripts/spec-graph-sync.mjs";
import { applyGuidedPatch, prepareGuidedPatch, requireApplied } from "../../../src/mcp/guided-client.js";
import { randomUUID } from "node:crypto";

const execFileAsync = promisify(execFile);
const IDENTITY = { name: "spec-bot", email: "bot@example.invalid" };
const PROJECT = "stgmt/demo";
const OTHER = "stgmt/other";
const AUTH = {
  youtrack: { baseUrl: "http://youtrack:8080", serviceToken: "service-token-1234567890" },
  appBridge: { token: "bridge-token-1234567890" },
  roleGroups: { reader: ["spec-readers"] },
};
const tempDirs = [];
after(async () => {
  await Promise.all(tempDirs.map((dir) => rm(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 })));
});

async function tempDir(prefix) {
  const dir = await mkdtemp(path.join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

async function git(cwd, args) {
  return (await execFileAsync("git", args, { cwd })).stdout.trim();
}

async function setup() {
  const base = await tempDir("spec-branches-");
  const bare = path.join(base, "specs.git");
  await execFileAsync("git", ["init", "--bare", "--initial-branch=main", bare]);
  const config = parseProjectsConfig({ projects: [{ id: PROJECT }], auth: AUTH });
  const row = { project: PROJECT, repoUrl: bare, branch: "main", status: "active" };
  const store = {
    getBinding: (project) => (project === PROJECT ? row : null),
    getCredential: () => null,
  };
  const mounts = new MountManager({ config, cloneDir: path.join(base, "clone"), store, identity: IDENTITY, logger: () => {} });
  const manager = createSpecBranchManager({ mounts, identity: IDENTITY, logger: () => {}, store: { getLedger: () => [] }, dependents: async () => [] });
  return { base, bare, mounts, manager, config };
}

/** Two projects bound to the SAME repository: the branch namespace is shared. */
async function setupShared() {
  const base = await tempDir("spec-branches-shared-");
  const bare = path.join(base, "specs.git");
  await execFileAsync("git", ["init", "--bare", "--initial-branch=main", bare]);
  const config = parseProjectsConfig({ projects: [{ id: PROJECT }, { id: OTHER }], auth: AUTH });
  const row = { repoUrl: bare, branch: "main", status: "active" };
  const store = {
    getBinding: (project) => (project === PROJECT || project === OTHER ? { project, ...row } : null),
    getCredential: () => null,
  };
  const mounts = new MountManager({ config, cloneDir: path.join(base, "clone"), store, identity: IDENTITY, logger: () => {} });
  const manager = createSpecBranchManager({ mounts, identity: IDENTITY, logger: () => {}, store: { getLedger: () => [] }, dependents: async () => [] });
  return { base, bare, mounts, manager };
}

async function pushToWork(bare, { spec, topic, files, message = "work edit", includePair = true }) {
  const dir = await tempDir("spec-work-");
  const work = path.join(dir, "work");
  const branch = `spec-${spec}--${topic}`;
  await execFileAsync("git", ["clone", bare, work]);
  await git(work, ["checkout", "-B", branch, `origin/${branch}`]);
  await git(work, ["config", "user.email", "alice@example.invalid"]);
  await git(work, ["config", "user.name", "alice"]);
  const pair = includePair ? {
    [`.specs/${spec}/${spec}-user-stories.feature`]: "Feature: Stories\n",
    [`.specs/${spec}/${spec}-use-cases.feature`]: "Feature: Use cases\n",
  } : {};
  for (const [relative, content] of Object.entries({ ...pair, ...files })) {
    await writeFile(path.join(work, relative), content);
  }
  await git(work, ["add", "-A"]);
  await git(work, ["commit", "-m", message]);
  await git(work, ["push", "-q", "origin", `HEAD:refs/heads/${branch}`]);
}

async function markDemo(bare, manager, { project = PROJECT, spec = "demo-spec", topic = "demo" } = {}) {
  const created = await manager.run({ args: { action: "create", spec, demo: true }, project, requestId: `mk-${topic}`, login: "alice" });
  if (!created.ok && created.error?.code !== "SPEC_EXISTS") assert.fail(JSON.stringify(created.error ?? {}));
  await manager.run({ args: { action: "create", spec, topic }, project, requestId: `mk-${topic}-w`, login: "alice" });
  await pushToWork(bare, {
    spec,
    topic,
    files: { [`.specs/${spec}/README.md`]: `# ${spec}\n\n**Demo:** true\n` },
  });
  const merged = await manager.run({ args: { action: "merge", spec, topic }, project, requestId: `mk-${topic}-m`, login: "alice" });
  assert.equal(merged.ok, true, JSON.stringify(merged.error ?? {}));
}

describe("spec_branch", () => {
  it("refuses to create a work branch from a legacy canonical specification", async () => {
    const { bare, manager } = await setup();
    const spec = "legacy-block";
    assert.equal((await manager.run({ args: { action: "create", spec }, project: PROJECT, requestId: "legacy-init", login: "alice" })).ok, true);
    await commitToSpecBranch(bare, { spec, files: { "USER_STORIES.md": "# Existing stories\n" } });
    const before = await git(bare, ["rev-parse", `refs/heads/spec-${spec}`]);
    const result = await manager.run({ args: { action: "create", spec, topic: "edit" }, project: PROJECT, requestId: "legacy-work", login: "alice" });
    assert.equal(result.error?.causeCode, "LEGACY_SPEC_LAYOUT", JSON.stringify(result));
    assert.equal(await git(bare, ["rev-parse", `refs/heads/spec-${spec}`]), before);
    await assert.rejects(git(bare, ["rev-parse", "--verify", `refs/heads/spec-${spec}--edit`]));
  });

  it("refuses merging an uninitialized work branch without the complete pair", async () => {
    const { bare, manager } = await setup();
    const spec = "partial-block";
    const topic = "edit";
    assert.equal((await manager.run({ args: { action: "create", spec }, project: PROJECT, requestId: "partial-init", login: "alice" })).ok, true);
    assert.equal((await manager.run({ args: { action: "create", spec, topic }, project: PROJECT, requestId: "partial-work", login: "alice" })).ok, true);
    await pushToWork(bare, { spec, topic, includePair: false, files: { [`.specs/${spec}/README.md`]: "# Changed\n" } });
    const refs = [`refs/heads/spec-${spec}`, `refs/heads/spec-${spec}--${topic}`];
    const before = await git(bare, ["rev-parse", ...refs]);
    const result = await manager.run({ args: { action: "merge", spec, topic }, project: PROJECT, requestId: "partial-merge", login: "alice" });
    assert.equal(result.error?.code, "UNSUPPORTED_DOCUMENT", JSON.stringify(result));
    assert.equal(await git(bare, ["rev-parse", ...refs]), before);
  });

  it("seeds and reruns the shipped demo through HTTP MCP and Git", { timeout: 360_000 }, async (t) => {
    const { base, bare, mounts, config } = await setup();
    const store = await createStore({ file: path.join(base, "demo.db") });
    t.after(() => store.close());
    const stack = buildServiceStack({ mounts, config, identity: IDENTITY, store, env: {} });
    const identity = { role: "owner", scopes: [PROJECT], identity: { login: "alice" }, defaultScope: PROJECT };
    const app = createServiceApp({ mounts, ...stack, authenticate: async () => identity });
    const server = app.listen(0, "127.0.0.1");
    await once(server, "listening");
    t.after(() => new Promise((resolve) => server.close(resolve)));
    const mcp = new Client({ name: "demo-seed-test", version: "1.0.0" }, { capabilities: {} });
    await mcp.connect(new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${server.address().port}/mcp`)));
    t.after(() => mcp.close());
    const templateDir = fileURLToPath(new URL("../../../skills/spec-stack-setup/template", import.meta.url));
    const writes = [];
    const recordingMcp = { callTool: async (request) => {
      const result = await mcp.callTool(request);
      const data = result.structuredContent ?? JSON.parse(result.content[0].text);
      if (request.name === "spec_patch" && request.arguments.dryRun === false && data.data?.outcome === "APPLIED") writes.push(request.arguments);
      return result;
    } };
    const call = async (name, args) => {
      const result = await mcp.callTool({ name, arguments: { project: PROJECT, ...args } });
      return result.structuredContent ?? JSON.parse(result.content[0].text);
    };
    const prompts = [], displayed = [];
    const review = async () => reviewDemo({ mcp: recordingMcp, project: PROJECT, templateDir,
      write: (text) => displayed.push(text), ask: async (prompt) => {
        prompts.push(prompt);
        const answer = /^Type (APPROVE BDD \S+|ACCEPT \S+) (?:after|to accept)/u.exec(prompt);
        assert.ok(answer, `unexpected explicit owner prompt: ${prompt}`);
        return answer[1];
      } });
    const first = await seedDemo({ mcp: recordingMcp, templateDir, project: PROJECT, collectPendingReview: true });
    assert.ok(first.pendingReviews.filter(({ code }) => code === "BDD_REVIEW_REQUIRED").length >= 2,
      "both BDD maps wait for an explicit owner decision");
    assert.ok(first.pendingReviews.some(({ code }) => code === "WAITING_FOR_REVIEWED_DEPENDENCIES"));
    assert.equal(writes.filter(({ intent }) => ["approveBddCoverage", "reviewSemantic"].includes(intent)).length, 0,
      "seed may not manufacture either BDD or semantic owner decisions");
    const initialSpec = first.pendingReviews.find(({ code }) => code === "BDD_REVIEW_REQUIRED").spec;
    assert.doesNotMatch(await git(bare, ["show", `spec-${initialSpec}:.specs/${initialSpec}/README.md`]), /## Semantic reviews/u);
    let raced = false, racePrompts = 0, raceCode = null, raceCause = null;
    const originalRequirements = await readFile(path.join(templateDir, initialSpec, "FR.md"), "utf8");
    const racingMcp = { callTool: async (request) => {
      if (!raced && request.name === "spec_documents" && request.arguments.action === "read" && request.arguments.spec === initialSpec) {
        raced = true;
        if (!request.arguments.snapshot) throw new Error("Required document binding is absent");
        await commitToSpecBranch(bare, { spec: initialSpec,
          files: { "FR.md": `${originalRequirements}\nConcurrent owner-visible edit.\n` } });
        const reply = await recordingMcp.callTool(request);
        const body = reply.structuredContent ?? JSON.parse(reply.content[0].text);
        raceCode = body.error?.code ?? null;
        raceCause = body.error?.causeCode ?? null;
        return reply;
      }
      return recordingMcp.callTool(request);
    } };
    await assert.rejects(reviewDemo({ mcp: racingMcp, project: PROJECT, templateDir,
      write: () => {}, ask: async () => { racePrompts++; return ""; } }), /CONFLICT|snapshot|changed/iu);
    assert.equal(raced, true);
    assert.equal(raceCode, "CONFLICT", "the real hosted MCP rejects the stale read");
    assert.equal(raceCause, "SPEC_SNAPSHOT_MISMATCH");
    assert.equal(racePrompts, 0, "no decision is requested for a mixed snapshot");
    assert.equal(writes.filter(({ intent }) => ["approveBddCoverage", "reviewSemantic"].includes(intent)).length, 0);
    await commitToSpecBranch(bare, { spec: initialSpec, files: { "FR.md": originalRequirements } });
    await mounts.refreshProject(PROJECT);
    const deferred = await reviewDemo({ mcp: recordingMcp, project: PROJECT, templateDir,
      write: () => {}, ask: async () => "" });
    assert.ok(deferred.length >= 2 && deferred.every(({ status }) => status === "bdd-deferred"));
    assert.equal(writes.filter(({ intent }) => ["approveBddCoverage", "reviewSemantic"].includes(intent)).length, 0,
      "deferring the owner prompt must not issue an approval");
    await review();
    assert.ok(prompts.some((prompt) => prompt.includes("APPROVE BDD")));
    assert.ok(prompts.some((prompt) => prompt.includes("ACCEPT")));
    assert.ok(displayed.some((text) => text.includes("Proposed BDD map")));
    assert.ok(displayed.some((text) => text.includes(".feature (sha256")));
    // Create a real user's extra task after the first review. Subsequent seed
    // passes may append their own tasks but must retain this content exactly.
    assert.equal((await call("spec_claim", { spec: initialSpec })).ok, true);
    const foreign = await prepareGuidedPatch(call, { intent: "confirmTaskCreation", project: PROJECT, spec: initialSpec,
      requestId: randomUUID(), reason: "Fixture user creates an unrelated task", entity: "TASK-99",
      subject: "Keep user task", requirements: ["FR-1"], status: "todo", description: "Do not overwrite this user-authored task." });
    assert.equal(requireApplied(await applyGuidedPatch(call, foreign)).outcome, "APPLIED");
    await call("spec_release", { spec: initialSpec });
    const taskPath = `spec-${initialSpec}:.specs/${initialSpec}/TASKS.md`;
    const readTasks = async () => (await execFileAsync("git", ["show", taskPath], { cwd: bare, encoding: "buffer" })).stdout;
    const foreignPrefix = await readTasks();
    let finished = false;
    for (let attempt = 0; attempt < 10 && !finished; attempt += 1) {
      const pass = await seedDemo({ mcp: recordingMcp, templateDir, project: PROJECT, collectPendingReview: true });
      finished = pass.pendingReviews.length === 0;
      if (!finished) await review();
    }
    assert.equal(finished, true, "explicit owner reviews eventually allow the demo to finish");
    assert.ok((await readTasks()).subarray(0, foreignPrefix.length).equals(foreignPrefix), "the user's task bytes remain untouched");
    const branches = ["roadmap-demo", "spec-stack-skill", "roadmap-stack"];
    const tips = () => Promise.all(branches.map((spec) => git(bare, ["rev-parse", `spec-${spec}`])));
    const before = await tips();
    await seedDemo({ mcp: recordingMcp, templateDir, project: PROJECT });
    assert.deepEqual(await tips(), before);
    for (const spec of branches.slice(0, 2)) {
      const prefix = `.specs/${spec}/`;
      const files = (await git(bare, ["ls-tree", "-r", "--name-only", `spec-${spec}`, prefix])).split("\n");
      assert.deepEqual(files.filter((file) => file.endsWith(".feature")).sort(), [
        `${prefix}${spec}-use-cases.feature`, `${prefix}${spec}-user-stories.feature`,
      ]);
      for (const kind of ["user-stories", "use-cases"]) {
        const document = `${spec}-${kind}.feature`;
        const expected = await readFile(path.join(templateDir, spec, document), "utf8");
        const actual = await git(bare, ["show", `spec-${spec}:${prefix}${document}`]);
        const snapshot = (text) => {
          const graph = parseGherkinDocument({ path: document, specSlug: spec, text });
          assert.deepEqual(graph.diagnostics, []);
          return {
            rules: graph.rules.map(({ localId, kind: ruleKind, name, attributes }) => ({ localId, kind: ruleKind, name, attributes })),
            scenarios: graph.scenarios.map(({ localId, name, keyword, featureName, steps, tags, examples, pickles }) => ({
              localId, name, keyword, featureName, steps, tags: tags.map(({ tag }) => tag).sort(), examples, pickles,
            })),
          };
        };
        assert.deepEqual(snapshot(actual), snapshot(expected), `${document} preserves every scenario and Examples row`);
      }
      const tasks = await git(bare, ["show", `spec-${spec}:${prefix}TASKS.md`]);
      assert.match(tasks, /^## TASK-1\b/mu);
    }
    const typed = writes.flatMap(({ operations = [] }) => operations.filter(({ kind }) => ["create_user_story", "create_use_case"].includes(kind)));
    assert.equal(typed.length, 4, "each checked-in story and use case is created through variant B exactly once");
    await mcp.callTool({ name: "spec_claim", arguments: { project: PROJECT, spec: "spec-stack-skill" } });
    const writer = new HttpTaskStatusWriteback({ client: new HttpMcpClient({
      baseUrl: `http://127.0.0.1:${server.address().port}`, token: "owner-test-token", project: PROJECT,
    }) });
    const changed = await writer.setSpecTaskStatus({ specId: `${PROJECT}::spec-stack-skill:TASK-1`, status: "todo" });
    assert.equal(changed.data.outcome, "APPLIED");
    assert.match(await git(bare, ["show", "spec-spec-stack-skill:.specs/spec-stack-skill/TASKS.md"]), /## TASK-1[^]*?\*\*Status:\*\* todo/u);
    await mcp.callTool({ name: "spec_release", arguments: { project: PROJECT, spec: "spec-stack-skill" } });
  });
  it("refuses to overwrite an existing contract during demo seed over HTTP MCP", async (t) => {
    const { base, bare, mounts, manager, config } = await setup();
    const spec = "roadmap-demo";
    assert.equal((await manager.run({ args: { action: "create", spec, demo: true }, project: PROJECT, requestId: "existing-contract", login: "alice" })).ok, true);
    const contract = [
      "# Existing user comment",
      "@existing-feature",
      "Feature: Existing user content",
      "  Background:",
      "    Given the original context",
      "",
      "  @contract",
      "  Rule: Preserve the existing system contract",
      "    @feature1 @id:SCEN-existing",
      "    Scenario: Existing behavior is retained",
      "      Given an existing specification",
      "      When the user opens its board",
      "      Then the existing behavior remains visible",
      "",
    ].join("\r\n");
    const document = `${spec}-user-stories.feature`;
    assert.deepEqual(parseGherkinDocument({ path: document, specSlug: spec, text: contract }).diagnostics, []);
    const writer = path.join(base, "contract-writer");
    await execFileAsync("git", ["clone", "--branch", `spec-${spec}`, bare, writer]);
    await git(writer, ["config", "user.email", "fixture@example.invalid"]);
    await git(writer, ["config", "user.name", "fixture"]);
    await git(writer, ["config", "core.autocrlf", "false"]);
    for (const [name, content] of Object.entries({
      [document]: contract,
      [`${spec}-use-cases.feature`]: `Feature: ${spec}\n`,
      "FR.md": await readFile(fileURLToPath(new URL("../../../skills/spec-stack-setup/template/roadmap-demo/FR.md", import.meta.url)), "utf8"),
    })) await writeFile(path.join(writer, ".specs", spec, name), content);
    await git(writer, ["add", "."]);
    await git(writer, ["commit", "-m", "seed existing contract"]);
    await git(writer, ["push", "origin", `HEAD:refs/heads/spec-${spec}`]);
    await mounts.refreshProject(PROJECT);
    const templateDir = path.join(base, "templates");
    await mkdir(templateDir);
    await cp(fileURLToPath(new URL("../../../skills/spec-stack-setup/template/roadmap-demo", import.meta.url)), path.join(templateDir, spec), { recursive: true });
    const store = await createStore({ file: path.join(base, "contract.db") });
    t.after(() => store.close());
    const stack = buildServiceStack({ mounts, config, identity: IDENTITY, store, env: {} });
    const identity = { role: "owner", scopes: [PROJECT], identity: { login: "alice" }, defaultScope: PROJECT };
    const app = createServiceApp({ mounts, ...stack, authenticate: async () => identity });
    const server = app.listen(0, "127.0.0.1");
    await once(server, "listening");
    t.after(() => new Promise((resolve) => server.close(resolve)));
    const mcp = new Client({ name: "demo-contract-test", version: "1.0.0" }, { capabilities: {} });
    await mcp.connect(new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${server.address().port}/mcp`)));
    t.after(() => mcp.close());
    const ref = `spec-${spec}`;
    const head = await git(bare, ["rev-parse", ref]);
    const readRemote = async () => (await execFileAsync("git", ["show", `${ref}:.specs/${spec}/${document}`], { cwd: bare, encoding: "buffer" })).stdout;
    const before = await readRemote();
    assert.deepEqual(before, Buffer.from(contract));
    await assert.rejects(seedDemo({ mcp, project: PROJECT, templateDir }), /contains existing content/u);
    assert.deepEqual(await readRemote(), before, "contract, scenario, comment, tags, background and CRLF are unchanged byte for byte");
    assert.equal(await git(bare, ["rev-parse", ref]), head, "the refused seed did not create a commit");

    // A separate existing author edit in any template Markdown also refuses
    // before the feature scaffold or another document is changed.
    const authoredFr = "# Functional Requirements\r\n\r\n## FR-77: User requirement\r\n\r\nKeep this authored text.\r\n";
    await writeFile(path.join(writer, ".specs", spec, document), `Feature: ${spec}\n`);
    await writeFile(path.join(writer, ".specs", spec, "FR.md"), authoredFr);
    await git(writer, ["add", "."]);
    await git(writer, ["commit", "-m", "preserve authored requirement"]);
    await git(writer, ["push", "origin", `HEAD:refs/heads/${ref}`]);
    await mounts.refreshProject(PROJECT);
    const userHead = await git(bare, ["rev-parse", ref]);
    const userTree = await git(bare, ["ls-tree", "-r", ref]);
    const readFr = async () => (await execFileAsync("git", ["show", `${ref}:.specs/${spec}/FR.md`], { cwd: bare, encoding: "buffer" })).stdout;
    const userBytes = await readFr();
    assert.deepEqual(userBytes, Buffer.from(authoredFr));
    await assert.rejects(seedDemo({ mcp, project: PROJECT, templateDir }), /Demo document roadmap-demo\/FR\.md contains existing content/u);
    assert.deepEqual(await readFr(), userBytes);
    assert.equal(await git(bare, ["ls-tree", "-r", ref]), userTree, "every remote document blob is unchanged");
    assert.equal(await git(bare, ["rev-parse", ref]), userHead, "no partial seed commit is made");
  });

  it("refuses a topic that introduces any legacy specification file and preserves both refs", async () => {
    const { bare, manager } = await setup();
    const spec = "cutover-merge";
    const topic = "legacy";
    const run = (action, extra = {}) => manager.run({
      args: { action, spec, ...extra }, project: PROJECT, requestId: `legacy-${action}`, login: "alice", role: "writer",
    });
    assert.equal((await run("create")).ok, true);
    assert.equal((await run("create", { topic })).ok, true);
    const canonical = `spec-${spec}`;
    const work = `${canonical}--${topic}`;
    const previous = await git(bare, ["rev-parse", canonical]);
    const files = ["USER_STORIES.md", "USE_CASES.md", `${spec}.feature`].map((file) => `.specs/${spec}/${file}`);
    await pushToWork(bare, { spec, topic, files: Object.fromEntries(files.map((file) => [file, "legacy\n"])) });
    const pushed = await git(bare, ["rev-parse", work]);
    const refused = await run("merge", { topic });
    assert.equal(refused.error?.code, "UNSUPPORTED_DOCUMENT");
    assert.deepEqual(refused.error.findings.map(({ path }) => path).sort(), files.sort());
    assert.equal(await git(bare, ["rev-parse", canonical]), previous);
    assert.equal(await git(bare, ["rev-parse", work]), pushed);
  });

  it("creates an orphan canonical branch with valid metadata and a work branch", async () => {
    const { bare, mounts, manager } = await setup();
    const created = await manager.run({ args: { action: "create", spec: "demo-spec" }, project: PROJECT, requestId: "b1", login: "alice" });
    assert.equal(created.ok, true, JSON.stringify(created.error ?? {}));
    assert.equal(created.data.branch, "spec-demo-spec");

    const metadata = JSON.parse(await git(bare, ["show", "spec-demo-spec:.spec-kit.json"]));
    assert.equal(metadata.project, PROJECT);
    assert.equal(metadata.spec, "demo-spec");
    assert.equal(metadata.branch, "spec-demo-spec");
    assert.equal(await git(bare, ["rev-list", "--max-parents=0", "--count", "spec-demo-spec"]), "1", "root commit, no code history");

    const work = await manager.run({ args: { action: "create", spec: "demo-spec", topic: "rewrite" }, project: PROJECT, requestId: "b2", login: "alice" });
    assert.equal(work.ok, true, JSON.stringify(work.error ?? {}));
    assert.equal(work.data.branch, "spec-demo-spec--rewrite");
    const listed = await mounts.listBranches(PROJECT);
    assert.deepEqual(listed.branches.map((entry) => entry.branch).sort(), ["spec-demo-spec", "spec-demo-spec--rewrite"]);
  });

  it("merges a work branch into its spec and deletes the work branch", async () => {
    const { bare, mounts, manager } = await setup();
    await manager.run({ args: { action: "create", spec: "demo-spec" }, project: PROJECT, requestId: "b1", login: "alice" });
    await manager.run({ args: { action: "create", spec: "demo-spec", topic: "rewrite" }, project: PROJECT, requestId: "b2", login: "alice" });
    await pushToWork(bare, {
      spec: "demo-spec",
      topic: "rewrite",
      files: { ".specs/demo-spec/README.md": "# demo-spec\n\nStatus: DRAFT\nVersion: 1.0.0\n" },
    });

    const merged = await manager.run({ args: { action: "merge", spec: "demo-spec", topic: "rewrite" }, project: PROJECT, requestId: "b3", login: "alice" });
    assert.equal(merged.ok, true, JSON.stringify(merged.error ?? {}));
    assert.match(merged.data.commit, /^[0-9a-f]{40}$/u);
    assert.match(await git(bare, ["show", "spec-demo-spec:.specs/demo-spec/README.md"]), /Version: 1\.0\.0/u);
    assert.match(await git(bare, ["log", "--format=%s", "-2", "spec-demo-spec"]), /merge spec-demo-spec--rewrite/u);
    const listed = await mounts.listBranches(PROJECT);
    assert.deepEqual(listed.branches.map((entry) => entry.branch), ["spec-demo-spec"], "merged work branch is gone");
  });

  it("refuses a work merge that changes the protected BDD coverage section before updating either ref", async () => {
    const { bare, manager } = await setup();
    const spec = "demo-spec";
    const topic = "coverage-edit";
    await manager.run({ args: { action: "create", spec }, project: PROJECT, requestId: "cov1", login: "alice" });
    await manager.run({ args: { action: "create", spec, topic }, project: PROJECT, requestId: "cov2", login: "alice" });
    await pushToWork(bare, { spec, topic, files: {
      [`.specs/${spec}/ACCEPTANCE_CRITERIA.md`]: "# Criteria\n\n## BDD coverage\n\n```json\n{}\n```\n",
    } });
    const refs = [`refs/heads/spec-${spec}`, `refs/heads/spec-${spec}--${topic}`];
    const before = await git(bare, ["rev-parse", ...refs]);
    const merge = await manager.run({
      args: { action: "merge", spec, topic }, project: PROJECT, requestId: "cov3", login: "alice", role: "writer",
    });
    assert.equal(merge.error?.code, "BDD_COVERAGE_PROTECTED", JSON.stringify(merge));
    assert.equal(await git(bare, ["rev-parse", ...refs]), before);
  });

  for (const [label, files, expected, diagnostic] of [
    ["an uncovered task", {
      "FR.md": "# Requirements\n\n## FR-1: First\n\nA first requirement.\n",
      "TASKS.md": "# Tasks\n\n## TASK-1: First\n\n**Requirements:** FR-1\n",
    }, "BDD_COVERAGE_INCOMPLETE", null],
    ["a duplicate task", {
      "FR.md": "# Requirements\n\n## FR-1: First\n\nA first requirement.\n\n## FR-2: Second\n\nA second requirement.\n",
      "TASKS.md": "# Tasks\n\n## TASK-1: First\n\n**Requirements:** FR-1\n\n## TASK-1: Second\n\n**Requirements:** FR-2\n",
    }, "VALIDATION_FAILED", "DUPLICATE_DEFINITION"],
    ["an unresolved story reference", {
      "merge-check-user-stories.feature": "Feature: Stories\n  @story:US-1\n  Rule: Example\n    Actor: Author\n    Goal: Make a request\n    Benefit: Get a result\n    Covers: FR-99\n    @id:SCEN-request\n    Scenario: Request\n      Given a request\n      When it is submitted\n      Then a result is returned\n",
      "merge-check-use-cases.feature": "Feature: Use cases\n",
    }, "VALIDATION_FAILED", "BROKEN_REFERENCE"],
  ]) {
    it(`rejects ${label} without changing either Git ref`, async () => {
      const { bare, manager } = await setup();
      const spec = "merge-check";
      const topic = "work";
      const run = (args) => manager.run({ args: { spec, ...args }, project: PROJECT, requestId: label, login: "alice", role: "writer" });
      assert.equal((await run({ action: "create" })).ok, true);
      assert.equal((await run({ action: "create", topic })).ok, true);
      const paths = Object.fromEntries(Object.entries(files).map(([name, content]) => [`.specs/${spec}/${name}`, content]));
      await pushToWork(bare, { spec, topic, files: paths });
      const refs = [`refs/heads/spec-${spec}`, `refs/heads/spec-${spec}--${topic}`];
      const before = await git(bare, ["rev-parse", ...refs]);
      const result = await run({ action: "merge", topic });
      assert.equal(result.error?.code, expected, JSON.stringify(result));
      if (diagnostic) assert.ok(result.error.findings?.some(({ code }) => code === diagnostic), JSON.stringify(result));
      assert.equal(await git(bare, ["rev-parse", ...refs]), before);
    });
  }

  it("deletes only a spec explicitly marked Demo: true", async () => {
    const { bare, manager } = await setup();
    await manager.run({ args: { action: "create", spec: "demo-spec" }, project: PROJECT, requestId: "b1", login: "alice" });
    await manager.run({ args: { action: "create", spec: "demo-spec", topic: "demo" }, project: PROJECT, requestId: "b2", login: "alice" });
    await pushToWork(bare, {
      spec: "demo-spec",
      topic: "demo",
      files: { ".specs/demo-spec/README.md": "# demo-spec\n\n**Demo:** true\n" },
    });
    const merged = await manager.run({ args: { action: "merge", spec: "demo-spec", topic: "demo" }, project: PROJECT, requestId: "b3", login: "alice" });
    assert.equal(merged.ok, true, JSON.stringify(merged.error ?? {}));

    await manager.run({ args: { action: "create", spec: "real-spec" }, project: PROJECT, requestId: "b4", login: "alice" });
    const refused = await manager.run({ args: { action: "deleteSpec", spec: "real-spec" }, project: PROJECT, requestId: "b5", login: "alice", role: "owner" });
    assert.equal(refused.ok, false);
    assert.equal(refused.error.code, "DELETE_FORBIDDEN");

    const removed = await manager.run({ args: { action: "deleteSpec", spec: "demo-spec" }, project: PROJECT, requestId: "b6", login: "alice", role: "owner" });
    assert.equal(removed.ok, true, JSON.stringify(removed.error ?? {}));
    assert.equal(await git(bare, ["ls-remote", "--heads", bare, "refs/heads/spec-demo-spec"]), "");
  });

  it("refuses to mutate another project's branch in a shared repository", async () => {
    const { bare, manager } = await setupShared();
    await manager.run({ args: { action: "create", spec: "shared-a" }, project: PROJECT, requestId: "x1", login: "alice" });
    await manager.run({ args: { action: "create", spec: "shared-b" }, project: OTHER, requestId: "x2", login: "alice" });

    const created = await manager.run({ args: { action: "create", spec: "shared-b", topic: "x" }, project: PROJECT, requestId: "x3", login: "alice" });
    assert.equal(created.ok, false);
    assert.equal(created.error.code, "SPEC_BINDING_INVALID");

    await manager.run({ args: { action: "create", spec: "shared-b", topic: "keep" }, project: OTHER, requestId: "x4", login: "alice" });
    const deletedWork = await manager.run({ args: { action: "delete", spec: "shared-b", topic: "keep" }, project: PROJECT, requestId: "x5", login: "alice", force: true, role: "owner" });
    assert.equal(deletedWork.ok, false);
    assert.equal(deletedWork.error.code, "SPEC_BINDING_INVALID");

    await markDemo(bare, manager, { project: OTHER, spec: "shared-b", topic: "demo" });
    const deletedSpec = await manager.run({ args: { action: "deleteSpec", spec: "shared-b" }, project: PROJECT, requestId: "x6", login: "alice", role: "owner" });
    assert.equal(deletedSpec.ok, false);
    assert.equal(deletedSpec.error.code, "SPEC_BINDING_INVALID");
  });

  it("allows a writer to delete a metadata-marked demo spec", async () => {
    const { bare, manager } = await setup();
    await markDemo(bare, manager);
    const deleted = await manager.run({ args: { action: "deleteSpec", spec: "demo-spec" }, project: PROJECT, requestId: "w1", login: "alice", role: "writer" });
    assert.equal(deleted.ok, true, JSON.stringify(deleted.error ?? {}));
    assert.equal(await git(bare, ["ls-remote", "--heads", bare, "refs/heads/spec-demo-spec"]), "");
  });

  it("blocks demo deletion for unmerged work and published versions", async () => {
    const { bare, manager } = await setup();
    await markDemo(bare, manager);

    await manager.run({ args: { action: "create", spec: "demo-spec", topic: "pending" }, project: PROJECT, requestId: "d2", login: "alice" });
    const workBlocked = await manager.run({ args: { action: "deleteSpec", spec: "demo-spec" }, project: PROJECT, requestId: "d3", login: "alice", role: "owner" });
    assert.equal(workBlocked.ok, false);
    assert.equal(workBlocked.error.code, "SPEC_HAS_WORK_BRANCHES");

    await manager.run({ args: { action: "delete", spec: "demo-spec", topic: "pending" }, project: PROJECT, requestId: "d4", login: "alice", force: true, role: "owner" });
    await execFileAsync("git", ["--git-dir", bare, "tag", publishTagName(PROJECT, "demo-spec", "1.0.0"), "spec-demo-spec"]);
    const tagBlocked = await manager.run({ args: { action: "deleteSpec", spec: "demo-spec" }, project: PROJECT, requestId: "d5", login: "alice", role: "owner" });
    assert.equal(tagBlocked.ok, false);
    assert.equal(tagBlocked.error.code, "SPEC_HAS_PUBLISHED_VERSIONS");
  });

  it("lets an owner delete a demo despite another user's claim", async () => {
    const { bare, mounts, manager } = await setup();
    await markDemo(bare, manager);
    const claimed = createSpecBranchManager({
      mounts,
      claims: { get: () => ({ holder: "bob", expiresAt: "2099-01-01T00:00:00.000Z" }) },
      identity: IDENTITY,
      logger: () => {},
      store: { getLedger: () => [] },
      dependents: async () => [],
    });
    const deleted = await claimed.run({ args: { action: "deleteSpec", spec: "demo-spec" }, project: PROJECT, requestId: "c1", login: "alice", role: "owner" });
    assert.equal(deleted.ok, true, JSON.stringify(deleted.error ?? {}));
  });

  it("refuses unresolved dependents unless an owner forces", async () => {
    const { bare, mounts, manager } = await setup();
    await markDemo(bare, manager);
    const dependentManager = createSpecBranchManager({
      mounts,
      identity: IDENTITY,
      logger: () => {},
      store: { getLedger: () => [] },
      dependents: async () => ["other-spec:FR-1"],
    });
    const blocked = await dependentManager.run({ args: { action: "deleteSpec", spec: "demo-spec" }, project: PROJECT, requestId: "p1", login: "alice", role: "writer" });
    assert.equal(blocked.ok, false);
    assert.equal(blocked.error.code, "SPEC_HAS_DEPENDENTS");
    assert.deepEqual(blocked.error.references, ["other-spec:FR-1"]);
    const forced = await dependentManager.run({ args: { action: "deleteSpec", spec: "demo-spec" }, project: PROJECT, requestId: "p2", login: "alice", role: "owner", force: true });
    assert.equal(forced.ok, true, JSON.stringify(forced.error ?? {}));
  });

  it("awaits the projection sync before reporting deletion success", async () => {
    const { bare, mounts, manager } = await setup();
    await markDemo(bare, manager);
    let calls = 0;
    const projecting = createSpecBranchManager({
      mounts,
      identity: IDENTITY,
      logger: () => {},
      store: { getLedger: () => [] },
      dependents: async () => [],
      projection: { async syncOnce() { calls += 1; } },
    });
    const deleted = await projecting.run({ args: { action: "deleteSpec", spec: "demo-spec" }, project: PROJECT, requestId: "s1", login: "alice", role: "writer" });
    assert.equal(deleted.ok, true, JSON.stringify(deleted.error ?? {}));
    assert.equal(calls, 1);
  });

  it("does not let a writer delete a legacy README-only demo", async () => {
    const { bare, manager } = await setup();
    await manager.run({ args: { action: "create", spec: "demo-spec" }, project: PROJECT, requestId: "lw1", login: "alice" });
    await manager.run({ args: { action: "create", spec: "demo-spec", topic: "legacy" }, project: PROJECT, requestId: "lw2", login: "alice" });
    await pushToWork(bare, {
      spec: "demo-spec",
      topic: "legacy",
      files: { ".specs/demo-spec/README.md": "# demo-spec\n\n**Demo:** true\n" },
    });
    await manager.run({ args: { action: "merge", spec: "demo-spec", topic: "legacy" }, project: PROJECT, requestId: "lw3", login: "alice" });
    const denied = await manager.run({ args: { action: "deleteSpec", spec: "demo-spec" }, project: PROJECT, requestId: "lw4", login: "alice", role: "writer" });
    assert.equal(denied.ok, false);
    assert.equal(denied.error.code, "DELETE_FORBIDDEN");
    const owner = await manager.run({ args: { action: "deleteSpec", spec: "demo-spec" }, project: PROJECT, requestId: "lw5", login: "alice", role: "owner" });
    assert.equal(owner.ok, true, JSON.stringify(owner.error ?? {}));
  });

  it("refuses to delete while local worktree commits are unpushed", async () => {
    const { bare, mounts, manager } = await setup();
    await markDemo(bare, manager);
    const worktree = await mounts.worktreeFor(PROJECT, "demo-spec");
    await writeFile(path.join(worktree.cwd, ".specs", "demo-spec", "NOTES.md"), "# local note\n");
    await git(worktree.cwd, ["add", "-A"]);
    await git(worktree.cwd, ["-c", "user.name=alice", "-c", "user.email=alice@example.invalid", "commit", "-m", "local unpushed note"]);
    const denied = await manager.run({ args: { action: "deleteSpec", spec: "demo-spec" }, project: PROJECT, requestId: "l2", login: "alice", role: "owner" });
    assert.equal(denied.ok, false);
    assert.equal(denied.error.code, "SPEC_WORKTREE_AHEAD");
  });

  it("refuses to delete a canonical spec that is not marked Demo on the remote", async () => {
    const { manager } = await setup();
    await manager.run({ args: { action: "create", spec: "demo-spec" }, project: PROJECT, requestId: "m1", login: "alice" });
    const denied = await manager.run({ args: { action: "deleteSpec", spec: "demo-spec" }, project: PROJECT, requestId: "m2", login: "alice", role: "owner" });
    assert.equal(denied.ok, false);
    assert.equal(denied.error.code, "DELETE_FORBIDDEN");
  });

  it("fails closed when the published-version lookup fails", async () => {
    const { bare, mounts, manager } = await setup();
    await markDemo(bare, manager);
    const original = mounts.ensureRepo.bind(mounts);
    mounts.ensureRepo = async (project, options) => {
      const mount = await original(project, options);
      const git = Object.assign(Object.create(Object.getPrototypeOf(mount.git)), mount.git);
      git.lsRemote = async () => { throw new Error("simulated ls-remote outage"); };
      mount.git = git;
      return mount;
    };
    const denied = await manager.run({ args: { action: "deleteSpec", spec: "demo-spec" }, project: PROJECT, requestId: "t1", login: "alice", role: "owner" });
    assert.equal(denied.ok, false);
    assert.equal(denied.error.code, "REPO_UNREACHABLE");
    assert.equal(denied.error.retryable, true);
    assert.equal(await git(bare, ["ls-remote", "--heads", bare, "refs/heads/spec-demo-spec"]).then((out) => out.length > 0), true);
  });

  it("refuses demo deletion when only a ledger version remains", async () => {
    const { bare, mounts } = await setup();
    const ledgerManager = createSpecBranchManager({
      mounts,
      identity: IDENTITY,
      logger: () => {},
      store: { getLedger: (key) => (key === `${PROJECT}/demo-spec` ? [{ version: "1.0.0" }] : []) },
      dependents: async () => [],
    });
    await markDemo(bare, ledgerManager);
    const denied = await ledgerManager.run({ args: { action: "deleteSpec", spec: "demo-spec" }, project: PROJECT, requestId: "g1", login: "alice", role: "owner" });
    assert.equal(denied.ok, false);
    assert.equal(denied.error.code, "SPEC_HAS_PUBLISHED_VERSIONS");
  });

  it("honors an active claim before merging another user's spec", async () => {
    const { mounts, manager } = await setup();
    await manager.run({ args: { action: "create", spec: "demo-spec" }, project: PROJECT, requestId: "b1", login: "alice" });
    const claimed = createSpecBranchManager({
      mounts,
      claims: { get: (project, spec) => (project === PROJECT && spec === "demo-spec" ? { holder: "bob", expiresAt: "2099-01-01T00:00:00.000Z" } : null) },
      identity: IDENTITY,
    });
    const result = await claimed.run({ args: { action: "merge", spec: "demo-spec", topic: "topic" }, project: PROJECT, requestId: "b2", login: "alice" });
    assert.equal(result.ok, false);
    assert.equal(result.error.code, "CLAIM_HELD");
    assert.equal(result.error.holder, "bob");
  });

  it("refuses an invalid spec slug with a typed error", async () => {
    const { manager } = await setup();
    const result = await manager.run({ args: { action: "create", spec: "Not A Slug" }, project: PROJECT, requestId: "b1", login: "alice" });
    assert.equal(result.ok, false);
    assert.equal(result.error.code, "INVALID_REQUEST");
  });

  it("refuses a merge that carries code and protects the canonical branch", async () => {
    const { bare, manager } = await setup();
    await manager.run({ args: { action: "create", spec: "demo-spec" }, project: PROJECT, requestId: "b1", login: "alice" });
    await manager.run({ args: { action: "create", spec: "demo-spec", topic: "code" }, project: PROJECT, requestId: "b2", login: "alice" });
    await pushToWork(bare, { spec: "demo-spec", topic: "code", files: { "CODE.md": "# code\n" } });

    const merged = await manager.run({ args: { action: "merge", spec: "demo-spec", topic: "code" }, project: PROJECT, requestId: "b3", login: "alice" });
    assert.equal(merged.ok, false);
    assert.equal(merged.error.code, "PATH_FORBIDDEN");

    const deleted = await manager.run({ args: { action: "delete", spec: "demo-spec" }, project: PROJECT, requestId: "b4", login: "alice" });
    assert.equal(deleted.ok, false);
    assert.equal(deleted.error.code, "BRANCH_PROTECTED");

    const unmerged = await manager.run({ args: { action: "delete", spec: "demo-spec", topic: "code" }, project: PROJECT, requestId: "b5", login: "alice" });
    assert.equal(unmerged.ok, false);
    assert.equal(unmerged.error.code, "BRANCH_NOT_MERGED");

    const removedWork = await manager.run({ args: { action: "delete", spec: "demo-spec", topic: "code" }, project: PROJECT, requestId: "b6", login: "alice", force: true, role: "owner" });
    assert.equal(removedWork.ok, true, JSON.stringify(removedWork.error ?? {}));
    assert.equal(await git(bare, ["ls-remote", "--heads", bare, "refs/heads/spec-demo-spec--code"]), "");
  });
});

describe("spec_branch dispatch", () => {
  it("passes the transport-level force flag to the branch manager", async () => {
    let seen = null;
    const dispatcher = createDispatcher({
      mounts: { requireConfigured: () => {}, requireRepoReady: () => {} },
      serviceOps: {
        specBranch: createBranchOps({
          branches: {
            async run(payload) {
              seen = payload;
              return { ok: true };
            },
          },
        }).specBranch,
      },
      serviceContracts: BRANCH_CONTRACTS,
    });
    const ctx = { role: "owner", scopes: [PROJECT], identity: { login: "alice" }, defaultScope: null };
    await dispatcher.callTool({
      tool: "spec_branch",
      args: { schemaVersion: "spec-kernel@2", project: PROJECT, action: "delete", spec: "demo-spec", topic: "topic", force: true },
      ctx: { ...ctx, scope: scopeFromContext(ctx) },
    });
    assert.equal(seen?.force, true, "force must survive the dispatcher's transport-field split");
    assert.equal(seen?.args?.force, undefined, "force is a transport field, not a closed op argument");
    assert.equal(seen?.role, "owner");
  });
});
