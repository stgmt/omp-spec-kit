import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { lstat, mkdtemp, readFile, readdir, realpath, rm, unlink, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { runInNewContext } from "node:vm";
import { claimFreshLiveContour, cleanupOwnedContour, prepareOwnedContour, protectOwnedBrowser, verifyOwnedEndpoint, withOwnedDockerMutation } from "../../e2e/lib/owned-contour.mjs";
import { createOwnedAnchorIssue } from "../../e2e/lib/bootstrap.mjs";
import { dogfoodFixtureSlugs, guardDogfoodMcp, prepareDogfoodVideo, protectDogfoodBrowser, verifyDogfoodTarget, verifyDogfoodUrl } from "../../e2e/lib/dogfood-video-context.mjs";
import { createYouTrackAdmin, withTemporaryPermanentToken } from "../../e2e/lib/youtrack.mjs";
import { lineageRoadmapTasks } from "../../helpers/delivery-demo.mjs";
import { assertDogfoodLineage, assertExactLeafLineage } from "../../e2e/lib/dogfood-lineage.mjs";
import { concatDogfoodVideo } from "../../e2e/lib/dogfood-video-output.mjs";
import { buildKernelGraph, query } from "../../../src/kernel/index.js";
import { cardKey, compactSnapshot } from "../../../src/adapters/youtrack-projection.js";
import { assertOwnedBinding, assertTenantAvailable, isIdpBindResponse, liveTenantName, recordCreatedBinding } from "../../e2e/lib/live-binding.mjs";
import { clickDeliveryDashboardProvision, deliveryApp, deliveryDashboard, guardDeliveryTracker, guardedDeliveryFetch, newDeliveryPage, provisionOwnedDeliveryDashboard, verifyDeliveryTargets } from "../../helpers/delivery-live-guards.mjs";
import { resolveSyncLockPath } from "../../../scripts/spec-graph-sync.mjs";
import { provisionDashboard } from "../../../scripts/spec-dashboard-setup.mjs";

const exec = promisify(execFile);

test("delivery app refuses pre-existing and ambiguous apps without deleting them", async () => {
  let removed = 0;
  const app = { id: "existing-app", name: "spec-graph-app" };
  const admin = { listApps: async () => [app], uninstallApp: async () => { removed += 1; } };
  await assert.rejects(deliveryApp(admin, app.name), /without ownership proof/u);
  await assert.rejects(deliveryApp({ listApps: async () => { throw new Error("inventory failed"); } }, app.name), /inventory failed/u);
  await assert.rejects(deliveryApp({ listApps: async () => [app, app] }, app.name), /ambiguous/u);
  await assert.rejects(deliveryApp({ listApps: async () => [] }, app.name, app.id), /disappeared/u);
  assert.equal(await deliveryApp({ listApps: async () => [] }, app.name), null);
  assert.equal((await deliveryApp(admin, app.name, app.id)).id, app.id);
  assert.equal(removed, 0);
});

test("delivery dashboard uses the real provisioner with a guard before every write", async () => {
  const writes = [];
  const client = {
    async request(method, url) {
      if (method !== "GET") {
        writes.push(`${method} ${url}`);
        return url.startsWith("/api/dashboards?") ? { id: "fixture-dashboard", name: "Spec Stack" } : {};
      }
      if (url.startsWith("/api/admin/apps?")) return [{ name: "spec-graph-app", widgets: [{ id: "fixture-widget", key: "spec-board" }] }];
      if (url.startsWith("/api/dashboards?")) return [];
      if (url.startsWith("/api/dashboards/fixture-dashboard/widgets?")) return [];
      if (url.startsWith("/api/dashboards/fixture-dashboard?")) return { id: "fixture-dashboard", name: "Spec Stack", owner: { id: "admin" } };
      if (url.startsWith("/api/groups?")) return [{ id: "all", name: "All Users", ringId: "all" }];
      throw new Error(`unexpected fixture GET: ${url}`);
    },
    get(url) { return this.request("GET", url); },
    post(url, body) { return this.request("POST", url, body); },
    delete(url) { return this.request("DELETE", url); },
  };
  let deny = false, checked = 0;
  guardDeliveryTracker(client, () => { checked += 1; if (deny) throw new Error("foreign target"); });
  const result = await provisionDashboard({ client });
  assert.equal(result.ok, true);
  assert.equal(writes.length, 3);
  assert.equal(checked, 3);
  deny = true;
  await assert.rejects(provisionDashboard({ client }), /foreign target/u);
  assert.equal(writes.length, 3, "a failed guard must stop the provisioner before its first write");
});

test("delivery dashboard refuses collisions and malformed later inventory pages before provisioning", async () => {
  let provisions = 0;
  const first = Array.from({ length: 100 }, (_, index) => ({ id: `other-${index}`, name: `other-${index}` }));
  const client = {
    async get(url) {
      if (url.includes("$skip=0")) return first;
      return [{ id: "foreign", name: "Spec Stack" }];
    },
  };
  await assert.rejects(provisionOwnedDeliveryDashboard({ client, state: {}, provision: async () => { provisions += 1; } }), /without ownership proof/u);
  assert.equal(provisions, 0, "an existing dashboard must never reach the provisioner");
  client.get = async (url) => url.includes("$skip=0") ? first : { error: "unavailable" };
  await assert.rejects(deliveryDashboard(client, "Spec Stack"), /unavailable or malformed/u);
  client.get = async (url) => url.includes("$skip=0") ? first : [first[0]];
  await assert.rejects(deliveryDashboard(client, "Spec Stack"), /duplicate ID/u);
  client.get = async () => [{ id: "own", name: "Spec Stack" }];
  assert.equal((await deliveryDashboard(client, "Spec Stack", "own")).id, "own");
  await assert.rejects(deliveryDashboard(client, "Spec Stack", "different"), /without ownership proof/u);
});

test("delivery refuses dashboard UI provisioning when the SDK target cannot be verified", async () => {
  let dashboards = [{ id: "own", name: "Spec Stack" }];
  await deliveryDashboard({ get: async () => dashboards }, "Spec Stack", "own");
  dashboards = [{ id: "foreign", name: "Spec Stack" }, ...dashboards];
  const writes = [];
  const host = { fetchYouTrack: async (url, options = {}) => {
    if (options.method && options.method !== "GET") {
      writes.push({ url, method: options.method });
      throw new Error("negative control stopped at the first write");
    }
    if (url.startsWith("admin/apps?")) return [{ name: "spec-graph-app", widgets: [{ id: "widget", key: "spec-board" }] }];
    if (url.startsWith("dashboards?")) return dashboards;
    if (url.startsWith("dashboards/foreign?")) return { id: "foreign", name: "Spec Stack", widgets: [] };
    throw new Error(`unexpected mock read: ${url}`);
  } };
  const context = { setTimeout, clearTimeout };
  runInNewContext(await readFile(new URL("../../../tools/spec-graph-app/widgets/spec-app/dashboard.js", import.meta.url), "utf8"), context);
  let clicks = 0;
  const frame = { locator: () => ({ click: async () => {
    clicks += 1;
    return context.SpecAppDashboard.provisionDashboard(host);
  } }) };
  await assert.rejects(frame.locator().click(), /negative control stopped/u);
  assert.deepEqual(writes, [{ url: "dashboards/foreign/widgets", method: "POST" }],
    "the real widget would select the foreign first match after the precheck");
  clicks = 0;
  writes.length = 0;
  await assert.rejects(clickDeliveryDashboardProvision(frame), (error) => {
    assert.equal(error.code, "DELIVERY_DASHBOARD_UI_TARGET_UNVERIFIED");
    return true;
  });
  assert.equal(clicks, 0, "unverifiable widget SDK writes must stop before the UI click");
  assert.deepEqual(writes, []);
});

test("delivery dashboard only changes the ID returned by this run's creation, including races", async () => {
  function fixture({ race = false, loseCreate = false } = {}) {
    const writes = [];
    let dashboards = [];
    let reads = 0;
    const client = {
      async request(method, url, body) {
        if (method === "GET") {
          if (url.startsWith("/api/admin/apps?")) return [{ name: "spec-graph-app", widgets: [{ id: "fixture-widget", key: "spec-board" }] }];
          if (url.startsWith("/api/dashboards?")) {
            reads += 1;
            if (race && reads === 2) dashboards = [{ id: "foreign", name: "Spec Stack" }];
            return dashboards;
          }
          if (url.startsWith("/api/dashboards/fixture-dashboard/widgets?")) return [];
          if (url.startsWith("/api/dashboards/fixture-dashboard?")) return { id: "fixture-dashboard", name: "Spec Stack", owner: { id: "admin" } };
          if (url.startsWith("/api/dashboards/foreign/widgets?")) return [{ id: "foreign-widget", key: "spec-board" }];
          if (url.startsWith("/api/groups?")) return [{ id: "all", name: "All Users", ringId: "all" }];
          throw new Error(`unexpected fixture GET: ${url}`);
        }
        writes.push({ method, url, body });
        if (url.startsWith("/api/dashboards?")) {
          dashboards = [{ id: "fixture-dashboard", name: "Spec Stack" }];
          if (loseCreate) throw new Error("creation response lost");
          return dashboards[0];
        }
        return {};
      },
      get(url) { return this.request("GET", url); },
      post(url, body) { return this.request("POST", url, body); },
      delete(url) { return this.request("DELETE", url); },
    };
    return { client, writes };
  }
  const positive = fixture();
  const state = {};
  let checked = 0;
  guardDeliveryTracker(positive.client, () => { checked += 1; });
  const result = await provisionOwnedDeliveryDashboard({ client: positive.client, state, provision: provisionDashboard });
  assert.equal(result.created, true);
  assert.equal(state.dashboardId, "fixture-dashboard");
  assert.equal(positive.writes.length, 3);
  assert.equal(checked, 3);
  const again = await provisionOwnedDeliveryDashboard({ client: positive.client, state, provision: provisionDashboard });
  assert.equal(again.created, false);
  assert.equal(again.dashboardId, state.dashboardId);

  const raced = fixture({ race: true });
  const racedState = {};
  await assert.rejects(provisionOwnedDeliveryDashboard({ client: raced.client, state: racedState, provision: provisionDashboard }), /no ownership proof/u);
  assert.deepEqual(raced.writes, [], "a dashboard appearing after the precheck must not be modified");
  assert.equal(racedState.dashboardId, undefined);

  const lost = fixture({ loseCreate: true });
  const lostState = {};
  await assert.rejects(provisionOwnedDeliveryDashboard({ client: lost.client, state: lostState, provision: provisionDashboard }), /creation response lost/u);
  assert.equal(lostState.dashboardId, undefined);
  await assert.rejects(provisionOwnedDeliveryDashboard({ client: lost.client, state: lostState, provision: provisionDashboard }), /without ownership proof/u);
  assert.equal(lost.writes.length, 1, "an ambiguous create is preserved, never repaired or deleted");
});

test("fallback subprocess refuses a POST without an owned contour", async (t) => {
  let posts = 0;
  const server = createServer((_request, response) => { posts += 1; response.writeHead(200).end(); });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve())));
  const env = { ...process.env };
  for (const key of Object.keys(env)) if (key.startsWith("SPEC_AUTH_E2E_")) delete env[key];
  const preload = new URL("../../helpers/delivery-fetch-preload.mjs", import.meta.url).href;
  const target = `http://127.0.0.1:${server.address().port}/mcp`;
  let failure;
  try {
    await exec(process.execPath, ["--import", preload, "--input-type=module", "-e",
      `await fetch(${JSON.stringify(target)}, {method:'POST', body:'{}'})`], { env });
  } catch (error) { failure = error; }
  assert.ok(failure, "an unowned child POST must fail");
  assert.match(failure.stderr, /owned delivery manifest is required/u);
  assert.equal(posts, 0);
});

