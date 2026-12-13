#!/usr/bin/env node
/**
 * Whole-corpus projection: one MCP board read -> YouTrack project SPEC.
 *
 * The script is only an infrastructure composition root. Domain mapping and
 * sync decisions live in src/adapters/youtrack-projection.js. The source graph
 * is read through MCP; this process never imports or rebuilds the kernel graph.
 */
import { LEGACY_INVERSE_LINK_TYPES, LINK_TYPE_LABELS, provisionLinkTypes } from "../src/adapters/youtrack-links.js";
import { provisionProjectSchema } from "../src/adapters/youtrack-schema.js";
import path from "node:path";
import { fileURLToPath } from "node:url";
import http from "node:http";
import { lstat, mkdir, open, readFile, rename, rm } from "node:fs/promises";
import { constants as fsConstants, existsSync } from "node:fs";
import { homedir } from "node:os";
import { spawn } from "node:child_process";
import { createHmac } from "node:crypto";
import { createInterface } from "node:readline";
import {
  BUTTON_TRANSITIONS,
  STATUS_MAP,
  SYNC_STATE_SPEC_ID,
  YouTrackProjectionService,
  buildProjectionPlan,
  desiredDescription,
  desiredSummary,
  fieldValue,
  linkEquivalenceKey,
  specStatusForTrackerState,
  stableJson,
  validateWritebackEvent,
  digest,
  cardKey,
  cardKeyProject,
} from "../src/adapters/youtrack-projection.js";
import {
  YouTrackClient,
  YouTrackProjectionStore,
  YouTrackSyncStateStore,
  issueIdOrder,
  parseMarker,
} from "../src/adapters/youtrack-store.js";
import { resolveMarkerSecret } from "../src/adapters/marker-secret.js";
import { StatusSweepService, planCardWriteback } from "../src/adapters/youtrack-status-sweep.js";
import { applyGuidedPatch, prepareGuidedPatch, requireApplied, requireMcpData } from "../src/mcp/guided-client.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const PROJECT_SHORT_NAME = "SPEC";

/**
 * Resolve the MCP server entry: prefer the installed OMP plugin's dist server,
 * so a fresh sync process exercises the shipped artifact; fall back to the
 * repo source checkout for development.
 */
function resolveMcpServer() {
  const candidates = [
    path.join(homedir(), ".omp", "plugins", "node_modules", "omp-spec-kit", "dist", "mcp", "server.js"),
    path.join(ROOT, "src", "mcp", "server.js"),
  ];
  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate;
  }
  return candidates[1];
}

const MCP_CALL_TIMEOUT_MS = configuredPositiveInt(process.env.SPEC_SYNC_MCP_TIMEOUT_MS, 60_000);
const YOUTRACK_CALL_TIMEOUT_MS = configuredPositiveInt(process.env.SPEC_SYNC_YT_TIMEOUT_MS, 60_000);
const MCP_CLOSE_GRACE_MS = 5_000;

function configuredPositiveInt(value, fallback) {
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback;
}

// The spawned MCP server only needs a launcher environment plus the
// OMP_SPEC_KIT_* contract: forwarding the whole parent environment would hand
// the tracker admin token and the writeback token to whatever code runs
// inside the installed plugin's dist on every call.
const MCP_CHILD_ENV_KEYS = [
  "PATH", "Path", "HOME", "USERPROFILE", "APPDATA", "LOCALAPPDATA",
  "TEMP", "TMP", "TMPDIR", "SystemRoot", "SYSTEMROOT", "SystemDrive",
  "WINDIR", "LANG", "LC_ALL", "NODE_PATH",
];

function mcpChildEnv(root) {
  const env = {};
  for (const key of MCP_CHILD_ENV_KEYS) {
    if (typeof process.env[key] === "string") env[key] = process.env[key];
  }
  for (const [key, value] of Object.entries(process.env)) {
    if (key.startsWith("OMP_SPEC_KIT_") && typeof value === "string") env[key] = value;
  }
  env.OMP_SPEC_KIT_ROOT = root;
  return env;
}

class McpStdioClient {
  #root;
  #server;
  #node;

