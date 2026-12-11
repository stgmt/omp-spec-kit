import { createHash, randomUUID } from "node:crypto";
import { copyFileSync, lstatSync, mkdirSync, readFileSync, readdirSync, writeFileSync, constants } from "node:fs";
import path from "node:path";

function within(root, target) {
  const relative = path.relative(root, target);
  return relative === "" || (relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative));
}

function statIfPresent(target) {
  try { return lstatSync(target); } catch (error) { if (error?.code === "ENOENT") return null; throw error; }
}

// Reject links and junctions before touching a replacement target. Backups of
// unknown user files are not useful if cleanup can escape through a reparse.
function inspect(root, target) {
  const absoluteRoot = path.resolve(root);
  const absoluteTarget = path.resolve(target);
  if (!within(absoluteRoot, absoluteTarget)) throw new Error(`host install target is outside its selected root: ${absoluteTarget}`);
  // Check ancestors too: a missing final root may still have a junction in a
  // parent. lstat detects dangling links which existsSync would miss.
  let current = path.parse(absoluteTarget).root;
  for (const part of absoluteTarget.slice(current.length).split(path.sep).filter(Boolean)) {
    current = path.join(current, part);
    const info = statIfPresent(current);
    if (info === null) break;
    if (info.isSymbolicLink()) throw new Error(`host install target contains a link or reparse point: ${current}`);
  }
  return absoluteTarget;
}

export function validateHostTarget(root, target) { return inspect(root, target); }

function describe(target) {
  const info = statIfPresent(target);
  if (info === null) return { type: "missing" };
  if (info.isSymbolicLink()) throw new Error(`host install backup refuses a link or reparse point: ${target}`);
  if (info.isFile()) return { type: "file", sha256: createHash("sha256").update(readFileSync(target)).digest("hex") };
  if (!info.isDirectory()) throw new Error(`host install backup refuses a special file: ${target}`);
  return { type: "directory", entries: Object.fromEntries(readdirSync(target).sort().map((name) => [name, describe(path.join(target, name))])) };
}

function copyTree(source, destination) {
  const info = lstatSync(source);
  if (info.isSymbolicLink()) throw new Error(`host install backup refuses a link or reparse point: ${source}`);
  if (info.isFile()) {
    copyFileSync(source, destination, constants.COPYFILE_EXCL);
    return;
  }
  if (!info.isDirectory()) throw new Error(`host install backup refuses a special file: ${source}`);
  mkdirSync(destination, { mode: 0o700 });
  for (const name of readdirSync(source)) copyTree(path.join(source, name), path.join(destination, name));
}

/** Preserve exact pre-install bytes in a new private directory, never replacing a backup. */
export function backupHostTargets({ hostRoot, targets }) {
  const checked = targets.map(({ root, target }) => ({ root: path.resolve(root), target: inspect(root, target) }));
  const unique = new Map(checked.map((entry) => [entry.target, entry]));
  const states = [...unique.values()].map((entry) => ({ ...entry, before: describe(entry.target) }));
  for (const [index, first] of states.entries()) {
    for (const second of states.slice(index + 1)) {
      if (within(first.target, second.target) || within(second.target, first.target)) {
        throw new Error(`host install targets overlap: ${first.target} and ${second.target}`);
      }
    }
  }
  let backupDir = null;
  if (states.some((entry) => entry.before.type !== "missing")) {
    const parent = inspect(hostRoot, path.join(hostRoot, "spec-kit-backups"));
    mkdirSync(parent, { recursive: true, mode: 0o700 });
    backupDir = path.join(parent, `install-${randomUUID()}`);
    mkdirSync(backupDir, { mode: 0o700 });
    for (const [index, entry] of states.entries()) {
      if (entry.before.type === "missing") continue;
      const copy = path.join(backupDir, String(index));
      copyTree(entry.target, copy);
      if (JSON.stringify(describe(copy)) !== JSON.stringify(entry.before) ||
          JSON.stringify(describe(entry.target)) !== JSON.stringify(entry.before)) {
        throw new Error(`host install backup verification failed; original retained at ${entry.target}; backup ${backupDir}`);
      }
    }
    writeFileSync(path.join(backupDir, "manifest.json"), `${JSON.stringify({ schema: "omp-host-backup@1", targets: states }, null, 2)}\n`, { mode: 0o600, flag: "wx" });
  }
  return {
    backupDir,
    assertUnchanged(target) {
      const absolute = path.resolve(target);
      const entry = states.find((item) => item.target === absolute);
      if (!entry) throw new Error(`host install target was not backed up: ${absolute}`);
      inspect(entry.root, absolute);
      if (JSON.stringify(describe(absolute)) !== JSON.stringify(entry.before)) {
        throw new Error(`host install target changed after backup: ${absolute}; backup ${backupDir ?? "not required"}`);
      }
    },
  };
}
