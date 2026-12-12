// FC-7 / FR-9: dependency-free stdio MCP server over the shared kernel query
// service. Newline-delimited JSON-RPC 2.0 (MCP stdio transport; no
// Content-Length headers). Exposes 9 task-oriented tools: eight read-only
// operations and the single spec_patch mutation. Read calls return one
// canonical QueryEnvelope as structured content; stdout contains JSON-RPC
// responses only.
//
// Repository-root resolution (see plugins/omp-spec-kit/.mcp.json):
//   1. OMP_SPEC_KIT_ROOT environment variable, when absolute,
//   2. otherwise the server process working directory.
// When OMP_SPEC_KIT_PACKAGE_ROOT equals the working directory the process
// stays up (initialize, ping and tools/list answer) and every tools/call is
// refused with PACKAGE_ROOT_REFUSED.

import { createInterface } from "node:readline";
import { statSync } from "node:fs";
import path from "node:path";
import { KERNEL_SCHEMA_VERSION } from "../kernel/index.js";
import {
  createRootedServices,
  resolveRepositoryContext,
} from "../adapters/query-service.js";
import { annotationsFor, KERNEL_ENVELOPE_OUTPUT_SCHEMA, MCP_SERVER_INSTRUCTIONS, TOOL_CONTRACTS as activeContracts, jsonSchemaFor, validateContractArguments } from "../adapters/tool-contracts.js";

// Newest first. An initialize that requests one of these is echoed; anything
// else (unknown, older, or absent) is answered with the newest supported
// version and the client decides whether it can speak it.
const SUPPORTED_PROTOCOL_VERSIONS = Object.freeze(["2025-11-25", "2025-06-18", "2025-03-26"]);
const SERVER_NAME = "omp-spec-kit";

function isPlainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function writeMessage(message) {
  process.stdout.write(`${JSON.stringify(message)}\n`);
}

function respond(id, result) {
  writeMessage({ jsonrpc: "2.0", id, result });
}

function respondError(id, code, message) {
  writeMessage({ jsonrpc: "2.0", id, error: { code, message } });
}

function internalErrorEnvelope(operation, requestId, provenance) {
  return {
    schemaVersion: KERNEL_SCHEMA_VERSION,
    requestId: requestId ?? null,
    operation,
    ok: false,
    graph: null,
    page: null,
    data: null,
    error: {
      code: "INTERNAL_INVARIANT_ERROR",
      message: "unexpected adapter failure while executing the query",
      operation,
      parameter: null,
      receivedType: null,
      receivedSummary: null,
      expected: null,
      limitName: null,
      limitValue: null,
      observedValue: null,
      specSlug: null,
      localId: null,
      canonicalId: null,
      path: null,
      anchor: null,
      headingOccurrenceId: null,
      linkOccurrenceId: null,
      rewriteKey: null,
      candidates: [],
      diagnosticIds: [],
      retryable: false,
      causeCode: null,
    },
    diagnostics: [],
    provenance,
  };
}

// SCHEMA-11 common transport fields are stripped before the closed op args
// reach the kernel so the kernel's own unknown-field validation stays exact.
function splitCommonFields(rawArguments) {
  const { schemaVersion, requestId, ...args } = rawArguments;
  return {
    args,
    requestId: requestId === undefined ? null : requestId,
    schemaVersion,
  };
}

const ARGUMENT_ALIASES = Object.freeze({
  spec_slugs: "specSlugs",
  include_documents: "includeDocuments",
  canonical_id: "canonicalId",
  include_incident_counts: "includeIncidentCounts",
  max_depth: "maxDepth",
  max_visited: "maxVisited",
  focus_path: "focusPath",
  focus_anchor: "focusAnchor",
  include_headings: "includeHeadings",
  include_links: "includeLinks",
  read_for_edit: "readForEdit",
  declared_worktree: "declaredWorktree",
  verification_method: "verificationMethod",
  safety_class: "safetyClass",
  status_view: "statusView",
  verification_method_missing: "verificationMethodMissing",
  scenario_id: "scenarioId",
  actor_ref: "actorRef",
  repository_root_fingerprint: "repositoryRootFingerprint",
  expected_sha: "expectedSha",
  old_string: "oldText",
  new_string: "newText",
  replace_all: "replaceAll",
  new_doc: "newDoc",
  node_id: "canonicalId",
});

function normalizeArguments(rawArguments) {
  const normalized = {};
  for (const [name, value] of Object.entries(rawArguments)) {
    const canonical = ARGUMENT_ALIASES[name] ?? name;
    if (Object.hasOwn(normalized, canonical)) {
      return { ok: false, error: { code: "DUPLICATE_FIELD", message: `tool argument has duplicate aliases: ${canonical}`, parameter: canonical } };
    }
    normalized[canonical] = value;
  }
  return { ok: true, args: normalized };
}

