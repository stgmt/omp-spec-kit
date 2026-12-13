import { execFile, spawn } from "node:child_process";
import path from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

// Git for Windows defaults to MAX_PATH even when Node can access the same
// files. Apply this only to the service's child process, before every command,
// without editing the user's global or repository configuration.
function processArgs(args) {
  return process.platform === "win32" ? ["-c", "core.longpaths=true", ...args] : args;
}

/** Git context variables that override cwd/`-C` and must never reach a child. */
const GIT_CONTEXT_VARS = Object.freeze([
  "GIT_DIR",
  "GIT_WORK_TREE",
  "GIT_INDEX_FILE",
  "GIT_COMMON_DIR",
  "GIT_OBJECT_DIRECTORY",
  "GIT_ALTERNATE_OBJECT_DIRECTORIES",
]);

const queues = new Map();

function enqueue(key, task) {
  const previous = queues.get(key) ?? Promise.resolve();
  const next = previous.then(task, task);
  // Store a settled-twin so a failed task never leaves an unhandled
  // rejection in the queue map; callers handle `next` themselves.
  const stored = next.then(() => {}, () => {});
  queues.set(key, stored);
  void stored.then(() => {
    if (queues.get(key) === stored) queues.delete(key);
  });
  return next;
}

export class GitError extends Error {
  constructor(message, { args, stdout, stderr, exitCode } = {}) {
    super(message);
    this.name = "GitError";
    this.args = args;
    this.stdout = stdout;
    this.stderr = stderr;
    this.exitCode = exitCode;
  }
}

/**
 * Parse `git cat-file --batch` output for the revisions it was given, in
 * request order. A revision the object store does not know yields
 * `{ revision, missing: true }`; every other entry keeps its bytes untouched,
 * because attachments (PNG, PDF) must never round-trip through UTF-8.
 */
export function parseCatFileBatch(buffer, revisions) {
  const results = [];
  let cursor = 0;
  for (const revision of revisions) {
    const headerEnd = buffer.indexOf(0x0a, cursor);
    if (headerEnd === -1) throw new GitError("git cat-file --batch ended before a header line", { args: ["cat-file"], revision });
    const header = buffer.toString("utf8", cursor, headerEnd);
    cursor = headerEnd + 1;
    const [oid, type, size] = header.split(" ");
    // `<object> missing` / `<object> ambiguous`: no size field.
    if (size === undefined) {
      results.push({ revision, missing: true, reason: type ?? "missing" });
      continue;
    }
    const length = Number(size);
    if (!Number.isInteger(length) || length < 0) {
      throw new GitError(`git cat-file --batch returned a malformed size for ${revision}: ${header}`, { args: ["cat-file"], revision });
    }
    if (cursor + length > buffer.length) {
      throw new GitError(`git cat-file --batch ended inside the object for ${revision}`, { args: ["cat-file"], revision });
    }
    results.push({ revision, oid, type, size: length, content: Buffer.from(buffer.subarray(cursor, cursor + length)) });
    cursor += length + 1; // the object is followed by a newline
  }
  return results;
}

/**
 * Server-side credential for the private specs repo (TASK-14). The operator
 * token is handed to the git child process as a URL-scoped `http.extraheader`,
 * so it never lands in argv, in a config file, or in an error message — the
 * service reaches the specs repo under the hood and consumers never see it.
 */
export function gitAuthEnv(auth) {
  if (!auth || typeof auth.token !== "string" || auth.token.length === 0) return {};
  const key = typeof auth.url === "string" && auth.url.length > 0 ? `http.${auth.url}.extraheader` : "http.extraheader";
  const username = typeof auth.username === "string" && auth.username.length > 0 ? auth.username : "x-access-token";
  const header = `Authorization: Basic ${Buffer.from(`${username}:${auth.token}`, "utf8").toString("base64")}`;
  return {
    GIT_CONFIG_COUNT: "1",
    GIT_CONFIG_KEY_0: key,
    GIT_CONFIG_VALUE_0: header,
  };
}

