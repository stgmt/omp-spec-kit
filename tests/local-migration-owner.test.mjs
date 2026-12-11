import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { cp, mkdir, mkdtemp, readFile, truncate, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { promisify } from "node:util";
import { removeTempRepo } from "./helpers/kernel-world.mjs";
import { isolateGitEnvironment } from "./helpers/git-env.mjs";

const exec = promisify(execFile);
const script = path.resolve("src/mcp/review-migration-owner.js");

test("local prospective migration review requires an actual interactive terminal", async () => {
  await assert.rejects(exec(process.execPath, [script, "--spec", "demo", "--proposal", "missing.json"]),
    (error) => /interactive terminal/u.test(error.stderr));
});

test("migration owner ignores a different Git repository injected by its parent", { timeout: 60000 }, async (t) => {
  const fixture = await exec(process.execPath, ["tests/helpers/local-migration-pty-fixture.mjs"], { cwd: process.cwd() });
  const otherRepo = fixture.stdout.trim();
  const project = await mkdtemp(path.join(tmpdir(), "omp-migration-untracked-project-"));
  t.after(async () => { await removeTempRepo(project); await removeTempRepo(otherRepo); });
  await cp(path.join(otherRepo, ".specs"), path.join(project, ".specs"), { recursive: true });
  await cp(path.join(otherRepo, "migration-proposal.json"), path.join(project, "migration-proposal.json"));
  const before = (await exec("git", ["worktree", "list", "--porcelain"], { cwd: otherRepo })).stdout;
  const env = { ...process.env, GIT_DIR: path.join(otherRepo, ".git"), GIT_WORK_TREE: project, PYTHONDONTWRITEBYTECODE: "1" };
  const python = process.platform === "win32" ? "python" : "python3";
  const output = await exec(python, [path.resolve("tests/helpers/local-bdd-owner-pty.py"), process.execPath, script,
    project, "migration-test", path.join(project, "migration-proposal.json"), "migration-no-git"], { cwd: project, env, timeout: 45000 });
  const result = JSON.parse(output.stdout);
  assert.equal(result.promptSeen, false, result.output);
  assert.notEqual(result.exitCode, 0, result.output);
  assert.match(result.output, /not a git repository|Command failed/iu);
  assert.equal((await exec("git", ["worktree", "list", "--porcelain"], { cwd: otherRepo })).stdout, before);
});

test("interactive migration review commits an exact owner proof and applies through stdio MCP", { timeout: 140000 }, async (t) => {
  const fixture = await exec(process.execPath, ["tests/helpers/local-migration-pty-fixture.mjs"], { cwd: process.cwd() });
  const root = fixture.stdout.trim();
  t.after(() => removeTempRepo(root));
  for (const [key, value] of [["user.name", "Fixture Owner"], ["user.email", "fixture@example.invalid"], ["commit.gpgsign", "false"]]) {
    await exec("git", ["config", "--local", key, value], { cwd: root });
  }
  const python = process.platform === "win32" ? "python" : "python3";
  const output = await exec(python, [path.resolve("tests/helpers/local-bdd-owner-pty.py"), process.execPath, script,
    root, "migration-test", path.join(root, "migration-proposal.json"), "migration-approve"],
  { cwd: root, env: { ...process.env, PYTHONDONTWRITEBYTECODE: "1" }, timeout: 110000, maxBuffer: 8 * 1024 * 1024 });
  const result = JSON.parse(output.stdout);
  assert.equal(result.exitCode, 0, result.output);
  const commit = /Owner review commit:\s*([a-f0-9]{40,64})/u.exec(result.output)?.[1];
  assert.ok(commit, result.output);
  const verified = await exec(process.execPath, ["tests/helpers/local-migration-pty-verify.mjs", root, commit], { cwd: process.cwd(), timeout: 30000 });
  assert.match(verified.stdout, /exact stdio MCP migration passed/u);
});

test("interactive review refuses an oversized proposal before creating a worktree", async (t) => {
  const inheritedTerminal = Boolean(process.stdin.isTTY && process.stdout.isTTY);
  if (process.platform === "win32" && !inheritedTerminal) {
    t.skip("Windows needs a real terminal; run this file without test-process isolation in a PTY");
    return;
  }
  isolateGitEnvironment();
  const root = await mkdtemp(path.join(tmpdir(), "omp-owner-size-"));
  t.after(() => removeTempRepo(root));
  const proposal = path.join(root, "oversized-proposal.json");
  const hooks = path.join(root, "empty-hooks");
  await mkdir(hooks);
  await exec("git", ["init", "--quiet", "--initial-branch=main"], { cwd: root });
  await exec("git", ["-c", `core.hooksPath=${hooks}`, "-c", "user.name=Test Owner",
    "-c", "user.email=owner@example.invalid", "-c", "commit.gpgsign=false",
    "commit", "--allow-empty", "--quiet", "-m", "fixture"], { cwd: root });
  await writeFile(proposal, "");
  if (process.platform === "win32") await exec("fsutil.exe", ["sparse", "setflag", proposal]);
  await truncate(proposal, 64 * 1024 * 1024 + 1);
  const before = (await exec("git", ["worktree", "list", "--porcelain"], { cwd: root })).stdout;
  const args = [script, "--spec", "demo", "--proposal", proposal];
  const tracePath = path.join(root, "git-trace.log");
  const env = { ...process.env, GIT_TRACE: tracePath };
  let child;
  if (inheritedTerminal) {
    child = spawn(process.execPath, args, { cwd: root, env, stdio: ["inherit", "inherit", "pipe"], windowsHide: true });
  } else {
    const quote = (text) => `'${text.replace(/'/gu, "'\\''")}'`;
    const command = [process.execPath, ...args].map(quote).join(" ");
    child = spawn("script", ["-q", "-e", "-c", command, "/dev/null"], { cwd: root, env, stdio: ["ignore", "pipe", "pipe"] });
  }
  let output = "";
  child.stdout?.on("data", (chunk) => { output += chunk.toString("utf8"); });
  child.stderr.on("data", (chunk) => { output += chunk.toString("utf8"); });
  const code = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => { child.kill(); reject(new Error("Owner size check timed out")); }, 30000);
    child.once("error", (error) => { clearTimeout(timer); reject(error); });
    child.once("close", (exitCode) => { clearTimeout(timer); resolve(exitCode); });
  });
  assert.notEqual(code, 0, output);
  assert.match(output, /proposal exceeds the 64 MiB owner-review limit/iu);
  assert.equal((await exec("git", ["worktree", "list", "--porcelain"], { cwd: root, env })).stdout, before);
  const trace = await readFile(tracePath, "utf8");
  assert.match(trace, /\bgit worktree list\b/iu, "Git tracing must be active for this check");
  assert.doesNotMatch(trace, /\bgit worktree add\b/iu);
});