  constructor({ root = ROOT, server = resolveMcpServer(), node = process.execPath, timeoutMs = MCP_CALL_TIMEOUT_MS } = {}) {
    this.#root = root;
    this.#server = server;
    this.#node = node;
    this.#timeoutMs = timeoutMs;
  }

  #timeoutMs;

  async callTool(name, args = {}) {
    return requireMcpData(await this.withSession((call) => call(name, args)));
  }

  async withSession(action) {
    const child = spawn(this.#node, [this.#server], {
      cwd: this.#root,
      env: mcpChildEnv(this.#root),
      stdio: ["pipe", "pipe", "ignore"],
    });
    const pending = new Map();
    let nextId = 1;
    let closed = false;
    const rejectAll = (error) => {
      for (const waiter of pending.values()) waiter.reject(error);
      pending.clear();
    };
    const closeError = new Error("MCP client closed before a response");
    child.on("error", (error) => {
      closed = true;
      rejectAll(error);
    });
    child.stdin.on("error", () => {});
    const input = createInterface({ input: child.stdout });
    input.on("line", (line) => {
      let message;
      try {
        message = JSON.parse(line);
      } catch {
        return;
      }
      const waiter = pending.get(message.id);
      if (!waiter) return;
      pending.delete(message.id);
      if (message.error) waiter.reject(new Error(message.error.message ?? "MCP request failed"));
      else waiter.resolve(message.result);
    });
    child.once("close", () => {
      closed = true;
      rejectAll(closeError);
    });
    const request = (method, params) => new Promise((resolve, reject) => {
      if (closed) {
        reject(closeError);
        return;
      }
      const id = nextId++;
      const timer = setTimeout(() => {
        pending.delete(id);
        child.kill();
        reject(new Error("MCP request timed out after " + this.#timeoutMs + "ms"));
      }, this.#timeoutMs);
      pending.set(id, {
        resolve: (value) => { clearTimeout(timer); resolve(value); },
        reject: (error) => { clearTimeout(timer); reject(error); },
      });
      try {
        child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
      } catch (error) {
        pending.delete(id);
        clearTimeout(timer);
        reject(error);
      }
    });
    try {
      await request("initialize", {
        protocolVersion: "2025-03-26",
        capabilities: {},
        clientInfo: { name: "spec-graph-sync", version: "1" },
      });
      return await action(async (name, args = {}) => {
        const result = await request("tools/call", { name, arguments: args });
        return result?.structuredContent ?? JSON.parse(result?.content?.[0]?.text ?? "null");
      });
    } finally {
      try {
        child.stdin.end();
      } catch {}
      if (!closed) {
        const killer = setTimeout(() => child.kill(), MCP_CLOSE_GRACE_MS);
        await new Promise((resolve) => child.once("close", resolve));
        clearTimeout(killer);
      }
    }
  }
}

export class McpBoardReader {
  #client;

  constructor(options = {}) {
    this.#client = new McpStdioClient(options);
  }

  readBoard({ specSlugs = [] } = {}) {
    return this.#client.callTool("spec_graph", { view: "board", specSlugs });
  }
}

export class McpTaskStatusWriteback {
  #client;

  constructor(options = {}) {
    this.#client = new McpStdioClient(options);
  }

  setSpecTaskStatus({ specId, status }) {
    const keyProject = cardKeyProject(specId);
    const bare = keyProject === null ? specId : specId.slice(keyProject.length + 2);
    const separator = typeof bare === "string" ? bare.indexOf(":") : -1;
    if (separator <= 0 || separator === bare.length - 1) throw new TypeError("specId must be project::specSlug:localId");
    if (!Object.prototype.hasOwnProperty.call(STATUS_MAP, status)) throw new TypeError("status must be planned, todo, or done");
    const input = {
      requestId: "youtrack-writeback-" + Date.now(),
      reason: "YouTrack task status writeback for " + specId,
      spec: bare.slice(0, separator),
      intent: "setEntityStatus",
      entity: bare.slice(separator + 1),
      status,
    };
    return this.#client.withSession(async (call) => {
      const prepared = await prepareGuidedPatch(call, input);
      const data = requireApplied(await applyGuidedPatch(call, prepared));
      return { writeCalls: 1, data };
    });
  }
}

/**
 * HTTP transport to the registry service's /mcp endpoint — the mode used when
 * the canonical corpus lives behind spec-registryd. spec_patch then flows
 * through the real write path: claim check, kernel apply, bot commit, push,
 * publish, and a projection trigger — instead of a local checkout the
 * registry never sees.
 */
class HttpMcpClient {
  #baseUrl;
  #token;
  #project;
  #timeoutMs;

