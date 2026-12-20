import assert from "node:assert/strict";
import { SERVICE_URL, YT_URL } from "../e2e/lib/compose.mjs";
import { protectOwnedBrowser, verifyOwnedEndpoint, verifyOwnedGitRepository } from "../e2e/lib/owned-contour.mjs";

/** Check every storage endpoint involved in a delivery write immediately
 * before the request, including the registry's Git backing repository. */
export function verifyDeliveryTargets({ env = process.env, run, project = "stgmt/alpha",
  serviceUrl = SERVICE_URL, youtrackUrl = YT_URL } = {}) {
  const options = run ? { env, run } : { env };
  const git = verifyOwnedGitRepository(project, options);
  const registry = verifyOwnedEndpoint("spec-registryd", options);
  const youtrack = verifyOwnedEndpoint("youtrack", options);
  assert.equal(registry.id, git.serviceContainerId, "registry container identity changed");
  assert.equal(serviceUrl, `http://127.0.0.1:${registry.port}`, "registry URL is outside the owned contour");
  assert.equal(youtrackUrl, `http://127.0.0.1:${youtrack.port}`, "YouTrack URL is outside the owned contour");
  return { registry, youtrack, git };
}

/** Wrap fetch once so each direct request and each retry is guarded. */
export function guardedDeliveryFetch({ request = globalThis.fetch, verify = verifyDeliveryTargets,
  serviceUrl = SERVICE_URL, youtrackUrl = YT_URL } = {}) {
  assert.equal(typeof request, "function");
  return async (input, init = {}) => {
    const method = String(init.method ?? input?.method ?? "GET").toUpperCase();
    if (!/^(?:GET|HEAD|OPTIONS)$/u.test(method)) {
      verify();
      const target = new URL(typeof input === "string" || input instanceof URL ? input : input.url);
      if (target.username || target.password || ![serviceUrl, youtrackUrl].includes(target.origin)) {
        throw new Error("delivery write target is outside the owned contour");
      }
    }
    return request(input, init);
  };
}

/** YouTrackClient funnels post/delete through request(), so the same guard
 * protects each dashboard write and retry without replacing the provisioner. */
export function guardDeliveryTracker(client, verify = verifyDeliveryTargets) {
  assert.equal(typeof client?.request, "function");
  const request = client.request.bind(client);
  client.request = (method, ...args) => {
    if (!/^(?:GET|HEAD|OPTIONS)$/u.test(String(method).toUpperCase())) verify();
    return request(method, ...args);
  };
  return client;
}

/** Every delivery page is registered for cleanup and guarded before use. */
export async function newDeliveryPage(world, browser, { guard = protectOwnedBrowser, verify = verifyDeliveryTargets } = {}) {
  const page = await browser.newPage();
  world.pages.push(page);
  await guard(page, { beforeMutation: verify });
  page.setDefaultTimeout(60_000);
  return page;
}

export { clickDeliveryDashboardProvision, watchDeliveryDashboardAssets } from "./delivery-dashboard-ui.mjs";

/** An existing app belongs to this suite only after its own successful upload
 * recorded that exact ID. Inventory errors and ambiguous names fail closed. */
export async function deliveryApp(admin, name, ownedId = null) {
  const apps = await admin.listApps();
  assert.ok(Array.isArray(apps), "app inventory is unavailable");
  const matches = apps.filter((app) => app?.name === name);
  assert.ok(matches.length <= 1, "app inventory is ambiguous; preserving existing apps");
  if (!matches.length) {
    assert.equal(ownedId, null, "the app created by this run disappeared");
    return null;
  }
  assert.ok(typeof ownedId === "string" && ownedId && matches[0].id === ownedId,
    "an app already exists without ownership proof; preserving it");
  return matches[0];
}

/** Inventory every dashboard page: an unreadable or ambiguous inventory is
 * never evidence that a named dashboard is absent or belongs to this run. */
export async function deliveryDashboard(client, name, ownedId = null) {
  const seen = new Set();
  const matches = [];
  const pageSize = 100;
  let complete = false;
  for (let skip = 0; skip < 10_000; skip += pageSize) {
    const page = await client.get(`/api/dashboards?fields=id,name&$top=${pageSize}&$skip=${skip}`);
    assert.ok(Array.isArray(page) && page.length <= pageSize, "dashboard inventory is unavailable or malformed");
    for (const row of page) {
      assert.ok(typeof row?.id === "string" && row.id && typeof row.name === "string" && !seen.has(row.id),
        "dashboard inventory has an invalid or duplicate ID");
      seen.add(row.id);
      if (row.name === name) matches.push(row);
    }
    if (page.length < pageSize) { complete = true; break; }
  }
  assert.ok(complete, "dashboard inventory exceeds the safe page limit");
  assert.ok(matches.length <= 1, "dashboard inventory is ambiguous; preserving existing dashboards");
  if (!matches.length) {
    assert.equal(ownedId, null, "the dashboard created by this run disappeared");
    return null;
  }
  assert.ok(typeof ownedId === "string" && ownedId && matches[0].id === ownedId,
    "a dashboard already exists without ownership proof; preserving it");
  return matches[0];
}

/** Run the actual provisioner, but authorize writes solely for an ID returned
 * by this run's successful dashboard creation. A raced or lost response never
 * grants ownership of somebody else's dashboard. */
export async function provisionOwnedDeliveryDashboard({ client, state, provision, name = "Spec Stack" }) {
  await deliveryDashboard(client, name, state.dashboardId ?? null);
  const request = client.request;
  client.request = async function (method, url, ...args) {
    if (!/^(?:GET|HEAD|OPTIONS)$/u.test(String(method).toUpperCase())) {
      const target = new URL(url, "http://delivery-fixture.invalid");
      if (String(method).toUpperCase() === "POST" && target.pathname === "/api/dashboards") {
        assert.equal(state.dashboardId ?? null, null, "a dashboard is already owned by this run");
        assert.equal(args[0]?.name, name, "unexpected dashboard creation");
        await deliveryDashboard(client, name);
        const created = await request.call(client, method, url, ...args);
        assert.ok(typeof created?.id === "string" && created.id && created.name === name,
          "dashboard creation did not return a usable ownership receipt");
        state.dashboardId = created.id;
        return created;
      }
      const match = /^\/api\/dashboards\/([^/]+)(?:\/|$)/u.exec(target.pathname);
      assert.ok(match && state.dashboardId && decodeURIComponent(match[1]) === state.dashboardId,
        "dashboard write has no ownership proof; preserving existing dashboards");
      await deliveryDashboard(client, name, state.dashboardId);
    }
    return request.call(client, method, url, ...args);
  };
  try {
    const result = await provision({ client, options: { name } });
    assert.ok(result?.ok && result.dashboardId === state.dashboardId,
      "provisioner did not return the dashboard created by this run");
    await deliveryDashboard(client, name, state.dashboardId);
    return result;
  } finally {
    client.request = request;
  }
}
