import { serviceKernelFixture } from "./service-kernel-fixture.mjs";
import { execFile } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { startService } from "../../../src/service/index.js";
import { loadLiveFixture } from "../../e2e/lib/live-fixture.mjs";
import { seedSpecBranch } from "./spec-repo.mjs";
import { applyGuidedPatch, prepareGuidedPatch } from "../../../src/mcp/guided-client.js";

const execFileAsync = promisify(execFile);
const IDENTITY = { name: "spec-bot", email: "bot@example.invalid" };
const SECRETS_KEY = "suite-secrets-key-0123456789";

const servers = [];
const services = [];
const tempDirs = [];
const guidedRequests = new Map();

/** Close everything a scoped-service test started, in reverse order. */
export async function closeScopedServices() {
  for (const service of services.splice(0)) {
    service.sync?.stop();
    service.store?.close?.();
  }
  await Promise.all(servers.splice(0).map((server) => new Promise((resolve) => server.close(resolve))));
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true }).catch(() => {})));
}

async function tempDir(prefix) {
  const dir = await mkdtemp(path.join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

/**
 * One specs repo per project so a leak is visible in the data, not only in a
 * scope refusal. `unbound` drops that project's config binding while keeping
 * the project configured, which is exactly the "fresh setup" case.
 */
export async function setupScopedService({ projects = ["stgmt/alpha", "stgmt/beta"], tenants, unbound = [] } = {}) {
  const fixture = await loadLiveFixture();
  const base = await tempDir("spec-scope-");
  const repos = {};
  for (const project of projects) {
    const bare = path.join(base, `${project.replace("/", "-")}.git`);
    await execFileAsync("git", ["init", "--bare", "--initial-branch=main", bare]);
    const slug = project === "stgmt/alpha" ? "spec-kernel" : `spec-${project.split("/")[1]}`;
    await seedSpecBranch(bare, {
      project,
      spec: slug,
      repoUrl: pathToFileURL(bare).href,
      files: { ...await serviceKernelFixture(slug), "README.md": `# ${project}\n\nStatus: ACTIVE\nVersion: 1.0.0\n` },
    });
    repos[project] = { bare, url: pathToFileURL(bare).href, spec: slug };
  }

  const config = fixture.serviceConfigFor(repos["stgmt/alpha"].bare, { projects });
  config.bindings = projects
    .filter((project) => !unbound.includes(project))
    .map((project) => ({ project, repoUrl: repos[project].bare }));
  config.repoPolicy = { allowedHosts: ["file"] };
  const configPath = path.join(base, "projects.json");
  await writeFile(configPath, JSON.stringify(config, null, 2));

  const service = await startService({
    configPath,
    cloneDir: path.join(base, "clone"),
    storeFile: path.join(base, "registry.db"),
    port: 0,
    identity: IDENTITY,
    logger: () => {},
    env: { ...process.env, SPEC_REGISTRY_SECRETS_KEY: SECRETS_KEY },
  });
  servers.push(service.server);
  services.push(service);
  const api = `http://127.0.0.1:${service.server.address().port}`;
  await fixture.activateService({ api, projects, tenants });
  return {
    fixture,
    repos,
    service,
    configPath,
    api,
    url: `${api}/mcp`,
    tokens: {
      alice: await fixture.userToken("alice"),
      bob: await fixture.userToken("bob"),
      frank: await fixture.userToken("frank"),
    },
  };
}

export async function rpc(url, token, body, headers = {}) {
  const response = await fetch(url, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      authorization: `Bearer ${token}`,
      ...headers,
    },
    body: JSON.stringify(body),
  });
  return { status: response.status, json: await response.json().catch(() => null) };
}

