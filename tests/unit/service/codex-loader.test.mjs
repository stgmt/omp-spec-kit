import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import test from "node:test";

const REPO_ROOT = path.resolve(import.meta.dirname, "..", "..", "..");

function cleanup(dir) {
  rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
}

test("the Codex installer keeps setup-warning beside project-binding and the SessionStart adapter loads", async () => {
  const home = mkdtempSync(path.join(tmpdir(), "codex-loader-"));
  const previous = { USERPROFILE: process.env.USERPROFILE, HOME: process.env.HOME };
  try {
    const codexHome = path.join(home, "alternate codex home");
    mkdirSync(codexHome, { recursive: true });
    const project = path.join(home, "project");
    mkdirSync(project, { recursive: true });
    execFileSync("git", ["-C", project, "init", "-q"], { stdio: "ignore" });
    execFileSync("git", ["-C", project, "remote", "add", "origin", "https://github.com/stgmt/omp-spec-kit.git"], { stdio: "ignore" });
    mkdirSync(path.join(project, ".specs", "demo"), { recursive: true });
    writeFileSync(path.join(project, ".specs", "demo", "README.md"), "# demo\n");

    const installer = spawnSync(
      process.execPath,
      [
        path.join(REPO_ROOT, "scripts", "install-codex-guard.mjs"),
        "--url", "http://127.0.0.1:8650/mcp",
        "--token", "test-token",
        // A unit test must not write a throwaway token into the account
        // environment; the installer would then leave a dead bearer token
        // behind for every later real install.
        "--no-persist-env",
        "--project", "stgmt/omp-spec-kit",
        "--workspace", project,
        "--codex-home", codexHome,
      ],
      {
        cwd: REPO_ROOT,
        encoding: "utf8",
        timeout: 120_000,
        env: {
          ...process.env,
          USERPROFILE: home,
          HOME: home,
          APPDATA: path.join(home, "appdata"),
          XDG_CONFIG_HOME: path.join(home, "config"),
        },
      },
    );
    assert.equal(installer.status, 0, installer.stderr || installer.stdout);
    assert.doesNotMatch(
      installer.stdout ?? "",
      /environment: /u,
      "the test install writes no environment value",
    );

    const installRoot = path.join(codexHome, "spec-kit-guard");
    const built = path.join(REPO_ROOT, "plugins", "omp-spec-kit", "dist", "enforcement", "setup-warning.js");
    const installed = path.join(installRoot, "enforcement", "setup-warning.js");
    assert.equal(
      readFileSync(installed, "utf8"),
      readFileSync(built, "utf8"),
      "the built setup-warning is installed beside its project-binding import",
    );
    assert.ok(
      existsSync(path.join(installRoot, "enforcement", "project-binding.js")),
      "project-binding.js sits beside the installed setup-warning",
    );

    const hostShim = path.join(installRoot, "hosts", "codex", "setup-warning.js");
    assert.match(
      readFileSync(hostShim, "utf8"),
      /export \* from "\.\.\/\.\.\/enforcement\/setup-warning\.js"/u,
      "the host copy re-exports the built setup-warning",
    );
    const shim = await import(`${pathToFileURL(hostShim).href}?shim=${Date.now()}`);
    assert.equal(typeof shim.setupWarning, "function", "the host re-export resolves");

    // The SessionStart adapter is the live consumer; before this fix it died
    // with ERR_MODULE_NOT_FOUND on `./project-binding.js`.
    const sessionStart = await import(
      `${pathToFileURL(path.join(installRoot, "hosts", "codex", "sessionstart.mjs")).href}?ss=${Date.now()}`
    );
    assert.equal(typeof sessionStart.warningForPayload, "function", "the installed SessionStart adapter loads");
    assert.equal(sessionStart.codexConfigured({ home: path.join(home, "unrelated"), codexHome }), true, "the explicit Codex home is honored");
    writeFileSync(path.join(home, "omp-spec-kit-codex-caps.json"), JSON.stringify({ at: Date.now(), supported: true }));
    for (const tool of ["spec_catalog", "mcp_preflight"]) {
      const call = spawnSync(process.execPath, [path.join(installRoot, "hosts", "codex", "hook.mjs"), "--codex-home", codexHome], {
        cwd: project, encoding: "utf8", timeout: 10_000,
        input: JSON.stringify({ cwd: project, tool_name: `mcp__spec_registry__${tool}`, tool_input: {} }),
        env: { ...process.env, USERPROFILE: home, HOME: home, APPDATA: path.join(home, "appdata"), XDG_CONFIG_HOME: path.join(home, "config"), TMP: home, TEMP: home, TMPDIR: home },
      });
      assert.equal(call.status, 0, call.stderr);
      const input = JSON.parse(call.stdout).hookSpecificOutput.updatedInput;
      assert.equal(input.gitRepository, undefined, tool);
      assert.equal(input.project, "stgmt/omp-spec-kit", tool);
    }
    const installedHooks = JSON.parse(readFileSync(path.join(codexHome, "hooks.json"), "utf8"));
    const preToolCommand = installedHooks.hooks.PreToolUse.flatMap((group) => group.hooks)
      .find((hook) => hook.command?.includes("spec-kit-guard"))?.command;
    assert.ok(preToolCommand, "installer must register the guard command");
    const installedCall = spawnSync(preToolCommand, {
      shell: true, cwd: project, encoding: "utf8", timeout: 10_000,
      input: JSON.stringify({ cwd: project, tool_name: "mcp__spec_registry__spec_catalog", tool_input: {} }),
      env: { ...process.env, USERPROFILE: home, HOME: home, APPDATA: path.join(home, "appdata"), XDG_CONFIG_HOME: path.join(home, "config"), TMP: home, TEMP: home, TMPDIR: home },
    });
    assert.equal(installedCall.status, 0, installedCall.stderr);
    assert.equal(JSON.parse(installedCall.stdout).hookSpecificOutput.updatedInput?.project, "stgmt/omp-spec-kit",
      "the exact installed hook command must use the selected Codex home");
    const sessionCommand = installedHooks.hooks.SessionStart.flatMap((group) => group.hooks)
      .find((hook) => hook.command?.includes("spec-kit-guard"))?.command;
    assert.ok(sessionCommand?.includes("--codex-home"), "SessionStart must receive the selected Codex home");
    const installedSession = spawnSync(sessionCommand, {
      shell: true, cwd: project, encoding: "utf8", timeout: 10_000,
      input: JSON.stringify({ cwd: project }),
      env: { ...process.env, USERPROFILE: home, HOME: home, APPDATA: path.join(home, "appdata"), XDG_CONFIG_HOME: path.join(home, "config"), TMP: home, TEMP: home, TMPDIR: home },
    });
    assert.equal(installedSession.status, 0, installedSession.stderr);
    assert.doesNotMatch(installedSession.stdout, /not configured/iu, "the installed session hook must see the selected Codex configuration");
  } finally {
    if (previous.USERPROFILE === undefined) delete process.env.USERPROFILE;
    else process.env.USERPROFILE = previous.USERPROFILE;
    if (previous.HOME === undefined) delete process.env.HOME;
    else process.env.HOME = previous.HOME;
    cleanup(home);
  }
});
