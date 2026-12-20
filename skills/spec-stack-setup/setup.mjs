#!/usr/bin/env node
/**
 * spec-stack-setup — brings the full local spec-registry stack to a working
 * state and prints a ready-to-open Spec Board dashboard link.
 *
 * The skill OWNS this stack: admin credentials live here, all provisioning is
 * done as admin, and every step is idempotent so a re-run converges instead
 * of duplicating.
 *
 *   node skills/spec-stack-setup/setup.mjs
 *
 * Requires: docker (compose v2), node >= 22, a Chrome build for the one-time
 * YouTrack configuration wizard (playwright-core channel:"chrome").
 */
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { randomBytes } from "node:crypto";
import { createInterface } from "node:readline/promises";
import { findAvailablePort, tcpProbe } from "../../src/tools/endpoint-alloc.js";
import { writeRuntimeManifest } from "../../src/tools/runtime-manifest.js";
import { waitFor } from "../../tests/e2e/lib/compose.mjs";
import { completeWizard, youtrackNeedsWizard } from "../../tests/e2e/lib/wizard.mjs";
import { createYouTrackAdmin } from "../../tests/e2e/lib/youtrack.mjs";
import { ensureWidget, findDashboard } from "../../scripts/spec-dashboard-setup.mjs";
import { seedDemo } from "./seed-demo.mjs";
import { reviewDemo } from "./review-demo.mjs";
import { composeEnvironment } from "./compose-env.mjs";
import { installCodexGuard, installOpenCodeGuard } from "./guards.mjs";
import { provisionSpecProjection, verifyAppPlacement, verifyProjection } from "./provision-spec.mjs";

const SKILL_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)));
const REPO_ROOT = path.resolve(SKILL_DIR, "..", "..");
const RUNTIME = path.join(SKILL_DIR, "runtime");
const CONFIG_PATH = path.join(RUNTIME, "projects.json");
const TEMPLATE_DIR = path.join(SKILL_DIR, "template");

// The skill owns the stack — these are the stack's own credentials.
const ADMIN_LOGIN = "admin";
const ADMIN_PASSWORD = "SpecDemo!2026";
const BRIDGE_TOKEN = "spec-demo-bridge-token-0123456789";
const APP_NAME = "spec-graph-app";
// Demo seeding is explicit. The release/fresh-install path runs with
// --no-demo: the dashboard exists but the board has zero valid specs.
const WITH_DEMO = !process.argv.includes("--no-demo");

// Preferred host ports; a busy or foreign-held candidate is remapped through
// a generated compose.override.yml rather than silently diverging configs.
const PORTS = {
  youtrack: { host: 8089, container: 8080 },
  "spec-git": { host: 9419, container: 9418 },
  "spec-registryd": { host: 8644, container: 8642 },
};

const ports = Object.fromEntries(Object.entries(PORTS).map(([k, v]) => [k, v.host]));

const YT_HOST = () => `http://127.0.0.1:${ports.youtrack}`;
const SVC_HOST = () => `http://127.0.0.1:${ports["spec-registryd"]}`;
const YT_NET = "http://youtrack:8080"; // in-network name the service calls
const GIT_NET = "git://spec-git/specs.git"; // auto-created by the git container
const SVC_NET = "http://spec-registryd:8642"; // in-network: the app bridge calls this from inside the YouTrack container — 127.0.0.1 there is the container itself
const TENANT = "demo";
const SCOPE = "demo/stack";
const YT_PROJECT = "DEMO";
// The projection writes its committed pointer into this project; the app's
// snapshot health reads the same short name.
const MARKER_PROJECT = "SPEC";
const GROUPS = {
  hub: "spec-demo-users",
  owner: "spec-demo-owners",
  writer: "spec-demo-writers",
  reader: "spec-demo-readers",
};

const OVERRIDE_PATH = path.join(SKILL_DIR, "compose.override.yml");

const log = (msg) => console.log(`[stack] ${msg}`);
const compose = (args) =>
  spawnSync("docker", ["compose", ...args], { cwd: SKILL_DIR, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"],
    env: composeEnvironment({ env: process.env, args, hasEnvFile: existsSync(path.join(SKILL_DIR, ".env")) }) });