const contractsByName = new Map(activeContracts.map((contract) => [contract.tool, contract]));
const rootContext = resolveRepositoryContext();
// PACKAGE_ROOT_REFUSED: the server was started inside its own package
// directory. The process stays alive so the host sees a healthy handshake and
// a readable refusal, but no service exists and no corpus is ever read.
const refusal = rootContext.refused ?? null;
// Multi-worktree routing: a call may name declaredWorktree and be served by
// that worktree's corpus — one server covers every worktree of the session.
const serviceFor = refusal === null
  ? createRootedServices(rootContext.resolvedRoot, { ...rootContext })
  : null;
const service = serviceFor === null ? null : serviceFor(null);

/**
 * A declared worktree must be an absolute path to an existing directory —
 * anything else is a caller error, reported before a service is built for it.
 * The kernel's own read reports the empty-corpus case (a valid worktree
 * without .specs yet) once the root itself is real.
 */
function resolveDeclaredWorktree(value) {
  if (typeof value !== "string" || value.length === 0) {
    return {
      ok: false,
      code: "INVALID_REQUEST",
      message: "declaredWorktree must be a non-empty string",
      parameter: "declaredWorktree",
      expected: "absolute path",
      receivedType: typeof value,
    };
  }
  if (!path.isAbsolute(value)) {
    return {
      ok: false,
      code: "INVALID_REQUEST",
      message: "declaredWorktree must be an absolute filesystem path",
      parameter: "declaredWorktree",
      expected: "absolute path",
    };
  }
  const resolved = path.resolve(value);
  let isDirectory = false;
  try {
    isDirectory = statSync(resolved).isDirectory();
  } catch {}
  if (!isDirectory) {
    return {
      ok: false,
      code: "INVALID_REQUEST",
      // The caller already knows the path it sent; echoing it would put an
      // absolute filesystem path into the envelope, which the contract forbids.
      message: "declaredWorktree does not exist or is not a directory",
      parameter: "declaredWorktree",
      expected: "existing worktree directory",
    };
  }
  return { ok: true, root: resolved };
}
function argumentErrorEnvelope(operation, requestId, validation) {
  const envelope = internalErrorEnvelope(operation, requestId, service.provenance);
  return {
    ...envelope,
    error: {
      ...envelope.error,
      code: validation.code,
      message: validation.message,
      parameter: validation.parameter ?? null,
      expected: validation.expected ?? null,
      receivedType: validation.receivedType ?? null,
    },
  };
}

function respondTool(id, envelope) {
  const text = JSON.stringify(envelope);
  respond(id, {
    content: [{ type: "text", text }],
    structuredContent: envelope,
    isError: !envelope.ok || envelope.data?.outcome === "REFUSED",
  });
}

