# Non-functional Requirements

Status: DRAFT

## NFR-TRACE-1: Preserve cross-spec traceability
Each roadmap phase SHALL have at least one resolvable graph reference to a child functional requirement. Supporting specifications SHALL be marked as dependencies, not silently re-owned.

## NFR-DOMAIN-1: Keep child ownership local
The parent SHALL state outcomes and sequencing. Each child remains the source of truth for detailed behavior, acceptance, and verification.

## NFR-MAINTAINABILITY-1: Keep the design small and local
Any selected implementation SHALL use a small interface around behavior that varies, keep each host adapter at its native pre-execution seam, and avoid duplicated policy or a generic framework without evidence.

## NFR-USER-SCOPE-1: Keep generated setup out of checkouts
The parent outcome SHALL preserve user-level installation and the no-project-file invariant already owned by the child and repository-selection specification.