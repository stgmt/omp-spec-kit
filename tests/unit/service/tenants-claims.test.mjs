import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createClaimStore } from "../../../src/service/claims.js";

describe("claim store", () => {
  it("grants, renews, and releases a lease", () => {
    const claims = createClaimStore();
    const first = claims.claim({ project: "a/b", spec: "spec-x", holder: "alice", ttlMinutes: 30 });
    assert.equal(first.holder, "alice");
    assert.equal(typeof first.expiresAt, "string");
    const renewed = claims.claim({ project: "a/b", spec: "spec-x", holder: "alice", ttlMinutes: 5 });
    assert.equal(renewed.holder, "alice");
    const released = claims.release({ project: "a/b", spec: "spec-x", holder: "alice" });
    assert.equal(released.released, true);
    assert.equal(claims.get("a/b", "spec-x"), null);
  });

  it("refuses a second holder with CLAIM_HELD naming holder and expiry", () => {
    const claims = createClaimStore();
    claims.claim({ project: "a/b", spec: "spec-x", holder: "alice" });
    assert.throws(() => claims.claim({ project: "a/b", spec: "spec-x", holder: "bob" }), (error) => {
      assert.equal(error.code, "CLAIM_HELD");
      assert.equal(error.holder, "alice");
      assert.equal(typeof error.expiresAt, "string");
      return true;
    });
  });

  it("expires leases without manual action and refuses foreign release", () => {
    const claims = createClaimStore();
    claims.claim({ project: "a/b", spec: "spec-x", holder: "alice", ttlMinutes: 1 });
    const record = claims.get("a/b", "spec-x");
    record.expiresAtMs = Date.now() - 1;
    assert.equal(claims.get("a/b", "spec-x"), null);
    claims.claim({ project: "a/b", spec: "spec-y", holder: "alice" });
    const foreign = claims.release({ project: "a/b", spec: "spec-y", holder: "bob" });
    assert.equal(foreign.released, false);
    assert.equal(foreign.reason, "CLAIM_HELD");
  });
});
