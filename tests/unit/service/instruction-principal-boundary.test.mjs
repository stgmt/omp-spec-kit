import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { createSpecService } from "../../../src/adapters/query-service.js";
import { createDispatcher } from "../../../src/service/dispatch.js";
import { instructionPrincipal } from "../../../src/service/instruction-context.js";
import { RequestScope } from "../../../src/service/scope.js";

test("instruction principal binds the authenticated login as well as identity provider and user id", () => {
  const alice = { idp: "example", identity: { userId: "same-id", login: "alice" } };
  const bob = { idp: "example", identity: { userId: "same-id", login: "bob" } };
  const anotherProvider = { ...alice, idp: "other" };
  assert.match(instructionPrincipal(alice), /^[a-f0-9]{64}$/u);
  assert.equal(instructionPrincipal(alice), instructionPrincipal(structuredClone(alice)));
  assert.notEqual(instructionPrincipal(alice), instructionPrincipal(bob));
  assert.notEqual(instructionPrincipal(alice), instructionPrincipal(anotherProvider));
  assert.equal(instructionPrincipal({ idp: "example", identity: { userId: "same-id" } }), null);
  assert.equal(instructionPrincipal({}), null);
});

test("hosted dispatcher refuses instruction delivery when its scope has no authenticated identity", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "instruction-dispatch-"));
  t.after(() => rm(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 }));
  const service = createSpecService(root);
  const secret = Buffer.alloc(32, 7);
  let options;
  const dispatcher = createDispatcher({ guideSecret: secret, mounts: {
    requireConfigured: () => {},
    serviceFor: () => ({ runQuery: async (...input) => { options = input[2]; return service.runQuery(...input); } }),
  } });
  const project = "team/project";
  const result = await dispatcher.callTool({ tool: "spec_catalog", args: { schemaVersion: "spec-kernel@2",
    project, view: "instruction", spec: "demo", documentKind: "USER_STORIES", entityKind: "USER_STORY",
    action: "create", clientContext: "caller" }, ctx: { role: "reader", scope: new RequestScope({ projects: [project] }) } });
  assert.equal(options?.guidePrincipal, null);
  assert.equal(options?.guideSecret, secret);
  assert.equal(result.envelope?.error?.code, "PATH_FORBIDDEN", JSON.stringify(result.envelope));
});
