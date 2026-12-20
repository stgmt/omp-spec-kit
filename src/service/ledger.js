import { lstat, mkdir, open, readFile, readdir, rename, stat, unlink, writeFile } from "node:fs/promises";
import { mkdirSync, renameSync, writeFileSync } from "node:fs";
import { createHash, randomBytes } from "node:crypto";
import path from "node:path";
import { canonicalJson } from "../authoring/transactions.js";
import { authorityScopeParts } from "./authority-scope.js";

/**
 * Service-owned store (DESIGN "Authority split"): fields git cannot express
 * live here — claims, publish ledger, access events, registry principals and
 * their hashed bearer tokens. Authentication is local; no external identity
 * provider is contacted.
 * Driver:
 * `node:sqlite` when the runtime provides it, documented JSONL fallback
 * otherwise. Both drivers implement the same interface.
 */

const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS claims (
  spec_key TEXT PRIMARY KEY,
  holder TEXT,
  expires_at_ms INTEGER,
  created_at TEXT
);
CREATE TABLE IF NOT EXISTS ledger (
  spec_key TEXT,
  version TEXT,
  digest TEXT,
  commit_sha TEXT,
  published_at TEXT,
  PRIMARY KEY (spec_key, version)
);
CREATE TABLE IF NOT EXISTS publication_reservations (
  spec_key TEXT NOT NULL,
  version TEXT NOT NULL,
  token TEXT NOT NULL,
  request_hash TEXT NOT NULL,
  commit_sha TEXT NOT NULL,
  tag_object TEXT NOT NULL,
  digest TEXT NOT NULL,
  expected_head TEXT NOT NULL,
  repo_url TEXT NOT NULL,
  repo_branch TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (spec_key, version)
);
CREATE TRIGGER IF NOT EXISTS ledger_reservation_insert_guard
BEFORE INSERT ON ledger
WHEN EXISTS (SELECT 1 FROM publication_reservations WHERE spec_key = NEW.spec_key AND version = NEW.version)
BEGIN
  SELECT RAISE(ABORT, 'PUBLICATION_RESERVED');
END;
CREATE TRIGGER IF NOT EXISTS ledger_reservation_update_guard
BEFORE UPDATE ON ledger
WHEN EXISTS (SELECT 1 FROM publication_reservations WHERE (spec_key = NEW.spec_key AND version = NEW.version) OR (spec_key = OLD.spec_key AND version = OLD.version))
BEGIN
  SELECT RAISE(ABORT, 'PUBLICATION_RESERVED');
