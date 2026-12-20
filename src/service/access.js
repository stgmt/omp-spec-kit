import { createHash, randomBytes } from "node:crypto";
import { AuthError, bearerToken } from "./auth.js";

export const ACCESS_ROLES = Object.freeze(["owner", "writer", "reader"]);
export const ACCESS_TOKEN_PREFIX = "rst_";
const TOKEN_NEXT_ACTION = "Ask the registry owner to create or update your principal grant and issue a registry token (POST /access/principals, POST /access/tokens), set OMP_SPEC_REGISTRY_TOKEN in the host environment or credential store, then restart the host. Guide: docs/registry-access.md#owner-administration-api.";
const GRANT_NEXT_ACTION = "Ask the registry owner to update your principal's role and project scopes (POST /access/principals); existing tokens inherit the new grant immediately. Guide: docs/registry-access.md#owner-administration-api.";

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

function validateLogin(login) {
  if (typeof login !== "string" || login.trim() === "" || login.length > 256) {
    throw new AuthError(400, "INVALID_REQUEST", "login must be a non-empty string");
  }
  return login.trim();
}

function validateRole(role) {
  if (!ACCESS_ROLES.includes(role)) throw new AuthError(400, "INVALID_REQUEST", "role must be owner, writer or reader");
  return role;
}

function validateTtl(ttlMinutes) {
  const ttl = ttlMinutes === undefined || ttlMinutes === null ? null : ttlMinutes;
  if (ttl !== null && (!Number.isSafeInteger(ttl) || ttl <= 0 || ttl > 60 * 24 * 365)) {
    throw new AuthError(400, "INVALID_REQUEST", "ttlMinutes must be a positive integer");
  }
  return ttl;
}

/**
 * Registry-issued access: principals, grants and their hashed bearer tokens
 * live in the SQLite service store. Every request is resolved locally from
 * that store; role and project scopes are read from the principal at request
 * time, so a grant change applies to every token the principal holds.
 *
 * The bootstrap token is an operator-local credential supplied through the
 * environment. It is stored hashed and never logged; removing it revokes its
 * bootstrap record on the next start. Registry access is deliberately
 * SQLite-only: the JSONL fallback cannot carry durable auth state.
 */
