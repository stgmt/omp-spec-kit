#!/usr/bin/env node
/**
 * Regression: the committed, cross-spec ROADMAP -> milestone -> FR <- task
 * chain must light transitively, including wires and the negative leaf case.
 * Run after dogfood-video.mjs and before cleanup, using the same owned contour.
 */
import assert from "node:assert/strict";
import { chromium } from "playwright-core";
import { browserLogin } from "./lib/browser.mjs";
import { ADMIN_PASSWORD } from "./lib/bootstrap.mjs";
import { EXT_USERS, EXT_YT_HOST_URL } from "./lib/idp-fixture.mjs";
import { createYouTrackAdmin } from "./lib/youtrack.mjs";
import { dogfoodFixtureSlugs, openDogfoodContour, protectDogfoodBrowser, verifyDogfoodUrl } from "./lib/dogfood-video-context.mjs";
import { assertDogfoodLineage, assertExactLeafLineage } from "./lib/dogfood-lineage.mjs";
import { YouTrackClient } from "../../src/adapters/youtrack-store.js";
import { cardKey, digest } from "../../src/adapters/youtrack-projection.js";
import { readPublishedDelivery } from "../helpers/delivery-visibility.mjs";

async function litState(widget) {
  return widget.evaluate(() => ({
    lit: [...document.querySelectorAll(".node-card.highlighted-upstream, .node-card.highlighted-downstream")].map((c) => c.dataset.id),
    wires: [...document.querySelectorAll(".flow-wire.active")].map((w) => w.dataset.src + " -> " + w.dataset.tgt),
  }));
}

async function currentMiaPassword(context) {
  for (const password of [EXT_USERS.mia.password + "b", EXT_USERS.mia.password]) {
    verifyDogfoodUrl(context, EXT_YT_HOST_URL);
    const auth = "Basic " + Buffer.from("mia:" + password).toString("base64");
    const response = await fetch(EXT_YT_HOST_URL + "/api/users/me?fields=login", { headers: { authorization: auth }, signal: AbortSignal.timeout(15_000) }).catch(() => null);
    if (response?.ok) return password;
  }
  throw new Error("the fixture user's current YouTrack password could not be verified");
}

