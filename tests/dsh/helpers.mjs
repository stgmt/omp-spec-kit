import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const tempDirs = [];

export function tempDir(prefix) {
  const dir = mkdtempSync(path.join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

export function cleanupTempDirs() {
  for (const dir of tempDirs.splice(0)) {
    try {
      rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
    } catch {
      // A leaked temp directory must not fail an otherwise green test.
    }
  }
}

export function gitWorkspace(repository = "github.com/owner/project", prefix = "dsh-spec-git-") {
  const root = workspace(prefix);
  execFileSync("git", ["init", "-q"], { cwd: root });
  execFileSync("git", ["remote", "add", "origin", `https://${repository}.git`], { cwd: root });
  return root;
}

export function workspace(prefix = "dsh-spec-ws-") {
  const root = tempDir(prefix);
  mkdirSync(path.join(root, ".specs", "sub"), { recursive: true });
  writeFileSync(path.join(root, ".specs", "spec.md"), "# Spec\n");
  writeFileSync(path.join(root, ".specs", "sub", "doc.md"), "# Doc\n");
  writeFileSync(path.join(root, "guide.md"), "# Guide\n");
  return root;
}

export function binding(root, overrides = {}) {
  return {
    root,
    repository: "github.com/stgmt/omp-spec-kit",
    project: "stgmt/omp-spec-kit",
    source: "user",
    key: null,
    legacyFile: null,
    errors: [],
    ...overrides,
  };
}

/** Options that isolate the binding store and upstream config in a temp tree. */
export function bindingOptions(base, overrides = {}) {
  return {
    env: { XDG_CONFIG_HOME: path.join(base, "config") },
    home: base,
    platform: "linux",
    directory: path.join(base, "agents"),
    repository: null,
    gitTopLevel: false,
    ...overrides,
  };
}

export function writeJson(file, value) {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`);
}