  constructor({ baseUrl, token, project = "", timeoutMs = MCP_CALL_TIMEOUT_MS }) {
    this.#baseUrl = String(baseUrl ?? "").replace(/\/+$/, "");
    this.#token = token;
    this.#project = project;
    this.#timeoutMs = timeoutMs;
  }

  async #post(message) {
    const headers = { "Content-Type": "application/json", Accept: "application/json, text/event-stream" };
    if (this.#token) headers.Authorization = "Bearer " + this.#token;
    const response = await fetch(this.#baseUrl + "/mcp", {
      method: "POST",
      signal: AbortSignal.timeout(this.#timeoutMs),
      headers,
      body: JSON.stringify(message),
    });
    const text = await response.text();
    if (!response.ok) throw new Error("MCP HTTP " + response.status + ": " + text.slice(0, 200));
    let json;
    try {
      json = JSON.parse(text);
    } catch {
      throw new Error("MCP HTTP call returned invalid JSON: " + text.slice(0, 120));
    }
    if (json.error) throw new Error(json.error.message ?? "MCP request failed");
    return json.result;
  }

  async callEnvelope(name, args = {}) {
    // Stateless endpoint: a fresh transport per request, so the handshake
    // precedes every call exactly like the stdio client does per child.
    await this.#post({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: {
        protocolVersion: "2025-03-26",
        capabilities: {},
        clientInfo: { name: "spec-graph-sync", version: "1" },
      },
    });
    const result = await this.#post({
      jsonrpc: "2.0",
      id: 2,
      method: "tools/call",
      // The project is a per-call argument: the connection-wide header was
      // removed, so a configured project rides on every call instead.
      params: { name, arguments: this.#project ? { project: this.#project, ...args } : args },
    });
    const envelope = result?.structuredContent ?? JSON.parse(result?.content?.[0]?.text ?? "null");
    return envelope;
  }

  async callTool(name, args = {}) {
    return requireMcpData(await this.callEnvelope(name, args));
  }
}

/**
 * Board reader over the registry service: the committed root index names each
 * project pointer, so the merged board is one spec_graph call per project —
 * the same shape the service-side projection builds internally. Every node and
 * edge is returned with its `project`; spec-local ids stay unqualified.
 */
export class HttpBoardReader {
  #client;
  #projects;

  constructor({ client, projects }) {
    this.#client = client;
    this.#projects = projects;
  }

  async readBoard({ specSlugs = [] } = {}) {
    const listed = (await this.#projects()) ?? [];
    const projects = [...new Set(listed.filter((id) => typeof id === "string" && id !== ""))].sort();
    const nodes = [];
    const edges = [];
    const fingerprints = [];
    const slugs = new Set();
    const seen = new Map();
    const projectBoards = Object.create(null);
    for (const project of projects) {
      const board = await this.#client.callTool("spec_graph", { view: "board", specSlugs, project });
      if (board?.complete !== true || board.page !== null) {
        throw new Error(`cannot synchronize an incomplete or paged board for ${project}`);
      }
      projectBoards[project] = board;
      for (const node of board?.nodes ?? []) {
        // Same-project duplicate identity is still a defect; the same
        // canonicalId under two different projects coexists (qualified key).
        const key = cardKey(project, node.canonicalId);
        const nodeOwner = seen.get(key);
        if (nodeOwner !== undefined) {
          throw new Error(`duplicate spec node ${node.canonicalId} is served by both ${nodeOwner} and ${project}`);
        }
        seen.set(key, project);
        nodes.push({ ...node, project });
      }
      for (const edge of board?.edges ?? []) edges.push({ ...edge, project });
      if (typeof board?.fingerprint === "string") fingerprints.push(board.fingerprint);
      for (const slug of board?.scope?.specSlugs ?? []) slugs.add(slug);
    }
    fingerprints.sort();
    return {
      fingerprint: digest({ boards: fingerprints }),
      scope: { mode: "corpus", specSlugs: [...slugs].sort() },
      complete: true,
      page: null,
      nodes,
      edges,
      counts: { nodes: nodes.length, edges: edges.length },
      ...(Object.keys(projectBoards).length > 0 ? { projectBoards } : {}),
    };
  }
}

/**
 * Status writeback over the registry write path: the spec_patch lands as a
 * real bot commit + push, so the next projection run sees the status the
 * tracker already holds instead of reverting the card back.
 *
 * The target project comes from the card identity itself — the qualified key
 * `project::specSlug:localId`, or an explicitly supplied `project` — never
 * from a slug lookup that could pick another project's mount.
 */
export class HttpTaskStatusWriteback {
  #client;

