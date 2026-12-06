# Requirements

## Product requirements

- Ship the DeepSeek Harness layer inside the main `omp-spec-kit` package so installing or updating the package composes that layer automatically, while the OMP/Claude behavior remains valid.
- Expose exactly nine specification tools through one external Streamable HTTP registry row, with credential-templated URL and token.
- Require explicit project context on every project-scoped spec call, because the host cannot rewrite logged arguments; publish the resolved binding as session context.
- Store bindings in the user's `~/.agents` tree, with read-only fallback to the upstream machine-wide configuration and the legacy repository record; never write binding artifacts into a repository.
- Block direct reads, writes, and shell access to `.specs` before execution with actionable policy denials; pass unrelated calls unchanged.
- Register the three package-owned skills at runtime with host-qualified tool names.
- Diagnose missing tools, credentials, and bindings through a durable log and interactive commands, while keeping headless profiles functional.
- Prove the package and installed behavior deterministically with byte verification and a stub-registry end-to-end test.
