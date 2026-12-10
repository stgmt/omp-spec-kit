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
registry-bound {"block":false,"input":{"spec":"foo","operations":[],"project":"stgmt/alpha"}}
preflight-bound {"block":false,"input":{"project":"stgmt/alpha"}}
workspace-binding-preserved {"decision":{"block":false,"input":{"project":"stgmt/alpha"}},"remains":true}
preflight-unbound {"block":false}
bindings-unbound {"block":false}
Candidate installer built a 4.0.2 hook in an isolated profile. The earlier installed hook attached Git identity for catalog and preflight, and allowed context-mode, in both E:\repos\tokenplan and E:\repos\omp-spec-kit. A later candidate preserves the existing project-only envelope for a Git-bound preference; an unbound Git origin receives the Git identity. After installation, two new real Codex CLI sessions independently reported successful calls to context-mode, catalog and preflight with the correct project in each workspace. The combined Codex, installer and project-ID test command reported 25 passing; the OMP, OpenCode and host-delivery tests reported 56 passing. Docker BDD reported 8 scenarios and 69 steps passed; the release evidence suite reported 5 passing.

Additional measurements of the uncommitted candidate working tree and the currently installed PC guard (not observations of base commit 504b27c):
origin-only {"block":false,"input":{"gitRepository":"github.com/example/unbound"}}
scenario-authoring {"block":false} for a replace_document feature patch
malformed {"block":true,"reason":"SPEC_HOOK_FAILED: tool name is missing"}
setup-warning "SPEC_SETUP_REQUIRED: the omp-spec-kit plugin is installed but this workspace is not bound to a project.\nMissing: the registry MCP endpoint/token is not configured for this host."
allowed-process {"exit":0,"stdout":"","stderr":""}
injection-unavailable "PROJECT_INJECTION_UNAVAILABLE: this Codex build ignores PreToolUse updatedInput, so the hook cannot attach the workspace project.\nUse codex-cli >= 0.141.0, or pass the project explicitly on the call.\n"
installed imports: setup-warning.js setupWarning is a function; sessionstart.mjs warningForPayload is a function.
A real HTTP MCP service with two independently seeded repositories returned alpha-spec for github.com/example/alpha and beta-spec for github.com/example/beta, and returned GIT_REPOSITORY_NOT_FOUND for a mismatched project or unknown origin. An independent local stdio MCP call rejected gitRepository with GIT_REPOSITORY_ROUTING_UNSUPPORTED. The dispatch tests also refused unauthorized and ambiguous identities and limited listings to the selected authorized project.

Later candidate measurements after preserving existing project-only calls: registry-bound {"block":false,"input":{"spec":"foo","operations":[],"project":"stgmt/alpha"}}; preflight-bound {"block":false,"input":{"project":"stgmt/alpha"}}; origin-only {"block":false,"input":{"gitRepository":"github.com/example/unbound"}}.

Additional isolated process measurements on the uncommitted candidate working tree:
installer {"exit":0,"environmentLine":false,"builtEqualsInstalled":true,"bindingBesideWarning":true,"shimReexports":true}
configured-warning {"configured":true,"warning":""}
empty-project {"code":"INVALID_REQUEST","leaksSecret":false}
credential-identity {"code":"INVALID_REQUEST","leaksSecret":false}
A dispatcher extracted from commit 5f59d5a returned ok for a project-only catalog call and UNKNOWN_FIELD when gitRepository was also supplied; the current Git-bound hook probe emitted project only.

Further isolated measurements on the uncommitted candidate working tree:
owner-git-out-of-scope {"ok":false,"code":"PROJECT_NOT_ALLOWED","calls":0}
owner-diagnostic-no-git {"ok":true,"project":"stgmt/beta","calls":1}
service-error {"name":"AuthError","instance":true,"status":403,"code":"DENIED","retryable":true,"detail":"example"}
service-error {"name":"IdpError","instance":true,"status":403,"code":"DENIED","retryable":true,"detail":null}
service-error {"name":"RepoError","instance":true,"status":403,"code":"DENIED","retryable":true,"detail":null}
In a separate temporary source copy, the owner preflight test passed with the original code; removing the gitRepository guard caused that same selected test to fail with ERR_ASSERTION.
