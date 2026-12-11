import { createHash } from "node:crypto";
import { chmod, link, lstat, mkdir, open, readFile, readdir, realpath, rename, rm, rmdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { canonicalDocumentKind, isLegacySpecificationDocument } from "../kernel/types.js";
import { isValidSpecSlug } from "../kernel/identity.js";
import { readRepositorySpecs } from "../kernel/adapters/fs.js";
import { buildKernelGraph } from "../kernel/index.js";

const LOCK_FILE = ".omp-spec-kit-write.lock";
const STAGING_DIRECTORY = ".omp-spec-kit-staging";
const RECEIPTS_DIRECTORY = ".receipts";
export const MIGRATION_RECEIPT_SCHEMA = "omp-spec-kit-migration-receipt@1";
const REMOVE_TREE_OPTIONS = Object.freeze({ recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
const MAX_REQUEST_ID_BYTES = 128;

function normalized(value) {
  return value.split(path.sep).join("/");
}

export function sha256(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

export function canonicalJson(value) {
  const normalize = (candidate) => {
    if (candidate === undefined) return null;
    if (Array.isArray(candidate)) return candidate.map(normalize);
    if (candidate !== null && typeof candidate === "object") {
      const sorted = {};
      for (const key of Object.keys(candidate).sort()) sorted[key] = normalize(candidate[key]);
      return sorted;
    }
    return candidate;
  };
  return JSON.stringify(normalize(value));
}

export function isCanonicalDocument(document, spec) {
  if (typeof document !== "string" || document.length === 0 || path.isAbsolute(document)) return false;
  const segments = document.split(/[\\/]/u);
  if (segments.some((segment) => segment === "" || segment === "." || segment === ".." || segment.includes("\u0000"))) return false;
  return segments.length === 1 && canonicalDocumentKind(document, spec) !== null;
}

export function validateSpecDocument(spec, document, { allowLegacy = false } = {}) {
  if (!isValidSpecSlug(spec)) return { ok: false, code: "PATH_FORBIDDEN", message: "spec must be a valid specification slug" };
  if (!isCanonicalDocument(document, spec) && !(allowLegacy && isLegacySpecificationDocument(document, spec))) return { ok: false, code: "PATH_FORBIDDEN", message: "document must be a canonical spec document" };
  return { ok: true, absolute: path.join(process.cwd(), ".specs", spec, document), relative: `.specs/${spec}/${document}` };
}

export function documentAbsolute(root, spec, document, options = {}) {
  const checked = validateSpecDocument(spec, document, options);
  if (!checked.ok) return checked;
  return { ok: true, absolute: path.join(root, ".specs", spec, document), relative: checked.relative };
}

export async function readDocumentBytes(root, spec, document, options = {}) {
  const checked = await inspectAuthoringTarget(root, spec, document, { allowMissing: true, ...options });
  if (!checked.ok) return checked;
  if (checked.missing) return documentNotFound(`document does not exist: ${document}`, { spec, document });
  try {
    const bytes = await readFile(checked.absolute);
    return { ...checked, bytes, sha256: sha256(bytes) };
  } catch (error) {
    if (error?.code === "ENOENT") return documentNotFound(`document does not exist: ${document}`, { spec, document });
    return pathForbidden(`document is not readable: ${document}`, { spec, document });
  }
}

async function tryStat(absolute) {
  try {
    return await lstat(absolute);
  } catch {
    return null;
  }
}

function isInsidePath(root, candidate) {
  const rootPath = path.resolve(root).split(path.sep).join("/");
  const candidatePath = path.resolve(candidate).split(path.sep).join("/");
  const normalize = (value) => (process.platform === "win32" ? value.toLowerCase() : value);
  const left = normalize(rootPath);
  const right = normalize(candidatePath);
  return right === left || right.startsWith(`${left}/`);
}

async function safeTransactionParent(root, target, create = false) {
  const rootStat = await lstat(root);
  if (rootStat.isSymbolicLink() || !rootStat.isDirectory()) throw recoveryRequired("transaction root is unsafe");
  const rootReal = await realpath(root);
  const relative = path.relative(path.resolve(root), path.resolve(target));
  if (!relative || relative === ".." || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) throw recoveryRequired("transaction path escapes its root");
  let current = root;
  for (const part of relative.split(path.sep).slice(0, -1)) {
    current = path.join(current, part);
    let stat = await lstatOrNull(current);
    if (!stat && create) {
      try { await mkdir(current); } catch (error) { if (error?.code !== "EEXIST") throw error; }
      stat = await lstat(current);
    }
    if (!stat) return;
    if (stat.isSymbolicLink() || !stat.isDirectory() || !isInsidePath(rootReal, await realpath(current))) {
      throw recoveryRequired("transaction path has an unsafe parent");
    }
  }
}

async function syncFile(absolute) {
  let handle;
  try {
    handle = await open(absolute, "r");
    await handle.sync();
  } catch (error) {
    if (!["EINVAL", "ENOTSUP", "EPERM"].includes(error?.code)) throw error;
  } finally {
    await handle?.close();
  }
}

async function syncDirectory(absolute) {
  try {
    const handle = await open(absolute, "r");
    try {
      await handle.sync();
    } finally {
      await handle.close();
    }
  } catch (error) {
    if (!["EISDIR", "EINVAL", "ENOTSUP", "EPERM"].includes(error?.code)) throw error;
  }
}

async function writeJournal(absolute, journal, options = {}) {
  const temporary = path.join(path.dirname(absolute), ".journal.pending");
  let handle;
  try {
    handle = await open(temporary, "wx", 0o600);
    await handle.writeFile(`${JSON.stringify(journal)}\n`, "utf8");
    await handle.sync();
    await handle.close();
    handle = null;
    injectFault(options, `journal-before-rename:${journal.phase}`);
    await rename(temporary, absolute);
    await syncDirectory(path.dirname(absolute));
  } catch (error) {
    await handle?.close().catch(() => {});
    throw error;
  }
}

function recoveryRequired(message) {
  return Object.assign(new Error(message), { code: "RECOVERY_REQUIRED" });
}

async function archiveDestinationPath(root, change, createParents = false) {
  if (change.destination !== `.specs/archive/${change.spec}/${change.document}` ||
      !isValidSpecSlug(change.spec) || typeof change.document !== "string" ||
      change.document.split("/").some((part) => !part || part === "." || part === ".." || part.includes("\\"))) {
    throw recoveryRequired("archive destination is invalid");
  }
  const rootReal = await realpath(root);
  const parts = change.destination.split("/");
  let current = root;
  for (const part of parts.slice(0, -1)) {
    current = path.join(current, part);
    let stat = await lstatOrNull(current);
    if (!stat && createParents) {
      await mkdir(current);
      stat = await lstat(current);
    }
    if (!stat) break;
    if (stat.isSymbolicLink() || !stat.isDirectory() || !isInsidePath(rootReal, await realpath(current))) {
      throw recoveryRequired("archive destination has an unsafe parent");
    }
  }
  return path.join(root, ...parts);
}

async function migrationReceiptDirectory(root, create = false) {
  const rootReal = await realpath(root);
  const specs = path.join(rootReal, ".specs");
  const specsStat = await lstatOrNull(specs);
  if (!specsStat && !create) return null;
  if (!specsStat || specsStat.isSymbolicLink() || !specsStat.isDirectory()) throw recoveryRequired("specification root is not a regular directory");
  if (!isInsidePath(rootReal, await realpath(specs))) throw recoveryRequired("specification root escapes the repository");
  let parent = specs;
  for (const name of [STAGING_DIRECTORY, RECEIPTS_DIRECTORY]) {
    const directory = path.join(parent, name);
    let stat = await lstatOrNull(directory);
    if (!stat && create) {
      await mkdir(directory).catch((error) => { if (error?.code !== "EEXIST") throw error; });
      stat = await lstatOrNull(directory);
    }
    if (!stat) return null;
    if (stat.isSymbolicLink() || !stat.isDirectory() || !isInsidePath(rootReal, await realpath(directory))) {
      throw recoveryRequired("migration receipt directory is not a contained regular directory");
    }
    parent = directory;
  }
  return parent;
}

const LOCAL_CROSS_SCHEMA = "omp-spec-kit/local-cross-write@1";
function validLocalCrossWrite(value, spec) {
  const hash = (entry) => /^[a-f0-9]{64}$/u.test(entry ?? "");
  if (!value || value.schema !== LOCAL_CROSS_SCHEMA || value.spec !== spec || !isValidSpecSlug(spec) ||
      typeof value.project !== "string" || !value.project || !["pending", "confirmed", "cancelled", "reconciled"].includes(value.state) ||
      !requestIdWithinBounds(value.requestId) || !hash(value.requestKeyHash) || !hash(value.proposalHash) ||
      !Array.isArray(value.dependencies) || !value.dependencies.length || !Array.isArray(value.changedDocuments) || !value.changedDocuments.length ||
      !Array.isArray(value.generation) || value.generation.length !== value.changedDocuments.length ||
      value.receipt?.schemaVersion !== "spec-mcp-operations-receipt@1" || value.receipt?.outcome !== "APPLIED" ||
      value.receipt?.requestId !== value.requestId || value.receipt?.proposalHash !== value.proposalHash ||
      canonicalJson(value.receipt.changedDocuments) !== canonicalJson(value.changedDocuments) ||
      canonicalJson(value.receipt.foreignDependencies) !== canonicalJson(value.dependencies) ||
      (value.state === "reconciled" && !hash(value.recoveryDigest))) return false;
  return value.changedDocuments.every((change, index) => {
    const generation = value.generation[index];
    return typeof change?.path === "string" && change.path.startsWith(`.specs/${spec}/`) &&
      !change.path.slice(`.specs/${spec}/`.length).includes("/") && hash(change.beforeSha256) &&
      (change.afterSha256 === null || hash(change.afterSha256)) && generation?.path === change.path &&
      generation.beforeSha256 === change.beforeSha256 && typeof generation.beforeMissing === "boolean" &&
      (generation.afterSha256 === null || hash(generation.afterSha256));
  });
}

/** Local cross-spec reservation in the existing protected receipt directory.
 * Writers hold withWriteLock; interrupted temporary files fail closed. */
export async function readLocalCrossWrite(root, spec, { ignoreTemporary = false } = {}) {
  if (!isValidSpecSlug(spec)) throw recoveryRequired("invalid local cross-spec scope");
  const directory = await migrationReceiptDirectory(root);
  if (!directory) return null;
  const basename = `cross-${sha256(spec)}`, absolute = path.join(directory, `${basename}.json`);
  if (!ignoreTemporary && await lstatOrNull(path.join(directory, `${basename}.pending`))) {
    throw Object.assign(recoveryRequired("a local cross-spec receipt update is incomplete"), { causeCode: "CROSS_LOCAL_RECEIPT_PENDING" });
  }
  const stat = await lstatOrNull(absolute);
  if (!stat) return null;
  if (stat.isSymbolicLink() || !stat.isFile() || stat.size > 8 * 1024 * 1024) throw recoveryRequired("local cross-spec receipt is unsafe");
  let value;
  try { value = JSON.parse(await readFile(absolute, "utf8")); } catch { throw recoveryRequired("local cross-spec receipt is unreadable"); }
  if (!validLocalCrossWrite(value, spec)) throw recoveryRequired("local cross-spec receipt identity is invalid");
  return value;
}

async function writeLocalCrossWrite(root, value, expected) {
  if (!validLocalCrossWrite(value, value?.spec)) throw recoveryRequired("local cross-spec receipt is invalid");
  const directory = await migrationReceiptDirectory(root, true);
  const basename = `cross-${sha256(value.spec)}`, absolute = path.join(directory, `${basename}.json`);
  const current = await readLocalCrossWrite(root, value.spec);
  if (canonicalJson(current) !== canonicalJson(expected)) throw recoveryRequired("local cross-spec receipt changed");
  const temporary = path.join(directory, `${basename}.pending`);
  const handle = await open(temporary, "wx", 0o600);
  try { await handle.writeFile(`${JSON.stringify(value)}\n`, "utf8"); await handle.sync(); }
  finally { await handle.close(); }
  await rename(temporary, absolute);
  await syncFile(absolute);
  await syncDirectory(directory);
  return value;
}

export async function localCrossGeneration(root, marker, which, { afterOverrides = {} } = {}) {
  if (!validLocalCrossWrite(marker, marker?.spec) || !["before", "after"].includes(which)) throw recoveryRequired("invalid local cross-spec generation");
  for (const item of marker.generation) {
    const document = item.path.slice(`.specs/${marker.spec}/`.length);
    const read = await readDocumentBytes(root, marker.spec, document, { allowLegacy: true });
    const missing = which === "before" ? item.beforeMissing : item.afterSha256 === null;
    if (missing) { if (read.ok || read.code !== "DOC_NOT_FOUND") return false; }
    else if (!read.ok || read.sha256 !== (which === "before" ? item.beforeSha256 : afterOverrides[item.path] ?? item.afterSha256)) return false;
  }
  return true;
}

/** Recover only a fully recognized temporary receipt while the write lock is held. */
export async function recoverLocalCrossReceipt(root, spec) {
  const directory = await migrationReceiptDirectory(root);
  if (!directory) return;
  const temporary = path.join(directory, `cross-${sha256(spec)}.pending`), stat = await lstatOrNull(temporary);
  if (!stat) return;
  if (stat.isSymbolicLink() || !stat.isFile() || stat.size > 8 * 1024 * 1024) throw recoveryRequired("pending local cross-spec receipt is unsafe");
  let pending;
  try { pending = JSON.parse(await readFile(temporary, "utf8")); } catch { throw recoveryRequired("pending local cross-spec receipt is unreadable"); }
  if (!validLocalCrossWrite(pending, spec)) throw recoveryRequired("pending local cross-spec receipt is invalid");
  const current = await readLocalCrossWrite(root, spec, { ignoreTemporary: true });
  if (pending.state === "pending") {
    if (current?.state === "pending" && canonicalJson(current) !== canonicalJson(pending)) throw recoveryRequired("pending local cross-spec receipts disagree");
    if ((!current || current.state !== "pending") && !await localCrossGeneration(root, pending, "before")) {
      throw recoveryRequired("the generation of an interrupted local cross-spec reservation changed");
    }
  } else {
    const { recoveryDigest: ignored, ...withoutRecovery } = pending;
    if (!current || current.state !== "pending" || canonicalJson({ ...withoutRecovery, state: "pending" }) !== canonicalJson(current)) {
      throw recoveryRequired("pending local cross-spec confirmation does not match its reservation");
    }
  }
  // This exact file is in the validated private receipt directory. Its data
  // has been checked above and the durable reservation remains untouched.
  await rm(temporary, { force: true });
  await syncDirectory(directory);
}

export async function reserveLocalCrossWrite(root, value) {
  const current = await readLocalCrossWrite(root, value.spec);
  if (current?.state === "pending") {
    if (canonicalJson(current) === canonicalJson(value)) return current;
    throw recoveryRequired("another local cross-spec write remains pending");
  }
  return writeLocalCrossWrite(root, value, current);
}

export async function confirmLocalCrossWrite(root, pending) {
  if (pending?.state !== "pending") throw recoveryRequired("local cross-spec write is not pending");
  return writeLocalCrossWrite(root, { ...pending, state: "confirmed" }, pending);
}

export async function cancelLocalCrossWrite(root, pending) {
  if (pending?.state !== "pending") throw recoveryRequired("local cross-spec write is not pending");
  return writeLocalCrossWrite(root, { ...pending, state: "cancelled" }, pending);
}

const LOCAL_CROSS_RECOVERY_SCHEMA = "omp-spec-kit/local-cross-recovery@1";
const localCrossRecoveryName = (spec, requestId) => `cross-recovery-${sha256(canonicalJson({ spec, requestId }))}`;
function validLocalCrossRecovery(value, spec, requestId) {
  const hash = (entry) => /^[a-f0-9]{64}$/u.test(entry ?? "");
  return value?.schema === LOCAL_CROSS_RECOVERY_SCHEMA && value.spec === spec && isValidSpecSlug(spec) &&
    value.requestId === requestId && requestIdWithinBounds(requestId) && hash(value.requestKeyHash) && typeof value.project === "string" && !!value.project &&
    hash(value.markerDigest) && hash(value.reviewer) && hash(value.beforeReadmeSha256) && hash(value.afterReadmeSha256) &&
    hash(value.targetSnapshot) && Array.isArray(value.dependencies) && value.dependencies.length > 0 && value.dependencies.length <= 10000 &&
    Array.isArray(value.decisions) && value.decisions.length === value.dependencies.length && value.decisions.every((entry) =>
      typeof entry?.id === "string" && entry.id.startsWith(`${spec}:TASK-`) && hash(entry.sha256) && entry.decision === "accept" &&
      typeof entry.reason === "string" && !!entry.reason.trim() && Buffer.byteLength(entry.reason, "utf8") <= 8192);
}

async function readLocalCrossRecoveryFile(absolute, spec, requestId) {
  const stat = await lstatOrNull(absolute);
  if (!stat) return null;
  if (stat.isSymbolicLink() || !stat.isFile() || stat.size > 8 * 1024 * 1024) throw recoveryRequired("local owner recovery receipt is unsafe");
  let value;
  try { value = JSON.parse(await readFile(absolute, "utf8")); } catch { throw recoveryRequired("local owner recovery receipt is unreadable"); }
  if (!validLocalCrossRecovery(value, spec, requestId)) throw recoveryRequired("local owner recovery receipt is invalid");
  return value;
}

/** A durable owner receipt also retires the old request, even after new writes. */
export async function readLocalCrossRecovery(root, spec, requestId, { allowTemporary = false } = {}) {
  if (!isValidSpecSlug(spec) || !requestIdWithinBounds(requestId)) throw recoveryRequired("invalid local recovery scope");
  const directory = await migrationReceiptDirectory(root);
  if (!directory) return null;
  const name = localCrossRecoveryName(spec, requestId);
  const temporary = path.join(directory, `${name}.pending`), absolute = path.join(directory, `${name}.json`);
  const tempStat = await lstatOrNull(temporary);
  if (tempStat && !allowTemporary) throw Object.assign(recoveryRequired("a local owner recovery receipt is incomplete"), { causeCode: "CROSS_LOCAL_OWNER_RECEIPT_PENDING" });
  return readLocalCrossRecoveryFile(absolute, spec, requestId);
}

export async function readLocalCrossRecoveryAttempts(root, spec, requestId) {
  if (!isValidSpecSlug(spec) || !requestIdWithinBounds(requestId)) throw recoveryRequired("invalid local recovery scope");
  const directory = await migrationReceiptDirectory(root);
  if (!directory) return [];
  const base = localCrossRecoveryName(spec, requestId), entries = await readdir(directory, { withFileTypes: true });
  const names = entries.map((entry) => entry.name).filter((name) => name === `${base}.json` || name === `${base}.pending` ||
    name.startsWith(`${base}-`) && /^[a-f0-9]{64}\.(?:json|pending)$/u.test(name.slice(base.length + 1))).sort();
  if (names.length > 101) throw recoveryRequired("too many local owner recovery attempts");
  if (names.some((name) => name.endsWith(".pending"))) throw Object.assign(recoveryRequired("a local owner recovery receipt is incomplete"), { causeCode: "CROSS_LOCAL_OWNER_RECEIPT_PENDING" });
  const results = [];
  for (const name of names) {
    const value = await readLocalCrossRecoveryFile(path.join(directory, name), spec, requestId);
    if (!value || name !== `${base}.json` && name !== `${base}-${sha256(canonicalJson(value))}.json`) throw recoveryRequired("local owner recovery receipt identity changed");
    results.push(value);
  }
  return results;
}

export async function saveLocalCrossRecovery(root, value) {
  if (!validLocalCrossRecovery(value, value?.spec, value?.requestId)) throw recoveryRequired("local owner recovery receipt is invalid");
  const directory = await migrationReceiptDirectory(root, true);
  const base = localCrossRecoveryName(value.spec, value.requestId);
  const first = await readLocalCrossRecovery(root, value.spec, value.requestId, { allowTemporary: true });
  if (first && (first.markerDigest !== value.markerDigest || first.requestKeyHash !== value.requestKeyHash || first.project !== value.project)) {
    throw recoveryRequired("a different pending draft already owns this recovery request");
  }
  const name = first && canonicalJson(first) !== canonicalJson(value) ? `${base}-${sha256(canonicalJson(value))}` : base;
  const temporary = path.join(directory, `${name}.pending`), absolute = path.join(directory, `${name}.json`);
  const existing = await readLocalCrossRecoveryFile(absolute, value.spec, value.requestId);
  if (existing && canonicalJson(existing) !== canonicalJson(value)) throw recoveryRequired("a different owner recovery appeared");
  let tempStat = await lstatOrNull(temporary);
  if (tempStat) {
    if (tempStat.isSymbolicLink() || !tempStat.isFile() || tempStat.size > 8 * 1024 * 1024) throw recoveryRequired("pending owner recovery receipt is unsafe");
    let prior;
    try { prior = JSON.parse(await readFile(temporary, "utf8")); } catch { throw recoveryRequired("pending owner recovery receipt is unreadable"); }
    if (canonicalJson(prior) !== canonicalJson(value)) throw recoveryRequired("pending owner recovery receipt differs");
  } else if (!existing) {
    const handle = await open(temporary, "wx", 0o600);
    try { await handle.writeFile(`${JSON.stringify(value)}\n`, "utf8"); await handle.sync(); }
    finally { await handle.close(); }
    tempStat = await lstat(temporary);
  }
  if (!existing) {
    try { await link(temporary, absolute); }
    catch (cause) {
      if (cause?.code !== "EEXIST") throw cause;
      const concurrent = await readLocalCrossRecoveryFile(absolute, value.spec, value.requestId);
      if (!concurrent || canonicalJson(concurrent) !== canonicalJson(value)) throw recoveryRequired("a different owner recovery appeared");
    }
    await syncFile(absolute);
  }
  if (tempStat) await rm(temporary, { force: true });
  await syncDirectory(directory);
  return value;
}

/** Finish only a complete owner receipt for the exact pending marker. */
export async function recoverLocalCrossOwnerReceipt(root, spec, requestId) {
  const directory = await migrationReceiptDirectory(root);
  if (!directory) return;
  if (!isValidSpecSlug(spec) || !requestIdWithinBounds(requestId)) throw recoveryRequired("invalid local recovery scope");
  const base = localCrossRecoveryName(spec, requestId);
  const names = (await readdir(directory)).filter((name) => name === `${base}.pending` ||
    name.startsWith(`${base}-`) && /^[a-f0-9]{64}\.pending$/u.test(name.slice(base.length + 1))).sort();
  if (names.length > 100) throw recoveryRequired("too many pending local owner recovery attempts");
  for (const name of names) {
    const temporary = path.join(directory, name), value = await readLocalCrossRecoveryFile(temporary, spec, requestId);
    if (!value || name !== `${base}.pending` && name !== `${base}-${sha256(canonicalJson(value))}.pending`) throw recoveryRequired("pending owner recovery receipt identity changed");
    const marker = await readLocalCrossWrite(root, spec);
    if (marker?.state !== "pending" || marker.requestId !== requestId || value.markerDigest !== sha256(canonicalJson(marker))) {
      throw recoveryRequired("pending owner recovery receipt does not match its draft");
    }
    await saveLocalCrossRecovery(root, value);
    if (await lstatOrNull(temporary)) await rm(temporary, { force: true });
  }
}

export async function confirmLocalCrossRecovery(root, pending, receipt) {
  if (pending?.state !== "pending" || receipt?.markerDigest !== sha256(canonicalJson(pending))) throw recoveryRequired("local owner recovery does not match the pending draft");
  const attempts = await readLocalCrossRecoveryAttempts(root, pending.spec, pending.requestId);
  if (!attempts.some((saved) => canonicalJson(saved) === canonicalJson(receipt))) throw recoveryRequired("local owner recovery receipt changed");
  return writeLocalCrossWrite(root, { ...pending, state: "reconciled", recoveryDigest: sha256(canonicalJson(receipt)) }, pending);
}

function validMigrationReceipt(receipt, requestId) {
  const hash = (value) => typeof value === "string" && /^[0-9a-f]{64}$/u.test(value);
  if (!(receipt?.schema === MIGRATION_RECEIPT_SCHEMA && receipt.requestId === requestId &&
    requestIdWithinBounds(receipt.requestId) && isValidSpecSlug(receipt.spec) &&
    hash(receipt.requestKeyHash) && hash(receipt.snapshot) && hash(receipt.proposalHash) &&
    receipt.migration?.snapshot === receipt.snapshot && hash(receipt.migration?.sourceHash) &&
    Array.isArray(receipt.changes) && receipt.changes.length > 0 &&
    Array.isArray(receipt.changedDocuments) && receipt.changedDocuments.length === receipt.changes.length)) return false;
  const names = new Set();
  return receipt.changes.every((change, index) => {
    if (!(change?.spec === receipt.spec &&
      typeof change.document === "string" && hash(change.beforeSha256) && hash(change.afterSha256) &&
      typeof change.deleteAfter === "boolean" && typeof change.beforeMissing === "boolean" &&
      typeof change.migrationLegacy === "boolean" && change.destination === null && change.destinationSha256 === null &&
      validateSpecDocument(change.spec, change.document, { allowLegacy: change.migrationLegacy }).ok &&
      (!change.migrationLegacy || (change.deleteAfter && isLegacySpecificationDocument(change.document, change.spec))))) return false;
    if (names.has(change.document)) return false;
    names.add(change.document);
    const published = receipt.changedDocuments[index];
    return published?.path === `.specs/${change.spec}/${change.document}` &&
      published.beforeSha256 === change.beforeSha256 &&
      published.afterSha256 === (change.deleteAfter ? null : change.afterSha256);
  });
}

/** Read only an integrity-checked receipt, while the caller owns the write lock. */
export async function readMigrationReceipt(root, requestId) {
  if (!requestIdWithinBounds(requestId)) throw Object.assign(new Error("invalid requestId"), { code: "INVALID_REQUEST" });
  const directory = await migrationReceiptDirectory(root);
  if (!directory) return null;
  const absolute = path.join(directory, `${sha256(requestId)}.json`);
  const stat = await lstatOrNull(absolute);
  if (!stat) return null;
  if (stat.isSymbolicLink() || !stat.isFile() || stat.size > 1024 * 1024) throw recoveryRequired("migration receipt is not a safe regular file");
  let receipt;
  try { receipt = JSON.parse(await readFile(absolute, "utf8")); }
  catch { throw recoveryRequired("migration receipt is unreadable"); }
  if (!validMigrationReceipt(receipt, requestId)) throw recoveryRequired("migration receipt identity is invalid");
  return receipt;
}

export async function migrationReceiptGenerationValid(root, receipt) {
  if (!validMigrationReceipt(receipt, receipt?.requestId)) throw recoveryRequired("migration receipt identity is invalid");
  return committedGenerationValid(root, receipt);
}

async function persistMigrationReceipt(root, stageRoot, receipt) {
  if (!validMigrationReceipt(receipt, receipt?.requestId)) throw recoveryRequired("migration receipt identity is invalid");
  if (!(await committedGenerationValid(root, receipt))) throw recoveryRequired("cannot prove committed migration generation");
  const directory = await migrationReceiptDirectory(root, true);
  const absolute = path.join(directory, `${sha256(receipt.requestId)}.json`);
  const existing = await readMigrationReceipt(root, receipt.requestId);
  if (existing) {
    if (canonicalJson(existing) !== canonicalJson(receipt)) throw recoveryRequired("migration receipt conflicts with existing operation");
    return;
  }
  // The temporary file lives in the already protected transaction directory;
  // rename publishes a complete receipt in one operation, never a partial one.
  const temporary = path.join(stageRoot, ".receipt.pending");
  const tempStat = await lstatOrNull(temporary);
  if (tempStat && (tempStat.isSymbolicLink() || !tempStat.isFile())) throw recoveryRequired("pending migration receipt is unsafe");
  await writeFile(temporary, `${JSON.stringify(receipt)}\n`, { encoding: "utf8", mode: 0o600 });
  await syncFile(temporary);
  await rename(temporary, absolute);
  await syncFile(absolute);
  await syncDirectory(directory);
}

function pathForbidden(message, extra = {}) {
  return { ok: false, code: "PATH_FORBIDDEN", message, ...extra };
}

function documentNotFound(message, extra = {}) {
  return { ok: false, code: "DOC_NOT_FOUND", message, ...extra };
}

async function inspectSpecificationDirectory(root, spec, document, allowMissing) {
  if (!isValidSpecSlug(spec)) return pathForbidden("spec must be a valid specification slug", { spec });
  let rootReal;
  try {
    rootReal = await realpath(root);
  } catch {
    return pathForbidden("repository root is not a readable directory", { spec, document });
  }
  const specsDir = path.join(root, ".specs");
  let specsStat;
  try {
    specsStat = await lstat(specsDir);
  } catch (error) {
    if (error?.code === "ENOENT") return documentNotFound("specification root does not exist", { spec, document });
    return pathForbidden("specification root cannot be inspected", { spec, document });
  }
  if (specsStat.isSymbolicLink() || !specsStat.isDirectory()) return pathForbidden("specification root must be a regular directory", { spec, document });
  let specsReal;
  try {
    specsReal = await realpath(specsDir);
  } catch {
    return pathForbidden("specification root cannot be resolved", { spec, document });
  }
  if (!isInsidePath(rootReal, specsReal)) return pathForbidden("specification root escapes the repository", { spec, document });
  const specDir = path.join(specsDir, spec);
  let specStat;
  try {
    specStat = await lstat(specDir);
  } catch (error) {
    if (error?.code === "ENOENT") {
      return allowMissing
        ? { ok: true, rootReal, specsDir, specDir, missing: true }
        : documentNotFound(`specification does not exist: ${spec}`, { spec, document });
    }
    return pathForbidden("specification directory cannot be inspected", { spec, document });
  }
  if (specStat.isSymbolicLink() || !specStat.isDirectory()) return pathForbidden("specification directory must be a regular directory", { spec, document });
  let specReal;
  try {
    specReal = await realpath(specDir);
  } catch {
    return pathForbidden("specification directory cannot be resolved", { spec, document });
  }
  const relativeSpec = path.relative(specsReal, specReal).split(path.sep).join("/");
  if (!isInsidePath(specsReal, specReal) || (process.platform === "win32" ? relativeSpec.toLowerCase() : relativeSpec) !== (process.platform === "win32" ? spec.toLowerCase() : spec)) {
    return pathForbidden("specification directory resolves outside its canonical parent", { spec, document });
  }
  return { ok: true, rootReal, specsDir, specDir, specReal, missing: false };
}

async function inspectAuthoringTarget(root, spec, document, { allowMissing = false, allowLegacy = false } = {}) {
  const resolved = documentAbsolute(root, spec, document, { allowLegacy });
  if (!resolved.ok) return resolved;
  const directory = await inspectSpecificationDirectory(root, spec, document, allowMissing);
  if (!directory.ok) return directory;
  if (directory.missing) return { ...resolved, ...directory };
  const { rootReal, specsDir, specDir, specReal } = directory;
  const target = resolved.absolute;
  let targetStat;
  try {
    targetStat = await lstat(target);
  } catch (error) {
    if (error?.code === "ENOENT") {
      return allowMissing
        ? { ...resolved, rootReal, specsDir, specDir, specReal, missing: true }
        : documentNotFound(`document does not exist: ${document}`, { spec, document });
    }
    return pathForbidden("document cannot be inspected", { spec, document });
  }
  if (targetStat.isSymbolicLink() || !targetStat.isFile()) return pathForbidden("document must be a regular file", { spec, document });
  let targetReal;
  try {
    targetReal = await realpath(target);
  } catch {
    return pathForbidden("document cannot be resolved", { spec, document });
  }
  if (!isInsidePath(specReal, targetReal)) return pathForbidden("document resolves outside its specification", { spec, document });
  return { ...resolved, rootReal, specsDir, specDir, specReal, targetReal, missing: false };
}

// The hosted archive transaction also updates its single Git binding file.
// This explicit internal flag cannot name an arbitrary file outside a spec.
async function inspectChangeTarget(root, change, { allowMissing = false } = {}) {
  if (change.binding !== true && change.destination) {
    try {
      await archiveDestinationPath(root, change);
      const directory = await inspectSpecificationDirectory(root, change.spec, change.document, allowMissing);
      if (!directory.ok) return directory;
      if (directory.missing) return { ok: true, absolute: path.join(directory.specDir, ...change.document.split("/")), missing: true };
      const absolute = path.join(directory.specDir, ...change.document.split("/"));
      await safeTransactionParent(directory.specDir, absolute);
      const stat = await lstatOrNull(absolute);
      if (!stat) return allowMissing ? { ok: true, absolute, missing: true } : documentNotFound("archive source is missing");
      if (stat.isSymbolicLink() || !stat.isFile() || !isInsidePath(directory.specReal, await realpath(absolute))) return pathForbidden("archive source must be a contained regular file");
      return { ok: true, absolute, missing: false };
    } catch { return pathForbidden("archive source cannot be safely inspected"); }
  }
  if (change.binding !== true) return inspectAuthoringTarget(root, change.spec, change.document,
    { allowMissing, allowLegacy: change.migrationLegacy === true });
  if (!isValidSpecSlug(change.spec) || change.document !== ".spec-kit.json" || change.destination) return pathForbidden("invalid binding target");
  try {
    const rootReal = await realpath(root);
    const absolute = path.join(root, ".spec-kit.json");
    const stat = await lstatOrNull(absolute);
    if (!stat) return allowMissing ? { ok: true, absolute, missing: true } : documentNotFound("binding is missing");
    if (stat.isSymbolicLink() || !stat.isFile() || !isInsidePath(rootReal, await realpath(absolute))) return pathForbidden("binding must be a contained regular file");
    return { ok: true, absolute, missing: false };
  } catch { return pathForbidden("binding cannot be inspected"); }
}

export async function readArchiveDocumentBytes(root, spec, document) {
  const change = { spec, document, destination: `.specs/archive/${spec}/${document}` };
  const checked = await inspectChangeTarget(root, change, { allowMissing: true });
  if (!checked.ok) return checked;
  if (checked.missing) return documentNotFound("archive source is missing", { spec, document });
  try {
    const bytes = await readFile(checked.absolute);
    return { ...checked, bytes, sha256: sha256(bytes) };
  } catch { return pathForbidden("archive source is not readable", { spec, document }); }
}

export async function specificationDirectoryExists(root, spec) {
  const checked = await inspectSpecificationDirectory(root, spec, null, true);
  if (!checked.ok) return checked;
  return { ok: true, exists: checked.specReal !== undefined, specDir: checked.specDir };
}

async function collectDirectoryFiles(directory, rootReal, relative = "", files = [], maxFileBytes = Infinity) {
  const entries = (await readdir(directory, { withFileTypes: true })).sort((left, right) => (left.name < right.name ? -1 : left.name > right.name ? 1 : 0));
  for (const entry of entries) {
    const childRelative = relative ? `${relative}/${entry.name}` : entry.name;
    const child = path.join(directory, entry.name);
    const childStat = await lstat(child);
    if (childStat.isSymbolicLink()) return pathForbidden("specification generation contains a linked path", { path: childRelative });
    if (childStat.isDirectory()) {
      const childReal = await realpath(child);
      if (!isInsidePath(rootReal, childReal)) return pathForbidden("specification generation escapes the repository", { path: childRelative });
      const result = await collectDirectoryFiles(child, rootReal, childRelative, files, maxFileBytes);
      if (!result.ok) return result;
      continue;
    }
    if (!childStat.isFile()) return pathForbidden("specification generation contains a non-file entry", { path: childRelative });
    if (childStat.size > maxFileBytes) return pathForbidden("specification generation contains an oversized file", { path: childRelative });
    const bytes = await readFile(child);
    files.push({ path: childRelative, bytes: bytes.length, sha256: sha256(bytes) });
  }
  return { ok: true, files };
}

// The same content digest is used for a live directory and immutable Git
// blobs. Sorting by path segments matches the directory walk on every OS.
export function specificationInventoryDigest(files) {
  const ordered = [...files].sort((a, b) => {
    const left = a.path.split("/"), right = b.path.split("/");
    for (let index = 0; index < Math.min(left.length, right.length); index += 1) {
      if (left[index] !== right[index]) return left[index] < right[index] ? -1 : 1;
    }
    return left.length - right.length;
  });
  return sha256(Buffer.from(ordered.map((entry) => `${entry.path}\u0000${entry.sha256}\u0000${entry.bytes}\n`).join(""), "utf8"));
}

export async function specificationDirectoryDigest(root, spec, { maxFileBytes = Infinity } = {}) {
  const checked = await inspectSpecificationDirectory(root, spec, null, false);
  if (!checked.ok) return checked;
  const collected = await collectDirectoryFiles(checked.specDir, checked.rootReal, "", [], maxFileBytes);
  if (!collected.ok) return collected;
  return { ok: true, spec, absolute: checked.specDir, digest: specificationInventoryDigest(collected.files), files: collected.files };
}

function processAlive(pid) {
  if (!Number.isSafeInteger(pid) || pid < 1) return true;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error?.code !== "ESRCH";
  }
}

async function lstatOrNull(absolute) {
  try {
    return await lstat(absolute);
  } catch (error) {
    if (error?.code === "ENOENT") return null;
    throw error;
  }
}

// Delete only a complete journal whose files are all known transaction data.
// Extra files, links or changed backups remain available for reconciliation.
async function clearVerifiedStage(stageRoot, journal) {
  const root = path.dirname(path.dirname(path.dirname(stageRoot)));
  await safeTransactionParent(root, stageRoot);
  const parent = await realpath(path.dirname(stageRoot));
  const real = await realpath(stageRoot);
  const stat = await lstat(stageRoot);
  if (stat.isSymbolicLink() || !stat.isDirectory() || path.dirname(real) !== parent ||
      path.basename(real) !== stagingName(journal.requestId)) throw recoveryRequired("transaction staging path is unsafe");
  const allowed = new Map([["transaction.json", { hash: null, mode: null }]]);
  allowed.set(".journal.pending", { hash: null, mode: null });
  if (journal.durableReceipt) allowed.set(".receipt.pending", { hash: null, mode: null });
  for (const [index, change] of (journal.changes ?? []).entries()) {
    if (!isValidSpecSlug(change.spec) || typeof change.document !== "string" ||
        change.document.split("/").some((part) => !part || part === "." || part === ".." || part.includes("\\"))) {
      throw recoveryRequired("transaction journal contains an unsafe document path");
    }
    const mode = Number.isInteger(journal.modes?.[index]) ? journal.modes[index] : null;
    allowed.set(`${change.spec}/${change.document}`, { hash: change.afterSha256, mode });
    allowed.set(`.backup/${change.spec}/${change.document}`, { hash: change.beforeSha256, mode });
    allowed.set(`.rollback/${change.spec}/${change.document}`, { hash: change.destination ? change.destinationSha256 : change.afterSha256, mode });
    if (change.destination) allowed.set(`dest/${change.destination}`, { hash: change.destinationSha256, mode });
  }
  const walk = async (directory, relative = "") => {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      const name = relative ? `${relative}/${entry.name}` : entry.name;
      const absolute = path.join(directory, entry.name);
      const current = await lstat(absolute);
      if (current.isSymbolicLink()) throw recoveryRequired("transaction staging contains a link");
      if (current.isDirectory()) {
        if (![...allowed.keys()].some((candidate) => candidate.startsWith(`${name}/`))) throw recoveryRequired("transaction staging contains an unrecognized directory");
        await walk(absolute, name);
        continue;
      }
      if (!current.isFile() || !allowed.has(name)) throw recoveryRequired("transaction staging contains unrecognized data");
      const expected = allowed.get(name);
      if ((expected.mode !== null && (current.mode & 0o777) !== expected.mode) ||
          (expected.hash !== null && (typeof expected.hash !== "string" || sha256(await readFile(absolute)) !== expected.hash))) {
        throw recoveryRequired("transaction staging contains changed data");
      }
      if (name === ".receipt.pending") {
        let pending;
        try { pending = JSON.parse(await readFile(absolute, "utf8")); } catch { throw recoveryRequired("pending receipt is unreadable"); }
        if (canonicalJson(pending) !== canonicalJson(journal.durableReceipt)) throw recoveryRequired("pending receipt changed");
      }
      if (name === "transaction.json") {
        let stored;
        try { stored = JSON.parse(await readFile(absolute, "utf8")); } catch { throw recoveryRequired("transaction journal changed"); }
        if (canonicalJson(stored) !== canonicalJson(journal)) throw recoveryRequired("transaction journal changed");
      }
      if (name === ".journal.pending") {
        let pending;
        try { pending = JSON.parse(await readFile(absolute, "utf8")); } catch { throw recoveryRequired("pending journal is incomplete"); }
        const immutable = (value) => ({ schema: value.schema, requestId: value.requestId, changes: value.changes,
          modes: value.modes ?? null, durableReceipt: value.durableReceipt ?? null });
        const keys = new Set(["schema", "requestId", "phase", "changes", "modes", "installed", "durableReceipt", "rollbackError"]);
        if (!pending || Object.keys(pending).some((key) => !keys.has(key)) ||
            !["prepared", "ready", "installing", "committed", "rollback_failed"].includes(pending.phase) ||
            canonicalJson(immutable(pending)) !== canonicalJson(immutable(journal))) throw recoveryRequired("pending journal differs from the transaction");
      }
    }
  };
  await walk(real);
  await rm(real, REMOVE_TREE_OPTIONS);
}

async function committedGenerationValid(root, journal) {
  for (const change of journal.changes ?? []) {
    if (change.destination) {
      const destPath = await archiveDestinationPath(root, change);
      const destStat = await lstatOrNull(destPath);
      if (!destStat || destStat.isSymbolicLink() || !destStat.isFile()) return false;
      const bytes = await readFile(destPath);
      if (sha256(bytes) !== change.destinationSha256) return false;
      continue;
    }
    const checked = await inspectChangeTarget(root, change, { allowMissing: true });
    if (!checked.ok) throw Object.assign(new Error(checked.message), { code: checked.code });
    if (change.deleteAfter) {
      if (!checked.missing) return false;
      continue;
    }
    if (checked.missing) return false;
    const bytes = await readFile(checked.absolute);
    if (sha256(bytes) !== change.afterSha256) return false;
  }
  return true;
}

async function rollbackInterruptedGeneration(root, stageRoot, journal) {
  // Transaction journals are not permission to delete or overwrite a
  // file which appeared while the service was down. Move a known installed
  // image into the journal first, recheck it there, and restore preimages via
  // an exclusive hard link. Unknown bytes and the journal remain for review.
  for (const change of [...(journal.changes ?? [])].reverse()) {
    const checked = await inspectChangeTarget(root, change, { allowMissing: true });
    if (!checked.ok) throw recoveryRequired(checked.message);
    const backup = path.join(stageRoot, ".backup", change.spec, change.document);
    await safeTransactionParent(stageRoot, backup);
    const backupStat = await lstatOrNull(backup);
    if (backupStat && (backupStat.isSymbolicLink() || !backupStat.isFile() ||
        typeof change.beforeSha256 !== "string" || sha256(await readFile(backup)) !== change.beforeSha256)) {
      throw recoveryRequired("transaction backup does not match its recorded preimage");
    }
    let target = checked.absolute;
    let expectedInstalled = change.afterSha256;
    if (change.destination) {
      target = await archiveDestinationPath(root, change);
      expectedInstalled = change.destinationSha256;
    }
    const installed = await lstatOrNull(target);
    const held = path.join(stageRoot, ".rollback", change.spec, change.document);
    await safeTransactionParent(stageRoot, held);
    const heldStat = await lstatOrNull(held);
    if (heldStat && (heldStat.isSymbolicLink() || !heldStat.isFile() ||
        typeof expectedInstalled !== "string" || sha256(await readFile(held)) !== expectedInstalled)) {
      throw recoveryRequired("transaction rollback contains unrecognized bytes");
    }
    if (installed) {
      if (installed.isSymbolicLink() || !installed.isFile()) throw recoveryRequired("recovery target is not a regular file");
      const hash = sha256(await readFile(target));
      const alreadyRestored = !change.destination && backupStat && heldStat && hash === change.beforeSha256;
      const untouched = !change.destination && !backupStat && !heldStat && !change.beforeMissing && hash === change.beforeSha256;
      if (!alreadyRestored && !untouched) {
        if (heldStat || typeof expectedInstalled !== "string" || hash !== expectedInstalled) throw recoveryRequired("recovery found an external change");
        if (!change.destination && change.deleteAfter) throw recoveryRequired("a deleted target was recreated during recovery");
        const staged = change.destination
          ? path.join(stageRoot, "dest", change.destination)
          : path.join(stageRoot, change.spec, change.document);
        const stagedStat = await lstatOrNull(staged);
        if (!stagedStat?.isFile() || stagedStat.isSymbolicLink() || stagedStat.dev !== installed.dev || stagedStat.ino !== installed.ino) {
          throw recoveryRequired("recovery cannot prove who created the target");
        }
        await safeTransactionParent(stageRoot, held, true);
        await rename(target, held);
        const moved = await lstat(held);
        if (moved.isSymbolicLink() || !moved.isFile() || sha256(await readFile(held)) !== expectedInstalled) throw recoveryRequired("recovery target changed during rollback");
      }
    }
    if (backupStat) {
      const current = await lstatOrNull(checked.absolute);
      if (current) {
        if (current.isSymbolicLink() || !current.isFile() || sha256(await readFile(checked.absolute)) !== change.beforeSha256) {
          throw recoveryRequired("recovery would overwrite an external change");
        }
      } else {
        await mkdir(path.dirname(checked.absolute), { recursive: true });
        try { await link(backup, checked.absolute); }
        catch (error) { if (error?.code === "EEXIST") throw recoveryRequired("recovery target appeared while restoring"); throw error; }
      }
      await syncDirectory(path.dirname(checked.absolute));
    } else if (!change.beforeMissing) {
      const current = await lstatOrNull(checked.absolute);
      if (!current || current.isSymbolicLink() || !current.isFile() || sha256(await readFile(checked.absolute)) !== change.beforeSha256) {
        throw recoveryRequired("transaction original generation cannot be proved");
      }
    }
  }
}

// Remove only an empty directory whose identity was recorded after this
// transaction created it. Unknown or newly added content always stays put.
async function removeCreatedSpecificationDirectories(root, journal) {
  if (journal.createdDirectories === undefined) return;
  if (!Array.isArray(journal.createdDirectories) || journal.createdDirectories.length > journal.changes.length) {
    throw recoveryRequired("transaction directory ownership record is invalid");
  }
  const seen = new Set();
  for (const entry of journal.createdDirectories) {
    if (!isValidSpecSlug(entry?.spec) || seen.has(entry.spec) || !/^[0-9]+$/u.test(entry.dev ?? "") ||
        !/^[1-9][0-9]*$/u.test(entry.ino ?? "") ||
        !journal.changes.some((change) => change.spec === entry.spec && change.beforeMissing === true) ||
        journal.changes.some((change) => change.spec === entry.spec && change.beforeMissing !== true)) {
      throw recoveryRequired("transaction directory ownership record is invalid");
    }
    seen.add(entry.spec);
    const directory = await inspectSpecificationDirectory(root, entry.spec, null, true);
    if (!directory.ok) throw recoveryRequired(directory.message);
    if (directory.missing) continue;
    const stat = await lstat(directory.specDir, { bigint: true });
    if (String(stat.dev) !== entry.dev || String(stat.ino) !== entry.ino) continue;
    try { await rmdir(directory.specDir); await syncDirectory(directory.specsDir); }
    catch (error) { if (!["ENOENT", "ENOTEMPTY", "EEXIST"].includes(error?.code)) throw error; }
  }
}

// mkdir and recording its inode cannot be one filesystem operation. If the
// process stopped in that gap, the directory may belong to another writer.
// Retain the journal and give the owner the exact path to reconcile.
async function requireKnownSpecificationDirectoryOwnership(root, journal) {
  const spec = journal.expectedMissingSpec;
  if (spec === undefined) return;
  if (!isValidSpecSlug(spec) || !journal.changes.some((change) => change.spec === spec && change.beforeMissing === true) ||
      journal.changes.some((change) => change.spec === spec && change.beforeMissing !== true)) {
    throw recoveryRequired("transaction specification precondition is invalid");
  }
  const directory = await inspectSpecificationDirectory(root, spec, null, true);
  if (!directory.ok) throw recoveryRequired(directory.message);
  if (journal.createdDirectories !== undefined && !Array.isArray(journal.createdDirectories)) throw recoveryRequired("transaction directory ownership record is invalid");
  if (journal.directoryCreateStarted === true && !directory.missing && !(journal.createdDirectories ?? []).some((entry) => entry.spec === spec)) {
    const error = recoveryRequired(`Ownership of ${directory.specDir} is unknown. Inspect and preserve or move its contents; remove the directory only when safe, then retry the exact request.`);
    error.path = directory.specDir;
    throw error;
  }
}

export async function recoverInterruptedTransactions(root, lockPath, lockMetadata) {
  const stagingParent = path.join(root, ".specs", STAGING_DIRECTORY);
  const stagingStat = await lstatOrNull(stagingParent);
  if (stagingStat && (stagingStat.isSymbolicLink() || !stagingStat.isDirectory())) throw Object.assign(new Error("transaction staging parent is not a regular directory"), { code: "RECOVERY_REQUIRED" });
  if (stagingStat) {
    const entries = await readdir(stagingParent, { withFileTypes: true });
    for (const entry of entries) {
      if (entry.name === RECEIPTS_DIRECTORY) {
        // Receipts are retained alongside transaction journals and are not a
        // transaction to roll back. Validate the reserved entry before skipping.
        const receiptStat = await lstat(path.join(stagingParent, entry.name));
        if (receiptStat.isSymbolicLink() || !receiptStat.isDirectory()) throw recoveryRequired("migration receipt directory is unsafe");
        continue;
      }
      if (entry.isSymbolicLink() || !entry.isDirectory()) throw Object.assign(new Error("transaction staging contains an unsafe entry"), { code: "RECOVERY_REQUIRED" });
      const stageRoot = path.join(stagingParent, entry.name);
      const journalPath = path.join(stageRoot, "transaction.json");
      let journal;
      try {
        journal = JSON.parse(await readFile(journalPath, "utf8"));
      } catch (error) {
        throw Object.assign(new Error(`transaction journal is unreadable: ${error.message}`), { code: "RECOVERY_REQUIRED" });
      }
      const completedMigration = journal?.phase === "committed" && journal?.durableReceipt;
      if (journal?.schema !== "omp-spec-kit-authoring-transaction@1" ||
          (lockMetadata && journal.requestId !== lockMetadata.requestId && !completedMigration) ||
          !requestIdWithinBounds(journal.requestId) || entry.name !== stagingName(journal.requestId) || !Array.isArray(journal.changes)) {
        throw Object.assign(new Error("transaction journal identity is invalid"), { code: "RECOVERY_REQUIRED" });
      }
      if (journal.durableReceipt && (!validMigrationReceipt(journal.durableReceipt, journal.requestId) ||
          canonicalJson(journal.durableReceipt.changes) !== canonicalJson(journal.changes))) {
        throw recoveryRequired("migration journal and receipt do not describe the same operation");
      }
      if (journal.phase === "committed" && journal.durableReceipt) {
        if (!(await committedGenerationValid(root, journal))) throw recoveryRequired("committed migration generation cannot be proved");
        await persistMigrationReceipt(root, stageRoot, journal.durableReceipt);
      } else if (journal.phase !== "committed" || !(await committedGenerationValid(root, journal))) {
        await requireKnownSpecificationDirectoryOwnership(root, journal);
        await rollbackInterruptedGeneration(root, stageRoot, journal);
        await removeCreatedSpecificationDirectories(root, journal);
      }
      await clearVerifiedStage(stageRoot, journal);
    }
    await rmdir(stagingParent).catch(() => {});
  }
  if (lockPath) {
    await rm(lockPath, { force: true });
  }
  return true;
}

async function acquireLock(root, requestId) {
  const lockPath = path.join(root, ".specs", LOCK_FILE);
  let handle;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      handle = await open(lockPath, "wx");
      break;
    } catch (error) {
      if (error?.code !== "EEXIST") throw error;
      if (attempt > 0) {
        const conflict = new Error("another specification transaction owns the write lock");
        conflict.code = "CONFLICT";
        throw conflict;
      }
      let metadata;
      try {
        metadata = JSON.parse(await readFile(lockPath, "utf8"));
      } catch {
        metadata = null;
      }
      if (!metadata || processAlive(metadata.pid)) {
        const conflict = new Error("another specification transaction owns the write lock");
        conflict.code = "CONFLICT";
        throw conflict;
      }
      // Only one restarted process may examine and recover a stale generation.
      // A stranded recovery lease is deliberately fail-closed; it is not proof
      // that another process finished restoring the files.
      const recoveryLockPath = `${lockPath}.recovery`;
      let recoveryLease;
      try { recoveryLease = await open(recoveryLockPath, "wx"); }
      catch (cause) {
        if (cause?.code === "EEXIST") throw recoveryRequired("another recovery owns the specification recovery lease");
        throw cause;
      }
      try {
        let current;
        try { current = JSON.parse(await readFile(lockPath, "utf8")); }
        catch (cause) { if (cause?.code === "ENOENT") continue; throw recoveryRequired("stale write lock identity is unreadable"); }
        if (!current || processAlive(current.pid)) throw Object.assign(new Error("another specification transaction owns the write lock"), { code: "CONFLICT" });
        await recoverInterruptedTransactions(root, lockPath, current);
      } finally {
        await recoveryLease.close();
        await rm(recoveryLockPath, { force: true });
      }
    }
  }
  if (!handle) {
    const conflict = new Error("another specification transaction owns the write lock");
    conflict.code = "CONFLICT";
    throw conflict;
  }
  const metadata = { schema: "omp-spec-kit-write-lock@1", pid: process.pid, requestId, startedAt: new Date().toISOString() };
  try {
    await handle.writeFile(`${JSON.stringify(metadata)}\n`, "utf8");
  } catch (error) {
    await handle.close();
    await rm(lockPath, { force: true });
    throw error;
  }
  try {
    await handle.sync();
  } catch (error) {
    if (!["EINVAL", "ENOTSUP", "EPERM"].includes(error?.code)) {
      await handle.close();
      await rm(lockPath, { force: true });
      throw error;
    }
  }
  try {
    // Recover a committed journal left by an interrupted cleanup even when a
    // prior process released its lock after reporting an infrastructure error.
    await recoverInterruptedTransactions(root, null, null);
  } catch (error) {
    await handle.close();
    await rm(lockPath, { force: true });
    throw error;
  }
  return async () => {
    await handle.close();
    await rm(lockPath, { force: true });
  };
}