for (const legacyMetadata of [false, true]) test(legacyMetadata
  ? "interactive local owner can normalize legacy metadata in an exact reviewed migration"
  : "interactive local owner can review an exact prospective migration and apply it through stdio MCP",
  { skip: process.platform === "win32" ? "Windows PTY is exercised separately using the real terminal" : false }, async (t) => {
    isolateGitEnvironment();
    const fixture = await exec(process.execPath, ["tests/helpers/local-migration-pty-fixture.mjs", ...(legacyMetadata ? ["--legacy-metadata"] : [])], { cwd: process.cwd() });
    const root = fixture.stdout.trim();
    t.after(() => removeTempRepo(root));
    const quote = (text) => `'${text.replace(/'/gu, "'\\''")}'`;
    const command = `${quote(process.execPath)} ${quote(script)} --spec migration-test --proposal migration-proposal.json`;
    const child = spawn("script", ["-q", "-e", "-c", command, "/dev/null"], { cwd: root, stdio: ["pipe", "pipe", "pipe"] });
    let output = "", scanned = 0, stderr = "";
    child.stderr.on("data", (chunk) => { stderr += chunk.toString("utf8"); });
    child.stdout.on("data", (chunk) => {
      output += chunk.toString("utf8");
      while (true) {
        const rest = output.slice(scanned);
        const prompts = [
          { text: "Accept [a], reject [r], skip [s]:", reply: "a\n" },
          { text: "Reason for this decision:", reply: "Synthetic fixture reviewed\n" },
          { text: "Type REVIEW to confirm:", reply: "REVIEW\n" },
        ].map((item) => ({ ...item, index: rest.indexOf(item.text) })).filter((item) => item.index >= 0).sort((a, b) => a.index - b.index);
        if (!prompts.length) break;
        const next = prompts[0];
        scanned += next.index + next.text.length;
        child.stdin.write(next.reply);
      }
    });
    const result = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => { child.kill(); reject(new Error("Interactive owner review timed out")); }, 90000);
      child.once("error", reject);
      child.once("exit", (code, signal) => { clearTimeout(timer); resolve({ code, signal }); });
    });
    assert.equal(result.code, 0, `${stderr}\n${output}`);
    const commit = /Owner review commit:\s*([a-f0-9]{40,64})/u.exec(output)?.[1];
    assert.ok(commit, output);
    const verified = await exec(process.execPath, ["tests/helpers/local-migration-pty-verify.mjs", root, commit], { cwd: process.cwd(), timeout: 30000 });
    assert.match(verified.stdout, /exact stdio MCP migration passed/u);
  });
