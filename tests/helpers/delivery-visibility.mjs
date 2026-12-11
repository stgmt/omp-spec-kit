import assert from "node:assert/strict";
import { gunzipSync } from "node:zlib";
import { fieldValue } from "../../src/adapters/youtrack-projection.js";
import { parseMarker, YouTrackSyncStateStore } from "../../src/adapters/youtrack-store.js";

function validSlug(spec) {
  assert.ok(typeof spec === "string" && /^[a-z0-9]+(?:-[a-z0-9]+)*$/u.test(spec), "a concrete demo slug is required");
}

export function assertDemoAbsentFromMcp({ spec, catalog, board }) {
  validSlug(spec);
  assert.equal(catalog?.ok, true, "spec_catalog must succeed");
  assert.equal(board?.ok, true, "spec_graph must succeed");
  assert.ok(Array.isArray(catalog.data?.specs), "spec_catalog must return specs");
  assert.ok(Array.isArray(board.data?.nodes), "spec_graph must return nodes");
  assert.equal(board.data.complete, true, "spec_graph must be complete");
  assert.equal(board.data.page, null, "spec_graph must be unpaged");
  assert.ok(board.data.scope?.mode === "corpus" || (board.data.scope?.mode === "specifications" &&
    Array.isArray(board.data.scope.specSlugs) && board.data.scope.specSlugs.includes(spec)), "spec_graph must cover the demo slug");
  assert.ok(!catalog.data.specs.includes(spec), `demo ${spec} remains in the catalog`);
  assert.ok(!board.data.nodes.some((node) => node.specSlug === spec), `demo ${spec} remains in the MCP graph`);
}

function markerSnapshot(marker) {
  assert.equal(marker?.schemaVersion, "BoardSnapshotV2", "published marker has the wrong schema");
  assert.equal(marker.complete, true, "published marker is incomplete");
  const snapshot = marker.snapshot ?? (typeof marker.snapshotGz === "string"
    ? JSON.parse(gunzipSync(Buffer.from(marker.snapshotGz, "base64")).toString("utf8")) : null);
  assert.equal(snapshot?.schemaVersion, "BoardSnapshotV2", "published snapshot has the wrong schema");
  assert.equal(snapshot.complete, true, "published snapshot is incomplete");
  assert.equal(snapshot.page, null, "published snapshot is paginated");
  assert.ok(Array.isArray(snapshot.nodes) && Array.isArray(snapshot.edges), "published snapshot is missing nodes or edges");
  return snapshot;
}

// The existing store verifies the signature of the root and every indexed
// project pointer. Use one fetched issue list for that verification and for
// our readback, so the assertion does not combine different tracker reads.
export async function readPublishedDelivery({ client, project, markerSecret }) {
  const issues = await client.listProjectIssues("SPEC");
  assert.ok(Array.isArray(issues), "tracker issue listing is required");
  const store = new YouTrackSyncStateStore({ client: { listProjectIssues: async () => issues },
    projectId: "read-only", projectShortName: "SPEC", markerSecret });
  const root = await store.readCommitted();
  assert.equal(root.valid, true, "committed root marker is not signed or is missing");
  assert.equal(root.projectIndexComplete, true, "committed project index is incomplete");
  const indexed = root.projects.filter((entry) => entry.id === project);
  assert.equal(indexed.length, 1, `expected one committed pointer for ${project}`);
  const pointer = issues.filter((issue) => (issue.idReadable ?? issue.id) === indexed[0].pointer);
  assert.equal(pointer.length, 1, "committed project pointer is missing or ambiguous");
  const scoped = parseMarker(pointer[0].description);
  assert.equal(scoped?.scope?.mode, "project", "project pointer has the wrong scope");
  assert.equal(scoped.scope.project, project, "project pointer has the wrong project");
  assert.ok(root.cardIds && typeof root.cardIds === "object" && !Array.isArray(root.cardIds), "root card IDs are missing");
  assert.ok(scoped.cardIds && typeof scoped.cardIds === "object" && !Array.isArray(scoped.cardIds), "project card IDs are missing");
  return {
    rootSnapshot: markerSnapshot(root), projectSnapshot: markerSnapshot(scoped),
    rootCardIds: Object.keys(root.cardIds), projectCardIds: Object.keys(scoped.cardIds),
    trackerCardIds: issues.map((issue) => fieldValue(issue, "SpecId")).filter(Boolean),
  };
}

export function assertPublishedDemo({ spec, project, published, dom, present }) {
  validSlug(spec);
  assert.ok(typeof project === "string" && project.length > 0, "a project is required");
  assert.equal(typeof present, "boolean", "expected demo presence is required");
  const prefix = `${project}::${spec}:`;
  assert.ok(Array.isArray(dom?.specs) && Array.isArray(dom?.cardIds), "board DOM data is required");
  const surfaces = {
    "root snapshot": published.rootSnapshot.nodes.some((node) => node.project === project && node.specSlug === spec),
    "project snapshot": published.projectSnapshot.nodes.some((node) => node.project === project && node.specSlug === spec),
    "root card index": published.rootCardIds.some((id) => id.startsWith(prefix)),
    "project card index": published.projectCardIds.some((id) => id.startsWith(prefix)),
    "YouTrack cards": published.trackerCardIds.some((id) => id.startsWith(prefix)),
    "board spec filter": dom.specs.includes(spec),
    "board cards": dom.cardIds.some((id) => id.startsWith(prefix)),
  };
  for (const [surface, actual] of Object.entries(surfaces)) assert.equal(actual, present, `demo ${spec} ${present ? "missing from" : "remains in"} ${surface}`);
}
