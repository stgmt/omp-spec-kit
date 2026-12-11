import { createHash } from "node:crypto";
import { serviceSuccess } from "./dispatch.js";
import { decodeHostedSnapshot, encodeHostedSnapshot, materializeBranchRoot, repositoryBindingId } from "./migration-snapshot.js";

function errorEnvelope(operation, requestId, code, message, extra = {}) {
  return {
    schemaVersion: "spec-kernel@2",
    requestId: requestId ?? null,
    operation,
    ok: false,
    graph: null,
    page: null,
    data: null,
    error: {
      code,
      message,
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
      ...extra,
    },
    diagnostics: [],
    provenance: null,
  };
}

/**
 * A path fragment stays inside the spec directory: no traversal, no absolute
 * or drive-qualified paths, no backslashes — otherwise `git show <sha>:<path>`
 * would happily serve files from anywhere in the repository across project
 * boundaries.
 */
function isContainedPathFragment(value) {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    !value.startsWith("/") &&
    !/[\\]/.test(value) &&
    !/^[A-Za-z]:/.test(value) &&
    !value.split("/").includes("..") &&
    !value.split("/").includes("")
  );
}

/**
 * Versioned reads (FR-12): `spec_documents(action:"read", version)` resolves
 * through the publish ledger to the exact commit the version was tagged at and
 * serves the document bytes from that immutable snapshot — the working tree
 * may have moved on. The stored tree digest is re-verified against the commit
 * so a tampered ledger row cannot silently redirect reads.
 */
/**
 * Archived documents are not part of the active corpus. They are readable only
 * by an explicit request (includeArchived: true), directly from the retained
 * spec branch's `.specs/archive/<slug>/` tree; no live path or graph node is
 * materialised for them.
 */
async function readArchivedDocuments({ mounts, project, args, requestId }) {
  if (args.action !== "read") {
    return errorEnvelope("documents", requestId, "INVALID_REQUEST", "includeArchived is only supported for action: read", { parameter: "includeArchived" });
  }
  if (args.version != null) {
    return errorEnvelope("documents", requestId, "INVALID_REQUEST", "version and includeArchived are mutually exclusive", { parameter: "includeArchived" });
  }
  if (!isContainedPathFragment(args.spec) || !isContainedPathFragment(args.doc)) {
    return errorEnvelope("documents", requestId, "PATH_FORBIDDEN", "spec/doc must be contained path fragments", {
      parameter: !isContainedPathFragment(args.spec) ? "spec" : "doc",
    });
  }
  let discovery;
  try {
    discovery = await mounts.discoverProject(project);
  } catch (error) {
    return errorEnvelope("documents", requestId, error?.code ?? "ADAPTER_READ_ERROR", String(error?.message ?? error).split("\n")[0], {
      retryable: true,
      causeCode: error?.code ?? null,
    });
  }
  const binding = discovery.bindings.find((entry) => entry.spec === args.spec) ?? null;
  if (!binding) {
    return errorEnvelope("documents", requestId, "SPEC_NOT_FOUND", `specification ${args.spec} does not exist in ${project}`, { specSlug: args.spec });
  }
  if (binding.archived !== true) {
    return errorEnvelope("documents", requestId, "SPEC_NOT_ARCHIVED", `specification ${args.spec} is active; read it without includeArchived`, { specSlug: args.spec });
  }
  const archivePath = `.specs/archive/${args.spec}`;
  const docPath = `${archivePath}/${args.doc}`;
  const git = discovery.mount.git;
  const cwd = discovery.mount.mirrorDir;
  const type = await git.objectType(binding.ref, docPath, { cwd }).catch(() => null);
  const content = type === "blob" ? await git.show(binding.ref, docPath, { cwd }).catch(() => null) : null;
  if (type !== "blob" || content === null || content.includes("\0")) {
    return errorEnvelope("documents", requestId, "DOCUMENT_NOT_FOUND", `${args.doc} is absent from archived ${args.spec}`, {
      specSlug: args.spec,
      path: docPath,
    });
  }
  const lines = content.split("\n");
  return serviceSuccess("documents", requestId, {
    kind: "document",
    spec: args.spec,
    doc: args.doc,
    startLine: 1,
    endLine: lines.length,
    lines: lines.length,
    totalLines: lines.length,
    totalBytes: Buffer.byteLength(content, "utf8"),
    truncated: false,
    sha256: createHash("sha256").update(content, "utf8").digest("hex"),
    content,
    archived: binding.archive ?? { path: archivePath },
    archiveRef: binding.ref,
  });
}

