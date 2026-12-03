# Non-functional Requirements

Status: DRAFT

## NFR-SECURITY-1: Fail closed for scoped writes
For a specification-backed task, a missing or stale active-spec path list, unresolved targets, unsupported write operations, and failed path resolution SHALL block the affected agent operation. Path checks SHALL compare canonical path components and resolve the nearest existing ancestor for new targets. This hook boundary is not an OS sandbox.

## NFR-PRIVACY-1: Keep user data local
Payloads and settings stay in user configuration. Diagnostics do not reveal absolute home paths, credentials, raw tool payloads, or unrelated project identities.

## NFR-INTEGRITY-1: Preserve configuration
Reconciliation changes only owned entries and files, is idempotent, and does not overwrite or delete unmanaged settings.

## NFR-MAINTAINABILITY-1: One policy and thin adapters
One shared module owns active-spec path-scope decisions and stable reasons. Each host adapter only translates host events and renders decisions. Host syntax stays in adapters. Do not add a generic framework or inheritance hierarchy without a demonstrated need.

## NFR-COMPATIBILITY-1: Verify installed behavior
Each claimed capability is checked against a declared host version with the installed package and an isolated user profile. Documentation-only inspection is not proof of loading or pre-execution denial.

## NFR-USABILITY-1: Actionable denial
A concise, stable, bounded reason distinguishes out-of-scope path, missing task, unresolved target, missing MCP, and unsupported hook and gives the next step.

## NFR-PORTABILITY-1: Documented user locations
Resolve documented per-user locations for supported OS/harness combinations. Do not require administrator privileges or use the current project as fallback.