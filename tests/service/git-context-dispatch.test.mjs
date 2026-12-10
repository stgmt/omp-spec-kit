import assert from "node:assert/strict";
import { test } from "node:test";
import { createDispatcher } from "../../src/service/dispatch.js";
import { RequestScope } from "../../src/service/scope.js";
import { REGISTRY_CONTRACTS } from "../../src/service/ops/registry.js";

const alpha = "stgmt/alpha";
const beta = "stgmt/beta";
const bindings = new Map([
  [alpha, { repoUrl: "https://github.com/example/alpha.git" }],
  [beta, { repoUrl: "git@github.com:example/beta.git" }],
]);
const mounts = {
  bindingFor: (project) => bindings.get(project),
  requireConfigured() {}, requireRepoReady() {}, async ensureProjectCorpus() {},
};
const dispatcher = createDispatcher({ mounts, wrappers: { catalog: async ({ project }) => ({ envelope: { ok: true, data: { project }, provenance: {} } }) } });
const ctx = { role: "reader", scope: new RequestScope({ projects: [alpha, beta], sessionProject: alpha }) };
const call = (args, context = ctx) => dispatcher.callTool({ tool: "spec_catalog", args: { view: "specs", ...args }, ctx: context });

test("Git identity selects an authorized repository without falling back to the default", async () => {
  const first = await call({ gitRepository: "github.com/example/alpha" });
  const second = await call({ gitRepository: "github.com/example/beta" });
  assert.equal(first.project, alpha);
  assert.equal(second.project, beta);
  const missing = await call({ gitRepository: "github.com/example/missing" });
  assert.equal(missing.envelope.error.code, "GIT_REPOSITORY_NOT_FOUND");
});

test("explicit project and Git identity must match within the authorized scope", async () => {
  const matched = await call({ project: beta, gitRepository: "github.com/example/beta" });
  assert.equal(matched.project, beta);
  const mismatch = await call({ project: alpha, gitRepository: "github.com/example/beta" });
  assert.equal(mismatch.envelope.error.code, "GIT_REPOSITORY_NOT_FOUND");
  const restricted = { role: "reader", scope: new RequestScope({ projects: [alpha], sessionProject: alpha }) };
  const forbidden = await call({ gitRepository: "github.com/example/beta" }, restricted);
  assert.equal(forbidden.envelope.error.code, "GIT_REPOSITORY_NOT_FOUND");
  const empty = await call({ project: "", gitRepository: "github.com/example/alpha" });
  assert.equal(empty.envelope.error.code, "INVALID_REQUEST");
  const invalid = await call({ gitRepository: "user:secret@example.com/repo" });
  assert.equal(invalid.envelope.error.code, "INVALID_REQUEST");
  assert.doesNotMatch(JSON.stringify(invalid), /secret/u);
});

test("an ambiguous Git identity is refused without choosing the default", async () => {
  bindings.set(beta, { repoUrl: "git@github.com:example/alpha.git" });
  try {
    const result = await call({ gitRepository: "github.com/example/alpha" });
    assert.equal(result.envelope.error.code, "GIT_REPOSITORY_AMBIGUOUS");
  } finally {
    bindings.set(beta, { repoUrl: "git@github.com:example/beta.git" });
  }
});

test("Git-scoped listings cannot broaden back to other authorized projects", async () => {
  const serviceOps = { specRegistry: { listing: true, run: async ({ ctx: current }) => ({ envelope: { ok: true, data: { projects: current.scope.projects }, provenance: {} } }) } };
  const service = createDispatcher({ mounts, serviceOps, serviceContracts: REGISTRY_CONTRACTS });
  const result = await service.callTool({ tool: "spec_registry", args: { gitRepository: "github.com/example/beta" }, ctx });
  assert.deepEqual(result.envelope.data.projects, [beta]);
});


test("owner preflight cannot use Git identity to inspect a project outside its scope", async () => {
  let calls = 0;
  const d = createDispatcher({ mounts, wrappers: { mcpPreflight: async ({ project }) => {
    calls += 1;
    return { envelope: { ok: true, data: { project }, provenance: {} } };
  } } });
  const owner = { role: "owner", scope: new RequestScope({ projects: [alpha], sessionProject: alpha }) };
  const denied = await d.callTool({ tool: "mcp_preflight", args: { project: beta, gitRepository: "github.com/example/beta" }, ctx: owner });
  assert.equal(denied.envelope.ok, false);
  assert.equal(denied.envelope.error?.code, "PROJECT_NOT_ALLOWED");
  assert.equal(calls, 0);
  const diagnosis = await d.callTool({ tool: "mcp_preflight", args: { project: beta }, ctx: owner });
  assert.equal(diagnosis.envelope.ok, true);
  assert.equal(diagnosis.project, beta);
  assert.equal(calls, 1);
});