  constructor({ client }) {
    this.#client = client;
  }

  async setSpecTaskStatus({ specId, status, project }) {
    const keyProject = cardKeyProject(specId);
    const bare = keyProject === null ? specId : specId.slice(keyProject.length + 2);
    const separator = typeof bare === "string" ? bare.indexOf(":") : -1;
    if (separator <= 0 || separator === bare.length - 1) throw new TypeError("specId must be project::specSlug:localId or specSlug:localId + project");
    if (!Object.prototype.hasOwnProperty.call(STATUS_MAP, status)) throw new TypeError("status must be planned, todo, or done");
    const target = keyProject ?? (typeof project === "string" && project !== "" ? project : null);
    if (target === null) {
      throw new Error("cannot resolve the serving project for " + bare + ": card identity carries no project (expected project::specSlug:localId)");
    }
    const spec = bare.slice(0, separator);
    const input = {
      requestId: "youtrack-writeback-" + Date.now(),
      reason: "YouTrack task status writeback for " + specId,
      spec,
      project: target,
      intent: "setEntityStatus",
      entity: bare.slice(separator + 1),
      status,
    };
    const call = (name, args) => this.#client.callEnvelope(name, args);
    const prepared = await prepareGuidedPatch(call, input);
    const data = requireApplied(await applyGuidedPatch(call, prepared));
    return { writeCalls: 1, data };
  }
}


const DEFAULT_SYNC_LOCK_PATH = path.join(homedir(), ".omp", "spec-graph-sync.lock");

/** Optional explicit lock path for isolated one-shot callers. */
export function resolveSyncLockPath(env = process.env) {
  const value = env.SPEC_SYNC_LOCK_PATH;
  if (value === undefined || value === "") return DEFAULT_SYNC_LOCK_PATH;
  if (typeof value !== "string" || !path.isAbsolute(value)) throw new Error("SPEC_SYNC_LOCK_PATH must be an absolute path");
  return path.normalize(value);
}

/**
 * The marker-signing secret: shared resolution with the service-side
 * projection (SPEC_SYNC_MARKER_KEY → persisted key file → generated). Without
 * it a tracker-side edit of the pointer issue could forge cardIds ownership
 * and drive spec_patch.
 */
function ensureMarkerSecret() {
  return resolveMarkerSecret({ allowGenerate: true });
}

/**
 * Same-host mutual exclusion for one-shot sync runs: two overlapping syncs
 * could both create the SPEC:SYNC-STATE pointer before either publishes. The
 * lock file records the holder pid; a lock whose process is gone is broken
 * rather than waited on forever. Cross-host runs still converge through
 * deterministic pointer selection and duplicate deletion.
 */
async function acquireSyncLock(lockPath) {
  await mkdir(path.dirname(lockPath), { recursive: true, mode: 0o700 });
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const handle = await open(lockPath, "wx", 0o600);
      await handle.writeFile(String(process.pid));
      return handle;
    } catch (error) {
      if (!(error instanceof Error) || error.code !== "EEXIST") throw error;
      const pid = Number((await readFile(lockPath, "utf8").catch(() => "")).trim());
      let alive = false;
      if (Number.isInteger(pid) && pid > 0) {
        try {
          process.kill(pid, 0);
          alive = true;
        } catch (killError) {
          alive = killError instanceof Error && killError.code === "EPERM";
        }
      }
      if (alive) throw new Error("another spec-graph-sync is already running (pid " + pid + ")");
      await rm(lockPath, { force: true });
    }
  }
  throw new Error("could not acquire the spec-graph-sync lock");
}