const composeMust = (args, label = args.join(" ")) => {
  const r = compose(args);
  if (r.status !== 0) throw new Error(`docker compose ${label} failed:\n${r.stdout}\n${r.stderr}`);
  return r;
};
const composeLogs = (service) => compose(["logs", "--no-color", "--tail", "500", service]).stdout ?? "";

/**
 * Phase 0 — prove the host ports before anything binds them.
 *
 * Re-runs keep their own published bindings (containers of this project hold
 * the ports — probing them would report "busy" and remap over ourselves).
 * A fresh run probes every preferred port: free → use it; held by a foreign
 * process or service → next free candidate via compose.override.yml; the
 * registry answers with our instance fingerprint → reattach. Skips are loud —
 * a port that "should" be free but isn't is exactly how dead client configs
 * get minted.
 */
async function allocateStackPorts(fingerprint) {
  const running = (compose(["ps", "--services", "--filter", "status=running"]).stdout ?? "").trim();
  if (running.length > 0) {
    log("phase 0 — stack containers already run; keeping their published ports");
    for (const service of Object.keys(PORTS)) {
      const binding = (compose(["port", service, String(PORTS[service].container)]).stdout ?? "").trim();
      const match = /:(\d+)$/.exec(binding);
      if (match) ports[service] = Number(match[1]);
    }
    return;
  }

  // A stale override from an earlier remapped run must not shadow the probe.
  rmSync(OVERRIDE_PATH, { force: true });
  const probe = tcpProbe();
  const overrides = [];
  for (const [service, def] of Object.entries(PORTS)) {
    const result = await findAvailablePort({
      preferred: def.host,
      probe,
      expectedFingerprint: service === "spec-registryd" ? fingerprint : null,
    });
    for (const s of result.skipped) log(`phase 0 — port ${s.port} skipped (${s.reason})`);
    if (result.outcome === "reattached") {
      log(`phase 0 — port ${result.port} already serves this instance; reattaching`);
    }
    if (result.port !== def.host) {
      overrides.push({ service, internal: def.container, port: result.port });
      ports[service] = result.port;
    }
  }
  if (overrides.length > 0) {
    const yaml = `${[
      "# generated by spec-stack-setup — the preferred ports were occupied or foreign",
      "services:",
      ...overrides.flatMap((o) => [`  ${o.service}:`, `    ports:`, `      - "127.0.0.1:${o.port}:${o.internal}"`]),
    ].join("\n")}\n`;
    writeFileSync(OVERRIDE_PATH, yaml);
    log(`phase 0 — wrote compose.override.yml (${overrides.map((o) => `${o.service}→${o.port}`).join(", ")})`);
  }
}

function writeConfig(serviceToken, { fingerprint }) {
  mkdirSync(RUNTIME, { recursive: true });
  writeRuntimeManifest({
    path: CONFIG_PATH,
    manifest: {
      fingerprint,
      hostUrl: SVC_HOST(),
      internalUrl: SVC_NET,
      bindings: [{ project: SCOPE, repoUrl: GIT_NET }],
      publicUrl: "http://spec-registryd:8642",
      projects: [{ id: SCOPE }],
      tenants: [{ tenant: TENANT, projects: [SCOPE], hubGroups: [GROUPS.hub], defaultProject: SCOPE }],
      auth: {
        youtrack: { baseUrl: YT_NET, serviceToken },
        appBridge: { token: BRIDGE_TOKEN },
        roleGroups: {
          owner: [GROUPS.owner],
          writer: [GROUPS.writer],
          reader: [GROUPS.reader],
        },
      },
    },
  });
}

async function appZipPath() {
  const dist = path.join(REPO_ROOT, "dist");
  const zips = () => (existsSync(dist) ? readdirSync(dist).filter((f) => /^spec-graph-app-.*\.zip$/.test(f)).sort() : []);
  const existing = zips().pop();
  if (existing) return path.join(dist, existing);
  log("building the app ZIP (npm run build:youtrack-app)");
  const r = spawnSync("npm", ["run", "build:youtrack-app"], { cwd: REPO_ROOT, shell: true, encoding: "utf8" });
  if (r.status !== 0) throw new Error(`app build failed:\n${r.stdout}\n${r.stderr}`);
  const built = zips().pop();
  if (!built) throw new Error("app build produced no ZIP in dist/");
  return path.join(dist, built);
}

