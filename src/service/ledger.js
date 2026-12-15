import { readFile } from "node:fs/promises";
import { mkdirSync, renameSync, writeFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import path from "node:path";

/**
 * Service-owned store (DESIGN "Authority split"): fields git cannot express
 * live here — claims, publish ledger, access events. Users, groups, and
 * tokens live only in YouTrack; the verification cache is in-memory (auth.js).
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
  tenant TEXT,
  project TEXT,
  op TEXT,
  spec TEXT,
  request_id TEXT,
  result TEXT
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
CREATE TABLE IF NOT EXISTS idp_bindings (
  tenant TEXT PRIMARY KEY,
  youtrack_url TEXT NOT NULL UNIQUE,
  projects TEXT NOT NULL,
  hub_groups TEXT NOT NULL,
  role_groups TEXT NOT NULL,
  default_project TEXT,
  bridge_token_hash TEXT NOT NULL,
  status TEXT NOT NULL,
  bound_by TEXT,
  bound_at TEXT,
  last_error TEXT,
  updated_at TEXT
);
CREATE TABLE IF NOT EXISTS idp_credentials (
  tenant TEXT PRIMARY KEY,
  service_token_enc TEXT NOT NULL,
  created_at TEXT
);
CREATE TABLE IF NOT EXISTS access_tokens (
  id TEXT PRIMARY KEY,
  login TEXT NOT NULL,
  role TEXT NOT NULL,
  projects TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  issued_at TEXT NOT NULL,
  expires_at TEXT,
  revoked_at TEXT,
  created_by TEXT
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
}

class SqliteStore {
  constructor(db, file) {
    this.db = db;
    this.file = file;
    this.driver = "sqlite";
  }

  static async open(file) {
    const { DatabaseSync } = await import("node:sqlite");
    const db = new DatabaseSync(file);
    db.exec(SCHEMA_SQL);
    migrateLedger(db);
    return new SqliteStore(db, file);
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

  putIdpBinding(binding) {
    this.db.prepare(
      "INSERT INTO idp_bindings (tenant, youtrack_url, projects, hub_groups, role_groups, default_project, bridge_token_hash, status, bound_by, bound_at, last_error, updated_at) " +
      "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) " +
      "ON CONFLICT(tenant) DO UPDATE SET youtrack_url = excluded.youtrack_url, projects = excluded.projects, hub_groups = excluded.hub_groups, " +
      "role_groups = excluded.role_groups, default_project = excluded.default_project, bridge_token_hash = excluded.bridge_token_hash, " +
      "status = excluded.status, bound_by = excluded.bound_by, bound_at = excluded.bound_at, last_error = excluded.last_error, updated_at = excluded.updated_at",
    ).run(
      binding.tenant, binding.youtrackUrl, JSON.stringify(binding.projects), JSON.stringify(binding.hubGroups), JSON.stringify(binding.roleGroups),
      binding.defaultProject ?? null, binding.bridgeTokenHash, binding.status,
      binding.boundBy ?? null, binding.boundAt ?? null, binding.lastError ?? null, binding.updatedAt ?? new Date().toISOString(),
    );
  }

  #idpBindingRow(row) {
    if (!row) return null;
    return {
      tenant: row.tenant, youtrackUrl: row.youtrack_url,
      projects: JSON.parse(row.projects), hubGroups: JSON.parse(row.hub_groups), roleGroups: JSON.parse(row.role_groups),
      defaultProject: row.default_project, bridgeTokenHash: row.bridge_token_hash, status: row.status,
      boundBy: row.bound_by, boundAt: row.bound_at, lastError: row.last_error, updatedAt: row.updated_at,
    };
  }

  getIdpBinding(tenant) {
    return this.#idpBindingRow(this.db.prepare("SELECT * FROM idp_bindings WHERE tenant = ?").get(tenant));
  }

  getIdpBindingByUrl(youtrackUrl) {
    return this.#idpBindingRow(this.db.prepare("SELECT * FROM idp_bindings WHERE youtrack_url = ?").get(youtrackUrl));
  }

  listIdpBindings() {
    return this.db.prepare("SELECT * FROM idp_bindings").all().map((row) => this.#idpBindingRow(row));
  }

  deleteIdpBinding(tenant) {
    this.db.prepare("DELETE FROM idp_bindings WHERE tenant = ?").run(tenant);
  }

  putIdpCredential(tenant, { serviceTokenEnc }) {
    this.db.prepare(
      "INSERT INTO idp_credentials (tenant, service_token_enc, created_at) VALUES (?, ?, ?) " +
      "ON CONFLICT(tenant) DO UPDATE SET service_token_enc = excluded.service_token_enc",
    ).run(tenant, serviceTokenEnc, new Date().toISOString());
  }

  getIdpCredential(tenant) {
    const row = this.db.prepare("SELECT service_token_enc FROM idp_credentials WHERE tenant = ?").get(tenant);
    return row ? { serviceTokenEnc: row.service_token_enc } : null;
  }

  deleteIdpCredential(tenant) {
    this.db.prepare("DELETE FROM idp_credentials WHERE tenant = ?").run(tenant);
  }

  putAccessToken(record) {
    this.db.prepare(
      "INSERT INTO access_tokens (id, login, role, projects, token_hash, issued_at, expires_at, revoked_at, created_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) " +
      "ON CONFLICT(id) DO UPDATE SET login = excluded.login, role = excluded.role, projects = excluded.projects, token_hash = excluded.token_hash, issued_at = excluded.issued_at, expires_at = excluded.expires_at, revoked_at = excluded.revoked_at, created_by = excluded.created_by",
    ).run(record.id, record.login, record.role, JSON.stringify(record.projects), record.tokenHash, record.issuedAt, record.expiresAt ?? null, record.revokedAt ?? null, record.createdBy ?? null);
  }

  getAccessTokenByHash(tokenHash) {
    const row = this.db.prepare("SELECT id, login, role, projects, token_hash, issued_at, expires_at, revoked_at, created_by FROM access_tokens WHERE token_hash = ?").get(tokenHash);
    if (!row) return null;
    return {
      id: row.id, login: row.login, role: row.role, projects: JSON.parse(row.projects),
      tokenHash: row.token_hash, issuedAt: row.issued_at, expiresAt: row.expires_at,
      revokedAt: row.revoked_at, createdBy: row.created_by,
    };
  }

  listAccessTokens() {
    return this.db.prepare("SELECT id, login, role, projects, issued_at, expires_at, revoked_at, created_by FROM access_tokens ORDER BY issued_at DESC").all()
      .map((row) => ({
        id: row.id, login: row.login, role: row.role, projects: JSON.parse(row.projects),
        issuedAt: row.issued_at, expiresAt: row.expires_at, revokedAt: row.revoked_at, createdBy: row.created_by,
      }));
  }

  revokeAccessToken(id, revokedAt = new Date().toISOString()) {
    const info = this.db.prepare("UPDATE access_tokens SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL").run(revokedAt, id);
    return Number(info.changes) > 0;
  }

  logAccess(entry) {
    this.db.prepare("INSERT INTO access_log (ts, login, role, tenant, project, op, spec, request_id, result) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)")
      .run(entry.ts ?? new Date().toISOString(), entry.login ?? null, entry.role ?? null, entry.tenant ?? null, entry.project ?? null, entry.op ?? null, entry.spec ?? null, entry.requestId ?? null, entry.result ?? null);
  }

  listAccess({ resultPrefix, limit = 50 } = {}) {
    return this.db.prepare("SELECT ts, login, role, tenant, project, op, spec, request_id, result FROM access_log WHERE result LIKE ? ORDER BY id DESC LIMIT ?")
      .all(`${resultPrefix}%`, limit)
      .map((row) => ({ ts: row.ts, login: row.login, role: row.role, tenant: row.tenant, project: row.project, op: row.op, spec: row.spec, requestId: row.request_id, result: row.result }));
  }

  close() {
    this.db.close();
  }
}

export class JsonlStore {
  constructor(file, state) {
    this.file = file;
    this.state = state;
    this.driver = "jsonl";
  }

  static async open(file) {
    let state = { claims: [], ledger: [], access_log: [], repo_bindings: [], repo_credentials: [], project_registrations: [], idp_bindings: [], idp_credentials: [], access_tokens: [] };
    try {
      state = { ...state, ...JSON.parse(await readFile(file, "utf8")) };
    } catch {}
    if (!Array.isArray(state.access_tokens)) state.access_tokens = [];
    return new JsonlStore(file, state);
  }

  async persist() {
    this.persistSync();
  }

  persistSync() {
    const tmp = `${this.file}.tmp`;
    mkdirSync(path.dirname(this.file), { recursive: true });
    writeFileSync(tmp, JSON.stringify(this.state, null, 2));
    renameSync(tmp, this.file);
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

  putIdpBinding(binding) {
    const record = { defaultProject: null, boundBy: null, boundAt: null, lastError: null, ...binding, updatedAt: new Date().toISOString() };
    const existing = this.state.idp_bindings.find((b) => b.tenant === binding.tenant);
    if (existing) Object.assign(existing, record);
    else this.state.idp_bindings.push(record);
    return this.persist();
  }

  getIdpBinding(tenant) {
    return this.state.idp_bindings.find((b) => b.tenant === tenant) ?? null;
  }

  getIdpBindingByUrl(youtrackUrl) {
    return this.state.idp_bindings.find((b) => b.youtrackUrl === youtrackUrl) ?? null;
  }

  listIdpBindings() {
    return [...this.state.idp_bindings];
  }

  deleteIdpBinding(tenant) {
    this.state.idp_bindings = this.state.idp_bindings.filter((b) => b.tenant !== tenant);
    return this.persist();
  }

  putIdpCredential(tenant, { serviceTokenEnc }) {
    const existing = this.state.idp_credentials.find((c) => c.tenant === tenant);
    if (existing) Object.assign(existing, { serviceTokenEnc });
    else this.state.idp_credentials.push({ tenant, serviceTokenEnc, createdAt: new Date().toISOString() });
    return this.persist();
  }

  getIdpCredential(tenant) {
    const row = this.state.idp_credentials.find((c) => c.tenant === tenant) ?? null;
    return row ? { serviceTokenEnc: row.serviceTokenEnc } : null;
  }

  deleteIdpCredential(tenant) {
    this.state.idp_credentials = this.state.idp_credentials.filter((c) => c.tenant !== tenant);
    return this.persist();
  }

  putAccessToken(record) {
    const existing = this.state.access_tokens.find((token) => token.id === record.id);
    const value = {
      id: record.id, login: record.login, role: record.role, projects: [...record.projects],
      tokenHash: record.tokenHash, issuedAt: record.issuedAt, expiresAt: record.expiresAt ?? null,
      revokedAt: record.revokedAt ?? null, createdBy: record.createdBy ?? null,
    };
    if (existing) Object.assign(existing, value);
    else this.state.access_tokens.push(value);
    this.persistSync();
    return true;
  }

  getAccessTokenByHash(tokenHash) {
    return this.state.access_tokens.find((token) => token.tokenHash === tokenHash) ?? null;
  }

  listAccessTokens() {
    return this.state.access_tokens.map(({ tokenHash, ...metadata }) => metadata);
  }

  revokeAccessToken(id, revokedAt = new Date().toISOString()) {
    const token = this.state.access_tokens.find((entry) => entry.id === id);
    if (!token || token.revokedAt !== null) return false;
    token.revokedAt = revokedAt;
    this.persistSync();
    return true;
  }

  logAccess(entry) {
    this.state.access_log.push({ ts: new Date().toISOString(), ...entry });
    if (this.state.access_log.length > 10_000) this.state.access_log = this.state.access_log.slice(-10_000);
    return this.persist();
  }

  listAccess({ resultPrefix, limit = 50 } = {}) {
    return this.state.access_log
      .filter((entry) => typeof entry.result === "string" && entry.result.startsWith(resultPrefix))
      .slice(-limit)
      .reverse();
  }

  close() {}
}

/** Opens the sqlite driver when available, JSONL fallback otherwise. */
export async function createStore({ file } = {}) {
  if (!file) throw new Error("store file path is required");
  try {
    return await SqliteStore.open(file);
  } catch {
    return await JsonlStore.open(`${file}.json`);
  }
}