END;
CREATE TABLE IF NOT EXISTS access_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ts TEXT,
  login TEXT,
  role TEXT,
  project TEXT,
  op TEXT,
  spec TEXT,
  request_id TEXT,
  result TEXT
);
CREATE TABLE IF NOT EXISTS semantic_review_receipts (
  project TEXT NOT NULL,
  repository TEXT NOT NULL,
  spec TEXT NOT NULL,
  topic TEXT NOT NULL,
  section_sha256 TEXT NOT NULL,
  commit_sha TEXT NOT NULL,
  reviewer TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (project, repository, spec, topic)
);
CREATE TABLE IF NOT EXISTS scoped_authority_records (
  kind TEXT NOT NULL,
  project TEXT NOT NULL,
  repository TEXT NOT NULL,
  spec TEXT NOT NULL,
  topic TEXT NOT NULL,
  record_key TEXT NOT NULL,
  value_json TEXT NOT NULL,
  value_sha256 TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (kind, project, repository, spec, topic, record_key)
);
CREATE TABLE IF NOT EXISTS preserved_migration_receipts (
  project TEXT NOT NULL,
  repository TEXT NOT NULL,
  spec TEXT NOT NULL,
  topic TEXT NOT NULL,
  request_hash TEXT NOT NULL,
  source_snapshot TEXT NOT NULL,
  mapping_hash TEXT NOT NULL,
  base_commit TEXT NOT NULL,
  target_commit TEXT NOT NULL,
  target_tree TEXT NOT NULL,
  guide_set_hash TEXT NOT NULL,
  principal TEXT NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('pending', 'confirmed')),
  created_at TEXT NOT NULL,
  confirmed_at TEXT,
  PRIMARY KEY (project, repository, spec, topic, request_hash)
);
CREATE TABLE IF NOT EXISTS repo_bindings (
  project TEXT PRIMARY KEY,
  repo_url TEXT NOT NULL,
  branch TEXT NOT NULL,
  status TEXT NOT NULL,
  bound_by TEXT,
  bound_at TEXT,
  migrated_from TEXT,
  migrated_from_branch TEXT,
  last_error TEXT,
  updated_at TEXT
);
CREATE TABLE IF NOT EXISTS repo_credentials (
  project TEXT PRIMARY KEY,
  repo_url TEXT NOT NULL,
  token_enc TEXT NOT NULL,
  username TEXT,
  created_at TEXT
);
CREATE TABLE IF NOT EXISTS project_registrations (
  project TEXT PRIMARY KEY,
  repo_url TEXT NOT NULL,
  branch TEXT NOT NULL,
  status TEXT NOT NULL,
  registered_by TEXT,
  registered_at TEXT,
  updated_at TEXT,
  phase TEXT,
  message TEXT,
  started_at TEXT,
  phase_started_at TEXT,
  finished_at TEXT
);
CREATE TABLE IF NOT EXISTS access_tokens (
  id TEXT PRIMARY KEY,
  login TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  issued_at TEXT NOT NULL,
  expires_at TEXT,
  revoked_at TEXT,
  created_by TEXT
);
CREATE TABLE IF NOT EXISTS access_principals (
  login TEXT PRIMARY KEY,
  role TEXT NOT NULL,
  projects TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  revoked_at TEXT
);
`;

/**
 * Columns added after first release: CREATE TABLE IF NOT EXISTS never alters
 * an existing table, so the ledger gains its repo dimensions via ALTER when
 * they are missing (repo_url/branch tell versioned reads which clone owns a
 * recorded commit after a project migrated repos).
 */
function migrateLedger(db) {
  const columns = new Set(db.prepare("PRAGMA table_info(ledger)").all().map((row) => row.name));
  if (!columns.has("repo_url")) db.exec("ALTER TABLE ledger ADD COLUMN repo_url TEXT");
  if (!columns.has("repo_branch")) db.exec("ALTER TABLE ledger ADD COLUMN repo_branch TEXT");
  const reservationColumns = new Set(db.prepare("PRAGMA table_info(publication_reservations)").all().map((row) => row.name));
  if (!reservationColumns.has("tag_object")) db.exec("ALTER TABLE publication_reservations ADD COLUMN tag_object TEXT");
  const preservationColumns = new Set(db.prepare("PRAGMA table_info(preserved_migration_receipts)").all().map((row) => row.name));
  // A pre-release receipt without an authenticated principal is not trusted;
  // the added nullable column keeps the database readable while validation
  // below rejects those rows instead of manufacturing an identity for them.
  if (!preservationColumns.has("principal")) db.exec("ALTER TABLE preserved_migration_receipts ADD COLUMN principal TEXT");
  const bindingColumns = new Set(db.prepare("PRAGMA table_info(repo_bindings)").all().map((row) => row.name));
  if (!bindingColumns.has("migrated_from_branch")) db.exec("ALTER TABLE repo_bindings ADD COLUMN migrated_from_branch TEXT");
  const credentialColumns = new Set(db.prepare("PRAGMA table_info(repo_credentials)").all().map((row) => row.name));
  if (!credentialColumns.has("repo_url")) db.exec("ALTER TABLE repo_credentials ADD COLUMN repo_url TEXT");
  // Registrations gained their progress columns after the first deploy of the
  // table: a registration that outlives a client timeout has to say what it is
  // doing, so the row carries phase and timing.
  const registrationColumns = new Set(db.prepare("PRAGMA table_info(project_registrations)").all().map((row) => row.name));
  for (const column of ["phase", "message", "started_at", "phase_started_at", "finished_at"]) {
    if (!registrationColumns.has(column)) db.exec(`ALTER TABLE project_registrations ADD COLUMN ${column} TEXT`);
  }
  migrateAccessPrincipals(db);
  dropTokenSnapshotColumns(db);
}

/**
 * Older databases created before the principal table existed only carried
 * role/projects on each token. Seed one principal per login from its newest
 * token so an in-place upgrade keeps issued credentials usable.
 */
function migrateAccessPrincipals(db) {
  const tokenColumns = new Set(db.prepare("PRAGMA table_info(access_tokens)").all().map((row) => row.name));
  if (!tokenColumns.has("role") || !tokenColumns.has("projects")) return;
  const tokens = db.prepare(
    "SELECT login, role, projects, issued_at FROM access_tokens WHERE login NOT IN (SELECT login FROM access_principals) ORDER BY issued_at ASC",
  ).all();
  const byLogin = new Map();
  for (const token of tokens) {
    const current = byLogin.get(token.login);
    byLogin.set(token.login, {
      login: token.login,
      role: token.role,
      projects: token.projects,
      createdAt: current?.createdAt ?? token.issued_at,
      updatedAt: token.issued_at,
    });
  }
  const insert = db.prepare(
    "INSERT OR IGNORE INTO access_principals (login, role, projects, created_at, updated_at, revoked_at) VALUES (?, ?, ?, ?, ?, NULL)",
  );
  for (const principal of byLogin.values()) {
    insert.run(principal.login, principal.role, principal.projects, principal.createdAt, principal.updatedAt);
  }
}

/**
 * Token rows carry no role/projects snapshots: the principal is the single
 * source of grant truth and every request reads it live. Legacy databases
 * seeded their principals from those columns above, so the columns can now
 * be dropped; on a SQLite build without DROP COLUMN they simply stay unused
 * and SqliteStore writes empty values to satisfy their NOT NULL constraint.
 */
function dropTokenSnapshotColumns(db) {
  const columns = new Set(db.prepare("PRAGMA table_info(access_tokens)").all().map((row) => row.name));
  for (const column of ["role", "projects"]) {
    if (!columns.has(column)) continue;
    try {
      db.exec(`ALTER TABLE access_tokens DROP COLUMN ${column}`);
    } catch {
      // Surfaced to SqliteStore via PRAGMA detection; reads never select them.
    }
  }
}

function boundedLedgerField(value) {
  return typeof value === "string" && value.length > 0 && value.length <= 512 && !/[\x00-\x1f\x7f]/u.test(value);
}

function validateSemanticReceipt(entry) {
  if (!entry || !boundedLedgerField(entry.project) || !boundedLedgerField(entry.repository) || !boundedLedgerField(entry.spec) ||
      !(entry.topic === null || boundedLedgerField(entry.topic)) ||
      !/^[a-f0-9]{64}$/u.test(entry.sectionSha256 ?? "") ||
      !/^[a-f0-9]{40,64}$/u.test(entry.commit ?? "") || !/^[a-f0-9]{64}$/u.test(entry.reviewer ?? "")) {
    throw new Error("invalid semantic review receipt");
  }
}

// Internal authority records share one compare-and-set primitive. Callers
// validate the contents of their own record; this layer guarantees scoped,
// durable storage and never turns an unreadable or locked record into absence.
const SCOPED_AUTHORITY_KINDS = new Set(["bdd", "bdd-review", "bdd-transfer", "semantic", "semantic-transfer", "migration-review", "authority-runner", "branch-transfer", "write-intent"]);
const SCOPED_AUTHORITY_MAX_BYTES = 8 * 1024 * 1024;
const SCOPED_AUTHORITY_HASH = /^[a-f0-9]{64}$/u;
function requireScopedAuthority(kind, scope, key, expectedDigest = null) {
  if (!SCOPED_AUTHORITY_KINDS.has(kind) || !validatePreservationScope(scope) ||
      !SCOPED_AUTHORITY_HASH.test(key ?? "") ||
      !(expectedDigest === null || SCOPED_AUTHORITY_HASH.test(expectedDigest ?? ""))) {
    throw new TypeError("invalid scoped authority kind, scope, key or expected digest");
  }
}
function scopedAuthorityScope(scope) {
  return authorityScopeParts(scope);
}
function requireAuthorityGuards(guards, target) {
  if (!Array.isArray(guards) || guards.length > 16) throw new TypeError("invalid authority guards");
  const targetId = canonicalJson([target.kind, scopedAuthorityScope(target.scope), target.key]);
  const ids = new Set();
  for (const guard of guards) {
    requireScopedAuthority(guard.kind, guard.scope, guard.key, guard.expectedDigest);
    const id = canonicalJson([guard.kind, scopedAuthorityScope(guard.scope), guard.key]);
    if (id === targetId || ids.has(id)) throw new TypeError("duplicate authority guard");
    ids.add(id);
  }
}
function scopedAuthorityValue(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new TypeError("authority value must be an object");
  const text = canonicalJson(value);
  if (typeof text !== "string" || Buffer.byteLength(text, "utf8") > SCOPED_AUTHORITY_MAX_BYTES) {
    throw new TypeError("authority value exceeds the byte limit");
  }
  const parsed = JSON.parse(text);
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new TypeError("invalid authority value");
  return { value: parsed, text, digest: createHash("sha256").update(text).digest("hex") };
}
function checkedScopedAuthority(value, digest) {
  if (!SCOPED_AUTHORITY_HASH.test(digest ?? "")) throw new Error("invalid stored authority digest");
  const checked = scopedAuthorityValue(value);
  if (checked.digest !== digest) throw new Error("stored authority digest mismatch");
  return { status: "present", value: checked.value, digest };
}

const PRESERVATION_FIELDS = Object.freeze([
  "project", "repository", "spec", "topic", "requestHash", "sourceSnapshot", "mappingHash",
  "baseCommit", "targetCommit", "targetTree", "guideSetHash", "principal",
]);
const PRESERVATION_DIGEST = /^[a-f0-9]{64}$/u;
const PRESERVATION_OID = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/u;
function validatePreservationScope(scope) {
  return !!scope && boundedLedgerField(scope.project) && PRESERVATION_DIGEST.test(scope.repository ?? "") &&
    boundedLedgerField(scope.spec) && (scope.topic === null || boundedLedgerField(scope.topic));
}
function validatePreservationEntry(entry) {
  return validatePreservationScope(entry) &&
    ["requestHash", "sourceSnapshot", "mappingHash", "guideSetHash", "principal"].every((key) => PRESERVATION_DIGEST.test(entry[key] ?? "")) &&
    ["baseCommit", "targetCommit", "targetTree"].every((key) => PRESERVATION_OID.test(entry[key] ?? ""));
}
function requirePreservationScope(scope, requestHash = null) {
  if (!validatePreservationScope(scope) || (requestHash !== null && !PRESERVATION_DIGEST.test(requestHash ?? ""))) {
    throw new Error("invalid preservation receipt scope or request hash");
  }
}
function preservedEntry(entry) {
  if (!validatePreservationEntry(entry)) throw new Error("invalid preservation receipt");
  return Object.fromEntries(PRESERVATION_FIELDS.map((name) => [name, entry[name]]));
}
function samePreservationEntry(left, right) {
  return PRESERVATION_FIELDS.every((name) => left[name] === right[name]);
}
function validStoredPreservationReceipt(entry) {
  const allowed = new Set([...PRESERVATION_FIELDS, "state", "createdAt", "confirmedAt"]);
  return validatePreservationEntry(entry) && Object.keys(entry).every((name) => allowed.has(name)) &&
    typeof entry.createdAt === "string" && Number.isFinite(Date.parse(entry.createdAt)) &&
    ((entry.state === "pending" && entry.confirmedAt === null) ||
      (entry.state === "confirmed" && typeof entry.confirmedAt === "string" && Number.isFinite(Date.parse(entry.confirmedAt))));
}
function preservationConflict() {
  return { ok: false, code: "PRESERVATION_REQUEST_CONFLICT" };
}

class SqliteStore {
  constructor(db, file) {
    this.db = db;
    this.file = file;
    this.driver = "sqlite";
    this.tokenSnapshotColumns = new Set(db.prepare("PRAGMA table_info(access_tokens)").all().map((row) => row.name)).has("role");
  }

  static async open(file) {
    const { DatabaseSync } = await import("node:sqlite");
    const db = new DatabaseSync(file);
    try {
      db.exec("PRAGMA busy_timeout = 5000");
      db.exec(SCHEMA_SQL);
      migrateLedger(db);
      return new SqliteStore(db, file);
    } catch (error) {
      try { db.close(); } catch {}
      throw error;
    }
  }

  getClaim(key) {
    const row = this.db.prepare("SELECT spec_key, holder, expires_at_ms, created_at FROM claims WHERE spec_key = ?").get(key);
    return row ? { specKey: row.spec_key, holder: row.holder, expiresAtMs: Number(row.expires_at_ms), createdAt: row.created_at } : null;
  }

  putClaim(record) {
    this.db.prepare(
      "INSERT INTO claims (spec_key, holder, expires_at_ms, created_at) VALUES (?, ?, ?, ?) " +
      "ON CONFLICT(spec_key) DO UPDATE SET holder = excluded.holder, expires_at_ms = excluded.expires_at_ms",
    ).run(record.specKey, record.holder, record.expiresAtMs, record.createdAt ?? new Date().toISOString());
  }

  deleteClaim(key) {
    this.db.prepare("DELETE FROM claims WHERE spec_key = ?").run(key);
  }

  listClaims() {
    return this.db.prepare("SELECT spec_key, holder, expires_at_ms, created_at FROM claims").all()
      .map((row) => ({ specKey: row.spec_key, holder: row.holder, expiresAtMs: Number(row.expires_at_ms), createdAt: row.created_at }));
  }

  appendLedger(entry) {
    const info = this.db.prepare(
      "INSERT INTO ledger (spec_key, version, digest, commit_sha, published_at, repo_url, repo_branch) SELECT ?, ?, ?, ?, ?, ?, ? WHERE NOT EXISTS (SELECT 1 FROM publication_reservations WHERE spec_key = ? AND version = ?) " +
      "ON CONFLICT(spec_key, version) DO UPDATE SET digest = excluded.digest, commit_sha = excluded.commit_sha, published_at = excluded.published_at, repo_url = excluded.repo_url, repo_branch = excluded.repo_branch",
    ).run(entry.specKey, entry.version, entry.digest, entry.commitSha ?? null, entry.publishedAt ?? new Date().toISOString(), entry.repoUrl ?? null, entry.repoBranch ?? null, entry.specKey, entry.version);
    if (Number(info.changes) !== 1) throw Object.assign(new Error("publication version is reserved"), { code: "PUBLICATION_RESERVED" });
  }

  /**
   * Publish-path insert: a recorded publication is immutable evidence, so an
   * existing (spec_key, version) row is never overwritten — unlike appendLedger
   * the conflicting row wins and false is returned for the caller to compare.
   */
  insertLedgerIfAbsent(entry) {
    const info = this.db.prepare(
      "INSERT INTO ledger (spec_key, version, digest, commit_sha, published_at, repo_url, repo_branch) SELECT ?, ?, ?, ?, ?, ?, ? WHERE NOT EXISTS (SELECT 1 FROM publication_reservations WHERE spec_key = ? AND version = ?) " +
      "ON CONFLICT(spec_key, version) DO NOTHING",
    ).run(entry.specKey, entry.version, entry.digest, entry.commitSha ?? null, entry.publishedAt ?? new Date().toISOString(), entry.repoUrl ?? null, entry.repoBranch ?? null, entry.specKey, entry.version);
    return Number(info.changes) === 1;
  }

  getLedger(specKey) {
    return this.db.prepare("SELECT spec_key, version, digest, commit_sha, published_at, repo_url, repo_branch FROM ledger WHERE spec_key = ? ORDER BY published_at DESC").all(specKey)
      .map((row) => ({ specKey: row.spec_key, version: row.version, digest: row.digest, commitSha: row.commit_sha, publishedAt: row.published_at, repoUrl: row.repo_url, repoBranch: row.repo_branch }));
  }

  recordSemanticReview({ project, repository, spec, topic, sectionSha256, commit, reviewer }) {
    validateSemanticReceipt({ project, repository, spec, topic, sectionSha256, commit, reviewer });
    this.db.prepare(`INSERT INTO semantic_review_receipts
      (project, repository, spec, topic, section_sha256, commit_sha, reviewer, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(project, repository, spec, topic) DO UPDATE SET
        section_sha256=excluded.section_sha256, commit_sha=excluded.commit_sha,
        reviewer=excluded.reviewer, updated_at=excluded.updated_at`)
      .run(project, repository, spec, topic ?? "", sectionSha256, commit, reviewer, new Date().toISOString());
  }
  getSemanticReview({ project, repository, spec, topic }) {
    const row = this.db.prepare("SELECT * FROM semantic_review_receipts WHERE project=? AND repository=? AND spec=? AND topic=?")
      .get(project, repository, spec, topic ?? "");
    return row ? { project: row.project, repository: row.repository, spec: row.spec, topic: row.topic || null,
      sectionSha256: row.section_sha256, commit: row.commit_sha, reviewer: row.reviewer } : null;
  }

  async getScopedAuthority(kind, scope, key) {
    requireScopedAuthority(kind, scope, key);
    try {
      const row = this.db.prepare(`SELECT value_json, value_sha256 FROM scoped_authority_records
        WHERE kind=? AND project=? AND repository=? AND spec=? AND topic=? AND record_key=?`)
        .get(kind, scope.project, scope.repository, scope.spec, scope.topic ?? "", key);
      return row ? checkedScopedAuthority(JSON.parse(row.value_json), row.value_sha256) : { status: "missing" };
    } catch { return { status: "unavailable" }; }
  }

  async compareAndSetScopedAuthority(kind, scope, key, expectedDigest, value) {
    requireScopedAuthority(kind, scope, key, expectedDigest);
    const next = scopedAuthorityValue(value);
    const params = [kind, scope.project, scope.repository, scope.spec, scope.topic ?? "", key];
    try {
      const result = expectedDigest === null
        ? this.db.prepare(`INSERT INTO scoped_authority_records
            (kind, project, repository, spec, topic, record_key, value_json, value_sha256, updated_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT DO NOTHING`)
          .run(...params, next.text, next.digest, new Date().toISOString())
        : this.db.prepare(`UPDATE scoped_authority_records SET value_json=?, value_sha256=?, updated_at=?
            WHERE kind=? AND project=? AND repository=? AND spec=? AND topic=? AND record_key=? AND value_sha256=?`)
          .run(next.text, next.digest, new Date().toISOString(), ...params, expectedDigest);
      if (result.changes === 1) return { ok: true, digest: next.digest, reused: false };
      const current = await this.getScopedAuthority(kind, scope, key);
      if (current.status === "present" && current.digest === next.digest) return { ok: true, digest: next.digest, reused: true };
      return current.status === "unavailable" ? { ok: false, code: "AUTHORITY_UNAVAILABLE" } : { ok: false, conflict: true };
    } catch { return { ok: false, code: "AUTHORITY_UNAVAILABLE" }; }
  }

  async compareAndSetScopedAuthorityWithGuards({ guards, kind, scope, key, expectedDigest, value }) {
    requireScopedAuthority(kind, scope, key, expectedDigest);
    requireAuthorityGuards(guards, { kind, scope, key });
    const next = scopedAuthorityValue(value);
    const lookup = this.db.prepare(`SELECT value_json, value_sha256 FROM scoped_authority_records
      WHERE kind=? AND project=? AND repository=? AND spec=? AND topic=? AND record_key=?`);
    const read = (item) => {
      const row = lookup.get(item.kind, item.scope.project, item.scope.repository, item.scope.spec, item.scope.topic ?? "", item.key);
      return row ? checkedScopedAuthority(JSON.parse(row.value_json), row.value_sha256) : null;
    };
    let transaction = false;
    try {
      this.db.exec("BEGIN IMMEDIATE");
      transaction = true;
      for (const guard of guards) {
        if ((read(guard)?.digest ?? null) !== guard.expectedDigest) {
          this.db.exec("ROLLBACK"); transaction = false;
          return { ok: false, conflict: true };
        }
      }
      const current = read({ kind, scope, key });
      if (current?.digest === next.digest) {
        this.db.exec("COMMIT"); transaction = false;
        return { ok: true, digest: next.digest, reused: true };
      }
      if ((current?.digest ?? null) !== expectedDigest) {
        this.db.exec("ROLLBACK"); transaction = false;
        return { ok: false, conflict: true };
      }
      this.db.prepare(`INSERT INTO scoped_authority_records
        (kind, project, repository, spec, topic, record_key, value_json, value_sha256, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(kind, project, repository, spec, topic, record_key)
        DO UPDATE SET value_json=excluded.value_json, value_sha256=excluded.value_sha256, updated_at=excluded.updated_at`)
        .run(kind, scope.project, scope.repository, scope.spec, scope.topic ?? "", key, next.text, next.digest, new Date().toISOString());
      this.db.exec("COMMIT"); transaction = false;
      return { ok: true, digest: next.digest, reused: false };
    } catch {
      if (transaction) { try { this.db.exec("ROLLBACK"); } catch {} }
      return { ok: false, code: "AUTHORITY_UNAVAILABLE" };
    }
  }

  getPreservedMigration(scope, requestHash = null) {
    requirePreservationScope(scope, requestHash);
    const where = "project=? AND repository=? AND spec=? AND topic=?";
    const params = [scope.project, scope.repository, scope.spec, scope.topic ?? ""];
    const query = this.db.prepare(`SELECT * FROM preserved_migration_receipts WHERE ${where}${requestHash === null ? "" : " AND request_hash=?"} ORDER BY created_at, request_hash`);
    const convert = (row) => {
      const receipt = { project: row.project, repository: row.repository, spec: row.spec, topic: row.topic || null,
        requestHash: row.request_hash, sourceSnapshot: row.source_snapshot, mappingHash: row.mapping_hash,
        baseCommit: row.base_commit, targetCommit: row.target_commit, targetTree: row.target_tree,
        guideSetHash: row.guide_set_hash, principal: row.principal, state: row.state, createdAt: row.created_at, confirmedAt: row.confirmed_at };
      if (!validStoredPreservationReceipt(receipt)) throw new Error("invalid stored preservation receipt");
      return receipt;
    };
    if (requestHash !== null) {
      const row = query.get(...params, requestHash);
      return row ? convert(row) : null;
    }
    return query.all(...params).map(convert);
  }

  async reservePreservedMigration(value) {
    const entry = preservedEntry(value);
    this.db.exec("BEGIN IMMEDIATE");
    try {
      let current = this.getPreservedMigration(entry, entry.requestHash);
      if (current && !samePreservationEntry(current, entry)) {
        this.db.exec("ROLLBACK");
        return preservationConflict();
      }
      const reused = current !== null;
      if (!current) {
        this.db.prepare(`INSERT INTO preserved_migration_receipts
          (project, repository, spec, topic, request_hash, source_snapshot, mapping_hash, base_commit,
           target_commit, target_tree, guide_set_hash, principal, state, created_at, confirmed_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, NULL)`)
          .run(entry.project, entry.repository, entry.spec, entry.topic ?? "", entry.requestHash,
            entry.sourceSnapshot, entry.mappingHash, entry.baseCommit, entry.targetCommit, entry.targetTree,
            entry.guideSetHash, entry.principal, new Date().toISOString());
        current = this.getPreservedMigration(entry, entry.requestHash);
      }
      this.db.exec("COMMIT");
      return { ok: true, reused, receipt: current };
    } catch (error) {
      try { this.db.exec("ROLLBACK"); } catch {}
      throw error;
    }
  }

  async confirmPreservedMigration(scope, requestHash, principal) {
    requirePreservationScope(scope, requestHash);
    if (!PRESERVATION_DIGEST.test(principal ?? "")) throw new Error("invalid preservation confirmation principal");
    this.db.exec("BEGIN IMMEDIATE");
    try {
      let current = this.getPreservedMigration(scope, requestHash);
      if (!current) {
        this.db.exec("ROLLBACK");
        return { ok: false, code: "PRESERVATION_RECEIPT_MISSING" };
      }
      if (current.principal !== principal) {
        this.db.exec("ROLLBACK");
        return { ok: false, code: "PRESERVATION_PRINCIPAL_MISMATCH" };
      }
      const reused = current.state === "confirmed";
      if (!reused) {
        this.db.prepare(`UPDATE preserved_migration_receipts SET state='confirmed', confirmed_at=?
          WHERE project=? AND repository=? AND spec=? AND topic=? AND request_hash=? AND state='pending'`)
          .run(new Date().toISOString(), scope.project, scope.repository, scope.spec, scope.topic ?? "", requestHash);
        current = this.getPreservedMigration(scope, requestHash);
        if (current?.state !== "confirmed") throw new Error("preservation confirmation disappeared");
      }
      this.db.exec("COMMIT");
      return { ok: true, reused, receipt: current };
    } catch (error) {
      try { this.db.exec("ROLLBACK"); } catch {}
      throw error;
    }
  }

  getPublicationReservation(specKey, version) {
    const row = this.db.prepare("SELECT * FROM publication_reservations WHERE spec_key = ? AND version = ?").get(specKey, version);
    return row ? { specKey: row.spec_key, version: row.version, token: row.token, requestHash: row.request_hash, commitSha: row.commit_sha, tagObject: row.tag_object, digest: row.digest, expectedHead: row.expected_head, repoUrl: row.repo_url, repoBranch: row.repo_branch, createdAt: row.created_at } : null;
  }

  findPublicationReservation(specKey, requestHash) {
    const rows = this.db.prepare("SELECT version FROM publication_reservations WHERE spec_key = ? AND request_hash = ?").all(specKey, requestHash);
    return rows.length === 1 ? this.getPublicationReservation(specKey, rows[0].version) : null;
  }

  /** Short durable reservation; no database lock is held while Git runs. */
  async beginPublicationReservation(specKey, version, metadata) {
    if (!metadata || ["requestHash", "commitSha", "tagObject", "digest", "expectedHead", "repoUrl", "repoBranch"].some((key) => typeof metadata[key] !== "string" || !metadata[key])) throw new Error("publication reservation metadata is incomplete");
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const rows = this.getLedger(specKey);
      if (rows.some((row) => row.version === version)) {
        this.db.exec("ROLLBACK");
        return { ok: false, code: "VERSION_EXISTS" };
      }
      let current = this.getPublicationReservation(specKey, version);
      const reused = current !== null;
      if (current && ["requestHash", "commitSha", "tagObject", "digest", "expectedHead", "repoUrl", "repoBranch"].some((key) => current[key] !== metadata[key])) {
        this.db.exec("ROLLBACK");
        return { ok: false, code: "PUBLICATION_RESERVED" };
      }
      if (!current) {
        const token = randomBytes(24).toString("hex");
        this.db.prepare("INSERT INTO publication_reservations (spec_key, version, token, request_hash, commit_sha, tag_object, digest, expected_head, repo_url, repo_branch, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
          .run(specKey, version, token, metadata.requestHash, metadata.commitSha, metadata.tagObject, metadata.digest, metadata.expectedHead, metadata.repoUrl, metadata.repoBranch, new Date().toISOString());
        current = this.getPublicationReservation(specKey, version);
      }
      this.db.exec("COMMIT");
      return {
        ok: true, rows, reused, token: current.token, commit: (entry) => this.completePublicationReservation(specKey, version, current.token, entry),
        rollback: () => this.releasePublicationReservation(specKey, version, current.token),
      };
    } catch (error) {
      try { this.db.exec("ROLLBACK"); } catch {}
      throw error;
    }
  }

  completePublicationReservation(specKey, version, token, entry) {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const current = this.getPublicationReservation(specKey, version);
      if (!current || current.token !== token || current.digest !== entry.digest || current.commitSha !== entry.commitSha || current.repoUrl !== entry.repoUrl || current.repoBranch !== entry.repoBranch) throw new Error("publication reservation does not match the confirmed Git result");
      const removed = this.db.prepare("DELETE FROM publication_reservations WHERE spec_key = ? AND version = ? AND token = ?").run(specKey, version, token);
      if (Number(removed.changes) !== 1) throw new Error("publication reservation disappeared during commit");
      this.db.prepare("INSERT INTO ledger (spec_key, version, digest, commit_sha, published_at, repo_url, repo_branch) VALUES (?, ?, ?, ?, ?, ?, ?)")
        .run(specKey, version, entry.digest, entry.commitSha, entry.publishedAt ?? new Date().toISOString(), entry.repoUrl, entry.repoBranch);
      this.db.exec("COMMIT");
    } catch (error) {
      try { this.db.exec("ROLLBACK"); } catch {}
      throw error;
    }
  }

  releasePublicationReservation(specKey, version, token) {
    return Number(this.db.prepare("DELETE FROM publication_reservations WHERE spec_key = ? AND version = ? AND token = ?").run(specKey, version, token).changes) === 1;
  }

  putBinding(binding) {
    this.db.prepare(
      "INSERT INTO repo_bindings (project, repo_url, branch, status, bound_by, bound_at, migrated_from, migrated_from_branch, last_error, updated_at) " +
      "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?) " +
      "ON CONFLICT(project) DO UPDATE SET repo_url = excluded.repo_url, branch = excluded.branch, status = excluded.status, " +
      "bound_by = excluded.bound_by, bound_at = excluded.bound_at, migrated_from = excluded.migrated_from, migrated_from_branch = excluded.migrated_from_branch, last_error = excluded.last_error, updated_at = excluded.updated_at",
    ).run(
      binding.project, binding.repoUrl, binding.branch, binding.status,
      binding.boundBy ?? null, binding.boundAt ?? null, binding.migratedFrom ?? null, binding.migratedFromBranch ?? null,
      binding.lastError ?? null, binding.updatedAt ?? new Date().toISOString(),
    );
  }

  #bindingRow(row) {
    return row ? { project: row.project, repoUrl: row.repo_url, branch: row.branch, status: row.status, boundBy: row.bound_by, boundAt: row.bound_at, migratedFrom: row.migrated_from, migratedFromBranch: row.migrated_from_branch, lastError: row.last_error, updatedAt: row.updated_at } : null;
  }

  getBinding(project) {
    return this.#bindingRow(this.db.prepare("SELECT * FROM repo_bindings WHERE project = ?").get(project));
  }

  listBindings() {
    return this.db.prepare("SELECT * FROM repo_bindings").all().map((row) => this.#bindingRow(row));
  }

  deleteBinding(project) {
    this.db.prepare("DELETE FROM repo_bindings WHERE project = ?").run(project);
  }

  putRegistration(registration) {
    this.db.prepare(
      "INSERT INTO project_registrations (project, repo_url, branch, status, registered_by, registered_at, updated_at, phase, message, started_at, phase_started_at, finished_at) " +
      "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) " +
      "ON CONFLICT(project) DO UPDATE SET repo_url = excluded.repo_url, branch = excluded.branch, status = excluded.status, " +
      "registered_by = excluded.registered_by, updated_at = excluded.updated_at, phase = excluded.phase, message = excluded.message, " +
      "started_at = excluded.started_at, phase_started_at = excluded.phase_started_at, finished_at = excluded.finished_at",
    ).run(
      registration.project, registration.repoUrl, registration.branch, registration.status,
      registration.registeredBy ?? null, registration.registeredAt ?? new Date().toISOString(), new Date().toISOString(),
      registration.phase ?? null, registration.message ?? null, registration.startedAt ?? null,
      registration.phaseStartedAt ?? null, registration.finishedAt ?? null,
    );
  }

  /** Merge a progress patch into an existing registration row. */
  updateRegistration(project, patch) {
    const current = this.getRegistration(project);
    if (current === null) return null;
    const next = { ...current, ...patch };
    this.putRegistration(next);
    return next;
  }

  #registrationRow(row) {
    return row
      ? {
        project: row.project, repoUrl: row.repo_url, branch: row.branch, status: row.status,
        registeredBy: row.registered_by, registeredAt: row.registered_at, updatedAt: row.updated_at,
        phase: row.phase ?? null, message: row.message ?? null, startedAt: row.started_at ?? null,
        phaseStartedAt: row.phase_started_at ?? null, finishedAt: row.finished_at ?? null,
      }
      : null;
  }

  getRegistration(project) {
    return this.#registrationRow(this.db.prepare("SELECT * FROM project_registrations WHERE project = ?").get(project));
  }

  listRegistrations({ registeredBy = null } = {}) {
    const rows = registeredBy === null
      ? this.db.prepare("SELECT * FROM project_registrations").all()
      : this.db.prepare("SELECT * FROM project_registrations WHERE registered_by = ?").all(registeredBy);
    return rows.map((row) => this.#registrationRow(row));
  }

  deleteRegistration(project) {
    this.db.prepare("DELETE FROM project_registrations WHERE project = ?").run(project);
  }

  putCredential(project, { repoUrl, tokenEnc, username }) {
    this.db.prepare(
      "INSERT INTO repo_credentials (project, repo_url, token_enc, username, created_at) VALUES (?, ?, ?, ?, ?) " +
      "ON CONFLICT(project) DO UPDATE SET repo_url = excluded.repo_url, token_enc = excluded.token_enc, username = excluded.username",
    ).run(project, repoUrl ?? null, tokenEnc, username ?? null, new Date().toISOString());
  }

  getCredential(project) {
    const row = this.db.prepare("SELECT repo_url, token_enc, username FROM repo_credentials WHERE project = ?").get(project);
    return row ? { repoUrl: row.repo_url, tokenEnc: row.token_enc, username: row.username } : null;
  }

  deleteCredential(project) {
    this.db.prepare("DELETE FROM repo_credentials WHERE project = ?").run(project);
  }

  putAccessToken(record) {
    if (this.tokenSnapshotColumns) {
      // Legacy table whose snapshot columns could not be dropped: satisfy
      // their NOT NULL constraint with empty values; never read back.
      this.db.prepare(
        "INSERT INTO access_tokens (id, login, role, projects, token_hash, issued_at, expires_at, revoked_at, created_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) " +
        "ON CONFLICT(id) DO UPDATE SET login = excluded.login, role = excluded.role, projects = excluded.projects, token_hash = excluded.token_hash, issued_at = excluded.issued_at, expires_at = excluded.expires_at, revoked_at = excluded.revoked_at, created_by = excluded.created_by",
      ).run(record.id, record.login, typeof record.role === "string" ? record.role : "", JSON.stringify(record.projects ?? []), record.tokenHash, record.issuedAt, record.expiresAt ?? null, record.revokedAt ?? null, record.createdBy ?? null);
      return;
    }
    this.db.prepare(
      "INSERT INTO access_tokens (id, login, token_hash, issued_at, expires_at, revoked_at, created_by) VALUES (?, ?, ?, ?, ?, ?, ?) " +
      "ON CONFLICT(id) DO UPDATE SET login = excluded.login, token_hash = excluded.token_hash, issued_at = excluded.issued_at, expires_at = excluded.expires_at, revoked_at = excluded.revoked_at, created_by = excluded.created_by",
    ).run(record.id, record.login, record.tokenHash, record.issuedAt, record.expiresAt ?? null, record.revokedAt ?? null, record.createdBy ?? null);
  }

  getAccessTokenByHash(tokenHash) {
    const row = this.db.prepare("SELECT id, login, token_hash, issued_at, expires_at, revoked_at, created_by FROM access_tokens WHERE token_hash = ?").get(tokenHash);
    if (!row) return null;
    return {
      id: row.id, login: row.login,
      tokenHash: row.token_hash, issuedAt: row.issued_at, expiresAt: row.expires_at,
      revokedAt: row.revoked_at, createdBy: row.created_by,
    };
  }

  getAccessToken(id) {
    const row = this.db.prepare("SELECT id, login, token_hash, issued_at, expires_at, revoked_at, created_by FROM access_tokens WHERE id = ?").get(id);
    if (!row) return null;
    return {
      id: row.id, login: row.login,
      tokenHash: row.token_hash, issuedAt: row.issued_at, expiresAt: row.expires_at,
      revokedAt: row.revoked_at, createdBy: row.created_by,
    };
  }

  listAccessTokens() {
    return this.db.prepare("SELECT id, login, issued_at, expires_at, revoked_at, created_by FROM access_tokens ORDER BY issued_at DESC").all()
      .map((row) => ({
        id: row.id, login: row.login,
        issuedAt: row.issued_at, expiresAt: row.expires_at, revokedAt: row.revoked_at, createdBy: row.created_by,
      }));
  }

  revokeAccessToken(id, revokedAt = new Date().toISOString()) {
    const info = this.db.prepare("UPDATE access_tokens SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL").run(revokedAt, id);
    return Number(info.changes) > 0;
  }

  rotateAccessToken(oldId, record, revokedAt = new Date().toISOString()) {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const revoked = this.db.prepare("UPDATE access_tokens SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL").run(revokedAt, oldId);
      if (Number(revoked.changes) === 0) {
        this.db.exec("ROLLBACK");
        return false;
      }
      this.putAccessToken(record);
      this.db.exec("COMMIT");
      return true;
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  putAccessPrincipal(record) {
    this.db.prepare(
      "INSERT INTO access_principals (login, role, projects, created_at, updated_at, revoked_at) VALUES (?, ?, ?, ?, ?, ?) " +
      "ON CONFLICT(login) DO UPDATE SET role = excluded.role, projects = excluded.projects, updated_at = excluded.updated_at, revoked_at = excluded.revoked_at",
    ).run(record.login, record.role, JSON.stringify(record.projects), record.createdAt, record.updatedAt, record.revokedAt ?? null);
  }

  getAccessPrincipal(login) {
    const row = this.db.prepare("SELECT login, role, projects, created_at, updated_at, revoked_at FROM access_principals WHERE login = ?").get(login);
    if (!row) return null;
    return {
      login: row.login, role: row.role, projects: JSON.parse(row.projects),
      createdAt: row.created_at, updatedAt: row.updated_at, revokedAt: row.revoked_at,
    };
  }

  listAccessPrincipals() {
    return this.db.prepare("SELECT login, role, projects, created_at, updated_at, revoked_at FROM access_principals ORDER BY login ASC").all()
      .map((row) => ({
        login: row.login, role: row.role, projects: JSON.parse(row.projects),
        createdAt: row.created_at, updatedAt: row.updated_at, revokedAt: row.revoked_at,
      }));
  }

  revokeAccessPrincipal(login, revokedAt = new Date().toISOString()) {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const principal = this.db.prepare("UPDATE access_principals SET revoked_at = ?, updated_at = ? WHERE login = ? AND revoked_at IS NULL").run(revokedAt, revokedAt, login);
      const tokens = this.db.prepare("UPDATE access_tokens SET revoked_at = ? WHERE login = ? AND revoked_at IS NULL").run(revokedAt, login);
      this.db.exec("COMMIT");
      return { revoked: Number(principal.changes) > 0, tokensRevoked: Number(tokens.changes) };
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  logAccess(entry) {
    this.db.prepare("INSERT INTO access_log (ts, login, role, project, op, spec, request_id, result) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
      .run(entry.ts ?? new Date().toISOString(), entry.login ?? null, entry.role ?? null, entry.project ?? null, entry.op ?? null, entry.spec ?? null, entry.requestId ?? null, entry.result ?? null);
  }

  listAccess({ resultPrefix, limit = 50 } = {}) {
    return this.db.prepare("SELECT ts, login, role, project, op, spec, request_id, result FROM access_log WHERE result LIKE ? ORDER BY id DESC LIMIT ?")
      .all(`${resultPrefix}%`, limit)
      .map((row) => ({ ts: row.ts, login: row.login, role: row.role, project: row.project, op: row.op, spec: row.spec, requestId: row.request_id, result: row.result }));
  }

  close() {
    this.db.close();
  }
}

let nativeLockModule;
async function nativeLocks() {
  nativeLockModule ??= import("fs-native-extensions").then((module) => module.default ?? module);
  try {
    const library = await nativeLockModule;
    if (typeof library.tryLock !== "function" || typeof library.unlock !== "function") throw new Error("native lock API is incomplete");
    return library;
  } catch (cause) {
    throw Object.assign(new Error("Native authority locking is unavailable on this platform"), { code: "AUTHORITY_LOCK_UNAVAILABLE", cause });
  }
}

export class JsonlStore {
  constructor(file, state) {
    this.file = file;
    this.state = state;
    this.driver = "jsonl";
    this.persistQueue = Promise.resolve();
    this.authorityQueues = new Map();
  }

  static async open(file) {
    let state = { claims: [], ledger: [], access_log: [], repo_bindings: [], repo_credentials: [], project_registrations: [], idp_bindings: [], idp_credentials: [], access_tokens: [], semantic_review_receipts: [], preserved_migration_receipts: [] };
    let stored;
    try {
      stored = JSON.parse(await readFile(file, "utf8"));
    } catch (error) {
      if (error?.code === "ENOENT") return new JsonlStore(file, state);
      throw error;
    }
    if (!stored || typeof stored !== "object" || Array.isArray(stored) ||
        Object.keys(state).some((key) => key !== "access_tokens" && Object.hasOwn(stored, key) && !Array.isArray(stored[key]))) {
      throw new Error("invalid existing JSONL registry state");
    }
    stored.access_tokens = Array.isArray(stored.access_tokens) ? stored.access_tokens : [];
    state = { ...state, ...stored };
    return new JsonlStore(file, state);
  }

  async persist() {
    const pending = this.persistQueue.catch(() => {}).then(() => this.persistSnapshot(this.state));
    this.persistQueue = pending;
    return pending;
  }
  async persistSnapshot(state) {
    const tmp = `${this.file}.tmp`;
    await mkdir(path.dirname(this.file), { recursive: true });
    const handle = await open(tmp, "w", 0o600);
    try {
      await handle.writeFile(JSON.stringify(state, null, 2));
      await handle.sync();
    } finally { await handle.close(); }
    await rename(tmp, this.file);
  }

  persistSync() {
    const tmp = `${this.file}.tmp`;
    mkdirSync(path.dirname(this.file), { recursive: true });
    writeFileSync(tmp, JSON.stringify(this.state, null, 2));
    renameSync(tmp, this.file);
  }

  authorityDirectory(scope) {
    if (!scope || !boundedLedgerField(scope.project) || !boundedLedgerField(scope.repository) ||
        !boundedLedgerField(scope.spec) || !(scope.topic === null || boundedLedgerField(scope.topic))) {
      throw new Error("invalid authority scope");
    }
    const key = createHash("sha256").update(JSON.stringify(["omp-authority-scope-v2",
      scope.project, scope.repository, scope.spec, scope.topic])).digest("hex");
    return path.join(`${this.file}.authority`, "scopes-v2", key);
  }
  authorityPath(kind, scope, requestHash = "") {
    const directory = this.authorityDirectory(scope);
    if (kind === "preservation") {
      requirePreservationScope(scope, requestHash);
      return path.join(directory, `preservation-${requestHash}.json`);
    }
    const key = createHash("sha256").update(JSON.stringify([kind, scope.project, scope.repository, scope.spec, scope.topic, requestHash])).digest("hex");
    return path.join(directory, `${kind}-${key}.json`);
  }
  async enqueueAuthority(directories, work) {
    const keys = [...new Set(directories)].sort();
    const preceding = keys.map((key) => this.authorityQueues.get(key)).filter(Boolean);
    let release;
    const finished = new Promise((resolve) => { release = resolve; });
    // Reserve every scope before awaiting. Every wait therefore points to an
    // earlier operation, including multi-scope CAS, so cycles are impossible.
    for (const key of keys) this.authorityQueues.set(key, finished);
    try {
      await Promise.all(preceding);
      return await work();
    } finally {
      for (const key of keys) if (this.authorityQueues.get(key) === finished) this.authorityQueues.delete(key);
      release();
    }
  }
  async withAuthorityLock(filename, work) {
    const directory = path.dirname(filename);
    await mkdir(directory, { recursive: true });
    const library = await nativeLocks();
    // This inode is permanent. Removing or replacing it lets two processes
    // lock different files for the same scope. The OS releases the fd lock on
    // process death, so there is no PID guessing or recovery-lock chain.
    const handle = await open(path.join(directory, ".authority-guard"), "a+", 0o600);
    let acquired = false;
    try {
      for (let attempt = 0; attempt < 200; attempt += 1) {
        try { acquired = library.tryLock(handle.fd); }
        catch (cause) { throw Object.assign(new Error("Native authority locking failed"), { code: "AUTHORITY_LOCK_UNAVAILABLE", cause }); }
        if (acquired) break;
        if (attempt === 199) throw Object.assign(new Error("authority store lock is held; retry later"), { code: "SEMANTIC_STORE_BUSY" });
        await new Promise((resolve) => setTimeout(resolve, 25));
      }
      return await work();
    } finally {
      try { if (acquired) library.unlock(handle.fd); } finally { await handle.close(); }
    }
  }
  async persistAuthority(filename, value) {
    const temporary = `${filename}.${randomBytes(16).toString("hex")}.tmp`;
    try {
      const handle = await open(temporary, "wx", 0o600);
      try { await handle.writeFile(JSON.stringify(value)); await handle.sync(); }
      finally { await handle.close(); }
      await rename(temporary, filename);
    } finally { await unlink(temporary).catch((error) => { if (error?.code !== "ENOENT") throw error; }); }
  }
  async readAuthority(filename, ignoreLock = false) {
    // A lock may accompany an already-durable record, or a write that has not
    // reached disk yet. Serialize reads with writers, including dead-holder
    // recovery, so neither case can be mistaken for a missing record.
    if (!ignoreLock) {
      await nativeLocks();
      try { await stat(path.dirname(filename)); }
      catch (error) { if (error?.code === "ENOENT") return null; throw error; }
      return this.withAuthorityLock(filename, () => this.readAuthority(filename, true));
    }
    try {
      const value = JSON.parse(await readFile(filename, "utf8"));
      if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("invalid stored authority record");
      return value;
    }
    catch (error) { if (error?.code === "ENOENT") return null; throw error; }
  }

  async recordSemanticReview(entry) {
    validateSemanticReceipt(entry);
    const filename = this.authorityPath("semantic", entry);
    return this.enqueueAuthority([path.dirname(filename)], () =>
      this.withAuthorityLock(filename, () => this.persistAuthority(filename, entry)));
  }
  async getSemanticReview(scope) {
    const row = await this.readAuthority(this.authorityPath("semantic", scope));
    if (row === null) return null;
    validateSemanticReceipt(row);
    if (row.project !== scope.project || row.repository !== scope.repository || row.spec !== scope.spec || row.topic !== scope.topic) {
      throw new Error("semantic review authority scope mismatch");
    }
    return row;
  }

  async getScopedAuthority(kind, scope, key) {
    requireScopedAuthority(kind, scope, key);
    const actualScope = scopedAuthorityScope(scope);
    const filename = this.authorityPath(`scoped-${kind}`, actualScope, key);
    try {
      // Acquiring the lock is essential: a locked read returning null must not
      // be mistaken for "never recorded" by a canonical legacy fallback.
      const row = await this.readAuthority(filename);
      if (row === null) return { status: "missing" };
      if (row.kind !== kind || row.key !== key || canonicalJson(row.scope) !== canonicalJson(actualScope)) {
        throw new Error("scoped authority identity mismatch");
      }
      return checkedScopedAuthority(row.value, row.digest);
    } catch { return { status: "unavailable" }; }
  }

  async compareAndSetScopedAuthority(kind, scope, key, expectedDigest, value) {
    requireScopedAuthority(kind, scope, key, expectedDigest);
    const next = scopedAuthorityValue(value);
    const actualScope = scopedAuthorityScope(scope);
    const filename = this.authorityPath(`scoped-${kind}`, actualScope, key);
    const pending = this.enqueueAuthority([path.dirname(filename)], () => this.withAuthorityLock(filename, async () => {
      const row = await this.readAuthority(filename, true);
      let current = null;
      if (row !== null) {
        if (row.kind !== kind || row.key !== key || canonicalJson(row.scope) !== canonicalJson(actualScope)) {
          throw new Error("scoped authority identity mismatch");
        }
        current = checkedScopedAuthority(row.value, row.digest);
      }
      if (current?.digest === next.digest) return { ok: true, digest: next.digest, reused: true };
      if ((current?.digest ?? null) !== expectedDigest) return { ok: false, conflict: true };
      await this.persistAuthority(filename, { kind, scope: actualScope, key, value: next.value, digest: next.digest });
      return { ok: true, digest: next.digest, reused: false };
    }));
    try { return await pending; }
    catch { return { ok: false, code: "AUTHORITY_UNAVAILABLE" }; }
  }

  async compareAndSetScopedAuthorityWithGuards({ guards, kind, scope, key, expectedDigest, value }) {
    requireScopedAuthority(kind, scope, key, expectedDigest);
    requireAuthorityGuards(guards, { kind, scope, key });
    const next = scopedAuthorityValue(value);
    const target = { kind, scope: scopedAuthorityScope(scope), key, expectedDigest };
    const normalized = [...guards.map((guard) => ({ ...guard, scope: scopedAuthorityScope(guard.scope) })), target]
      .map((item) => ({ ...item, filename: this.authorityPath(`scoped-${item.kind}`, item.scope, item.key) }))
      .sort((left, right) => left.filename < right.filename ? -1 : left.filename > right.filename ? 1 : 0);
    const directories = [...new Set(normalized.map(({ filename }) => path.dirname(filename)))].sort();
    const held = async (position, work) => position === directories.length ? work()
      : this.withAuthorityLock(path.join(directories[position], ".scope"), () => held(position + 1, work));
    const pending = this.enqueueAuthority(directories, () => held(0, async () => {
      let current = null;
      for (const item of normalized) {
        const row = await this.readAuthority(item.filename, true);
        let found = null;
        if (row !== null) {
          if (row.kind !== item.kind || row.key !== item.key || canonicalJson(row.scope) !== canonicalJson(item.scope)) {
            throw new Error("scoped authority identity mismatch");
          }
          found = checkedScopedAuthority(row.value, row.digest);
        }
        if (item.kind === kind && item.key === key && canonicalJson(item.scope) === canonicalJson(target.scope)) {
          current = found;
        } else if ((found?.digest ?? null) !== item.expectedDigest) {
          return { ok: false, conflict: true };
        }
      }
      if (current?.digest === next.digest) return { ok: true, digest: next.digest, reused: true };
      if ((current?.digest ?? null) !== expectedDigest) return { ok: false, conflict: true };
      const filename = this.authorityPath(`scoped-${kind}`, target.scope, key);
      await this.persistAuthority(filename, { kind, scope: target.scope, key, value: next.value, digest: next.digest });
      return { ok: true, digest: next.digest, reused: false };
    }));
    try { return await pending; }
    catch { return { ok: false, code: "AUTHORITY_UNAVAILABLE" }; }
  }

  async getPreservedMigration(scope, requestHash = null) {
    requirePreservationScope(scope, requestHash);
    let rows;
    if (requestHash !== null) {
      const row = await this.readAuthority(this.authorityPath("preservation", scope, requestHash));
      if (row && (row.project !== scope.project || row.repository !== scope.repository || row.spec !== scope.spec ||
          row.topic !== scope.topic || row.requestHash !== requestHash)) throw new Error("preservation receipt scope mismatch");
      rows = row ? [row] : [];
    } else {
      // Scope is part of the directory identity, so an unrelated project's
      // lock or malformed receipt cannot block or contaminate this lookup.
      // The older flat preservation layout was never released; leave any such
      // trial files untouched instead of guessing the scope of their locks.
      const directory = this.authorityDirectory(scope);
      await nativeLocks();
      try { await stat(directory); }
      catch (error) { if (error?.code === "ENOENT") return []; throw error; }
      rows = await this.withAuthorityLock(path.join(directory, ".scope"), async () => {
        const names = await readdir(directory);
        if (names.length > 100000) throw new Error("authority store exceeds bounded scan");
        const candidates = names.filter((name) => /^preservation-[a-f0-9]{64}\.json$/u.test(name));
        const read = await Promise.all(candidates.map(async (name) => {
          const filename = path.join(directory, name);
          const row = await this.readAuthority(filename, true);
          if (row && (!validStoredPreservationReceipt(row) || this.authorityPath("preservation", row, row.requestHash) !== filename)) {
            throw new Error("invalid stored preservation receipt");
          }
          return row;
        }));
        return read.filter((row) => row && row.project === scope.project && row.repository === scope.repository &&
          row.spec === scope.spec && row.topic === scope.topic);
      });
    }
    if (rows.some((row) => !validStoredPreservationReceipt(row)) ||
        new Set(rows.map((row) => row.requestHash)).size !== rows.length) throw new Error("invalid stored preservation receipt");
    if (requestHash !== null) return rows.length === 1 ? { ...rows[0] } : null;
    return rows.map((row) => ({ ...row }));
  }

  async reservePreservedMigration(value) {
    const entry = preservedEntry(value);
    const filename = this.authorityPath("preservation", entry, entry.requestHash);
    return this.enqueueAuthority([path.dirname(filename)], () => this.withAuthorityLock(filename, async () => {
      const current = await this.readAuthority(filename, true);
      if (current && !validStoredPreservationReceipt(current)) throw new Error("invalid stored preservation receipt");
      if (current) return samePreservationEntry(current, entry)
        ? { ok: true, reused: true, receipt: { ...current } } : preservationConflict();
      const receipt = { ...entry, state: "pending", createdAt: new Date().toISOString(), confirmedAt: null };
      await this.persistAuthority(filename, receipt);
      return { ok: true, reused: false, receipt: { ...receipt } };
    }));
  }

  async confirmPreservedMigration(scope, requestHash, principal) {
    requirePreservationScope(scope, requestHash);
    if (!PRESERVATION_DIGEST.test(principal ?? "")) throw new Error("invalid preservation confirmation principal");
    const filename = this.authorityPath("preservation", scope, requestHash);
    return this.enqueueAuthority([path.dirname(filename)], () => this.withAuthorityLock(filename, async () => {
      let receipt = await this.readAuthority(filename, true);
      if (!receipt) return { ok: false, code: "PRESERVATION_RECEIPT_MISSING" };
      if (!validStoredPreservationReceipt(receipt)) throw new Error("invalid stored preservation receipt");
      if (receipt.principal !== principal) return { ok: false, code: "PRESERVATION_PRINCIPAL_MISMATCH" };
      const reused = receipt.state === "confirmed";
      if (!reused) {
        if (receipt.state !== "pending") throw new Error("invalid preservation receipt state");
        receipt = { ...receipt, state: "confirmed", confirmedAt: new Date().toISOString() };
        await this.persistAuthority(filename, receipt);
      }
      return { ok: true, reused, receipt: { ...receipt } };
    }));
  }

  getClaim(key) {
    return this.state.claims.find((c) => c.specKey === key) ?? null;
  }

  putClaim(record) {
    const existing = this.state.claims.find((c) => c.specKey === record.specKey);
    if (existing) Object.assign(existing, record);
    else this.state.claims.push({ createdAt: new Date().toISOString(), ...record });
    return this.persist();
  }

  deleteClaim(key) {
    this.state.claims = this.state.claims.filter((c) => c.specKey !== key);
    return this.persist();
  }

  listClaims() {
    return [...this.state.claims];
  }

  appendLedger(entry) {
    const record = { publishedAt: new Date().toISOString(), ...entry };
    const existing = this.state.ledger.find((l) => l.specKey === entry.specKey && l.version === entry.version);
    if (existing) Object.assign(existing, record);
    else this.state.ledger.push(record);
    return this.persist();
  }

  async insertLedgerIfAbsent(entry) {
    const existing = this.state.ledger.find((l) => l.specKey === entry.specKey && l.version === entry.version);
    if (existing) return false;
    this.state.ledger.push({ publishedAt: new Date().toISOString(), ...entry });
    await this.persist();
    return true;
  }

  getLedger(specKey) {
    return this.state.ledger.filter((l) => l.specKey === specKey).sort((a, b) => (a.publishedAt < b.publishedAt ? 1 : -1));
  }

  putBinding(binding) {
    const record = { boundBy: null, boundAt: null, migratedFrom: null, lastError: null, ...binding, updatedAt: new Date().toISOString() };
    const existing = this.state.repo_bindings.find((b) => b.project === binding.project);
    if (existing) Object.assign(existing, record);
    else this.state.repo_bindings.push(record);
    return this.persist();
  }

  getBinding(project) {
    return this.state.repo_bindings.find((b) => b.project === project) ?? null;
  }

  listBindings() {
    return [...this.state.repo_bindings];
  }

  deleteBinding(project) {
    this.state.repo_bindings = this.state.repo_bindings.filter((b) => b.project !== project);
    return this.persist();
  }

  putRegistration(registration) {
    const record = { registeredBy: null, registeredAt: new Date().toISOString(), ...registration, updatedAt: new Date().toISOString() };
    const existing = this.state.project_registrations.find((r) => r.project === registration.project);
    if (existing) Object.assign(existing, record);
    else this.state.project_registrations.push(record);
    return this.persist();
  }

  getRegistration(project) {
    return this.state.project_registrations.find((r) => r.project === project) ?? null;
  }

  /** Merge a progress patch into an existing registration row. */
  updateRegistration(project, patch) {
    const current = this.getRegistration(project);
    if (current === null) return null;
    return this.putRegistration({ ...current, ...patch });
  }

  listRegistrations({ registeredBy = null } = {}) {
    const rows = this.state.project_registrations ?? [];
    return registeredBy === null ? [...rows] : rows.filter((r) => r.registeredBy === registeredBy);
  }

  deleteRegistration(project) {
    this.state.project_registrations = (this.state.project_registrations ?? []).filter((r) => r.project !== project);
    return this.persist();
  }

  putCredential(project, { repoUrl, tokenEnc, username }) {
    const existing = this.state.repo_credentials.find((c) => c.project === project);
    if (existing) Object.assign(existing, { repoUrl: repoUrl ?? null, tokenEnc, username: username ?? null });
    else this.state.repo_credentials.push({ project, repoUrl: repoUrl ?? null, tokenEnc, username: username ?? null, createdAt: new Date().toISOString() });
    return this.persist();
  }

  getCredential(project) {
    const row = this.state.repo_credentials.find((c) => c.project === project) ?? null;
    return row ? { repoUrl: row.repoUrl, tokenEnc: row.tokenEnc, username: row.username } : null;
  }

  deleteCredential(project) {
    this.state.repo_credentials = this.state.repo_credentials.filter((c) => c.project !== project);
    return this.persist();
  }

  logAccess(entry) {
    this.state.access_log.push({ ts: new Date().toISOString(), ...entry });
    if (this.state.access_log.length > 10_000) this.state.access_log = this.state.access_log.slice(-10_000);
    this.persistSync();
  }

  listAccess({ resultPrefix, limit = 50 } = {}) {
    return this.state.access_log
      .filter((entry) => typeof entry.result === "string" && entry.result.startsWith(resultPrefix))
      .slice(-limit)
      .reverse();
  }

  close() {}
}

/** Reopen the existing backend; only a new store may fall back from unavailable SQLite. */
export async function createStore({ file, driver = null } = {}) {
  if (!file) throw new Error("store file path is required");
  if (driver === "jsonl") return JsonlStore.open(`${file}.json`);
  if (driver === "sqlite") return SqliteStore.open(file);
  if (driver !== null) throw new Error("unknown store driver");
  const exists = async (filename) => {
    try { await lstat(filename); return true; }
    catch (error) { if (error?.code === "ENOENT") return false; throw error; }
  };
  const [sqliteExists, jsonlExists] = await Promise.all([exists(file), exists(`${file}.json`)]);
  if (sqliteExists && jsonlExists) {
    throw Object.assign(new Error(`Both ${file} and ${file}.json exist. Inspect both stores and select SPEC_REGISTRY_STORE_DRIVER=sqlite or jsonl; neither was changed.`),
      { code: "STORE_DRIVER_AMBIGUOUS" });
  }
  if (sqliteExists) return SqliteStore.open(file);
  if (jsonlExists) return JsonlStore.open(`${file}.json`);
  try { await import("node:sqlite"); }
  catch (error) {
    if (error?.code === "ERR_UNKNOWN_BUILTIN_MODULE" ||
        (error?.code === "ERR_MODULE_NOT_FOUND" && /node:sqlite/u.test(error.message))) return JsonlStore.open(`${file}.json`);
    throw error;
  }
  return SqliteStore.open(file);
}
