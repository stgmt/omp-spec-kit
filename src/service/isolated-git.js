import { randomBytes } from "node:crypto";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { lstat, mkdir, mkdtemp, open, readFile, readdir, realpath, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { DEFAULT_LIMITS } from "../kernel/limits.js";
import { isValidSpecSlug } from "../kernel/identity.js";
import { canonicalJson, sha256 } from "../authoring/transactions.js";
import { GitClient, gitAuthEnv } from "./git.js";
import { scratchMaterializesPath } from "./scratch-scope.js";

// Stream every index path through one update-index process. Paths are passed
// as raw NUL-delimited bytes so unrelated non-UTF8 names are preserved.
export async function markIndexOnlyPaths(git, cwd, spec, includeAssets) {
  const env = git.childEnv();
  const list = spawn("git", ["ls-files", "-z"], { cwd, env, windowsHide: true });
  const update = spawn("git", ["update-index", "--skip-worktree", "-z", "--stdin"], { cwd, env, windowsHide: true });
  list.stderr.resume(); update.stderr.resume(); update.stdout.resume();
  update.stdin.on("error", () => {});
  const listExit = once(list, "close").catch(() => [-1]);
  const updateExit = once(update, "close").catch(() => [-1]);
  let timedOut = false;
  const timer = setTimeout(() => { timedOut = true; list.kill(); update.kill(); }, 30_000);
  let tail = Buffer.alloc(0);
  try {
    for await (const chunk of list.stdout) {
      tail = Buffer.concat([tail, chunk]);
      let end;
      while ((end = tail.indexOf(0)) !== -1) {
        const raw = tail.subarray(0, end);
        tail = tail.subarray(end + 1);
        const name = raw.toString("utf8");
        if (!scratchMaterializesPath(name, spec, { includeAssets })) {
          if (!update.stdin.write(Buffer.concat([raw, Buffer.from([0])]))) {
            await Promise.race([once(update.stdin, "drain"), updateExit.then(() => { throw new Error("scratch index update stopped early"); })]);
          }
        }
      }
      if (tail.length > 64 * 1024) throw new Error("scratch index path is too large");
    }
    if (tail.length) throw new Error("scratch index listing is incomplete");
    update.stdin.end();
    const [[listCode], [updateCode]] = await Promise.all([listExit, updateExit]);
    if (timedOut || listCode !== 0 || updateCode !== 0) throw new Error("scratch index could not be scoped");
  } catch (error) {
    list.kill(); update.kill();
    throw Object.assign(new Error("scratch index could not be safely scoped"), { code: "SPEC_WORKTREE_STATE_UNKNOWN", cause: error });
  } finally { clearTimeout(timer); }
}

// A merge can materialize a newly added path even when the isolated checkout
// intends to keep it index-only. The scratch tree is owned by this operation,
// so remove those non-document checkouts again after the index is marked.
export async function clearNonMaterializedWorktreeFiles({ git, cwd, spec, includeAssets = false }) {
  const { stdout } = await git.run(["ls-files", "-z"], { cwd });
  for (const name of stdout.split("\0").filter(Boolean)) {
    if (scratchMaterializesPath(name, spec, { includeAssets })) continue;
    const absolute = path.join(cwd, ...name.split("/"));
    let info;
    try { info = await lstat(absolute); }
    catch (error) { if (error?.code === "ENOENT") continue; throw error; }
    if (!info.isDirectory() && !info.isSymbolicLink()) await rm(absolute, { force: true });
  }
}

// This is an owned, retained scratch repository. It shares only Git objects
// with the mirror; its refs, index, checkout, config and hooks are separate.
// It deliberately never calls worktree remove or recursively cleans a path.
export async function createIsolatedGitWorktree({ mount, project, spec, topic = null, branch, ref, head, purpose = "write", includeAssets = false, limits = {} }) {
  if (!mount?.git || !mount.cwd || !mount.mirrorDir || !mount.repoUrl ||
      !isValidSpecSlug(spec ?? "") || typeof includeAssets !== "boolean" ||
      !/^[0-9a-f]{40,64}$/u.test(head ?? "") || !["write", "merge"].includes(purpose) ||
      typeof ref !== "string" || !/^refs\/remotes\/origin\/[A-Za-z0-9._/-]+$/u.test(ref)) {
    throw Object.assign(new Error("isolated checkout scope is invalid"), { code: "SPEC_WORKTREE_STATE_UNKNOWN" });
  }
  const maxFiles = Math.min(DEFAULT_LIMITS.maxDocuments, limits.maxFiles ?? DEFAULT_LIMITS.maxDocuments);
  const maxFileBytes = Math.min(32 * 1024 * 1024, limits.maxFileBytes ?? 32 * 1024 * 1024);
  const maxTotalBytes = Math.min(128 * 1024 * 1024, limits.maxTotalBytes ?? 128 * 1024 * 1024);
  if (![maxFiles, maxFileBytes, maxTotalBytes].every((value) => Number.isSafeInteger(value) && value >= 0)) {
    throw Object.assign(new Error("scratch limits are invalid"), { code: "SPEC_WORKTREE_STATE_UNKNOWN" });
  }
  const mountStat = await lstat(mount.cwd);
  if (mountStat.isSymbolicLink() || !mountStat.isDirectory()) throw Object.assign(new Error("scratch parent is unsafe"), { code: "SPEC_WORKTREE_STATE_UNKNOWN" });
  const mountReal = await realpath(mount.cwd);
  const mirrorStat = await lstat(mount.mirrorDir);
  const mirrorReal = await realpath(mount.mirrorDir);
  if (mirrorStat.isSymbolicLink() || !mirrorStat.isDirectory() || path.relative(mountReal, mirrorReal) !== "mirror.git") {
    throw Object.assign(new Error("scratch mirror is unsafe"), { code: "SPEC_WORKTREE_STATE_UNKNOWN" });
  }
  const objects = path.join(mount.mirrorDir, "objects");
  const objectStat = await lstat(objects);
  const objectReal = await realpath(objects);
  if (objectStat.isSymbolicLink() || !objectStat.isDirectory() || path.relative(mirrorReal, objectReal) !== "objects") {
    throw Object.assign(new Error("mirror object directory is unsafe"), { code: "SPEC_WORKTREE_STATE_UNKNOWN" });
  }
  const directory = path.join(mountReal, `${purpose}-scratch`);
  try { await mkdir(directory); } catch (error) { if (error?.code !== "EEXIST") throw error; }
  const directoryStat = await lstat(directory);
  const directoryReal = await realpath(directory);
  if (directoryStat.isSymbolicLink() || !directoryStat.isDirectory() || path.relative(mountReal, directoryReal) !== `${purpose}-scratch`) {
    throw Object.assign(new Error("scratch directory is unsafe"), { code: "SPEC_WORKTREE_STATE_UNKNOWN" });
  }
  const operation = await mkdtemp(path.join(directoryReal, "op-"));
  const operationReal = await realpath(operation);
  if (path.dirname(operationReal) !== directoryReal || !path.basename(operationReal).startsWith("op-")) {
    throw Object.assign(new Error("scratch operation path is unsafe"), { code: "SPEC_WORKTREE_STATE_UNKNOWN" });
  }
  const marker = { schema: "omp-isolated-git@1", nonce: randomBytes(32).toString("hex"), purpose,
    project, spec, topic, branch, ref, head, includeAssets, repository: sha256(mount.repoUrl) };
  await writeFile(path.join(operationReal, "ownership.json"), `${JSON.stringify(marker)}\n`, { flag: "wx", mode: 0o600 });
  const cwd = path.join(operationReal, "checkout");
  const hooks = path.join(operationReal, "empty-hooks");
  const template = path.join(operationReal, "empty-template");
  const globalConfig = path.join(operationReal, "empty-global-config");
  await mkdir(cwd);
  await mkdir(hooks);
  await mkdir(template);
  await writeFile(globalConfig, "", { flag: "wx", mode: 0o600 });
  const env = { ...mount.git.env };
  // Every inherited GIT_* variable is an ambient override. Reintroduce only
  // the isolation settings and the trusted auth generated by GitClient.
  for (const key of Object.keys(env)) if (/^GIT_/iu.test(key)) delete env[key];
  Object.assign(env, { GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: globalConfig, GIT_ATTR_NOSYSTEM: "1", GIT_TERMINAL_PROMPT: "0" });
  const git = new GitClient({ defaultCwd: cwd, env, gitAuth: mount.git.gitAuth });
  const originalChildEnv = git.childEnv.bind(git);
  git.childEnv = () => ({ ...originalChildEnv(), GIT_OBJECT_DIRECTORY: objectReal, ...gitAuthEnv(git.gitAuth) });
  await git.run(["-c", "core.longpaths=true", "init", `--template=${template}`], { cwd });
  await git.run(["config", "core.longpaths", "true"], { cwd });
  await git.run(["config", "core.hooksPath", hooks], { cwd });
  await git.run(["config", "core.autocrlf", "false"], { cwd });
  await git.run(["remote", "add", "origin", mount.repoUrl], { cwd });
  await git.run(["check-ref-format", ref], { cwd });
  await git.run(["update-ref", ref, head], { cwd });
  await git.run(["read-tree", head], { cwd });
  await markIndexOnlyPaths(git, cwd, spec, includeAssets);
  git.scratchScope = { spec, includeAssets };
  const listing = await git.run(["ls-tree", "-r", "-l", "-z", head, "--", ".spec-kit.json", ".gitignore", ".gitattributes",
    ".specs/.gitignore", ".specs/.gitattributes", `.specs/${spec}/`], { cwd });
  const files = [];
  let total = 0;
  for (const record of listing.stdout.split("\0").filter(Boolean)) {
    const match = /^(\d{6}) (blob|commit) ([0-9a-f]{40,64})\s+(\d+|-)\t([\s\S]+)$/u.exec(record);
    if (!match) throw Object.assign(new Error("scratch source tree is malformed"), { code: "SPEC_WORKTREE_STATE_UNKNOWN" });
    if (!scratchMaterializesPath(match[5], spec, { includeAssets })) continue;
    if (!["100644", "100755"].includes(match[1]) || match[2] !== "blob" ||
        match[5].split("/").some((part) => !part || part === "." || part === ".." || part.includes("\\") || part.toLowerCase() === ".git")) {
      throw Object.assign(new Error("scratch source contains a link, submodule or unsafe path"), { code: "SPEC_WORKTREE_STATE_UNKNOWN" });
    }
    const size = Number(match[4]);
    total += size;
    if (!Number.isSafeInteger(size) || size > maxFileBytes || !Number.isSafeInteger(total) || total > maxTotalBytes) {
      throw Object.assign(new Error("scratch source exceeds the configured file or total byte limit"), { code: "SPEC_WORKTREE_STATE_UNKNOWN", causeCode: "SCRATCH_LIMIT_EXCEEDED" });
    }
    files.push({ mode: match[1], oid: match[3], size, path: match[5] });
  }
  if (files.length > maxFiles) throw Object.assign(new Error("scratch source exceeds the configured file count limit"), { code: "SPEC_WORKTREE_STATE_UNKNOWN", causeCode: "SCRATCH_LIMIT_EXCEEDED" });
  for (let offset = 0; offset < files.length; offset += 100) {
    const batch = files.slice(offset, offset + 100).map((file) => file.path);
    const result = await git.run(["check-attr", "--cached", "-z", "filter", "working-tree-encoding", "--", ...batch], { cwd });
    const fields = result.stdout.split("\0");
    if (fields.length !== batch.length * 6 + 1) throw Object.assign(new Error("scratch attributes cannot be verified"), { code: "SPEC_WORKTREE_STATE_UNKNOWN" });
    for (let index = 0; index + 2 < fields.length; index += 3) {
      if (!["unspecified", "unset"].includes(fields[index + 2])) {
        throw Object.assign(new Error("scratch source requires an unsupported Git filter or encoding"), { code: "SPEC_WORKTREE_STATE_UNKNOWN" });
      }
    }
  }
  for (let offset = 0; offset < files.length;) {
    let end = offset;
    let batchBytes = 0;
    while (end < files.length && end - offset < 64 && (end === offset || batchBytes + files[end].size <= 16 * 1024 * 1024)) {
      batchBytes += files[end].size;
      end += 1;
    }
    const batch = files.slice(offset, end);
    const objects = await git.catFileBatch(batch.map((file) => file.oid), { cwd });
    if (objects.length !== batch.length || objects.some((object, index) => object.missing || object.type !== "blob" ||
        object.oid !== batch[index].oid || object.size !== batch[index].size)) {
      throw Object.assign(new Error("scratch blobs do not match the pinned tree"), { code: "SPEC_WORKTREE_STATE_UNKNOWN" });
    }
    for (const [index, file] of batch.entries()) {
    let parent = cwd;
    const parts = file.path.split("/");
    for (const part of parts.slice(0, -1)) {
      parent = path.join(parent, part);
      try { await mkdir(parent); } catch (error) { if (error?.code !== "EEXIST") throw error; }
      const stat = await lstat(parent);
      const actual = await realpath(parent);
      const relative = path.relative(operationReal, actual);
      if (stat.isSymbolicLink() || !stat.isDirectory() || relative === ".." || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
        throw Object.assign(new Error("scratch file parent is unsafe"), { code: "SPEC_WORKTREE_STATE_UNKNOWN" });
      }
    }
    const bytes = objects[index].content;
    const handle = await open(path.join(parent, parts.at(-1)), "wx", file.mode === "100755" ? 0o755 : 0o644);
    try { await handle.writeFile(bytes); } finally { await handle.close(); }
    }
    offset = end;
  }
  await git.run(["update-ref", "--no-deref", "HEAD", head], { cwd });
  if (await git.revParse("HEAD", { cwd }) !== head || (await git.run(["status", "--porcelain=v1", "-z", "--untracked-files=all"], { cwd })).stdout !== "") {
    throw Object.assign(new Error("scratch checkout could not be verified"), { code: "SPEC_WORKTREE_STATE_UNKNOWN" });
  }
  const manifest = { schema: "omp-isolated-git-manifest@1", nonce: marker.nonce,
    configSha256: sha256(await readFile(path.join(cwd, ".git", "config"))) };
  await writeFile(path.join(operationReal, "manifest.json"), `${JSON.stringify(manifest)}\n`, { flag: "wx", mode: 0o600 });
  return { ...mount, key: `${mount.key}:${branch}:${purpose}`, project, spec, topic, branch, ref, head, cwd, git,
    scratchRoot: operationReal, scratchMarker: marker, scratchManifest: manifest, isolated: true };
}

// A scratch checkout may be removed only after the caller confirms every
// relevant durable journal, and Git independently confirms the exact remote
// branch/tag. Unknown files, ignored data, links and in-progress work retain it.
export async function cleanupIsolatedGitWorktree({ worktree, commit, checkoutCommit = commit, expectedRefs = {}, tag = null, verifyDurable }) {
  const retain = (code) => ({ ok: false, code, retained: worktree?.scratchRoot ?? null });
  try {
    if (!worktree?.isolated || typeof verifyDurable !== "function" || !/^[0-9a-f]{40,64}$/u.test(commit ?? "") ||
        !/^[0-9a-f]{40,64}$/u.test(checkoutCommit ?? "")) return retain("SCRATCH_INVALID");
    const root = worktree.scratchRoot;
    const marker = worktree.scratchMarker;
    const manifest = worktree.scratchManifest;
    if (!marker || !manifest || !["write", "merge"].includes(marker.purpose) || !path.isAbsolute(root ?? "") ||
        marker.nonce !== manifest.nonce || !/^[0-9a-f]{64}$/u.test(marker.nonce ?? "") ||
        (checkoutCommit !== commit && checkoutCommit !== marker.head)) return retain("SCRATCH_INVALID");
    const mountReal = await realpath(path.dirname(path.dirname(root)));
    const parent = path.join(mountReal, `${marker.purpose}-scratch`);
    const parentStat = await lstat(parent);
    const parentReal = await realpath(parent);
    const rootStat = await lstat(root);
    const rootReal = await realpath(root);
    if (parentStat.isSymbolicLink() || !parentStat.isDirectory() || path.relative(mountReal, parentReal) !== `${marker.purpose}-scratch` ||
        rootStat.isSymbolicLink() || !rootStat.isDirectory() || path.dirname(rootReal) !== parentReal || !path.basename(rootReal).startsWith("op-") ||
        path.relative(rootReal, await realpath(worktree.cwd)) !== "checkout") return retain("SCRATCH_PATH_UNSAFE");
    for (const name of ["ownership.json", "manifest.json", "empty-global-config", "empty-hooks", "empty-template", "checkout"]) {
      const target = path.join(rootReal, name);
      const stat = await lstat(target);
      const actual = await realpath(target);
      if (stat.isSymbolicLink() || path.relative(rootReal, actual) !== name ||
          (["empty-hooks", "empty-template", "checkout"].includes(name) ? !stat.isDirectory() : !stat.isFile())) return retain("SCRATCH_PATH_UNSAFE");
    }
    const gitDirectory = await lstat(path.join(worktree.cwd, ".git"));
    if (gitDirectory.isSymbolicLink() || !gitDirectory.isDirectory()) return retain("SCRATCH_PATH_UNSAFE");
    const savedMarker = JSON.parse(await readFile(path.join(rootReal, "ownership.json"), "utf8"));
    const savedManifest = JSON.parse(await readFile(path.join(rootReal, "manifest.json"), "utf8"));
    if (canonicalJson(savedMarker) !== canonicalJson(marker) || canonicalJson(savedManifest) !== canonicalJson(manifest) ||
        sha256(await readFile(path.join(worktree.cwd, ".git", "config"))) !== manifest.configSha256) return retain("SCRATCH_IDENTITY_CHANGED");
    if (await verifyDurable({ worktree, commit }) !== true) return retain("SCRATCH_DURABLE_UNCONFIRMED");
    const remoteRef = `refs/heads/${worktree.branch}`;
    const remoteMatches = async () => {
      const refs = await worktree.git.lsRemote(remoteRef, { cwd: worktree.cwd });
      if (refs.get(remoteRef) !== commit) return false;
      if (tag !== null) {
        if (!/^refs\/tags\/[A-Za-z0-9._/-]+$/u.test(tag.ref ?? "") || !/^[0-9a-f]{40,64}$/u.test(tag.object ?? "")) return false;
        const tags = await worktree.git.lsRemote(`${tag.ref}*`, { cwd: worktree.cwd });
        if (tags.get(tag.ref) !== tag.object || (tags.get(`${tag.ref}^{}`) ?? tag.object) !== commit) return false;
      }
      return true;
    };
    if (await worktree.git.revParse("HEAD", { cwd: worktree.cwd }) !== checkoutCommit || !await remoteMatches()) return retain("SCRATCH_REMOTE_CHANGED");
    if ((await readFile(path.join(worktree.cwd, ".git", "HEAD"), "utf8")).trim() !== checkoutCommit) return retain("SCRATCH_IDENTITY_CHANGED");
    const flags = await worktree.git.run(["ls-files", "-v", "-z"], { cwd: worktree.cwd });
    const tags = new Map();
    for (const entry of flags.stdout.split("\0").filter(Boolean)) {
      if (!/^[A-Z] /u.test(entry)) return retain("SCRATCH_INDEX_UNSAFE");
      const name = entry.slice(2);
      const materialized = scratchMaterializesPath(name, marker.spec, marker);
      if (entry[0] === "S" ? materialized : !materialized) return retain("SCRATCH_INDEX_UNSAFE");
      tags.set(name, entry[0]);
    }
    const listed = await worktree.git.run(["ls-files", "--stage", "-z"], { cwd: worktree.cwd });
    const files = [];
    for (const entry of listed.stdout.split("\0").filter(Boolean)) {
      const match = /^(\d{6}) ([0-9a-f]{40,64}) 0\t([\s\S]+)$/u.exec(entry);
      if (!match || match[3].split("/").some((part) => !part || part === "." || part === ".." || part.includes("\\") || part.toLowerCase() === ".git")) return retain("SCRATCH_INDEX_UNSAFE");
      if (tags.get(match[3]) === "S") continue;
      if (!["100644", "100755"].includes(match[1]) || !tags.has(match[3])) return retain("SCRATCH_INDEX_UNSAFE");
      files.push({ oid: match[2], path: match[3] });
    }
    if (files.length > DEFAULT_LIMITS.maxDocuments) return retain("SCRATCH_LIMIT_EXCEEDED");
    for (let offset = 0; offset < files.length; offset += 100) {
      const batch = files.slice(offset, offset + 100).map((file) => file.path);
      const result = await worktree.git.run(["check-attr", "--cached", "-z", "filter", "working-tree-encoding", "--", ...batch], { cwd: worktree.cwd });
      const fields = result.stdout.split("\0");
      if (fields.length !== batch.length * 6 + 1) return retain("SCRATCH_ATTRIBUTES_UNSAFE");
      for (let index = 0; index + 2 < fields.length; index += 3) if (!["unspecified", "unset"].includes(fields[index + 2])) return retain("SCRATCH_ATTRIBUTES_UNSAFE");
    }
    const status = await worktree.git.run(["status", "--porcelain=v1", "-z", "--untracked-files=all", "--ignored=matching"], { cwd: worktree.cwd });
    if (status.stdout !== "") return retain("SCRATCH_CONTAINS_LOCAL_DATA");
    const allowedFiles = new Set(files.map((file) => file.path));
    const metadata = ["HEAD", "config", "index", "description", "COMMIT_EDITMSG", "ORIG_HEAD", "logs/HEAD"];
    const refsToVerify = { [worktree.ref]: worktree.head, ...expectedRefs };
    for (const [name, value] of Object.entries(refsToVerify)) {
      if (!/^refs\/remotes\/origin\/[A-Za-z0-9._/-]+$/u.test(name) || !/^[0-9a-f]{40,64}$/u.test(value)) return retain("SCRATCH_REF_UNSAFE");
      if (await worktree.git.revParse(name, { cwd: worktree.cwd }).catch(() => null) !== value) return retain("SCRATCH_REF_UNSAFE");
      metadata.push(name, `logs/${name}`);
    }
    for (const name of metadata) allowedFiles.add(`.git/${name}`);
    const allowedDirs = new Set([".git", ".git/refs", ".git/refs/heads", ".git/refs/tags"]);
    for (const file of allowedFiles) {
      const parts = file.split("/");
      for (let index = 1; index < parts.length; index += 1) allowedDirs.add(parts.slice(0, index).join("/"));
    }
    const walk = async (directory, prefix = "") => {
      for (const item of await readdir(directory, { withFileTypes: true })) {
        const relative = prefix ? `${prefix}/${item.name}` : item.name;
        const absolute = path.join(directory, item.name);
        const stat = await lstat(absolute);
        if (stat.isSymbolicLink()) return false;
        if (stat.isDirectory()) {
          if (!allowedDirs.has(relative) || !await walk(absolute, relative)) return false;
        } else if (!stat.isFile() || !allowedFiles.has(relative)) return false;
      }
      return true;
    };
    if (!await walk(worktree.cwd)) return retain("SCRATCH_CONTAINS_LOCAL_DATA");
    let total = 0;
    for (let offset = 0; offset < files.length; offset += 64) {
      const batch = files.slice(offset, offset + 64);
      const objects = await worktree.git.catFileBatch(batch.map((file) => file.oid), { cwd: worktree.cwd });
      if (objects.length !== batch.length) return retain("SCRATCH_CONTENT_CHANGED");
      for (const [index, file] of batch.entries()) {
        const object = objects[index];
        if (object.missing || object.type !== "blob" || object.oid !== file.oid || object.size > 32 * 1024 * 1024) return retain("SCRATCH_CONTENT_CHANGED");
        total += object.size;
        if (total > 128 * 1024 * 1024 || !(await readFile(path.join(worktree.cwd, ...file.path.split("/")))).equals(object.content)) return retain("SCRATCH_CONTENT_CHANGED");
      }
    }
    const top = new Set(["ownership.json", "manifest.json", "empty-hooks", "empty-template", "empty-global-config", "checkout"]);
    if ((await readdir(rootReal)).some((name) => !top.has(name)) || (await readdir(path.join(rootReal, "empty-hooks"))).length ||
        (await readdir(path.join(rootReal, "empty-template"))).length || (await readFile(path.join(rootReal, "empty-global-config"))).length) return retain("SCRATCH_CONTAINS_LOCAL_DATA");
    if (!await remoteMatches() || await verifyDurable({ worktree, commit }) !== true || await realpath(root) !== rootReal) return retain("SCRATCH_STATE_CHANGED");
    await rm(rootReal, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
    return { ok: true, removed: true };
  } catch { return retain("SCRATCH_CLEANUP_UNAVAILABLE"); }
}