function stagingName(requestId) {
  const safe = sha256(String(requestId)).slice(0, 32);
  return safe || "transaction";
}

export async function withWriteLock(root, requestId, operation) {
  const release = await acquireLock(root, requestId);
  try {
    return await operation();
  } finally {
    await release();
  }
}

function injectFault(options, point) {
  if (typeof options?.faultInjector === "function") options.faultInjector(point);
  if (options?.faultAt === point) {
    const error = new Error(`deterministic transaction fault at ${point}`);
    error.code = "INTERNAL_ERROR";
    throw error;
  }
}

export function migrationReceiptChanges(changes) {
  return changes.map((change) => ({
    spec: change.spec,
    document: change.document,
    beforeSha256: change.beforeBytes === undefined ? null : sha256(change.beforeBytes),
    beforeMissing: change.beforeMissing === true,
    afterSha256: sha256(change.afterBytes),
    deleteAfter: change.deleteAfter === true,
    migrationLegacy: change.migrationLegacy === true,
    destination: change.destination ?? null,
    destinationSha256: change.destination ? sha256(change.beforeBytes) : null,
    ...(change.binding === true ? { binding: true } : {}),
  }));
}

/** Commit a complete set of changed document bytes with rollback on failure. */
export async function commitDocuments(root, requestId, changes, options = {}) {
  if (!Array.isArray(changes) || changes.length === 0) throw Object.assign(new Error("transaction needs at least one document"), { code: "INVALID_REQUEST" });
  const expectedMissingSpec = options.expectedMissingSpec ?? null;
  if (expectedMissingSpec !== null && (!isValidSpecSlug(expectedMissingSpec) ||
      !changes.some((change) => change.spec === expectedMissingSpec) ||
      changes.some((change) => change.spec === expectedMissingSpec && change.beforeMissing !== true))) {
    throw Object.assign(new Error("invalid new specification precondition"), { code: "INVALID_REQUEST" });
  }
  const linkFile = options.linkFile ?? link;
  if (typeof linkFile !== "function") throw Object.assign(new Error("transaction link operation is unavailable"), { code: "UNAVAILABLE" });
  changes = await Promise.all(changes.map(async (change) => {
    if (!change.destination) return change;
    await archiveDestinationPath(root, change);
    const checked = await inspectChangeTarget(root, change, { allowMissing: false });
    if (!checked.ok) throw Object.assign(new Error(checked.message), { code: checked.code });
    const beforeBytes = await readFile(checked.absolute);
    if (typeof change.preview?.beforeSha256 === "string" && sha256(beforeBytes) !== change.preview.beforeSha256) {
      throw Object.assign(new Error("archive preimage changed before transaction"), { code: "CONFLICT" });
    }
    return { ...change, beforeBytes };
  }));
  for (const change of changes) {
    if (change.migrationLegacy === true && (!change.deleteAfter || !isLegacySpecificationDocument(change.document, change.spec))) {
      throw Object.assign(new Error("legacy documents may only be deleted by migration"), { code: "PATH_FORBIDDEN" });
    }
  }
  const modes = [];
  for (const change of changes) {
    const checked = await inspectChangeTarget(root, change, { allowMissing: true });
    if (!checked.ok) throw Object.assign(new Error(checked.message), { code: checked.code });
    const stat = checked.missing ? null : await lstat(checked.absolute);
    modes.push(stat ? stat.mode & 0o777 : null);
  }
  const stagingParent = path.join(root, ".specs", STAGING_DIRECTORY);
  const stageRoot = path.join(stagingParent, stagingName(requestId));
  const journalPath = path.join(stageRoot, "transaction.json");
  const backups = [];
  const installed = [];
  const stagedFiles = [];
  const journal = {
    schema: "omp-spec-kit-authoring-transaction@1",
    requestId,
    phase: "prepared",
    changes: migrationReceiptChanges(changes),
    modes,
    installed: [],
    ...(expectedMissingSpec !== null ? { expectedMissingSpec } : {}),
    ...(options.durableMigrationReceipt ? { durableReceipt: options.durableMigrationReceipt } : {}),
  };
  if (journal.durableReceipt && (!validMigrationReceipt(journal.durableReceipt, requestId) ||
      canonicalJson(journal.durableReceipt.changes) !== canonicalJson(journal.changes))) {
    throw recoveryRequired("migration receipt and transaction differ");
  }

  try {
    const rootCheck = await inspectChangeTarget(root, changes[0], { allowMissing: true });
    if (!rootCheck.ok) throw Object.assign(new Error(rootCheck.message), { code: rootCheck.code });
    let stagingStat = await tryStat(stagingParent);
    if (stagingStat && (stagingStat.isSymbolicLink() || !stagingStat.isDirectory())) throw Object.assign(new Error("transaction staging parent must be a regular directory"), { code: "PATH_FORBIDDEN" });
    let stageStat = await tryStat(stageRoot);
    if (stageStat) throw Object.assign(new Error("transaction staging directory already exists"), { code: "CONFLICT" });
    await mkdir(stageRoot, { recursive: true });
    await writeJournal(journalPath, journal, options);

    // Phase 1: Staging files
    for (const [index, change] of changes.entries()) {
      if (change.destination) {
        const checked = await inspectChangeTarget(root, change, { allowMissing: true });
        if (!checked.ok || checked.missing) throw Object.assign(new Error(checked.message ?? "document not found"), { code: checked.code ?? "DOC_NOT_FOUND" });
        const sourceBytes = await readFile(checked.absolute);
        if (sha256(sourceBytes) !== sha256(change.beforeBytes)) throw Object.assign(new Error("archive source changed while staging"), { code: "CONFLICT" });
        const stageDestDir = path.join(stageRoot, "dest", path.dirname(change.destination));
        await mkdir(stageDestDir, { recursive: true });
        const stageDestPath = path.join(stageDestDir, path.basename(change.destination));
        await writeFile(stageDestPath, sourceBytes);
        if (modes[index] !== null) await chmod(stageDestPath, modes[index]);
        await syncFile(stageDestPath);
        stagedFiles.push(stageDestPath);
        continue;
      }
      const checked = await inspectChangeTarget(root, change, { allowMissing: true });
      if (!checked.ok) throw Object.assign(new Error(checked.message), { code: checked.code });
      const stageSpecDir = path.join(stageRoot, change.spec);
      await mkdir(stageSpecDir, { recursive: true });
      const stagePath = path.join(stageSpecDir, change.document);
      await writeFile(stagePath, change.afterBytes);
      if (modes[index] !== null) await chmod(stagePath, modes[index]);
      await syncFile(stagePath);
      stagedFiles.push(stagePath);
      await syncDirectory(stageSpecDir);
    }
    // Prove hard links are supported on the staging filesystem before moving
    // any original. No unsafe copy/rename fallback is used on EPERM/EXDEV.
    const probe = path.join(stageRoot, ".link-probe");
    try {
      const device = (await lstat(stageRoot)).dev;
      for (const change of changes) {
        const directory = await inspectSpecificationDirectory(root, change.spec, change.document, true);
        if (!directory.ok) throw Object.assign(new Error(directory.message), { code: directory.code });
        // A new specification has no directory yet. Its canonical parent is
        // the filesystem on which the exclusively created directory will live.
        const existingParent = directory.missing ? directory.specsDir : directory.specDir;
        if ((await lstat(existingParent)).dev !== device) throw Object.assign(new Error("source and journal are on different filesystems"), { code: "EXDEV" });
        if (change.destination) {
          let parent = path.dirname(await archiveDestinationPath(root, change));
          while (!await lstatOrNull(parent)) {
            const next = path.dirname(parent);
            if (next === parent) throw Object.assign(new Error("archive filesystem is unavailable"), { code: "EXDEV" });
            parent = next;
          }
          if ((await lstat(parent)).dev !== device) throw Object.assign(new Error("archive and journal are on different filesystems"), { code: "EXDEV" });
        }
      }
      await linkFile(stagedFiles[0], probe);
      await rm(probe);
    }
    catch (cause) {
      throw Object.assign(new Error("This filesystem cannot create exclusive transaction links; use a supported filesystem and retry"),
        { code: "UNAVAILABLE", retryable: true, cause });
    }
    await syncDirectory(stageRoot);
    journal.phase = "ready";
    await writeJournal(journalPath, journal, options);
    injectFault(options, "after-staging");

    // Phase 2: Installing/Swapping
    injectFault(options, "before-swap");
    if (expectedMissingSpec !== null) {
      const directory = await inspectSpecificationDirectory(root, expectedMissingSpec, null, true);
      if (!directory.ok) throw Object.assign(new Error(directory.message), { code: directory.code });
      if (!directory.missing) throw Object.assign(new Error("specification appeared during transaction"), { code: "CONFLICT" });
      journal.directoryCreateStarted = true;
      await writeJournal(journalPath, journal, options);
      try { await mkdir(directory.specDir); }
      catch (cause) {
        if (cause?.code === "EEXIST") {
          journal.directoryCreateStarted = false;
          await writeJournal(journalPath, journal, options);
          throw Object.assign(new Error("specification appeared during transaction"), { code: "CONFLICT", cause });
        }
        throw cause;
      }
      injectFault(options, "after-spec-mkdir-before-journal");
      const stat = await lstat(directory.specDir, { bigint: true });
      const stageStat = await lstat(stageRoot, { bigint: true });
      if (stat.isSymbolicLink() || !stat.isDirectory()) throw Object.assign(new Error("new specification directory changed while being created"), { code: "PATH_FORBIDDEN" });
      if (stat.dev !== stageStat.dev) throw Object.assign(new Error("source and journal are on different filesystems"), { code: "EXDEV" });
      if (stat.ino === 0n) throw recoveryRequired("the new specification directory cannot be identified safely");
      journal.createdDirectories = [{ spec: expectedMissingSpec, dev: String(stat.dev), ino: String(stat.ino) }];
      await syncDirectory(directory.specsDir);
      await writeJournal(journalPath, journal, options);
      injectFault(options, "after-spec-directory-created");
    }
    for (const change of changes) {
      if (change.destination) {
        const checked = await inspectChangeTarget(root, change, { allowMissing: true });
        if (!checked.ok) throw Object.assign(new Error(checked.message), { code: checked.code });
        const sourcePath = checked.absolute;
        const destPath = await archiveDestinationPath(root, change, true);
        const backup = path.join(stageRoot, ".backup", change.spec, change.document);
        await safeTransactionParent(stageRoot, backup, true);
        await rename(sourcePath, backup);
        const moved = await lstat(backup);
        if (moved.isSymbolicLink() || !moved.isFile()) throw recoveryRequired("archive source changed while moving it");
        await syncFile(backup);
        const originalBytes = await readFile(backup);
        backups.push({ target: sourcePath, backup, spec: change.spec, document: change.document, beforeSha256: sha256(originalBytes) });
        if (sha256(originalBytes) !== sha256(change.beforeBytes)) throw Object.assign(new Error("archive preimage changed during transaction"), { code: "CONFLICT" });
        injectFault(options, "during-swap");

        const stageDestPath = path.join(stageRoot, "dest", path.dirname(change.destination), path.basename(change.destination));
        await linkFile(stageDestPath, destPath);
        await syncFile(destPath);
        await syncDirectory(path.dirname(destPath));
        installed.push({ target: destPath, staged: stageDestPath, isArchiveDest: true, spec: change.spec, document: change.document, afterSha256: sha256(change.beforeBytes) });
        injectFault(options, "after-install");
        continue;
      }

      const checked = await inspectChangeTarget(root, change, { allowMissing: true });
      if (!checked.ok) throw Object.assign(new Error(checked.message), { code: checked.code });
      const target = checked.absolute;
      const stagePath = path.join(stageRoot, change.spec, change.document);
      const existing = await tryStat(target);
      const backup = path.join(stageRoot, ".backup", change.spec, change.document);
      if (existing?.isSymbolicLink() || (existing && !existing.isFile())) throw Object.assign(new Error("target document must be a regular file"), { code: "PATH_FORBIDDEN" });
      if ((existing?.isFile() && change.beforeMissing === true) || (!existing && change.beforeMissing !== true)) {
        throw Object.assign(new Error("document existence changed during transaction"), { code: "CONFLICT" });
      }
      if (existing?.isFile()) {
        await safeTransactionParent(stageRoot, backup, true);
        await rename(target, backup);
        await syncDirectory(path.dirname(target));
        const moved = await lstat(backup);
        if (moved.isSymbolicLink() || !moved.isFile()) throw recoveryRequired("document changed while moving its preimage");
        await syncFile(backup);
        const originalBytes = await readFile(backup);
        backups.push({ target, backup, spec: change.spec, document: change.document, beforeSha256: sha256(originalBytes) });
        if (!Buffer.isBuffer(change.beforeBytes) || sha256(originalBytes) !== sha256(change.beforeBytes)) {
          throw Object.assign(new Error("document preimage changed during transaction"), { code: "CONFLICT" });
        }
        injectFault(options, "during-swap");
      }
      await mkdir(path.dirname(target), { recursive: true });
      if (change.deleteAfter) {
        // Document deleted: backup already holds the prior file
      } else {
        try { await linkFile(stagePath, target); }
        catch (cause) {
          if (cause?.code === "EEXIST") throw Object.assign(new Error("A target document appeared during installation; reread the specification and prepare a new preview"), { code: "CONFLICT", cause });
          throw cause;
        }
        await syncFile(target);
        await syncDirectory(path.dirname(target));
      }
      installed.push({ target, staged: stagePath, spec: change.spec, document: change.document, afterSha256: change.deleteAfter ? null : sha256(change.afterBytes) });
      journal.installed.push({ spec: change.spec, document: change.document, deleteAfter: change.deleteAfter === true });
      journal.phase = "installing";
      await writeJournal(journalPath, journal, options);
      injectFault(options, "after-install");
    }

    // Phase 3: Post-installation verification before commit
    injectFault(options, "before-commit");
    for (const change of changes) {
      if (change.destination) {
        const destPath = await archiveDestinationPath(root, change);
        const destStat = await lstatOrNull(destPath);
        if (!destStat || !destStat.isFile()) {
          throw Object.assign(new Error(`destination verification failed for ${change.destination}`), { code: "WRITE_FAILED" });
        }
        continue;
      }
      const checked = await inspectChangeTarget(root, change, { allowMissing: true });
      if (!checked.ok) throw Object.assign(new Error(checked.message), { code: checked.code });
      if (change.deleteAfter) {
        if (!checked.missing) throw Object.assign(new Error("deleted document remained after installation"), { code: "WRITE_FAILED" });
      } else {
        if (checked.missing) throw Object.assign(new Error("installed document missing"), { code: "WRITE_FAILED" });
        const bytes = await readFile(checked.absolute);
        if (sha256(bytes) !== sha256(change.afterBytes)) throw Object.assign(new Error("installed document hash mismatch"), { code: "WRITE_FAILED" });
      }
    }

    // Commit
    journal.phase = "committed";
    await writeJournal(journalPath, journal, options);
    await syncDirectory(path.dirname(stageRoot));
    if (journal.durableReceipt) {
      injectFault(options, "after-commit-before-receipt");
      await persistMigrationReceipt(root, stageRoot, journal.durableReceipt);
    }

    // If archiving, remove empty source spec directory
    for (const change of changes) {
      if (change.destination) {
        const specDir = path.join(root, ".specs", change.spec);
        // Files inserted while the archive was prepared are not part of the
        // approved transaction. Remove only an empty directory; preserve all
        // unrelated content, including ignored files and nested directories.
        await rmdir(specDir).catch((error) => {
          if (!["ENOENT", "ENOTEMPTY", "EEXIST"].includes(error?.code)) throw error;
        });
        break;
      }
    }

    injectFault(options, "during-cleanup");
    await clearVerifiedStage(stageRoot, journal);
    await rmdir(stagingParent).catch(() => {});
    return { ok: true };
  } catch (error) {
    // A committed migration may already have published its durable receipt.
    // Never roll it back after that point: retain the journal for recovery.
    if (journal.durableReceipt && journal.phase === "committed") {
      const failure = recoveryRequired("migration commit requires journal recovery");
      failure.cause = error;
      throw failure;
    }
    let rollbackError;
    try {
      injectFault(options, "during-rollback");
      for (const inst of installed) {
        const current = await lstatOrNull(inst.target);
        if (!current) continue;
        if (current.isSymbolicLink() || !current.isFile() || !inst.afterSha256 || sha256(await readFile(inst.target)) !== inst.afterSha256) {
          throw recoveryRequired("rollback found an external change");
        }
        await safeTransactionParent(stageRoot, inst.staged);
        const staged = await lstatOrNull(inst.staged);
        if (!staged?.isFile() || staged.isSymbolicLink() || staged.dev !== current.dev || staged.ino !== current.ino) {
          throw recoveryRequired("rollback cannot prove who created the target");
        }
        const held = path.join(stageRoot, ".rollback", inst.spec, inst.document);
        await safeTransactionParent(stageRoot, held);
        if (await lstatOrNull(held)) throw recoveryRequired("rollback holding path already exists");
        await safeTransactionParent(stageRoot, held, true);
        await rename(inst.target, held);
        const moved = await lstat(held);
        if (moved.isSymbolicLink() || !moved.isFile() || sha256(await readFile(held)) !== inst.afterSha256) throw recoveryRequired("rollback target changed while moving it");
      }
      for (const backup of backups) {
        await safeTransactionParent(stageRoot, backup.backup);
        await mkdir(path.dirname(backup.target), { recursive: true });
        try { await link(backup.backup, backup.target); }
        catch (error) { if (error?.code === "EEXIST") throw recoveryRequired("rollback target appeared while restoring"); throw error; }
        await syncFile(backup.target);
        await syncDirectory(path.dirname(backup.target));
        // Verify restored bytes match beforeSha256
        const restoredBytes = await readFile(backup.target);
        if (sha256(restoredBytes) !== backup.beforeSha256) {
          throw new Error(`restored file hash mismatch on rollback: ${backup.target}`);
        }
      }
      await requireKnownSpecificationDirectoryOwnership(root, journal);
      await removeCreatedSpecificationDirectories(root, journal);
      await clearVerifiedStage(stageRoot, journal);
      await rmdir(stagingParent).catch(() => {});
    } catch (restoreError) {
      rollbackError = restoreError;
    }

    if (rollbackError) {
      try {
        journal.phase = "rollback_failed";
        journal.rollbackError = rollbackError.message;
        await writeJournal(journalPath, journal, options);
      } catch {}
      const failure = new Error("transaction rollback could not prove a complete old generation: " + rollbackError.message);
      failure.code = "ROLLBACK_FAILED";
      failure.retryable = true;
      failure.cause = rollbackError;
      throw failure;
    }
    throw error;
  }
}