async function handleMessage(message) {
  const hasId = isPlainObject(message) && Object.prototype.hasOwnProperty.call(message, "id");
  if (!isPlainObject(message) || message.jsonrpc !== "2.0") {
    respondError(hasId ? message.id : null, -32600, "Invalid Request");
    return;
  }
  if (typeof message.method !== "string") {
    if (hasId) respondError(message.id, -32600, "Invalid Request");
    return;
  }
  // Notifications (including notifications/initialized) carry no reply.
  if (!hasId || message.id === undefined) return;
  const { id, method } = message;

  if (method === "initialize") {
    const requested = isPlainObject(message.params) ? message.params.protocolVersion : undefined;
    respond(id, {
      protocolVersion: SUPPORTED_PROTOCOL_VERSIONS.includes(requested) ? requested : SUPPORTED_PROTOCOL_VERSIONS[0],
      capabilities: { tools: {} },
      serverInfo: { name: SERVER_NAME, version: KERNEL_SCHEMA_VERSION },
      instructions: MCP_SERVER_INSTRUCTIONS,
    });
    return;
  }
  if (method === "ping") {
    respond(id, {});
    return;
  }
  if (method === "tools/list") {
    respond(id, {
      tools: activeContracts.map((contract) => ({
        name: contract.tool,
        title: contract.label,
        description: contract.description,
        outputSchema: KERNEL_ENVELOPE_OUTPUT_SCHEMA,
        inputSchema: jsonSchemaFor(contract),
        annotations: annotationsFor(contract),
      })),
    });
    return;
  }
  if (method === "tools/call") {
    if (refusal !== null) {
      respondError(
        id,
        -32000,
        `${refusal}: the server was started inside its own package directory, so it refuses to serve a corpus from there. Start it with the project directory as the working directory.`,
      );
      return;
    }
    const params = isPlainObject(message.params) ? message.params : {};
    const contract = typeof params.name === "string" ? contractsByName.get(params.name) : undefined;
    if (!contract) {
      respondError(id, -32602, `Unknown tool: ${typeof params.name === "string" ? params.name : "<missing>"}`);
      return;
    }
    const hasArguments = Object.prototype.hasOwnProperty.call(params, "arguments");
    const invalidArgumentShape = hasArguments && !isPlainObject(params.arguments);
    const rawArguments = isPlainObject(params.arguments) ? params.arguments : {};
    const split = splitCommonFields(rawArguments);
    const { requestId, schemaVersion } = split;
    let envelope;
    try {
      if (
        (schemaVersion !== undefined && schemaVersion !== KERNEL_SCHEMA_VERSION) ||
        (requestId !== null && typeof requestId !== "string")
      ) {
        envelope = await service.runQuery(contract.operation, {}, { requestId, schemaVersion });
      } else if (invalidArgumentShape) {
        envelope = argumentErrorEnvelope(contract.operation, requestId, {
          code: "INVALID_REQUEST",
          message: "tool arguments must be an object",
          parameter: "arguments",
          expected: "object",
          receivedType: Array.isArray(params.arguments) ? "array" : typeof params.arguments,
        });
      } else {
        const normalized = normalizeArguments(split.args);
        if (!normalized.ok) {
          envelope = argumentErrorEnvelope(contract.operation, requestId, normalized.error);
        } else {
          const args = normalized.args;
          const hasRequestId = (contract.fields ?? []).some((entry) => entry.name === "requestId") || (contract.commonFields ?? []).some((entry) => entry.name === "requestId");
          if (hasRequestId && requestId !== null && args.requestId === undefined) args.requestId = requestId;
          // declaredWorktree is routing metadata: when present it must be a
          // non-empty absolute path to a real directory. Anything else is a
          // caller error — silently falling back to the default root would
          // reintroduce the exact wrong-corpus write this field exists to fix.
          // The local transport routes by worktree root; it has no registry
          // project, so a project argument is refused instead of silently
          // ignored (the hosted transport selects by project instead).
          const declaredRoot = args.gitRepository !== undefined
            ? { ok: false, code: "GIT_REPOSITORY_ROUTING_UNSUPPORTED", message: "Git repository selection belongs to the hosted transport; this local transport selects a corpus with declaredWorktree", parameter: "gitRepository", expected: "declaredWorktree (absolute path)" }
            : args.project !== undefined
            ? { ok: false, code: "PROJECT_CONTEXT_UNSUPPORTED", message: "project selection belongs to the hosted transport; this local transport selects a corpus with declaredWorktree (absolute worktree path)", parameter: "project", expected: "declaredWorktree (absolute path)" }
            : args.gitRepository !== undefined
              ? { ok: false, code: "GIT_REPOSITORY_ROUTING_UNSUPPORTED", message: "gitRepository selection belongs to the hosted transport; this local transport selects a corpus with declaredWorktree", parameter: "gitRepository", expected: "declaredWorktree (absolute path)" }
            : args.topic !== undefined
              ? { ok: false, code: "TOPIC_CONTEXT_UNSUPPORTED", message: "topic selection belongs to the hosted transport; select a local worktree with declaredWorktree instead", parameter: "topic", expected: "declaredWorktree (absolute path)" }
            : args.declaredWorktree === undefined || args.declaredWorktree === null
              ? null
              : resolveDeclaredWorktree(args.declaredWorktree);
          const validation = declaredRoot !== null && !declaredRoot.ok
            ? declaredRoot
            : validateContractArguments(contract, args);
          envelope = validation.ok
            ? await serviceFor(declaredRoot?.root ?? null).runQuery(contract.operation, args, { requestId, schemaVersion })
            : argumentErrorEnvelope(contract.operation, requestId, validation);
        }
      }
    } catch {
      envelope = internalErrorEnvelope(contract.operation, requestId, service.provenance);
    }
    respondTool(id, envelope);
    return;
  }
  respondError(id, -32601, `Method not found: ${method}`);
}

let pendingRequests = 0;
let stdinClosed = false;

function maybeExit() {
  if (stdinClosed && pendingRequests === 0) process.exit(0);
}

function handleLine(line) {
  const trimmed = line.trim();
  if (trimmed.length === 0) return;
  let message;
  try {
    message = JSON.parse(trimmed);
  } catch {
    writeMessage({
      jsonrpc: "2.0",
      id: null,
      error: { code: -32700, message: "Parse error" },
    });
    return;
  }
  pendingRequests += 1;
  handleMessage(message)
    .catch(() => {
      if (isPlainObject(message) && Object.prototype.hasOwnProperty.call(message, "id")) {
        respondError(message.id, -32603, "Internal error");
      }
    })
    .then(() => {
      pendingRequests -= 1;
      maybeExit();
    });
}

const readlineInterface = createInterface({ input: process.stdin });
readlineInterface.on("line", handleLine);
readlineInterface.on("close", () => {
  stdinClosed = true;
  maybeExit();
});

