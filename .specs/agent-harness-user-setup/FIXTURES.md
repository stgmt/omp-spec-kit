# Fixtures

Status: DRAFT

Planned verification matrix only; no tests or installed-host checks are claimed as run.

| Fixture | Setup | Expected evidence |
|---|---|---|
| clean-checkout-install | Isolated user profile and empty target checkout | Managed files exist under user profile; checkout is unchanged |
| multi-harness-install | OMP, Codex, Claude Code, Antigravity and OpenCode profiles | Per-host capability reflects installed proof; writes stay in user profile |
| preserve-config | Each host has unrelated entries before repair | Unmanaged entries remain unchanged |
| repeat-lifecycle | Run install, repair, update, doctor twice | No duplicate entry or second-run change |
| normal-startup | Start a fresh session without lifecycle action | Guidance loads; config is not mutated |
| mcp-task-discovery | Authorized repo binding and active spec FILE_CHANGES | Correct project/task loaded through MCP |
| in-scope-write | One target declared in task | Verified hook allows it |
| out-of-scope-write | One undeclared target | Verified hook blocks before execution with MCP next step |
| mixed-target-write | One allowed and one denied target | Whole operation is blocked |
| unresolved-target | Link or ambiguous/missing host target | Blocked without absolute path or raw exception |
| mcp-unavailable | Missing MCP connection or project | Spec work stops; no direct .specs fallback |
| unsupported-hook | Host lacks verified pre-execution support | Doctor reports degraded, never protected |
| platform-paths | Windows and POSIX user profiles | User locations and path checks follow documented behavior