/** Uploads the app ZIP through the same endpoint the UI uses (sniffed live). */
async function uploadAppZip(zipPath) {
  const fd = new FormData();
  fd.append("file", new Blob([readFileSync(zipPath)], { type: "application/zip" }), path.basename(zipPath));
  const res = await fetch(`${YT_HOST()}/api/admin/apps/import`, {
    method: "POST",
    headers: { authorization: `Basic ${Buffer.from(`${ADMIN_LOGIN}:${ADMIN_PASSWORD}`).toString("base64")}` },
    body: fd,
    signal: AbortSignal.timeout(60_000),
  });
  if (!res.ok) throw new Error(`app import failed: ${res.status} ${(await res.text()).slice(0, 200)}`);
  return res.json();
}

async function mcpClient(token) {
  // Selection is per call: the project argument, never a connection-wide header.
  const transport = new StreamableHTTPClientTransport(new URL(`${SVC_HOST()}/mcp`), {
    requestInit: { headers: { Authorization: `Bearer ${token}` } },
  });
  const client = new Client({ name: "spec-stack-setup", version: "1.0.0" }, { capabilities: {} });
  await client.connect(transport);
  return client;
}

async function loadTemplateSpec(token) {
  const mcp = await mcpClient(token);
  try {
    return await seedDemo({ mcp, project: SCOPE, templateDir: TEMPLATE_DIR, log, collectPendingReview: true });
  } finally {
    await mcp.close();
  }
}

async function provisionDashboard(admin) {
  const app = await admin.appByName(APP_NAME);
  const widgets = (await admin.call("GET", `/api/admin/apps/${app.id}?fields=id,widgets(id,key)`)).widgets;
  const board = widgets.find((w) => w.key === "spec-board");
  if (!board) throw new Error("spec-board widget not found on the installed app");
  const name = "Spec Stack";
  const client = {
    get: (url) => admin.call("GET", url),
    post: (url, body) => admin.call("POST", url, { body }),
    delete: (url) => admin.call("DELETE", url),
  };
  let dash = await findDashboard(client, name);
  if (!dash) dash = await admin.call("POST", "/api/dashboards", { body: { name } });
  // Re-provision OUR embedding only — widgets the user added themselves
  // stay put; the replacement is created before the stale cell is removed.
  await ensureWidget(client, dash.id, board, { widget: "spec-board", width: 12, height: 8 });
  // A dashboard created through the admin API is private to the admin. The
  // requirement is that every tenant user sees the board in their dashboard
  // list, so share it with the tenant group and with All Users explicitly.
  const shared = await admin.shareDashboard(dash.id, ["All Users", GROUPS.hub]);
  log(`dashboard ${dash.id} shared with ${shared.map((group) => group.name).join(", ")}`);
  return `${YT_HOST()}/dashboard?id=${dash.id}`;
}

