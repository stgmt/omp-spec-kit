import path from "node:path";
import { pathToFileURL } from "node:url";
import { GitClient, botIdentityFromEnv } from "./git.js";
import { loadProjectsConfig, MountManager, ConfigError } from "./mounts.js";
import { createRegistryAccess } from "./access.js";
import { createServiceApp } from "./http.js";
import { createClaimStore } from "./claims.js";
import { createClaimOps } from "./ops/claim.js";
import { createRegistryOps } from "./ops/registry.js";
import { requireScope } from "./scope.js";
import { createRepoOps } from "./ops/repos.js";
import { createWritePipeline } from "./writepath.js";
import { createStore } from "./ledger.js";
import { buildRegistryIndex } from "./registry.js";
import { computeDrift, worktreeDrift } from "./drift.js";
import { startSync } from "./sync.js";
import { createPublisher } from "./publish.js";
import { readBddCoverageAuthority } from "./bdd-authority.js";
import { readSemanticReviewAuthority } from "./semantic-authority.js";
import { createVersionedReads } from "./versioned.js";
import { createRepoManager } from "./repos.js";
import { createRegistrationJobs } from "./registration-jobs.js";
import { createSpecBranchManager } from "./spec-branches.js";
import { createBranchOps } from "./ops/branch.js";
import { SERVICE_TOOL_CONTRACTS } from "./contracts.js";
import { registerAction, registerCommand, serviceErrorEnvelope, serviceSuccess, setupAction, setupCommand } from "./dispatch.js";
import { contractSummary } from "../adapters/tool-contracts.js";
import { secretsKeyFromEnv, sealSecret } from "./secrets.js";
import { readDocumentBytes, specificationDirectoryDigest } from "../authoring/transactions.js";
import { canonicalDocumentFilename, GHERKIN_DOCUMENT_KINDS, isLegacySpecificationDocument } from "../kernel/types.js";
import { loadInstructionKey } from "./instruction-context.js";
export async function bootService({ configPath, cloneDir, git = new GitClient(), identity, store: storeOption = null, secretsKey = null, logger = () => {} }) {
  const config = await loadProjectsConfig(configPath);
  const store = storeOption ?? (await createStore({ file: path.join(path.dirname(configPath), "registry.db") }));
  seedInitialBindings({ config, store, secretsKey, env: process.env });
  const resolvedCloneDir = path.resolve(cloneDir ?? path.join(path.dirname(configPath), "..", "data", "clones"));
  const mounts = new MountManager({ config, cloneDir: resolvedCloneDir, git, identity, store, secretsKey, logger, fetchTtlMs: fetchTtlMsFromEnv() });
  const report = await mounts.boot();
  return { config, mounts, report, store };
}

/** Read-path fetch TTL: how long a mirror may serve reads before re-fetching. */
function fetchTtlMsFromEnv(env = process.env) {
  const raw = Number(env.SPEC_REGISTRY_FETCH_TTL_MS ?? 15_000);
  return Number.isFinite(raw) && raw >= 0 ? raw : 15_000;
}

/** Config-declared bootstrap bindings: no repository default, one explicit record per project. */
function seedInitialBindings({ config, store, secretsKey, env }) {
  for (const binding of config.bindings ?? []) {
    const existing = store?.getBinding?.(binding.project) ?? null;
    if (existing?.status === "active") {
      if (existing.repoUrl !== binding.repoUrl) {
        throw new ConfigError(`binding for ${binding.project} points at ${existing.repoUrl}, config says ${binding.repoUrl}`);
      }
      continue;
    }
    let tokenEnc = null;
    if (binding.tokenEnv !== null) {
      const token = env?.[binding.tokenEnv];
      if (typeof token !== "string" || token.length === 0) throw new ConfigError(`binding for ${binding.project} needs ${binding.tokenEnv} in the environment`);
      if (!secretsKey) throw new ConfigError(`binding for ${binding.project} needs SPEC_REGISTRY_SECRETS_KEY to store ${binding.tokenEnv}`);
      tokenEnc = sealSecret(secretsKey, token);
    }
    store?.putBinding?.({
      project: binding.project,
      repoUrl: binding.repoUrl,
      branch: "main",
      status: "active",
      boundBy: null,
      boundAt: new Date().toISOString(),
      migratedFrom: null,
      migratedFromBranch: null,
      lastError: null,
    });
    if (tokenEnc !== null) store?.putCredential?.(binding.project, { repoUrl: binding.repoUrl, tokenEnc, username: binding.username });
  }
}

