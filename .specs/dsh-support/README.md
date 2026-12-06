# DeepSeek Harness support

Status: DRAFT

`omp-spec-kit` ships a separate DeepSeek Harness bundle that keeps the product's nine specification MCP tools, the `.specs` access gate, project selection, and guidance skills. The bundle uses DSH seams instead of the OMP extension or Claude Code hooks: an MCP client row, a `tools/pre-execute` policy, `agent/created` context, runtime skills, and interactive diagnostics.

The MCP server, the specification corpus, YouTrack, and all writes remain outside the bundle. The OMP and Claude Code payload is unchanged.

This draft records the intended contract and the evidence class required for release; it does not by itself prove that a release passed verification.
