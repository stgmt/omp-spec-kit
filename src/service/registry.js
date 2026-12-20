import { sha256 } from "../authoring/transactions.js";
import { requireScope } from "./scope.js";
import { parseSpecMetadata, specMetadataIssue } from "../kernel/parsers/spec-metadata.js";

export function authoredField(text, name) {
  const field = parseSpecMetadata(text)[String(name).toLowerCase()];
  return field?.state === "valid" ? field.value : null;
}

async function readAuthoredFields(git, cwd, revision, readmePath) {
  try {
    const text = await git.show(revision, readmePath, { cwd });
    const metadata = parseSpecMetadata(text);
    const diagnostics = ["status", "version"].map((name) => specMetadataIssue(metadata, [name])).filter(Boolean);
    return { status: metadata.status.state === "valid" ? metadata.status.value : null,
      version: metadata.version.state === "valid" ? metadata.version.value : null,
      ...(diagnostics.length ? { metadataDiagnostics: diagnostics } : {}) };
  } catch {
    return { status: null, version: null };
  }
}

/**
 * Owner and freshness come from git (FR-9/US-1): the last commit that touched
 * the spec directory, its author and its timestamp.
 */
async function gitLastChange(git, cloneDir, revision, specPath) {
  const { stdout } = await git.run(
    ["log", "--max-count=1", "--format=%an%x00%aI", revision, "--", specPath],
    { cwd: cloneDir },
  ).catch(() => ({ stdout: "" }));
  const [owner, updatedAt] = stdout.trim().split("\0");
  return { owner: owner || null, updatedAt: updatedAt || null };
}

// Match specificationDirectoryDigest over the exact committed Git blobs, so
// registry reads never need to reset or trust a mutable working tree.
async function committedSpecDigest(git, cwd, revision, spec) {
  try {
    const prefix = `.specs/${spec}/`;
    const listing = await git.run(["ls-tree", "-r", "-z", revision, "--", prefix], { cwd });
    const files = [];
    for (const record of listing.stdout.split("\0").filter(Boolean)) {
      const match = /^(100644|100755) blob [0-9a-f]{40,64}\t([\s\S]+)$/u.exec(record);
      if (!match || !match[2].startsWith(prefix)) return null;
      const relative = match[2].slice(prefix.length);
      if (!relative || relative.split("/").some((part) => !part || part === "." || part === ".." || part.includes("\\"))) return null;
      const bytes = await git.showBytes(revision, match[2], { cwd });
      files.push({ path: relative, bytes: bytes.length, sha256: sha256(bytes) });
    }
    files.sort((a, b) => {
      const left = a.path.split("/");
      const right = b.path.split("/");
      for (let i = 0; i < Math.min(left.length, right.length); i += 1) {
        if (left[i] !== right[i]) return left[i] < right[i] ? -1 : 1;
      }
      return left.length - right.length;
    });
    return sha256(Buffer.from(files.map((entry) => `${entry.path}\0${entry.sha256}\0${entry.bytes}\n`).join(""), "utf8"));
  } catch { return null; }
}

function catalogSlugs(catalogEnvelope) {
  const data = catalogEnvelope?.data;
  return Array.isArray(data?.specs) ? data.specs : [];
}

/**
 * Projected registry index (FR-9): per project, per spec — slug, authored
 * status/version, directory digest, claim state, published pointer. Rebuilt
 * from git on every call; never authoritative for content.
 */
export async function buildRegistryIndex({ mounts, claims, ledger, scope }) {
  const requestScope = requireScope(scope, "buildRegistryIndex");
  const indexProjects = [];
  // The index is built for exactly the caller's projects: another principal's
  // repository is never mounted, fetched or counted as a side effect.
  for (const projectId of requestScope.projects) {
    let root, service;
    try {
      root = await mounts.projectRoot(projectId);
      service = mounts.serviceFor(projectId);
    } catch (error) {
      // Unbound project or invalid binding: it exists but has no readable corpus.
      indexProjects.push({ id: projectId, error: error?.code ?? "MOUNT_UNAVAILABLE" });
      continue;
    }
    const state = await service.ensure();
    if (state.status === "error") {
      indexProjects.push({ id: projectId, error: state.readerError?.code ?? "ADAPTER_READ_ERROR" });
      continue;
    }
    const catalog = await service.runQuery("catalog", { view: "specs" }, { requestId: null });
    const specs = [];
    for (const slug of catalogSlugs(catalog)) {
      const worktree = await mounts.worktreeFor(projectId, slug, { fetch: false, preserveChanges: true });
      const specPath = `.specs/${slug}`;
      const authored = await readAuthoredFields(worktree.git, worktree.cwd, worktree.head, `${specPath}/README.md`);
      const digest = await committedSpecDigest(worktree.git, worktree.cwd, worktree.head, slug);
      const claim = claims.get(projectId, slug);
      const published = ledger.getLedger(`${projectId}/${slug}`)[0] ?? null;
      const lastChange = await gitLastChange(worktree.git, worktree.cwd, worktree.head, specPath);
      specs.push({
        slug,
        branch: worktree.branch,
        status: authored.status,
        version: authored.version,
        ...(authored.metadataDiagnostics ? { metadataDiagnostics: authored.metadataDiagnostics } : {}),
        digest,
        owner: lastChange.owner,
        claim: claim ? { holder: claim.holder, expiresAt: new Date(claim.expiresAtMs).toISOString() } : null,
        published: published ? { version: published.version, digest: published.digest, commit: published.commitSha, publishedAt: published.publishedAt } : null,
        updatedAt: lastChange.updatedAt,
      });
    }
    indexProjects.push({ id: projectId, specs });
  }
  return { projects: indexProjects };
}
