import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { after, describe, it } from "node:test";
import {
  agentsHome,
  migrateLegacyBinding,
  bindingsPath,
  readBindings,
  removeBinding,
  resolveProjectBinding,
  writeBinding,
} from "../../hosts/dsh/omp-spec-kit-dsh/lib/binding.js";
import { bindingOptions, cleanupTempDirs, gitWorkspace, tempDir, writeJson } from "./helpers.mjs";

after(cleanupTempDirs);

function legacy(root, project = "legacy/project") {
  writeJson(path.join(root, ".omp-spec-kit", "project.json"), {
    schema: "omp-spec-kit/project-binding@1",
    project,
  });
}

describe("DSH project binding", () => {
  it("resolves the agents root from an explicit directory, the DSH variable, or the home default", () => {
    assert.equal(agentsHome({ directory: "C:/explicit" }), path.resolve("C:/explicit"));
    assert.equal(agentsHome({ env: { DSH_AGENTS_HOME: "C:/shared" }, home: "C:/home" }), path.resolve("C:/shared"));
    assert.equal(agentsHome({ env: {}, home: "C:/home" }), path.resolve("C:/home/.agents"));
  });

  it("writes the canonical user config and resolves the repository binding", () => {
    const base = tempDir("dsh-bind-user-");
    const root = gitWorkspace();
    const options = bindingOptions(base);
    const written = writeBinding(root, "owner/project", options);
    assert.equal(written.source, "user");
    assert.equal(existsSync(bindingsPath(options)), true);
    assert.equal(JSON.parse(readFileSync(bindingsPath(options), "utf8")).repositories["github.com/owner/project"].project, "owner/project");
    const resolved = resolveProjectBinding(root, options);
    assert.equal(resolved.project, "owner/project");
    assert.equal(resolved.source, "user");
    assert.equal(resolved.root, root);
    assert.deepEqual(resolved.errors, []);
  });

  it("keys a repository binding across workspaces of the same repository", () => {
    const base = tempDir("dsh-bind-worktree-");
    const first = gitWorkspace("github.com/owner/project");
    const second = gitWorkspace("github.com/owner/project");
    const options = bindingOptions(base);
    writeBinding(first, "owner/project", options);
    const resolved = resolveProjectBinding(second, options);
    assert.equal(resolved.project, "owner/project");
    assert.equal(resolved.source, "user");
    assert.equal(resolved.key, "git:github.com/owner/project");
  });

  it("reads the canonical user config instead of a repo-local record", () => {
    const base = tempDir("dsh-bind-config-");
    const root = gitWorkspace("github.com/owner/project");
    const options = bindingOptions(base);
    writeJson(bindingsPath(options), { repositories: { "github.com/owner/project": { project: "owner/project" } } });
    const resolved = resolveProjectBinding(root, options);
    assert.equal(resolved.project, "owner/project");
    assert.equal(resolved.source, "user");
    assert.equal(existsSync(path.join(root, ".omp-spec-kit")), false);
  });

  it("migrates a repo-local legacy record into the user config and deletes it", () => {
    const base = tempDir("dsh-bind-legacy-");
    const root = gitWorkspace("github.com/owner/project");
    const options = bindingOptions(base);
    legacy(root, "legacy/project");
    const resolved = resolveProjectBinding(root, options);
    assert.equal(resolved.project, "legacy/project");
    assert.equal(resolved.source, "user");
    assert.equal(resolved.legacyFile, null);
    assert.equal(existsSync(path.join(root, ".omp-spec-kit", "project.json")), false);
    assert.equal(JSON.parse(readFileSync(bindingsPath(options), "utf8")).repositories["github.com/owner/project"].project, "legacy/project");
  });

  it("migrates the old DSH store and removes it", () => {
    const base = tempDir("dsh-bind-store-");
    const root = gitWorkspace("github.com/owner/project");
    const options = bindingOptions(base);
    const store = path.join(base, "agents", "omp-spec-kit", "projects.json");
    writeJson(store, {
      schema: "omp-spec-kit/dsh-projects@1",
      bindings: { "git:github.com/owner/project": { project: "owner/project", repository: "github.com/owner/project" } },
    });
    const resolved = resolveProjectBinding(root, options);
    assert.equal(resolved.project, "owner/project");
    assert.equal(existsSync(store), false);
    assert.equal(JSON.parse(readFileSync(bindingsPath(options), "utf8")).repositories["github.com/owner/project"].project, "owner/project");
  });

  it("refuses to overwrite a canonical binding from the old DSH store", () => {
    const base = tempDir("dsh-bind-conflict-");
    const root = gitWorkspace("github.com/owner/project");
    const options = bindingOptions(base);
    writeJson(bindingsPath(options), { repositories: { "github.com/owner/project": { project: "canonical/project" } } });
    const store = path.join(base, "agents", "omp-spec-kit", "projects.json");
    writeJson(store, {
      schema: "omp-spec-kit/dsh-projects@1",
      bindings: { "git:github.com/owner/project": { project: "legacy/project" } },
    });
    const resolved = resolveProjectBinding(root, options);
    assert.equal(resolved.project, "canonical/project");
    assert.equal(resolved.source, "user");
    assert.match(resolved.errors.join(" "), /conflict/iu);
    assert.equal(existsSync(store), true, "the conflicting legacy store is left in place");
  });

  it("refuses duplicate legacy records instead of deleting the unconverted one", () => {
    const base = tempDir("dsh-bind-duplicate-");
    const root = gitWorkspace("github.com/owner/project");
    const sub = path.join(root, "sub");
    mkdirSync(sub, { recursive: true });
    legacy(root, "root/project");
    legacy(sub, "sub/project");
    const options = bindingOptions(base);
    const report = migrateLegacyBinding(sub, { ...options, thorough: true });
    assert.equal(report.migrated.length, 0);
    assert.match(report.errors.join(" "), /multiple legacy records disagree/iu);
    assert.equal(existsSync(path.join(root, ".omp-spec-kit", "project.json")), true);
    assert.equal(existsSync(path.join(sub, ".omp-spec-kit", "project.json")), true);
    assert.equal(existsSync(bindingsPath(options)), false);
  });

  it("reports a malformed legacy record and leaves it for repair", () => {
    const base = tempDir("dsh-bind-invalid-");
    const root = gitWorkspace("github.com/owner/project");
    const file = path.join(root, ".omp-spec-kit", "project.json");
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, "{not json");
    const report = migrateLegacyBinding(root, { ...bindingOptions(base), thorough: true });
    assert.equal(report.migrated.length, 0);
    assert.match(report.errors.join(" "), /invalid legacy binding JSON/iu);
    assert.equal(existsSync(file), true);
  });

  it("reports a corrupt legacy store without inventing a project", () => {
    const base = tempDir("dsh-bind-corrupt-");
    const root = gitWorkspace("github.com/owner/project");
    const options = bindingOptions(base);
    const store = path.join(base, "agents", "omp-spec-kit", "projects.json");
    mkdirSync(path.dirname(store), { recursive: true });
    writeFileSync(store, "{not json");
    const resolved = resolveProjectBinding(root, options);
    assert.equal(resolved.project, null);
    assert.equal(resolved.source, "none");
    assert.match(resolved.errors.join(" "), /legacy DSH binding store|JSON/iu);
  });

  it("leaves no temp or lock file behind after a write", () => {
    const base = tempDir("dsh-bind-clean-");
    const root = gitWorkspace("github.com/owner/project");
    const options = bindingOptions(base);
    writeBinding(root, "owner/project", options);
    const names = readdirSync(path.dirname(bindingsPath(options)));
    assert.equal(names.some((name) => name.endsWith(".tmp") || name.endsWith(".lock")), false);
  });

  it("times out instead of writing through a held config lock", () => {
    const base = tempDir("dsh-bind-lock-");
    const root = gitWorkspace("github.com/owner/project");
    const options = bindingOptions(base);
    mkdirSync(path.dirname(bindingsPath(options)), { recursive: true });
    writeFileSync(bindingsPath(options) + ".lock", "held");
    assert.throws(() => writeBinding(root, "owner/project", { ...options, timeoutMs: 50 }), /USER_CONFIG_LOCK_TIMEOUT/u);
  });

  it("does not create a .omp-spec-kit directory in the workspace", () => {
    const base = tempDir("dsh-bind-workspace-");
    const root = gitWorkspace("github.com/owner/project");
    const options = bindingOptions(base);
    writeBinding(root, "owner/project", options);
    assert.equal(existsSync(path.join(root, ".omp-spec-kit")), false);
  });

  it("removes the repository from the canonical config", () => {
    const base = tempDir("dsh-bind-remove-");
    const root = gitWorkspace("github.com/owner/project");
    const options = bindingOptions(base);
    writeBinding(root, "owner/project", options);
    assert.equal(removeBinding(root, options), true);
    assert.deepEqual(readBindings(options).bindings, {});
  });
});