function fail(message) {
  console.error("spec-graph-sync: " + message);
  process.exit(1);
}

function parseArgs(argv) {
  const args = {
    host: process.env.YOUTRACK_HOST ?? "http://localhost:8080",
    token: process.env.YOUTRACK_TOKEN ?? "",
    password: process.env.YOUTRACK_PASSWORD ?? "",
    writebackToken: process.env.SPEC_WRITEBACK_TOKEN ?? "",
    project: PROJECT_SHORT_NAME,
    // Registry mode: reads/writes go through the service's HTTP MCP so a
    // spec_patch becomes a real commit+push. OMP_SPEC_KIT_ROOT is not needed.
    registryUrl: process.env.SPEC_REGISTRY_URL ?? "",
    agentToken: process.env.SPEC_AGENT_TOKEN ?? "",
    registryProject: process.env.SPEC_REGISTRY_PROJECT ?? "",
    dryRun: false,
    serve: false,
    provision: false,
    migrate: false,
    port: 8787,
    bind: "127.0.0.1",
    sweepIntervalMs: configuredPositiveInt(process.env.SPEC_SYNC_SWEEP_INTERVAL_MS, 300_000),
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--host") args.host = argv[++i] ?? fail("missing --host value");
    else if (arg === "--project") args.project = argv[++i] ?? fail("missing --project value");
    else if (arg === "--port") args.port = Number(argv[++i] ?? fail("missing --port value"));
    else if (arg === "--bind") args.bind = argv[++i] ?? fail("missing --bind value");
    else if (arg === "--sweep-interval") args.sweepIntervalMs = Number(argv[++i] ?? fail("missing --sweep-interval value"));
    else if (arg === "--dry-run") args.dryRun = true;
    else if (arg === "--serve") args.serve = true;
    else if (arg === "--provision") args.provision = true;
    else if (arg === "--migrate") args.migrate = true;
    else fail("unknown argument " + arg);
  }
  if (!Number.isInteger(args.port) || args.port <= 0) fail("invalid --port value");
  if (!Number.isInteger(args.sweepIntervalMs) || args.sweepIntervalMs < 0) fail("invalid --sweep-interval value");
  // Credentials come from the environment only: argv values are visible to
  // every local process via the command line and land in shell history.
  if (!args.token && !args.password) fail("provide YOUTRACK_TOKEN or YOUTRACK_PASSWORD in the environment");
  // A writeback token is mandatory on every --serve: on Docker Desktop a
  // loopback bind is still reachable from any container via
  // host.docker.internal, so loopback is not an authentication boundary.
  if (args.serve && !args.writebackToken) {
    fail("--serve requires SPEC_WRITEBACK_TOKEN in the environment");
  }
  if (args.registryUrl && !args.agentToken) {
    fail("SPEC_REGISTRY_URL is set — provide SPEC_AGENT_TOKEN (an onboarding-issued agent token) for the service /mcp calls");
  }
  return args;
}

const MAX_EVENT_BODY_BYTES = 64 * 1024;
const MAX_OUTBOX_BYTES = 1024 * 1024;

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.httpStatus = status;
  }
}

function writeJson(res, status, payload) {
  res.writeHead(status, { "Content-Type": "application/json" });
  res.end(JSON.stringify(payload));
}

// O_NOFOLLOW is not defined on Windows; the default outbox lives under
// ~/.omp (not the world-writable shared tmpdir), so the primary mitigation is
// the private directory and the flag is best-effort hardening on POSIX.
const OUTBOX_OPEN_FLAGS = fsConstants.O_WRONLY | fsConstants.O_CREAT | fsConstants.O_APPEND | (fsConstants.O_NOFOLLOW ?? 0);

/**
 * Appends a draft event to the durable outbox, rotating the file to a single
 * .1 backup once it exceeds the cap so junk POSTs cannot grow it without
 * bound. Rotation keeps the newest entries — the sweep converges state
 * regardless, so bounded history is sufficient audit. The path must be a
 * real file: a planted symlink would turn every append into a write to an
 * attacker-chosen target under the listener's credentials.
 */