async function main() {
  log("phase 0 — port allocation");
  const existing = existsSync(CONFIG_PATH) ? JSON.parse(readFileSync(CONFIG_PATH, "utf8")) : {};
  const fingerprint = typeof existing.fingerprint === "string" ? existing.fingerprint : randomBytes(8).toString("hex");
  await allocateStackPorts(fingerprint);

  log("phase 1 — compose up (projection off until the tracker target exists)");
  writeConfig("pending", { fingerprint }); // placeholder so the bind mount never resolves to a dir
  process.env.SPEC_REGISTRY_PROJECTION = "0";
  composeMust(["up", "-d"], "up -d");

  log("phase 2 — YouTrack wizard + service token");
  await waitFor(`${YT_HOST()}/`, { label: "YouTrack HTTP", timeoutMs: 300_000 });
  if (await youtrackNeedsWizard(YT_HOST())) {
    await completeWizard({ adminPassword: ADMIN_PASSWORD, url: YT_HOST(), getLogs: () => composeLogs("youtrack"), logger: log });
  }
  const admin = createYouTrackAdmin({ login: ADMIN_LOGIN, password: ADMIN_PASSWORD, baseUrl: YT_HOST(), logger: log });
  const me = await admin.me();
  const serviceIds = [await admin.youtrackServiceId(), await admin.hubServiceId()];
  for (const g of Object.values(GROUPS)) {
    const group = await admin.createGroup(g);
    // admin must carry the hub + owner + writer groups to own the tenant
    if ([GROUPS.hub, GROUPS.owner, GROUPS.writer].includes(g)) {
      await admin.addUserToGroup(group.id, me.id).catch(() => {});
    }
  }
  await admin.revokePermanentTokens({ userId: me.id, name: "spec-stack-service" }).catch(() => {});
  const serviceToken = (await admin.createPermanentToken({ userId: me.id, name: "spec-stack-service", serviceIds })).token;

  log("phase 3 — real service config + registryd restart");
  writeConfig(serviceToken, { fingerprint });
  composeMust(["restart", "spec-registryd"], "restart spec-registryd");
  await waitFor(`${SVC_HOST()}/mcp`, {
    label: "spec-registryd /mcp",
    timeoutMs: 120_000,
    accept: (r) => r.status === 400 || r.status === 401 || r.status === 405 || r.ok,
  });

  log("phase 4 — app ZIP import + settings + project attach");
  const zip = await appZipPath();
  await uploadAppZip(zip).catch(async (e) => {
    // Already installed at this version → keep it, settings get re-applied.
    if (/exist|duplicate|same/i.test(e.message)) return;
    throw e;
  });
  const app = await admin.appByName(APP_NAME);
  await admin.setAppSettings(app.id, {
    serviceUrl: SVC_NET,
    serviceBridgeToken: BRIDGE_TOKEN,
    markerProject: MARKER_PROJECT,
  });
  const project = await admin.createProject({ name: "Spec Stack Demo", shortName: YT_PROJECT, leaderId: (await admin.meNative()).id });
  await admin.attachAppToProject(app.id, project.id).catch(() => {});
  const appVersion = await verifyAppPlacement(admin);
  log(`app ${appVersion} verified: Spec Service is an administration-menu page`);

  log("phase 5 - template spec via MCP");
  const previousSeedTokens = await admin.listPermanentTokens({ userId: me.id });
  const seedCredential = await admin.createPermanentToken({ userId: me.id, name: `spec-stack-seed-${randomBytes(6).toString("hex")}`, serviceIds });
  const seedToken = seedCredential.token;
  let seeded;
  if (WITH_DEMO) {
    seeded = await loadTemplateSpec(seedToken);
  } else {
    seeded = { summary: "no demo specs (fresh install)", pendingReviews: [] };
    log("phase 5 - --no-demo: skipping template seeding; the board starts empty");
  }

  log("phase 6 — SPEC projection target (issues + sync pointer)");
  await provisionSpecProjection(admin);

  log("phase 7 — enabling service-side projection by default");
  process.env.SPEC_REGISTRY_PROJECTION = "1";
  composeMust(["up", "-d"], "up -d with projection");
  if (seeded.pendingReviews.length) {
    log("projection started; convergence will be verified after the owner reviews the drafts");
  } else {
    const projection = await verifyProjection(admin);
    log(`projection ready: ${projection.cards} card(s), pointer ${projection.pointer}`);
  }

  log("phase 8 — Spec Board dashboard");
  const dashboardUrl = await provisionDashboard(admin);

  log("phase 9 — OpenCode guard");
  const opencodeGuard = installOpenCodeGuard({
    token: seedToken,
    url: `${SVC_HOST()}/mcp`,
    project: SCOPE,
    workspace: REPO_ROOT,
    repoRoot: REPO_ROOT,
  });
  if (opencodeGuard.status === "absent") {
    log("phase 9 — no OpenCode config on this host; guard not installed");
  } else if (opencodeGuard.status === "skipped") {
    log(`phase 9 — guard skipped (the host keeps its existing agent config): ${opencodeGuard.detail}`);
  } else {
    log(`phase 9 — guard configured in ${opencodeGuard.path}; verify the agent's existing credential can access this stack`);
  }

  log("phase 10 — Codex guard");
  const codexGuard = installCodexGuard({
    token: seedToken,
    url: `${SVC_HOST()}/mcp`,
    project: SCOPE,
    workspace: REPO_ROOT,
    repoRoot: REPO_ROOT,
  });
  if (codexGuard.status === "absent") {
    log("phase 10 — no Codex home on this host; guard not installed");
  } else if (codexGuard.status === "skipped") {
    log(`phase 10 — guard skipped (the host keeps its existing agent config): ${codexGuard.detail}`);
  } else {
    log(`phase 10 — guard configured in ${codexGuard.path}; verify its credential and run /hooks once to trust it`);
  }
  // Installer success does not prove that an existing user environment was
  // rotated. Keep prior credentials alive until every active client is known
  // to use the replacement; silently revoking one breaks existing agents.
  if (previousSeedTokens.some(({ name }) => name === "spec-stack-seed" || String(name).startsWith("spec-stack-seed-"))) {
    log("previous agent credentials remain active; verify each client before revoking them");
  }

  console.log(seeded.pendingReviews.length ? "\n━━━ spec-stack: owner review required ━━━" : "\n━━━ spec-stack ready ━━━");
  console.log(`YouTrack:    ${YT_HOST()}`);
  console.log(`Login:       ${ADMIN_LOGIN}`);
  console.log(`Specs:       ${seeded.summary}`);
  console.log(`Dashboard:   ${dashboardUrl}`);
  if (seeded.pendingReviews.length) {
    for (const pending of seeded.pendingReviews) console.log(`Pending:     ${SCOPE}/${pending.spec} (${pending.code})`);
    console.log("Review:      node skills/spec-stack-setup/setup.mjs --review-demo");
    console.log("Resume:      node skills/spec-stack-setup/setup.mjs");
    console.log("The demo is incomplete; repeat review and resume until no owner decisions remain.");
    process.exitCode = 2;
  }
}

