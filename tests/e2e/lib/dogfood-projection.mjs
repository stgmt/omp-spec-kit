import assert from "node:assert/strict";
import { HttpBoardReader, HttpMcpClient, provisionLinkTypes } from "../../../scripts/spec-graph-sync.mjs";
import { YouTrackClient, YouTrackProjectionStore, YouTrackSyncStateStore } from "../../../src/adapters/youtrack-store.js";
import { YouTrackProjectionService, digest } from "../../../src/adapters/youtrack-projection.js";
import { verifyDogfoodUrl } from "./dogfood-video-context.mjs";

// Reuse the production projection adapters with a run-owned HTTP guard. The
// fresh video fixture has one project and needs no user's shared sync lock.
export async function projectDogfoodFixture({ context, trackerToken, registryToken, projectId }) {
  const trackerUrl = `http://127.0.0.1:${context.owner.ports.ytExt}`;
  const registryUrl = `http://127.0.0.1:${context.owner.ports.service}`;
  class GuardedTracker extends YouTrackClient {
    async request(method, apiPath, body) {
      if (!/^(?:GET|HEAD|OPTIONS)$/u.test(method)) verifyDogfoodUrl(context, trackerUrl + apiPath);
      return super.request(method, apiPath, body);
    }
  }
  class GuardedMcp extends HttpMcpClient {
    async callEnvelope(name, args) {
      verifyDogfoodUrl(context, registryUrl + "/mcp");
      return super.callEnvelope(name, args);
    }
  }
  verifyDogfoodUrl(context, trackerUrl);
  verifyDogfoodUrl(context, registryUrl);
  const client = new GuardedTracker({ host: trackerUrl, token: trackerToken });
  await provisionLinkTypes(client, { migrate: false });
  const state = new YouTrackSyncStateStore({ client, projectId, projectShortName: "SPEC",
    markerSecret: digest("projection-marker:e2e-local-secrets-key-not-for-production") });
  const mcp = new GuardedMcp({ baseUrl: registryUrl, token: registryToken, project: "acme/gamma" });
  const sourceReader = new HttpBoardReader({ client: mcp, projects: async () => ["acme/gamma"] });
  const tracker = new YouTrackProjectionStore({ client, projectId, projectShortName: "SPEC" });
  const result = await new YouTrackProjectionService({ sourceReader, tracker, syncState: state }).sync({ dryRun: false });
  assert.ok(["SYNCED", "SKIPPED"].includes(result.outcome), `fixture projection failed: ${result.outcome}`);
  return result;
}
