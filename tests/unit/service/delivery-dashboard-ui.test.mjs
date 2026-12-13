import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { readFile } from "node:fs/promises";
import { createContext, runInContext } from "node:vm";
import { test } from "node:test";
import { assertDeliveryDashboardSdkWrite, clickDeliveryDashboardProvision, watchDeliveryDashboardAssets } from "../../helpers/delivery-dashboard-ui.mjs";

const source = await readFile(new URL("../../../tools/spec-graph-app/widgets/spec-app/dashboard.js", import.meta.url));
const html = (await readFile(new URL("../../../tools/spec-graph-app/widgets/spec-app/index.html", import.meta.url), "utf8")).replace(/\r\n/gu, "\n");
const inline = /<script>([\s\S]*?)<\/script>/u.exec(html)[1];
const origin = "http://127.0.0.1:38881";
const scriptUrl = `${origin}/api/app/spec/dashboard.js`;

function fixture({ foreign = false, changedAsset = false, changedHandler = false, extraScript = false, navigation = false, foreignFrame = false } = {}) {
  const page = new EventEmitter(), writes = [], reads = [], approvals = [];
  const dashboard = { id: "own-1", name: "Spec Stack", widgets: [],
    readSharingSettings: { permittedGroups: [{ id: "all", name: "All Users" }] },
    updateSharingSettings: { permittedGroups: [], permittedUsers: [] } };
  const host = { async fetchYouTrack(url, init = {}) {
    const method = init.method ?? "GET";
    if (method !== "GET") {
      writes.push({ url, method, body: init.body });
      if (url === "dashboards/own-1/widgets") dashboard.widgets.push({ id: "embed-1", key: "spec-board", width: 12, widget: { id: "widget-1" } });
      return {};
    }
    reads.push(url);
    if (url.startsWith("admin/apps?")) return [{ name: "spec-graph-app", widgets: [{ id: "widget-1", key: "spec-board" }] }];
    if (url.startsWith("dashboards?")) return foreign ? [{ id: "foreign-1", name: "Spec Stack" }, dashboard] : [dashboard];
    if (url.startsWith("dashboards/own-1?")) return dashboard;
    if (url.startsWith("dashboards/foreign-1?")) return { id: "foreign-1", name: "Spec Stack", widgets: [] };
    if (url.startsWith("groups?")) return [{ id: "all", name: "All Users" }];
    throw new Error(`unexpected mock SDK read: ${url}`);
  } };
  const sandbox = createContext({ URL, setTimeout, clearTimeout, console });
  runInContext(source.toString("utf8"), sandbox);
  const button = { isConnected: true, disabled: false, clicks: 0, click() {
    this.clicks += 1;
    sandbox.pending = sandbox.SpecAppDashboard.provisionDashboard(host);
  } };
  sandbox.document = { querySelectorAll(selector) {
    if (selector === "script[src]") return extraScript ? [{ src: scriptUrl }, { src: `${origin}/unknown.js` }] : [{ src: scriptUrl }];
    if (selector === "script:not([src])") return [{ textContent: changedHandler ? `${inline}/*changed*/` : inline }];
    throw new Error(`unexpected selector: ${selector}`);
  } };
  const evaluate = (fn, ...args) => {
    sandbox.args = args;
    return runInContext(`(${String(fn)})(...args)`, sandbox);
  };
  const frame = { page: () => page, url: () => `${origin}/widget/spec-app`, evaluate,
    locator: () => ({ elementHandle: async () => {
      if (navigation) page.emit("framenavigated", frame);
      return { evaluate: (fn, arg) => evaluate(fn, button, arg) };
    } }) };
  page.url = () => `${origin}/app/spec-graph-app/spec-app`;
  page.exposeBinding = async (name, fn) => { sandbox[name] = (call) => fn({ frame: foreignFrame ? {} : frame }, call); };
  const assetWatch = watchDeliveryDashboardAssets(page, { expectedOrigin: origin });
  page.emit("framenavigated", frame);
  page.emit("response", { request: () => ({ resourceType: () => "script", frame: () => frame }),
    url: () => scriptUrl, status: () => 200, body: async () => changedAsset ? Buffer.from("unknown") : source });
  return { page, frame, sandbox, host, button, dashboard, writes, reads, approvals, assetWatch,
    options: { state: { dashboardId: "own-1" }, assetWatch, ownerCheck: async (id) => approvals.push(id) } };
}

