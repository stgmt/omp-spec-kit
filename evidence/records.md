# Observed Codex MCP routing

Environment: Windows, Codex CLI 0.166.0, installed spec-kit guard, registry HTTP transport.

Before the fix, a nested context-mode call failed with SPEC_HOOK_FAILED: MCP call was not authorized. An unrelated MCP read with a stdio registry configuration failed with REGISTRY_TRANSPORT_INVALID. The two regression checks reproduced these failures against the original hook.

After the fix, node --test tests/codex/hook.test.mjs tests/unit/service/codex-loader.test.mjs tests/host-delivery.test.mjs reported 36 passing tests, 0 failures. The tests include an unrelated MCP call, an unrelated tool named spec_catalog, registry transport rejection, the retired spec-kit server, and a direct protected specification file read.

In new real Codex CLI code-mode sessions, context-mode ctx_execute with git --version succeeded in both workspaces. In the same sessions spec_registry spec_catalog without project arguments returned stgmt/tokenplan from E:\repos\tokenplan and stgmt/omp-spec-kit from E:\repos\omp-spec-kit; the executed calls contained the corresponding Git repository identity.

Independent node probe: direct guard decisions from the candidate source with isolated temporary Git workspaces; protocol deny envelopes from the installed guard with simulated Codex versions. These are isolated process observations, not live CLI sessions.
context-mode {"block":false}
other-colliding-name {"block":false}
other-preflight-name {"block":false}
shell-spec {"block":true,"reason":"RAW_SPEC_WRITE: use spec_patch with dryRun: true for preview or dryRun: false to apply"}
shell-normal {"block":false}
patch-spec {"block":true,"reason":"RAW_SPEC_WRITE: target=.specs/foo/foo.md use spec_patch with dryRun: true for preview or dryRun: false to apply"}
patch-normal {"block":false}
registry-bound {"block":false,"input":{"spec":"foo","operations":[],"project":"stgmt/alpha"}}
registry-explicit {"block":false}
registry-unbound {"block":true,"reason":"PROJECT_REQUIRED: this workspace has no usable Git origin. Configure a remote origin or pass project explicitly; use spec_repo bindings to inspect registered projects."}
retired-registry {"block":true,"reason":"UNREGISTERED_AUTHORING_CALL: use spec_patch with dryRun: true for preview or dryRun: false to apply"}
foreign-spec-read {"block":true,"reason":"SPEC_READ_REDIRECT: target=.specs/foo/foo.md use spec_documents(action: \"read\", spec: \"foo\", doc: \"foo.md\")"}
stdio-registry {"block":true,"reason":"REGISTRY_TRANSPORT_INVALID: mcp_servers.spec_registry must be a streamable HTTP server"}
stdio-other {"block":false}
toml-table {"url":"\"http://x/mcp\""}
rewrite-envelope {"hookSpecificOutput":{"hookEventName":"PreToolUse","permissionDecision":"allow","permissionDecisionReason":"omp-spec-kit attached this workspace's project","updatedInput":{"spec":"foo","project":"stgmt/alpha"}}}
modern-deny {"exit":0,"stdout":"{\"decision\":\"block\",\"reason\":\"RAW_SPEC_WRITE: use spec_patch with dryRun: true for preview or dryRun: false to apply\",\"hookSpecificOutput\":{\"hookEventName\":\"PreToolUse\",\"permissionDecision\":\"deny\",\"permissionDecisionReason\":\"RAW_SPEC_WRITE: use spec_patch with dryRun: true for preview or dryRun: false to apply\"}}","stderr":""}
legacy-deny {"exit":2,"stdout":"","stderr":"RAW_SPEC_WRITE: use spec_patch with dryRun: true for preview or dryRun: false to apply"}
Docker BDD: 8 scenarios passed, 69 steps passed. The release evidence identity suite passed 5 tests after the fixture refresh.

Codex 4.0.2 follow-up: independent process probe of the uncommitted candidate working tree, not base commit 5f59d5a; isolated temporary workspace and profile. At base commit 5f59d5a, an unqualified preflight hook call returned block false with no rewritten input.
The following output is from the uncommitted candidate working tree:
registry-bound {"block":false,"input":{"spec":"foo","operations":[],"gitRepository":"github.com/stgmt/alpha","project":"stgmt/alpha"}}
preflight-bound {"block":false,"input":{"gitRepository":"github.com/stgmt/alpha","project":"stgmt/alpha"}}
workspace-binding-preserved {"decision":{"block":false,"input":{"gitRepository":"github.com/stgmt/alpha","project":"stgmt/alpha"}},"remains":true}
preflight-unbound {"block":false}
bindings-unbound {"block":false}
Candidate installer built a 4.0.2 hook in an isolated profile. Its hook process attached Git identity and the project to catalog and preflight, and allowed context-mode, for both E:\repos\tokenplan and E:\repos\omp-spec-kit. After installation, two new real Codex CLI sessions independently reported successful calls to context-mode, catalog and preflight with the correct project in each workspace. The combined Codex, installer and project-ID test command reported 25 passing; the OMP, OpenCode and host-delivery tests reported 56 passing. Docker BDD reported 8 scenarios and 69 steps passed; the release evidence suite reported 5 passing.
