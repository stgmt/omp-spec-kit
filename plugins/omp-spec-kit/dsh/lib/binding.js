/**
 * Project binding for the DSH port.
 *
 * The only writable binding store is the same user-level
 * `omp-spec-kit/config.json` used by OMP/Claude/Codex/OpenCode. It is keyed by
 * the workspace's canonical Git origin. The old DSH `~/.agents/.../projects.json`
 * and the repo-local `.omp-spec-kit/project.json` are migration inputs only:
 * they are read once, copied to the user config, and deleted.
 */
import { existsSync, readFileSync, realpathSync, unlinkSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import {
  bindProjectToUserConfig,
  bindRepositoryToUserConfig,
  gitRepositoryForWorkspace,
  migrateLegacyProjectBinding,
  readLegacyProjectBinding,
  removeLegacyProjectBinding,
} from "../upstream/enforcement/project-binding.js";
import { readUserConfig, updateUserConfig, userConfigPath } from "../upstream/enforcement/user-config.js";
import { isValidProjectId } from "../upstream/kernel/project-id.js";

export const BINDINGS_SCHEMA = "omp-spec-kit/dsh-projects@1";
export const LEGACY_SCHEMA = "omp-spec-kit/project-binding@1";
export const BINDINGS_DIRECTORY = "omp-spec-kit";
export const BINDINGS_FILE = "projects.json";

function isRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function nonEmptyString(value) {
  return typeof value === "string" && value.trim() !== "";
}

/** Shared agent-config root, retained for diagnostics and legacy migration. */
export function agentsHome({ env = process.env, home = homedir(), directory } = {}) {
  if (nonEmptyString(directory)) return path.resolve(directory);
  const configured = env.DSH_AGENTS_HOME;
  return path.resolve(nonEmptyString(configured) ? configured : path.join(home, ".agents"));
}

/** The canonical user configuration path (kept under the historical name). */
export function bindingsPath(options = {}) {
  return userConfigPath({
    env: options.env ?? process.env,
    platform: options.platform ?? process.platform,
    home: options.home ?? homedir(),
    ...(options.timeoutMs !== undefined ? { timeoutMs: options.timeoutMs } : {}),
    ...(options.staleMs !== undefined ? { staleMs: options.staleMs } : {}),
  });
}

function legacyStorePath(options = {}) {
  return path.join(agentsHome(options), BINDINGS_DIRECTORY, BINDINGS_FILE);
}

/** Resolve symlinks for the workspace identity; a missing path keeps the lexical form. */
export function canonicalWorkspace(root) {
  const absolute = path.resolve(root);
  try { return path.normalize(realpathSync.native(absolute)); } catch { return path.normalize(absolute); }
}

export function bindingKey({ repository }) {
  return nonEmptyString(repository) ? `git:${repository}` : null;
}

function configOptions(options = {}) {
  return {
    env: options.env ?? process.env,
    platform: options.platform ?? process.platform,
    home: options.home ?? homedir(),
  };
}

/** Config-derived view retained for diagnostics/tests. */
export function readBindings(options = {}) {
  const config = readUserConfig(configOptions(options));
  const bindings = {};
  for (const [repository, entry] of Object.entries(config.repositories ?? {})) {
    bindings[`git:${repository}`] = { project: entry.project, repository };
  }
  return { schema: BINDINGS_SCHEMA, bindings };
}

/** Read one legacy repository-local record without routing through it. */
export function readLegacyBinding(root, options = {}) {
  return readLegacyProjectBinding(root);
}

/** Migrate the repo-local file and the old DSH store into the user config. */
export function migrateLegacyBinding(root, options = {}) {
  const report = { migrated: [], removed: [], errors: [] };
  try {
    const repo = migrateLegacyProjectBinding(root, { ...configOptions(options), thorough: options.thorough === true });
    if (repo.migrated) report.migrated.push({ source: "repo", project: repo.project, repository: repo.repository });
    report.removed.push(...(repo.legacyRemoved ?? []));
    if (repo.error !== undefined) report.errors.push(repo.error);
  } catch (error) {
    report.errors.push(error instanceof Error ? error.message : String(error));
  }

  const store = legacyStorePath(options);
  if (existsSync(store)) {
    try {
      const parsed = JSON.parse(readFileSync(store, "utf8"));
      if (!isRecord(parsed) || parsed.schema !== BINDINGS_SCHEMA || !isRecord(parsed.bindings)) {
        throw new Error(`invalid legacy DSH binding store: ${store}`);
      }
      const migrated = [];
      for (const [key, entry] of Object.entries(parsed.bindings)) {
        if (!isRecord(entry) || !isValidProjectId(entry.project)) throw new Error(`invalid binding entry: ${key}`);
        let repository = null;
        if (key.startsWith("git:")) repository = key.slice(4);
        else if (key.startsWith("dir:")) repository = gitRepositoryForWorkspace(key.slice(4));
        if (repository === null) {
          report.errors.push(`legacy binding ${key} has no usable Git origin; left in place`);
          continue;
        }
        try {
          bindRepositoryToUserConfig(repository, entry.project, { ...configOptions(options), replace: false });
          migrated.push({ source: "dsh-store", project: entry.project, repository });
        } catch (error) {
          report.errors.push(`legacy DSH binding ${key} conflicts with the canonical user config: ${error instanceof Error ? error.message : String(error)}`);
        }
      }
      if (migrated.length === Object.keys(parsed.bindings).length) {
        unlinkSync(store);
        report.removed.push(store);
        report.migrated.push(...migrated);
      } else {
        report.migrated.push(...migrated);
      }
    } catch (error) {
      report.errors.push(error instanceof Error ? error.message : String(error));
    }
  }
  return report;
}

/** Resolve the project for one workspace from the central user config. */
export function resolveProjectBinding(root, options = {}) {
  const workspace = canonicalWorkspace(root);
  const repository = nonEmptyString(options.repository) ? options.repository : gitRepositoryForWorkspace(workspace);
  const result = {
    root: workspace,
    repository: repository ?? null,
    project: null,
    source: "none",
    key: null,
    legacyFile: readLegacyProjectBinding(workspace)?.file ?? null,
    errors: [],
  };
  const migration = migrateLegacyBinding(workspace, options);
  result.errors.push(...migration.errors);
  if (migration.removed.includes(result.legacyFile)) result.legacyFile = null;

  if (!nonEmptyString(repository)) return result;
  try {
    const config = readUserConfig(configOptions(options));
    const project = config.repositories?.[repository]?.project;
    if (isValidProjectId(project)) {
      return { ...result, project, source: "user", key: `git:${repository}` };
    }
  } catch (error) {
    result.errors.push(error instanceof Error ? error.message : String(error));
  }
  return result;
}

export function safeProjectBinding(root, options = {}) {
  try { return resolveProjectBinding(root, options); } catch (error) {
    return {
      root: canonicalWorkspace(root), repository: null, project: null, source: "none",
      key: null, legacyFile: null, errors: [error instanceof Error ? error.message : String(error)],
    };
  }
}

/** Persist one project; refuses without a Git origin unless one is supplied. */
export function writeBinding(root, project, options = {}) {
  const repository = options.repository ?? gitRepositoryForWorkspace(root);
  if (repository === null) {
    throw new Error("PROJECT_REQUIRED: this workspace has no usable Git origin. Configure a remote origin before binding the project.");
  }
  const record = bindRepositoryToUserConfig(repository, project, { ...configOptions(options), replace: true });
  removeLegacyProjectBinding(root);
  return {
    ...record,
    source: "user",
    key: `git:${record.repository}`,
    workspace: canonicalWorkspace(root),
  };
}

/** Remove the binding for this workspace from the user config. */
export function removeBinding(root, options = {}) {
  const workspace = canonicalWorkspace(root);
  const repository = options.repository ?? gitRepositoryForWorkspace(workspace);
  let removed = false;
  if (repository !== null) {
    updateUserConfig((config) => {
      const repositories = { ...(config.repositories ?? {}) };
      if (Object.hasOwn(repositories, repository)) {
        delete repositories[repository];
        removed = true;
      }
      return { ...config, repositories };
    }, configOptions(options));
  }
  const legacy = readLegacyProjectBinding(workspace);
  if (legacy !== null) {
    removeLegacyProjectBinding(workspace);
    removed = true;
  }
  return removed;
}

export function projectRequiredText(binding) {
  const prefix = "PROJECT_REQUIRED:";
  if (binding?.project) return `${prefix} the spec call must include "project": "${binding.project}". Read through mcp__omp-spec-kit__spec_catalog or mcp__omp-spec-kit__spec_documents; write only through mcp__omp-spec-kit__spec_patch.`;
  const configPath = userConfigPath(configOptions());
  return [
    `${prefix} this workspace has no project binding in ${configPath}.`,
    "Run the installer with --project owner/project or /spec-kit-bind owner/project, and ensure git remote origin is configured.",
  ].join("\n");
}