async function appendOutbox(outbox, event) {
  await mkdir(path.dirname(outbox), { recursive: true, mode: 0o700 });
  const line = JSON.stringify({ ...event, at: new Date().toISOString() }) + "\n";
  const stats = await lstat(outbox).catch(() => null);
  if (stats?.isSymbolicLink()) throw new Error("outbox path must be a regular file");
  if (stats && stats.size + line.length > MAX_OUTBOX_BYTES) {
    await rename(outbox, outbox + ".1").catch(() => {});
  }
  const handle = await open(outbox, OUTBOX_OPEN_FLAGS, 0o600);
  try {
    await handle.appendFile(line);
  } finally {
    await handle.close();
  }
}

/**
 * Writeback listener: the tracker event is only a hint. The issue's real
 * SpecId and State are re-read from YouTrack before any spec mutation, so a
 * forged POST cannot introduce a status the tracker does not actually hold.
 * Ownership is proven against the committed snapshot's cardIds map — a SpecId
 * typed by hand on a foreign card cannot drive a spec_patch. The same
 * three-way merge as the sweep decides apply vs spec-wins, so a spec status
 * the tracker cannot represent is never regressed. Every validated event is
 * appended to the durable outbox first; processing is serialized so ordering
 * and one-MCP-child-at-a-time hold.
 */
async function handleWritebackRequest(req, res, { client, sourceReader, syncState, writeback, outbox, projectShortName, chainRef, writebackToken }) {
  const url = new URL(req.url ?? "/", "http://localhost");
  if (req.method === "GET" && url.pathname === "/health") {
    // Liveness proof, not just a 200: the answer must carry an HMAC of the
    // caller's fresh nonce under the writeback secret, so a foreign process
    // squatting on the port cannot impersonate this listener and collect the
    // token-bearing /writeback posts.
    const nonce = url.searchParams.get("nonce") ?? "";
    const body = { ok: true, service: "spec-graph-sync" };
    if (writebackToken && nonce !== "") {
      body.proof = createHmac("sha256", writebackToken).update("spec-graph-sync/health:" + nonce, "utf8").digest("hex");
    }
    writeJson(res, 200, body);
    return;
  }
  if (req.method !== "POST" || url.pathname !== "/writeback") {
    writeJson(res, 404, { ok: false, error: "not found" });
    return;
  }
  if (!writebackToken || req.headers["x-spec-writeback-token"] !== writebackToken) {
    writeJson(res, 401, { ok: false, error: "missing or invalid writeback token" });
    return;
  }
  let raw = "";
  for await (const chunk of req) {
    raw += chunk;
    if (raw.length > MAX_EVENT_BODY_BYTES) {
      writeJson(res, 413, { ok: false, error: "event body too large" });
      req.destroy();
      return;
    }
  }
  let event;
  try {
    event = JSON.parse(raw);
  } catch {
    writeJson(res, 400, { ok: false, error: "bad json" });
    return;
  }
  const problem = validateWritebackEvent(event);
  if (problem) {
    writeJson(res, 400, { ok: false, error: problem });
    return;
  }
  try {
    await appendOutbox(outbox, event);
  } catch (error) {
    // fs error messages embed the outbox path — log it locally, but never
    // return filesystem detail in the HTTP response.
    console.error("spec-graph-sync outbox append failed: " + (error instanceof Error ? error.message : String(error)));
    writeJson(res, 500, { ok: false, error: "cannot persist writeback draft" });
    return;
  }
  const job = chainRef.current.then(async () => {
    let issue;
    try {
      issue = await client.get(
        "/api/issues/" + encodeURIComponent(event.issueId) +
        "?fields=id,idReadable,project(shortName),customFields(name,value(name,presentation,text))",
      );
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      console.error("spec-graph-sync writeback verify failed: " + message);
      throw new HttpError(message.includes("=> 404") ? 404 : 502, "cannot verify issue against tracker");
    }
    if (!issue || issue.project?.shortName !== projectShortName) throw new HttpError(404, "issue is outside the managed project");
    const trackerSpecId = fieldValue(issue, "SpecId");
    if (trackerSpecId !== event.specId) throw new HttpError(409, "specId does not match the tracker-held value");
    if (fieldValue(issue, "SpecKind") !== "TASK") throw new HttpError(422, "writeback applies to TASK cards only");
    const committed = await syncState.readCommitted();
    const cardIds = committed?.valid === true && committed.cardIds && typeof committed.cardIds === "object" ? committed.cardIds : {};
    const ownedId = cardIds[event.specId];
    if (typeof ownedId !== "string" || (ownedId !== issue.idReadable && ownedId !== issue.id)) {
      throw new HttpError(409, "card is not owned by the committed snapshot");
    }
    const board = await sourceReader.readBoard({});
    const node = (board?.nodes ?? []).find(
      (entry) => entry?.kind === "TASK" && cardKey(entry.project, entry.canonicalId) === event.specId,
    );
    if (!node) return { applied: false, reason: "no such task in the spec corpus; spec wins" };
    const baseline = (committed.snapshot?.nodes ?? []).find(
      (entry) => entry?.kind === "TASK" && cardKey(entry.project, entry.canonicalId) === event.specId,
    );
    const decision = planCardWriteback({
      specId: event.specId,
      specStatus: node.taskStatus ?? null,
      trackerStatus: specStatusForTrackerState(fieldValue(issue, "State")),
      hasBaseline: Boolean(baseline),
      snapshotStatus: baseline?.taskStatus ?? null,
    });
    if (decision.action !== "patch") return { applied: false, reason: decision.reason };
    const result = await writeback.setSpecTaskStatus({ specId: event.specId, status: decision.status });
    return { applied: true, status: decision.status, writeback: result };
  });
  chainRef.current = job.catch(() => {});
  try {
    const outcome = await job;
    writeJson(res, 200, { ok: true, ...outcome });
  } catch (error) {
    const status = error instanceof HttpError ? error.httpStatus : 502;
    writeJson(res, status, { ok: false, error: error instanceof Error ? error.message : String(error) });
  }
}

