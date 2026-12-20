import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { lstat, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { test } from "node:test";
import { startService } from "../../src/service/index.js";
import { isolateGitEnvironment } from "../helpers/git-env.mjs";
import { startMigrationAuthMock } from "./lib/migration-http-auth.mjs";

const exec = promisify(execFile);

test("hosted spec_documents reads long paths without altering Git configuration", { timeout: 90_000 }, async (t) => {
  isolateGitEnvironment();
  const parent = await realpath(tmpdir());
  const root = await mkdtemp(path.join(parent, "omp-longpath-http-"));
  const savedGlobal = process.env.GIT_CONFIG_GLOBAL;
  const savedSystem = process.env.GIT_CONFIG_NOSYSTEM;
  const fakeGlobal = path.join(root, "global.config");
  const globalContent = "[safe]\n\tdirectory = /fixture-only\n";
  await writeFile(fakeGlobal, globalContent);
  process.env.GIT_CONFIG_GLOBAL = fakeGlobal;
  process.env.GIT_CONFIG_NOSYSTEM = "1";
  const auth = await startMigrationAuthMock();
  let service;
  t.after(async () => {
    service?.sync?.stop();
    service?.store?.close?.();
    if (service?.server) {
      service.server.closeAllConnections?.();
      await new Promise((resolve) => service.server.close(resolve));
    }
    await auth.close();
    if (savedGlobal === undefined) delete process.env.GIT_CONFIG_GLOBAL; else process.env.GIT_CONFIG_GLOBAL = savedGlobal;
    if (savedSystem === undefined) delete process.env.GIT_CONFIG_NOSYSTEM; else process.env.GIT_CONFIG_NOSYSTEM = savedSystem;
    const stat = await lstat(root);
    assert.equal(stat.isSymbolicLink(), false);
    assert.equal(stat.isDirectory(), true);
    const actual = await realpath(root);
    assert.equal(path.dirname(actual), parent);
    assert.match(path.basename(actual), /^omp-longpath-http-[A-Za-z0-9]+$/u);
    await rm(actual, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
  });
  const project = "acme/gamma";
  const spec = `roadmap-demo-${"a".repeat(25)}`;
  const doc = `${spec}-use-cases.feature`;
  const content = "Feature: Long paths\n  Scenario: Read the specification\n    Given a long path\n    Then the document is visible\n";
  const bare = path.join(root, "specs.git");
  const seed = path.join(root, "seed");
  const specDir = path.join(seed, ".specs", spec);
  await mkdir(specDir, { recursive: true });
  await writeFile(path.join(seed, ".spec-kit.json"), JSON.stringify({ schema: "omp-spec-kit/spec-binding@1", project, spec,
    repo: bare, branch: `spec-${spec}`, owner: "acme", createdAt: "2026-10-30T00:00:00.000Z" }));
  await writeFile(path.join(specDir, "README.md"), "# Long path\n\nStatus: DRAFT\n");
  await writeFile(path.join(specDir, doc), content);
  const git = async (cwd, ...args) => (await exec("git", args, { cwd, windowsHide: true })).stdout.trim();
  await git(root, "init", "--bare", "--initial-branch=main", bare);
  await git(seed, "init", "--initial-branch", `spec-${spec}`);
  await git(seed, "config", "user.email", "fixture@example.invalid");
  await git(seed, "config", "user.name", "Fixture");
  await git(seed, "add", ".");
  await git(seed, "commit", "-m", "fixture");
  await git(seed, "push", bare, `HEAD:refs/heads/spec-${spec}`);
  const configPath = path.join(root, "config.json");
  await writeFile(configPath, JSON.stringify(auth.config(project, bare)));
  const cloneDir = path.join(root, `nested-${"x".repeat(40)}`, "clone");
  service = await startService({ configPath, cloneDir, storeFile: path.join(root, "registry.db"), port: 0,
    identity: { name: "fixture-bot", email: "fixture@example.invalid" }, logger: () => {},
    env: { ...process.env, SPEC_REGISTRY_YT_URL: auth.url, SPEC_REGISTRY_YT_SERVICE_TOKEN: "service-token-0123456789", SPEC_REGISTRY_PROJECTION: "0" } });
  await auth.provision(`http://127.0.0.1:${service.server.address().port}`, [project]);
  const response = await fetch(`http://127.0.0.1:${service.server.address().port}/mcp`, { method: "POST", headers: {
    "content-type": "application/json", accept: "application/json, text/event-stream", authorization: `Bearer ${auth.owner}`,
  }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "spec_documents", arguments: { action: "read", project, spec, doc } } }) });
  const result = (await response.json()).result?.structuredContent;
  assert.equal(result?.ok, true, JSON.stringify(result?.error));
  assert.equal(result.data.content, content);
  const checkout = await service.mounts.worktreeFor(project, spec, { preserveChanges: true });
  const target = path.join(checkout.cwd, ".specs", spec, doc);
  if (process.platform === "win32") {
    assert.ok(target.length > 260, `fixture path length ${target.length}`);
    await assert.rejects(exec("git", ["-c", "core.longpaths=false", "--git-dir", checkout.mirrorDir,
      "worktree", "add", "--detach", `${checkout.cwd}-control`, checkout.head], { cwd: root, windowsHide: true }),
      (error) => /(?:Filename too long|File name too long)/iu.test(error.stderr));
  }
  assert.equal(await readFile(target, "utf8"), content);
  assert.equal(await readFile(fakeGlobal, "utf8"), globalContent);
  await assert.rejects(exec("git", ["config", "--local", "--get", "core.longpaths"], { cwd: checkout.cwd, windowsHide: true }));
});
