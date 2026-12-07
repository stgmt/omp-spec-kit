import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { TOOL_CONTRACTS } from "../../src/adapters/tool-contracts.js";
import { createDispatcher } from "../../src/service/dispatch.js";
import { scopeFromContext } from "../../src/service/scope.js";

describe("spec_patch archiveSpec dispatch", () => {
  it("forwards force to the kernel argument bag", async () => {
    let seen = null;
    const dispatcher = createDispatcher({
      mounts: {
        requireConfigured: () => {},
        requireRepoReady: () => {},
        serviceFor: () => ({
          runQuery: async (_operation, args) => {
            seen = args;
            return { ok: false, error: { code: "CAPTURED" } };
          },
        }),
      },
      serviceContracts: TOOL_CONTRACTS,
    });
    const ctx = { role: "owner", scopes: ["stgmt/tokenplan"], identity: { login: "alice" }, defaultScope: null };
    const response = await dispatcher.callTool({
      tool: "spec_patch",
      args: {
        schemaVersion: "spec-kernel@2",
        project: "stgmt/tokenplan",
        requestId: "archive-force-dispatch",
        intent: "archiveSpec",
        spec: "legacy-clock",
        reason: "archive legacy",
        force: true,
        dryRun: true,
      },
      ctx: { ...ctx, scope: scopeFromContext(ctx) },
    });
    assert.equal(seen?.force, true, `force must reach the kernel for archiveSpec: ${JSON.stringify(response)}`);
    assert.equal(seen?.intent, "archiveSpec");
  });
});