export function startServe({
  port = 8787,
  bind = "127.0.0.1",
  client,
  sourceReader,
  syncState,
  writeback,
  projectShortName = PROJECT_SHORT_NAME,
  // Default lives in the user-private ~/.omp directory: os.tmpdir() is
  // world-writable on POSIX, where a pre-planted symlink or directory would
  // turn durable drafts into an arbitrary-file write or a silent 500 loop.
  outbox = path.join(homedir(), ".omp", "spec-graph-writeback.jsonl"),
  writebackToken = "",
  sweep = null,
  sweepIntervalMs = 0,
} = {}) {
  if (!client || !sourceReader || !syncState || !writeback) {
    throw new TypeError("startServe requires tracker client, sourceReader, syncState, and writeback ports");
  }
  if (!writebackToken) throw new TypeError("startServe requires a non-empty writebackToken");
  const chainRef = { current: Promise.resolve() };
  const server = http.createServer((req, res) => {
    handleWritebackRequest(req, res, { client, sourceReader, syncState, writeback, outbox, projectShortName, chainRef, writebackToken }).catch((error) => {
      if (!res.headersSent) writeJson(res, 500, { ok: false, error: "internal writeback error" });
      if (!res.writableEnded) res.end();
      console.error("spec-graph-sync writeback error: " + (error instanceof Error ? error.message : String(error)));
    });
  });
  const runSweep = () => {
    if (!sweep) return;
    chainRef.current = chainRef.current.then(() =>
      sweep.sweep({ log: (event) => console.log(JSON.stringify(event)) }).catch((error) => {
        console.error("spec-graph-sync sweep error: " + (error instanceof Error ? error.message : String(error)));
      }),
    );
  };
  let sweepTimer = null;
  server.listen(port, bind, () => {
    console.log(JSON.stringify({ op: "serve", port, bind, outbox, sweepIntervalMs }));
    runSweep();
    if (sweep && sweepIntervalMs > 0) {
      sweepTimer = setInterval(runSweep, sweepIntervalMs);
      sweepTimer.unref();
    }
  });
  const originalClose = server.close.bind(server);
  server.close = (callback) => {
    if (sweepTimer) clearInterval(sweepTimer);
    return originalClose(callback);
  };
  return server;
}