/**
 * Thin serialized git CLI wrapper. One queue per repository root: git index and
 * refs are process-global state inside a worktree, so concurrent git calls on
 * the same clone must not interleave.
 */
export class GitClient {
  constructor({ defaultCwd, env = process.env, gitAuth } = {}) {
    this.defaultCwd = defaultCwd;
    this.env = env;
    this.gitAuth = gitAuth;
    this.secrets = [gitAuth?.token].filter((secret) => typeof secret === "string" && secret.length > 0);
  }

  childEnv() {
    // The service always names its repository through `cwd`, so the git context
    // variables a parent may carry — a pre-commit hook sets GIT_DIR and
    // GIT_INDEX_FILE, and they override cwd and `-C` in every descendant — must
    // not reach the child: without this a hook-started service would commit
    // into whatever repository the hook belongs to.
    const env = { ...this.env };
    for (const key of GIT_CONTEXT_VARS) delete env[key];
    return { ...env, ...gitAuthEnv(this.gitAuth) };
  }

  redact(text) {
    if (typeof text !== "string") return text;
    return this.secrets.reduce((out, secret) => out.split(secret).join("***"), text);
  }

  run(args, { cwd = this.defaultCwd } = {}) {
    if (!Array.isArray(args) || args.some((arg) => typeof arg !== "string")) {
      return Promise.reject(new GitError("git arguments must be an array of strings", { args }));
    }
    // Fail closed: a git call without a cwd would run against whatever
    // directory the process happens to sit in — in a test run that is the
    // product worktree, where a stray commit would land on the checked-out
    // branch. Every call must name its repository.
    if (typeof cwd !== "string" || cwd.length === 0) {
      return Promise.reject(new GitError(`git ${args[0]} refused: no cwd (the service never runs git against the process cwd)`, { args }));
    }
    return enqueue(`${cwd ?? ""}`, () =>
      execFileAsync("git", processArgs(args), { cwd, windowsHide: true, maxBuffer: 32 * 1024 * 1024, env: this.childEnv() })
        .then(({ stdout, stderr }) => ({ stdout, stderr }))
        .catch((error) => {
          throw new GitError(
            this.redact(`git ${args[0]} failed in ${cwd}: ${(error.stderr || error.message || "").trim().slice(0, 500)}`),
            {
              args: args.map((arg) => this.redact(arg)),
              stdout: this.redact(error.stdout),
              stderr: this.redact(error.stderr),
              exitCode: error.code,
            },
          );
        }),
    );
  }