test("actual widget creates a board only on the owned dashboard through the SDK guard", async () => {
  const f = fixture();
  try {
    await clickDeliveryDashboardProvision(f.frame, f.options);
    const result = await f.sandbox.pending;
    assert.equal(result.ok, true);
    assert.equal(f.button.clicks, 1);
    assert.deepEqual(f.writes.map(({ url, method }) => ({ url, method })), [{ url: "dashboards/own-1/widgets", method: "POST" }]);
    assert.deepEqual(f.approvals, ["own-1", "own-1"], "owner check runs before activation and before the SDK write");
    assert.equal(f.dashboard.widgets.length, 1);
  } finally { f.assetWatch.stop(); }
});

test("foreign dashboard selected after precheck is refused before any SDK write", async () => {
  const f = fixture({ foreign: true });
  try {
    await clickDeliveryDashboardProvision(f.frame, f.options);
    await assert.rejects(f.sandbox.pending, /SDK write target is not owned/u);
    assert.equal(f.button.clicks, 1);
    assert.equal(f.reads.some((url) => url.startsWith("dashboards/foreign-1?")), false);
    assert.deepEqual(f.writes, []);
  } finally { f.assetWatch.stop(); }
});

test("unknown script, changed handler, extra script, or navigation blocks before the click", async () => {
  for (const options of [{ changedAsset: true }, { changedHandler: true }, { extraScript: true }, { navigation: true }]) {
    const f = fixture(options);
    try {
      await assert.rejects(clickDeliveryDashboardProvision(f.frame, f.options), /dashboard UI provisioning blocked/u);
      assert.equal(f.button.clicks, 0);
      assert.deepEqual(f.writes, []);
    } finally { f.assetWatch.stop(); }
  }
});

test("the SDK write is blocked when the callback is from another frame or ownership changes", async () => {
  for (const options of [{ foreignFrame: true }, {}]) {
    const f = fixture(options);
    if (!options.foreignFrame) {
      let calls = 0;
      f.options.ownerCheck = async () => { if (++calls === 2) f.options.state.dashboardId = "foreign-1"; };
    }
    try {
      await clickDeliveryDashboardProvision(f.frame, f.options);
      await assert.rejects(f.sandbox.pending, /dashboard ownership changed/u);
      assert.deepEqual(f.writes, []);
    } finally { f.assetWatch.stop(); }
  }
});

test("Node binding accepts only owned dashboard writes with matching body", () => {
  const ok = (method, url, body) => assertDeliveryDashboardSdkWrite({ method, url, body }, "own-1");
  assert.doesNotThrow(() => ok("POST", "dashboards/own-1", { id: "own-1" }));
  assert.doesNotThrow(() => ok("POST", "dashboards/own-1/widgets", { key: "spec-board", widget: { id: "app-widget" } }));
  assert.doesNotThrow(() => ok("DELETE", "dashboards/own-1/widgets/embed-1"));
  for (const [method, url, body] of [
    ["POST", "dashboards", { name: "Spec Stack" }],
    ["POST", "dashboards/foreign-1/widgets", { key: "spec-board", widget: { id: "app-widget" } }],
    ["POST", "dashboards/own-1", { id: "foreign-1" }],
    ["DELETE", "dashboards/own-1/widgets/../foreign-1"],
    ["POST", "dashboards/own-1/widgets", { key: "another-widget", widget: { id: "app-widget" } }],
  ]) assert.throws(() => ok(method, url, body));
});