export function createRegistryAccess({ store, projects, projectAccess = "grants", env = process.env, logger = () => {} }) {
  if (!["grants", "all"].includes(projectAccess)) {
    throw new AccessConfigError('projectAccess must be "grants" or "all"');
  }
  if (!store || store.driver !== "sqlite" ||
      typeof store.getAccessTokenByHash !== "function" || typeof store.putAccessToken !== "function" ||
      typeof store.getAccessToken !== "function" || typeof store.listAccessTokens !== "function" ||
      typeof store.revokeAccessToken !== "function" || typeof store.rotateAccessToken !== "function" || typeof store.getAccessPrincipal !== "function" ||
      typeof store.putAccessPrincipal !== "function" || typeof store.listAccessPrincipals !== "function" ||
      typeof store.revokeAccessPrincipal !== "function") {
    throw new AccessConfigError("registry-issued access requires the SQLite store; the JSONL fallback is not supported for auth.mode registry");
  }
  const projectList = () => {
    const value = typeof projects === "function" ? projects() : projects;
    if (!Array.isArray(value) || value.length === 0) throw new AccessConfigError("registry access requires configured projects");
    return value;
  };
  const configuredSet = () => new Set(projectList());
  projectList();
  const now = () => new Date().toISOString();

  function normalizeProjects(value) {
    const configured = configuredSet();
    if (!Array.isArray(value) || value.length === 0 || value.some((project) => typeof project !== "string" || !configured.has(project))) {
      throw new AuthError(400, "INVALID_REQUEST", "projects must name at least one configured project");
    }
    return [...new Set(value)];
  }

  function createPrincipal({ login, role, projects: scoped } = {}) {
    const name = validateLogin(login);
    validateRole(role);
    const normalizedProjects = normalizeProjects(scoped);
    const existing = store.getAccessPrincipal(name);
    const timestamp = now();
    store.putAccessPrincipal({
      login: name, role, projects: normalizedProjects,
      createdAt: existing?.createdAt ?? timestamp, updatedAt: timestamp, revokedAt: null,
    });
    return { login: name, role, projects: normalizedProjects, createdAt: existing?.createdAt ?? timestamp, updatedAt: timestamp, revokedAt: null };
  }

  function listPrincipals() {
    return store.listAccessPrincipals();
  }

  function revokePrincipal(login) {
    const name = validateLogin(login);
    return { login: name, ...store.revokeAccessPrincipal(name) };
  }

  function prepareToken(login, ttlMinutes, createdBy = null) {
    const name = validateLogin(login);
    const principal = store.getAccessPrincipal(name);
    if (!principal || principal.revokedAt) throw new AuthError(400, "INVALID_REQUEST", "principal is missing or revoked");
    validateRole(principal.role);
    const normalizedProjects = normalizeProjects(principal.projects);
    const ttl = validateTtl(ttlMinutes);
    const id = randomId();
    const token = `${ACCESS_TOKEN_PREFIX}${randomBytes(32).toString("base64url")}`;
    const issuedAt = now();
    const expiresAt = ttl === null ? null : new Date(Date.now() + ttl * 60_000).toISOString();
    return {
      record: {
      id, login: name, tokenHash: sha256(token),
      issuedAt, expiresAt, revokedAt: null, createdBy,
      },
      issued: { id, token, login: name, role: principal.role, projects: normalizedProjects, issuedAt, expiresAt },
    };
  }

  function bootstrap() {
    const raw = env.SPEC_REGISTRY_BOOTSTRAP_TOKEN;
    const rawToken = typeof raw === "string" && raw.trim() ? raw.trim() : undefined;
    if (rawToken !== undefined && rawToken.length < 16) {
      throw new AccessConfigError("SPEC_REGISTRY_BOOTSTRAP_TOKEN must be at least 16 characters");
    }
    if (rawToken !== undefined) {
      const login = typeof env.SPEC_REGISTRY_BOOTSTRAP_LOGIN === "string" && env.SPEC_REGISTRY_BOOTSTRAP_LOGIN.trim()
        ? env.SPEC_REGISTRY_BOOTSTRAP_LOGIN.trim() : "owner";
      const requestedRole = typeof env.SPEC_REGISTRY_BOOTSTRAP_ROLE === "string" && env.SPEC_REGISTRY_BOOTSTRAP_ROLE.trim()
        ? env.SPEC_REGISTRY_BOOTSTRAP_ROLE.trim() : "owner";
      if (requestedRole !== "owner") {
        throw new AccessConfigError("SPEC_REGISTRY_BOOTSTRAP_ROLE must be owner: the bootstrap principal is always an owner");
      }
      const role = "owner";
      const scoped = splitProjects(env.SPEC_REGISTRY_BOOTSTRAP_PROJECTS);
      const configured = configuredSet();
      const tokenProjects = scoped.length > 0 ? scoped : [...configured];
      for (const project of tokenProjects) {
        if (!configured.has(project)) throw new AccessConfigError(`SPEC_REGISTRY_BOOTSTRAP_PROJECTS names an unconfigured project: ${project}`);
      }
      const existingToken = store.getAccessTokenByHash(sha256(rawToken));
      if (!existingToken) {
        const existingPrincipal = store.getAccessPrincipal(login);
        if (!existingPrincipal) {
          store.putAccessPrincipal({
            login, role, projects: tokenProjects, createdAt: now(), updatedAt: now(), revokedAt: null,
          });
        } else if (!existingPrincipal.revokedAt) {
          store.putAccessPrincipal({
            login, role, projects: tokenProjects, createdAt: existingPrincipal.createdAt, updatedAt: now(), revokedAt: null,
          });
        }
        if (!store.getAccessPrincipal(login)?.revokedAt) {
          store.putAccessToken({
            id: "bootstrap", login, tokenHash: sha256(rawToken),
            issuedAt: now(), expiresAt: null, revokedAt: null, createdBy: "bootstrap",
          });
          logger(`registry access: bootstrap principal ${login} (${role}) stored`);
        }
      }
    } else {
      for (const record of store.listAccessTokens()) {
        if ((record.id === "bootstrap" || record.createdBy === "bootstrap") && record.revokedAt === null) store.revokeAccessToken(record.id);
      }
    }
    const usable = listTokens().filter((token) => {
      const principal = store.getAccessPrincipal(token.login);
      return principal !== null && !principal.revokedAt &&
        token.revokedAt === null &&
        ACCESS_ROLES.includes(principal.role) && Array.isArray(principal.projects) && principal.projects.length > 0 &&
        (!token.expiresAt || Date.parse(token.expiresAt) > Date.now());
    });
    if (usable.length === 0) {
      throw new AccessConfigError(
        "auth.mode registry has no usable token: set SPEC_REGISTRY_BOOTSTRAP_TOKEN on first start or issue a token before removing the bootstrap credential",
      );
    }
  }

  function authenticate(req) {
    const token = bearerToken(req);
    if (token === null) throw new AuthError(401, "MISSING_TOKEN", "missing bearer token", { nextAction: TOKEN_NEXT_ACTION });
    const record = store.getAccessTokenByHash(sha256(token));
    if (!record) throw new AuthError(401, "INVALID_TOKEN", "unknown access token", { nextAction: TOKEN_NEXT_ACTION });
    if (record.revokedAt) throw new AuthError(401, "UNAUTHORIZED", "access token is revoked", { nextAction: TOKEN_NEXT_ACTION });
    if (record.expiresAt && Date.parse(record.expiresAt) <= Date.now()) throw new AuthError(401, "UNAUTHORIZED", "access token has expired", { nextAction: TOKEN_NEXT_ACTION });
    const principal = store.getAccessPrincipal(record.login);
    if (!principal || principal.revokedAt) throw new AuthError(401, "UNAUTHORIZED", "principal is missing or revoked", { nextAction: TOKEN_NEXT_ACTION });
    if (!ACCESS_ROLES.includes(principal.role)) throw new AuthError(403, "FORBIDDEN", "principal role is not recognized", { nextAction: GRANT_NEXT_ACTION });
    const allProjects = projectAccess === "all";
    if (!allProjects && (!Array.isArray(principal.projects) || principal.projects.length === 0)) {
      throw new AuthError(403, "FORBIDDEN", "principal has no project scope", { nextAction: GRANT_NEXT_ACTION });
    }
    const scopes = allProjects ? projectList() : [...principal.projects];
    return {
      identity: { login: principal.login, userId: principal.login, name: principal.login },
      role: principal.role,
      scopes,
      defaultScope: scopes.length === 1 ? scopes[0] : null,
      tokenId: record.id,
    };
  }

  function issueToken({ login, ttlMinutes, createdBy = null } = {}) {
    const { record, issued } = prepareToken(login, ttlMinutes, createdBy);
    store.putAccessToken(record);
    return issued;
  }

  function revokeToken(id) {
    if (typeof id !== "string" || id.trim() === "") throw new AuthError(400, "INVALID_REQUEST", "token id is required");
    return { id, revoked: store.revokeAccessToken(id.trim()) };
  }

  function rotateToken(id, { ttlMinutes, createdBy = null } = {}) {
    if (typeof id !== "string" || id.trim() === "") throw new AuthError(400, "INVALID_REQUEST", "token id is required");
    const record = store.getAccessToken(id.trim());
    if (!record) throw new AuthError(400, "INVALID_REQUEST", "token id is unknown");
    if (record.revokedAt) throw new AuthError(400, "INVALID_REQUEST", "token is already revoked");
    const { record: replacement, issued } = prepareToken(record.login, ttlMinutes, createdBy);
    if (!store.rotateAccessToken(record.id, replacement)) throw new AuthError(400, "INVALID_REQUEST", "token is already revoked");
    return { rotatedFrom: record.id, ...issued };
  }

  function listTokens() {
    const principals = new Map(store.listAccessPrincipals().map((principal) => [principal.login, principal]));
    return store.listAccessTokens().map((token) => {
      const principal = principals.get(token.login) ?? null;
      return {
        id: token.id, login: token.login,
        role: principal?.role ?? null, projects: principal?.projects ?? null,
        issuedAt: token.issuedAt, expiresAt: token.expiresAt, revokedAt: token.revokedAt,
        createdBy: token.createdBy, principalRevoked: Boolean(principal?.revokedAt),
      };
    });
  }

  bootstrap();
  return {
    mode: "registry", authenticate,
    createPrincipal, listPrincipals, revokePrincipal,
    issueToken, listTokens, revokeToken, rotateToken,
  };
}
