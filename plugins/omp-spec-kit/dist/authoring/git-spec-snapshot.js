import { execFile } from "node:child_process";
import { realpath } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { canonicalDocumentKind, isLegacySpecificationDocument } from "../kernel/types.js";
import { isValidSpecSlug } from "../kernel/identity.js";
import { sha256, specificationInventoryDigest } from "./transactions.js";
import { localGitEnvironment } from "./git-environment.js";

const exec = promisify(execFile);
const REVISION = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/u;

/** Read an immutable spec tree without checking it out or changing any ref. */
export async function committedSpecificationSnapshot({ git, cwd, revision, spec }) {
  if (!git || typeof git.run !== "function" || typeof git.showBytes !== "function" ||
      typeof cwd !== "string" || !cwd || !REVISION.test(revision ?? "") || !isValidSpecSlug(spec)) {
    throw new TypeError("an immutable revision and a valid specification scope are required");
  }
  const prefix = `.specs/${spec}/`;
  const listing = await git.run(["ls-tree", "-r", "-z", revision, "--", prefix], { cwd });
  const inventory = [], files = [];
  for (const record of listing.stdout.split("\0").filter(Boolean)) {
    const match = /^(100644|100755) blob [0-9a-f]{40,64}\t([\s\S]+)$/u.exec(record);
    if (!match || !match[2].startsWith(prefix)) throw new Error("the committed spec contains an unsupported path");
    const relative = match[2].slice(prefix.length);
    if (!relative || relative.split("/").some((part) => !part || part === "." || part === ".." || part.includes("\\"))) {
      throw new Error("the committed spec path is invalid");
    }
    const bytes = await git.showBytes(revision, match[2], { cwd });
    inventory.push({ path: relative, bytes: bytes.length, sha256: sha256(bytes) });
    if (!relative.includes("/") && (canonicalDocumentKind(relative, spec) || isLegacySpecificationDocument(relative, spec))) {
      files.push({ path: match[2], bytes });
    }
  }
  return { digest: specificationInventoryDigest(inventory), files };
}

/** A process-local, read-only Git adapter that ignores inherited Git context. */
export async function localSnapshotGit(root) {
  const rootReal = await realpath(root);
  const env = localGitEnvironment();
  Object.assign(env, { GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: process.platform === "win32" ? "NUL" : "/dev/null",
    GIT_TERMINAL_PROMPT: "0", GIT_OPTIONAL_LOCKS: "0" });
  const call = async (args, encoding = "utf8") => exec("git", ["-c", "core.longpaths=true", ...args], {
    cwd: rootReal, env, encoding, windowsHide: true, timeout: 30_000, maxBuffer: 32 * 1024 * 1024,
  });
  const top = await realpath((await call(["rev-parse", "--show-toplevel"])).stdout.trim());
  const relative = path.relative(top, rootReal);
  if (relative === ".." || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
    throw new Error("the specification root is outside the approved Git repository");
  }
  return {
    root: rootReal,
    git: {
      run: async (args) => call(args),
      // Git's :./ syntax resolves against the selected project directory. The
      // same commit can contain another .specs tree at the repository root.
      showBytes: async (revision, filePath) => (await call(["show", `${revision}:./${filePath}`], "buffer")).stdout,
    },
  };
}
