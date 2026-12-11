import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { TOOL_CONTRACTS } from "../../src/adapters/tool-contracts.js";
import { REPO_CONTRACTS } from "../../src/service/ops/repos.js";
import { createDispatcher } from "../../src/service/dispatch.js";
import { scopeFromContext } from "../../src/service/scope.js";

const ONE = "acme/one";
const TWO = "acme/two";
const REPO_ONE = "https://github.com/acme/one.git";
const REPO_TWO = "https://github.com/acme/two.git";

function success(operation) {
  return { schemaVersion: "spec-kernel@2", requestId: null, operation, ok: true, graph: null, page: null, data: { served: true }, error: null, diagnostics: [], provenance: null };
}

function dispatcherFor(bindings) {
  const seen = [];
  const dispatcher = createDispatcher({
    mounts: {
      requireConfigured: () => {},
      requireRepoReady: () => {},
      bindingFor: (project) => bindings[project] ?? null,
      serviceFor: (project) => ({
        runQuery: async (operation) => {
          seen.push(project);
          return success(operation);
        },
      }),
    },
    serviceContracts: TOOL_CONTRACTS,
  });
  return { dispatcher, seen };
}

function context(scopes = [ONE, TWO]) {
  const ctx = { role: "owner", scopes, identity: { login: "alice" }, defaultScope: null };
  return { ...ctx, scope: scopeFromContext(ctx) };
}

const call = (dispatcher, args, scopes) => dispatcher.callTool({ tool: "spec_catalog", args: { schemaVersion: "spec-kernel@2", view: "specs", ...args }, ctx: context(scopes) });

describe("hosted dispatch selects a project by gitRepository", () => {
  it("resolves exactly one active binding in the caller scope", async () => {
    const { dispatcher, seen } = dispatcherFor({ [ONE]: { repoUrl: REPO_ONE }, [TWO]: { repoUrl: REPO_TWO } });
    const result = await call(dispatcher, { gitRepository: "github.com/acme/one" });
    assert.equal(result.envelope.ok, true, JSON.stringify(result.envelope.error));
    assert.equal(result.project, ONE);
    assert.equal(result.projectSource, "gitRepository");
    assert.deepEqual(seen, [ONE]);
  });

  it("fails closed when nothing matches", async () => {
    const { dispatcher, seen } = dispatcherFor({ [ONE]: { repoUrl: REPO_ONE } });
    const result = await call(dispatcher, { gitRepository: "github.com/acme/unknown" });
    assert.equal(result.envelope.ok, false);
    assert.equal(result.envelope.error.code, "GIT_REPOSITORY_NOT_FOUND");
    assert.deepEqual(seen, []);
  });

  it("fails closed when two authorized bindings match", async () => {
    const { dispatcher, seen } = dispatcherFor({ [ONE]: { repoUrl: REPO_ONE }, [TWO]: { repoUrl: REPO_ONE } });
    const result = await call(dispatcher, { gitRepository: "github.com/acme/one" });
    assert.equal(result.envelope.ok, false);
    assert.equal(result.envelope.error.code, "GIT_REPOSITORY_AMBIGUOUS");
    assert.deepEqual(seen, []);
  });

  it("verifies an explicit project against the repository identity", async () => {
    const { dispatcher, seen } = dispatcherFor({ [ONE]: { repoUrl: REPO_ONE }, [TWO]: { repoUrl: REPO_TWO } });
    const mismatch = await call(dispatcher, { project: ONE, gitRepository: "github.com/acme/two" });
    assert.equal(mismatch.envelope.ok, false);
    assert.equal(mismatch.envelope.error.code, "GIT_REPOSITORY_NOT_FOUND");
    assert.deepEqual(seen, []);
    const match = await call(dispatcher, { project: TWO, gitRepository: "github.com/acme/two" });
    assert.equal(match.envelope.ok, true, JSON.stringify(match.envelope.error));
    assert.equal(match.project, TWO);
    assert.deepEqual(seen, [TWO]);
  });

  it("rejects a credential-bearing repository identity", async () => {
    const { dispatcher } = dispatcherFor({ [ONE]: { repoUrl: REPO_ONE } });
    const result = await call(dispatcher, { gitRepository: "https://user:secret@github.com/acme/one.git" });
    assert.equal(result.envelope.ok, false);
    assert.equal(result.envelope.error.code, "INVALID_REQUEST");
    assert.doesNotMatch(JSON.stringify(result), /secret/u);
  });

  it("rejects a blank explicit project before resolving a scope", async () => {
    let served = 0;
    const dispatcher = createDispatcher({
      mounts: {
        requireConfigured: () => {},
        requireRepoReady: () => {},
        bindingFor: () => null,
        serviceFor: () => {
          served += 1;
          return { runQuery: async (operation) => success(operation) };
        },
      },
      serviceContracts: TOOL_CONTRACTS,
    });
    const result = await call(dispatcher, { project: "   " });
    assert.equal(result.envelope.ok, false);
    assert.equal(result.envelope.error.code, "INVALID_REQUEST");
    assert.equal(result.envelope.error.parameter, "project");
    assert.equal(served, 0, "a blank project must not fall back to the session project");
  });

  it("keeps the owner preflight exemption closed when gitRepository is present", async () => {
    let served = 0;
    let wrapped = 0;
    const dispatcher = createDispatcher({
      mounts: {
        requireConfigured: () => {},
        requireRepoReady: () => {},
        bindingFor: (project) => (project === TWO ? { repoUrl: REPO_TWO } : null),
        serviceFor: () => {
          served += 1;
          return { runQuery: async (operation) => success(operation) };
        },
      },
      wrappers: {
        mcpPreflight: async () => {
          wrapped += 1;
          return { envelope: success("mcpPreflight") };
        },
      },
      serviceContracts: TOOL_CONTRACTS,
    });
    const ctx = context([ONE]);
    const result = await dispatcher.callTool({
      tool: "mcp_preflight",
      args: { schemaVersion: "spec-kernel@2", project: TWO, gitRepository: "github.com/acme/two" },
      ctx,
    });
    assert.equal(result.envelope.ok, false);
    assert.equal(result.envelope.error.code, "PROJECT_NOT_ALLOWED");
    assert.equal(served, 0);
    assert.equal(wrapped, 0, "an out-of-scope preflight must not reach the wrapper through gitRepository");
  });

  it("keeps registration free of repository routing", async () => {
    const dispatcher = createDispatcher({
      mounts: { requireConfigured: () => { throw new Error("must not configure"); }, serviceFor: () => { throw new Error("must not serve"); } },
      serviceOps: { specRepo: { listing: false, run: async () => ({ envelope: success("specRepo") }) } },
      serviceContracts: REPO_CONTRACTS,
    });
    const ctx = context([ONE]);
    const result = await dispatcher.callTool({
      tool: "spec_repo",
      args: { schemaVersion: "spec-kernel@2", action: "register", project: ONE, repoUrl: REPO_ONE, token: "x", gitRepository: "github.com/acme/one" },
      ctx,
    });
    assert.equal(result.envelope.ok, false);
    assert.equal(result.envelope.error.code, "INVALID_REQUEST");
  });
});
