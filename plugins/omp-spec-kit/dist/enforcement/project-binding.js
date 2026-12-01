/**
 * The one repo-local project selection record.
 *
 * A session's project is `<root>/.omp-spec-kit/project.json`, written once by
 * the installer for the workspace it configures. Every host reads it at call
 * time from the workspace that session is actually in, so a workspace switch
 * re-resolves only that session's project. There is no process-wide default,
 * no connection header and no value cached at install time.
 *
 * Shape (`.omp-spec-kit/project.json`):
 *
 *   { "schema": "omp-spec-kit/project-binding@1", "project": "owner/project" }
 *
 * The directory is the existing repo-local state convention (evidence streams
 * live beside it); only this file is git-ignored because it names one
 * workspace's binding.
 */
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

export const PROJECT_BINDING_SCHEMA = "omp-spec-kit/project-binding@1";
export const PROJECT_BINDING_DIR = ".omp-spec-kit";
export const PROJECT_BINDING_FILE = "project.json";

/** `owner/project`: a registry identity, never a filesystem path. */
const PROJECT_IDENTITY = /^[A-Za-z0-9][A-Za-z0-9._-]*\/[A-Za-z0-9][A-Za-z0-9._-]*$/u;

export function isProjectIdentity(value) {
  return typeof value === "string" && PROJECT_IDENTITY.test(value.trim());
}

const GIT_REMOTE_TIMEOUT_MS = 2000;

/**
 * The registry identity a remote URL points at, or null when it carries none.
 * Only `https://host/owner/project(.git)`, `ssh://git@host/owner/project`
 * and scp-style `git@host:owner/project.git` carry one: local or mirror
 * schemes (`file://`, `git://`, Windows drive paths) name no registry.
 */
export function projectIdentityFromRemote(remote) {
  const value = typeof remote === "string" ? remote.trim() : "";
  if (value === "") return null;
  let pathPart;
  const scheme = value.match(/^([A-Za-z][A-Za-z0-9+.-]*):\/\//u)?.[1]?.toLowerCase();
  if (scheme !== undefined) {
    if (scheme !== "https" && scheme !== "ssh") return null;
    try {
      pathPart = new URL(value).pathname;
    } catch {
      return null;
    }
  } else {
    const colon = value.indexOf(":");
    if (colon < 0 || /^[A-Za-z]?$/u.test(value.slice(0, colon))) return null;
    pathPart = value.slice(colon + 1);
  }
  const segments = pathPart
    .replace(/^\/+/u, "")
    .replace(/\/+$/u, "")
    .replace(/\.git$/u, "")
    .split("/")
    .filter(Boolean);
  if (segments.length < 2) return null;
  const project = `${segments[segments.length - 2]}/${segments[segments.length - 1]}`;
  return isProjectIdentity(project) ? project : null;
}

/** Read `origin` for this workspace; null when git or the remote is absent. */
export function deriveProjectFromGitRemote(root) {
  if (typeof root !== "string" || root === "") return null;
  let remote;
  try {
    remote = execFileSync("git", ["-C", root, "remote", "get-url", "origin"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      timeout: GIT_REMOTE_TIMEOUT_MS,
      windowsHide: true,
    });
  } catch {
    return null;
  }
  return projectIdentityFromRemote(remote);
}

/**
 * How to supply the workspace record, without prescribing a bind call that a
 * registered project does not need. Registry state is unreachable on these
 * offline paths, so the hint names the identity the origin remote implies and
 * sends the caller to the bindings list before spending a token.
 */
export function bindingRecordAdvice(root) {
  const file = projectBindingPath(root);
  const derived = deriveProjectFromGitRemote(root);
  const lines = [];
  if (derived === null) {
    lines.push(
      `Next: write {"schema":"${PROJECT_BINDING_SCHEMA}","project":"owner/project"} to ${file} — or run the installer with --project owner/project.`,
    );
    lines.push(
      'Check spec_repo {"action":"bindings"} first: a project that is already listed as active needs only this record, so bind with a fine-grained PAT only when the project is absent from that list.',
    );
  } else {
    lines.push(
      `Next: write {"schema":"${PROJECT_BINDING_SCHEMA}","project":"${derived}"} to ${file} — the origin remote resolves to ${derived}.`,
    );
    lines.push(
      `Check spec_repo {"action":"bindings"} first: ${derived} already listed as active means this record is the only missing piece and no token or bind call is needed; bind with a fine-grained PAT only when ${derived} is absent from that list.`,
    );
  }
  lines.push("Each MCP call then reads that record for the session's own workspace; no restart is needed to change projects.");
  return lines;
}

export function projectBindingPath(root) {
  return path.join(root, PROJECT_BINDING_DIR, PROJECT_BINDING_FILE);
}

/**
 * Read this workspace's project selection.
 * @returns {{project: string, file: string} | null} null when absent or malformed.
 */
export function readProjectBinding(root) {
  if (typeof root !== "string" || root === "") return null;
  const file = projectBindingPath(root);
  if (!existsSync(file)) return null;
  try {
    const parsed = JSON.parse(readFileSync(file, "utf8"));
    if (parsed?.schema !== PROJECT_BINDING_SCHEMA) return null;
    if (!isProjectIdentity(parsed?.project)) return null;
    return { project: parsed.project.trim(), file };
  } catch {
    return null;
  }
}

/**
 * Write this workspace's project selection. The caller must have an explicit
 * `owner/project`; there is no default to fall back to.
 */
export function writeProjectBinding(root, project) {
  if (!isProjectIdentity(project)) {
    throw new Error(
      `PROJECT_REQUIRED: --project must be an owner/project registry identity, received ${JSON.stringify(project ?? null)}`,
    );
  }
  const dir = path.join(root, PROJECT_BINDING_DIR);
  mkdirSync(dir, { recursive: true });
  const file = projectBindingPath(root);
  writeFileSync(file, `${JSON.stringify({ schema: PROJECT_BINDING_SCHEMA, project: project.trim() }, null, 2)}\n`);
  return file;
}

/** The actionable refusal a spec call gets when this workspace has no record. */
export function projectRequiredMessage(root) {
  return [
    "PROJECT_REQUIRED: this session's workspace has no project selection record.",
    ...bindingRecordAdvice(root),
  ].join("\n");
}