async function isLockedByOther(lockPath) {
  const stat = await tryStat(lockPath);
  if (!stat) return false;
  try {
    const text = await readFile(lockPath, "utf8");
    const meta = JSON.parse(text);
    if (meta?.pid === process.pid) return false;
    return processAlive(meta?.pid);
  } catch {
    return true;
  }
}

/** Consistent reader of repository specifications. */
export async function readConsistentRepositorySpecs({ root, maxRetries = 5 } = {}) {
  const stagingParent = path.join(root, ".specs", STAGING_DIRECTORY);
  const stagingStat = await tryStat(stagingParent);
  if (stagingStat?.isDirectory()) {
    try {
      const entries = await readdir(stagingParent, { withFileTypes: true });
      for (const entry of entries) {
        if (!entry.isDirectory()) continue;
        const journalPath = path.join(stagingParent, entry.name, "transaction.json");
        const journalStat = await tryStat(journalPath);
        if (journalStat?.isFile()) {
          try {
            const journal = JSON.parse(await readFile(journalPath, "utf8"));
            if (journal?.phase && journal.phase !== "committed") {
              let err = recoveryRequired("transaction recovery is required before reading specification corpus");
              if (journal.schema === "omp-spec-kit-authoring-transaction@1" && requestIdWithinBounds(journal.requestId) &&
                  entry.name === stagingName(journal.requestId) && Array.isArray(journal.changes) && isValidSpecSlug(journal.expectedMissingSpec)) {
                try { await requireKnownSpecificationDirectoryOwnership(root, journal); }
                catch (problem) { if (problem?.code === "RECOVERY_REQUIRED" && typeof problem.path === "string") err = problem; }
                err.recoverySpec = journal.expectedMissingSpec;
                err.recoveryRequestId = journal.requestId;
              }
              err.retryable = true;
              return { error: err };
            }
          } catch {}
        }
      }
    } catch {}
  }

  const lockPath = path.join(root, ".specs", LOCK_FILE);
  let attempts = 0;
  while (attempts < maxRetries) {
    attempts++;
    if (await isLockedByOther(lockPath)) {
      await new Promise((resolve) => setTimeout(resolve, 10));
      continue;
    }
    const snapA = await readRepositorySpecs({ root });
    if (snapA.error) return snapA;

    if (await isLockedByOther(lockPath)) {
      await new Promise((resolve) => setTimeout(resolve, 10));
      continue;
    }
    const snapB = await readRepositorySpecs({ root });
    if (snapB.error) return snapB;

    if (await isLockedByOther(lockPath)) {
      await new Promise((resolve) => setTimeout(resolve, 10));
      continue;
    }
    const filesA = [...snapA.files].sort((l, r) => l.path.localeCompare(r.path));
    const filesB = [...snapB.files].sort((l, r) => l.path.localeCompare(r.path));
    if (filesA.length === filesB.length) {
      let identical = true;
      for (let i = 0; i < filesA.length; i++) {
        if (filesA[i].path !== filesB[i].path || sha256(filesA[i].bytes) !== sha256(filesB[i].bytes)) {
          identical = false;
          break;
        }
      }
      if (identical) {
        return snapB;
      }
    }
    await new Promise((resolve) => setTimeout(resolve, 10));
  }

  const conflict = new Error("specification corpus changed concurrently during read; please retry");
  conflict.code = "CONCURRENT_READ";
  conflict.retryable = true;
  return { error: conflict };
}

export function changedDocumentHash(document, beforeBytes, afterBytes) {
  return {
    document,
    beforeSha256: sha256(beforeBytes),
    afterSha256: sha256(afterBytes),
    beforeBytes,
    afterBytes,
  };
}

export function requestIdWithinBounds(requestId) {
  return typeof requestId === "string" && requestId.length > 0 && Buffer.byteLength(requestId, "utf8") <= MAX_REQUEST_ID_BYTES;
}

export function relativeDocument(root, spec, document) {
  const resolved = documentAbsolute(root, spec, document);
  return resolved.ok ? normalized(resolved.relative) : null;
}
