import assert from "node:assert/strict";
import { test } from "node:test";
import { AuthError } from "../../src/service/auth.js";
import { IdpError } from "../../src/service/idps.js";
import { RepoError } from "../../src/service/repos.js";

test("service error types keep their established fields and extra-field policies", () => {
  for (const [Type, name] of [[AuthError, "AuthError"], [IdpError, "IdpError"], [RepoError, "RepoError"]]) {
    const e = new Type(403, "DENIED", "refused", { retryable: true, detail: "example" });
    assert.ok(e instanceof Error);
    assert.ok(e instanceof Type);
    assert.equal(e.name, name);
    assert.equal(e.message, "refused");
    assert.equal(e.status, 403);
    assert.equal(e.code, "DENIED");
    assert.equal(e.retryable, true);
    assert.equal(e.detail, Type === AuthError ? "example" : undefined);
    assert.equal(new Type(400, "X", "bad", { retryable: 1 }).retryable, false);
  }
  const auth = new AuthError(403, "DENIED", "refused", { status: 429, code: "RATE_LIMIT", retryable: true });
  assert.equal(auth.status, 429);
  assert.equal(auth.code, "RATE_LIMIT");
});