test("one-shot sync takes its explicitly isolated lock instead of the user's lock", async () => {
  const tempParent = await realpath(tmpdir());
  const root = await mkdtemp(path.join(tempParent, "omp-delivery-sync-lock-"));
  const lockPath = path.join(root, "spec-graph-sync.lock");
  assert.equal(resolveSyncLockPath({ SPEC_SYNC_LOCK_PATH: lockPath }), lockPath);
  assert.throws(() => resolveSyncLockPath({ SPEC_SYNC_LOCK_PATH: "relative.lock" }), /absolute path/u);
  let reachedSync;
  const syncReached = new Promise((resolve) => { reachedSync = resolve; });
  const server = createServer((req, res) => {
    if (req.url.startsWith("/api/admin/projects?")) {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify([{ id: "0-1", shortName: "SPEC" }]));
    } else reachedSync(); // Hold the next request while the real CLI owns the lock.
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const env = { ...process.env, SPEC_SYNC_LOCK_PATH: lockPath, YOUTRACK_HOST: base,
    YOUTRACK_TOKEN: "fixture-token", SPEC_REGISTRY_URL: base, SPEC_AGENT_TOKEN: "fixture-token",
    SPEC_REGISTRY_PROJECT: "stgmt/alpha", SPEC_SYNC_MARKER_KEY: "fixture-marker-key-0123456789abcdef" };
  const child = spawn(process.execPath, [path.resolve("scripts/spec-graph-sync.mjs"), "--project", "SPEC"],
    { env, windowsHide: true, stdio: ["ignore", "ignore", "pipe"] });
  let childError = "";
  child.stderr.setEncoding("utf8");
  child.stderr.on("data", (chunk) => { childError += chunk; });
  let timer;
  try {
    await Promise.race([syncReached, new Promise((_, reject) => {
      child.once("error", reject);
      child.once("exit", (code) => reject(new Error(`sync exited before lock was observed: ${code} ${childError.slice(0, 500)}`)));
      timer = setTimeout(() => reject(new Error("sync lock observation timed out")), 10_000);
    })]);
    assert.equal((await readFile(lockPath, "utf8")).trim(), String(child.pid));
  } finally {
    clearTimeout(timer);
    if (child.exitCode === null && child.signalCode === null) {
      const exited = new Promise((resolve) => child.once("exit", resolve));
      child.kill();
      await exited;
    }
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
    const actual = await realpath(root);
    assert.equal(path.dirname(actual), tempParent);
    assert.match(path.basename(actual), /^omp-delivery-sync-lock-[A-Za-z0-9]+$/u);
    await rm(actual, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
  }
});

test("live tenant refuses existing bindings and recognizes only its own creation proof", () => {
  const tenant = liveTenantName("a".repeat(32)), youtrackUrl = "http://youtrack-ext:8080", project = "acme/gamma";
  assert.match(tenant, /^[a-z][a-z0-9-]{1,39}$/u);
  const row = { tenant, youtrackUrl, projects: [project], status: "active", boundBy: "alice", boundAt: "2026-11-30T00:00:00.000Z" };
  assertTenantAvailable([], tenant, youtrackUrl);
  assert.throws(() => assertTenantAvailable([row], tenant, youtrackUrl), /preserving/u);
  assert.throws(() => assertTenantAvailable([{ ...row, tenant: "foreign" }], tenant, youtrackUrl), /preserving/u);
  const expected = { tenant, youtrackUrl, project, binder: "alice" };
  const result = { binding: row, probe: {}, bridgeToken: "owned-token", install: { serviceBridgeToken: "owned-token", serviceUrl: "http://spec-registryd:8642" } };
  const response = (method, requestedTenant, url = "http://127.0.0.1:8081/api/extensionEndpoints/app/spec-handler/spec") => ({
    request: () => ({ method: () => "POST", url: () => url, postDataJSON: () => ({ method, params: { tenant: requestedTenant } }) }),
  });
  assert.equal(isIdpBindResponse(response("idp/bind", tenant), tenant), true);
  assert.equal(isIdpBindResponse(response("idp/probe", tenant), tenant), false);
  assert.equal(isIdpBindResponse(response("idp/bind", "other"), tenant), false);
  assert.equal(isIdpBindResponse(response("idp/bind", tenant, "http://127.0.0.1:8081/not-extension"), tenant), false);
  const proof = recordCreatedBinding(result, expected);
  assertOwnedBinding([row], proof);
  for (const ambiguous of [{ ...result, unchanged: true }, { binding: row }, { ...result, probe: null },
    { ...result, install: { ...result.install, serviceBridgeToken: "other" } }]) {
    assert.throws(() => recordCreatedBinding(ambiguous, expected), /fresh creation evidence/u);
  }
  let concurrentProof = null, unbindCalls = 0;
  try { concurrentProof = recordCreatedBinding({ ...result, unchanged: true }, expected); } catch {}
  assert.throws(() => { assertOwnedBinding([row], concurrentProof); unbindCalls += 1; }, /proof/u);
  assert.equal(unbindCalls, 0, "a concurrently created identical binding cannot be unbound");
  assert.throws(() => assertOwnedBinding([{ ...row, boundAt: "changed" }], proof), /changed/u);
  assert.throws(() => assertOwnedBinding([row], null), /proof/u);
});

test("repeat fixture provisioning preserves existing users and inventories every app page", async (t) => {
  const writes = [];
  let banned = false, badPage = false, duplicatePage = false;
  const user = { id: "hub-user", login: "alice", banned: false };
  const firstPage = Array.from({ length: 100 }, (_, i) => ({ id: `app-${i}`, name: `App ${i}` }));
  const server = createServer((req, res) => {
    const url = new URL(req.url, "http://localhost");
    if (req.method !== "GET") { writes.push(req.method); res.writeHead(500).end(); return; }
    res.setHeader("content-type", "application/json");
    if (url.pathname === "/hub/api/rest/users") {
      res.end(JSON.stringify({ users: [{ ...user, banned }] }));
    } else if (url.pathname === "/hub/api/rest/users/me") {
      if (req.headers.authorization !== `Basic ${Buffer.from("alice:correct").toString("base64")}`) {
        res.writeHead(401).end(JSON.stringify({ error: "invalid credentials" }));
      } else res.end(JSON.stringify(user));
    } else if (url.pathname === "/api/admin/apps") {
      const skip = Number(url.searchParams.get("$skip"));
      const body = skip === 0 ? firstPage : badPage ? {} : duplicatePage ? [firstPage[0]] : [{ id: "target", name: "Spec Graph" }];
      res.end(JSON.stringify(body));
    } else res.writeHead(404).end();
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve())));
  const admin = createYouTrackAdmin({ login: "admin", password: "unused", baseUrl: `http://127.0.0.1:${server.address().port}` });
  assert.equal((await admin.createUser({ login: "alice", password: "correct" })).id, user.id);
  await assert.rejects(admin.createUser({ login: "alice", password: "wrong" }), /different credentials; preserving/u);
  banned = true;
  await assert.rejects(admin.createUser({ login: "alice", password: "correct" }), /not reusable/u);
  assert.deepEqual(writes, [], "repeated provisioning must not reset or unban an existing user");
  assert.equal((await admin.listApps()).at(-1).id, "target");
  assert.equal((await admin.appByName("Spec Graph")).id, "target");
  badPage = true;
  await assert.rejects(admin.listApps(), /inventory is incomplete/u);
  badPage = false; duplicatePage = true;
  await assert.rejects(admin.listApps(), /repeated ID/u);
});

test("leaf lineage accepts precisely the reachable nodes and rejects an extra unrelated highlight", () => {
  const project = "acme/gamma";
  const key = (id) => cardKey(project, id);
  const ids = ["demo:TASK-1", "demo:FR-1", "demo:AC-1.1", "demo:DOC:TASKS.md", "other:FR-1"];
  const snapshot = compactSnapshot({ scope: { mode: "project", project }, fingerprint: "fixture",
    nodes: ids.map((canonicalId) => ({ project, canonicalId })),
    edges: [
      { project, from: ids[0], to: ids[1], type: "IMPLEMENTS" }, { project, from: ids[1], to: ids[2], type: "CONTAINS" },
      { project, from: ids[3], to: ids[0], type: "CONTAINS" },
    ] });
  assert.ok(snapshot.edges.every((edge) => edge.project === undefined), "real compact snapshots inherit project from their nodes");
  snapshot.edges.push({ project: "foreign/project", from: ids[0], to: ids[4], type: "IMPLEMENTS" });
  const actual = [key(ids[1]), key(ids[2]), key(ids[3])];
  assert.deepEqual(assertExactLeafLineage({ state: { lit: actual }, snapshot, project, canonicalId: ids[0] }), [...actual].sort());
  assert.throws(() => assertExactLeafLineage({ state: { lit: actual.slice(1) }, snapshot,
    project, canonicalId: ids[0] }), /wrong node set/u);
  assert.throws(() => assertExactLeafLineage({ state: { lit: [...actual, key(ids[4])] }, snapshot,
    project, canonicalId: ids[0] }), /wrong node set/u);
});

test("temporary video token revokes only the ID it created, including on failure", async () => {
  const tokens = new Map([["existing", "video-owner"]]);
  const admin = {
    async createPermanentToken() { tokens.set("created", "video-owner"); return { id: "created", token: "fixture-token" }; },
    async revokePermanentToken({ tokenId }) { assert.equal(tokens.delete(tokenId), true); },
  };
  await assert.rejects(withTemporaryPermanentToken(admin, { userId: "fixture-user", name: "video-owner", serviceIds: [] },
    async (token) => { assert.equal(token, "fixture-token"); throw new Error("fixture failure"); }), /fixture failure/u);
  assert.deepEqual([...tokens.keys()], ["existing"]);
  await assert.rejects(withTemporaryPermanentToken({
    async createPermanentToken() { return { token: "fixture-token" }; },
    async revokePermanentToken() { assert.fail("must not revoke without an ID"); },
  }, { userId: "fixture-user", serviceIds: [] }, async () => assert.fail("must not use an unidentifiable token")), /no cleanup identity/u);
});

test("generated roadmap retains both cross-spec chains in the real kernel board", async () => {
  const runId = "a".repeat(32);
  const specs = dogfoodFixtureSlugs(runId);
  assert.throws(() => dogfoodFixtureSlugs("not-owned"), /owned run ID/u);
  const fixture = fileURLToPath(new URL("../../../skills/spec-stack-setup/template/roadmap-demo/", import.meta.url));
  const files = [];
  for (const spec of Object.values(specs)) {
    for (const entry of await readdir(fixture, { withFileTypes: true })) {
      if (!entry.isFile() || entry.name === "spec.json") continue;
      let body = (await readFile(path.join(fixture, entry.name), "utf8")).replaceAll("roadmap-demo", spec);
      if (spec === specs.roadmap && entry.name === "TASKS.md") body = lineageRoadmapTasks(specs.roadmap.slice("roadmap-demo-".length));
      files.push({ path: `.specs/${spec}/${entry.name.replaceAll("roadmap-demo", spec)}`, bytes: Buffer.from(body) });
    }
  }
  const board = query(buildKernelGraph({ files }).graph, "board", { specSlugs: [] });
  assert.equal(board.ok, true);
  assertDogfoodLineage(board.data, specs);
  assert.equal(cardKey("acme/gamma", `${specs.created}:FR-1`), `acme/gamma::${specs.created}:FR-1`);
  for (const from of [`${specs.roadmap}:ROADMAP`, `${specs.roadmap}:TASK-1`, `${specs.roadmap}:TASK-2`]) {
    const edges = board.data.edges.filter((edge) => edge.from !== from);
    assert.throws(() => assertDogfoodLineage({ ...board.data, edges }, specs), /lineage edge missing/u);
  }
  assert.throws(() => assertDogfoodLineage({ ...board.data, complete: false }, specs), /must be complete/u);
});

test("video rejects an unowned run before Docker, output, browser or HTTP", async () => {
  let called = false;
  await assert.rejects(prepareDogfoodVideo({ env: {}, run: () => { called = true; } }), /manifest is required/u);
  assert.equal(called, false);
  const env = { ...process.env };
  for (const key of Object.keys(env)) if (key.startsWith("SPEC_AUTH_E2E_")) delete env[key];
  for (const script of ["dogfood-video.mjs", "spec-board-lineage.mjs"]) {
    const url = new URL(`../../e2e/${script}`, import.meta.url);
    await assert.rejects(exec(process.execPath, [fileURLToPath(url)], { env }),
      (error) => error.code === 1 && /owned delivery manifest is required/u.test(error.stderr));
  }
});

test("video guards fixture targets and retains its unique output after owned cleanup", async (t) => {
  const state = { containers: [], networks: [], labels: {}, inspect: {}, names: {} };
  const run = (args, { allowFailure = false } = {}) => {
    if (args[0] === "context") return { status: 0, stdout: '"unix:///var/run/docker.sock"', stderr: "" };
    if (args[0] === "info") return { status: 0, stdout: "local", stderr: "" };
    if (args[0] === "ps") {
      const filter = args.find((value) => value.startsWith("name=^/"));
      return { status: 0, stdout: filter ? (state.names[filter.slice(7, -1)] ?? "") : state.containers.join("\n"), stderr: "" };
    }
    if (args[0] === "volume" && args[1] === "ls") return { status: 0, stdout: "", stderr: "" };
    if (args[0] === "network" && args[1] === "ls") return { status: 0, stdout: state.networks.join("\n"), stderr: "" };
    if (args[0] === "inspect" && args.length === 2) return { status: 0, stdout: JSON.stringify([state.inspect[args[1]]]), stderr: "" };
    if (args[0] === "network" && args[1] === "inspect" && args.length === 3) {
      return { status: 0, stdout: JSON.stringify([{ Id: state.networks[0], Name: `${env.SPEC_AUTH_E2E_PROJECT}_default`, Containers: Object.fromEntries(state.containers.map((id) => [id, {}])) }]), stderr: "" };
    }
    if (args[0] === "inspect" || (args[0] === "network" && args[1] === "inspect")) {
      return { status: 0, stdout: JSON.stringify(state.labels[args.at(-1)] ?? {}), stderr: "" };
    }
    if (args[0] === "image" && args[1] === "inspect") {
      assert.equal(allowFailure, true);
      return { status: 1, stdout: "", stderr: "No such image" };
    }
    if (args[0] === "rm" && args[1] === "-f") { state.containers = []; return { status: 0, stdout: "", stderr: "" }; }
    if (args[0] === "network" && args[1] === "rm") { state.networks = []; return { status: 0, stdout: "", stderr: "" }; }
    throw new Error(`unexpected test Docker command: ${args.join(" ")}`);
  };
  const env = await prepareOwnedContour({ run });
  const owner = JSON.parse(await readFile(env.SPEC_AUTH_E2E_OWNER_FILE, "utf8"));
  let video;
  t.after(async () => {
    if (await lstat(owner.root).then(() => true, () => false)) cleanupOwnedContour({ env, run });
    if (!video) return;
    const parent = await realpath(tmpdir());
    const info = await lstat(video.outputDir);
    assert.equal(info.isSymbolicLink(), false);
    const actual = await realpath(video.outputDir);
    assert.equal(path.dirname(actual), parent);
    assert.match(path.basename(actual), /^omp-spec-video-[A-Za-z0-9]+$/u);
    await rm(actual, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
  });
  const git = "a".repeat(64), service = "b".repeat(64), yt = "c".repeat(64), ext = "d".repeat(64), network = "e".repeat(64);
  const existing = path.join(owner.data, "service-data", "existing-fixture");
  await writeFile(existing, "preserve");
  assert.throws(() => claimFreshLiveContour({ env, run }), /unused owned contour/u);
  assert.equal(await readFile(existing, "utf8"), "preserve");
  await unlink(existing);
  assert.equal(claimFreshLiveContour({ env, run }).id, owner.id);
  assert.throws(() => claimFreshLiveContour({ env, run }), /unused owned contour|already claimed/u);
  const labels = { "com.docker.compose.project": owner.project, "io.omp.delivery.owner": owner.id };
  withOwnedDockerMutation(() => {
    state.containers = [git, service, yt];
    state.networks = [network];
    for (const [name, id] of [["spec-git", git], ["spec-registryd", service], ["youtrack", yt]]) state.names[`${owner.project}-${name}-1`] = id;
    for (const id of [...state.containers, network]) state.labels[id] = labels;
  }, { env, run });
  const networks = { [`${owner.project}_default`]: { NetworkID: network } };
  state.inspect[git] = { Id: git, State: { Running: true }, HostConfig: { PortBindings: {} },
    NetworkSettings: { Networks: networks, Ports: { "9418/tcp": null } },
    Mounts: [{ Type: "bind", Source: path.join(owner.data, "git-data"), Destination: "/srv/git", RW: true }] };
  state.inspect[service] = { Id: service, State: { Running: true },
    NetworkSettings: { Networks: networks, Ports: { "8642/tcp": [{ HostIp: "127.0.0.1", HostPort: String(owner.ports.service) }] } },
    Mounts: [{ Type: "bind", Source: path.join(owner.data, "service-data"), Destination: "/data", RW: true },
      { Type: "bind", Source: owner.config, Destination: "/data/config/projects.json", RW: false }] };
  const track = (id, prefix, port) => ({ Id: id, State: { Running: true },
    NetworkSettings: { Networks: networks, Ports: { "8080/tcp": [{ HostIp: "127.0.0.1", HostPort: String(port) }] } },
    Mounts: ["data", "conf", "logs", "backups"].map((name) => ({ Type: "bind", Source: path.join(owner.data, `${prefix}-${name}`), Destination: `/opt/youtrack/${name}`, RW: true })) });
  state.inspect[yt] = track(yt, "yt", owner.ports.yt);
  await writeFile(owner.config, JSON.stringify({ bindings: [{ project: "stgmt/alpha", repoUrl: "git://spec-git/specs.git" }] }));
  state.inspect[yt].Mounts[0].Source = await realpath(tmpdir());
  let anchorPosts = 0;
  const anchor = () => createOwnedAnchorIssue({ baseUrl: `http://127.0.0.1:${owner.ports.yt}`, projectId: "fixture-project",
    verify: (name) => verifyOwnedEndpoint(name, { env, run }),
    request: async () => { anchorPosts += 1; return { ok: true, json: async () => ({ id: "created-issue" }) }; } });
  await assert.rejects(anchor(), /YouTrack data mount/u);
  assert.equal(anchorPosts, 0, "a foreign YouTrack mount must be refused before the raw POST");
  await assert.rejects(prepareDogfoodVideo({ env, run }), /outside .*owned root/u);
  state.inspect[yt] = track(yt, "yt", owner.ports.yt);
  state.inspect[yt].Mounts.push({ Type: "bind", Source: await realpath(tmpdir()), Destination: "/extra", RW: true });
  assert.throws(() => verifyOwnedEndpoint("youtrack", { env, run }), /additional or missing mounts/u);
  state.inspect[yt] = track(yt, "yt", owner.ports.yt);
  state.inspect[yt].NetworkSettings.Networks = { foreign: { NetworkID: network } };
  assert.throws(() => verifyOwnedEndpoint("youtrack", { env, run }), /outside its owned network/u);
  state.inspect[yt] = track(yt, "yt", owner.ports.yt);
  assert.equal((await anchor()).id, "created-issue");
  assert.equal(anchorPosts, 1);
  const serviceUrl = `http://127.0.0.1:${owner.ports.service}`, youtrackUrl = `http://127.0.0.1:${owner.ports.yt}`;
  const verifyDelivery = () => verifyDeliveryTargets({ env, run, serviceUrl, youtrackUrl });
  const sent = [];
  const deliveryFetch = guardedDeliveryFetch({ serviceUrl, youtrackUrl, verify: verifyDelivery,
    request: async (url) => { sent.push(String(url)); return { ok: true }; } });
  await deliveryFetch(`${serviceUrl}/mcp`, { method: "POST" });
  await deliveryFetch(`${serviceUrl}/projection/sync`, { method: "POST" });
  state.inspect[yt].Mounts[0].Source = await realpath(tmpdir());
  await assert.rejects(deliveryFetch(`${serviceUrl}/projection/sync`, { method: "POST" }), /YouTrack data mount/u);
  state.inspect[yt] = track(yt, "yt", owner.ports.yt);
  state.inspect[git].Mounts[0].Source = await realpath(tmpdir());
  await assert.rejects(deliveryFetch(`${serviceUrl}/mcp`, { method: "POST" }), /invalid or foreign repository mount/u);
  state.inspect[git].Mounts[0].Source = path.join(owner.data, "git-data");
  state.inspect[service].Mounts[0].Source = await realpath(tmpdir());
  await assert.rejects(deliveryFetch(`${serviceUrl}/mcp`, { method: "POST" }), /outside the owned root/u);
  state.inspect[service].Mounts[0].Source = path.join(owner.data, "service-data");
  assert.deepEqual(sent, [`${serviceUrl}/mcp`, `${serviceUrl}/projection/sync`], "a retry or write must stop before a foreign target is touched");
  let trackerWrites = 0;
  const tracker = guardDeliveryTracker({ request: async () => { trackerWrites += 1; } }, verifyDelivery);
  await tracker.request("POST", "/api/dashboards");
  state.inspect[yt].Mounts[0].Source = await realpath(tmpdir());
  assert.throws(() => tracker.request("DELETE", "/api/dashboards/foreign"), /YouTrack data mount/u);
  assert.equal(trackerWrites, 1);
  state.inspect[yt] = track(yt, "yt", owner.ports.yt);
  let deliveryHandler, deliveryAborted = false, deliveryContinued = false;
  const deliveryPage = { route: async (_pattern, fn) => { deliveryHandler = fn; }, setDefaultTimeout: () => {} };
  const world = { pages: [] };
  await newDeliveryPage(world, { newPage: async () => deliveryPage }, {
    guard: (page, options) => protectOwnedBrowser(page, { ...options, env, run }), verify: verifyDelivery,
  });
  assert.deepEqual(world.pages, [deliveryPage]);
  const deliveryRoute = { request: () => ({ method: () => "POST", url: () => `${youtrackUrl}/api/admin/apps` }),
    abort: async () => { deliveryAborted = true; }, continue: async () => { deliveryContinued = true; } };
  state.inspect[git].Mounts[0].Source = await realpath(tmpdir());
  await assert.rejects(deliveryHandler(deliveryRoute), /invalid or foreign repository mount/u);
  assert.equal(deliveryAborted, true);
  assert.equal(deliveryContinued, false);
  state.inspect[git].Mounts[0].Source = path.join(owner.data, "git-data");
  let bareHandler, registryContinued = 0, registryAborted = 0;
  await protectOwnedBrowser({ route: async (_pattern, fn) => { bareHandler = fn; } }, { env, run });
  const registryRoute = (url) => ({ request: () => ({ method: () => "POST", url: () => url }),
    continue: async () => { registryContinued += 1; }, abort: async () => { registryAborted += 1; } });
  const directRegistryUrl = `http://127.0.0.1:${owner.ports.service}/mcp`;
  const indirectRegistryUrl = `http://127.0.0.1:${owner.ports.yt}/api/extensionEndpoints/spec-app/spec-handler/spec`;
  await bareHandler(registryRoute(directRegistryUrl));
  assert.equal(registryContinued, 1);
  state.inspect[service].Mounts[0].Source = await realpath(tmpdir());
  for (const url of [directRegistryUrl, indirectRegistryUrl]) await assert.rejects(bareHandler(registryRoute(url)), /outside the owned root/u);
  assert.equal(registryContinued, 1, "foreign registry storage must block browser POST before transmission");
  assert.equal(registryAborted, 2);
  state.inspect[service].Mounts[0].Source = path.join(owner.data, "service-data");
  state.inspect[service].Mounts[1].RW = true;
  await assert.rejects(bareHandler(registryRoute(directRegistryUrl)), /config mount.*read-only/u);
  state.inspect[service].Mounts[1].RW = false;
  state.inspect[service].Mounts[1].Source = existing;
  await assert.rejects(bareHandler(registryRoute(indirectRegistryUrl)), /config mount.*read-only/u);
  state.inspect[service].Mounts[1].Source = owner.config;
  state.inspect[service].Mounts.push({ Type: "bind", Source: await realpath(tmpdir()), Destination: "/extra", RW: true });
  await assert.rejects(bareHandler(registryRoute(directRegistryUrl)), /additional or missing delivery mounts/u);
  state.inspect[service].Mounts.pop();
  state.inspect[service].NetworkSettings.Networks = { foreign: { NetworkID: network } };
  await assert.rejects(bareHandler(registryRoute(indirectRegistryUrl)), /outside its owned network/u);
  state.inspect[service].NetworkSettings.Networks = networks;
  assert.equal(registryContinued, 1, "untrusted registry state must never reach the backend");
  assert.equal(registryAborted, 6);
  video = await prepareDogfoodVideo({ env, run });
  assert.equal(path.dirname(await realpath(video.outputDir)), await realpath(tmpdir()));
  assert.notEqual(path.dirname(video.outputDir), owner.root);
  assert.ok(video.scratch.startsWith(owner.artifacts + path.sep));
  const clip = path.join(video.scratch, "clip.webm");
  await writeFile(clip, "test clip", { flag: "wx" });
  let encoderCalls = 0;
  const encoder = async (command, args) => {
    encoderCalls += 1;
    assert.equal(command, "ffmpeg");
    assert.equal(args[0], "-n");
    assert.equal(args.at(-1), video.outputFile);
    await writeFile(args.at(-1), "unique video", { flag: "wx" });
  };
  await concatDogfoodVideo(video, [clip], { run: encoder });
  await assert.rejects(concatDogfoodVideo(video, [clip], { run: encoder }), /already exists/u);
  assert.equal(encoderCalls, 1);
  withOwnedDockerMutation(() => {
    state.containers.push(ext);
    state.names[`${owner.project}-youtrack-ext-1`] = ext;
    state.labels[ext] = labels;
  }, { env, run });
  state.inspect[ext] = track(ext, "yt-ext", owner.ports.ytExt);
  assert.equal(verifyDogfoodTarget(video, "youtrack-ext").id, ext);
  assert.equal(verifyDogfoodUrl(video, `http://127.0.0.1:${owner.ports.service}/mcp`).id, service);
  assert.throws(() => verifyDogfoodUrl(video, "http://127.0.0.1:1/mcp"), /port is not owned/u);
  let writes = 0;
  const mcp = guardDogfoodMcp({ callTool: async () => { writes += 1; } }, video);
  await mcp.callTool({ name: "spec_patch" });
  assert.equal(writes, 1);
  state.inspect[service].Mounts[0].Source = await realpath(tmpdir());
  await assert.rejects(mcp.callTool({ name: "spec_patch" }), /outside the owned root/u);
  assert.equal(writes, 1);
  state.inspect[service].Mounts[0].Source = path.join(owner.data, "service-data");
  let handler, continued = false, aborted = false;
  await protectDogfoodBrowser({ route: async (_pattern, fn) => { handler = fn; } }, video);
  const route = (url) => ({ request: () => ({ method: () => "POST", url: () => url }),
    continue: async () => { continued = true; }, abort: async () => { aborted = true; } });
  await handler(route(`http://127.0.0.1:${owner.ports.ytExt}/api/issues`));
  assert.equal(continued, true);
  continued = false;
  state.inspect[ext].Mounts[0].Source = await realpath(tmpdir());
  await assert.rejects(handler(route(`http://127.0.0.1:${owner.ports.ytExt}/api/issues`)), /YouTrack data mount/u);
  assert.equal(aborted, true);
  assert.equal(continued, false, "browser POST must not reach YouTrack with a foreign data mount");
  state.inspect[ext] = track(ext, "yt-ext", owner.ports.ytExt);
  aborted = false;
  await assert.rejects(handler(route("http://example.invalid/api/issues")), /outside the owned contour/u);
  assert.equal(aborted, true);
  assert.equal(continued, false);
  let hook = 0;
  const admin = createYouTrackAdmin({ login: "demo", password: "demo", beforeMutation: () => { hook += 1; throw new Error("guarded"); } });
  await assert.rejects(admin.call("POST", "/api/issues", { body: {} }), /guarded/u);
  assert.equal(hook, 1);
  assert.deepEqual(cleanupOwnedContour({ env, run }), { outcome: "clean" });
  assert.equal(await readFile(video.outputFile, "utf8"), "unique video");
});