/**
 * The canonical corpus lives on the project repository's orphan `spec-<slug>`
 * branches and is served by the spec registry; the working code branch carries
 * no `.specs/`, so projecting it would read an EMPTY board and reconcile
 * YouTrack against it. An explicit corpus root (a spec-branch worktree) is
 * therefore required — fail closed instead of silently destroying the
 * projection.
 */
function requireCorpusRoot() {
  const raw = process.env.OMP_SPEC_KIT_ROOT;
  if (typeof raw === "string" && raw.length > 0 && path.isAbsolute(raw) && existsSync(path.join(raw, ".specs"))) return raw;
  fail("set OMP_SPEC_KIT_ROOT to a corpus checkout (a `spec-<slug>` branch worktree): the canonical corpus lives on the project's spec branches and is served by the registry");
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  // Registry mode serves the corpus over HTTP MCP — no local checkout needed.
  const httpMode = args.registryUrl !== "";
  const root = httpMode ? null : requireCorpusRoot();
  const client = new YouTrackClient({ host: args.host, token: args.token, password: args.password, timeoutMs: YOUTRACK_CALL_TIMEOUT_MS });
  const projects = await client.get("/api/admin/projects?fields=id,name,shortName");
  const project = (projects ?? []).find((entry) => entry.shortName === args.project);
  if (!project) fail("project missing on server: " + args.project);
  if (args.provision) {
    await provisionLinkTypes(client, { migrate: args.migrate });
    await provisionProjectSchema({ client, projectShortName: project.shortName, log: (line) => console.log(line) });
  }
  const state = new YouTrackSyncStateStore({
    client,
    projectId: project.id,
    projectShortName: project.shortName,
    markerSecret: ensureMarkerSecret(),
  });
  // The committed root index names every project pointer: that list is the
  // fan-out for per-project reads. Post-writeback routing never reads this —
  // a card's own qualified specId names its project.
  const projectListProvider = async () => {
    const committed = await state.readCommitted();
    return committed?.valid === true && Array.isArray(committed.projects)
      ? committed.projects.map((entry) => entry?.id).filter((id) => typeof id === "string" && id !== "")
      : [];
  };
  const httpClient = httpMode
    ? new HttpMcpClient({ baseUrl: args.registryUrl, token: args.agentToken, project: args.registryProject })
    : null;
  const sourceReader = httpMode
    ? new HttpBoardReader({ client: httpClient, projects: projectListProvider })
    : new McpBoardReader({ root });
  const tracker = new YouTrackProjectionStore({ client, projectId: project.id, projectShortName: project.shortName });
  if (args.serve) {
    const writeback = httpMode
      ? new HttpTaskStatusWriteback({ client: httpClient })
      : new McpTaskStatusWriteback({ root });
    const sweep = new StatusSweepService({ sourceReader, tracker, syncState: state, writeback });
    startServe({
      port: args.port,
      bind: args.bind,
      client,
      sourceReader,
      syncState: state,
      writeback,
      projectShortName: args.project,
      writebackToken: args.writebackToken,
      sweep,
      sweepIntervalMs: args.sweepIntervalMs,
    });
    return;
  }
  const service = new YouTrackProjectionService({ sourceReader, tracker, syncState: state });
  const syncLockPath = resolveSyncLockPath();
  const lock = await acquireSyncLock(syncLockPath);
  let result;
  try {
    result = await service.sync({ dryRun: args.dryRun, log: (event) => console.log(JSON.stringify(event)) });
  } finally {
    await lock.close();
    await rm(syncLockPath, { force: true });
  }
  console.log(JSON.stringify({
    outcome: result.outcome,
    fingerprint: result.fingerprint,
    nodeCount: result.plan.issues.length,
    linkCount: result.plan.links.length,
    skippedLinks: result.plan.skippedLinks,
    parity: result.parity,
    writeCalls: result.writeCalls,
  }));
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => fail(error instanceof Error ? error.message : String(error)));
}

export { BUTTON_TRANSITIONS, YouTrackProjectionStore, YouTrackSyncStateStore, buildProjectionPlan, desiredDescription, desiredSummary, fieldValue, specStatusForTrackerState, validateWritebackEvent, HttpMcpClient };

export { provisionLinkTypes };