export function createVersionedReads({ mounts, store }) {
  return async function documents({ args, project, requestId, schemaVersion }) {
    const topic = args.topic ?? null;
    if (topic !== null && (args.includeArchived === true || args.version != null)) {
      return { envelope: errorEnvelope("documents", requestId, "INVALID_REQUEST", "topic cannot be combined with version or includeArchived", { parameter: "topic" }) };
    }
    if ((args.snapshot !== undefined || args.includeSnapshot === true) && (args.includeArchived === true || args.version != null)) {
      return { envelope: errorEnvelope("documents", requestId, "INVALID_REQUEST", "snapshot cannot be combined with version or includeArchived", { parameter: "snapshot" }) };
    }
    if (args.includeArchived === true) {
      return { envelope: await readArchivedDocuments({ mounts, project, args, requestId }) };
    }
    const version = args.version;
    if (version == null) {
      if (topic !== null || args.includeSnapshot === true || args.snapshot !== undefined) {
        let root;
        try {
          const worktree = await mounts.worktreeFor(project, args.spec, { strict: true, topic, preserveChanges: true });
          const scope = { project, spec: args.spec, topic, head: worktree.head, repository: repositoryBindingId(worktree.repoUrl) };
          const snapshot = args.snapshot === undefined ? null : decodeHostedSnapshot(args.snapshot, scope);
          if (args.snapshot !== undefined && (!snapshot || snapshot.head !== worktree.head)) {
            return { envelope: errorEnvelope("documents", requestId, "CONFLICT", "snapshot belongs to another project, branch, or source revision; obtain a new snapshot", { causeCode: "SPEC_SNAPSHOT_MISMATCH", retryable: true, specSlug: args.spec }) };
          }
          root = await materializeBranchRoot({ mounts, project, spec: args.spec, worktree });
          const innerArgs = { ...args, ...(snapshot ? { snapshot: snapshot.tree } : {}) };
          delete innerArgs.topic;
          const envelope = await root.service.runQuery("documents", innerArgs, { requestId, schemaVersion });
          if (envelope.ok && typeof envelope.data?.snapshot === "string") {
            envelope.data.snapshotDigest = envelope.data.snapshot;
            envelope.data.snapshot = encodeHostedSnapshot({ ...scope, tree: envelope.data.snapshot });
          }
          return { envelope };
        } catch (error) {
          return { envelope: errorEnvelope("documents", requestId, error?.code ?? "ADAPTER_READ_ERROR", String(error?.message ?? error).split("\n")[0], { causeCode: error?.code ?? null, specSlug: args.spec }) };
        } finally {
          await root?.cleanup();
        }
      }
      const envelope = await mounts.serviceFor(project).runQuery("documents", args, { requestId, schemaVersion });
      return { envelope };
    }
    if (args.action !== "read") {
      return { envelope: errorEnvelope("documents", requestId, "INVALID_REQUEST", "version is only supported for action: read", { parameter: "version" }) };
    }
    if (!isContainedPathFragment(args.spec) || !isContainedPathFragment(args.doc)) {
      return {
        envelope: errorEnvelope("documents", requestId, "PATH_FORBIDDEN", "spec/doc must be contained path fragments", {
          parameter: !isContainedPathFragment(args.spec) ? "spec" : "doc",
          receivedSummary: !isContainedPathFragment(args.spec) ? args.spec : args.doc,
        }),
      };
    }
    const specKey = `${project}/${args.spec}`;
    const row = store?.getLedger?.(specKey).find((entry) => entry.version === version) ?? null;
    if (!row) {
      return {
        envelope: errorEnvelope("documents", requestId, "VERSION_NOT_FOUND", `spec ${specKey} has no published version ${version}`, {
          specSlug: args.spec,
          retryable: false,
        }),
      };
    }
    const specPath = `.specs/${args.spec}`;
    // The commit lives in the repo the version was published into — after a
    // migration that is the previous clone, not the project's current mount.
    const mount = row.repoUrl ? mounts.repoDescriptor(row.repoUrl, project) : mounts.for(project);
    if (row.repoUrl) await mounts.ensureMount(mount).catch(() => {});
    const git = mount.git;
    const cwd = mount.mirrorDir ?? mount.cwd;
    // Integrity: the commit's own tree hash must equal the recorded digest.
    const tree = await git.objectId(row.commitSha, specPath, { cwd }).catch(() => null);
    if (tree !== row.digest) {
      return {
        envelope: errorEnvelope("documents", requestId, "PUBLICATION_INTEGRITY", `ledger digest does not match commit ${row.commitSha.slice(0, 12)} for ${specKey}@${version}`, {
          specSlug: args.spec,
        }),
      };
    }
    const docPath = `${specPath}/${args.doc}`;
    // Only a blob is a document: `git show <sha>:<dir>` would happily emit a
    // raw tree listing, and binary blobs would come back as UTF-8 garbage.
    const type = await git.objectType(row.commitSha, docPath, { cwd }).catch(() => null);
    const content = type === "blob" ? await git.show(row.commitSha, docPath, { cwd }).catch(() => null) : null;
    if (type !== "blob" || content === null || content.includes("\0")) {
      return {
        envelope: errorEnvelope("documents", requestId, "DOCUMENT_NOT_FOUND", `${args.doc} is absent in ${specKey}@${version}`, {
          specSlug: args.spec,
          path: docPath,
        }),
      };
    }
    const lines = content.split("\n");
    return {
      envelope: serviceSuccess("documents", requestId, {
        kind: "document",
        spec: args.spec,
        doc: args.doc,
        startLine: 1,
        endLine: lines.length,
        lines: lines.length,
        totalLines: lines.length,
        totalBytes: Buffer.byteLength(content, "utf8"),
        truncated: false,
        sha256: createHash("sha256").update(content, "utf8").digest("hex"),
        content,
        published: { version, commit: row.commitSha, digest: row.digest },
      }),
    };
  };
}
