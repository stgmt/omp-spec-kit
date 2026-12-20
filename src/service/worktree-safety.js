import { lstat, readFile, realpath } from "node:fs/promises";
import path from "node:path";
import { canonicalJson, sha256, specificationDirectoryDigest } from "../authoring/transactions.js";
import { scratchMaterializesPath } from "./scratch-scope.js";

// A crashed checkout retirement must not be mistaken for an absent checkout.
export async function hasPendingRetirement({ cwd, branch }) {
  try {
    const root = path.join(cwd, "retirement-pending");
    let stat;
    try { stat = await lstat(root); }
    catch (error) { return error?.code !== "ENOENT"; }
    if (!stat.isDirectory() || stat.isSymbolicLink()) return true;
    const actual = await realpath(root);
    if (path.relative(await realpath(cwd), actual) !== "retirement-pending") return true;
    try { await lstat(path.join(actual, `${sha256(branch)}.json`)); return true; }
    catch (error) { return error?.code !== "ENOENT"; }
  } catch { return true; }
}

async function safeFilters(git, cwd, paths) {
  let filterConfig;
  try { filterConfig = (await git.run(["config", "--name-only", "--get-regexp", "^filter\\."], { cwd })).stdout; }
  catch (error) { if (error?.exitCode !== 1) return false; filterConfig = ""; }
  if (/^filter\.(?:unspecified|unset)\./imu.test(filterConfig)) return false;
  for (let offset = 0; offset < paths.length; offset += 100) {
    const attrs = await git.run(["check-attr", "-z", "filter", "working-tree-encoding", "--", ...paths.slice(offset, offset + 100)], { cwd });
    const fields = attrs.stdout.split("\0");
    if (fields.length !== paths.slice(offset, offset + 100).length * 6 + 1) return false;
    for (let i = 0; i + 2 < fields.length; i += 3) if (!["unspecified", "unset"].includes(fields[i + 2])) return false;
  }
  return true;
}

// Check an as-yet absent destination without following links or junctions in
// its existing parents. Used before creating an archive in a shared checkout.
export async function safeAbsentWorktreePath({ cwd, relative }) {
  try {
    if (typeof relative !== "string" || path.isAbsolute(relative)) return false;
    const parts = relative.split("/");
    if (parts.some((part) => !part || part === "." || part === ".." || part.includes("\\"))) return false;
    const rootStat = await lstat(cwd);
    if (!rootStat.isDirectory() || rootStat.isSymbolicLink()) return false;
    const root = await realpath(cwd);
    let current = cwd;
    for (let index = 0; index < parts.length; index += 1) {
      current = path.join(current, parts[index]);
      try {
        const stat = await lstat(current);
        if (stat.isSymbolicLink() || index === parts.length - 1 || !stat.isDirectory()) return false;
        const resolved = await realpath(current);
        const inside = path.relative(root, resolved);
        if (!inside || inside === ".." || inside.startsWith(`..${path.sep}`) || path.isAbsolute(inside)) return false;
      } catch (error) { if (error?.code === "ENOENT") return true; return false; }
    }
    return false;
  } catch { return false; }
}

// A full raw snapshot is required before replacing a managed checkout. Git's
// status alone ignores assume-unchanged and skip-worktree paths. Extra files
// in the spec directory, including ignored files, are also treated as data.
export async function protectedWorktreeDigest({ git, cwd, spec }) {
  try {
    const flags = await git.run(["-c", "core.fsmonitor=false", "ls-files", "-v", "-z"], { cwd });
    const sparse = git.scratchScope?.spec === spec ? git.scratchScope : null;
    const tags = new Map();
    for (const record of flags.stdout.split("\0").filter(Boolean)) {
      if (!/^[A-Z] /u.test(record)) return null;
      const name = record.slice(2);
      const materialized = !sparse || scratchMaterializesPath(name, spec, sparse);
      if (record[0] === "S" ? materialized : !materialized) return null;
      tags.set(name, record[0]);
    }
    const listing = await git.run(["-c", "core.fsmonitor=false", "ls-files", "--stage", "-z"], { cwd });
    const paths = [];
    const indexOnly = [];
    for (const record of listing.stdout.split("\0").filter(Boolean)) {
      const match = /^(\d{6}) ([0-9a-f]{40,64}) 0\t([\s\S]+)$/u.exec(record);
      if (!match || match[3].split("/").some((part) => !part || part === "." || part === ".." || part.includes("\\"))) return null;
      if (tags.get(match[3]) === "S") { indexOnly.push({ path: match[3], mode: match[1], oid: match[2] }); continue; }
      if (!["100644", "100755"].includes(match[1])) return null;
      paths.push(match[3]);
    }
    if (paths.length > 10000) return null;
    // check-attr reads configuration but does not run configured filters.
    if (!await safeFilters(git, cwd, paths) || (await lstat(cwd)).isSymbolicLink()) return null;
    const dirty = await git.run(["-c", "core.fsmonitor=false", "status", "--porcelain=v1", "-z", "--untracked-files=all"], { cwd });
    if (dirty.stdout !== "") return null;
    const specState = await specificationDirectoryDigest(cwd, spec, { maxFileBytes: 32 * 1024 * 1024 });
    if (!specState.ok) return null;
    const prefix = `.specs/${spec}/`;
    const trackedSpec = new Set(paths.filter((file) => file.startsWith(prefix)).map((file) => file.slice(prefix.length)));
    if (trackedSpec.size !== specState.files.length || specState.files.some((file) => !trackedSpec.has(file.path))) return null;
    const root = await realpath(cwd);
    const outside = [];
    let total = specState.files.reduce((sum, file) => sum + file.bytes, 0);
    for (const file of paths.filter((entry) => !entry.startsWith(prefix))) {
      const absolute = path.join(cwd, ...file.split("/"));
      const before = await lstat(absolute);
      if (!before.isFile() || before.isSymbolicLink() || before.size > 32 * 1024 * 1024) return null;
      const resolved = await realpath(absolute);
      const relative = path.relative(root, resolved);
      if (!relative || relative === ".." || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) return null;
      const bytes = await readFile(absolute);
      const after = await lstat(absolute);
      if (!after.isFile() || after.isSymbolicLink() || before.size !== after.size || before.mtimeMs !== after.mtimeMs || before.ctimeMs !== after.ctimeMs) return null;
      total += bytes.length;
      if (total > 128 * 1024 * 1024) return null;
      outside.push({ path: file, bytes: bytes.length, sha256: sha256(bytes) });
    }
    if (total > 128 * 1024 * 1024) return null;
    outside.sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
    return sha256(canonicalJson({ spec: specState.digest, outside, ...(sparse ? { indexOnly } : {}) }));
  } catch { return null; }
}

