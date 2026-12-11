/**
 * Codex PreToolUse guard for specification access.
 *
 * Codex blocks a tool call on exit code 2 (reason on stderr). The hook must
 * never crash: a crash is treated as "proceed" by the host, so every internal
 * error is converted into a deny.
 *
 * Path policy always runs. MCP authoring is allowed only for
 * `mcp__<registryServer>__spec_*`, and only when config.toml declares the
 * registry as a streamable HTTP server (`url`), not a stdio `command`.
 *
 * Hosted calls receive the Git-bound project preference, or the workspace Git
 * identity when no preference exists, through `updatedInput`. Codex builds without input
 * rewriting deny calls that require injection rather than choosing a default.
 */
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { workspaceGitContext } from "../../enforcement/project-binding.js";
import { codexSupportsUpdatedInput } from "./caps.mjs";
import { toClassifierEvent } from "./normalize.mjs";

const MAX_STDIN_BYTES = 1024 * 1024;

// Codex 0.166 ignores exit code 2 when the hook also writes JSON, and a bare
// non-zero exit fails open. Older Codex (0.144) blocks on exit 2 and did not
// parse the JSON deny shape. Detect the managed CLI package version so both
// hosts get a blocking answer.
function supportsJsonDeny() {
  const root = process.env.CODEX_MANAGED_PACKAGE_ROOT;
  if (typeof root !== "string" || root.length === 0) return false;
  try {
    const version = JSON.parse(readFileSync(path.join(root, "package.json"), "utf8")).version;
    const [major, minor] = String(version).split(".").map((part) => Number(part));
    return major > 0 || (major === 0 && minor >= 166);
  } catch {
    return false;
  }
}

function deny(reason) {
  if (supportsJsonDeny()) {
    process.stdout.write(JSON.stringify({
      decision: "block",
      reason,
      hookSpecificOutput: {
        hookEventName: "PreToolUse",
        permissionDecision: "deny",
        permissionDecisionReason: reason,
      },
    }) + "\n");
    return;
  }
  try {
    process.stderr.write(`${reason}\n`);
  } catch {
    // fd 2 closed: the exit code still denies the call.
  }
  process.exitCode = 2;
}

/** Allow the call with replacement execution input (Codex >= 0.141.0). */
function allowWithInput(input, reason) {
  process.stdout.write(JSON.stringify({
    hookSpecificOutput: {
      hookEventName: "PreToolUse",
      permissionDecision: "allow",
      permissionDecisionReason: reason,
      updatedInput: input,
    },
  }) + "\n");
}

// A closed fd 2 emits an asynchronous stream error; without a listener the
// process exits 1 instead of denying with 2.
process.stderr.on("error", () => {});

function readJsonSafe(file) {
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return null;
  }
}

/** Minimal reader for one `[mcp_servers.<name>]` table in config.toml. */
export function readCodexServer(configToml, serverName) {
  const lines = String(configToml).split(/\r?\n/u);
  const header = `[mcp_servers.${serverName}]`;
  const start = lines.findIndex((line) => line.trim() === header);
  if (start < 0) return null;
  const table = {};
  for (const line of lines.slice(start + 1)) {
    const trimmed = line.trim();
    if (trimmed.startsWith("[")) break;
    const match = /^([A-Za-z0-9_]+)\s*=\s*(.+)$/u.exec(trimmed);
    if (match) table[match[1]] = match[2];
  }
  return table;
}

function parseTomlString(value) {
  if (typeof value !== "string") return null;
  const match = /^("(?:\\.|[^"\\])*"|'[^']*')\s*(?:#.*)?$/u.exec(value.trim());
  if (!match) return null;
  try { return match[1].startsWith("'") ? match[1].slice(1, -1) : JSON.parse(match[1]); }
  catch { return null; }
}

export function registryTransportIsRemote({ codexHome, serverName }) {
  try {
    const toml = readFileSync(path.join(codexHome, "config.toml"), "utf8");
    const table = readCodexServer(toml, serverName);
    if (table === null) return false;
    if (table.command !== undefined) return false;
    const url = parseTomlString(table.url);
    return typeof url === "string" && /^https?:\/\//u.test(url);
  } catch {
    return false;
  }
}

function serverUsesRegistryUrl(codexHome, serverName, registryUrl) {
  if (typeof registryUrl !== "string" || registryUrl === "") return false;
  try {
    const toml = readFileSync(path.join(codexHome, "config.toml"), "utf8");
    return parseTomlString(readCodexServer(toml, serverName)?.url) === registryUrl;
  } catch {
    return false;
  }
}

