import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { runInNewContext } from "node:vm";

const dashboardSource = new URL("../../tools/spec-graph-app/widgets/spec-app/dashboard.js", import.meta.url);
const widgetPage = new URL("../../tools/spec-graph-app/widgets/spec-app/index.html", import.meta.url);
// These bytes were reviewed together with this SDK guard. A product change
// needs a fresh review; matching a newly changed checkout alone proves nothing.
const reviewedDashboardSha256 = "f79f80547a0582708b8237929bb83972751c6eec5d152896ce1057cee5874504";
const reviewedHandlerSha256 = "64011d72da4b7ffd3a8f24151491a89f8ee89f964fd486c738ad81df29605c10";
const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");
const safeId = /^[A-Za-z0-9][A-Za-z0-9._~-]{0,127}$/u;

function unverified(detail) {
  return Object.assign(new Error(`dashboard UI provisioning blocked: ${detail}`),
    { code: "DELIVERY_DASHBOARD_UI_TARGET_UNVERIFIED" });
}

/** Record the actual script responses, starting before the app page loads.
 * A frame navigation invalidates all responses from its previous document. */
export function watchDeliveryDashboardAssets(page, { expectedOrigin } = {}) {
  const generations = new WeakMap();
  const records = [];
  const generation = (frame) => generations.get(frame) ?? 0;
  const onNavigation = (frame) => generations.set(frame, generation(frame) + 1);
  const onResponse = (response) => {
    try {
      const request = response.request();
      if (request.resourceType() !== "script" || !new URL(response.url()).pathname.endsWith("/dashboard.js")) return;
      const frame = request.frame();
      const record = { frame, generation: generation(frame), url: response.url(), status: response.status() };
      record.body = response.body().then((bytes) => ({ bytes }), (error) => ({ error }));
      records.push(record);
    } catch {
      // Without a frame and response body there is no executable asset proof.
    }
  };
  page.on("framenavigated", onNavigation);
  page.on("response", onResponse);
  return {
    async prove(frame) {
      let origin;
      try {
        origin = new URL(expectedOrigin).origin;
        if (new URL(page.url()).origin !== origin || new URL(frame.url()).origin !== origin) throw new Error("origin mismatch");
      } catch {
        throw unverified("widget page origin is not the owned YouTrack endpoint");
      }
      const epoch = generation(frame);
      const marker = `__delivery_document_${randomUUID().replaceAll("-", "")}`;
      await frame.evaluate((name) => { Object.defineProperty(globalThis, name, { value: true }); }, marker);
      if (generation(frame) !== epoch) throw unverified("widget navigated while proving its source");
      const matching = records.filter((row) => row.frame === frame && row.generation === epoch);
      if (matching.length !== 1 || matching[0].status !== 200 || new URL(matching[0].url).origin !== origin) {
        throw unverified("widget script response is missing, ambiguous, or outside the owned YouTrack endpoint");
      }
      const [actual, expected, html] = await Promise.all([matching[0].body, readFile(dashboardSource), readFile(widgetPage, "utf8")]);
      if (generation(frame) !== epoch || actual.error || sha256(expected) !== reviewedDashboardSha256 || !actual.bytes.equals(expected)) {
        throw unverified("widget script differs from the reviewed source");
      }
      const inline = /<script>([\s\S]*?)<\/script>/u.exec(html.replace(/\r\n/gu, "\n"));
      if (!inline || sha256(inline[1]) !== reviewedHandlerSha256) throw unverified("reviewed widget handler is unavailable or changed");
      const sandbox = {};
      runInNewContext(expected.toString("utf8"), sandbox, { filename: "dashboard.js" });
      const fn = sandbox.SpecAppDashboard?.provisionDashboard;
      if (typeof fn !== "function") throw unverified("reviewed provisioning function is unavailable");
      return { marker, resourceUrl: matching[0].url, inline: inline[1], functionSource: String(fn),
        stillCurrent: () => generation(frame) === epoch };
    },
    stop() {
      page.off("framenavigated", onNavigation);
      page.off("response", onResponse);
    },
  };
}

/** The Node-side binding independently validates the exact SDK write. */
export function assertDeliveryDashboardSdkWrite({ method, url, body }, dashboardId) {
  assert.match(dashboardId, safeId, "invalid owned dashboard ID");
  assert.ok(typeof url === "string" && !url.includes("#") && !url.includes("\\"), "invalid SDK target");
  const target = url.split("?", 1)[0];
  const base = `dashboards/${dashboardId}`;
  if (method === "POST" && target === base) {
    assert.equal(body?.id, dashboardId, "dashboard body identifies a different dashboard");
    return;
  }
  if (method === "POST" && target === `${base}/widgets`) {
    assert.equal(body?.key, "spec-board", "unexpected dashboard widget");
    assert.ok(typeof body?.widget?.id === "string" && body.widget.id, "missing app widget ID");
    return;
  }
  if (method === "DELETE" && target.startsWith(`${base}/widgets/`) && safeId.test(target.slice(`${base}/widgets/`.length))) return;
  throw unverified("SDK write is not scoped to the dashboard created by this run");
}

