import express from "express";
import { MAX_MCP_JSON_BODY_BYTES } from "../kernel/limits.js";
import { createHmac, timingSafeEqual } from "node:crypto";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { CallToolRequestSchema, InitializeRequestSchema, ListToolsRequestSchema, PingRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { createDispatcher, serverInfo } from "./dispatch.js";
import { sanitizeRepoUrl } from "./mounts.js";
import { scopeFromContext, requireScope } from "./scope.js";

/**
 * Shared tool dispatch for the HTTP transport: same contracts, same argument
 * normalization, same envelopes as the stdio server. Transport-only fields
 * (`project`, `identity`, `force`) are stripped before the closed op args
 * reach the kernel. Auth failures map to HTTP 401/403 from the registry's
 * local token verifier.
 */
export function createServiceApp({ mounts, authenticate, serviceOps = {}, serviceContracts = [], wrappers = {}, endpoints = {}, audit, sync = null, webhookSecret = null, env = process.env }) {
  // The hosted transport selects a corpus by project only: a local worktree
  // path is refused rather than silently routed.
  const dispatcher = createDispatcher({ mounts, serviceOps, serviceContracts, wrappers, allowDeclaredWorktree: false });

  const app = express();
  app.disable("x-powered-by");

  // GitHub push webhook (FR-10): the low-latency trigger the spec already
  // allows. The signature is computed over the raw bytes, so this route owns
  // its body parser and must stay above the shared JSON middleware.
  app.post("/webhook/github", express.raw({ type: "application/json", limit: "2mb" }), async (req, res) => {
    if (typeof webhookSecret !== "string" || webhookSecret.length === 0) {
      res.status(503).json({ error: "WEBHOOK_DISABLED", message: "SPEC_REGISTRY_WEBHOOK_SECRET is not set" });
      return;
    }
    const raw = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
    if (!verifyGitHubSignature(webhookSecret, raw, req.get("x-hub-signature-256"))) {
      res.status(401).json({ error: "INVALID_SIGNATURE", message: "X-Hub-Signature-256 does not match the payload" });
      return;
    }
    if (req.get("x-github-event") !== "push") {
      res.status(202).json({ ok: true, ignored: "event" });
      return;
    }
    let payload;
    try {
      payload = JSON.parse(raw.toString("utf8"));
    } catch {
      res.status(400).json({ error: "INVALID_PAYLOAD", message: "webhook body is not JSON" });
      return;
    }
    const repoUrl = payload?.repository?.clone_url ?? payload?.repository?.html_url ?? null;
    const ref = typeof payload?.ref === "string" ? payload.ref : null;
    const projects = typeof repoUrl === "string" ? mounts.projectsForRepo(repoUrl) : [];
    if (projects.length === 0) {
      res.status(202).json({ ok: true, ignored: "repository", projects: [] });
      return;
    }
    if (ref !== null && !ref.startsWith("refs/heads/spec-")) {
      res.status(202).json({ ok: true, ignored: "ref", projects: [] });
      return;
    }
    for (const project of projects) mounts.markStale(project);
    // The push is already accepted: answer immediately and let the reconcile
    // fetch, publish and re-project in the background.
    Promise.resolve().then(() => sync?.reconcile?.()).catch(() => {});
    res.status(202).json({ ok: true, projects });
  });

  const authGate = (req, res, next) => {
    Promise.resolve()
      .then(() => authenticate(req))
      .then((ctx) => {
        // One construction site for the request scope: every surface below
        // (MCP dispatch, /status, /me, bindings) reads it
        // from here instead of filtering project lists of its own.
        //
        // A login's own registrations widen its scope and nothing else: the
        // scope set still comes from the verified identity, so a registration
        // can never grant access to a project someone else registered.
        const registered = mounts?.registeredProjectsBy?.(ctx?.identity?.login) ?? [];
        const scopes = registered.length === 0
          ? ctx?.scopes
          : [...new Set([...(Array.isArray(ctx?.scopes) ? ctx.scopes : []), ...registered])];
        req.ctx = { ...ctx, scopes, scope: scopeFromContext({ ...ctx, scopes }) };
        next();
      })
      .catch((error) => {
        const status = Number.isSafeInteger(error?.status) ? error.status : 401;
        res.status(status).json({
          error: error?.code ?? "UNAUTHORIZED",
          message: error?.message ?? "authentication failed",
          ...(typeof error?.nextAction === "string" ? { nextAction: error.nextAction } : {}),
          ...(error?.retryable === true ? { retryable: true } : {}),
        });
      });
  };
  app.use("/mcp", (req, res, next) => {
    // Stateless endpoint: only POST carries JSON-RPC; other methods are 405
    // regardless of credentials (handlers registered below the gate).
    if (req.method !== "POST") {
      next();
      return;
    }
    authGate(req, res, next);
  });

  app.use("/mcp", express.json({ limit: MAX_MCP_JSON_BODY_BYTES }));
  app.use(express.json({ limit: "4mb" }));

  app.get("/health", (_req, res) => {
    res.json({
      ok: true,
      service: "spec-registryd",
      // Instance fingerprint distinguishes this registry from a sibling stack
      // answering on a neighbouring port; unauthenticated so endpoint probes
      // and the registry doctor can verify identity before trusting a URL.
      fingerprint: mounts?.config?.fingerprint ?? process.env.SPEC_REGISTRY_INSTANCE ?? null,
    });
  });

  app.get("/status", authGate, async (req, res) => {
    const scope = requireScope(req.ctx?.scope, "GET /status");
    const projects = [];
    for (const project of scope.projects) {
      const row = mounts.store?.getBinding?.(project) ?? null;
      const active = row?.status === "active";
      let specs = null;
      let error = null;
      try {
        const { branches } = await mounts.listBranches(project);
        specs = branches.filter((branch) => branch.kind === "spec").length;
      } catch (cause) {
        error = cause?.code ?? "ADAPTER_READ_ERROR";
      }
      projects.push({
        project,
        binding: row?.status ?? "required",
        repoUrl: active ? sanitizeRepoUrl(row.repoUrl) : null,
        specs,
        error,
        setup: active
          ? { required: false, code: null, command: null }
          : {
              required: true,
              code: "REPO_BINDING_REQUIRED",
              command: `call spec_repo {"action":"bind","project":"${project}","repoUrl":"<git-url>","token":"<fine-grained-pat-with-contents-rw>"}`,
            },
      });
    }
    res.json({ ok: true, projects });
  });

  const ownerGate = (req, res, next) => {
    if (req.ctx?.role !== "owner") {
      res.status(403).json({ error: "FORBIDDEN_ROLE", message: `owner role required (caller role: ${req.ctx?.role ?? "none"})` });
      return;
    }
    next();
  };
  // Registry-issued access administration: owner-only. Issued tokens are
  // returned once and never stored in clear text; every mutation is audited
  // with actor, operation and result, never with the token value.
  const accessAudit = (req, op, result, project = null) => {
    if (typeof audit !== "function") return;
    audit({
      login: req.ctx?.identity?.login ?? null,
      role: req.ctx?.role ?? null,
      project,
      op,
      spec: null,
      result,
    });
  };
  const accessFailure = (req, res, error, fallback, op, target = null) => {
    const status = Number.isSafeInteger(error?.status) ? error.status : 500;
    const code = error?.code ?? fallback;
    accessAudit(req, op, `error:${code}${target === null ? "" : `:${target}`}`);
    res.status(status).json({ error: code, message: String(error?.message ?? error) });
  };
  app.post("/access/principals", authGate, ownerGate, async (req, res) => {
    if (typeof endpoints.accessPrincipalUpsert !== "function") {
      res.status(501).json({ error: "ACCESS_NOT_CONFIGURED", message: "registry-issued access is not enabled for this deployment" });
      return;
    }
    try {
      const principal = await endpoints.accessPrincipalUpsert({
        login: req.body?.login,
        role: req.body?.role,
        projects: req.body?.projects,
      });
      accessAudit(req, "access-principal-upsert", `ok:${principal.login}:${principal.role}`, principal.projects.join(","));
      res.status(201).json(principal);
    } catch (error) {
      accessFailure(req, res, error, "ACCESS_PRINCIPAL_FAILED", "access-principal-upsert", req.body?.login ?? null);
    }
  });
  app.get("/access/principals", authGate, ownerGate, async (_req, res) => {
    if (typeof endpoints.accessPrincipalList !== "function") {
      res.status(501).json({ error: "ACCESS_NOT_CONFIGURED", message: "registry-issued access is not enabled for this deployment" });
      return;
    }
    try {
      res.json({ principals: await endpoints.accessPrincipalList() });
    } catch (error) {
      res.status(500).json({ error: "ACCESS_PRINCIPAL_LIST_FAILED", message: String(error?.message ?? error) });
    }
  });
  app.delete("/access/principals/:login", authGate, ownerGate, async (req, res) => {
    if (typeof endpoints.accessPrincipalRevoke !== "function") {
      res.status(501).json({ error: "ACCESS_NOT_CONFIGURED", message: "registry-issued access is not enabled for this deployment" });
      return;
    }
    try {
      const result = await endpoints.accessPrincipalRevoke({ login: req.params.login });
      accessAudit(req, "access-principal-revoke", `ok:${result.login}:tokens=${result.tokensRevoked}`);
      res.json(result);
    } catch (error) {
      accessFailure(req, res, error, "ACCESS_PRINCIPAL_REVOKE_FAILED", "access-principal-revoke", req.params.login);
    }
  });
  app.post("/access/tokens", authGate, ownerGate, async (req, res) => {
    if (typeof endpoints.accessIssue !== "function") {
      res.status(501).json({ error: "ACCESS_NOT_CONFIGURED", message: "registry-issued access is not enabled for this deployment" });
      return;
    }
    try {
      const issued = await endpoints.accessIssue({
        login: req.body?.login,
        ttlMinutes: req.body?.ttlMinutes,
        createdBy: req.ctx?.identity?.login ?? null,
      });
      accessAudit(req, "access-token-issue", `ok:${issued.login}:${issued.id}`, issued.projects.join(","));
      res.status(201).json(issued);
    } catch (error) {
      accessFailure(req, res, error, "ACCESS_ISSUE_FAILED", "access-token-issue", req.body?.login ?? null);
    }
  });
  app.get("/access/tokens", authGate, ownerGate, async (_req, res) => {
    if (typeof endpoints.accessList !== "function") {
      res.status(501).json({ error: "ACCESS_NOT_CONFIGURED", message: "registry-issued access is not enabled for this deployment" });
      return;
    }
    try {
      res.json({ tokens: await endpoints.accessList() });
    } catch (error) {
      res.status(500).json({ error: "ACCESS_LIST_FAILED", message: String(error?.message ?? error) });
    }
  });
  app.delete("/access/tokens/:id", authGate, ownerGate, async (req, res) => {
    if (typeof endpoints.accessRevoke !== "function") {
      res.status(501).json({ error: "ACCESS_NOT_CONFIGURED", message: "registry-issued access is not enabled for this deployment" });
      return;
    }
    try {
      const result = await endpoints.accessRevoke({ id: req.params.id });
      accessAudit(req, "access-token-revoke", `ok:${result.id}:revoked=${result.revoked}`);
      res.json(result);
    } catch (error) {
      accessFailure(req, res, error, "ACCESS_REVOKE_FAILED", "access-token-revoke", req.params.id);
    }
  });
  app.post("/access/tokens/:id/rotate", authGate, ownerGate, async (req, res) => {
    if (typeof endpoints.accessRotate !== "function") {
      res.status(501).json({ error: "ACCESS_NOT_CONFIGURED", message: "registry-issued access is not enabled for this deployment" });
      return;
    }
    try {
      const rotated = await endpoints.accessRotate({
        id: req.params.id,
        ttlMinutes: req.body?.ttlMinutes,
        createdBy: req.ctx?.identity?.login ?? null,
      });
      accessAudit(req, "access-token-rotate", `ok:${rotated.login}:${rotated.id}:from=${rotated.rotatedFrom}`, rotated.projects.join(","));
      res.status(201).json(rotated);
    } catch (error) {
      accessFailure(req, res, error, "ACCESS_ROTATE_FAILED", "access-token-rotate", req.params.id);
    }
  });

  // Identity is a session read, not spec data: role, scopes and the repository
  // state of each project in the caller's scope (the scope object above).
  app.get("/me", authGate, async (req, res) => {
    try {
      res.json(await endpoints.me(req.ctx));
    } catch (error) {
      res.status(500).json({ error: "me failed", message: String(error?.message ?? error) });
    }
  });
  // Repository binding is a tool (spec_repo): its REST mirrors were a second
  // surface with a second scope filter and are gone.
  app.get("/mcp", (_req, res) => {
    res.set("Allow", "POST");
    res.status(405).json({ error: "method not allowed: this endpoint is stateless and serves JSON-RPC over POST only" });
  });
  app.delete("/mcp", (_req, res) => {
    res.set("Allow", "POST");
    res.status(405).json({ error: "method not allowed: nothing to terminate in stateless mode" });
  });

  app.post("/mcp", async (req, res) => {
    // The header is gone for good: a client that still sends it must learn that
    // rather than get a corpus chosen behind the call's back.
    if (req.headers["x-spec-project"] !== undefined) {
      res.status(400).json({
        jsonrpc: "2.0",
        id: req.body?.id ?? null,
        error: {
          code: -32600,
          message: "PROJECT_HEADER_REMOVED: X-Spec-Project is no longer read; pass project (owner/project) on the call, or configure the workspace project record",
        },
      });
      return;
    }
    // Stateless mode per SDK docs: a fresh transport per request, no session id.
    const info = serverInfo();
    const server = new Server(info, { capabilities: { tools: {} } });
    wireProtocolHandlers(server, dispatcher, req.ctx, audit);
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    res.on("close", () => {
      transport.close();
      server.close();
    });
    try {
      await server.connect(transport);
      await transport.handleRequest(req, res, req.body);
    } catch (error) {
      if (!res.headersSent) res.status(500).json({ error: "internal error", message: String(error?.message ?? error) });
    }
  });

  return app;
}

/**
 * Constant-time check of GitHub's `X-Hub-Signature-256` against the raw body.
 * A missing secret or header is never a match.
 */
export function verifyGitHubSignature(secret, rawBody, header) {
  if (typeof secret !== "string" || secret.length === 0) return false;
  if (typeof header !== "string" || header.length === 0) return false;
  const expected = `sha256=${createHmac("sha256", secret).update(rawBody).digest("hex")}`;
  const left = Buffer.from(expected, "utf8");
  const right = Buffer.from(header, "utf8");
  return left.length === right.length && timingSafeEqual(left, right);
}

function wireProtocolHandlers(server, dispatcher, ctx, audit) {
  server.setRequestHandler(InitializeRequestSchema, async (request) => {
    const requested = typeof request.params?.protocolVersion === "string" ? request.params.protocolVersion : "2025-03-26";
    const info = serverInfo();
    return {
      protocolVersion: requested,
      capabilities: { tools: {} },
      serverInfo: { name: info.name, version: info.version },
      instructions: info.instructions,
    };
  });
  server.setRequestHandler(PingRequestSchema, async () => ({}));
  server.setRequestHandler(ListToolsRequestSchema, async () => dispatcher.toolListPayload(ctx));
  server.setRequestHandler(CallToolRequestSchema, async (request) => {
    const { name, arguments: rawArguments } = request.params ?? {};
    if (typeof name !== "string") {
      throw Object.assign(new Error("Unknown tool: <missing>"), { code: -32602 });
    }
    const { envelope, unknownTool, project: servedProject } = await dispatcher.callTool({ tool: name, args: rawArguments, ctx });
    if (unknownTool) {
      throw Object.assign(new Error(`Unknown tool: ${name}`), { code: -32602 });
    }
    if (typeof audit === "function") {
      try {
        audit({
          login: ctx?.identity?.login ?? null,
          role: ctx?.role ?? null,
          project: servedProject ?? null,
          op: name,
          spec: typeof rawArguments?.spec === "string" ? rawArguments.spec : null,
          requestId: typeof rawArguments?.requestId === "string" ? rawArguments.requestId : null,
          result: envelope.ok && envelope.data?.outcome !== "REFUSED" ? "ok" : `error:${envelope.error?.code ?? envelope.data?.error?.code ?? "REFUSED"}`,
        });
      } catch {}
    }
    const text = JSON.stringify(envelope);
    return {
      content: [{ type: "text", text }],
      structuredContent: envelope,
      isError: !envelope.ok || envelope.data?.outcome === "REFUSED",
    };
  });
}
