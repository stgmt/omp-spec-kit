// One-shot migration of a project glossary from the former Markdown table on
// the `glossary` branch to the canonical YAML document. Runtime code never
// imports this module's legacy parser; after migration the branch carries only
// GLOSSARY.yaml for the project and the store reads YAML exclusively.
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { parseGlossary as parseLegacyGlossary, GLOSSARY_MAX_BYTES as LEGACY_GLOSSARY_MAX_BYTES } from "./legacy-glossary-md.mjs";
import { GLOSSARY_MAX_BYTES, normalizeGlossaryText, parseGlossary, serializeGlossary } from "../../src/kernel/glossary.js";
import { GLOSSARY_BRANCH, GLOSSARY_FILE, glossaryPath } from "../../src/service/glossary-store.js";

export const LEGACY_GLOSSARY_FILE = "GLOSSARY.md";

function migrationError(code, message, extra = {}) {
  const error = new Error(message);
  error.code = code;
  Object.assign(error, extra);
  return error;
}

/** Convert one legacy Markdown glossary document to the canonical YAML text. */
export function convertLegacyGlossaryMarkdown(text) {
  if (typeof text !== "string") throw new TypeError("legacy glossary text must be a string");
  if (Buffer.byteLength(text, "utf8") > LEGACY_GLOSSARY_MAX_BYTES) {
    throw migrationError("GLOSSARY_MIGRATION_INVALID", `legacy glossary exceeds ${LEGACY_GLOSSARY_MAX_BYTES} bytes`);
  }
  const legacy = parseLegacyGlossary(text);
  if (!legacy.ok) {
    const details = legacy.errors.map((entry) => `${entry.code}: ${entry.message}`).join("; ");
    throw migrationError("GLOSSARY_LEGACY_INVALID", `legacy glossary is invalid: ${details}`, { errors: legacy.errors });
  }
  const terms = legacy.terms.map((term) => ({
    term: term.term,
    definition: term.definition,
    forbiddenForms: [...(term.forbiddenForms ?? [])],
  }));
  const yaml = serializeGlossary(terms);
  if (Buffer.byteLength(yaml, "utf8") > GLOSSARY_MAX_BYTES) {
    throw migrationError("GLOSSARY_MIGRATION_INVALID", `migrated glossary exceeds ${GLOSSARY_MAX_BYTES} bytes`);
  }
  const parsed = parseGlossary(yaml);
  if (!parsed.ok) {
    const details = parsed.errors.map((entry) => `${entry.code}: ${entry.message}`).join("; ");
    throw migrationError("GLOSSARY_MIGRATION_INVALID", `migrated YAML failed validation: ${details}`, { errors: parsed.errors });
  }
  if (parsed.terms.length !== terms.length) {
    throw migrationError("GLOSSARY_MIGRATION_INVALID", "migrated YAML lost glossary terms");
  }
  const expected = new Map(terms.map((term) => [normalizeGlossaryText(term.term), term]));
  for (const term of parsed.terms) {
    const source = expected.get(normalizeGlossaryText(term.term));
    if (!source || source.definition !== term.definition ||
        JSON.stringify(source.forbiddenForms.map(normalizeGlossaryText)) !== JSON.stringify(term.forbiddenForms.map(normalizeGlossaryText))) {
      throw migrationError("GLOSSARY_MIGRATION_INVALID", `migrated term "${term.term}" differs from the legacy source`);
    }
  }
  return { yaml, terms: parsed.terms, legacyTerms: legacy.terms.length, sha256: parsed.sha256 };
}

function git(root, args, options = {}) {
  try {
    return execFileSync("git", ["-C", root, ...args], {
      encoding: "utf8",
      input: options.input,
      env: options.env ?? process.env,
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
    });
  } catch (error) {
    const detail = String(error?.stderr ?? error?.message ?? error).trim();
    throw migrationError("GLOSSARY_GIT_FAILED", `git ${args[0]} failed: ${detail}`, { gitError: detail });
  }
}