async function reviewPendingDemo() {
  if (!process.stdin.isTTY || !process.stdout.isTTY) throw new Error("Owner review requires an interactive terminal");
  const running = (compose(["ps", "--services", "--filter", "status=running"]).stdout ?? "").trim();
  if (!running) throw new Error("The demo stack is not running; run setup first");
  for (const service of ["youtrack", "spec-registryd"]) {
    const binding = (compose(["port", service, String(PORTS[service].container)]).stdout ?? "").trim();
    const match = /:(\d+)$/u.exec(binding);
    if (!match) throw new Error(`Cannot find the running ${service} port`);
    ports[service] = Number(match[1]);
  }
  const admin = createYouTrackAdmin({ login: ADMIN_LOGIN, password: ADMIN_PASSWORD, baseUrl: YT_HOST(), logger: log });
  const me = await admin.me();
  const serviceIds = [await admin.youtrackServiceId(), await admin.hubServiceId()];
  const credential = await admin.createPermanentToken({ userId: me.id, name: `spec-stack-review-${randomBytes(6).toString("hex")}`, serviceIds });
  const terminal = createInterface({ input: process.stdin, output: process.stdout });
  let mcp;
  try {
    mcp = await mcpClient(credential.token);
    const results = await reviewDemo({ mcp, project: SCOPE, templateDir: TEMPLATE_DIR,
      ask: (prompt) => terminal.question(prompt) });
    for (const { spec, status } of results) console.log(`${SCOPE}/${spec}: ${status}`);
    console.log("Run node skills/spec-stack-setup/setup.mjs to resume the demo. Further newly created draft tasks may require another review.");
  } finally {
    terminal.close();
    await mcp?.close();
    await admin.revokePermanentToken({ userId: me.id, tokenId: credential.id });
  }
}

(process.argv.includes("--review-demo") ? reviewPendingDemo() : main()).catch((error) => {
  console.error(`\n[stack] FAILED: ${error?.message ?? error}`);
  process.exit(1);
});