export function buildServiceStack({ mounts, config, identity = botIdentityFromEnv(), logger = () => {}, store, secretsKey = null, guideSecret = null, syncIntervalMs = 0, env = process.env, checkoutFaultInjector = null }) {
  const repos = createRepoManager({ mounts, store, config, identity, secretsKey, logger });
  // Registration clones in the background: the tool call queues it and reports
  // the phase, so nothing waits on a repository clone inside a request.
  const registrationJobs = createRegistrationJobs({ repos, store, logger });
  // Self-service registrations are configured by the act of registering: the
  // project exists on this deployment from that moment, but it only enters the
  // scope of the login that registered it.
  mounts.extraProjects = () => [...mounts.registeredProjects()];
  // Registered projects become grantable immediately; resolve the configured
  // set at call time rather than freezing the startup config list.
  const auth = createRegistryAccess({
    store, projects: () => mounts.configuredProjects(), projectAccess: config.auth?.projectAccess ?? "grants", env, logger,
  });
  const claims = createClaimStore({ store });
  const claimOps = createClaimOps({ claims, mounts });
  const registryIndex = ({ scope }) => buildRegistryIndex({ mounts, claims, ledger: store ?? { getLedger: () => [] }, scope });
  // A drift report is only honest against freshly fetched remotes — every
  // bound mirror is fetched and every canonical spec branch checked. The
  // caller's scope bounds which mirrors that walk may touch.
  const driftReport = async ({ scope } = {}) => {
    const requestScope = requireScope(scope, "drift report");
    const events = [];
    for (const projectId of requestScope.projects) {
      let discovered;
      try {
        discovered = await mounts.discoverProject(projectId, { fetch: true });
      } catch (error) {
        if (error?.code === "REPO_BINDING_REQUIRED") continue;
        events.push({ kind: "repo-unreachable", project: projectId, detail: String(error?.message ?? error).split("\n")[0] });
        continue;
      }
      const { mount, bindings, invalid } = discovered;
      for (const entry of invalid.filter((item) => item.project === projectId)) {
        events.push({ kind: "binding-invalid", project: projectId, branch: entry.branch, detail: entry.errors.join("; ") });
      }
      for (const binding of bindings) {
        const report = await computeDrift({
          git: mount.git,
          branch: binding.branch,
          identity,
          cwd: mount.mirrorDir,
          headRef: binding.ref,
          remoteRef: binding.ref,
        }).catch((error) => ({ events: [{ kind: "repo-unreachable", detail: String(error?.message ?? error).split("\n")[0] }] }));
        for (const event of report.events) events.push({ ...event, repo: mount.repoUrl, project: projectId, spec: binding.spec });
        const local = await worktreeDrift({ git: mount.git, cwd: mount.mirrorDir, project: projectId, spec: binding.spec, branch: binding.branch, remoteRef: binding.ref }).catch(() => []);
        for (const event of local) events.push({ ...event, repo: mount.repoUrl });
      }
    }
    // Publish rejections are drift too: a version squatted by different
    // content must surface next to non-bot commits, not only in access_log.
    const scoped = new Set(requestScope.projects);
    const rejections = store?.listAccess?.({ resultPrefix: "publish-rejected:", limit: 50 }) ?? [];
    for (const entry of rejections) {
      if (!scoped.has(entry.project)) continue;
      events.push({ kind: "publish-rejected", spec: entry.spec, project: entry.project, detail: entry.result, detectedAt: entry.ts });
    }
    return { events, branch: null };
  };
  const repoOps = createRepoOps({ repos, jobs: registrationJobs });
  const registryOps = createRegistryOps({
    registryIndex,
    driftReport,
    branch: null,
    // Setup visibility for a listing caller: its own projects and their
    // binding state, never another principal's repository.
    repositoryStatus: (ctx) => repos.me(ctx).repos,
  });
  const publisher = store ? createPublisher({ mounts, store, identity, logger }) : null;
  const branchManager = createSpecBranchManager({
    mounts,
    claims,
    identity,
    logger,
    audit: (entry) => store?.logAccess?.(entry),
    publish: publisher,
    store,
    dependents: async ({ project: projectId, spec }) => {
      // deleteCanonical already performed a strict fetch; do not fetch again
      // with the tolerant read path, or a transient second failure could make
      // archivalProof inspect a stale corpus.
      const root = await mounts.projectRoot(projectId, { fetch: false });
      const proof = await mounts.serviceFor(projectId).runQuery(
        "inspect",
        { check: "archivalProof", spec },
        { requestId: `dependents-${projectId}-${spec}` },
      );
      if (!proof?.ok || proof.data?.kind !== "archival-proof") {
        throw new Error(proof?.error?.message ?? "archival proof failed");
      }
      if (proof.data.complete !== true || !["ARCHIVE", "KEEP_FALSE_POSITIVE"].includes(proof.data.verdict)) {
        // A new demo branch consists of one exact scaffold and has no stories,
        // cases or scenarios to hide. Verify its full directory and require
        // every *other* spec to be indexed before allowing its cleanup.
        const inventory = await specificationDirectoryDigest(root, spec);
        const readme = inventory.ok && inventory.files.length === 1 && inventory.files[0].path === "README.md"
          ? await readDocumentBytes(root, spec, "README.md") : null;
        const queryService = mounts.serviceFor(projectId);
        const catalog = await queryService.runQuery("catalog", { view: "specs" }, { requestId: `dependents-layouts-${projectId}-${spec}` });
        const graphState = await queryService.ensure();
        const discovery = await mounts.discoverProject(projectId, { fetch: false });
        const binding = discovery.bindings.find((entry) => entry.spec === spec);
        const tracked = binding ? await discovery.mount.git.run(["ls-tree", "-r", "-z", binding.ref, "--", `.specs/${spec}/`], { cwd: discovery.mount.mirrorDir }) : null;
        const trackedEntries = tracked?.stdout.split("\u0000").filter(Boolean) ?? [];
        const trackedScaffold = trackedEntries.length === 1 &&
          trackedEntries[0].endsWith(`\t.specs/${spec}/README.md`) && /^100(?:644|755) blob [0-9a-f]+\t/u.test(trackedEntries[0]);
        const excluded = catalog.data?.layouts?.filter((layout) => layout.status !== "canonical" || layout.indexComplete === false);
        const unresolvedTargetLink = graphState.graph?.markdownLinkOccurrences?.some((link) =>
          link.outcome === "UNRESOLVED" && (link.targetPath === `.specs/${spec}` || link.targetPath?.startsWith(`.specs/${spec}/`)));
        const emptyScaffoldOnly = proof.data.incompleteReason === "SPEC_LAYOUT_INCOMPLETE" &&
          trackedScaffold && readme?.ok === true && readme.bytes.toString("utf8") === `# ${spec}\n\nStatus: DRAFT\n` &&
          catalog.ok === true && Array.isArray(excluded) && excluded.length === 1 && excluded[0].specSlug === spec &&
          graphState.status === "ready" && graphState.graph?.counts?.unresolvedReferenceOccurrences === 0 &&
          unresolvedTargetLink === false;
        if (!emptyScaffoldOnly) throw new Error("archival proof is incomplete; migrate or repair the affected specifications first");
      }
      return proof.data.liveInboundReferences ?? [];
    },
  });
  const branchOps = createBranchOps({ branches: branchManager });
  const catalogBranches = async ({ args, project, requestId }) => {
    if ((args.view ?? "specs") !== "branches") return undefined;
    try {
      const { mount, branches, invalid } = await mounts.listBranches(project, { includeArchived: args.includeArchived === true });
      const withLayouts = await Promise.all(branches.map(async (branch) => {
        if (branch.archive) return { ...branch, layout: "archived" };
        const prefix = `.specs/${branch.spec}/`;
        const { stdout } = await mount.git.run(["ls-tree", "-r", "-z", "--name-only", branch.ref, "--", prefix], { cwd: mount.mirrorDir });
        const files = stdout.split("\u0000").filter(Boolean).map((name) => name.slice(prefix.length));
        const legacy = files.some((name) => isLegacySpecificationDocument(name, branch.spec));
        const pair = GHERKIN_DOCUMENT_KINDS.map((kind) => canonicalDocumentFilename(kind, branch.spec));
        const present = pair.filter((name) => files.includes(name)).length;
        const layout = legacy ? (present ? "mixed" : "legacy") : present === pair.length ? "canonical" : "incomplete";
        return { ...branch, layout };
      }));
      return { envelope: serviceSuccess("catalog", requestId, { kind: "branches", branches: withLayouts, invalid }) };
    } catch (error) {
      return {
        envelope: serviceErrorEnvelope("catalog", requestId, error?.code ?? "ADAPTER_READ_ERROR", String(error?.message ?? error)),
      };
    }
  };
  // Admission facts for the project that actually served this call: connection,
  // selected project, repository binding, corpus availability and write
  // readiness are reported separately. The served project is carried by the
  // response provenance (withServedProject) instead of a second data field.
  const preflightSetup = async ({ args, project, projectSource = null, requestId, schemaVersion, scopeRestricted = false }) => {
    const row = store?.getBinding?.(project) ?? null;
    const registrationRow = store?.getRegistration?.(project) ?? null;
    const known = registrationRow !== null || row !== null
      || (Array.isArray(config.projects) && config.projects.includes(project));
    if (scopeRestricted && known) {
      // The project exists, but this principal cannot use it. Never turn that
      // refusal into register/bind advice or probe its corpus to fill a
      // diagnosis: nothing outside the caller's grant is read or written.
      return {
        envelope: serviceSuccess("mcpPreflight", requestId, {
          kind: "mcp-preflight",
          connection: { healthy: true, transport: "http" },
          project: { selected: project, source: projectSource, selectedByCaller: (projectSource ?? null) === "explicit" },
          repository: { binding: "unknown", rootId: null },
          worktree: { transport: "http", declared: false },
          contract: contractSummary(),
          corpus: { present: false, available: false },
          setup: {
            required: true,
            code: "PROJECT_SCOPE_REQUIRED",
            action: null,
            command: null,
            operator: "The project is not available to this principal. Ask a Spec Kit administrator to add the project to the principal's grants.",
          },
          credential: { repository: "not-evaluated", repair: null },
          registration: { status: "not-evaluated" },
          mutationReady: false,
        }),
      };
    }
    const ready = row?.status === "active" || (row?.status === "migrating" && Boolean(row.migratedFrom));
    const bindingStatus = typeof row?.status === "string" ? row.status : "required";
    if (!ready) {
      // Setup finishes over MCP only: the REST bind mirror is gone, so the
      // command names the tool call an agent must make. An owner denied by
      // scope reaches this branch only when the project is absent from both
      // bindings and registrations; only then is a register action justified.
      const action = known ? setupAction(project) : registerAction(project);
      const repairCommand = known ? setupCommand(project) : registerCommand(project);
      return {
        envelope: serviceSuccess("mcpPreflight", requestId, {
          kind: "mcp-preflight",
          connection: { healthy: true, transport: "http" },
          project: { selected: project, source: projectSource, selectedByCaller: (projectSource ?? null) === "explicit" },
          repository: { binding: bindingStatus, rootId: null },
          worktree: { transport: "http", declared: false },
          contract: contractSummary(),
          corpus: { present: false, available: false },
          setup: {
            required: true,
            code: known ? "REPO_BINDING_REQUIRED" : "PROJECT_NOT_REGISTERED",
            action,
            command: repairCommand,
          },
          // Credential diagnosis (FR-4): say which credential is missing and
          // name the one repair, never the credential itself.
          credential: {
            repository: row === null ? "not-bound" : "rejected",
            repair: repairCommand,
          },
          registration: {
            status: registrationRow === null ? "not-registered" : "registered-without-active-binding",
            registeredBy: registrationRow?.registeredBy ?? null,
          },
          mutationReady: false,
        }),
      };
    }
    const base = await mounts.serviceFor(project).runQuery("mcpPreflight", args, {
      requestId,
      schemaVersion,
      project,
      projectSource,
      transport: "http",
      bindingStatus,
    });
    return {
      envelope: {
        ...base,
        data: {
          ...(base.data ?? {}),
          setup: { required: false, code: null, action: null, operator: null, command: null },
          credential: { repository: "verified", repair: null },
          registration: {
            status: registrationRow === null ? "operator-configured" : "self-registered",
            registeredBy: registrationRow?.registeredBy ?? null,
          },
        },
      },
    };
  };
  const writePath = createWritePipeline({ mounts, claims, identity, logger, publish: publisher, branchManager, guideSecret, store, checkoutFaultInjector });
  const versionedReads = createVersionedReads({ mounts, store });
  let sync = null;
  if (syncIntervalMs > 0) {
    sync = startSync({
      mounts, identity, intervalMs: syncIntervalMs, logger,
      afterReconcile: async () => {
        try {
          await publisher?.publishAll();
        } finally {
        }
      },
    });
  }
  const readinessWithAuthority = async ({ args, project, projectSource, requestId, schemaVersion }) => {
    if (args.check !== "readiness" || typeof args.spec !== "string") return null;
    const service = mounts.serviceFor(project);
    const envelope = await service.runQuery("inspect", args, { requestId, schemaVersion, project, projectSource });
    if (!envelope.ok || !envelope.data) return { envelope };
    try {
      const worktree = await mounts.worktreeFor(project, args.spec, { strict: true, preserveChanges: true });
      const [bdd, semantic] = await Promise.all([
        readBddCoverageAuthority({ store, project, spec: args.spec, topic: null, worktree }),
        readSemanticReviewAuthority({ store, project, spec: args.spec, topic: null, worktree }),
      ]);
      envelope.data.bddAuthority = { status: bdd.status, ...(bdd.status === "legacy" ? {
        message: "This map predates the authority journal and uses the legacy Git-based trust boundary; owner attribution was not verified.",
      } : {}) };
      if (semantic.status === "pending" || semantic.status === "unavailable") {
        envelope.data.semanticReview = { status: semantic.status, message: "Semantic authority is pending or unavailable; no review is inferred from structural readiness." };
      } else {
        const review = await service.runQuery("specPatch", { intent: "reviewSemantic", spec: args.spec,
          requestId: `inspect-review-${requestId ?? "status"}`, reason: "Inspect current semantic review", dryRun: true }, {
          project, hostedCoverage: true, guideTopic: null, trustedSemanticMap: semantic.status === "trusted" ? semantic.map : null,
        });
        if (review.ok && review.data?.outcome === "REVIEW_TARGETS" && review.data.baseGenerationSha256 === envelope.graph?.fingerprint) {
          const findings = review.data.findings ?? [];
          envelope.data.semanticReview = { status: review.data.targets?.length === 0 ? "not_applicable" : findings.length ? "needs_review" : "current",
            missingCount: findings.length, findings: findings.slice(0, 20), truncated: findings.length > 20,
            message: "Semantic owner decisions are separate from structural readiness." };
        }
      }
    } catch {
      envelope.data.bddAuthority = { status: "unavailable" };
      envelope.data.semanticReview = { status: "unavailable", message: "Semantic authority could not be checked." };
    }
    return { envelope };
  };
  return {
    auth,
    claims,
    sync,
    registryIndex,
    driftReport,
    registrationJobs,
    publisher,
    authenticate: (req) => auth.authenticate(req),
    serviceOps: {
      specClaim: claimOps.specClaim,
      specRelease: claimOps.specRelease,
      specRegistry: registryOps.specRegistry,
      specDrift: registryOps.specDrift,
      specBranch: branchOps.specBranch,
      specRepo: repoOps.specRepo,
    },
    serviceContracts: SERVICE_TOOL_CONTRACTS,
    wrappers: { specPatch: writePath.specPatch, inspect: readinessWithAuthority, documents: versionedReads, catalog: catalogBranches, mcpPreflight: preflightSetup },
    endpoints: {
      me: (ctx) => repos.me(ctx),
      accessPrincipalUpsert: (input) => auth.createPrincipal(input),
      accessPrincipalList: () => auth.listPrincipals(),
      accessPrincipalRevoke: (input) => auth.revokePrincipal(input.login),
      accessIssue: (input) => auth.issueToken(input),
      accessList: () => auth.listTokens(),
      accessRevoke: (input) => auth.revokeToken(input.id),
      accessRotate: (input) => auth.rotateToken(input.id, { ttlMinutes: input.ttlMinutes, createdBy: input.createdBy }),
    },
    audit: (entry) => store?.logAccess?.(entry),
  };
}