  /** Bounded command including queue time; kills its process tree on timeout. */
  runBounded(args, { cwd = this.defaultCwd, timeoutMs = 30_000, input = null, beforeSpawn = null } = {}) {
    if (!Array.isArray(args) || args.some((arg) => typeof arg !== "string") || typeof cwd !== "string" || cwd.length === 0 || !Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || (input !== null && typeof input !== "string") || (beforeSpawn !== null && typeof beforeSpawn !== "function")) {
      return Promise.reject(new GitError("bounded git command has invalid arguments", { args }));
    }
    let started = false;
    let preparing = false;
    let timedOut = false;
    let child = null;
    let deadlineReject;
    const deadline = new Promise((_, reject) => { deadlineReject = reject; });
    const killTree = () => {
      if (!child?.pid) return;
      if (process.platform === "win32") {
        execFile("taskkill", ["/PID", String(child.pid), "/T", "/F"], { windowsHide: true }, () => { try { child.kill("SIGKILL"); } catch {} });
      } else {
        try { process.kill(-child.pid, "SIGKILL"); } catch { try { child.kill("SIGKILL"); } catch {} }
      }
    };
    const timeoutError = (beforeChild = false) => new GitError(`git ${args[0]} exceeded its ${timeoutMs}ms deadline`, { args: args.map((arg) => this.redact(arg)), exitCode: beforeChild ? "TIMEOUT_BEFORE_SPAWN" : "TIMEOUT" });
    const timer = setTimeout(() => {
      timedOut = true;
      if (started) killTree();
      else if (!preparing) deadlineReject(timeoutError(true));
    }, timeoutMs);
    const queued = enqueue(cwd, async () => {
      if (timedOut) throw timeoutError(true);
      if (beforeSpawn !== null) {
        preparing = true;
        try { await beforeSpawn(); } finally { preparing = false; }
        if (timedOut) throw timeoutError(true);
      }
      started = true;
      return new Promise((resolve, reject) => {
      child = spawn("git", processArgs(args), { cwd, windowsHide: true, detached: process.platform !== "win32", env: this.childEnv(), stdio: [input === null ? "ignore" : "pipe", "pipe", "pipe"] });
      if (input !== null) { child.stdin.on("error", () => {}); child.stdin.end(input); }
      let stdout = "";
      let stderr = "";
      let overflow = false;
      const collect = (part, type) => {
        if (type === "stdout") stdout += part; else stderr += part;
        if (Buffer.byteLength(stdout) + Buffer.byteLength(stderr) > 32 * 1024 * 1024) { overflow = true; killTree(); }
      };
      child.stdout.setEncoding("utf8");
      child.stderr.setEncoding("utf8");
      child.stdout.on("data", (part) => collect(part, "stdout"));
      child.stderr.on("data", (part) => collect(part, "stderr"));
      child.on("error", (error) => reject(new GitError(this.redact(`git ${args[0]} failed in ${cwd}: ${error.message}`), { args, exitCode: error.code })));
      child.on("close", (code) => {
        if (timedOut) return reject(timeoutError());
        if (code !== 0 || overflow) return reject(new GitError(this.redact(`git ${args[0]} failed in ${cwd}: ${(stderr || "output limit exceeded").trim().slice(0, 500)}`), { args: args.map((arg) => this.redact(arg)), stdout: this.redact(stdout), stderr: this.redact(stderr), exitCode: overflow ? "OUTPUT_LIMIT" : code }));
        resolve({ stdout, stderr });
      });
      });
    });
    return Promise.race([queued, deadline]).finally(() => clearTimeout(timer));
  }

  async revParse(rev, { cwd } = {}) {
    const { stdout } = await this.run(["rev-parse", "--verify", rev], { cwd });
    return stdout.trim();
  }

  async clone(url, destination, { branch } = {}) {
    const args = ["clone", "--no-tags"];
    if (branch) args.push("--branch", branch);
    args.push("--", url, destination);
    // `clone` creates the destination itself, so it runs from the destination's
    // parent — never from the process cwd.
    await this.run(args, { cwd: path.dirname(path.resolve(destination)) });
  }

  async fetch({ remote = "origin", cwd } = {}) {
    await this.run(["fetch", "--prune", "--no-tags", remote], { cwd });
  }

  async add(paths, { cwd } = {}) {
    if (!Array.isArray(paths) || paths.length === 0) return;
    await this.run(["add", "--", ...paths], { cwd });
  }

  async commit({ message, authorName, authorEmail, cwd, paths = null } = {}) {
    const args = [
      "-c", `user.name=${authorName}`,
      "-c", `user.email=${authorEmail}`,
      "commit", "--no-verify", "--allow-empty", "-m", message,
    ];
    // A scoped commit must not accidentally publish entries another process
    // staged in the same worktree after the caller checked its index.
    if (paths !== null) {
      if (!Array.isArray(paths) || paths.length === 0 || paths.some((item) => typeof item !== "string" || !item)) {
        throw new Error("commit paths must be a non-empty list of paths");
      }
      args.push("--only", "--", ...paths);
    }
    await this.run(args, { cwd });
  }

  async push({ remote = "origin", refspec } = {}, { cwd } = {}) {
    await this.run(["push", remote, ...(refspec ? [refspec] : [])], { cwd });
  }

  /** Author emails of the commits a push would send (`range` may be a tip). */
  async commitAuthors(range, { cwd } = {}) {
    const { stdout } = await this.run(["log", "--no-merges", "--format=%ae", range], { cwd });
    return stdout.split("\n").map((line) => line.trim()).filter(Boolean);
  }

  async statusPorcelain({ cwd } = {}) {
    const { stdout } = await this.run(["status", "--porcelain"], { cwd });
    return stdout;
  }