/** Runs in the widget frame. Source checks, wrapper installation and the
 * programmatic button activation happen in one task on one DOM element. */
export function installGuardAndClickDashboard(button, proof) {
  const fail = (message) => { throw new Error(`dashboard UI provisioning blocked: ${message}`); };
  if (globalThis[proof.marker] !== true) fail("widget document changed");
  const scripts = Array.from(document.querySelectorAll("script[src]"));
  if (scripts.length !== 1 || scripts[0].src !== proof.resourceUrl) fail("widget script identity changed");
  const inline = Array.from(document.querySelectorAll("script:not([src])"));
  if (inline.length !== 1 || inline[0].textContent !== proof.inline) {
    fail("widget page handler differs from the reviewed source");
  }
  const api = globalThis.SpecAppDashboard;
  const original = api?.provisionDashboard;
  if (typeof original !== "function" || String(original) !== proof.functionSource) fail("unknown provisioning implementation");
  if (!button || !button.isConnected || button.disabled || typeof button.click !== "function") fail("provision button is unavailable");
  const binding = globalThis[proof.binding];
  if (typeof binding !== "function") fail("SDK authorization binding is unavailable");
  const base = `dashboards/${proof.dashboardId}`;
  let invoked = 0;
  const guarded = function (host, options) {
    invoked += 1;
    if (invoked !== 1 || typeof host?.fetchYouTrack !== "function") fail("unexpected SDK host");
    const sdk = host.fetchYouTrack;
    const proxy = { fetchYouTrack(url, init) {
      if (typeof url !== "string" || url.includes("#") || url.includes("\\")) fail("invalid SDK target");
      const path = url.split("?", 1)[0];
      const method = String(init?.method ?? "GET").toUpperCase();
      if (method === "GET" && (path === "admin/apps" || path === "dashboards" || path === "groups" || path === base)) {
        if (init && (typeof init !== "object" || Object.keys(init).some((key) => key !== "method") || init.body !== undefined)) {
          fail("unexpected SDK read options");
        }
        return sdk.call(host, url, init);
      }
      const widget = path.startsWith(`${base}/widgets/`) ? path.slice(`${base}/widgets/`.length) : "";
      const allowed = (method === "POST" && (path === base || path === `${base}/widgets`)) ||
        (method === "DELETE" && /^[A-Za-z0-9][A-Za-z0-9._~-]{0,127}$/u.test(widget));
      if (!allowed || !init || Object.keys(init).some((key) => key !== "method" && key !== "body")) fail("SDK write target is not owned");
      const body = init.body === undefined ? undefined : JSON.parse(JSON.stringify(init.body));
      const immutableInit = body === undefined ? { method } : { method, body };
      return Promise.resolve(binding({ method, url, body })).then(() => sdk.call(host, url, immutableInit));
    } };
    return original.call(api, proxy, options);
  };
  Object.defineProperty(api, "provisionDashboard", { value: guarded, writable: false, configurable: false });
  button.click();
  if (invoked !== 1) fail("reviewed handler did not invoke the protected SDK path");
}

/** The browser may relay Host API requests via postMessage, so route
 * interception alone cannot prove the target. The SDK receives a constrained
 * host, and a Node binding rechecks ownership immediately before each write. */
export async function clickDeliveryDashboardProvision(frame, { state, assetWatch, ownerCheck } = {}) {
  const id = state?.dashboardId;
  if (typeof id !== "string" || !safeId.test(id) || !assetWatch || typeof ownerCheck !== "function") {
    throw unverified("the widget SDK write target is not verified");
  }
  await ownerCheck(id);
  const proof = await assetWatch.prove(frame);
  const page = frame.page();
  const binding = `__delivery_sdk_${randomUUID().replaceAll("-", "")}`;
  await page.exposeBinding(binding, async (source, call) => {
    if (source.frame !== frame || state.dashboardId !== id) throw unverified("dashboard ownership changed");
    assertDeliveryDashboardSdkWrite(call, id);
    await ownerCheck(id);
    if (state.dashboardId !== id) throw unverified("dashboard ownership changed");
  });
  const handle = await frame.locator('[data-testid="dashboard-provision"]').elementHandle();
  if (!handle || !proof.stillCurrent()) throw unverified("widget document changed before activation");
  await handle.evaluate(installGuardAndClickDashboard, { ...proof, stillCurrent: undefined, binding, dashboardId: id });
}