function tryResolve(root, ref) {
  try {
    return git(root, ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`]).trim();
  } catch {
    return null;
  }
}

function resolveSourceBranch(root, branch) {
  const targetRef = `refs/heads/${branch}`;
  const local = tryResolve(root, targetRef);
  if (local) return { baseCommit: local, sourceRef: targetRef, targetRef };
  const remoteRef = `refs/remotes/origin/${branch}`;
  const remote = tryResolve(root, remoteRef);
  if (remote) return { baseCommit: remote, sourceRef: remoteRef, targetRef };
  throw migrationError("GLOSSARY_BRANCH_MISSING", `the ${branch} branch does not exist`);
}

/**
 * Inspect or migrate one project glossary inside a Git repository.
 * Dry-run is the default. `apply: true` replaces the legacy Markdown file with
 * GLOSSARY.yaml in one commit on the local glossary branch while preserving
 * every other path on that branch.
 */
export function migrateGlossaryInRepository({
  cwd = process.cwd(),
  project,
  branch = GLOSSARY_BRANCH,
  apply = false,
} = {}) {
  const yamlPath = glossaryPath(project);
  if (yamlPath === null) throw migrationError("GLOSSARY_PROJECT_INVALID", "project must be an owner/project identifier");
  if (yamlPath.split("/").at(-1) !== GLOSSARY_FILE) {
    throw migrationError("GLOSSARY_MIGRATION_INVALID", `canonical glossary file must be ${GLOSSARY_FILE}`);
  }
  const legacyPath = yamlPath.replace(/GLOSSARY\.yaml$/u, LEGACY_GLOSSARY_FILE);
  const prefix = `${path.posix.dirname(yamlPath)}/`;
  const root = git(cwd, ["rev-parse", "--show-toplevel"]).trim();
  const { baseCommit, sourceRef, targetRef } = resolveSourceBranch(root, branch);
  const listed = git(root, ["ls-tree", "-r", "-z", "--name-only", baseCommit, "--", prefix]);
  const paths = new Set(listed.split("\u0000").filter(Boolean));
  const hasLegacy = paths.has(legacyPath);
  const hasYaml = paths.has(yamlPath);
  if (!hasLegacy && !hasYaml) {
    throw migrationError("GLOSSARY_FILE_MISSING", `branch ${branch} has no glossary for project ${project}`);
  }
  if (!hasLegacy && hasYaml) {
    const existing = git(root, ["show", `${baseCommit}:${yamlPath}`]);
    const parsed = parseGlossary(existing);
    if (!parsed.ok) {
      throw migrationError("GLOSSARY_MIGRATION_CONFLICT", `${yamlPath} already exists but is not a valid YAML glossary`, { errors: parsed.errors });
    }
    return {
      status: "already-migrated", changed: false, valid: true, yaml: existing, terms: parsed.terms,
      legacyPath, yamlPath, baseRef: sourceRef, targetRef, baseCommit, commit: baseCommit,
    };
  }
  if (hasLegacy && hasYaml) {
    throw migrationError("GLOSSARY_MIGRATION_CONFLICT", `both ${legacyPath} and ${yamlPath} exist on ${branch}; resolve the conflict manually`);
  }
  const legacyText = git(root, ["show", `${baseCommit}:${legacyPath}`]);
  const converted = convertLegacyGlossaryMarkdown(legacyText);
  const result = {
    status: apply ? "migrated" : "preview", changed: false,
    ...converted, legacyPath, yamlPath, baseRef: sourceRef, targetRef, baseCommit, commit: baseCommit,
  };
  if (!apply) return result;

  const blob = git(root, ["hash-object", "-w", "--stdin"], { input: Buffer.from(converted.yaml, "utf8") }).trim();
  const tempDir = mkdtempSync(path.join(tmpdir(), "omp-glossary-migration-"));
  try {
    const env = { ...process.env, GIT_INDEX_FILE: path.join(tempDir, "index") };
    git(root, ["read-tree", baseCommit], { env });
    git(root, ["update-index", "--add", "--cacheinfo", `100644,${blob},${yamlPath}`], { env });
    git(root, ["update-index", "--force-remove", "--", legacyPath], { env });
    const tree = git(root, ["write-tree"], { env }).trim();
    const message = `glossary: migrate ${project} from ${LEGACY_GLOSSARY_FILE} to ${GLOSSARY_FILE}`;
    const newCommit = git(root, ["commit-tree", tree, "-p", baseCommit, "-m", message]).trim();
    if (sourceRef === targetRef) git(root, ["update-ref", targetRef, newCommit, baseCommit]);
    else {
      if (tryResolve(root, targetRef)) {
        throw migrationError("GLOSSARY_MIGRATION_CONFLICT", `${targetRef} appeared during migration; rerun the command`);
      }
      git(root, ["update-ref", targetRef, newCommit]);
    }
    return { ...result, status: "migrated", changed: true, commit: newCommit };
  } finally {
    rmSync(tempDir, { recursive: true, force: true });
  }
}
