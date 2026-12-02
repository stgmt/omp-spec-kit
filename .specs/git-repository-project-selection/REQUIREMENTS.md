# Requirements

## Product requirements

- Identify the actual Git repository used by the current agent session, without requiring files in that repository.
- Route each hosted MCP operation to the uniquely matching active and authorized registry project; reject missing and ambiguous matches.
- Keep shared connection and optional repository-specific settings in the user configuration location; preserve unrelated agent configuration.
- Keep explicit per-call project and local transport semantics distinct from hosted Git-based selection.
- Prove the behavior through the real MCP boundary and installed host adapters, including multiple repositories and linked worktrees.
