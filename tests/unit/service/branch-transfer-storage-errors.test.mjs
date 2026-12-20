import assert from "node:assert/strict";
import { test } from "node:test";
import { createSpecBranchManager } from "../../../src/service/spec-branches.js";

test("transfer cancellation distinguishes an absent intent from an unavailable store", async () => {
  let status = "missing";
  let writes = 0;
  let lookups = 0;
  let checkouts = 0;
  const store = {
    getScopedAuthority: async (kind, scope) => {
      assert.equal(kind, "branch-transfer");
      assert.equal(scope.project, "fixture/project");
      assert.equal(scope.spec, "fixture");
      lookups += 1;
      return { status };
    },
    compareAndSetScopedAuthority: async () => { writes += 1; },
  };
  const mounts = {
    withProjectLock: async (_project, work) => work(async () => {}),
    ensureRepo: async () => ({ repoUrl: "fixture.git" }),
    worktreeFor: async () => { checkouts += 1; return { repoUrl: "fixture.git", cwd: "fixture", git: {} }; },
  };
  const manager = createSpecBranchManager({ mounts, identity: {}, store });
  const run = () => manager.run({
    args: { action: "cancelTransfer", spec: "fixture", topic: "feature", transferReviews: true },
    project: "fixture/project", requestId: "transfer-1", role: "owner", reviewer: "a".repeat(64),
  });

  const missing = await run();
  assert.equal(missing.error?.code, "BRANCH_TRANSFER_NOT_FOUND");
  assert.equal(missing.error?.retryable, false);

  status = "unavailable";
  const unavailable = await run();
  assert.equal(unavailable.error?.code, "BRANCH_TRANSFER_UNAVAILABLE");
  assert.equal(unavailable.error?.retryable, true);
  assert.equal(writes, 0, "neither lookup failure should change the stored transfer");
  assert.equal(lookups, 2);
  assert.equal(checkouts, 0, "a missing or unavailable intent must not require a checkout");
});
