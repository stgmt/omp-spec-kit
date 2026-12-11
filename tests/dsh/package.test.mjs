import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, it } from "node:test";

const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const packageRoot = path.join(repositoryRoot, "hosts", "dsh", "omp-spec-kit-dsh");
const mainPackageRoot = path.join(repositoryRoot, "plugins", "omp-spec-kit");
const bundledRoot = path.join(mainPackageRoot, "dsh");

function readJson(relative) {
  return JSON.parse(readFileSync(path.join(packageRoot, relative), "utf8"));
}

describe("DSH bundle package contract", () => {
  it("passes the independent verifier", () => {
    const output = execFileSync(process.execPath, [path.join(repositoryRoot, "scripts", "verify-dsh-bundle.mjs")], {
      cwd: repositoryRoot,
      encoding: "utf8",
    });
    assert.match(output, /verified DSH bundle: omp-spec-kit-dsh@0\.1\.0/u);
  });

  it("declares one DSH bundle patch and no runtime dependencies", () => {
    const manifest = readJson("package.json");
    assert.equal(manifest.name, "omp-spec-kit-dsh");
    assert.equal(manifest.dsh.bundle.patch, "./cordis.patch.yml");
    assert.match(manifest.engines.dsh, /^>=0\.2\.2-rc\.5/u);
    assert.equal(manifest.dependencies, undefined);
    assert.equal(manifest.peerDependencies, undefined);
  });

  it("exports every row the patch mounts", () => {
    const manifest = readJson("package.json");
    for (const subpath of ["./gate", "./session", "./skills", "./doctor", "./update"]) {
      const target = manifest.exports[subpath];
      assert.equal(typeof target, "string", subpath);
      assert.equal(existsSync(path.join(packageRoot, target)), true, `${subpath} -> ${target}`);
    }
  });

  it("mounts the external registry row with credential templates", () => {
    const patch = readFileSync(path.join(packageRoot, "cordis.patch.yml"), "utf8");
    assert.match(patch, /serverName: omp-spec-kit/u);
    assert.match(patch, /transport: streamable-http/u);
    assert.match(patch, /\$\{credential:OMP_SPEC_REGISTRY_URL\}/u);
    assert.match(patch, /Bearer \$\{credential:OMP_SPEC_REGISTRY_TOKEN\}/u);
    assert.match(patch, /expandTemplates: true/u);
    assert.match(patch, /failOnStartupError: false/u);
    for (const id of ["mcp-omp-spec-kit", "omp-spec-kit-gate", "omp-spec-kit-session", "omp-spec-kit-skills", "omp-spec-kit-doctor", "omp-spec-kit-update"]) {
      assert.match(patch, new RegExp(`id: ${id}\n`, "u"));
    }
    assert.match(patch, /^- id: credentials\n  name: '@deepseek-ai\/dsh-credentials-local'/mu);
    assert.doesNotMatch(patch, /\bstdio\b|command:|args:|cwd:/u);
  });

  it("ships the same layer inside the main omp-spec-kit package", () => {
    const main = JSON.parse(readFileSync(path.join(mainPackageRoot, "package.json"), "utf8"));
    assert.equal(main.dsh.bundle.patch, "./dsh/cordis.patch.yml");
    assert.equal(main.engines.dsh, ">=0.2.2-rc.5");
    assert.ok(main.files.includes("dsh/"));
    for (const subpath of ["./dsh/gate", "./dsh/session", "./dsh/skills", "./dsh/doctor", "./dsh/update"]) {
      assert.equal(typeof main.exports[subpath], "string", subpath);
      assert.equal(existsSync(path.join(mainPackageRoot, main.exports[subpath])), true, subpath);
    }
    const manifest = JSON.parse(readFileSync(path.join(bundledRoot, "manifest.json"), "utf8"));
    assert.equal(manifest.schema, "omp-spec-kit-dsh-bundle@1");
    assert.ok(Object.keys(manifest.files).length >= 40);
    assert.equal(existsSync(path.join(bundledRoot, "package.json")), false);
    const patch = readFileSync(path.join(bundledRoot, "cordis.patch.yml"), "utf8");
    for (const name of ["gate", "session", "skills", "doctor", "update"]) {
      assert.match(patch, new RegExp(`name: 'omp-spec-kit/dsh/${name}'`, "u"));
    }
    assert.doesNotMatch(patch, /omp-spec-kit-dsh\//u);
  });

  it("keeps generated upstream bytes pinned by hash", () => {
    const manifest = readJson("upstream/manifest.json");
    assert.equal(manifest.schema, "omp-spec-kit-dsh-upstream@1");
    const sourceVersion = JSON.parse(readFileSync(path.join(mainPackageRoot, "package.json"), "utf8")).version;
    assert.equal(manifest.upstreamVersion, sourceVersion, "upstreamVersion must follow the live package version");
    const entries = Object.entries(manifest.files);
    assert.ok(entries.length >= 20);
    for (const [relative, value] of entries) {
      assert.match(relative, /^[a-z0-9/._-]+$/u);
      assert.match(value.sha256, /^[0-9a-f]{64}$/u);
      assert.equal(existsSync(path.join(packageRoot, "upstream", ...relative.split("/"))), true, relative);
    }
  });
});
