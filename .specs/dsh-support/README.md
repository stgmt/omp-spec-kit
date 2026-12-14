# DeepSeek Harness support

Status: DRAFT

Process-Model: required

The main `omp-spec-kit` package carries a DeepSeek Harness layer that keeps the product's nine specification MCP tools, the `.specs` access gate, project selection, and guidance skills. The bundle uses DSH seams instead of the OMP extension or Claude Code hooks: an MCP client row, a `tools/pre-execute` policy, `agent/created` context, runtime skills, and interactive diagnostics.

The layer is declared by `dsh.bundle.patch` and `engines.dsh` in the same package, so installing or updating `omp-spec-kit` into a DSH profile delivers the layer with the OMP/Claude payload. The MCP server, the specification corpus, and all writes remain outside the package. DSH resolves only a registry-issued bearer token; it never contacts YouTrack, and YouTrack or its connector being stopped does not affect DSH specification calls. The OMP and Claude Code payload is unchanged.

This draft records the intended contract and the evidence class required for release; it does not by itself prove that a release passed verification.

## Documents

[Stories](dsh-support-user-stories.feature) · [Use cases](dsh-support-use-cases.feature) · [Requirements](REQUIREMENTS.md) · [Functional requirements](FR.md) · [Non-functional requirements](NFR.md) · [Acceptance criteria](ACCEPTANCE_CRITERIA.md) · [Design](DESIGN.md) · [Process](dsh-support-process.bpmn) · [Tasks](TASKS.md) · [Schema](dsh-support_SCHEMA.md) · [Fixtures](FIXTURES.md) · [File plan](FILE_CHANGES.md) · [Research](RESEARCH.md) · [Changelog](CHANGELOG.md)

Local IDs become qualified outside this directory, for example `dsh-support:FR-1`.
