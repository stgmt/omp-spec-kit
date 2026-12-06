# Non-functional Requirements

## NFR-SECURITY-1: Credential and specification-byte isolation

The registry token SHALL be resolved from the DSH credential store at connect time and SHALL NOT be written into the profile, diagnostics, logs, bindings, or repository. Direct reads and writes of specification bytes SHALL be denied before execution; only the server-side hash-checked `spec_patch` may change them. Project selection SHALL NOT silently fall back to another project when the workspace identity is missing, ambiguous, or unauthorized.

**Acceptance:** [AC-NFR-SECURITY-1.1](ACCEPTANCE_CRITERIA.md#ac-nfr-security-11-credential-and-byte-isolation)

## NFR-RELIABILITY-1: Fail-open diagnostics, fail-closed enforcement, atomic state

Setup diagnostics SHALL never block or fail agent creation. Gate and classifier failures SHALL deny. Binding writes SHALL use a temporary file, an exclusive lock, and an atomic replace; a stale lock SHALL time out with an actionable error. Generated copies and package verification SHALL be deterministic across Windows and POSIX line endings.

**Acceptance:** [AC-NFR-RELIABILITY-1.1](ACCEPTANCE_CRITERIA.md#ac-nfr-reliability-11-failure-and-state-semantics)

## NFR-COMPATIBILITY-1: DSH host contract without payload drift

The bundle SHALL target DeepSeek Harness `0.2.2-rc.5` or newer, use ESM and Node 22 or newer, and rely on `agent/created`, `tools/pre-execute`, `ctx.skills.register()`, and `ctx.commands.register()` as exposed by that host. It SHALL leave `plugins/omp-spec-kit` and the OMP/Claude marketplace payload byte-unchanged.

**Acceptance:** [AC-NFR-COMPATIBILITY-1.1](ACCEPTANCE_CRITERIA.md#ac-nfr-compatibility-11-host-contract)