// git reset --hard also removes ignored obstacles in paths from the target
// tree. Never run it when the target introduces a path already on disk.
export async function noResetObstacles({ git, cwd, target }) {
  try {
    const current = await git.run(["ls-files", "--stage", "-z"], { cwd });
    const tracked = new Map();
    for (const record of current.stdout.split("\0").filter(Boolean)) {
      const match = /^(\d{6}) ([0-9a-f]{40,64}) 0\t([\s\S]+)$/u.exec(record);
      if (!match) return false;
      tracked.set(match[3], { mode: match[1], oid: match[2] });
    }
    const tree = await git.run(["ls-tree", "-r", "-z", target], { cwd });
    const headTree = await git.run(["ls-tree", "-r", "-z", "HEAD"], { cwd });
    const headPaths = new Set();
    for (const record of headTree.stdout.split("\0").filter(Boolean)) {
      const match = /^[0-9]{6} (?:blob|commit) [0-9a-f]{40,64}\t([\s\S]+)$/u.exec(record);
      if (match) headPaths.add(match[1]);
    }
    const targetPaths = [];
    const sparse = git.scratchScope ?? null;
    const outsideSeen = new Set();
    for (const record of tree.stdout.split("\0").filter(Boolean)) {
      const match = /^(\d{6}) (?:blob|commit) ([0-9a-f]{40,64})\t([\s\S]+)$/u.exec(record);
      if (!match || match[3].split("/").some((part) => !part || part === "." || part === ".." || part.includes("\\"))) return false;
      if (sparse && !scratchMaterializesPath(match[3], sparse.spec, sparse)) {
        // Sparse scratch does not check out these paths. A merge may add or
        // update them in the index without touching local files, but must
        // not delete previously tracked outside paths (checked below). A
        // non-regular entry is safe only while it stays exactly unchanged;
        // newly introduced regular files may be skipped in the checkout.
        if (!["100644", "100755"].includes(match[1])) {
          const prior = tracked.get(match[3]);
          if (!prior || prior.mode !== match[1] || prior.oid !== match[2]) return false;
        }
        outsideSeen.add(match[3]);
        continue;
      }
      if (!["100644", "100755"].includes(match[1])) return false;
      targetPaths.push(match[3]);
      // Only paths that already existed at the current HEAD may already be
      // on disk. A path newly introduced by the target is an obstacle even
      // when the clone index happens to stage it (for example after a sync
      // materialized an archive destination under the old HEAD).
      if (tracked.has(match[3]) && headPaths.has(match[3])) continue;
      let parent = cwd;
      for (const part of match[3].split("/").slice(0, -1)) {
        parent = path.join(parent, part);
        try { const entry = await lstat(parent); if (entry.isSymbolicLink() || !entry.isDirectory()) return false; }
        catch (error) { if (error?.code === "ENOENT") break; return false; }
      }
      try { await lstat(path.join(cwd, ...match[3].split("/"))); return false; }
      catch (error) { if (error?.code !== "ENOENT") return false; }
    }
    if (sparse && [...tracked.keys()].some((name) => !scratchMaterializesPath(name, sparse.spec, sparse) && !outsideSeen.has(name))) return false;
    // A changed attributes file could enable a filter only after the reset.
    const changed = await git.run(["diff-tree", "--no-commit-id", "--name-only", "-r", "-z", "HEAD", target], { cwd });
    return !changed.stdout.split("\0").filter(Boolean).some((file) => file.split("/").includes(".gitattributes")) &&
      await safeFilters(git, cwd, targetPaths);
  } catch { return false; }
}
