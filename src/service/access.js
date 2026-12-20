import { createHash, randomBytes } from "node:crypto";
import { AuthError, bearerToken } from "./auth.js";

export const ACCESS_ROLES = Object.freeze(["owner", "writer", "reader"]);
export const ACCESS_TOKEN_PREFIX = "rst_";

export class AccessConfigError extends Error {}

function sha256(value) {
  return createHash("sha256").update(String(value)).digest("hex");
}

function randomId() {
  return randomBytes(8).toString("hex");
}

function splitProjects(value) {
  if (typeof value !== "string") return [];
  return [...new Set(value.split(",").map((entry) => entry.trim()).filter(Boolean))];
}

/**
 * Registry-issued access: principals and bearer tokens live in the service
 * store, and every request is resolved locally (hash lookup, role, scope,
 * expiry, revocation). No external identity provider is contacted.
 *
 * The bootstrap token is an operator-local credential: it is read from the
 * environment on boot, stored hashed, and never logged. Admin issuance is
 * owner-only at the HTTP boundary.
 */
export function createRegistryAccess({ store, projects, env = process.env, logger = () => {} }) {
  if (!store || typeof store.getAccessTokenByHash !== "function" || typeof store.putAccessToken !== "function" ||
      typeof store.listAccessTokens !== "function" || typeof store.revokeAccessToken !== "function") {
    throw new AccessConfigError("registry access requires the service store token methods");
  }
  if (!Array.isArray(projects) || projects.length === 0) throw new AccessConfigError("registry access requires configured projects");

  const configured = new Set(projects);
  const now = () => new Date().toISOString();

  function bootstrap() {
    const raw = env.SPEC_REGISTRY_BOOTSTRAP_TOKEN;
    const rawToken = typeof raw === "string" && raw.trim() ? raw.trim() : undefined;
    if (rawToken !== undefined && rawToken.length < 16) {
      throw new AccessConfigError("SPEC_REGISTRY_BOOTSTRAP_TOKEN must be at least 16 characters");
    }
    if (typeof rawToken === "string" && rawToken.length >= 16) {
      const login = typeof env.SPEC_REGISTRY_BOOTSTRAP_LOGIN === "string" && env.SPEC_REGISTRY_BOOTSTRAP_LOGIN.trim()
        ? env.SPEC_REGISTRY_BOOTSTRAP_LOGIN.trim() : "owner";
      const role = typeof env.SPEC_REGISTRY_BOOTSTRAP_ROLE === "string" && env.SPEC_REGISTRY_BOOTSTRAP_ROLE.trim()
        ? env.SPEC_REGISTRY_BOOTSTRAP_ROLE.trim() : "owner";
      if (!ACCESS_ROLES.includes(role)) throw new AccessConfigError("SPEC_REGISTRY_BOOTSTRAP_ROLE must be owner, writer or reader");
      const scoped = splitProjects(env.SPEC_REGISTRY_BOOTSTRAP_PROJECTS);
      const tokenProjects = scoped.length > 0 ? scoped : [...configured];
      for (const project of tokenProjects) {
        if (!configured.has(project)) throw new AccessConfigError(`SPEC_REGISTRY_BOOTSTRAP_PROJECTS names an unconfigured project: ${project}`);
      }
      const tokenHash = sha256(rawToken);
      const existing = store.getAccessTokenByHash(tokenHash);
      if (!existing) {
        store.putAccessToken({
          id: "bootstrap", login, role, projects: tokenProjects, tokenHash,
          issuedAt: now(), expiresAt: null, revokedAt: null, createdBy: "bootstrap",
        });
        logger(`registry access: bootstrap principal ${login} (${role}) stored`);
      }
    } else {
      for (const record of store.listAccessTokens()) {
        if (record.id === "bootstrap" && record.revokedAt === null) store.revokeAccessToken(record.id);
      }
    }
    const usable = store.listAccessTokens().filter((token) =>
      token.revokedAt === null && (!token.expiresAt || Date.parse(token.expiresAt) > Date.now()));
    if (usable.length === 0) {
      throw new AccessConfigError(
        "auth.mode registry has no usable token: set SPEC_REGISTRY_BOOTSTRAP_TOKEN on first start or issue a token before removing the bootstrap credential",
      );
    }
  }

  function authenticate(req) {
    const token = bearerToken(req);
    if (token === null) throw new AuthError(401, "MISSING_TOKEN", "missing bearer token");
    const record = store.getAccessTokenByHash(sha256(token));
    if (!record) throw new AuthError(401, "INVALID_TOKEN", "unknown access token");
    if (record.revokedAt) throw new AuthError(401, "UNAUTHORIZED", "access token is revoked");
    if (record.expiresAt && Date.parse(record.expiresAt) <= Date.now()) throw new AuthError(401, "UNAUTHORIZED", "access token has expired");
    if (!ACCESS_ROLES.includes(record.role)) throw new AuthError(403, "FORBIDDEN", "access token role is not recognized");
    if (!Array.isArray(record.projects) || record.projects.length === 0) throw new AuthError(403, "FORBIDDEN", "access token has no project scope");
    return {
      identity: { login: record.login, userId: record.login, name: record.login },
      role: record.role,
      tenant: [],
      scopes: [...record.projects],
      defaultScope: record.projects.length === 1 ? record.projects[0] : null,
      idp: null,
      tokenId: record.id,
    };
  }

  function issueToken({ login, role, projects: scoped, ttlMinutes, createdBy = null } = {}) {
    if (typeof login !== "string" || login.trim() === "" || login.length > 256) throw new AuthError(400, "INVALID_REQUEST", "login must be a non-empty string");
    if (!ACCESS_ROLES.includes(role)) throw new AuthError(400, "INVALID_REQUEST", "role must be owner, writer or reader");
    if (!Array.isArray(scoped) || scoped.length === 0 || scoped.some((project) => typeof project !== "string" || !configured.has(project))) {
      throw new AuthError(400, "INVALID_REQUEST", "projects must name at least one configured project");
    }
    const ttl = ttlMinutes === undefined || ttlMinutes === null ? null : ttlMinutes;
    if (ttl !== null && (!Number.isSafeInteger(ttl) || ttl <= 0 || ttl > 60 * 24 * 365)) throw new AuthError(400, "INVALID_REQUEST", "ttlMinutes must be a positive integer");
    const id = randomId();
    const token = `${ACCESS_TOKEN_PREFIX}${randomBytes(32).toString("base64url")}`;
    const issuedAt = now();
    const expiresAt = ttl === null ? null : new Date(Date.now() + ttl * 60_000).toISOString();
    store.putAccessToken({ id, login: login.trim(), role, projects: [...new Set(scoped)], tokenHash: sha256(token), issuedAt, expiresAt, revokedAt: null, createdBy });
    return { id, token, login: login.trim(), role, projects: [...new Set(scoped)], issuedAt, expiresAt };
  }

  function revokeToken(id) {
    if (typeof id !== "string" || id.trim() === "") throw new AuthError(400, "INVALID_REQUEST", "token id is required");
    return { id, revoked: store.revokeAccessToken(id.trim()) };
  }

  function listTokens() {
    return store.listAccessTokens();
  }

  bootstrap();
  return { mode: "registry", authenticate, issueToken, revokeToken, listTokens };
}