export async function startService({ configPath, cloneDir, storeFile, syncIntervalMs = Number(process.env.SPEC_REGISTRY_SYNC_MS ?? 0), port = Number(process.env.SPEC_REGISTRY_PORT ?? 8642), host = process.env.SPEC_REGISTRY_HOST ?? "127.0.0.1", identity = botIdentityFromEnv(), logger = console.error, env = process.env, checkoutFaultInjector = null }) {
  const git = new GitClient({ env });
  const secretsKey = secretsKeyFromEnv(env);
  // The store must exist before mounts: bound projects resolve their clone
  // through repo_bindings during boot reconciliation.
  const resolvedCloneDir = path.resolve(cloneDir ?? path.join(path.dirname(configPath), "..", "data", "clones"));
  const resolvedStoreFile = storeFile ?? env.SPEC_REGISTRY_STORE ?? path.join(path.dirname(resolvedCloneDir), "registry.db");
  const store = await createStore({ file: resolvedStoreFile, driver: env.SPEC_REGISTRY_STORE_DRIVER ?? null });
  const guideSecret = await loadInstructionKey(resolvedStoreFile, secretsKey);
  const { config, mounts } = await bootService({ configPath, cloneDir: resolvedCloneDir, git, identity, store, secretsKey, logger });
  const stack = buildServiceStack({ mounts, config, identity, logger, store, secretsKey, guideSecret, syncIntervalMs, env, checkoutFaultInjector });
  const app = createServiceApp({ mounts, ...stack, webhookSecret: env.SPEC_REGISTRY_WEBHOOK_SECRET ?? null, guideSecret, env });
  const server = app.listen(port, host);
  await new Promise((resolve, reject) => {
    server.once("listening", () => {
      logger(`spec-registryd listening on http://${host}:${server.address().port}/mcp`);
      resolve();
    });
    server.once("error", reject);
  });
  // Boot-time publish pass (FR-16-adjacent): commits that landed while the
  // service was down — accepted drift pushes, crashed post-push publishes —
  // still get their ACTIVE specs tagged and ledgered.
  if (stack.publisher) {
    stack.publisher.publishAll()
      .then((results) => {
        for (const result of results) {
          if (result.outcome === "published" || result.outcome === "adopted") logger(`boot publish: ${result.spec}@${result.version}`);
        }
      })
      .catch((error) => logger(`boot publish failed: ${error.message}`));
  }
  // A registration that was queued before a restart still has its sealed
  // credential: restart the clone instead of leaving a pending row with
  // nothing running behind it.
  stack.registrationJobs?.resume();
  return { mounts, auth: stack.auth, claims: stack.claims, store, sync: stack.sync, publisher: stack.publisher, driftReport: stack.driftReport, registrationJobs: stack.registrationJobs, server, port: server.address().port, host };
}

export async function main() {
  const configPath = process.env.SPEC_REGISTRY_CONFIG ?? path.resolve("config/projects.json");
  const cloneDir = process.env.SPEC_REGISTRY_CLONE ?? undefined;
  const storeFile = process.env.SPEC_REGISTRY_STORE ?? undefined;
  const { server } = await startService({ configPath, cloneDir, storeFile });
  const shutdown = () => server.close(() => process.exit(0));
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

const invokedDirectly = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (invokedDirectly) {
  main().catch((error) => {
    console.error(`spec-registryd failed to start: ${error?.message ?? error}`);
    process.exit(1);
  });
}