  /**
   * True when the index differs from HEAD. A replay of a write that already
   * landed stages nothing, so the pipeline skips the empty commit.
   */
  async hasStagedChanges({ cwd } = {}) {
    try {
      await this.run(["diff", "--cached", "--quiet"], { cwd });
      return false;
    } catch (error) {
      if (error?.exitCode === 1) return true;
      throw error;
    }
  }

  async log({ cwd, maxCount = 1, format = "%H%x00%an%x00%ae%x00%s" } = {}) {
    const { stdout } = await this.run(["log", `--max-count=${maxCount}`, `--format=${format}`], { cwd });
    return stdout.split("\n").filter(Boolean).map((line) => {
      const [hash, authorName, authorEmail, subject] = line.split("\0");
      return { hash, authorName, authorEmail, subject };
    });
  }

  /** Commits with changed paths; `range` like `origin/main..HEAD`. */
  async logDetailed({ range = "HEAD", maxCount = 50, cwd } = {}) {
    const { stdout } = await this.run(["log", `--max-count=${maxCount}`, "--format=%H%x00%an%x00%ae%x00%s", "--name-only", range], { cwd });
    const commits = [];
    for (const line of stdout.split("\n")) {
      if (line.includes("\0")) {
        const [hash, authorName, authorEmail, subject] = line.split("\0");
        commits.push({ hash, authorName, authorEmail, subject, paths: [] });
      } else if (line.trim() !== "" && commits.length > 0) {
        commits[commits.length - 1].paths.push(line.trim());
      }
    }
    return commits;
  }

  async revCount(range, { cwd } = {}) {
    const { stdout } = await this.run(["rev-list", "--count", range], { cwd });
    return Number(stdout.trim()) || 0;
  }

  async mergeFF(ref, { cwd } = {}) {
    await this.run(["merge", "--ff-only", ref], { cwd });
  }

  /**
   * Replay local commits on top of the remote (reconciliation, FR-5/FR-16).
   * Rebase creates commits, so it needs the bot identity like `commit` does —
   * the image ships no global git identity.
   */
  async rebaseOnto(ref, { cwd, identity } = {}) {
    const args = [];
    if (identity?.name && identity?.email) {
      args.push("-c", `user.name=${identity.name}`, "-c", `user.email=${identity.email}`);
    }
    args.push("rebase", "--empty=keep", "--reapply-cherry-picks", ref);
    await this.run(args, { cwd });
  }

  async rebaseAbort({ cwd } = {}) {
    await this.run(["rebase", "--abort"], { cwd }).catch(() => {});
  }

  /** File contents at a revision (`git show <rev>:<path>`); throws when absent. */
  async show(revision, filePath, { cwd } = {}) {
    const { stdout } = await this.run(["show", `${revision}:${filePath}`], { cwd });
    return stdout;
  }

  /**
   * Binary-safe blob read. `git show` is for text; attachments (PNG, PDF) must
   * never round-trip through UTF-8 before landing in the materialised corpus.
   */
  async showBytes(revision, filePath, { cwd } = {}) {
    if (typeof cwd !== "string" || cwd.length === 0) {
      throw new GitError(`git show refused: no cwd`, { args: ["show"] });
    }
    return enqueue(cwd, () =>
      execFileAsync("git", processArgs(["show", `${revision}:${filePath}`]), {
        cwd,
        windowsHide: true,
        maxBuffer: 32 * 1024 * 1024,
        env: this.childEnv(),
        encoding: "buffer",
      })
        .then(({ stdout }) => stdout)
        .catch((error) => {
          throw new GitError(
            this.redact(`git show failed in ${cwd}: ${String(error.stderr ?? error.message ?? "").trim().slice(0, 500)}`),
            { args: ["show"], stderr: String(error.stderr ?? ""), exitCode: error.code },
          );
        }),
    );
  }

  /**
   * Tree/blob object id of a path at a revision (`git rev-parse <rev>:<path>`).
   * For a directory this is the tree hash — a content-addressed digest of the
   * whole spec snapshot, atomic with the commit it was resolved at.
   */
  async objectId(revision, filePath, { cwd } = {}) {
    const { stdout } = await this.run(["rev-parse", `${revision}:${filePath}`], { cwd });
    return stdout.trim();
  }