async function main() {
  // Before browser, HTTP writes or credentials: verify container IDs, all
  // mounts, ports, network, Git repository and the run-owned manifest.
  const contour = openDogfoodContour();
  const specs = dogfoodFixtureSlugs(contour.owner.id);
  const q = (spec, id) => cardKey("acme/gamma", spec + ":" + id);
  const beforeMutation = (url) => verifyDogfoodUrl(contour, url);
  const dashboardName = "spec-board-lineage-" + contour.owner.id;
  let browser = null, admin = null, mia = null, miaUser = null, tokenId = null, dashboardId = null;
  const cleanupErrors = [];
  try {
    admin = createYouTrackAdmin({ login: "admin", password: ADMIN_PASSWORD, baseUrl: EXT_YT_HOST_URL, beforeMutation });
    miaUser = await admin.findUserByLogin("mia");
    assert.ok(miaUser, "user mia not found in the owned fixture");
    const ytServiceId = await admin.youtrackServiceId();
    const issued = await admin.createPermanentToken({ userId: miaUser.id, name: dashboardName, serviceIds: [ytServiceId] });
    assert.ok(typeof issued.id === "string" && issued.id.length > 0, "token creation returned no cleanup identity");
    tokenId = issued.id;
    const token = issued.token;
    mia = createYouTrackAdmin({ login: "mia", password: EXT_USERS.mia.password, baseUrl: EXT_YT_HOST_URL, beforeMutation });
    mia.call = ((orig) => (method, pathname, opts = {}) => orig(method, pathname, { ...opts, auth: "Bearer " + token }))(mia.call);

    // Verify the signed root and project snapshots, and the entire original
    // cross-spec path, before treating any DOM highlight as evidence.
    const published = await readPublishedDelivery({
      client: new YouTrackClient({ host: EXT_YT_HOST_URL, token }),
      project: "acme/gamma",
      markerSecret: digest("projection-marker:e2e-local-secrets-key-not-for-production"),
    });
    assertDogfoodLineage(published.rootSnapshot, specs);
    assertDogfoodLineage(published.projectSnapshot, specs);

    const dashboards = await mia.call("GET", "/api/dashboards?fields=id,name");
    assert.ok(Array.isArray(dashboards), "dashboard listing must be complete");
    assert.ok(!dashboards.some((entry) => entry.name === dashboardName), "fixture dashboard already exists; preserving it");
    const app = await admin.appByName("spec-graph-app");
    const boardWidget = (await admin.call("GET", "/api/admin/apps/" + app.id + "?fields=id,widgets(id,key)")).widgets.find((w) => w.key === "spec-board");
    assert.ok(boardWidget, "spec-board widget not registered");
    const dashboard = await mia.call("POST", "/api/dashboards?fields=id,name", { body: { name: dashboardName } });
    assert.ok(typeof dashboard?.id === "string" && dashboard.id.length > 0, "dashboard create returned no cleanup identity");
    dashboardId = dashboard.id;
    await mia.call("POST", "/api/dashboards/" + dashboardId + "/widgets?fields=id,x,y,width,height", {
      body: { key: "spec-board", widget: { id: boardWidget.id }, x: 0, y: 0, width: 12, height: 8 },
    });

    const password = await currentMiaPassword(contour);
    browser = await chromium.launch({ channel: "chrome", headless: true });
    const browserContext = await browser.newContext({ viewport: { width: 1600, height: 900 } });
    await protectDogfoodBrowser(browserContext, contour);
    const page = await browserContext.newPage();
    await browserLogin(page, "mia", password, EXT_YT_HOST_URL);
    await page.goto(EXT_YT_HOST_URL + "/dashboard?id=" + dashboardId, { waitUntil: "domcontentloaded" });
    let widget = null;
    const createdFr = q(specs.created, "FR-1");
    for (let i = 0; i < 40 && !widget; i++) {
      for (const frame of page.frames()) {
        if (await frame.locator('[data-id="' + createdFr + '"]').count().catch(() => 0)) { widget = frame; break; }
      }
      if (!widget) await page.waitForTimeout(800);
    }
    assert.ok(widget, "Spec Board does not contain the new fixture FR");
    const hover = async (id) => {
      await widget.locator('[data-id="' + id + '"]').first().hover();
      await page.waitForTimeout(1200);
      return litState(widget);
    };
    const roadmap = q(specs.roadmap, "ROADMAP");
    const milestone1 = q(specs.roadmap, "TASK-1");
    const milestone2 = q(specs.roadmap, "TASK-2");
    const existingFr = q(specs.existing, "FR-1");
    const createdTask = q(specs.created, "TASK-1");

    // FR-1: ROADMAP -> milestone -> FR <- implementation TASK.
    let state = await hover(createdFr);
    for (const id of [roadmap, milestone2, createdTask]) {
      assert.ok(state.lit.includes(id), "FR-1 hover must light " + id + ", lit=" + JSON.stringify(state.lit));
    }
    assert.ok(state.wires.includes(roadmap + " -> " + milestone2), "FR-1 hover must light the ROADMAP->TASK-2 wire");

    // ROADMAP: both distinct downstream FRs are reached via their milestones.
    state = await hover(roadmap);
    for (const id of [milestone1, milestone2, existingFr, createdFr]) {
      assert.ok(state.lit.includes(id), "ROADMAP hover must light " + id + ", lit=" + JSON.stringify(state.lit));
    }
    for (const wire of [roadmap + " -> " + milestone1, roadmap + " -> " + milestone2,
      milestone1 + " -> " + existingFr, milestone2 + " -> " + createdFr]) {
      assert.ok(state.wires.includes(wire), "ROADMAP hover must light wire " + wire + ", wires=" + JSON.stringify(state.wires));
    }

    // The new demo has additional legitimate FR->AC/scenario edges. The leaf
    // task must still light its FR without spilling into the unrelated
    // roadmap/milestone branch or the other specification.
    state = await hover(createdTask);
    assertExactLeafLineage({ state, snapshot: published.projectSnapshot, project: "acme/gamma",
      canonicalId: specs.created + ":TASK-1" });
    assert.ok(state.lit.includes(createdFr), "TASK-1 hover must light its FR");
    for (const unrelated of [roadmap, milestone1, milestone2, existingFr]) {
      assert.ok(!state.lit.includes(unrelated), "TASK-1 hover must not light unrelated " + unrelated);
    }
    assert.ok(!state.wires.some((wire) => wire.includes(roadmap) || wire.includes(milestone1) || wire.includes(milestone2)),
      "TASK-1 hover must not light roadmap wires");
    console.log("PASS spec-board-lineage: committed cross-spec lineage, wires and negative leaf");
  } finally {
    if (dashboardId && mia) {
      try { await mia.call("DELETE", "/api/dashboards/" + dashboardId, { expect: [200, 204] }); }
      catch (error) { cleanupErrors.push(error); }
    }
    if (tokenId && admin && miaUser) {
      try { await admin.revokePermanentToken({ userId: miaUser.id, tokenId }); }
      catch (error) { cleanupErrors.push(error); }
    }
    if (browser) {
      try { await browser.close(); } catch (error) { cleanupErrors.push(error); }
    }
    if (cleanupErrors.length) throw new AggregateError(cleanupErrors, "owned lineage fixture cleanup failed");
  }
}
await main();
