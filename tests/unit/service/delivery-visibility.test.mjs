import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { createServer } from "node:http";
import { test } from "node:test";
import { stableJson } from "../../../src/adapters/youtrack-projection.js";
import { encodeSnapshotBase64, YouTrackClient } from "../../../src/adapters/youtrack-store.js";
import { assertDemoAbsentFromMcp, assertPublishedDemo, readPublishedDelivery } from "../../helpers/delivery-visibility.mjs";

const project = "stgmt/alpha", spec = "delivery-demo-fixture", secret = "test-marker-secret-that-is-long-enough";
const key = `${project}::${spec}:US-1`;
function trackerFixture(present) {
  const snapshot = { schemaVersion: "BoardSnapshotV2", complete: true, page: null,
    nodes: present ? [{ project, specSlug: spec, canonicalId: `${spec}:US-1`, key }] : [], edges: [] };
  const sign = (marker) => ({ ...marker, signature: createHmac("sha256", secret).update(stableJson(marker), "utf8").digest("hex") });
  const scoped = sign({ schemaVersion: "BoardSnapshotV2", complete: true, fingerprint: "f", snapshotHash: "h",
    scope: { mode: "project", project }, snapshotGz: encodeSnapshotBase64(snapshot), cardIds: present ? { [key]: "SPEC-7" } : {} });
  const root = sign({ schemaVersion: "BoardSnapshotV2", complete: true, fingerprint: "f", snapshotHash: "h",
    snapshot, cardIds: present ? { [key]: "SPEC-7" } : {}, projects: [{ id: project, pointer: "SPEC-6" }] });
  const issue = (id, idReadable, specId, description = "") => ({ id, idReadable, description,
    customFields: [{ name: "SpecId", value: specId }] });
  return [issue("2-1", "SPEC-5", "SPEC:SYNC-STATE", `SPEC-SYNC-STATE\n${JSON.stringify(root)}`),
    issue("2-2", "SPEC-6", "SPEC:SYNC-STATE:project", `SPEC-SYNC-STATE\n${JSON.stringify(scoped)}`),
    ...(present ? [issue("2-3", "SPEC-7", key)] : [])];
}
const clientFor = (issues) => ({ listProjectIssues: async () => issues });
const domFor = (present) => ({ specs: present ? [spec] : [], cardIds: present ? [key] : [] });

test("demo visibility requires a slug and checks each published surface independently", async () => {
  const present = await readPublishedDelivery({ client: clientFor(trackerFixture(true)), project, markerSecret: secret });
  const absent = await readPublishedDelivery({ client: clientFor(trackerFixture(false)), project, markerSecret: secret });
  assertPublishedDemo({ spec, project, published: present, dom: domFor(true), present: true });
  assertPublishedDemo({ spec, project, published: absent, dom: domFor(false), present: false });
  assert.throws(() => assertPublishedDemo({ spec: null, project, published: absent, dom: domFor(false), present: false }), /concrete demo slug/u);
  for (const field of ["rootSnapshot", "projectSnapshot", "rootCardIds", "projectCardIds", "trackerCardIds"]) {
    assert.throws(() => assertPublishedDemo({ spec, project, published: { ...absent, [field]: present[field] }, dom: domFor(false), present: false }), /remains in/u, field);
  }
  assert.throws(() => assertPublishedDemo({ spec, project, published: absent, dom: { specs: [spec], cardIds: [] }, present: false }), /board spec filter/u);
  assert.throws(() => assertPublishedDemo({ spec, project, published: absent, dom: { specs: [], cardIds: [key] }, present: false }), /board cards/u);
  const bad = trackerFixture(true);
  bad[1].description = bad[1].description.replace('"complete":true', '"complete":false');
  await assert.rejects(readPublishedDelivery({ client: clientFor(bad), project, markerSecret: secret }), /project index is incomplete/u);
  assert.throws(() => assertDemoAbsentFromMcp({ spec: null, catalog: { ok: true, data: { specs: [] } }, board: { ok: true, data: { nodes: [] } } }), /concrete demo slug/u);
  assert.throws(() => assertDemoAbsentFromMcp({ spec, catalog: { ok: true, data: { specs: [] } }, board: { ok: true, data: {} } }), /return nodes/u);
});

test("published visibility reads signed markers and cards through the tracker HTTP client", async (t) => {
  let rows = trackerFixture(true), requests = 0;
  const server = createServer((request, response) => {
    requests += 1;
    if (request.method !== "GET" || request.headers.authorization !== "Bearer fixture-token" ||
        !request.url.startsWith("/api/issues?query=project:") || !request.url.includes("$top=1000")) {
      response.writeHead(400).end();
      return;
    }
    response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(rows));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve())));
  const client = new YouTrackClient({ host: `http://127.0.0.1:${server.address().port}`, token: "fixture-token" });
  const before = await readPublishedDelivery({ client, project, markerSecret: secret });
  assertPublishedDemo({ spec, project, published: before, dom: domFor(true), present: true });
  assert.throws(() => assertPublishedDemo({ spec, project, published: before, dom: domFor(true), present: false }), /remains in/u);
  rows = trackerFixture(false);
  const after = await readPublishedDelivery({ client, project, markerSecret: secret });
  assertPublishedDemo({ spec, project, published: after, dom: domFor(false), present: false });
  assert.equal(requests, 2);
});

test("tracker pagination must return every page as an array before absence is trusted", async (t) => {
  const firstPage = [...trackerFixture(false), ...Array.from({ length: 998 }, (_, index) => ({
    id: `3-${index}`, idReadable: `OTHER-${index}`, description: "", customFields: [],
  }))];
  const lastPage = [{ id: "2-3", idReadable: "SPEC-7", description: "",
    customFields: [{ name: "SpecId", value: key }] }];
  let mode = "complete";
  const skips = [];
  const server = createServer((request, response) => {
    const url = new URL(request.url, "http://localhost");
    const skip = url.searchParams.get("$skip");
    skips.push(skip);
    const page = mode === "invalid-first" ? { error: "malformed first page" }
      : skip === "0" ? firstPage
      : mode === "invalid-last" ? { error: "malformed second page" } : lastPage;
    response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(page));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve())));
  const client = new YouTrackClient({ host: `http://127.0.0.1:${server.address().port}`, token: "fixture-token" });

  const issues = await client.listProjectIssues("SPEC");
  assert.equal(issues.length, 1001);
  assert.deepEqual(skips, ["0", "1000"]);
  const published = await readPublishedDelivery({ client, project, markerSecret: secret });
  assert.throws(() => assertPublishedDemo({ spec, project, published, dom: domFor(false), present: false }), /YouTrack cards/u,
    "a demo card on the second page must not disappear from the readback");

  mode = "invalid-last";
  await assert.rejects(client.listProjectIssues("SPEC"), { code: "YOUTRACK_INVALID_ISSUE_PAGE" });
  await assert.rejects(readPublishedDelivery({ client, project, markerSecret: secret }), /offset 1000.*not an array/u);
  mode = "invalid-first";
  await assert.rejects(client.listProjectIssues("SPEC"), /offset 0.*not an array/u);
});
