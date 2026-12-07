import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { buildContextMessage } from "../../hosts/dsh/omp-spec-kit-dsh/lib/context.js";

function bound(overrides = {}) {
  return {
    root: "E:\\repos\\example",
    repository: "github.com/stgmt/example",
    project: "stgmt/example",
    source: "user",
    ...overrides,
  };
}

describe("DSH session context", () => {
  it("names the exact project argument and the tool prefix", () => {
    const text = buildContextMessage(bound());
    assert.match(text, /<omp-spec-kit>/u);
    assert.match(text, /mcp__omp-spec-kit__spec_catalog/u);
    assert.match(text, /"project": "stgmt\/example"/u);
    assert.match(text, /"gitRepository": "github.com\/stgmt\/example"/u);
    assert.match(text, /source: user/u);
    assert.doesNotMatch(text, /(?<!mcp__omp-spec-kit__)\bspec_patch\b/u);
  });

  it("falls back to gitRepository when only the origin is known", () => {
    const text = buildContextMessage(bound({ project: null, source: "none" }));
    assert.match(text, /"gitRepository": "github.com\/stgmt\/example"/u);
    assert.doesNotMatch(text, /"project": "stgmt\/example"/u);
  });

  it("uses PROJECT_REQUIRED when neither project nor origin is known", () => {
    const text = buildContextMessage(bound({ project: null, repository: null, source: "none" }));
    assert.match(text, /PROJECT_REQUIRED/u);
    assert.match(text, /spec-kit-bind owner\/project/u);
  });

  it("stays bounded in UTF-8 bytes, not characters", () => {
    const ascii = buildContextMessage(bound({ root: "E:\\" + "x".repeat(5000) }));
    assert.ok(Buffer.byteLength(ascii, "utf8") <= 4096);
    assert.ok(ascii.endsWith("..."));
    const cyrillic = buildContextMessage(bound({ root: "E:\\" + "я".repeat(3000) }));
    assert.ok(Buffer.byteLength(cyrillic, "utf8") <= 4096);
    assert.ok(cyrillic.endsWith("..."));
    assert.doesNotMatch(cyrillic, /\uFFFD/u);
  });
});