import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { test } from "node:test";
import { createScaffoldProof, matchScaffoldProof } from "../../../src/service/create-recovery.js";
import { GitClient } from "../../../src/service/git.js";

const exec = promisify(execFile);
const cleanup = { recursive: true, force: true, maxRetries: 20, retryDelay: 250 };
const git = async (cwd, ...args) => (await exec("git", args, { cwd, windowsHide: true })).stdout.trim();

test("scaffold recovery requires both the deployment signature and the exact committed files", async (t) => {
  const cwd = await mkdtemp(path.join(tmpdir(), "create-proof-"));
  t.after(() => rm(cwd, cleanup));
  await git(cwd, "init");
  await git(cwd, "config", "user.name", "Test Owner");
  await git(cwd, "config", "user.email", "owner@example.invalid");
  const directory = path.join(cwd, ".specs", "demo");
  await mkdir(directory, { recursive: true });
  const readme = path.join(directory, "README.md");
  const original = Buffer.from("# Demo\n\nStatus: DRAFT\n");
  await writeFile(readme, original);
  const project = "team/project", spec = "demo", principal = "a".repeat(64);
  const args = { intent: "createSpec", spec, requestId: "create-1", dryRun: false };
  const secret = Buffer.alloc(32, 11);
  const proof = createScaffoldProof({ project, spec, principal, args, secret,
    files: [{ document: "README.md", bytes: original }], proposalHash: "b".repeat(64) });
  const message = (signed = proof.signature) => ["Create demo", "", `Spec-Create-Request: ${proof.requestHash}`,
    `Spec-Create-Content: ${proof.contentHash}`, `Spec-Create-Proposal: ${proof.proposalHash}`,
    ...(signed === null ? [] : [`Spec-Create-Signature: ${signed}`])].join("\n");
  await git(cwd, "add", ".");
  await git(cwd, "commit", "-m", message());
  const first = await git(cwd, "rev-parse", "HEAD");
  const worktree = { head: first, cwd, git: new GitClient({ defaultCwd: cwd }) };
  const match = (extra = {}) => matchScaffoldProof({ project, spec, principal, args, worktree, secret, ...extra });
  const accepted = await match();
  assert.equal(accepted?.proposalHash, proof.proposalHash);
  assert.deepEqual(accepted.files.map(({ path: name }) => name), [".specs/demo/README.md"]);
  assert.equal(await match({ secret: Buffer.alloc(32, 12) }), null, "a signature from a different deployment must not replay");

  await writeFile(readme, Buffer.from("# Different content\n\nStatus: DRAFT\n"));
  await git(cwd, "add", ".");
  await git(cwd, "commit", "-m", message());
  worktree.head = await git(cwd, "rev-parse", "HEAD");
  assert.equal(await match(), null, "a valid signature cannot authorize a different committed tree");

  await writeFile(readme, original);
  await git(cwd, "add", ".");
  await git(cwd, "commit", "-m", message(null));
  worktree.head = await git(cwd, "rev-parse", "HEAD");
  assert.equal(await match(), null, "missing signature cannot authorize an otherwise matching scaffold");
});