export function createCodexGuard({ home = homedir(), codexHome = path.join(home, ".codex"), classifier, config = null }) {
  if (typeof classifier !== "function") throw new Error("SPEC_HOOK_FAILED: classifier is required");
  const guard = config ?? readJsonSafe(path.join(codexHome, "spec-kit-guard.json"));
  const serverName = typeof guard?.registryServer === "string" && guard.registryServer !== "" ? guard.registryServer : null;
  const remote = serverName !== null && registryTransportIsRemote({ codexHome, serverName });

  return {
    /**
     * @returns {{block: boolean, reason?: string, input?: Record<string, unknown>}}
     *   `input` is the replacement execution input the hook must emit; when
     *   present the caller needs `updatedInput` support.
     */
    decide(payload) {
      try {
        if (typeof payload?.tool_name !== "string" || payload.tool_name === "") {
          return { block: true, reason: "SPEC_HOOK_FAILED: tool name is missing" };
        }
        const specCall = /^mcp__(.+?)__(?:spec_.+|mcp_preflight)$/u.exec(payload.tool_name);
        if (specCall && (serverName === null || (specCall[1] !== serverName &&
          (specCall[1] === "spec_registry" || serverUsesRegistryUrl(codexHome, specCall[1], guard?.registryUrl))))) {
          return { block: true, reason: "REGISTRY_TRANSPORT_INVALID: configure the spec-kit registry guard before specification calls" };
        }
        const { event, root, registrySpecCall } = toClassifierEvent(payload, {
          registryServer: serverName ?? "",
        });
        if (registrySpecCall && !remote) {
          return { block: true, reason: `REGISTRY_TRANSPORT_INVALID: mcp_servers.${serverName ?? "<unset>"} must be a streamable HTTP server` };
        }
        const decision = classifier(event, { root, allTools: null });
        if (decision?.action === "block") {
          return { block: true, reason: typeof decision.reason === "string" ? decision.reason : `SPEC_HOOK_BLOCKED: ${decision.code}` };
        }
        if (registrySpecCall && decision?.action !== "allow") {
          return { block: true, reason: "SPEC_HOOK_FAILED: MCP call was not authorized" };
        }
        if (registrySpecCall !== true) return { block: false };
        const context = workspaceGitContext(payload.tool_input ?? {}, root, decision.logicalName, { migrateLegacy: false });
        if (context.reason) return { block: true, reason: context.reason };
        if (context.input?.project) {
          const { gitRepository: _repository, ...input } = context.input;
          return { block: false, input };
        }
        return context.input ? { block: false, input: context.input } : { block: false };
      } catch (error) {
        return { block: true, reason: `SPEC_HOOK_FAILED: ${error instanceof Error ? error.message : String(error)}` };
      }
    },
  };
}

/** Emit the guard decision in the host's contract. */
export function emitDecision(decision, { supportsUpdatedInput = codexSupportsUpdatedInput } = {}) {
  if (decision.block) {
    deny(decision.reason);
    return;
  }
  if (decision.input === undefined) return;
  if (!supportsUpdatedInput()) {
    deny(
      [
        "PROJECT_INJECTION_UNAVAILABLE: this Codex build ignores PreToolUse updatedInput, so the hook cannot attach the workspace project.",
        "Use codex-cli >= 0.141.0, or pass the project explicitly on the call.",
      ].join("\n"),
    );
    return;
  }
  allowWithInput(decision.input, "omp-spec-kit attached this workspace's project");
}

export function codexHomeFromArgs(argv = process.argv) {
  const option = argv.indexOf("--codex-home", 2);
  if (option !== -1 && (!argv[option + 1] || argv[option + 1].startsWith("--"))) {
    throw new Error("--codex-home requires a directory");
  }
  return option === -1 ? undefined : path.resolve(argv[option + 1]);
}

async function readStdin() {
  const chunks = [];
  let size = 0;
  for await (const chunk of process.stdin) {
    size += chunk.length;
    if (size > MAX_STDIN_BYTES) throw new RangeError(`stdin exceeds ${MAX_STDIN_BYTES} bytes`);
    chunks.push(chunk);
  }
  const text = Buffer.concat(chunks).toString("utf8");
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
}

async function main() {
  const text = await readStdin();
  if (text.trim() === "") throw new Error("empty hook input");
  const payload = JSON.parse(text);
  const { classifyToolCall } = await import(new URL("../../dist/enforcement/classifier.js", import.meta.url).href);
  const guard = createCodexGuard({ codexHome: codexHomeFromArgs(), classifier: classifyToolCall });
  emitDecision(guard.decide(payload));
}

const invokedDirectly =
  process.argv[1] !== undefined && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
if (invokedDirectly) {
  main().catch((error) => {
    deny(`SPEC_HOOK_FAILED: ${error instanceof Error ? error.message : String(error)}`);
  });
}
