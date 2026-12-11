/**
 * Per-spec checkouts: one bare mirror per repository, holding only the
 * `spec-*` branches. A worktree shares the mirror's object store, so nine
 * specs do not duplicate a large code repository, and two spec branches never
 * fight over a checked-out branch in a shared clone.
 *
 * Only spec branches are fetched: the repository's other branches (main, …)
 * are never mirrored, because specs live on orphan `spec-<slug>` branches
 * and never need the host repository's code or history.
 */
import { existsSync } from "node:fs";
import { lstat, mkdir, realpath } from "node:fs/promises";
import path from "node:path";
const SPEC_REFSPEC = "+refs/heads/spec-*:refs/remotes/origin/spec-*";
const mirrorInitializations = new Map();

export async function ensureMirror({ git, repoUrl, mirrorDir, cwd }) {
  const key = process.platform === "win32" ? path.resolve(mirrorDir).toLowerCase() : path.resolve(mirrorDir);
  const previous = mirrorInitializations.get(key) ?? Promise.resolve();
  const current = previous.catch(() => {}).then(() => ensureMirrorSerial({ git, repoUrl, mirrorDir, cwd }));
  mirrorInitializations.set(key, current);
  try { return await current; }
  finally { if (mirrorInitializations.get(key) === current) mirrorInitializations.delete(key); }
}

async function ensureMirrorSerial({ git, repoUrl, mirrorDir, cwd }) {
  await mkdir(cwd, { recursive: true });
  const parent = await lstat(cwd);
  const relative = path.relative(path.resolve(cwd), path.resolve(mirrorDir));
  if (!parent.isDirectory() || parent.isSymbolicLink() || relative !== "mirror.git") {
    throw Object.assign(new Error("The mirror path is not an owned regular directory"), { code: "SPEC_MIRROR_STATE_UNKNOWN" });
  }
  let mirror;
  try { mirror = await lstat(mirrorDir); } catch (error) { if (error?.code !== "ENOENT") throw error; }
  if (mirror && (!mirror.isDirectory() || mirror.isSymbolicLink() ||
      path.relative(await realpath(cwd), await realpath(mirrorDir)) !== "mirror.git" || !existsSync(path.join(mirrorDir, "HEAD")))) {
    throw Object.assign(new Error("The existing mirror is incomplete or linked; preserve it and reconcile its initialization"),
      { code: "SPEC_MIRROR_STATE_UNKNOWN" });
  }
  if (existsSync(path.join(mirrorDir, "HEAD"))) {
    const remote = await git.run(["--git-dir", mirrorDir, "config", "--get", "remote.origin.url"], { cwd }).catch(() => null);
    if (!remote || remote.stdout.trim() !== repoUrl) {
      throw Object.assign(new Error("The existing mirror has an incomplete or different origin; preserve it and reconcile its initialization"),
        { code: "SPEC_MIRROR_STATE_UNKNOWN" });
    }
    await git.run(["--git-dir", mirrorDir, "config", "remote.origin.fetch", SPEC_REFSPEC], { cwd });
    await git.run(["--git-dir", mirrorDir, "fetch", "--prune", "origin", SPEC_REFSPEC], { cwd });
    // Legacy refs may belong to another checkout or a user. Fetch only the
    // managed namespace and leave every unrelated ref intact.
    return { created: false };
  }
  await git.run(["init", "--bare", mirrorDir], { cwd });
  await git.run(["--git-dir", mirrorDir, "remote", "add", "origin", repoUrl], { cwd });
  await git.run(["--git-dir", mirrorDir, "config", "remote.origin.fetch", SPEC_REFSPEC], { cwd });
  await git.run(["--git-dir", mirrorDir, "fetch", "origin", SPEC_REFSPEC], { cwd });
  return { created: true };
}

export async function ensureWorktree({ git, mirrorDir, worktreeDir, branch, startPoint = null, cwd, preserveChanges = false }) {
  await mkdir(cwd, { recursive: true });
  if (existsSync(path.join(worktreeDir, ".git"))) {
    const current = (await git.run(["-C", worktreeDir, "rev-parse", "--abbrev-ref", "HEAD"], { cwd })).stdout.trim();
    if (current === branch) {
      // Opening a checkout is also part of read-only operations. Never reset
      // it here: tracked edits (including assume-unchanged files) may belong
      // to another actor. Readers that need committed data use Git objects.
      return { reused: true };
    }
    throw Object.assign(new Error("Existing worktree belongs to a different branch; preserve it and reconcile the checkout"),
      { code: "SPEC_WORKTREE_CONFLICT" });
  }
  const local = await git.run(["--git-dir", mirrorDir, "rev-parse", "--verify", `refs/heads/${branch}`], { cwd }).catch(() => null);
  if (local !== null) {
    await git.run(["--git-dir", mirrorDir, "worktree", "add", "--force", worktreeDir, branch], { cwd });
    return { reused: false };
  }
  const remote = await git.run(["--git-dir", mirrorDir, "rev-parse", "--verify", `refs/remotes/origin/${branch}`], { cwd }).catch(() => null);
  if (remote === null) {
    if (startPoint === null) throw new Error(`branch ${branch} does not exist in ${mirrorDir}`);
    await git.run(["--git-dir", mirrorDir, "worktree", "add", "--force", "-b", branch, worktreeDir, startPoint], { cwd });
  } else {
    await git.run(["--git-dir", mirrorDir, "worktree", "add", "--force", "-b", branch, worktreeDir, `refs/remotes/origin/${branch}`], { cwd });
  }
  return { reused: false };
}
