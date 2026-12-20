import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { after, describe, it } from "node:test";
import {
  agentsHome,
  bindingsPath,
  readBindings,
  removeBinding,
  resolveProjectBinding,
  writeBinding,
} from "../../hosts/dsh/omp-spec-kit-dsh/lib/binding.js";
import { bindingOptions, cleanupTempDirs, tempDir, workspace, writeJson } from "./helpers.mjs";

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

  it("writes to ~/.agents and resolves the user binding", () => {
    const base = tempDir("dsh-bind-user-");
    const root = workspace();
    const options = bindingOptions(base);
    const written = writeBinding(root, "owner/project", options);
    assert.equal(written.source, "user");
    assert.equal(existsSync(bindingsPath(options)), true);
    const resolved = resolveProjectBinding(root, options);
    assert.equal(resolved.project, "owner/project");
    assert.equal(resolved.source, "user");
    assert.equal(resolved.root, root);
    assert.deepEqual(resolved.errors, []);
  });

  it("keys a repository binding across workspaces of the same repository", () => {
    const base = tempDir("dsh-bind-worktree-");
    const first = workspace();
    const second = workspace();
    const options = bindingOptions(base, { repository: "github.com/owner/project" });
    writeBinding(first, "owner/project", options);
    const resolved = resolveProjectBinding(second, options);
    assert.equal(resolved.project, "owner/project");
    assert.equal(resolved.source, "user");
    assert.match(resolved.key, /^git:github\.com\/owner\/project$/u);
  });

  it("keeps the upstream machine-wide config as a read-only fallback", () => {
    const base = tempDir("dsh-bind-upstream-");
    const root = workspace();
    const options = bindingOptions(base, { repository: "github.com/owner/project" });
    writeJson(path.join(base, "config", "omp-spec-kit", "config.json"), {
      repositories: { "github.com/owner/project": { project: "owner/project" } },
    });
    const resolved = resolveProjectBinding(root, options);
    assert.equal(resolved.project, "owner/project");
    assert.equal(resolved.source, "upstream");
    assert.equal(existsSync(path.join(root, ".omp-spec-kit")), false);
  });

  it("reads a legacy repository record without writing it", () => {
    const base = tempDir("dsh-bind-legacy-");
    const root = workspace();
    legacy(root, "legacy/project");
    const before = readFileSync(path.join(root, ".omp-spec-kit", "project.json"), "utf8");
    const resolved = resolveProjectBinding(root, bindingOptions(base));
    assert.equal(resolved.project, "legacy/project");
    assert.equal(resolved.source, "legacy");
    assert.equal(resolved.legacyFile, path.join(root, ".omp-spec-kit", "project.json"));
    assert.equal(readFileSync(path.join(root, ".omp-spec-kit", "project.json"), "utf8"), before);
  });

  it("prefers user > upstream > legacy", () => {
    const base = tempDir("dsh-bind-order-");
    const root = workspace();
    legacy(root, "legacy/project");
    writeJson(path.join(base, "config", "omp-spec-kit", "config.json"), {
      repositories: { "github.com/owner/project": { project: "upstream/project" } },
    });
    const options = bindingOptions(base, { repository: "github.com/owner/project" });
    writeBinding(root, "user/project", options);
    assert.equal(resolveProjectBinding(root, options).source, "user");
    removeBinding(root, options);
    assert.equal(resolveProjectBinding(root, options).source, "upstream");
    writeFileSync(path.join(base, "config", "omp-spec-kit", "config.json"), "{}\n");
    assert.equal(resolveProjectBinding(root, options).source, "legacy");
  });

  it("reports a corrupt store but still falls back safely", () => {
    const base = tempDir("dsh-bind-corrupt-");
    const root = workspace();
    const options = bindingOptions(base);
    mkdirSync(path.dirname(bindingsPath(options)), { recursive: true });
    writeFileSync(bindingsPath(options), "{ not json\n");
    const resolved = resolveProjectBinding(root, options);
    assert.equal(resolved.project, null);
    assert.equal(resolved.source, "none");
    assert.equal(resolved.errors.length, 1);
    assert.match(resolved.errors[0], /invalid JSON/u);
  });

  it("leaves no temp or lock file behind after a write", () => {
    const base = tempDir("dsh-bind-atomic-");
    const root = workspace();
    const options = bindingOptions(base);
    writeBinding(root, "owner/project", options);
    const directory = path.dirname(bindingsPath(options));
    const names = readdirSync(directory).sort();
    assert.deepEqual(names, ["projects.json"]);
    assert.equal(readBindings(options).bindings[Object.keys(readBindings(options).bindings)[0]].project, "owner/project");
  });

  it("times out instead of writing through a held lock", () => {
    const base = tempDir("dsh-bind-lock-");
    const root = workspace();
    const options = bindingOptions(base, { timeoutMs: 100, staleMs: 60000 });
    const file = bindingsPath(options);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file + ".lock", "");
    assert.throws(() => writeBinding(root, "owner/project", options), /BINDING_LOCK_TIMEOUT/u);
  });

  it("does not create a .omp-spec-kit directory in the workspace", () => {
    const base = tempDir("dsh-bind-hygiene-");
    const root = workspace();
    const options = bindingOptions(base);
    const before = readdirSync(root).sort();
    writeBinding(root, "owner/project", options);
    resolveProjectBinding(root, options);
    assert.deepEqual(readdirSync(root).sort(), before);
  });
});