export async function callTool(url, token, name, args, headers = {}) {
  const raw = async (tool, input) => {
    const { status, json } = await rpc(url, token, { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: tool, arguments: input } }, headers);
    if (!json?.result) throw new Error(`tool call failed (${status}): ${JSON.stringify(json).slice(0, 300)}`);
    return json.result;
  };
  const cacheKey = name === "spec_patch" && typeof args?.requestId === "string" ? `${token}|${args.requestId}` : null;
  let effectiveArgs = args;
  if (cacheKey !== null && guidedRequests.has(cacheKey)) {
    effectiveArgs = { ...args, ...guidedRequests.get(cacheKey) };
  }
  let result = await raw(name, effectiveArgs);
  if (name === "spec_patch" && args?.intent === "migrateSpec" && result.structuredContent?.error?.code === "SEMANTIC_REVIEW_REQUIRED") {
    // Upstream migration tests predate proposed-migration review. Let the
    // fixture owner inspect the exact proposed target, record the decisions
    // through the public reviewSemantic flow, then retry the same migration.
    try {
      const { intent: _intent, project: reviewProject, spec: reviewSpec, dryRun: _dryRun, expectedProposalHash: _hash,
        instructionReceipts: _receipts, instructionPreview: _preview, clientContext: _context, semanticDecisions: _decisions,
        semanticReviewReceipt: _receipt, ...proposedMigration } = args;
      const reviewId = `${args.requestId ?? "migration"}-review`;
      const inspect = await callTool(url, token, "spec_patch", {
        intent: "reviewSemantic", project: reviewProject, spec: reviewSpec,
        ...(args.topic ? { topic: args.topic } : {}), proposedMigration,
        requestId: reviewId, reason: "Fixture owner inspects the exact proposed migration", dryRun: true,
      }, headers);
      const inspected = inspect.structuredContent;
      if (inspected?.data?.outcome === "PREVIEW" && Array.isArray(inspected.data.candidateReview?.targets)) {
        const decisions = inspected.data.candidateReview.targets.map(({ id, sha256 }) => ({
          id, sha256, decision: "accept", reason: "Fixture owner reviewed this exact proposed migration target",
        }));
        const recorded = await callTool(url, token, "spec_patch", {
          intent: "reviewSemantic", project: reviewProject, spec: reviewSpec,
          ...(args.topic ? { topic: args.topic } : {}), proposedMigration,
          requestId: reviewId, reason: "Fixture owner inspects the exact proposed migration", decisions, dryRun: false,
        }, headers);
        const receipt = recorded.structuredContent?.data?.semanticReviewReceipt;
        if (recorded.structuredContent?.data?.outcome === "REVIEW_RECORDED" && typeof receipt === "string") {
          const semantic = { semanticDecisions: decisions, semanticReviewReceipt: receipt };
          if (cacheKey !== null) guidedRequests.set(cacheKey, { ...(guidedRequests.get(cacheKey) ?? {}), ...semantic });
          result = await callTool(url, token, name, { ...args, ...semantic }, headers);
        }
      }
    } catch (error) {
      // Application refusals arrive as envelopes; thrown errors here are
      // transport/client failures (for example a crashed server process).
      throw error;
    }
  }
  // Upstream service tests predate instruction delivery. Exercise the real
  // guided client flow (preview, receipts, apply) whenever the server asks
  // for it, instead of bypassing the instruction gate.
  if (name === "spec_patch" && result.structuredContent?.error?.code === "INSTRUCTION_REQUIRED") {
    const call = async (tool, input) => (await raw(tool, input)).structuredContent;
    const prepared = await prepareGuidedPatch(call, args);
    if (cacheKey !== null) guidedRequests.set(cacheKey, {
      clientContext: prepared.request.clientContext,
      instructionReceipts: prepared.request.instructionReceipts,
      instructionPreview: prepared.preview.instructionPreview,
    });
    if (args.dryRun === true) return { ...result, structuredContent: { ok: true, data: prepared.preview } };
    const applied = await applyGuidedPatch(call, prepared);
    return { ...result, isError: applied.ok !== true, structuredContent: applied };
  }
  return result;
}

export async function content(url, token, name, args, headers = {}) {
  const result = await callTool(url, token, name, args, headers);
  if (!result.structuredContent) throw new Error(`${name} returned no structured content: ${JSON.stringify(result).slice(0, 300)}`);
  return result.structuredContent;
}

export async function tools(url, token) {
  const { json } = await rpc(url, token, { jsonrpc: "2.0", id: 1, method: "tools/list" });
  return json.result.tools;
}

export async function restGet(api, route, token) {
  const response = await fetch(`${api}${route}`, { headers: { authorization: `Bearer ${token}` } });
  return { status: response.status, json: await response.json().catch(() => null) };
}
