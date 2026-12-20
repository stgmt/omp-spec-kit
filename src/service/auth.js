import { assignServiceErrorFields } from "./error-fields.js";

export class AuthError extends Error {
  constructor(status, code, message, extra = {}) {
    super(message);
    assignServiceErrorFields(this, "AuthError", status, code, extra);
    Object.assign(this, { ...extra, retryable: extra.retryable === true });
  }
}

export class AuthConfigError extends Error {}

export function bearerToken(req) {
  const header = req.headers?.authorization;
  if (typeof header !== "string" || !header.startsWith("Bearer ")) return null;
  return header.slice("Bearer ".length).trim() || null;
}

/** Config validation for the auth block; only registry-issued access is supported. */
export function parseAuthConfig(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new AuthConfigError("auth configuration is required; the service never runs unauthenticated");
  }
  if (raw.mode !== "registry") {
    throw new AuthConfigError(
      'auth.mode must be "registry"; YouTrack authentication is not part of the registry core',
    );
  }
  if (raw.youtrack !== undefined || raw.appBridge !== undefined || raw.roleGroups !== undefined) {
    throw new AuthConfigError("auth.mode registry does not accept YouTrack fields");
  }
  if (raw.projectAccess !== undefined && !["grants", "all"].includes(raw.projectAccess)) {
    throw new AuthConfigError('auth.projectAccess must be "grants" or "all"');
  }
  return raw.projectAccess === "all" ? { mode: "registry", projectAccess: "all" } : { mode: "registry" };
}