  /** Object type ("blob"/"tree"/...) of a path at a revision; throws when absent. */
  async objectType(revision, filePath, { cwd } = {}) {
    const { stdout } = await this.run(["cat-file", "-t", `${revision}:${filePath}`], { cwd });
    return stdout.trim();
  }

  /** Annotated tag at a revision; the tagger identity is part of the attestation. */
  async tag(name, revision, { message, authorName, authorEmail, cwd } = {}) {
    const args = [];
    if (authorName && authorEmail) {
      args.push("-c", `user.name=${authorName}`, "-c", `user.email=${authorEmail}`);
    }
    args.push("tag", "-a", "-m", message ?? name, name, revision);
    await this.run(args, { cwd });
  }

  /**
   * Credential/reachability probe for a repo URL — `ls-remote <url>` needs no
   * local clone, so it runs from a plain directory and answers "can these
   * credentials read this remote at all" before a binding is accepted.
   */
  async probeRemote(url, { cwd } = {}) {
    const { stdout } = await this.run(["ls-remote", url, "HEAD"], { cwd });
    return stdout.trim().split("\t")[0] || null;
  }

  /**
   * Read many `<rev>:<path>` objects in one `git cat-file --batch` process.
   * Discovery used to spawn `git show` per spec branch; one process answers
   * every branch, which is the difference between a quiet cycle and a storm
   * of short-lived children.
   */
  async catFileBatch(revisions, { cwd } = {}) {
    if (!Array.isArray(revisions) || revisions.length === 0) return [];
    if (typeof cwd !== "string" || cwd.length === 0) {
      throw new GitError("git cat-file refused: no cwd", { args: ["cat-file"] });
    }
    return enqueue(cwd, () => new Promise((resolve, reject) => {
      const child = spawn("git", processArgs(["cat-file", "--batch"]), { cwd, windowsHide: true, env: this.childEnv() });
      const chunks = [];
      let stderr = "";
      child.stdout.on("data", (chunk) => chunks.push(chunk));
      child.stderr.on("data", (chunk) => { stderr += chunk.toString("utf8"); });
      child.on("error", (error) => {
        reject(new GitError(this.redact(`git cat-file failed in ${cwd}: ${error.message}`), { args: ["cat-file"] }));
      });
      child.on("close", (code) => {
        if (code !== 0) {
          reject(new GitError(
            this.redact(`git cat-file failed in ${cwd}: ${stderr.trim().slice(0, 500)}`),
            { args: ["cat-file"], stderr: this.redact(stderr), exitCode: code },
          ));
          return;
        }
        try {
          resolve(parseCatFileBatch(Buffer.concat(chunks), revisions));
        } catch (error) {
          reject(error);
        }
      });
      child.stdin.on("error", () => {});
      child.stdin.end(`${revisions.join("\n")}\n`);
    }));
  }

  /** Remote refs matching a pattern → Map(ref → sha). Works without fetching tags. */
  async lsRemote(pattern, { remote = "origin", cwd } = {}) {
    const { stdout } = await this.run(["ls-remote", remote, pattern], { cwd });
    const refs = new Map();
    for (const line of stdout.split("\n")) {
      const [sha, ref] = line.split("\t");
      if (sha && ref) refs.set(ref.trim(), sha.trim());
    }
    return refs;
  }
}

export function botIdentityFromEnv(env = process.env) {
  const name = env.SPEC_REGISTRY_BOT_NAME ?? "spec-registryd bot";
  const email = env.SPEC_REGISTRY_BOT_EMAIL ?? "bot@spec-registryd.invalid";
  return { name, email };
}

export function commitMessage({ subject, body, trailers = {} }) {
  const parts = [subject];
  const trailerLines = Object.entries(trailers).map(([key, value]) => `${key}: ${value}`);
  if (body) parts.push(body);
  if (trailerLines.length > 0) parts.push(trailerLines.join("\n"));
  return parts.join("\n\n");
}
