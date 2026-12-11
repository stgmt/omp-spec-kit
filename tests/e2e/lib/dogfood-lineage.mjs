import assert from "node:assert/strict";

/** The real committed graph must contain the same cross-spec chain that the
 * browser lineage regression exercises. No UI assertion can stand in for it. */
export function assertDogfoodLineage(board, specs) {
  assert.equal(board?.complete, true, "lineage board must be complete");
  assert.equal(board?.page, null, "lineage board must not be paged");
  const ids = new Set((board.nodes ?? []).map((node) => node.canonicalId));
  const expectedNodes = [`${specs.roadmap}:ROADMAP`, `${specs.roadmap}:TASK-1`, `${specs.roadmap}:TASK-2`,
    `${specs.existing}:FR-1`, `${specs.created}:FR-1`, `${specs.created}:TASK-1`];
  for (const id of expectedNodes) assert.ok(ids.has(id), `lineage node missing: ${id}`);
  const edges = board.edges ?? [];
  const edge = (from, to, type) => assert.ok(edges.some((row) => row.from === from && row.to === to && row.type === type),
    `lineage edge missing: ${from} ${type} ${to}`);
  edge(`${specs.roadmap}:ROADMAP`, `${specs.roadmap}:TASK-1`, "CONTAINS");
  edge(`${specs.roadmap}:ROADMAP`, `${specs.roadmap}:TASK-2`, "CONTAINS");
  edge(`${specs.roadmap}:TASK-1`, `${specs.existing}:FR-1`, "IMPLEMENTS");
  edge(`${specs.roadmap}:TASK-2`, `${specs.created}:FR-1`, "IMPLEMENTS");
  edge(`${specs.created}:TASK-1`, `${specs.created}:FR-1`, "IMPLEMENTS");
}

/** Match the widget's separate upstream/downstream walks over one signed
 * snapshot. Comparing the full set catches any unrelated highlighted node. */
export function assertExactLeafLineage({ state, snapshot, project, canonicalId }) {
  assert.equal(snapshot?.complete, true, "lineage snapshot must be complete");
  assert.equal(snapshot?.page, null, "lineage snapshot must be unpaged");
  assert.ok(Array.isArray(snapshot.nodes) && Array.isArray(snapshot.edges), "lineage snapshot must contain nodes and edges");
  const nodes = snapshot.nodes.filter((node) => node.project === project);
  const byCanonical = new Map();
  for (const node of nodes) {
    assert.ok(typeof node.canonicalId === "string" && typeof node.key === "string" && node.key, "snapshot node identity is missing");
    assert.ok(!byCanonical.has(node.canonicalId), `ambiguous snapshot node: ${node.canonicalId}`);
    byCanonical.set(node.canonicalId, node.key);
  }
  const focus = byCanonical.get(canonicalId);
  assert.ok(focus, `lineage focus missing: ${canonicalId}`);
  const outgoing = new Map(), incoming = new Map();
  for (const edge of snapshot.edges) {
    // compactSnapshot omits project when both endpoints inherit it from
    // their owning nodes. Explicitly foreign edges must remain excluded.
    if (edge.project !== undefined && edge.project !== project) continue;
    const from = byCanonical.get(edge.from), to = byCanonical.get(edge.to);
    if (!from || !to) continue;
    if (!outgoing.has(from)) outgoing.set(from, []);
    if (!incoming.has(to)) incoming.set(to, []);
    outgoing.get(from).push(to);
    incoming.get(to).push(from);
  }
  const walk = (neighbors) => {
    const visited = new Set(), queue = [focus];
    while (queue.length && visited.size < 200) {
      for (const next of neighbors.get(queue.shift()) ?? []) {
        if (next === focus || visited.has(next)) continue;
        visited.add(next);
        queue.push(next);
      }
    }
    return visited;
  };
  const expected = [...new Set([...walk(outgoing), ...walk(incoming)])].sort();
  assert.ok(Array.isArray(state?.lit), "observed highlighted nodes are missing");
  assert.deepEqual([...state.lit].sort(), expected, "leaf hover highlighted a wrong node set");
  return expected;
}
