import { registerSpecEnforcement } from "../enforcement/adapter.js";
import { registerSetupWarning } from "../enforcement/setup-warning.js";

export const PLUGIN_VERSION = "3.9.0";
export const SCHEMA_VERSION = "1";

// OMP 18.0.11 extension contract pinned at the active release runtime
// 33cc6b9a043a74e00a157e72ca909272796d8461.
// All 9 tools are served strictly through MCP.
// This extension registers ZERO direct tools: it registers the fail-closed
// .specs access gate (which also injects the session's Git identity) and the
// setup diagnostic.
export default function ompSpecKitExtension(pi) {
  pi.setLabel("OMP Spec Kit");
  // Resolve the workspace identity per call from this session's cwd.
  registerSpecEnforcement(pi);
  // The diagnostic is evaluated against the same session workspace.
  registerSetupWarning(pi, { root: () => (typeof pi?.cwd === "string" ? pi.cwd : process.cwd()), env: process.env });
}
