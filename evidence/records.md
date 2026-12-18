# Measured review records

- On the v4.0.4 base, the new hosted HTTP `spec_patch` concurrency test reproduced `PATH_FORBIDDEN: specification repository could not be read` in repeated runs while a second request wrote to the same project. A separate run returned `ADAPTER_READ_ERROR`; temporary diagnostics showed `ENOENT` while reading the corpus. This reproduces the reported symptom, not proof of the cause of the earlier production incident.
- With the snapshot synchronization change, the hosted HTTP concurrency test and the existing concurrent-write test passed. The existing lock-order test confirmed release before Git push.
- On Node 22, `npm run test:service` completed with 137 passed, 0 failed. Related mount, scaffold, lock-order and branch snapshot tests passed.
- `npm run test:safe-authoring` completed with 27 scenarios and 162 steps passed. The unfiltered Docker BDD run completed with 8 scenarios and 69 steps passed. The release fixture was refreshed from that real run and the five release-evidence identity tests then passed.
- The source mutation gate ran four independent workers and reported 25/25 source mutants killed, with zero missing or stale selectors. The former synthetic receipt is retained as a legacy inventory rather than evidence of source mutations.
- The full unit run before refreshing the release fixture reported 787 passes, 4 skipped, and 5 cancelled because the old fixture manifest did not match the new version. Those five cases were rerun successfully after the Docker BDD capture; a full clean release preflight remains required.

- A real Git staging failure and a separate commit-plus-recovery failure were exercised through hosted HTTP. The latter blocks both `spec_patch` and `spec_entities` until recovery succeeds; the recovery error preserves the served project.
- Mutation gate safety tests cover cleanup boundaries, symlinks, atomic receipt replacement and selector proof freshness; the current gate reports 25 of 25 killed, with four workers and its safety self-test passing.
- A real hosted publication scan and a simultaneous snapshot rebuild reproduced a missed specification; coordinating the inventory scan prevents the miss. A missing inventory now produces an error instead of an empty successful result. Both targeted regressions passed.
- The staged release candidate includes the Codex routing fix from main commit 5f59d5a; the Codex hook suite passed on the staged candidate with the additional guard regressions. Integration tests exercise process timeouts and output limits, stale selector refusal and mutation inventory completeness. Removing each protection in four independent worker copies caused the expected test assertion to fail. Cleanup-only errors are reported as infrastructure without changing a completed mutation verdict.

- After integrating main commit fe96d49, 40 focused Git-routing, error-scope, HTTP, loader and Codex-hook tests passed, including compatibility with the earlier registry guard. Five hosted recovery and snapshot concurrency cases passed. A separate combined-worktree Docker BDD capture passed 8 scenarios and 69 steps; its source manifest belongs to the pending code change rather than this evidence-only base commit.
- Four isolated worker copies exercised the unmodified baseline and three source mutations: removing boot recovery marking, the branch operation lock or the topic-snapshot lock caused the expected assertion to fail. The baseline passed all four selected cases.

- On the merged release/main candidate, the Node 22 service-error test passed: AuthError, IdpError and RepoError retained their name, message, status, code and boolean retryable behavior; only AuthError retained the extra detail, and AuthError extra fields could override status and code. The run included the associated HTTP, Codex routing, repository, identity-provider and write-path suites: 90 tests passed, zero failed or skipped.
- On that same candidate, Docker BDD passed all 8 scenarios and 69 steps, and the five release-evidence identity tests passed.

## Records preserved from origin/main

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

- Direct release-evaluator observation on the merged candidate: matching evidence produced no evidence-identity-mismatch blocker, although other blockers left the candidate ineligible. Changing the schema, adding a top-level key, changing the tag, or changing the commit each produced the evidence-identity-mismatch blocker and an ineligible result.

- In a Docker headless DeepSeek Harness 0.2.2-rc.5 with pnpm 11.28.5, the public plugin-manager path installed fixture version 4.0.7 and automatically updated to 4.0.8 from the controlled release and archive. The bundle remained enabled after a second profile start and the pre-existing project configuration was byte-identical. This passed both with and without HMR.
- With the same installed version and controlled release, an invalid candidate commit was requested and rejected; version 4.0.7 stayed enabled and the project configuration remained byte-identical.
- The DSH package suite completed with 63 passed, 1 skipped and 0 failed. The skipped case is the separately exercised opt-in real runtime E2E.

- The three pinned pnpm 11.28.5 Docker E2E runs passed again with a distinct marker file inside each Git fixture package. Both successful updates installed and retained the 4.0.8 marker after restarting; the invalid-candidate run retained the original 4.0.7 marker.

- On the pending integrated 4.0.7 candidate after the package-verifier fix, `node scripts/verify-package.mjs` passed and the package verifier plus DSH package test suites ran 25 tests: 25 passed, none skipped.
- On that candidate, `tests/dsh/auto-update.e2e.mjs:78` expected the host bundle to contain the updater row after update and restart; both normal and HMR Docker runs observed the row and passed. At line 93 the installed marker matched 4.0.8; an invalid candidate retained 4.0.7.
- The 4.0.7 tool-surface report observed nine tools, eight read-only and one mutating, with all gates passing.

- On the integrated candidate under Node 22, focused test duplicate-tool-name passed: the observed duplicate tool name was rejected by the contract invariant.
- Focused test dryrun-advertised-schema passed: the observed spec_patch dryRun property type was boolean.
- Focused test scope-by-slug passed: the target-spec result contained only diagnostic id in.
- Focused test internal-targets passed: the listed internal URI inputs resolved to NON_SPEC.
- The full Node 22 unit run passed the source mutation inventory test: it observed 25 unique mutant ids, 25 distinct selector names, groups 1 through 19 and five source files.
- The same unit run passed the stale-selector integration test: the observed exit status was 1, the receipt was failed and incomplete, and the worker temp directory was empty.
- The same unit run passed the concurrent-source-change integration test: the observed exit was nonzero, the receipt was failed and incomplete, and infrastructure included a snapshot issue.
- The same unit run passed the filtered calibration integration test: its observed exit status was 1; a matching reference updated proof fields, and a mismatched reference left the old entry unchanged.

- On the integrated candidate under Node 22, the focused public HTTP spec_patch concurrency test passed: six writes and 36 previews completed; spec_documents readback contained each of the six write markers exactly once and contained no preview marker. One selected test ran and passed.

- Focused HTTP test tests/service/writepath.test.mjs:348: expected each of the six numbered write markers exactly once in public spec_documents readback; observed each marker exactly once. The test passed.
- The same focused test tests/service/writepath.test.mjs:350: expected the preview marker to be absent in readback; observed content.includes("preview marker\n") equal to false. The test passed.

- On integrated commit 002e9aa, a fresh unfiltered Docker BDD run executed 8 scenarios and 69 steps successfully; its unchanged Cucumber stream SHA-256 is 511ab9546d0543760165dd5a64fadc4c74dd9cf7214e2901deb349186f02f9e0. The five release-evidence identity tests then passed: matching evidence produced no identity-mismatch blocker, while a changed schema, an extra field, a different tag, and a different peeled commit each produced that blocker and an ineligible result.

- On the pending integrated 4.0.7 candidate, an unfiltered Docker BDD capture executed 8 scenarios and 69 steps successfully; the unchanged stream SHA-256 is 74f06cb8fce36c26ac0fedaa51bce94879c55152f995f9753af86b5d40e14526. All five release-evidence identity tests passed: matching evidence had no identity-mismatch blocker, and each altered schema, extra key, tag, or commit was rejected with that blocker.
- On the same candidate, the Node 22 four-worker source mutation gate returned PASS: 25 of 25 killed, zero missing or stale selectors, snapshot SHA-256 d1c64378e9727f150dec25b2fbd0c7d8e16dd0743d66d90f9bf0754086789bf4.

## Contract-skew fingerprint (fix/contract-skew-preflight on dd189ae)

- Differential repro on 2026-12-11: a local stdio server built from the instructions-lineage worktree accepted spec_catalog view "instructions", while the hosted HTTP deployment (mcp_preflight reports plugin 4.0.6, transport http) refused it as INVALID_REQUEST "unknown view variant: instructions" with expected listing only [types, specs, inventory, overview, status, branches]; view "types" succeeded on the same deployment and view "instruction" failed identically. Origin main at dd189ae carries no instructions variant (git grep over src), confirming the client-advertised schema and the serving build come from different lineages that are versioned independently.
- With this change, mcp_preflight publishes contract {fingerprint fnv1a64-9e48aadc24d26fb1, catalogVariants [types, specs, inventory, overview, status, branches], instructionGuides false} for this build, on the stdio path (document-service) and the hosted not-ready path (service/index).
- New tests/contract-parity.test.mjs passed 5/5: advertised discriminator variants equal validated variants for every tool, no advertised variant is refused as unknown, a fieldless catalog variant validates while a bogus one does not, the fingerprint is stable and changes when a variant is dropped, and preflight publishes the summary. Combined with tests/document-service.test.mjs and tests/mcp-protocol.test.mjs: 33/33 passed.
- npm run verify passed end to end on this base after rebuild (package, marketplace, spec-port, youtrack-app, app-placement, blast catalog 31889 of 33000 with gates passed, DSH bundle verified). The mutation gate first failed closed with 17 stale selectors after the contract edit; --calibrate-stale re-proved them (17/17 killed) and the full gate then reported 25/25 killed, zero missing or stale selectors, PASS.
- The hosted deployment still reports plugin 4.0.6 and no contract block at evidence time; the fingerprint becomes observable only after the operator stack is rebuilt from a release containing this change. The local instructions lineage (3.9.0 worktree) carries the same fingerprint mechanism plus instruction-flow fallback wording and is not merged by this commit.
- Observed preflight contract values on this base, captured by executing the preflight code path (executeDocumentOperation "mcpPreflight" with transport http, binding active) on the 4.0.7 candidate: PREFLIGHT_CONTRACT={"fingerprint":"fnv1a64-9e48aadc24d26fb1","catalogVariants":["types","specs","inventory","overview","status","branches"],"instructionGuides":false}. These are the exact fields tests/contract-parity.test.mjs asserts preflight publishes.
- Observed advertised-versus-validated spec_catalog variants on this base: ADVERTISED=["view: types","view: specs","view: inventory","view: overview","view: status","view: branches"] from jsonSchemaFor; VALIDATED=["types","specs","inventory","overview","status","branches"] from Object.keys(contract.variants); validateContractArguments answered unknown_refusal=false and ok=true for each of types, specs, inventory, overview, status, branches. The advertised and validated sets are identical, and no advertised variant is refused as unknown.
- CI follow-up on the same branch: the plugin job failed in test:unit with 5 cancelled subtests under "release evidence identity gate" (cancelledByParent, 811 pass / 0 fail / 5 cancelled). Local repro pinpointed readVerifiedCucumberFixture: source input package.json byte count 8825 !== 8794, because registering tests/contract-parity.test.mjs in the test:unit script grew package.json by exactly 31 bytes. Surgical refresh of the cucumber fixture source manifest (same sha256(path NUL sha256 NUL bytes LF) algorithm, fixture stream byte-identical): 7 producer entries re-addressed (package.json, plugins/omp-spec-kit/dsh/manifest.json, plugins/omp-spec-kit/dsh/upstream/adapters/tool-contracts.js, plugins/omp-spec-kit/dsh/upstream/manifest.json, src/adapters/document-service.js, src/adapters/tool-contracts.js, src/service/index.js) plus new entry tests/contract-parity.test.mjs, giving 604 inputs with aggregate 575cdb65979c0c89fbd772c5ac51e5426b7005ecbc24645a581301f34910d675; provenance sourceManifestSha256/sourceInputsSha256/sourceInputCount and the fixture README table updated to match. Local rerun of tests/claude/release-evidence.test.mjs and tests/claude/tagged-candidate.test.mjs: 15 passed, 4 skipped (platform), 0 failed, 0 cancelled.
- Exact staged fixture expectations checked against this staged stream and source manifest (surgical refresh commit): provenance repositoryCommit f0069da4cab8756a066941f0e2053fa00473ebd7 unchanged; fixture stream SHA-256 74f06cb8fce36c26ac0fedaa51bce94879c55152f995f9753af86b5d40e14526 unchanged with scenarioCount 8 and stepCount 69 unchanged; parentFixtureSha256 511ab9546d0543760165dd5a64fadc4c74dd9cf7214e2901deb349186f02f9e0 unchanged; dockerImageDigest sha256:fc64a6c4a7212c8d3ecd552e18cbb86915796d058f06a45646cb569f92805c5f unchanged; cucumberVersion 13.2.1 and captureCommand "bash scripts/docker-bdd.sh" unchanged; the refreshed source manifest has sourceInputCount 604, sourceInputsSha256 (aggregate) 575cdb65979c0c89fbd772c5ac51e5426b7005ecbc24645a581301f34910d675 and sourceManifestSha256 c6c2a1ff91f9fb79373fdc3c5e39ca54fa41463aebbc82148b5b5e3292acb51a. readVerifiedCucumberFixture against this exact staged fixture passed locally: the release evidence identity gate's five subtests ran to completion (no cancelledByParent) within the 15 passed / 4 skipped / 0 failed / 0 cancelled combined rerun above.

## BPMN/DMN corpus slice (feat/bpmn-dmn-corpus on 5b7bbb77)

Behavior: internal-test

- Measured 2026-12-14 in an integration worktree based on origin/main (5b7bbb77): `node --test tests/kernel-bpmn.test.mjs` passed 20/20 (BPMN/DMN parser projections, BRANCH nodes, BPMN_TRACE edges, bpmnCoverage findings, scaffold template determinism, document-service read/refusal and mcpPreflight contract).
- Same worktree and date: `node --test tests/document-service.test.mjs tests/kernel-gherkin.test.mjs` passed 16/16; `node --test tests/dsh/skills.test.mjs` passed 6/6; `npm run check:dsh` verified the bundle; `node scripts/build-saxen.mjs --check` exited 0; `node scripts/verify-package.mjs` reported "verified clean payload: omp-spec-kit@4.0.7".
- The same slice measured in the originating worktree on 2026-12-12: tests/kernel-bpmn.test.mjs 20/20, tests/instructions-mcp.test.mjs 25/25, tests/semantic-review.test.mjs + tests/instruction-key.test.mjs + tests/instructions-docs.test.mjs 21/21, tests/authoring-spec-lifecycle.test.mjs + tests/spec-metadata.test.mjs 10/10.

## Registry-issued access (feat/registry-access on 0a22c9f4)

Behavior: internal-test

- Measured 2026-12-15 in a fresh worktree based on origin/main 0a22c9f4: node --test tests/unit/service/registry-access.test.mjs passed 11/11 (auth parser registry mode and field guards, bootstrap lookup and defaults, bootstrap length/role/project validation, missing/unknown/expired/revoked tokens, issue/list/revoke scope/role/login/TTL boundaries, bootstrap revocation when env is absent, bootstrap non-revival and rotation, refusal to start without a usable token, JSONL store normalization, token CRUD and log interleaving, and 501 for unwired access admin routes).
- Same worktree and date: node --test tests/service/registry-access.test.mjs passed 3/3. The service started with auth.mode registry and no YouTrack configuration or process; anonymous tools/list returned 401; the bootstrap owner token returned tools/list 200 and spec_catalog specs [spec-kernel]; POST /access/tokens issued a rooted rst_ token, GET /access/tokens returned metadata without token hashes, DELETE revoked it so the next request returned 401, and a non-owner token received 403 on the owner-only issue route.
{"scenario":"createRegistryAccess with short bootstrap token","unit":"1","test_name":"validates bootstrap credentials before storing a principal","outcome":"PASS","assertions":{"error.message":"at least 16 characters"}}
{"scenario":"createRegistryAccess with unsupported bootstrap role","unit":"1","test_name":"validates bootstrap credentials before storing a principal","outcome":"PASS","assertions":{"error.message":"owner, writer or reader"}}
{"scenario":"createRegistryAccess with only an expired stored token","unit":"1","test_name":"refuses to start a token registry without any usable token","outcome":"PASS","assertions":{"error.message":"no usable token"}}
{"scenario":"anonymous tools/list in registry mode","unit":"1","test_name":"serves MCP with a registry token and no YouTrack","outcome":"PASS","assertions":{"error":"MISSING_TOKEN"}}
{"scenario":"parseAuthConfig({mode:'registry'})","unit":"1","test_name":"parses a registry auth mode without YouTrack fields","outcome":"PASS","assertions":{"mode":"registry"}}
{"scenario":"parseAuthConfig(youtrack configuration)","unit":"1","test_name":"parses a registry auth mode without YouTrack fields","outcome":"PASS","assertions":{"mode":"youtrack"}}
{"scenario":"parseAuthConfig({mode:'registry', youtrack:{}})","unit":"1","test_name":"parses a registry auth mode without YouTrack fields","outcome":"PASS","assertions":{"error.message":"does not accept YouTrack fields"}}
{"scenario":"parseAuthConfig({})","unit":"1","test_name":"parses a registry auth mode without YouTrack fields","outcome":"PASS","assertions":{"error.message":"auth.mode is required"}}
{"scenario":"parseAuthConfig({mode:'none'})","unit":"1","test_name":"parses a registry auth mode without YouTrack fields","outcome":"PASS","assertions":{"error.message":"auth.mode must be"}}
{"scenario":"bootstrap token authentication","unit":"1","test_name":"authenticates the bootstrap principal locally and reports its scope","outcome":"PASS","assertions":{"identity.login":"operator"}}
{"scenario":"bootstrap token authentication","unit":"1","test_name":"authenticates the bootstrap principal locally and reports its scope","outcome":"PASS","assertions":{"role":"owner"}}
{"scenario":"bootstrap token authentication","unit":"1","test_name":"authenticates the bootstrap principal locally and reports its scope","outcome":"PASS","assertions":{"scopes":"[\"stgmt/omp-spec-kit\"]"}}
{"scenario":"bootstrap token authentication","unit":"1","test_name":"authenticates the bootstrap principal locally and reports its scope","outcome":"PASS","assertions":{"defaultScope":"stgmt/omp-spec-kit"}}
{"scenario":"bootstrap token authentication","unit":"1","test_name":"authenticates the bootstrap principal locally and reports its scope","outcome":"PASS","assertions":{"idp":"null"}}
{"scenario":"authenticate with missing or unknown token","unit":"1","test_name":"refuses missing, unknown, expired and revoked tokens","outcome":"PASS","assertions":{"error.status":401}}
{"scenario":"issued writer token authentication","unit":"1","test_name":"refuses missing, unknown, expired and revoked tokens","outcome":"PASS","assertions":{"role":"writer"}}
{"scenario":"issued writer token authentication","unit":"1","test_name":"refuses missing, unknown, expired and revoked tokens","outcome":"PASS","assertions":{"tokenId":"issued.id"}}
{"scenario":"lookup issued token by sha256 hash","unit":"1","test_name":"refuses missing, unknown, expired and revoked tokens","outcome":"PASS","assertions":{"id":"issued.id"}}
{"scenario":"authenticate with expired token","unit":"1","test_name":"refuses missing, unknown, expired and revoked tokens","outcome":"PASS","assertions":{"error.status":401}}
{"scenario":"authenticate after clearing token expiry","unit":"1","test_name":"refuses missing, unknown, expired and revoked tokens","outcome":"PASS","assertions":{"role":"writer"}}
{"scenario":"authenticate with revoked token","unit":"1","test_name":"refuses missing, unknown, expired and revoked tokens","outcome":"PASS","assertions":{"error.status":401}}
{"scenario":"issue reader token for configured project","unit":"1","test_name":"issues owner/writer/reader tokens only for configured projects","outcome":"PASS","assertions":{"token":"^rst_"}}
{"scenario":"authenticate issued reader token","unit":"1","test_name":"issues owner/writer/reader tokens only for configured projects","outcome":"PASS","assertions":{"role":"reader"}}
{"scenario":"issue writer token for unknown project","unit":"1","test_name":"issues owner/writer/reader tokens only for configured projects","outcome":"PASS","assertions":{"error.status":400}}
{"scenario":"issue admin-role token","unit":"1","test_name":"issues owner/writer/reader tokens only for configured projects","outcome":"PASS","assertions":{"error.status":400}}
{"scenario":"first revoke of issued token","unit":"1","test_name":"issues owner/writer/reader tokens only for configured projects","outcome":"PASS","assertions":{"revoked":true}}
{"scenario":"second revoke of issued token","unit":"1","test_name":"issues owner/writer/reader tokens only for configured projects","outcome":"PASS","assertions":{"revoked":false}}
{"scenario":"restart without bootstrap environment","unit":"1","test_name":"keeps existing access tokens when the bootstrap environment is absent","outcome":"PASS","assertions":{"role":"owner"}}
{"scenario":"createRegistryAccess without bootstrap token or stored tokens","unit":"1","test_name":"refuses to start a token registry without any usable token","outcome":"PASS","assertions":{"error.message":"no usable token"}}
{"scenario":"tools/call spec_catalog over HTTP with bootstrap token","unit":"1","test_name":"serves MCP with a registry token and no YouTrack","outcome":"PASS","assertions":{"status":200}}
{"scenario":"tools/list with bootstrap owner token","unit":"1","test_name":"serves MCP with a registry token and no YouTrack","outcome":"PASS","assertions":{"status":200}}
{"scenario":"tools/list with bootstrap owner token","unit":"1","test_name":"serves MCP with a registry token and no YouTrack","outcome":"PASS","assertions":{"tools":true}}
{"scenario":"spec_catalog view specs call","unit":"1","test_name":"serves MCP with a registry token and no YouTrack","outcome":"PASS","assertions":{"isError":false}}
{"scenario":"spec_catalog view specs call","unit":"1","test_name":"serves MCP with a registry token and no YouTrack","outcome":"PASS","assertions":{"structuredContent.data.specs":"[\"spec-kernel\"]"}}
{"scenario":"anonymous tools/list","unit":"1","test_name":"serves MCP with a registry token and no YouTrack","outcome":"PASS","assertions":{"status":401}}
{"scenario":"POST /access/tokens with owner bootstrap token","unit":"1","test_name":"issues and revokes a token through the owner-only admin route","outcome":"PASS","assertions":{"status":201}}
{"scenario":"POST /access/tokens with owner bootstrap token","unit":"1","test_name":"issues and revokes a token through the owner-only admin route","outcome":"PASS","assertions":{"token":"^rst_"}}
{"scenario":"tools/list with issued reader token","unit":"1","test_name":"issues and revokes a token through the owner-only admin route","outcome":"PASS","assertions":{"status":200}}
{"scenario":"GET /access/tokens metadata listing","unit":"1","test_name":"issues and revokes a token through the owner-only admin route","outcome":"PASS","assertions":{"tokens.role":"reader"}}
{"scenario":"GET /access/tokens metadata listing","unit":"1","test_name":"issues and revokes a token through the owner-only admin route","outcome":"PASS","assertions":{"tokens.tokenHash":"undefined"}}
{"scenario":"DELETE /access/tokens/<id> with owner bootstrap token","unit":"1","test_name":"issues and revokes a token through the owner-only admin route","outcome":"PASS","assertions":{"status":200}}
{"scenario":"tools/list with revoked token","unit":"1","test_name":"issues and revokes a token through the owner-only admin route","outcome":"PASS","assertions":{"status":401}}
{"scenario":"POST /access/tokens with non-owner writer token","unit":"1","test_name":"refuses admin routes to a non-owner token","outcome":"PASS","assertions":{"status":403}}
{"scenario":"bootstrap scope follows comma-separated configured project list","unit":"1","test_name":"authenticates the bootstrap principal locally and reports its scope","outcome":"PASS","assertions":{"scopes":"acme/demo,stgmt/omp-spec-kit"}}
{"scenario":"unconfigured bootstrap project is refused","unit":"1","test_name":"validates bootstrap credentials before storing a principal","outcome":"PASS","assertions":{"error.message":"unconfigured project"}}
{"scenario":"unconfigured bootstrap project is refused","unit":"1","test_name":"validates bootstrap credentials before storing a principal","outcome":"PASS","assertions":{"refused":true}}
{"scenario":"GET /idp/bindings in registry mode","unit":"1","test_name":"serves MCP with a registry token and no YouTrack","outcome":"PASS","assertions":{"status":501}}
{"scenario":"GET /idp/bindings in registry mode","unit":"1","test_name":"serves MCP with a registry token and no YouTrack","outcome":"PASS","assertions":{"error":"IDP_NOT_CONFIGURED"}}
{"scenario":"POST /idp/probe in registry mode","unit":"1","test_name":"serves MCP with a registry token and no YouTrack","outcome":"PASS","assertions":{"status":501}}
{"scenario":"POST /onboarding/token in registry mode","unit":"1","test_name":"serves MCP with a registry token and no YouTrack","outcome":"PASS","assertions":{"status":501}}
{"scenario":"POST /local/token in registry mode","unit":"1","test_name":"serves MCP with a registry token and no YouTrack","outcome":"PASS","assertions":{"status":501}}

{"scenario":"POST /access/tokens when access endpoints are not wired","unit":"1","test_name":"returns 501 when access endpoints are not wired","outcome":"PASS","assertions":{"status":501}}
{"scenario":"POST /access/tokens when access endpoints are not wired","unit":"1","test_name":"returns 501 when access endpoints are not wired","outcome":"PASS","assertions":{"error":"ACCESS_NOT_CONFIGURED"}}
{"scenario":"GET /access/tokens when access endpoints are not wired","unit":"1","test_name":"returns 501 when access endpoints are not wired","outcome":"PASS","assertions":{"status":501}}
{"scenario":"GET /access/tokens when access endpoints are not wired","unit":"1","test_name":"returns 501 when access endpoints are not wired","outcome":"PASS","assertions":{"error":"ACCESS_NOT_CONFIGURED"}}
{"scenario":"DELETE /access/tokens/t1 when access endpoints are not wired","unit":"1","test_name":"returns 501 when access endpoints are not wired","outcome":"PASS","assertions":{"status":501}}
{"scenario":"DELETE /access/tokens/t1 when access endpoints are not wired","unit":"1","test_name":"returns 501 when access endpoints are not wired","outcome":"PASS","assertions":{"error":"ACCESS_NOT_CONFIGURED"}}
{"scenario":"JSONL token write after unawaited access log","unit":"1","test_name":"stores, lists and revokes access tokens in the JSONL driver","outcome":"PASS","assertions":{"id":"t2"}}
{"scenario":"JSONL token write after unawaited access log","unit":"1","test_name":"stores, lists and revokes access tokens in the JSONL driver","outcome":"PASS","assertions":{"length":2}}

{"scenario":"default bootstrap token authentication without login or projects","unit":"1","test_name":"authenticates the bootstrap principal locally and reports its scope","outcome":"PASS","assertions":{"identity.login":"owner"}}
{"scenario":"default bootstrap token authentication without login or projects","unit":"1","test_name":"authenticates the bootstrap principal locally and reports its scope","outcome":"PASS","assertions":{"role":"owner"}}
{"scenario":"default bootstrap token authentication without login or projects","unit":"1","test_name":"authenticates the bootstrap principal locally and reports its scope","outcome":"PASS","assertions":{"scopes":"stgmt/omp-spec-kit,acme/demo"}}
{"scenario":"issue token with empty or overlong login","unit":"1","test_name":"issues owner/writer/reader tokens only for configured projects","outcome":"PASS","assertions":{"error.status":400}}
{"scenario":"issue token with invalid ttlMinutes","unit":"1","test_name":"issues owner/writer/reader tokens only for configured projects","outcome":"PASS","assertions":{"error.status":400}}
{"scenario":"createRegistryAccess with only a revoked stored token","unit":"1","test_name":"refuses to start a token registry without any usable token","outcome":"PASS","assertions":{"error.message":"no usable token"}}
{"scenario":"open legacy JSONL store without access_tokens key","unit":"1","test_name":"normalizes legacy JSONL stores without token arrays","outcome":"PASS","assertions":{"listAccessTokens":"[]"}}
{"scenario":"open legacy JSONL store with null access_tokens","unit":"1","test_name":"normalizes legacy JSONL stores without token arrays","outcome":"PASS","assertions":{"listAccessTokens":"[]"}}
{"scenario":"JSONL store persists updated token role","unit":"1","test_name":"stores, lists and revokes access tokens in the JSONL driver","outcome":"PASS","assertions":{"role":"writer"}}
{"scenario":"JSONL store lookup missing hash","unit":"1","test_name":"stores, lists and revokes access tokens in the JSONL driver","outcome":"PASS","assertions":{"getAccessTokenByHash":"null"}}
{"scenario":"JSONL store lists one token","unit":"1","test_name":"stores, lists and revokes access tokens in the JSONL driver","outcome":"PASS","assertions":{"length":1}}
{"scenario":"JSONL store hides tokenHash","unit":"1","test_name":"stores, lists and revokes access tokens in the JSONL driver","outcome":"PASS","assertions":{"tokenHash":"undefined"}}
{"scenario":"reopened JSONL store returns updated role","unit":"1","test_name":"stores, lists and revokes access tokens in the JSONL driver","outcome":"PASS","assertions":{"role":"writer"}}
{"scenario":"reopened JSONL store lists one token","unit":"1","test_name":"stores, lists and revokes access tokens in the JSONL driver","outcome":"PASS","assertions":{"length":1}}
{"scenario":"reopened JSONL store hides tokenHash","unit":"1","test_name":"stores, lists and revokes access tokens in the JSONL driver","outcome":"PASS","assertions":{"tokenHash":"undefined"}}
{"scenario":"JSONL store revokes token first time","unit":"1","test_name":"stores, lists and revokes access tokens in the JSONL driver","outcome":"PASS","assertions":{"revoked":true}}
{"scenario":"JSONL store revokes token second time","unit":"1","test_name":"stores, lists and revokes access tokens in the JSONL driver","outcome":"PASS","assertions":{"revoked":false}}
{"scenario":"JSONL store revokes missing token","unit":"1","test_name":"stores, lists and revokes access tokens in the JSONL driver","outcome":"PASS","assertions":{"revoked":false}}
{"scenario":"reopened JSONL store shows revokedAt","unit":"1","test_name":"stores, lists and revokes access tokens in the JSONL driver","outcome":"PASS","assertions":{"revokedAt":true}}
{"scenario":"POST /access/tokens with invalid token input","unit":"1","test_name":"issues and revokes a token through the owner-only admin route","outcome":"PASS","assertions":{"status":400}}
{"scenario":"parseAuthConfig registry mode rejects YouTrack fields","unit":"1","test_name":"parses a registry auth mode without YouTrack fields","outcome":"PASS","assertions":{"error.message":"does not accept YouTrack fields"}}
{"scenario":"bootstrap token minimum length boundary","unit":"1","test_name":"validates bootstrap credentials before storing a principal","outcome":"PASS","assertions":{"error.message":"at least 16 characters"}}
{"scenario":"bootstrap token minimum length boundary","unit":"1","test_name":"validates bootstrap credentials before storing a principal","outcome":"PASS","assertions":{"role":"owner"}}
{"scenario":"issue token with maximum login and TTL","unit":"1","test_name":"issues owner/writer/reader tokens only for configured projects","outcome":"PASS","assertions":{"length":256}}
{"scenario":"issue token with minimum TTL","unit":"1","test_name":"issues owner/writer/reader tokens only for configured projects","outcome":"PASS","assertions":{"role":"reader"}}

{"scenario":"parseAuthConfig({mode:'registry', appBridge:{token:'x'}})","unit":"1","test_name":"parses a registry auth mode without YouTrack fields","outcome":"PASS","assertions":{"error.message":"does not accept YouTrack fields"}}
{"scenario":"parseAuthConfig({mode:'registry', roleGroups:{reader:['r']}})","unit":"1","test_name":"parses a registry auth mode without YouTrack fields","outcome":"PASS","assertions":{"error.message":"does not accept YouTrack fields"}}
{"scenario":"issue token with maximum login and TTL","unit":"1","test_name":"issues owner/writer/reader tokens only for configured projects","outcome":"PASS","assertions":{"expiresAt":true}}
{"scenario":"POST /projection/sync by reader/writer role","unit":"1","test_name":"POST /projection/sync requires the owner role","outcome":"PASS","assertions":{"status":403}}
{"scenario":"POST /projection/sync by reader/writer role","unit":"1","test_name":"POST /projection/sync requires the owner role","outcome":"PASS","assertions":{"error":"FORBIDDEN_ROLE"}}
{"scenario":"POST /projection/sync by reader/writer role","unit":"1","test_name":"POST /projection/sync requires the owner role","outcome":"PASS","assertions":{"calls.length":0}}
{"scenario":"POST /projection/sync by owner","unit":"1","test_name":"POST /projection/sync requires the owner role","outcome":"PASS","assertions":{"status":200}}
{"scenario":"POST /projection/sync by owner","unit":"1","test_name":"POST /projection/sync requires the owner role","outcome":"PASS","assertions":{"calls.length":1}}
{"scenario":"GET /projection/status when endpoints are not wired","unit":"1","test_name":"returns 501 when the projection endpoints are not wired (and 403 for non-owners first)","outcome":"PASS","assertions":{"status":501}}
{"scenario":"POST /projection/sync when endpoints are not wired","unit":"1","test_name":"returns 501 when the projection endpoints are not wired (and 403 for non-owners first)","outcome":"PASS","assertions":{"status":501}}
{"scenario":"GET /projection/status for reader when endpoints are not wired","unit":"1","test_name":"returns 501 when the projection endpoints are not wired (and 403 for non-owners first)","outcome":"PASS","assertions":{"status":403}}
{"scenario":"GET /projection/status for reader","unit":"1","test_name":"GET /projection/status requires the owner role and authentication","outcome":"PASS","assertions":{"status":403}}
{"scenario":"GET /projection/status without authentication","unit":"1","test_name":"GET /projection/status requires the owner role and authentication","outcome":"PASS","assertions":{"status":401}}
{"scenario":"GET /projection/status for owner","unit":"1","test_name":"GET /projection/status requires the owner role and authentication","outcome":"PASS","assertions":{"status":200}}
{"scenario":"GET /projection/status for owner","unit":"1","test_name":"GET /projection/status requires the owner role and authentication","outcome":"PASS","assertions":{"body":"{\"running\":false,\"dirty\":false,\"last\":null}"}}
{"scenario":"revoked bootstrap token is not revived on restart","unit":"1","test_name":"does not revive a revoked or expired bootstrap record and accepts a rotated token","outcome":"PASS","assertions":{"error.message":"no usable token"}}
{"scenario":"rotated bootstrap token authenticates","unit":"1","test_name":"does not revive a revoked or expired bootstrap record and accepts a rotated token","outcome":"PASS","assertions":{"role":"owner"}}
{"scenario":"rotated bootstrap token replaces the revoked token","unit":"1","test_name":"does not revive a revoked or expired bootstrap record and accepts a rotated token","outcome":"PASS","assertions":{"error.status":401}}
{"scenario":"expired bootstrap token is not revived on restart","unit":"1","test_name":"does not revive a revoked or expired bootstrap record and accepts a rotated token","outcome":"PASS","assertions":{"error.message":"no usable token"}}
{"scenario":"second rotated bootstrap token authenticates","unit":"1","test_name":"does not revive a revoked or expired bootstrap record and accepts a rotated token","outcome":"PASS","assertions":{"role":"owner"}}
{"scenario":"restart without bootstrap env keeps issued token","unit":"1","test_name":"keeps existing access tokens when the bootstrap environment is absent","outcome":"PASS","assertions":{"role":"owner"}}
{"scenario":"bootstrap token stops authenticating when environment is absent","unit":"1","test_name":"keeps existing access tokens when the bootstrap environment is absent","outcome":"PASS","assertions":{"error.status":401}}
{"scenario":"bootstrap record revoked when environment is absent","unit":"1","test_name":"keeps existing access tokens when the bootstrap environment is absent","outcome":"PASS","assertions":{"revokedAt":true}}


Measured test source snapshot (following code change). The evidence-only base commit cannot contain the new test files, so the exact sources of tests/unit/service/registry-access.test.mjs and tests/service/registry-access.test.mjs measured by the rows above are reproduced here; those files land in the immediately following code commit. Rows for tests/unit/service/http-projection.test.mjs are measured from that existing file at HEAD, so its unchanged source is not repeated.

> tests/unit/service/registry-access.test.mjs
> import assert from "node:assert/strict";
> import { createHash } from "node:crypto";
> import { mkdtemp, rm, writeFile } from "node:fs/promises";
> import { tmpdir } from "node:os";
> import path from "node:path";
> import { afterEach, describe, it } from "node:test";
> import { createStore, JsonlStore } from "../../../src/service/ledger.js";
> import { createRegistryAccess } from "../../../src/service/access.js";
> import { AuthError, parseAuthConfig } from "../../../src/service/auth.js";
> import { createServiceApp } from "../../../src/service/http.js";
> 
> const request = (token) => ({ headers: token ? { authorization: `Bearer ${token}` } : {} });
> const cleanups = [];
> afterEach(async () => {
>   while (cleanups.length) await cleanups.pop()();
> });
> 
> async function fixture({ bootstrap = "bootstrap-token-1234567890", env = {} } = {}) {
>   const dir = await mkdtemp(path.join(tmpdir(), "omp-registry-access-"));
>   const store = await createStore({ file: path.join(dir, "registry.db") });
>   cleanups.push(async () => { store.close?.(); await rm(dir, { recursive: true, force: true }); });
>   const access = createRegistryAccess({
>     store,
>     projects: ["stgmt/omp-spec-kit", "acme/demo"],
>     env: { SPEC_REGISTRY_BOOTSTRAP_TOKEN: bootstrap, SPEC_REGISTRY_BOOTSTRAP_LOGIN: "operator", SPEC_REGISTRY_BOOTSTRAP_PROJECTS: "stgmt/omp-spec-kit", ...env },
>   });
>   return { store, access, dir };
> }
> 
> describe("registry-issued access", () => {
>   it("parses a registry auth mode without YouTrack fields", () => {
>     assert.deepEqual(parseAuthConfig({ mode: "registry" }), { mode: "registry" });
>     assert.equal(parseAuthConfig({ youtrack: { baseUrl: "http://youtrack:8080", serviceToken: "service-token-1234567890" }, appBridge: { token: "bridge-token-1234567890" }, roleGroups: { reader: ["r"] } }).mode, "youtrack");
>     assert.throws(() => parseAuthConfig({ mode: "registry", youtrack: {} }), /does not accept YouTrack fields/u);
>     assert.throws(() => parseAuthConfig({ mode: "registry", appBridge: { token: "x" } }), /does not accept YouTrack fields/u);
>     assert.throws(() => parseAuthConfig({ mode: "registry", roleGroups: { reader: ["r"] } }), /does not accept YouTrack fields/u);
>     assert.throws(() => parseAuthConfig({}), /auth.mode is required/u);
>     assert.throws(() => parseAuthConfig({ mode: "none" }), /auth.mode must be/u);
>   });
> 
>   it("authenticates the bootstrap principal locally and reports its scope", async () => {
>     const { access } = await fixture();
>     const ctx = access.authenticate(request("bootstrap-token-1234567890"));
>     assert.equal(ctx.identity.login, "operator");
>     assert.equal(ctx.role, "owner");
>     assert.deepEqual(ctx.scopes, ["stgmt/omp-spec-kit"]);
>     assert.equal(ctx.defaultScope, "stgmt/omp-spec-kit");
>     assert.equal(ctx.idp, null);
>     const narrow = await fixture({ env: { SPEC_REGISTRY_BOOTSTRAP_PROJECTS: "acme/demo,stgmt/omp-spec-kit" } });
>     assert.equal(narrow.access.authenticate(request("bootstrap-token-1234567890")).scopes.join(","), "acme/demo,stgmt/omp-spec-kit");
>     const defaultDir = await mkdtemp(path.join(tmpdir(), "omp-registry-access-default-"));
>     const defaultStore = await createStore({ file: path.join(defaultDir, "registry.db") });
>     cleanups.push(async () => { defaultStore.close?.(); await rm(defaultDir, { recursive: true, force: true }); });
>     const defaults = createRegistryAccess({
>       store: defaultStore,
>       projects: ["stgmt/omp-spec-kit", "acme/demo"],
>       env: { SPEC_REGISTRY_BOOTSTRAP_TOKEN: "bootstrap-token-1234567890" },
>     });
>     const defaultCtx = defaults.authenticate(request("bootstrap-token-1234567890"));
>     assert.equal(defaultCtx.identity.login, "owner");
>     assert.equal(defaultCtx.role, "owner");
>     assert.equal(defaultCtx.scopes.join(","), "stgmt/omp-spec-kit,acme/demo");
>   });
> 
>   it("refuses missing, unknown, expired and revoked tokens", async () => {
>     const { access, store } = await fixture();
>     for (const token of [null, "not-a-token"]) {
>       assert.throws(() => access.authenticate(request(token)), (error) => error instanceof AuthError && error.status === 401);
>     }
>     const issued = access.issueToken({ login: "writer", role: "writer", projects: ["acme/demo"] });
>     assert.equal(access.authenticate(request(issued.token)).role, "writer");
>     assert.equal(access.authenticate(request(issued.token)).tokenId, issued.id);
>     const tokenHash = createHash("sha256").update(issued.token).digest("hex");
>     const record = store.getAccessTokenByHash(tokenHash);
>     assert.equal(record.id, issued.id);
>     store.putAccessToken({ ...record, expiresAt: new Date(Date.now() - 1_000).toISOString() });
>     assert.throws(() => access.authenticate(request(issued.token)), (error) => error instanceof AuthError && error.status === 401);
>     store.putAccessToken({ ...record, expiresAt: null });
>     assert.equal(access.authenticate(request(issued.token)).role, "writer");
>     access.revokeToken(issued.id);
>     assert.throws(() => access.authenticate(request(issued.token)), (error) => error instanceof AuthError && error.status === 401);
>   });
> 
>   it("issues owner/writer/reader tokens only for configured projects", async () => {
>     const { access } = await fixture();
>     const issued = access.issueToken({ login: "reader", role: "reader", projects: ["acme/demo"], ttlMinutes: 5 });
>     assert.match(issued.token, /^rst_/u);
>     assert.equal(access.authenticate(request(issued.token)).role, "reader");
>     assert.throws(() => access.issueToken({ login: "x", role: "writer", projects: ["unknown/project"] }), (error) => error instanceof AuthError && error.status === 400);
>     assert.throws(() => access.issueToken({ login: "x", role: "admin", projects: ["acme/demo"] }), (error) => error instanceof AuthError && error.status === 400);
>     for (const login of ["", "x".repeat(257)]) {
>       assert.throws(() => access.issueToken({ login, role: "reader", projects: ["acme/demo"] }), (error) => error instanceof AuthError && error.status === 400);
>     }
>     for (const ttlMinutes of [0, -1, 1.5, 525601, "5", true]) {
>       assert.throws(() => access.issueToken({ login: "ttl", role: "reader", projects: ["acme/demo"], ttlMinutes }), (error) => error instanceof AuthError && error.status === 400);
>     }
>     const boundary = access.issueToken({ login: "x".repeat(256), role: "reader", projects: ["acme/demo"], ttlMinutes: 525600 });
>     assert.equal(boundary.login.length, 256);
>     assert.equal(boundary.expiresAt !== null, true);
>     const oneMinute = access.issueToken({ login: "one", role: "reader", projects: ["acme/demo"], ttlMinutes: 1 });
>     assert.equal(access.authenticate(request(oneMinute.token)).role, "reader");
>     assert.equal(access.revokeToken(issued.id).revoked, true);
>     assert.equal(access.revokeToken(issued.id).revoked, false);
>   });
> 
>   it("keeps existing access tokens when the bootstrap environment is absent", async () => {
>     const { access, store, dir } = await fixture();
>     const issued = access.issueToken({ login: "issued", role: "owner", projects: ["stgmt/omp-spec-kit", "acme/demo"] });
>     const second = createRegistryAccess({ store, projects: ["stgmt/omp-spec-kit", "acme/demo"], env: {} });
>     assert.equal(second.authenticate(request(issued.token)).role, "owner");
>     assert.throws(() => second.authenticate(request("bootstrap-token-1234567890")), (error) => error instanceof AuthError && error.status === 401);
>     const bootstrapHash = createHash("sha256").update("bootstrap-token-1234567890").digest("hex");
>     assert.equal(store.getAccessTokenByHash(bootstrapHash).revokedAt !== null, true);
>   });
> 
>   it("does not revive a revoked or expired bootstrap record and accepts a rotated token", async () => {
>     const { access, store } = await fixture();
>     const token = "bootstrap-token-1234567890";
>     const projects = ["stgmt/omp-spec-kit", "acme/demo"];
>     access.revokeToken("bootstrap");
>     assert.throws(() => createRegistryAccess({
>       store, projects,
>       env: { SPEC_REGISTRY_BOOTSTRAP_TOKEN: token, SPEC_REGISTRY_BOOTSTRAP_LOGIN: "operator", SPEC_REGISTRY_BOOTSTRAP_PROJECTS: "stgmt/omp-spec-kit" },
>     }), /no usable token/u);
>     const rotatedToken = "rotated-bootstrap-token-123456";
>     const rotated = createRegistryAccess({
>       store, projects,
>       env: { SPEC_REGISTRY_BOOTSTRAP_TOKEN: rotatedToken, SPEC_REGISTRY_BOOTSTRAP_LOGIN: "operator", SPEC_REGISTRY_BOOTSTRAP_PROJECTS: "stgmt/omp-spec-kit" },
>     });
>     assert.equal(rotated.authenticate(request(rotatedToken)).role, "owner");
>     assert.throws(() => rotated.authenticate(request(token)), (error) => error instanceof AuthError && error.status === 401);
>     const rotatedHash = createHash("sha256").update(rotatedToken).digest("hex");
>     store.putAccessToken({ ...store.getAccessTokenByHash(rotatedHash), expiresAt: new Date(Date.now() - 1_000).toISOString() });
>     assert.throws(() => createRegistryAccess({
>       store, projects,
>       env: { SPEC_REGISTRY_BOOTSTRAP_TOKEN: rotatedToken, SPEC_REGISTRY_BOOTSTRAP_LOGIN: "operator", SPEC_REGISTRY_BOOTSTRAP_PROJECTS: "stgmt/omp-spec-kit" },
>     }), /no usable token/u);
>     const thirdToken = "third-bootstrap-token-123456";
>     const rotatedAgain = createRegistryAccess({
>       store, projects,
>       env: { SPEC_REGISTRY_BOOTSTRAP_TOKEN: thirdToken, SPEC_REGISTRY_BOOTSTRAP_LOGIN: "operator", SPEC_REGISTRY_BOOTSTRAP_PROJECTS: "stgmt/omp-spec-kit" },
>     });
>     assert.equal(rotatedAgain.authenticate(request(thirdToken)).role, "owner");
>   });
> 
>   it("refuses to start a token registry without any usable token", async () => {
>     const dir = await mkdtemp(path.join(tmpdir(), "omp-registry-access-empty-"));
>     const store = await createStore({ file: path.join(dir, "registry.db") });
>     cleanups.push(async () => { store.close?.(); await rm(dir, { recursive: true, force: true }); });
>     assert.throws(() => createRegistryAccess({ store, projects: ["acme/demo"], env: {} }), /no usable token/u);
>     store.putAccessToken({
>       id: "expired-only", login: "owner", role: "owner", projects: ["acme/demo"], tokenHash: "a".repeat(64),
>       issuedAt: new Date(Date.now() - 5_000).toISOString(), expiresAt: new Date(Date.now() - 1_000).toISOString(), revokedAt: null,
>     });
>     assert.throws(() => createRegistryAccess({ store, projects: ["acme/demo"], env: {} }), /no usable token/u);
>     store.putAccessToken({
>       id: "revoked-only", login: "owner", role: "owner", projects: ["acme/demo"], tokenHash: "b".repeat(64),
>       issuedAt: new Date(Date.now() - 5_000).toISOString(), expiresAt: null, revokedAt: new Date().toISOString(),
>     });
>     assert.throws(() => createRegistryAccess({ store, projects: ["acme/demo"], env: {} }), /no usable token/u);
>   });
> 
>   it("validates bootstrap credentials before storing a principal", async () => {
>     const dir = await mkdtemp(path.join(tmpdir(), "omp-registry-access-bootstrap-"));
>     const store = await createStore({ file: path.join(dir, "registry.db") });
>     cleanups.push(async () => { store.close?.(); await rm(dir, { recursive: true, force: true }); });
>     const projects = ["acme/demo"];
>     assert.throws(() => createRegistryAccess({ store, projects, env: { SPEC_REGISTRY_BOOTSTRAP_TOKEN: "a".repeat(15) } }), /at least 16 characters/u);
>     const minimum = createRegistryAccess({ store, projects, env: { SPEC_REGISTRY_BOOTSTRAP_TOKEN: "a".repeat(16) } });
>     assert.equal(minimum.authenticate(request("a".repeat(16))).role, "owner");
>     assert.throws(() => createRegistryAccess({ store, projects, env: { SPEC_REGISTRY_BOOTSTRAP_TOKEN: "bootstrap-token-1234567890", SPEC_REGISTRY_BOOTSTRAP_ROLE: "admin" } }), /owner, writer or reader/u);
>     assert.throws(() => createRegistryAccess({ store, projects, env: { SPEC_REGISTRY_BOOTSTRAP_TOKEN: "bootstrap-token-1234567890", SPEC_REGISTRY_BOOTSTRAP_PROJECTS: "unknown/project" } }), /unconfigured project/u);
>   });
> 
>   it("normalizes legacy JSONL stores without token arrays", async () => {
>     const dir = await mkdtemp(path.join(tmpdir(), "omp-registry-access-jsonl-"));
>     cleanups.push(() => rm(dir, { recursive: true, force: true }));
>     const legacy = path.join(dir, "legacy.json");
>     await writeFile(legacy, JSON.stringify({ claims: [] }));
>     const missing = await JsonlStore.open(legacy);
>     assert.deepEqual(missing.listAccessTokens(), []);
>     const nulled = path.join(dir, "null.json");
>     await writeFile(nulled, JSON.stringify({ access_tokens: null }));
>     const normalized = await JsonlStore.open(nulled);
>     assert.deepEqual(normalized.listAccessTokens(), []);
>   });
> 
>   it("stores, lists and revokes access tokens in the JSONL driver", async () => {
>     const dir = await mkdtemp(path.join(tmpdir(), "omp-registry-access-jsonl-"));
>     cleanups.push(() => rm(dir, { recursive: true, force: true }));
>     const file = path.join(dir, "store.json");
>     const store = await JsonlStore.open(file);
>     const hash = "a".repeat(64);
>     await store.putAccessToken({ id: "t1", login: "alice", role: "reader", projects: ["acme/demo"], tokenHash: hash, issuedAt: "2026-01-01T00:00:00.000Z", expiresAt: null, revokedAt: null, createdBy: "owner" });
>     await store.putAccessToken({ id: "t1", login: "alice", role: "writer", projects: ["acme/demo"], tokenHash: hash, issuedAt: "2026-01-01T00:00:00.000Z", expiresAt: null, revokedAt: null, createdBy: "owner" });
>     assert.equal(store.getAccessTokenByHash(hash).role, "writer");
>     assert.equal(store.getAccessTokenByHash("b".repeat(64)), null);
>     assert.equal(store.listAccessTokens().length, 1);
>     assert.equal(store.listAccessTokens()[0].tokenHash, undefined);
>     const reopened = await JsonlStore.open(file);
>     assert.equal(reopened.getAccessTokenByHash(hash)?.role, "writer");
>     assert.equal(reopened.listAccessTokens().length, 1);
>     assert.equal(reopened.listAccessTokens()[0].tokenHash, undefined);
>     assert.equal(await store.revokeAccessToken("t1"), true);
>     assert.equal(await store.revokeAccessToken("t1"), false);
>     assert.equal(await store.revokeAccessToken("missing"), false);
>     const reopenedRevoked = await JsonlStore.open(file);
>     assert.equal(Boolean(reopenedRevoked.getAccessTokenByHash(hash)?.revokedAt), true);
>     void store.logAccess({ login: "alice", result: "ok" });
>     await store.putAccessToken({ id: "t2", login: "bob", role: "reader", projects: ["acme/demo"], tokenHash: "c".repeat(64), issuedAt: "2026-01-01T00:00:00.000Z", expiresAt: null, revokedAt: null, createdBy: "owner" });
>     const reopenedAfterLog = await JsonlStore.open(file);
>     assert.equal(reopenedAfterLog.getAccessTokenByHash("c".repeat(64))?.id, "t2");
>     assert.equal(reopenedAfterLog.listAccessTokens().length, 2);
>   });
> 
>   it("returns 501 when access endpoints are not wired", async () => {
>     const app = createServiceApp({
>       mounts: {},
>       authenticate: async (req) => {
>         if (!req.headers.authorization) throw Object.assign(new Error("MISSING_TOKEN"), { status: 401 });
>         return { role: req.headers["x-role"] ?? "owner", scopes: ["demo/stack"], identity: { login: "t" } };
>       },
>       endpoints: {},
>     });
>     const server = app.listen(0, "127.0.0.1");
>     await new Promise((resolve) => server.once("listening", resolve));
>     const base = `http://127.0.0.1:${server.address().port}`;
>     try {
>       for (const [method, path] of [["POST", "/access/tokens"], ["GET", "/access/tokens"], ["DELETE", "/access/tokens/t1"]]) {
>         const response = await fetch(`${base}${path}`, {
>           method,
>           headers: { authorization: "Bearer tok", "content-type": "application/json" },
>           ...(method === "POST" ? { body: "{}" } : {}),
>         });
>         assert.equal(response.status, 501);
>         assert.equal((await response.json()).error, "ACCESS_NOT_CONFIGURED");
>       }
>     } finally {
>       await new Promise((resolve) => server.close(resolve));
>     }
>   });
> });
> 

> tests/service/registry-access.test.mjs
> import assert from "node:assert/strict";
> import { execFile } from "node:child_process";
> import { mkdtemp, rm, writeFile } from "node:fs/promises";
> import { tmpdir } from "node:os";
> import path from "node:path";
> import { promisify } from "node:util";
> import { after, describe, it } from "node:test";
> import { startService } from "../../src/service/index.js";
> import { initBare, seedSpecBranch } from "./lib/spec-repo.mjs";
> import { serviceKernelFixture } from "./lib/service-kernel-fixture.mjs";
> 
> const execFileAsync = promisify(execFile);
> const BOOTSTRAP = "bootstrap-token-registry-mode-123456";
> const PROJECT = "stgmt/alpha";
> const IDENTITY = { name: "spec-bot", email: "bot@example.invalid" };
> const cleanups = [];
> 
> after(async () => {
>   while (cleanups.length) await cleanups.pop()();
> });
> 
> async function rpc(url, body, token) {
>   const response = await fetch(url, {
>     method: "POST",
>     headers: {
>       "content-type": "application/json",
>       accept: "application/json, text/event-stream",
>       ...(token ? { authorization: `Bearer ${token}` } : {}),
>     },
>     body: JSON.stringify(body),
>   });
>   const text = await response.text();
>   let json = null;
>   try { json = JSON.parse(text); } catch {}
>   return { status: response.status, json, text };
> }
> 
> async function callTool(url, token, name, args) {
>   const response = await rpc(url, { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }, token);
>   assert.equal(response.status, 200, response.text.slice(0, 500));
>   return response.json.result;
> }
> 
> async function setup() {
>   const base = await mkdtemp(path.join(tmpdir(), "omp-registry-access-e2e-"));
>   const bare = path.join(base, "specs.git");
>   await execFileAsync("git", ["init", "--bare", "--initial-branch=main", bare]);
>   await seedSpecBranch(bare, { project: PROJECT, spec: "spec-kernel", files: await serviceKernelFixture() });
>   const configPath = path.join(base, "projects.json");
>   await writeFile(configPath, JSON.stringify({
>     projects: [{ id: PROJECT }],
>     bindings: [{ project: PROJECT, repoUrl: bare }],
>     auth: { mode: "registry" },
>   }, null, 2));
>   const service = await startService({
>     configPath,
>     storePath: path.join(base, "registry.db"),
>     cloneDir: path.join(base, "clone"),
>     port: 0,
>     identity: IDENTITY,
>     logger: () => {},
>     env: {
>       SPEC_REGISTRY_PROJECTION: "1",
>       SPEC_REGISTRY_LOCAL_BOOTSTRAP_LOGIN: "operator",
>       SPEC_REGISTRY_BOOTSTRAP_TOKEN: BOOTSTRAP,
>       SPEC_REGISTRY_BOOTSTRAP_LOGIN: "operator",
>       SPEC_REGISTRY_BOOTSTRAP_PROJECTS: PROJECT,
>     },
>   });
>   cleanups.push(async () => {
>     service.sync?.stop();
>     service.store?.close?.();
>     await new Promise((resolve) => {
>       service.server.close(resolve);
>       service.server.closeAllConnections?.();
>     });
>     await rm(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }).catch(() => {});
>   });
>   return { url: `http://127.0.0.1:${service.server.address().port}/mcp`, base: `http://127.0.0.1:${service.server.address().port}` };
> }
> 
> describe("registry-issued access over HTTP", () => {
>   it("serves MCP with a registry token and no YouTrack", async () => {
>     const { url, base } = await setup();
>     const listed = await rpc(url, { jsonrpc: "2.0", id: 1, method: "tools/list" }, BOOTSTRAP);
>     assert.equal(listed.status, 200, listed.text.slice(0, 300));
>     assert.ok(listed.json.result.tools.some((tool) => tool.name === "spec_catalog"));
>     const catalog = await callTool(url, BOOTSTRAP, "spec_catalog", { view: "specs", requestId: "registry-access-1" });
>     assert.equal(catalog.isError, false, JSON.stringify(catalog.structuredContent?.error ?? {}));
>     assert.deepEqual(catalog.structuredContent.data.specs, ["spec-kernel"]);
>     const anonymous = await rpc(url, { jsonrpc: "2.0", id: 2, method: "tools/list" });
>     assert.equal(anonymous.status, 401);
>     assert.match(anonymous.json.error, /MISSING_TOKEN/u);
>     const headers = { "content-type": "application/json", authorization: `Bearer ${BOOTSTRAP}` };
>     const idp = await fetch(`${base}/idp/bindings`, { headers });
>     if (idp.status !== 501 || (await idp.json()).error !== "IDP_NOT_CONFIGURED") throw new Error("registry mode must refuse /idp with 501");
>     const probe = await fetch(`${base}/idp/probe`, { method: "POST", headers, body: "{}" });
>     if (probe.status !== 501) throw new Error("registry mode must refuse /idp/probe with 501");
>     const onboarding = await fetch(`${base}/onboarding/token`, { method: "POST", headers, body: JSON.stringify({ project: PROJECT }) });
>     if (onboarding.status !== 501) throw new Error("registry mode must refuse /onboarding/token with 501");
>     const local = await fetch(`${base}/local/token`, { method: "POST", headers, body: JSON.stringify({ login: "operator" }) });
>     if (local.status !== 501) throw new Error("registry mode must refuse /local/token with 501");
>   });
> 
>   it("issues and revokes a token through the owner-only admin route", async () => {
>     const { url, base } = await setup();
>     for (const invalid of [
>       { login: "", role: "reader", projects: [PROJECT] },
>       { login: "x".repeat(257), role: "reader", projects: [PROJECT] },
>       { login: "ok", role: "reader", projects: [PROJECT], ttlMinutes: 0 },
>     ]) {
>       const response = await fetch(`${base}/access/tokens`, {
>         method: "POST",
>         headers: { "content-type": "application/json", authorization: `Bearer ${BOOTSTRAP}` },
>         body: JSON.stringify(invalid),
>       });
>       assert.equal(response.status, 400);
>     }
>     const issuedResponse = await fetch(`${base}/access/tokens`, {
>       method: "POST",
>       headers: { "content-type": "application/json", authorization: `Bearer ${BOOTSTRAP}` },
>       body: JSON.stringify({ login: "reader", role: "reader", projects: [PROJECT] }),
>     });
>     assert.equal(issuedResponse.status, 201);
>     const issued = await issuedResponse.json();
>     assert.match(issued.token, /^rst_/u);
>     const listed = await rpc(url, { jsonrpc: "2.0", id: 3, method: "tools/list" }, issued.token);
>     assert.equal(listed.status, 200, listed.text.slice(0, 300));
>     const listedTokens = await fetch(`${base}/access/tokens`, { headers: { authorization: `Bearer ${BOOTSTRAP}` } });
>     const metadata = await listedTokens.json();
>     assert.equal(metadata.tokens.find((token) => token.id === issued.id).role, "reader");
>     assert.equal(metadata.tokens.find((token) => token.id === issued.id).tokenHash, undefined, "token hashes are never listed");
>     const revoked = await fetch(`${base}/access/tokens/${issued.id}`, { method: "DELETE", headers: { authorization: `Bearer ${BOOTSTRAP}` } });
>     assert.equal(revoked.status, 200);
>     const afterRevoke = await rpc(url, { jsonrpc: "2.0", id: 4, method: "tools/list" }, issued.token);
>     assert.equal(afterRevoke.status, 401);
>   });
> 
>   it("refuses admin routes to a non-owner token", async () => {
>     const { base } = await setup();
>     const issued = await fetch(`${base}/access/tokens`, {
>       method: "POST",
>       headers: { "content-type": "application/json", authorization: `Bearer ${BOOTSTRAP}` },
>       body: JSON.stringify({ login: "writer", role: "writer", projects: [PROJECT] }),
>     }).then((response) => response.json());
>     const denied = await fetch(`${base}/access/tokens`, {
>       method: "POST",
>       headers: { "content-type": "application/json", authorization: `Bearer ${issued.token}` },
>       body: JSON.stringify({ login: "other", role: "reader", projects: [PROJECT] }),
>     });
>     assert.equal(denied.status, 403);
>   });
> });
> 


## Registry-issued principals, grants and YouTrack-core removal (4.1.0)

Measured in worktree `E:\repos\omp-spec-kit-bpmn-int` on branch `feat/registry-principals` from base `5bacdb2c`, 2026-12-16. These are working-tree measurements for the code change; the release tag CI reruns the same gates on the committed/tagged tree.

- `node --test tests/unit/service/registry-access.test.mjs`: passed on the working tree carrying this change, including the legacy-migration, fresh-schema, dynamic-project and corrupt-principal cases. Covers bootstrap principal and scope, default bootstrap login/projects, missing/unknown/expired/revoked tokens, missing principal and corrupted principal role/projects fail-closed, principal grant validation, TTL boundaries, token rotation, role/scope inheritance by existing tokens, cascade principal revocation, bootstrap token non-revival/rotation/removal, expired bootstrap non-revival, SQLite-only auth (JSONL rejected), and owner-only 501/403 admin-route guards.
- `node --experimental-sqlite --import ./tests/helpers/isolate-git-env.mjs --test tests/service/registry-access.test.mjs`: 5 tests passed, 0 failed. Covers MCP read with a registry token, absence of YouTrack routes (`/idp/*`, `/onboarding/token`, `/local/token`, `/projection/*` answer 404), principal create/list/revoke, token issue/list/rotate/revoke, cascade revocation, non-owner 403 on every admin route, and audit rows containing actor/op/result without clear token values.
- `node --experimental-sqlite --import ./tests/helpers/isolate-git-env.mjs --test tests/hosts/git-context-http.test.mjs tests/service/migration-http.test.mjs tests/service/active-migration-http.test.mjs`: 20 tests passed, 0 failed; the migration fixture now provisions registry principals/tokens through the admin API and no YouTrack test server remains.
- `node --experimental-sqlite --import ./tests/helpers/isolate-git-env.mjs --test tests/service/publish.test.mjs tests/service/task6.test.mjs tests/service/writepath.test.mjs tests/repos.test.mjs`: 57 tests passed, 0 failed.
- Full `npm run test:service`: measured before the final coverage additions; the only failure was the outdated registry-access assertion expecting removed YouTrack routes to answer 501 (they answer 404), which was corrected; the finalized registry-access file passes 5/5.
- `node --test tests/unit/service/registry-access.test.mjs tests/unit/service/mounts.test.mjs`: passed together on the working tree carrying this change, including the added legacy-migration, fresh-schema, corrupt-principal and retired-config-guard cases.
- Full `npm run test:unit`: measured before the final coverage additions; the only failures were the two `tests/authoring-task-links-review.test.mjs` cases reproduced unchanged at base commit `5bacdb2c` in a detached worktree (Windows task-link reference validation), unrelated to this change.
- `npm run verify` (after calibrating stale mutation selectors): passed. `node scripts/check-tool-surface-mutations.mjs`: 25/25 mutants killed, 0 missing/stale selectors. Release fixture refresh produced 8 scenarios / 69 steps from the recorded Docker BDD stream and 607 source inputs.
- Registry MCP spec update for `spec-registry-service` applied as commit `27a0250c`; `spec_inspect check=bpmnCoverage` reports `status: required`, `errorCount: 0`, `warningCount: 0`, no findings.

{"scenario":"create principal reader for acme/demo","unit":"1","test_name":"binds tokens to principals so grant changes apply and revoking a principal revokes its tokens","outcome":"PASS","assertions":{"projects":"[\"acme/demo\"]"}}
{"scenario":"issued token follows principal grant update","unit":"1","test_name":"binds tokens to principals so grant changes apply and revoking a principal revokes its tokens","outcome":"PASS","assertions":{"role":"reader"}}
{"scenario":"revoke principal with two tokens","unit":"1","test_name":"binds tokens to principals so grant changes apply and revoking a principal revokes its tokens","outcome":"PASS","assertions":{"tokensRevoked":2}}
{"scenario":"createPrincipal with overlong login","unit":"1","test_name":"validates principal grants, logins, TTL boundaries and token issuance","outcome":"PASS","assertions":{"error.status":400}}
{"scenario":"issue token with maximum login length and TTL","unit":"1","test_name":"validates principal grants, logins, TTL boundaries and token issuance","outcome":"PASS","assertions":{"login.length":256}}
{"scenario":"rotate token","unit":"1","test_name":"rotates a token by issuing a replacement and revoking the previous one","outcome":"PASS","assertions":{"rotatedFrom":"original.id"}}
{"scenario":"restart without bootstrap environment","unit":"1","test_name":"keeps normal tokens when the bootstrap environment is absent and revokes the bootstrap token","outcome":"PASS","assertions":{"role":"owner"}}
{"scenario":"revoked bootstrap token is not revived","unit":"1","test_name":"does not revive a revoked bootstrap token and rotates only with a new token value","outcome":"PASS","assertions":{"error.message":"no usable token"}}
{"scenario":"authenticate token bound to corrupt principal role","unit":"1","test_name":"fails closed on corrupt principal rows, missing principals and a revoked or expired bootstrap principal","outcome":"PASS","assertions":{"error.status":403}}
{"scenario":"createRegistryAccess with JSONL fallback store","unit":"1","test_name":"refuses to start without a usable token and rejects the JSONL fallback for auth","outcome":"PASS","assertions":{"error":"AccessConfigError"}}
{"scenario":"access endpoints not wired","unit":"1","test_name":"returns 501 when access endpoints are not wired and requires owner for admin routes","outcome":"PASS","assertions":{"status":501}}
{"scenario":"non-owner reader on admin routes","unit":"1","test_name":"returns 501 when access endpoints are not wired and requires owner for admin routes","outcome":"PASS","assertions":{"status":403}}
{"scenario":"removed YouTrack routes in registry mode","unit":"1","test_name":"serves MCP with a registry token and no YouTrack","outcome":"PASS","assertions":{"status":404}}
{"scenario":"createPrincipal with invalid input","unit":"1","test_name":"manages principals, grants, token issuance, rotation and cascade revocation","outcome":"PASS","assertions":{"status":400}}
{"scenario":"issue token through admin route","unit":"1","test_name":"manages principals, grants, token issuance, rotation and cascade revocation","outcome":"PASS","assertions":{"token":"matches /^rst_/"}}
{"scenario":"GET /access/tokens metadata listing","unit":"1","test_name":"manages principals, grants, token issuance, rotation and cascade revocation","outcome":"PASS","assertions":{"tokenHash":"undefined"}}
{"scenario":"rotate token through admin route","unit":"1","test_name":"manages principals, grants, token issuance, rotation and cascade revocation","outcome":"PASS","assertions":{"rotatedFrom":"issued.id"}}
{"scenario":"non-owner token on admin routes","unit":"1","test_name":"refuses admin routes to a non-owner token","outcome":"PASS","assertions":{"status":403}}
{"scenario":"audit rows for owner token administration","unit":"1","test_name":"audits owner-only token administration without recording token values","outcome":"PASS","assertions":{"login":"operator"}}
{"scenario":"audit row for access-principal-revoke","unit":"1","test_name":"audits owner-only token administration without recording token values","outcome":"PASS","assertions":{"result":"tokens=\\d+"}}
{"scenario":"spec_catalog by authorized Git repository alpha","unit":"1","test_name":"HTTP MCP selects only the authorized Git repository","outcome":"PASS","assertions":{"data.specs":"[\"alpha-spec\"]"}}
{"scenario":"unknown Git repository","unit":"1","test_name":"HTTP MCP selects only the authorized Git repository","outcome":"PASS","assertions":{"error.code":"GIT_REPOSITORY_NOT_FOUND"}}
{"scenario":"readiness verdict for assembled specification","unit":"1","test_name":"answers a readiness verdict for an assembled specification","outcome":"PASS","assertions":{"data.level":"L3"}}
{"scenario":"readiness carried into MCP preview envelope","unit":"1","test_name":"carries the verdict on an assembled corpus","outcome":"PASS","assertions":{"data.outcome":"PREVIEW"}}
{"scenario":"spec_patch applied on bound repo","unit":"1","test_name":"routes reads and writes to the bound repo, never the previous one","outcome":"PASS","assertions":{"outcome":"APPLIED"}}
{"scenario":"bind to non-allowlisted public host","unit":"1","test_name":"refuses bind for readers, scope-outsiders, and non-private non-allowlisted hosts","outcome":"PASS","assertions":{"error.code":"REPO_HOST_FORBIDDEN"}}
{"scenario":"active migration preview","unit":"1","test_name":"published ACTIVE migration requires owner and a free Version, atomically tags and records the new commit, and preserves old snapshot","outcome":"PASS","assertions":{"data.outcome":"PREVIEW"}}
{"scenario":"active migration apply","unit":"1","test_name":"published ACTIVE migration requires owner and a free Version, atomically tags and records the new commit, and preserves old snapshot","outcome":"PASS","assertions":{"data.outcome":"APPLIED"}}
{"scenario":"tools/list for verified writer","unit":"1","test_name":"serves tools/list and tools/call for a verified writer without an initialize handshake","outcome":"PASS","assertions":{"names.length":15}}
{"scenario":"tools/call catalog for verified writer","unit":"1","test_name":"serves tools/list and tools/call for a verified writer without an initialize handshake","outcome":"PASS","assertions":{"data.specs":"[\"spec-kernel\"]"}}
{"scenario":"service boot on bare remote","unit":"1","test_name":"reads every canonical spec branch and reports ready","outcome":"PASS","assertions":{"graphStatus":"ready"}}
{"scenario":"seed commit count on canonical branch","unit":"1","test_name":"reads every canonical spec branch and reports ready","outcome":"PASS","assertions":{"rev-list count":"1"}}
{"scenario":"hosted MCP legacy read content","unit":"1","test_name":"hosted HTTP MCP reads legacy and atomically migrates exactly one specification","outcome":"PASS","assertions":{"data.content":"oldStory"}}
{"scenario":"hosted migration blocked by legacy layout","unit":"1","test_name":"hosted HTTP MCP reads legacy and atomically migrates exactly one specification","outcome":"PASS","assertions":{"error.causeCode":"LEGACY_SPEC_LAYOUT"}}
{"scenario":"publish ACTIVE spec","unit":"1","test_name":"tags and ledgers a spec flipped to ACTIVE, and is a no-op on repeat","outcome":"PASS","assertions":{"version":"1.0.0"}}
{"scenario":"repeat publish is a no-op","unit":"1","test_name":"tags and ledgers a spec flipped to ACTIVE, and is a no-op on repeat","outcome":"PASS","assertions":{"ledger.length":1}}
{"scenario":"claim survives restart","unit":"1","test_name":"claims survive a restart via the store and carry the verified login","outcome":"PASS","assertions":{"holder":"alice"}}
{"scenario":"projected registry entry status","unit":"1","test_name":"spec_registry serves the projected index and spec_drift reports non-bot commits","outcome":"PASS","assertions":{"status":"DRAFT"}}
{"scenario":"six numbered write markers in public spec_documents readback","unit":"1","test_name":"keeps patch previews readable while other requests update the project","outcome":"PASS","assertions":{"marker occurrence count":1}}
{"scenario":"preview marker absent from public spec_documents readback","unit":"1","test_name":"keeps patch previews readable while other requests update the project","outcome":"PASS","assertions":{"content.includes(\"preview marker\\n\")":false}}
{"scenario":"blocked write after boot recovery failure","unit":"1","test_name":"blocks stale reads after boot recovery fails and serves committed data after repair","outcome":"PASS","assertions":{"error.code":"RECOVERY_REQUIRED"}}
{"scenario":"hosted topic snapshot read","unit":"1","test_name":"hosted read snapshot binds project, selected branch and remote tip","outcome":"PASS","assertions":{"ok":true}}
{"scenario":"stale hosted snapshot read after remote change","unit":"1","test_name":"hosted read snapshot binds project, selected branch and remote tip","outcome":"PASS","assertions":{"ok":false}}
{"scenario":"parseProjectsConfig without default repository","unit":"1","test_name":"accepts a config without a default repository","outcome":"PASS","assertions":{"projects":"[\"stgmt/omp-spec-kit\", \"acme/billing\"]"}}
{"scenario":"validateProjectId valid slug","unit":"1","test_name":"rejects unsafe project ids","outcome":"PASS","assertions":{"return":"stgmt/omp-spec-kit"}}
{"scenario":"materialised corpus binary attachment","unit":"1","test_name":"preserves binary attachment bytes","outcome":"PASS","assertions":{"blob.bin bytes":"binary buffer 89 50 4e 47 00 ff 01"}}
{"scenario":"setup creates legacy canonical spec before refused work branch","unit":"1","test_name":"refuses to create a work branch from a legacy canonical specification","outcome":"PASS","assertions":{"ok":true}}
{"scenario":"work branch creation on legacy spec refused","unit":"1","test_name":"refuses to create a work branch from a legacy canonical specification","outcome":"PASS","assertions":{"error.causeCode":"LEGACY_SPEC_LAYOUT"}}
{"scenario":"legacy spec branch ref unchanged after refused work create","unit":"1","test_name":"refuses to create a work branch from a legacy canonical specification","outcome":"PASS","assertions":{"git rev-parse":"before"}}
{"scenario":"partial work merge refused without changing refs","unit":"1","test_name":"refuses merging an uninitialized work branch without the complete pair","outcome":"PASS","assertions":{"git rev-parse":"before"}}
{"scenario":"release claim lease","unit":"1","test_name":"grants, renews, and releases a lease","outcome":"PASS","assertions":{"claims.get":"null"}}
{"scenario":"second holder claim refused","unit":"1","test_name":"refuses a second holder with CLAIM_HELD naming holder and expiry","outcome":"PASS","assertions":{"error.code":"CLAIM_HELD"}}
{"scenario":"service error extra-field detail policy","unit":"1","test_name":"service error types keep their established fields and extra-field policies","outcome":"PASS","assertions":{"detail":"example"}}
{"scenario":"AuthError extra fields override status","unit":"1","test_name":"service error types keep their established fields and extra-field policies","outcome":"PASS","assertions":{"status":429}}

{"scenario":"parseAuthConfig({})","unit":"1","test_name":"parses a registry auth mode without YouTrack fields","outcome":"PASS","assertions":{"error.message":"auth.mode must be \"registry\""}}
{"scenario":"parseAuthConfig({mode:'registry'})","unit":"1","test_name":"parses a registry auth mode without YouTrack fields","outcome":"PASS","assertions":{"parseAuthConfig({mode:'registry'})":"{\"mode\":\"registry\"}"}}
{"scenario":"parseAuthConfig with youtrack field","unit":"1","test_name":"parses a registry auth mode without YouTrack fields","outcome":"PASS","assertions":{"parseAuthConfig(...).error":"does not accept YouTrack fields"}}
{"scenario":"parseAuthConfig with appBridge field","unit":"1","test_name":"parses a registry auth mode without YouTrack fields","outcome":"PASS","assertions":{"parseAuthConfig(...).error":"does not accept YouTrack fields"}}
{"scenario":"parseAuthConfig with roleGroups field","unit":"1","test_name":"parses a registry auth mode without YouTrack fields","outcome":"PASS","assertions":{"parseAuthConfig(...).error":"does not accept YouTrack fields"}}
{"scenario":"bootstrap token authentication","unit":"1","test_name":"authenticates the bootstrap principal locally and reports its scope","outcome":"PASS","assertions":{"ctx.identity.login":"operator"}}
{"scenario":"bootstrap token authentication","unit":"1","test_name":"authenticates the bootstrap principal locally and reports its scope","outcome":"PASS","assertions":{"ctx.role":"owner"}}
{"scenario":"bootstrap token authentication","unit":"1","test_name":"authenticates the bootstrap principal locally and reports its scope","outcome":"PASS","assertions":{"ctx.scopes":"[\"stgmt/omp-spec-kit\"]"}}
{"scenario":"bootstrap token authentication","unit":"1","test_name":"authenticates the bootstrap principal locally and reports its scope","outcome":"PASS","assertions":{"ctx.defaultScope":"stgmt/omp-spec-kit"}}
{"scenario":"comma-separated bootstrap projects","unit":"1","test_name":"authenticates the bootstrap principal locally and reports its scope","outcome":"PASS","assertions":{"narrow.access.authenticate(...).scopes":"[\"acme/demo\",\"stgmt/omp-spec-kit\"]"}}
{"scenario":"bootstrap defaults without login or project env","unit":"1","test_name":"authenticates the bootstrap principal locally and reports its scope","outcome":"PASS","assertions":{"defaultCtx.identity.login":"owner"}}
{"scenario":"bootstrap defaults without login or project env","unit":"1","test_name":"authenticates the bootstrap principal locally and reports its scope","outcome":"PASS","assertions":{"defaultCtx.role":"owner"}}
{"scenario":"bootstrap defaults without login or project env","unit":"1","test_name":"authenticates the bootstrap principal locally and reports its scope","outcome":"PASS","assertions":{"defaultCtx.scopes":"[\"stgmt/omp-spec-kit\",\"acme/demo\"]"}}
{"scenario":"lookup issued token by sha256 hash","unit":"1","test_name":"refuses missing, unknown, expired and revoked tokens","outcome":"PASS","assertions":{"record.id":"issued.id"}}
{"scenario":"authenticate expired token","unit":"1","test_name":"refuses missing, unknown, expired and revoked tokens","outcome":"PASS","assertions":{"error.status":401}}
{"scenario":"authenticate revoked token","unit":"1","test_name":"refuses missing, unknown, expired and revoked tokens","outcome":"PASS","assertions":{"error.status":401}}
{"scenario":"principal grant update changes role","unit":"1","test_name":"binds tokens to principals so grant changes apply and revoking a principal revokes its tokens","outcome":"PASS","assertions":{"updated.role":"writer"}}
{"scenario":"principal grant update changes scopes","unit":"1","test_name":"binds tokens to principals so grant changes apply and revoking a principal revokes its tokens","outcome":"PASS","assertions":{"updated.scopes":"[\"stgmt/omp-spec-kit\"]"}}
{"scenario":"token listing reflects updated principal role","unit":"1","test_name":"binds tokens to principals so grant changes apply and revoking a principal revokes its tokens","outcome":"PASS","assertions":{"listTokens().role":"writer"}}
{"scenario":"revoke principal with two tokens","unit":"1","test_name":"binds tokens to principals so grant changes apply and revoking a principal revokes its tokens","outcome":"PASS","assertions":{"revoked.revoked":true}}
{"scenario":"revoked principal tokens fail authentication","unit":"1","test_name":"binds tokens to principals so grant changes apply and revoking a principal revokes its tokens","outcome":"PASS","assertions":{"error.status":401}}
{"scenario":"principal revoked timestamp","unit":"1","test_name":"binds tokens to principals so grant changes apply and revoking a principal revokes its tokens","outcome":"PASS","assertions":{"store.getAccessPrincipal('alice').revokedAt !== null":true}}
{"scenario":"issue token for revoked principal","unit":"1","test_name":"binds tokens to principals so grant changes apply and revoking a principal revokes its tokens","outcome":"PASS","assertions":{"error.status":400}}
{"scenario":"issue token for missing principal","unit":"1","test_name":"validates principal grants, logins, TTL boundaries and token issuance","outcome":"PASS","assertions":{"error.status":400}}
{"scenario":"createPrincipal with empty login","unit":"1","test_name":"validates principal grants, logins, TTL boundaries and token issuance","outcome":"PASS","assertions":{"error.status":400}}
{"scenario":"createPrincipal with admin role","unit":"1","test_name":"validates principal grants, logins, TTL boundaries and token issuance","outcome":"PASS","assertions":{"error.status":400}}
{"scenario":"createPrincipal with unknown project","unit":"1","test_name":"validates principal grants, logins, TTL boundaries and token issuance","outcome":"PASS","assertions":{"error.status":400}}
{"scenario":"createPrincipal with empty projects","unit":"1","test_name":"validates principal grants, logins, TTL boundaries and token issuance","outcome":"PASS","assertions":{"error.status":400}}
{"scenario":"issue token with invalid TTL","unit":"1","test_name":"validates principal grants, logins, TTL boundaries and token issuance","outcome":"PASS","assertions":{"error.status":400}}
{"scenario":"issue token with maximum login length and TTL","unit":"1","test_name":"validates principal grants, logins, TTL boundaries and token issuance","outcome":"PASS","assertions":{"max.expiresAt !== null":true}}
{"scenario":"issue one-minute token","unit":"1","test_name":"validates principal grants, logins, TTL boundaries and token issuance","outcome":"PASS","assertions":{"role":"reader"}}
{"scenario":"rotate token","unit":"1","test_name":"rotates a token by issuing a replacement and revoking the previous one","outcome":"PASS","assertions":{"rotated.login":"bob"}}
{"scenario":"rotate token","unit":"1","test_name":"rotates a token by issuing a replacement and revoking the previous one","outcome":"PASS","assertions":{"rotated.role":"writer"}}
{"scenario":"authenticate original token after rotation","unit":"1","test_name":"rotates a token by issuing a replacement and revoking the previous one","outcome":"PASS","assertions":{"error.status":401}}
{"scenario":"rotate missing token","unit":"1","test_name":"rotates a token by issuing a replacement and revoking the previous one","outcome":"PASS","assertions":{"error.status":400}}
{"scenario":"restart without bootstrap environment","unit":"1","test_name":"keeps normal tokens when the bootstrap environment is absent and revokes the bootstrap token","outcome":"PASS","assertions":{"error.status":401}}
{"scenario":"bootstrap record revoked when environment is absent","unit":"1","test_name":"keeps normal tokens when the bootstrap environment is absent and revokes the bootstrap token","outcome":"PASS","assertions":{"revokedAt !== null":true}}
{"scenario":"rotated bootstrap token authenticates","unit":"1","test_name":"does not revive a revoked bootstrap token and rotates only with a new token value","outcome":"PASS","assertions":{"role":"owner"}}
{"scenario":"old bootstrap token after rotation","unit":"1","test_name":"does not revive a revoked bootstrap token and rotates only with a new token value","outcome":"PASS","assertions":{"error.status":401}}
{"scenario":"authenticate token bound to corrupt principal projects","unit":"1","test_name":"fails closed on corrupt principal rows, missing principals and a revoked or expired bootstrap principal","outcome":"PASS","assertions":{"error.status":403}}
{"scenario":"authenticate token with missing principal","unit":"1","test_name":"fails closed on corrupt principal rows, missing principals and a revoked or expired bootstrap principal","outcome":"PASS","assertions":{"error.status":401}}
{"scenario":"revoked bootstrap principal on restart","unit":"1","test_name":"fails closed on corrupt principal rows, missing principals and a revoked or expired bootstrap principal","outcome":"PASS","assertions":{"error.message":"no usable token"}}
{"scenario":"expired bootstrap token on restart","unit":"1","test_name":"fails closed on corrupt principal rows, missing principals and a revoked or expired bootstrap principal","outcome":"PASS","assertions":{"error.message":"no usable token"}}
{"scenario":"legacy SQLite migration picks newest token grants","unit":"1","test_name":"migrates a pre-principal SQLite store and keeps the old access_log insert path working","outcome":"PASS","assertions":{"principal.role":"writer"}}
{"scenario":"legacy SQLite migration picks newest token grants","unit":"1","test_name":"migrates a pre-principal SQLite store and keeps the old access_log insert path working","outcome":"PASS","assertions":{"principal.projects":"[\"acme/demo\",\"stgmt/omp-spec-kit\"]"}}
{"scenario":"legacy SQLite migration preserves principal as active","unit":"1","test_name":"migrates a pre-principal SQLite store and keeps the old access_log insert path working","outcome":"PASS","assertions":{"principal.revokedAt":"null"}}
{"scenario":"legacy new token authenticates","unit":"1","test_name":"migrates a pre-principal SQLite store and keeps the old access_log insert path working","outcome":"PASS","assertions":{"role":"writer"}}
{"scenario":"legacy old token authenticates","unit":"1","test_name":"migrates a pre-principal SQLite store and keeps the old access_log insert path working","outcome":"PASS","assertions":{"role":"writer"}}
{"scenario":"legacy new token scopes","unit":"1","test_name":"migrates a pre-principal SQLite store and keeps the old access_log insert path working","outcome":"PASS","assertions":{"scopes":"[\"acme/demo\",\"stgmt/omp-spec-kit\"]"}}
{"scenario":"old access_log insert path","unit":"1","test_name":"migrates a pre-principal SQLite store and keeps the old access_log insert path working","outcome":"PASS","assertions":{"listAccess(...).some(op === 'legacy-write')":true}}
{"scenario":"fresh access_log schema","unit":"1","test_name":"creates the fresh principal-only schema without tenant or IdP tables","outcome":"PASS","assertions":{"columns.includes('tenant')":false}}
{"scenario":"fresh access_principals columns","unit":"1","test_name":"creates the fresh principal-only schema without tenant or IdP tables","outcome":"PASS","assertions":{"principalColumns":"[\"login\",\"role\",\"projects\",\"created_at\",\"updated_at\",\"revoked_at\"]"}}
{"scenario":"fresh schema has no IdP tables","unit":"1","test_name":"creates the fresh principal-only schema without tenant or IdP tables","outcome":"PASS","assertions":{"sqlite_master.idp_tables":"[]"}}
{"scenario":"grant for not-yet-configured project","unit":"1","test_name":"allows grants for projects that become configured after startup","outcome":"PASS","assertions":{"error.status":400}}
{"scenario":"grant for newly configured project","unit":"1","test_name":"allows grants for projects that become configured after startup","outcome":"PASS","assertions":{"principal.projects":"[\"acme/new\"]"}}
{"scenario":"issued token scope for newly configured project","unit":"1","test_name":"allows grants for projects that become configured after startup","outcome":"PASS","assertions":{"scopes":"[\"acme/new\"]"}}
{"scenario":"fresh store without bootstrap token","unit":"1","test_name":"refuses to start without a usable token and rejects the JSONL fallback for auth","outcome":"PASS","assertions":{"error.message":"no usable token"}}
{"scenario":"only expired token in store","unit":"1","test_name":"refuses to start without a usable token and rejects the JSONL fallback for auth","outcome":"PASS","assertions":{"error.message":"no usable token"}}
{"scenario":"only revoked token in store","unit":"1","test_name":"refuses to start without a usable token and rejects the JSONL fallback for auth","outcome":"PASS","assertions":{"error.message":"no usable token"}}
{"scenario":"minimum bootstrap token authenticates","unit":"1","test_name":"validates bootstrap credentials before storing a principal","outcome":"PASS","assertions":{"role":"owner"}}
{"scenario":"unsupported bootstrap role","unit":"1","test_name":"validates bootstrap credentials before storing a principal","outcome":"PASS","assertions":{"error.message":"owner, writer or reader"}}
{"scenario":"unconfigured bootstrap project","unit":"1","test_name":"validates bootstrap credentials before storing a principal","outcome":"PASS","assertions":{"error.message":"unconfigured project"}}
{"scenario":"access endpoints not wired","unit":"1","test_name":"returns 501 when access endpoints are not wired and requires owner for admin routes","outcome":"PASS","assertions":{"error":"ACCESS_NOT_CONFIGURED"}}
{"scenario":"startService registry mode exposure","unit":"1","test_name":"serves MCP with a registry token and no YouTrack","outcome":"PASS","assertions":{"service.projection":"absent"}}
{"scenario":"tools/list with bootstrap token","unit":"1","test_name":"serves MCP with a registry token and no YouTrack","outcome":"PASS","assertions":{"listed.status":200}}
{"scenario":"tools/list with bootstrap token","unit":"1","test_name":"serves MCP with a registry token and no YouTrack","outcome":"PASS","assertions":{"tools.includes('spec_catalog')":true}}
{"scenario":"spec_catalog view specs call","unit":"1","test_name":"serves MCP with a registry token and no YouTrack","outcome":"PASS","assertions":{"catalog.isError":false}}
{"scenario":"anonymous tools/list in registry mode","unit":"1","test_name":"serves MCP with a registry token and no YouTrack","outcome":"PASS","assertions":{"anonymous.status":401}}
{"scenario":"anonymous tools/list in registry mode","unit":"1","test_name":"serves MCP with a registry token and no YouTrack","outcome":"PASS","assertions":{"anonymous.json.error":"MISSING_TOKEN"}}
{"scenario":"GET /me in registry mode","unit":"1","test_name":"serves MCP with a registry token and no YouTrack","outcome":"PASS","assertions":{"me.tenant":"absent"}}
{"scenario":"GET /me in registry mode","unit":"1","test_name":"serves MCP with a registry token and no YouTrack","outcome":"PASS","assertions":{"me.idp":"absent"}}
{"scenario":"create valid reader principal","unit":"1","test_name":"manages principals, grants, token issuance, rotation and cascade revocation","outcome":"PASS","assertions":{"created.status":201}}
{"scenario":"create valid reader principal","unit":"1","test_name":"manages principals, grants, token issuance, rotation and cascade revocation","outcome":"PASS","assertions":{"created.body.role":"reader"}}
{"scenario":"list created principal","unit":"1","test_name":"manages principals, grants, token issuance, rotation and cascade revocation","outcome":"PASS","assertions":{"principals.principals":"contains reader/reader"}}
{"scenario":"issue token for missing principal","unit":"1","test_name":"manages principals, grants, token issuance, rotation and cascade revocation","outcome":"PASS","assertions":{"status":400}}
{"scenario":"issue token with zero TTL","unit":"1","test_name":"manages principals, grants, token issuance, rotation and cascade revocation","outcome":"PASS","assertions":{"status":400}}
{"scenario":"issue token through admin route","unit":"1","test_name":"manages principals, grants, token issuance, rotation and cascade revocation","outcome":"PASS","assertions":{"status":201}}
{"scenario":"tools/list with issued reader token","unit":"1","test_name":"manages principals, grants, token issuance, rotation and cascade revocation","outcome":"PASS","assertions":{"status":200}}
{"scenario":"GET /access/tokens metadata listing","unit":"1","test_name":"manages principals, grants, token issuance, rotation and cascade revocation","outcome":"PASS","assertions":{"tokens.role":"reader"}}
{"scenario":"GET /access/tokens metadata listing","unit":"1","test_name":"manages principals, grants, token issuance, rotation and cascade revocation","outcome":"PASS","assertions":{"tokens.projects":"[\"stgmt/alpha\"]"}}
{"scenario":"rotate token through admin route","unit":"1","test_name":"manages principals, grants, token issuance, rotation and cascade revocation","outcome":"PASS","assertions":{"rotatedResponse.status":201}}
{"scenario":"old token after rotation","unit":"1","test_name":"manages principals, grants, token issuance, rotation and cascade revocation","outcome":"PASS","assertions":{"status":401}}
{"scenario":"new token after rotation","unit":"1","test_name":"manages principals, grants, token issuance, rotation and cascade revocation","outcome":"PASS","assertions":{"status":200}}
{"scenario":"revoke principal through admin route","unit":"1","test_name":"manages principals, grants, token issuance, rotation and cascade revocation","outcome":"PASS","assertions":{"revokedPrincipal.status":200}}
{"scenario":"revoke principal through admin route","unit":"1","test_name":"manages principals, grants, token issuance, rotation and cascade revocation","outcome":"PASS","assertions":{"revoked.revoked":true}}
{"scenario":"revoke principal cascade","unit":"1","test_name":"manages principals, grants, token issuance, rotation and cascade revocation","outcome":"PASS","assertions":{"revoked.tokensRevoked":">=2"}}
{"scenario":"tokens after principal revocation","unit":"1","test_name":"manages principals, grants, token issuance, rotation and cascade revocation","outcome":"PASS","assertions":{"status":401}}
{"scenario":"issue token after principal revocation","unit":"1","test_name":"manages principals, grants, token issuance, rotation and cascade revocation","outcome":"PASS","assertions":{"status":400}}
{"scenario":"create writer principal","unit":"1","test_name":"refuses admin routes to a non-owner token","outcome":"PASS","assertions":{"status":201}}
{"scenario":"issue writer token","unit":"1","test_name":"refuses admin routes to a non-owner token","outcome":"PASS","assertions":{"issued.status":201}}
{"scenario":"create target reader principal","unit":"1","test_name":"refuses admin routes to a non-owner token","outcome":"PASS","assertions":{"status":201}}
{"scenario":"target remains authenticated after refused delete","unit":"1","test_name":"refuses admin routes to a non-owner token","outcome":"PASS","assertions":{"stillAuthenticated.status":200}}
{"scenario":"grant for self-registered project","unit":"1","test_name":"allows grants for a self-registered project","outcome":"PASS","assertions":{"principal.status":201}}
{"scenario":"issue token for self-registered project principal","unit":"1","test_name":"allows grants for a self-registered project","outcome":"PASS","assertions":{"issued.status":201}}
{"scenario":"authenticate token granted self-registered project","unit":"1","test_name":"allows grants for a self-registered project","outcome":"PASS","assertions":{"status":200}}
{"scenario":"audit-user principal creation","unit":"1","test_name":"audits owner-only token administration without recording token values","outcome":"PASS","assertions":{"status":201}}
{"scenario":"audit operations recorded","unit":"1","test_name":"audits owner-only token administration without recording token values","outcome":"PASS","assertions":{"ops":"contains access-principal-upsert,access-token-issue,access-token-rotate,access-token-revoke,access-principal-revoke"}}
{"scenario":"audit rows omit clear token values","unit":"1","test_name":"audits owner-only token administration without recording token values","outcome":"PASS","assertions":{"serialized.includes(token)":false}}
{"scenario":"parseProjectsConfig with tenants key","unit":"1","test_name":"rejects retired tenants and idpPolicy keys","outcome":"PASS","assertions":{"error.message":"tenants are retired"}}
{"scenario":"parseProjectsConfig with idpPolicy key","unit":"1","test_name":"rejects retired tenants and idpPolicy keys","outcome":"PASS","assertions":{"error.message":"idpPolicy is retired"}}
{"scenario":"caller without registry token","unit":"1","test_name":"refuses a caller without a registry token","outcome":"PASS","assertions":{"response.status":401}}
{"scenario":"caller without registry token","unit":"1","test_name":"refuses a caller without a registry token","outcome":"PASS","assertions":{"response.json.error":"MISSING_TOKEN"}}

Measured test source snapshot (following code change). The evidence-only base commit cannot contain the changed test files, so the exact sources of the following measured test files are reproduced here; they land in the immediately following code commit.

> tests/e2e/lib/live-fixture.mjs
> import { mkdtemp, writeFile } from "node:fs/promises";
> import { tmpdir } from "node:os";
> import path from "node:path";
> import { USERS } from "./bootstrap.mjs";
> import { isolateGitEnvironment } from "../../helpers/git-env.mjs";
> 
> export const TEST_BOOTSTRAP_TOKEN = "registry-test-bootstrap-token-0123456789";
> 
> /**
>  * In-process test fixture for the registry service. Authentication is the
>  * registry's own principal/token store; no external IdP is contacted. Each
>  * started service receives a bootstrap owner credential through the inherited
>  * environment, and activateService() provisions the test principals/tokens
>  * through the public owner-only admin API.
>  */
> export async function loadLiveFixture() {
>   isolateGitEnvironment();
>   process.env.SPEC_REGISTRY_BOOTSTRAP_TOKEN ??= TEST_BOOTSTRAP_TOKEN;
>   delete process.env.SPEC_REGISTRY_BOOTSTRAP_LOGIN;
>   delete process.env.SPEC_REGISTRY_BOOTSTRAP_ROLE;
>   delete process.env.SPEC_REGISTRY_BOOTSTRAP_PROJECTS;
>   const tokens = new Map();
> 
>   function scopesFor(login, projects, tenants) {
>     const user = USERS[login];
>     if (!user || !user.role) return null;
>     if (!tenants) return projects;
>     const groups = new Set(user.groups);
>     const matched = tenants.filter((tenant) => tenant.hubGroups.some((group) => groups.has(group)));
>     const allowed = new Set(matched.flatMap((tenant) => tenant.projects));
>     const scopes = projects.filter((project) => allowed.has(project));
>     return scopes.length > 0 ? scopes : null;
>   }
> 
>   return {
>     /** Config for an in-process service bound to a test-local specs repo. */
>     serviceConfigFor(specsRepo, { projects = ["stgmt/alpha"] } = {}) {
>       return {
>         projects: projects.map((id) => ({ id })),
>         bindings: projects.map((project) => ({ project, repoUrl: specsRepo })),
>         auth: { mode: "registry" },
>         repoPolicy: { allowedHosts: ["file", "github.com"] },
>       };
>     },
>     async writeServiceConfig(specsRepo, options) {
>       const dir = await mkdtemp(path.join(tmpdir(), "omp-service-config-"));
>       const target = path.join(dir, "projects.json");
>       await writeFile(target, JSON.stringify(this.serviceConfigFor(specsRepo, options), null, 2));
>       return target;
>     },
>     async activateService({ api, projects = ["stgmt/alpha"], tenants = null } = {}) {
>       tokens.clear();
>       const admin = { "content-type": "application/json", authorization: `Bearer ${TEST_BOOTSTRAP_TOKEN}` };
>       for (const login of Object.keys(USERS)) {
>         const scopes = scopesFor(login, projects, tenants);
>         if (scopes === null) continue;
>         const principal = await fetch(`${api}/access/principals`, {
>           method: "POST", headers: admin,
>           body: JSON.stringify({ login, role: USERS[login].role, projects: scopes }),
>         });
>         if (!principal.ok) throw new Error(`fixture: cannot provision ${login}: ${principal.status} ${await principal.text()}`);
>         const issued = await fetch(`${api}/access/tokens`, {
>           method: "POST", headers: admin, body: JSON.stringify({ login }),
>         });
>         if (!issued.ok) throw new Error(`fixture: cannot issue token for ${login}: ${issued.status} ${await issued.text()}`);
>         tokens.set(login, (await issued.json()).token);
>       }
>       return Object.fromEntries(tokens);
>     },
>     async userToken(login) {
>       return tokens.get(login) ?? null;
>     },
>   };
> }
> 

> tests/hosts/git-context-http.test.mjs
> import assert from "node:assert/strict";
> import { execFileSync } from "node:child_process";
> import { mkdtemp, rm, writeFile } from "node:fs/promises";
> import { tmpdir } from "node:os";
> import path from "node:path";
> import { pathToFileURL } from "node:url";
> import { test } from "node:test";
> 
> import { startService } from "../../src/service/index.js";
> import { startMigrationAuthMock } from "../service/lib/migration-http-auth.mjs";
> import { serviceKernelFixture } from "../service/lib/service-kernel-fixture.mjs";
> import { seedSpecBranch } from "../service/lib/spec-repo.mjs";
> 
> const alpha = "stgmt/alpha";
> const beta = "stgmt/beta";
> const originA = "https://github.com/example/alpha.git";
> const originB = "git@github.com:example/beta.git";
> const git = (cwd, ...args) => execFileSync("git", ["-C", cwd, ...args], { stdio: "ignore", windowsHide: true });
> 
> test("HTTP MCP selects only the authorized Git repository", async (t) => {
>   const base = await mkdtemp(path.join(tmpdir(), "spec-git-host-e2e-"));
>   const envKeys = ["HOME", "USERPROFILE", "APPDATA", "XDG_CONFIG_HOME", "GIT_CONFIG_GLOBAL", "GIT_CONFIG_NOSYSTEM", "GIT_TERMINAL_PROMPT", "GIT_DIR", "GIT_WORK_TREE", "GIT_COMMON_DIR", "GIT_INDEX_FILE", "GIT_OBJECT_DIRECTORY", "GIT_ALTERNATE_OBJECT_DIRECTORIES", "GIT_CONFIG_COUNT", "GIT_CONFIG_PARAMETERS"];
>   const saved = Object.fromEntries(envKeys.map((key) => [key, process.env[key]]));
>   for (const key of envKeys) delete process.env[key];
>   Object.assign(process.env, { HOME: base, USERPROFILE: base, APPDATA: base, XDG_CONFIG_HOME: base,
>     GIT_CONFIG_GLOBAL: path.join(base, "gitconfig"), GIT_CONFIG_NOSYSTEM: "1", GIT_TERMINAL_PROMPT: "0" });
>   let auth;
>   let service;
>   t.after(async () => {
>     service?.sync?.stop();
>     service?.store?.close?.();
>     if (service?.server) {
>       service.server.closeAllConnections?.();
>       await new Promise((resolve) => service.server.close(resolve));
>     }
>     await auth?.close();
>     for (const key of envKeys) {
>       if (saved[key] === undefined) delete process.env[key];
>       else process.env[key] = saved[key];
>     }
>     await rm(base, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
>   });
> 
>   auth = await startMigrationAuthMock();
>   const repos = {};
>   for (const [project, spec, origin] of [[alpha, "alpha-spec", originA], [beta, "beta-spec", originB]]) {
>     const bare = path.join(base, `${spec}.git`);
>     git(base, "init", "--bare", "--initial-branch=main", bare);
>     await seedSpecBranch(bare, { project, spec, repoUrl: origin, files: await serviceKernelFixture(spec) });
>     git(base, "config", "--file", path.join(base, "service-gitconfig"), `url.${pathToFileURL(bare).href}.insteadOf`, origin);
>     repos[project] = origin;
>   }
>   process.env.GIT_CONFIG_GLOBAL = path.join(base, "service-gitconfig");
>   const config = auth.config(alpha, repos[alpha]);
>   config.projects = [{ id: alpha }, { id: beta }];
>   config.bindings = [alpha, beta].map((project) => ({ project, repoUrl: repos[project] }));
>   config.repoPolicy = { allowedHosts: ["github.com"] };
>   const configPath = path.join(base, "service-config.json");
>   await writeFile(configPath, JSON.stringify(config));
>   service = await startService({ configPath, cloneDir: path.join(base, "clone"), storeFile: path.join(base, "registry.db"), port: 0,
>     host: "127.0.0.1", syncIntervalMs: 0, identity: { name: "spec-bot", email: "bot@example.invalid" }, logger: () => {},
>     env: { ...process.env, GIT_CONFIG_GLOBAL: path.join(base, "service-gitconfig") } });
>   await auth.provision(`http://127.0.0.1:${service.server.address().port}`, [alpha, beta]);
>   const endpoint = `http://127.0.0.1:${service.server.address().port}/mcp`;
>   const rpc = async (method, params) => {
>     const response = await fetch(endpoint, { method: "POST",
>       headers: { "content-type": "application/json", accept: "application/json, text/event-stream", authorization: `Bearer ${auth.owner}` },
>       body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) });
>     assert.equal(response.status, 200);
>     return response.json();
>   };
>   const initialized = await rpc("initialize", { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "git-host-e2e", version: "1" } });
>   assert.ok(initialized.result?.protocolVersion);
>   const listed = await rpc("tools/list", {});
>   for (const name of ["mcp_preflight", "spec_catalog", "spec_entities", "spec_graph", "spec_documents", "spec_inspect",
>     "spec_tasks", "spec_markdown", "spec_patch", "spec_claim", "spec_release", "spec_registry", "spec_drift", "spec_branch", "spec_repo"]) {
>     const tool = listed.result?.tools.find((entry) => entry.name === name);
>     assert.equal(tool?.inputSchema?.properties?.gitRepository?.type, "string", `${name} advertises repository identity`);
>   }
>   const call = async (args) => (await rpc("tools/call", { name: "spec_catalog", arguments: { view: "specs", ...args } })).result.structuredContent;
>   const a = await call({ gitRepository: "github.com/example/alpha" });
>   const b = await call({ gitRepository: "github.com/example/beta" });
>   assert.equal(a.ok, true, JSON.stringify(a.error));
>   assert.deepEqual(a.data.specs, ["alpha-spec"]);
>   assert.equal(b.ok, true, JSON.stringify(b.error));
>   assert.deepEqual(b.data.specs, ["beta-spec"]);
>   const mismatch = await call({ project: alpha, gitRepository: "github.com/example/beta" });
>   assert.equal(mismatch.error.code, "GIT_REPOSITORY_NOT_FOUND");
>   const missing = await call({ gitRepository: "github.com/example/missing" });
>   assert.equal(missing.error.code, "GIT_REPOSITORY_NOT_FOUND");
> });
> 

> tests/readiness-surface.test.mjs
> // The readiness verdict has three entrances — the kernel query, the adapter
> // mapping and the authoring preview — and one durable exit. Each is exercised
> // here so a regression in one surface cannot hide behind the other two.
> import assert from "node:assert/strict";
> import { cp, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
> import { tmpdir } from "node:os";
> import path from "node:path";
> import { afterEach, beforeEach, describe, it } from "node:test";
> import { createSpecService } from "../src/adapters/query-service.js";
> import { MountManager, parseProjectsConfig } from "../src/service/mounts.js";
> import { executeExtendedQuery } from "../src/kernel/query/extended.js";
> import { buildKernelGraph } from "../src/kernel/graph/build.js";
> import { readRepositorySpecs } from "../src/kernel/adapters/fs.js";
> 
> const repositoryRoot = process.cwd();
> const specsDirName = "." + "specs";
> const SPEC = "spec-mcp-access-gate";
> const SCHEMA = "spec-kernel@2";
> 
> async function graphAt(root) {
>   return (await buildKernelGraph(await readRepositorySpecs({ root }))).graph;
> }
> 
> async function cpFixtureCorpus(root) {
>   await cp(
>     path.join(repositoryRoot, "tests", "fixtures", "kernel", "authoring-real-corpus", specsDirName),
>     path.join(root, specsDirName),
>     { recursive: true },
>   );
> }
> 
> async function writeStubSpec(root, slug) {
>   const dir = path.join(root, specsDirName, slug);
>   await mkdir(dir, { recursive: true });
>   for (const [name, content] of [
>     ["README.md", "# Stub\n\nStatus: DRAFT\n"],
>     ["DESIGN.md", "# Stub\n\nStatus: DRAFT\n"],
>     ["FR.md", "# Functional requirements\n\nStatus: DRAFT\n"],
>     ["ACCEPTANCE_CRITERIA.md", "# Acceptance criteria\n\nStatus: DRAFT\n"],
>     ["TASKS.md", "# Tasks\n\nStatus: DRAFT\n"],
>     [`${slug}-user-stories.feature`, "Feature: Stub stories\n"],
>     [`${slug}-use-cases.feature`, "Feature: Stub cases\n"],
>   ]) {
>     await writeFile(path.join(dir, name), content);
>   }
> }
> 
> describe("readiness through the kernel query", () => {
>   let root;
> 
>   beforeEach(async () => {
>     root = await mkdtemp(path.join(tmpdir(), "omp-readiness-query-"));
>     await cpFixtureCorpus(root);
>   });
> 
>   afterEach(async () => {
>     await rm(root, { recursive: true, force: true });
>   });
> 
>   it("answers a readiness verdict for an assembled specification", async () => {
>     const result = executeExtendedQuery(await graphAt(root), "getSpecReadiness", { spec: SPEC });
>     assert.equal(result.ok, true, JSON.stringify(result.error ?? {}));
>     assert.equal(result.data.kind, "readiness");
>     assert.equal(result.data.level, "L3");
>     assert.deepEqual(
>       result.data.blockers.map((entry) => entry.code),
>       [],
>       "an assembled specification has no rung left to block",
>     );
>     assert.equal(result.data.nextLevel, null);
>   });
> 
>   it("names an invalid slug and an absent specification apart", async () => {
>     const graph = await graphAt(root);
>     const invalid = executeExtendedQuery(graph, "getSpecReadiness", { spec: "Bad Slug" });
>     assert.equal(invalid.ok, false);
>     assert.equal(invalid.error.code, "INVALID_PARAMETER");
>     const absent = executeExtendedQuery(graph, "getSpecReadiness", { spec: "absent-spec" });
>     assert.equal(absent.ok, false);
>     assert.equal(absent.error.code, "NOT_FOUND");
>     assert.equal(absent.error.specSlug, "absent-spec");
>   });
> });
> 
> describe("readiness through spec_inspect", () => {
>   let root;
> 
>   beforeEach(async () => {
>     root = await mkdtemp(path.join(tmpdir(), "omp-readiness-inspect-"));
>     await cpFixtureCorpus(root);
>   });
> 
>   afterEach(async () => {
>     await rm(root, { recursive: true, force: true });
>   });
> 
>   it("serves check:readiness from the same verdict", async () => {
>     const service = createSpecService(root);
>     const envelope = await service.runQuery("inspect", { check: "readiness", spec: SPEC }, { schemaVersion: SCHEMA });
>     assert.equal(envelope.ok, true, JSON.stringify(envelope.error ?? {}));
>     assert.equal(envelope.data.kind, "readiness");
>     assert.equal(envelope.data.level, "L3");
>     assert.deepEqual(envelope.data.blockers.map((entry) => entry.code), []);
>   });
> 
>   it("refuses an absent specification instead of inventing a verdict", async () => {
>     const service = createSpecService(root);
>     const envelope = await service.runQuery("inspect", { check: "readiness", spec: "absent-spec" }, { schemaVersion: SCHEMA });
>     assert.equal(envelope.ok, false);
>     assert.equal(envelope.error.code, "NOT_FOUND");
>   });
> });
> 
> describe("readiness in the spec_patch preview", () => {
>   let root;
> 
>   beforeEach(async () => {
>     root = await mkdtemp(path.join(tmpdir(), "omp-readiness-preview-"));
>     await cpFixtureCorpus(root);
>   });
> 
>   afterEach(async () => {
>     await rm(root, { recursive: true, force: true });
>   });
> 
>   it("carries the verdict on an assembled corpus", async () => {
>     const service = createSpecService(root);
>     const envelope = await service.runQuery(
>       "specPatch",
>       {
>         intent: "patch",
>         spec: SPEC,
>         reason: "preview readiness",
>         dryRun: true,
>         operations: [{ kind: "insert_at_eof", document: "README.md", text: "\npreview probe\n" }],
>         requestId: "readiness-preview-l2",
>       },
>       { schemaVersion: SCHEMA },
>     );
>     assert.equal(envelope.ok, true, JSON.stringify(envelope.error ?? {}));
>     assert.equal(envelope.data.outcome, "PREVIEW");
>     assert.equal(envelope.data.readiness.level, "L3");
>     assert.deepEqual(envelope.data.readiness.blockers.map((entry) => entry.code), []);
>   });
> 
>   it("reports L0 for a scaffold", async () => {
>     const stubRoot = await mkdtemp(path.join(tmpdir(), "omp-readiness-preview-stub-"));
>     try {
>       await writeStubSpec(stubRoot, "stub-spec");
>       const service = createSpecService(stubRoot);
>       const envelope = await service.runQuery(
>         "specPatch",
>         {
>           intent: "patch",
>           spec: "stub-spec",
>           reason: "preview readiness",
>           dryRun: true,
>           operations: [{ kind: "insert_at_eof", document: "README.md", text: "\npreview probe\n" }],
>           requestId: "readiness-preview-l0",
>         },
>         { schemaVersion: SCHEMA },
>       );
>       assert.equal(envelope.ok, true, JSON.stringify(envelope.error ?? {}));
>       assert.equal(envelope.data.readiness.level, "L0");
>       assert.deepEqual(envelope.data.readiness.blockers.map((entry) => entry.code), ["NO_REQUIREMENTS"]);
>     } finally {
>       await rm(stubRoot, { recursive: true, force: true });
>     }
>   });
> });
> 
> describe("the durable log through the adapter", () => {
>   let root;
>   let entries;
> 
>   beforeEach(async () => {
>     root = await mkdtemp(path.join(tmpdir(), "omp-readiness-audit-"));
>     await writeStubSpec(root, "stub-spec");
>     entries = [];
>   });
> 
>   afterEach(async () => {
>     await rm(root, { recursive: true, force: true });
>   });
> 
>   it("forwards an admission refusal to the host log", async () => {
>     const service = createSpecService(root, { audit: (entry) => entries.push(entry) });
>     const envelope = await service.runQuery(
>       "specPatch",
>       {
>         intent: "confirmTaskCreation",
>         spec: "stub-spec",
>         reason: "admission",
>         dryRun: true,
>         entity: "TASK-1",
>         subject: "Too early",
>         requirements: ["FR-1"],
>         requestId: "readiness-adapter-audit",
>       },
>       { schemaVersion: SCHEMA },
>     );
>     assert.equal(envelope.ok, false);
>     assert.equal(envelope.error.code, "SPEC_NOT_READY");
>     assert.equal(entries.length, 1);
>     assert.equal(entries[0].spec, "stub-spec");
>     assert.match(entries[0].result, /^admission-refused:SPEC_NOT_READY:L0:/u);
>   });
> 
>   it("logs an admission refusal once and leaves a lost race out of the log", async () => {
>     const assembled = await mkdtemp(path.join(tmpdir(), "omp-readiness-audit-l2-"));
>     try {
>       await cpFixtureCorpus(assembled);
>       const service = createSpecService(assembled, { audit: (entry) => entries.push(entry) });
>       const patch = (text, requestId) =>
>         service.runQuery(
>           "specPatch",
>           {
>             intent: "patch",
>             spec: SPEC,
>             reason: "audit probe",
>             dryRun: false,
>             operations: [{ kind: "insert_at_eof", document: "README.md", text }],
>             requestId,
>           },
>           { schemaVersion: SCHEMA },
>         );
>       const first = await patch("\naudit probe one\n", "audit-race");
>       assert.equal(first.ok, true, JSON.stringify(first.error ?? {}));
>       assert.equal(first.data.outcome, "APPLIED");
>       const second = await patch("\naudit probe two\n", "audit-race");
>       // A reused request id with a different payload is a lost race, not a
>       // rung of the ladder, so it must not be logged as an admission refusal.
>       assert.equal(second.data.outcome, "REFUSED");
>       assert.equal(second.data.error.code, "CONFLICT");
>       assert.equal(entries.length, 0, JSON.stringify(entries));
>     } finally {
>       await rm(assembled, { recursive: true, force: true });
>     }
>   });
> });
> 
> describe("the durable log through the mount manager", () => {
>   // The host owns the log, so the wiring under test is the one MountManager
>   // installs: `serviceFor` is what every hosted call actually gets, and a
>   // refusal that never reaches the store there is invisible in production
>   // even though every unit-level audit test above passes.
>   const project = "stgmt/alpha";
>   let root;
> 
>   beforeEach(async () => {
>     root = await mkdtemp(path.join(tmpdir(), "omp-readiness-mounts-"));
>   });
> 
>   afterEach(async () => {
>     await rm(root, { recursive: true, force: true });
>   });
> 
>   function mountsWith(rows) {
>     const store = {
>       getBinding: (id) => (id === project ? { project, repoUrl: `file://${path.join(root, "specs.git")}`, branch: "main", status: "active" } : null),
>       getCredential: () => null,
>       logAccess: (entry) => rows.push(entry),
>     };
>     const config = parseProjectsConfig({
>       projects: [{ id: project }],
>       auth: { mode: "registry" },
>     });
>     return new MountManager({ config, cloneDir: path.join(root, "workspace"), store });
>   }
> 
>   it("writes an admission refusal to the host store through serviceFor", async () => {
>     const rows = [];
>     const mounts = mountsWith(rows);
>     // The materialised root is a directory the read path derives, so the
>     // corpus can be placed there without a clone or a remote.
>     await writeStubSpec(mounts.cacheRootFor(project, mounts.for(project)), "stub-spec");
>     const envelope = await mounts.serviceFor(project).runQuery(
>       "specPatch",
>       {
>         intent: "confirmTaskCreation",
>         spec: "stub-spec",
>         reason: "admission",
>         dryRun: true,
>         entity: "TASK-1",
>         subject: "Too early",
>         requirements: ["FR-1"],
>         requestId: "readiness-mounts-audit",
>       },
>       { schemaVersion: SCHEMA },
>     );
>     assert.equal(envelope.ok, false);
>     assert.equal(envelope.error.code, "SPEC_NOT_READY");
>     // Exactly one row, and it is selectable by the prefix the host reads.
>     assert.equal(rows.length, 1, JSON.stringify(rows));
>     assert.equal(rows[0].spec, "stub-spec");
>     assert.match(rows[0].result, /^admission-refused:SPEC_NOT_READY:L0:/u);
>   });
> });
> 

> tests/repos.test.mjs
> import { callTool } from "./service/lib/scoped-service.mjs";
> import { serviceKernelFixture } from "./service/lib/service-kernel-fixture.mjs";
> import assert from "node:assert/strict";
> import { execFile } from "node:child_process";
> import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
> import { tmpdir } from "node:os";
> import path from "node:path";
> import { pathToFileURL } from "node:url";
> import { promisify } from "node:util";
> import { after, describe, it } from "node:test";
> import { startService } from "../src/service/index.js";
> import { loadLiveFixture } from "./e2e/lib/live-fixture.mjs";
> import { seedSpecBranch } from "./service/lib/spec-repo.mjs";
> 
> const execFileAsync = promisify(execFile);
> const IDENTITY = { name: "spec-bot", email: "bot@example.invalid" };
> const SPEC_KEY = "stgmt/alpha/spec-kernel";
> const SPEC_BRANCH = "spec-spec-kernel";
> const SECRETS_KEY = "suite-secrets-key-0123456789";
> const BYO_TOKEN = "byo-user-token-SECRET";
> const servers = [];
> const services = [];
> const tempDirs = [];
> 
> after(async () => {
>   for (const service of services) {
>     service.sync?.stop();
>     service.store?.close?.();
>   }
>   await Promise.all(servers.map((server) => new Promise((resolve) => server.close(resolve))));
>   await Promise.all(tempDirs.map((dir) => rm(dir, { recursive: true, force: true }).catch(() => {})));
> });
> 
> async function tempDir(prefix) {
>   const dir = await mkdtemp(path.join(tmpdir(), prefix));
>   tempDirs.push(dir);
>   return dir;
> }
> 
> async function git(cwd, args) {
>   return (await execFileAsync("git", args, { cwd })).stdout.trim();
> }
> 
> async function gitDir(bare, args) {
>   return (await execFileAsync("git", ["--git-dir", bare, ...args])).stdout.trim();
> }
> 
> /**
>  * Default specs repo is a local bare path (service treats it like any other
>  * remote). The BYO target is a second bare repo reached through a file:// URL:
>  * real clone/push/ls-remote semantics, allowed only because the test config
>  * opts in via repoPolicy.allowedHosts:["file"].
>  */
> async function setup({ projects = ["stgmt/alpha"], tenants = null, extraSeed = null } = {}) {
>   const fixture = await loadLiveFixture();
>   const base = await tempDir("spec-repos-");
>   const bare = path.join(base, "specs.git");
>   await execFileAsync("git", ["init", "--bare", "--initial-branch=main", bare]);
>   await seedSpecBranch(bare, { project: "stgmt/alpha", spec: "spec-kernel", files: await serviceKernelFixture() });
> 
>   const byoBare = path.join(base, "byo.git");
>   await execFileAsync("git", ["init", "--bare", "--initial-branch=main", byoBare]);
>   const byoUrl = pathToFileURL(byoBare).href;
>   await seedSpecBranch(byoBare, {
>     project: "stgmt/alpha",
>     spec: "spec-kernel",
>     repoUrl: byoUrl,
>     files: { ...await serviceKernelFixture(), "README.md": "# Spec Kernel\n\nStatus: ACTIVE\nVersion: 1.0.0\n" },
>   });
> 
>   const config = fixture.serviceConfigFor(bare, { projects });
>   config.repoPolicy = { allowedHosts: ["file"] };
>   const configPath = path.join(base, "projects.json");
>   await writeFile(configPath, JSON.stringify(config, null, 2));
> 
>   const storeFile = path.join(base, "registry.db");
>   const service = await startService({
>     configPath,
>     cloneDir: path.join(base, "clone"),
>     storeFile,
>     port: 0,
>     identity: IDENTITY,
>     logger: () => {},
>     env: { ...process.env, SPEC_REGISTRY_SECRETS_KEY: SECRETS_KEY },
>   });
>   servers.push(service.server);
>   services.push(service);
>   const api = `http://127.0.0.1:${service.server.address().port}`;
>   await fixture.activateService({ api, projects, tenants });
>   return {
>     fixture,
>     service,
>     base,
>     bare,
>     byoBare,
>     byoUrl,
>     storeFile,
>     api,
>     url: `${api}/mcp`,
>     tokens: {
>       alice: await fixture.userToken("alice"),
>       bob: await fixture.userToken("bob"),
>       frank: await fixture.userToken("frank"),
>     },
>   };
> }
> 
> async function rest(api, token, method, route, body) {
>   const response = await fetch(`${api}${route}`, {
>     method,
>     headers: { authorization: `Bearer ${token}`, ...(body === undefined ? {} : { "content-type": "application/json" }) },
>     ...(body === undefined ? {} : { body: JSON.stringify(body) }),
>   });
>   return { status: response.status, body: await response.json().catch(() => null) };
> }
> 
> async function flipActive(url, token, version) {
>   const result = await callTool(url, token, "spec_patch", {
>     intent: "patch",
>     spec: "spec-kernel",
>     reason: "byo test",
>     dryRun: false,
>     operations: [{ kind: "insert_at_eof", document: "README.md", text: `\nStatus: ACTIVE\nVersion: ${version}\n` }],
>     requestId: `flip-${version}`,
>   });
>   assert.equal(result.isError, false, JSON.stringify(result.structuredContent?.error ?? {}));
>   assert.equal(result.structuredContent.data.outcome, "APPLIED");
> }
> 
> /** Repository binding is an MCP tool call now: no REST mirror exists. */
> async function bind(url, token, args) {
>   const result = await callTool(url, token, "spec_repo", {
>     action: "bind",
>     project: "stgmt/alpha",
>     repoUrl: args.repoUrl,
>     token: args.token ?? BYO_TOKEN,
>     migrate: args.migrate,
>     branch: args.branch,
>   });
>   return result.structuredContent;
> }
> 
> describe("BYO specs repo (TASK-17): bindings, migration, routing", () => {
>   it("reports the configured binding in /me and through spec_repo", async () => {
>     const { api, url, bare, tokens } = await setup();
>     const me = await rest(api, tokens.alice, "GET", "/me");
>     assert.equal(me.status, 200);
>     assert.equal(me.body.login, "alice");
>     assert.equal(me.body.role, "writer");
>     const alpha = me.body.repos.find((r) => r.project === "stgmt/alpha");
>     assert.equal(alpha.bound, true);
>     assert.equal(alpha.status, "active");
>     assert.equal(alpha.repoUrl, bare);
>     const bindings = (await callTool(url, tokens.alice, "spec_repo", { action: "bindings" })).structuredContent;
>     assert.deepEqual(bindings.data.bindings.map((b) => b.project), ["stgmt/alpha"]);
>   });
> 
>   it("refuses bind for readers, scope-outsiders, and non-private non-allowlisted hosts", async () => {
>     const { url, byoUrl, tokens } = await setup();
>     const reader = await bind(url, tokens.bob, { repoUrl: byoUrl });
>     assert.equal(reader.ok, false);
>     assert.match(reader.error.message, /requires writer role/u);
> 
>     const publicHost = await bind(url, tokens.alice, { repoUrl: "https://git.example.com/x/y.git" });
>     assert.equal(publicHost.ok, false);
>     assert.equal(publicHost.error.code, "REPO_HOST_FORBIDDEN");
> 
>     const badScheme = await bind(url, tokens.alice, { repoUrl: "ssh://git@git.example.com/x/y.git" });
>     assert.equal(badScheme.error.code, "REPO_HOST_FORBIDDEN");
> 
>     // file:// is allowlisted in this config, so the failure must come from the
>     // reachability probe, not policy.
>     const deadPath = await bind(url, tokens.alice, { repoUrl: "file:///nonexistent/definitely-missing.git" });
>     assert.equal(deadPath.error.code, "REPO_PROBE_FAILED");
>   });
> 
>   it("requires a credential and probes reachability before binding", async () => {
>     const { url, byoUrl, tokens } = await setup();
>     const noToken = (await callTool(url, tokens.alice, "spec_repo", { action: "bind", project: "stgmt/alpha", repoUrl: byoUrl })).structuredContent;
>     assert.equal(noToken.ok, false);
>     // The bind variant declares token required, so the refusal arrives at the
>     // contract boundary and names the missing parameter instead of reaching git.
>     assert.equal(noToken.error.code, "INVALID_REQUEST");
>     assert.equal(noToken.error.parameter, "token");
> 
>     const missing = (await callTool(url, tokens.alice, "spec_repo", { action: "probe", project: "stgmt/alpha", repoUrl: "file:///nonexistent/dead.git", token: "x" })).structuredContent;
>     assert.equal(missing.ok, false);
>     assert.equal(missing.error.code, "REPO_PROBE_FAILED");
> 
>     const probe = (await callTool(url, tokens.alice, "spec_repo", { action: "probe", project: "stgmt/alpha", repoUrl: byoUrl, token: "x" })).structuredContent;
>     assert.equal(probe.ok, true, JSON.stringify(probe.error ?? {}));
>   });
> 
>   it("bind attaches the spec branch already present in the user's repo", async () => {
>     const { url, byoBare, byoUrl, tokens } = await setup();
>     const res = await bind(url, tokens.alice, { repoUrl: byoUrl, migrate: true });
>     assert.equal(res.ok, true, JSON.stringify(res.error ?? {}));
>     assert.equal(res.data.binding.status, "active");
>     assert.equal(res.data.binding.repoUrl, byoUrl);
> 
>     // The spec branch is the source of truth: binding attaches it, and the
>     // pre-existing commit is exactly what the service serves.
>     const readme = await gitDir(byoBare, ["show", `${SPEC_BRANCH}:.specs/spec-kernel/README.md`]);
>     assert.match(readme, /Spec Kernel|Status:/u);
>     const subject = await gitDir(byoBare, ["log", "--format=%s", "-1", `refs/heads/${SPEC_BRANCH}`]);
>     assert.match(subject, /seed/u);
>   });
> 
>   it("routes reads and writes to the bound repo, never the previous one", async () => {
>     const { url, bare, byoBare, byoUrl, tokens } = await setup();
>     await bind(url, tokens.alice, { repoUrl: byoUrl, migrate: true });
> 
>     const catalog = await callTool(url, tokens.alice, "spec_catalog", { view: "specs" });
>     assert.ok(catalog.structuredContent.data.specs.includes("spec-kernel"));
> 
>     const before = await gitDir(byoBare, ["rev-list", "--count", `refs/heads/${SPEC_BRANCH}`]);
>     const write = await callTool(url, tokens.alice, "spec_patch", {
>       intent: "patch",
>       spec: "spec-kernel",
>       reason: "byo write",
>       dryRun: false,
>       operations: [{ kind: "insert_at_eof", document: "TASKS.md", text: "\nbound-repo write marker\n" }],
>       requestId: "byo-write-1",
>     });
>     assert.equal(write.structuredContent.data.outcome, "APPLIED");
>     const after = await gitDir(byoBare, ["rev-list", "--count", `refs/heads/${SPEC_BRANCH}`]);
>     assert.ok(Number(after) > Number(before), "the write pushed to the bound repo");
>     const tasks = await gitDir(byoBare, ["show", `${SPEC_BRANCH}:.specs/spec-kernel/TASKS.md`]);
>     assert.match(tasks, /bound-repo write marker/u);
>     const defaultLog = await gitDir(bare, ["log", "--format=%s", `refs/heads/${SPEC_BRANCH}`]);
>     assert.ok(!defaultLog.includes("apply"), "the default repo got no write");
>   });
> 
>   it("records the bound repo in ledger rows and serves old versions from the old clone", async () => {
>     const { url, bare, byoUrl, service, tokens } = await setup();
>     await flipActive(url, tokens.alice, "1.0.0");
>     const v1 = service.store.getLedger(SPEC_KEY).find((r) => r.version === "1.0.0");
>     assert.equal(v1.repoUrl, bare);
> 
>     await bind(url, tokens.alice, { repoUrl: byoUrl, migrate: true });
> 
>     // Bump to a second version in the bound repo and publish it there.
>     const readme = await callTool(url, tokens.alice, "spec_documents", { action: "read", spec: "spec-kernel", doc: "README.md" });
>     const bumped = readme.structuredContent.data.content.replace("Version: 1.0.0", "Version: 2.0.0");
>     const write = await callTool(url, tokens.alice, "spec_patch", {
>       intent: "patch", spec: "spec-kernel", reason: "bump", dryRun: false,
>       operations: [{ kind: "replace_document", document: "README.md", content: bumped }],
>       requestId: "bump-2.0",
>     });
>     assert.equal(write.structuredContent.data.outcome, "APPLIED");
>     const v2 = service.store.getLedger(SPEC_KEY).find((r) => r.version === "2.0.0");
>     assert.equal(v2.repoUrl, byoUrl);
>     assert.equal(v2.repoBranch, SPEC_BRANCH);
> 
>     // v1 still resolves — through the recorded repo, i.e. the old clone.
>     const frozen = await callTool(url, tokens.alice, "spec_documents", { action: "read", spec: "spec-kernel", doc: "README.md", version: "1.0.0" });
>     assert.equal(frozen.isError, false, JSON.stringify(frozen.structuredContent?.error ?? {}));
>     assert.match(frozen.structuredContent.data.content, /Version: 1\.0\.0/u);
>     assert.equal(frozen.structuredContent.data.published.commit, v1.commitSha);
> 
>     const current = await callTool(url, tokens.alice, "spec_documents", { action: "read", spec: "spec-kernel", doc: "README.md", version: "2.0.0" });
>     assert.equal(current.isError, false);
>     assert.equal(current.structuredContent.data.published.commit, v2.commitSha);
>   });
> 
>   it("re-binding the same repo is a no-op and cannot revert bound content", async () => {
>     const { url, byoBare, byoUrl, tokens } = await setup();
>     await bind(url, tokens.alice, { repoUrl: byoUrl, migrate: true });
>     const commits = await gitDir(byoBare, ["rev-list", "--count", `refs/heads/${SPEC_BRANCH}`]);
>     const again = await bind(url, tokens.alice, { repoUrl: byoUrl, migrate: true });
>     assert.equal(again.ok, true, JSON.stringify(again.error ?? {}));
>     assert.equal(again.data.unchanged, true);
>     assert.equal(await gitDir(byoBare, ["rev-list", "--count", `refs/heads/${SPEC_BRANCH}`]), commits, "no extra migration commit");
>   });
> 
>   it("never persists or returns the repo credential in plaintext", async () => {
>     const { api, url, byoUrl, storeFile, service, tokens } = await setup();
>     await bind(url, tokens.alice, { repoUrl: byoUrl, token: BYO_TOKEN, migrate: true });
>     const raw = await readFile(storeFile, "utf8").catch(() => readFile(`${storeFile}.json`, "utf8"));
>     assert.ok(!raw.includes(BYO_TOKEN), "the sealed token must not appear in the store file");
>     const bindings = (await callTool(url, tokens.alice, "spec_repo", { action: "bindings" })).structuredContent;
>     assert.ok(!JSON.stringify(bindings.data).includes(BYO_TOKEN));
>     const cred = service.store.getCredential("stgmt/alpha");
>     assert.equal(cred.repoUrl, byoUrl);
>     assert.ok(!cred.tokenEnc.includes(BYO_TOKEN));
>   });
> 
>   it("unbind leaves the project unbound; published history stays readable", async () => {
>     const { api, url, bare, byoUrl, service, tokens } = await setup();
>     await flipActive(url, tokens.alice, "1.0.0");
>     await bind(url, tokens.alice, { repoUrl: byoUrl, migrate: true });
>     const unbind = (await callTool(url, tokens.alice, "spec_repo", { action: "unbind", project: "stgmt/alpha" })).structuredContent;
>     assert.equal(unbind.ok, true, JSON.stringify(unbind.error ?? {}));
>     assert.equal(unbind.data.previous, byoUrl);
> 
>     const me = await rest(api, tokens.alice, "GET", "/me");
>     assert.equal(me.body.repos.find((r) => r.project === "stgmt/alpha").bound, false);
>     assert.equal(me.body.repos.find((r) => r.project === "stgmt/alpha").status, "required");
>     // No silent fallback to another repository: the project must be bound.
>     const catalog = await callTool(url, tokens.alice, "spec_catalog", { view: "specs" });
>     assert.equal(catalog.structuredContent.ok, false);
>     assert.match(catalog.structuredContent.error.message, /no specs repository/u);
>     // Published versions resolve through the recorded repo, not the binding.
>     // Unbound projects refuse reads entirely — no silent fallback...
>     const frozenUnbound = await callTool(url, tokens.alice, "spec_documents", { action: "read", spec: "spec-kernel", doc: "README.md", version: "1.0.0" });
>     assert.equal(frozenUnbound.isError, true);
>     assert.equal(service.store.getCredential("stgmt/alpha"), null, "the credential is gone");
>     // ...but once the project is bound again, the ledger still serves v1 from
>     // the repo it was published into.
>     const rebound = await bind(url, tokens.alice, { repoUrl: byoUrl });
>     assert.equal(rebound.ok, true, JSON.stringify(rebound.error ?? {}));
>     const frozen = await callTool(url, tokens.alice, "spec_documents", { action: "read", spec: "spec-kernel", doc: "README.md", version: "1.0.0" });
>     assert.equal(frozen.isError, false, JSON.stringify(frozen.structuredContent?.error ?? {}));
>     assert.equal(frozen.structuredContent.data.published.commit, service.store.getLedger(SPEC_KEY).find((r) => r.version === "1.0.0").commitSha);
>     const log = await gitDir(bare, ["log", "--format=%s", `refs/heads/${SPEC_BRANCH}`]);
>     assert.ok(log.length > 0);
>   });
> 
>   it("refuses the retired project hint header while selection stays per call", async () => {
>     const tenants = [
>       { tenant: "alpha", projects: ["stgmt/alpha"], hubGroups: ["spec-alpha"], defaultProject: null },
>       { tenant: "beta", projects: ["stgmt/beta"], hubGroups: ["spec-beta"], defaultProject: null },
>     ];
>     const { url, tokens } = await setup({ projects: ["stgmt/alpha", "stgmt/beta"], tenants });
>     // frank is a writer in both tenants: no default scope without a selection.
>     const noSelection = await callTool(url, tokens.frank, "spec_catalog", { view: "specs" });
>     assert.equal(noSelection.structuredContent.ok, false);
>     assert.equal(noSelection.structuredContent.error.code, "PROJECT_SELECTION_REQUIRED");
>     // The transport hint was removed: a client still sending it learns so
>     // instead of getting a corpus chosen behind the call's back.
>     const hinted = await fetch(url, {
>       method: "POST",
>       headers: {
>         "content-type": "application/json",
>         accept: "application/json, text/event-stream",
>         authorization: `Bearer ${tokens.frank}`,
>         "x-spec-project": "stgmt/alpha",
>       },
>       body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "spec_catalog", arguments: { view: "specs" } } }),
>     });
>     assert.equal(hinted.status, 400);
>     assert.match(JSON.stringify(await hinted.json()), /PROJECT_HEADER_REMOVED/u);
>     // An explicit per-call project is the documented selection path.
>     const explicit = await callTool(url, tokens.frank, "spec_catalog", { project: "stgmt/beta", view: "specs" });
>     assert.equal(explicit.structuredContent.ok, true);
>     assert.equal(explicit.structuredContent.provenance.project, "stgmt/beta");
>   });
> });
> 

> tests/service/active-migration-http.test.mjs
> import { content as tool } from "./lib/scoped-service.mjs";
> import assert from "node:assert/strict";
> import { execFile, spawn } from "node:child_process";
> import { chmod, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
> import { tmpdir } from "node:os";
> import path from "node:path";
> import { promisify } from "node:util";
> import { test } from "node:test";
> import { once } from "node:events";
> import { pathToFileURL } from "node:url";
> import { startService } from "../../src/service/index.js";
> import { createStore } from "../../src/service/ledger.js";
> import { commitToSpecBranch, seedSpecBranch } from "./lib/spec-repo.mjs";
> import { startMigrationAuthMock } from "./lib/migration-http-auth.mjs";
> import { isolateGitEnvironment } from "../helpers/git-env.mjs";
> 
> const exec = promisify(execFile);
> const project = "stgmt/alpha";
> const spec = "active-migration";
> const branch = `spec-${spec}`;
> const storyDoc = `${spec}-user-stories.feature`;
> const caseDoc = `${spec}-use-cases.feature`;
> const oldFeatureDoc = `${spec}.feature`;
> const oldStory = "# Stories\n## US-1: Review\nActor: Author\nGoal: Inspect\nBenefit: Safety\n";
> const oldCase = "# Cases\n## UC-1: Review\nStory: US-1\nActor: Author\n";
> const oldFeature = "Feature: Preview\n  @id:SCEN-preview\n  Scenario: Show\n    Given one edit\n    When the author requests preview\n    Then the diff appears\n";
> const story = `Feature: Stories
>   Context: Feature Preview
>   @story:US-1
>   Rule: Review
>     Actor: Author
>     Goal: Inspect
>     Benefit: Safety
>     @id:SCEN-preview
>     Scenario: Show
>       Given one edit
>       When the author requests preview
>       Then the diff appears
> `;
> const cases = `Feature: Cases
>   @case:UC-1 @story:US-1
>   Rule: Review
>     Actor: Author
>     Boundary: MCP
>     Trigger: Request
>     Precondition: An edit exists
>     Success: The diff appears
>     Step: inspect | Inspect the edit
>     Branch: ok | inspect | An edit exists | The diff appears | end
>     ScenarioRef: ok | SCEN-preview
> `;
> const identity = { name: "spec-bot", email: "bot@example.invalid" };
> const tagRef = (version) => `refs/tags/spec/${project}/${spec}/${version}`;
> const git = async (cwd, args) => (await exec("git", args, { cwd })).stdout.trim();
> 
> async function setup(t) {
>   isolateGitEnvironment();
>   const base = await mkdtemp(path.join(tmpdir(), "active-migration-"));
>   const auth = await startMigrationAuthMock();
>   let service;
>   t.after(async () => {
>     service?.sync?.stop();
>     service?.store?.close?.();
>     if (service?.server) { service.server.closeAllConnections?.(); await new Promise((resolve) => service.server.close(resolve)); }
>     await auth.close();
>     await rm(base, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
>   });
>   const bare = path.join(base, "specs.git");
>   await exec("git", ["init", "--bare", "--initial-branch=main", bare]);
>   await seedSpecBranch(bare, { project, spec, files: {
>     "README.md": "# Published\n\nStatus: ACTIVE\nVersion: 1.0.0\n", "USER_STORIES.md": oldStory, "USE_CASES.md": oldCase, [oldFeatureDoc]: oldFeature, "FR.md": "# Requirements\n",
>   } });
>   const oldHead = await git(bare, ["rev-parse", branch]);
>   const oldTree = await git(bare, ["rev-parse", `${oldHead}:.specs/${spec}`]);
>   await git(bare, ["-c", "user.name=spec-bot", "-c", "user.email=bot@example.invalid", "tag", "-a", `spec/${project}/${spec}/1.0.0`, oldHead, "-m", "old publication"]);
>   const config = path.join(base, "config.json");
>   await writeFile(config, JSON.stringify(auth.config(project, bare)));
>   const env = { ...process.env };
>   const options = { configPath: config, cloneDir: path.join(base, "clone"), storeFile: path.join(base, "registry.db"), port: 0, identity, logger: () => {}, env };
>   service = await startService(options);
>   assert.equal(service.store.driver, "sqlite");
>   await auth.provision(`http://127.0.0.1:${service.server.address().port}`, [project]);
>   service.store.insertLedgerIfAbsent({ specKey: `${project}/${spec}`, version: "1.0.0", digest: oldTree, commitSha: oldHead, repoUrl: bare, repoBranch: branch });
>   const ctx = { base, bare, oldHead, oldTree, service, auth, options, url: `http://127.0.0.1:${service.server.address().port}/mcp` };
>   ctx.stop = async () => {
>     service.sync?.stop();
>     service.store.close();
>     service.server.closeAllConnections?.();
>     await new Promise((resolve) => service.server.close(resolve));
>     service = null;
>   };
>   ctx.restart = async () => {
>     service = await startService(options);
>     ctx.service = service;
>     ctx.url = `http://127.0.0.1:${service.server.address().port}/mcp`;
>   };
>   return ctx;
> }
> 
> async function migration(ctx, version = null, topic = null) {
>   const inventory = await tool(ctx.url, ctx.auth.owner, "spec_documents", { action: "list", project, spec, includeSnapshot: true, ...(topic ? { topic } : {}) });
>   assert.equal(inventory.ok, true, JSON.stringify(inventory.error));
>   const hashes = Object.fromEntries(inventory.data.files.map((file) => [file.path, file.sha256]));
>   const map = (sourceDocument, sourceStartLine, sourceEndLine, targetDocument, targetStartLine, targetEndLine) => ({ sourceDocument, sourceSha256: hashes[sourceDocument], sourceStartLine, sourceEndLine, targetDocument, targetStartLine, targetEndLine });
>   return {
>     intent: "migrateSpec", project, spec, ...(topic ? { topic } : {}), requestId: "active-migration-request", reason: "Migrate published spec", snapshot: inventory.data.snapshot,
>     fieldDecisions: Object.entries({ Boundary: "MCP", Trigger: "Request", Precondition: "An edit exists", Success: "The diff appears", "Step:inspect": "Inspect the edit", "Branch:ok": "inspect | An edit exists | The diff appears | end", "ScenarioRef:ok": "SCEN-preview" })
>       .map(([field, value]) => ({ entityId: "UC-1", field, value, reason: "Test owner approved the case field", sourceDocument: "USE_CASES.md", sourceSha256: hashes["USE_CASES.md"], sourceStartLine: 2, sourceEndLine: 4 })),
>     mapping: [map("USER_STORIES.md", 1, 1, storyDoc, 1, 1), map("USER_STORIES.md", 2, 5, storyDoc, 3, 7), map("USE_CASES.md", 1, 1, caseDoc, 1, 1), map("USE_CASES.md", 2, 4, caseDoc, 2, 4), map(oldFeatureDoc, 1, 1, storyDoc, 1, 2), map(oldFeatureDoc, 2, 6, storyDoc, 8, 12)],
>     operations: [
>       { kind: "replace_document", document: storyDoc, content: story },
>       { kind: "replace_document", document: caseDoc, content: cases },
>       ...(version ? [{ kind: "replace_document", document: "README.md", content: `# Published\n\nStatus: ACTIVE\nVersion: ${version}\n` }] : []),
>     ],
>   };
> }
> 
> test("published ACTIVE migration requires owner and a free Version, atomically tags and records the new commit, and preserves old snapshot", async (t) => {
>   const ctx = await setup(t);
>   const missing = await tool(ctx.url, ctx.auth.owner, "spec_patch", { ...(await migration(ctx)), dryRun: true });
>   assert.equal(missing.error?.causeCode, "MIGRATION_VERSION_REQUIRED", JSON.stringify(missing));
>   const same = await tool(ctx.url, ctx.auth.owner, "spec_patch", { ...(await migration(ctx, "1.0.0")), dryRun: true });
>   assert.equal(same.error?.causeCode, "MIGRATION_VERSION_REQUIRED", JSON.stringify(same));
>   const args = await migration(ctx, "1.0.1");
>   const denied = await tool(ctx.url, ctx.auth.writer, "spec_patch", { ...args, dryRun: true });
>   assert.equal(denied.error?.causeCode, "PUBLICATION_OWNER_REQUIRED", JSON.stringify(denied));
>   const preview = await tool(ctx.url, ctx.auth.owner, "spec_patch", { ...args, dryRun: true });
>   assert.equal(preview.data?.outcome, "PREVIEW", JSON.stringify(preview));
>   assert.equal(preview.data.migration.publication.nextVersion, "1.0.1");
>   const applied = await tool(ctx.url, ctx.auth.owner, "spec_patch", { ...args, dryRun: false, expectedProposalHash: preview.data.proposalHash });
>   assert.equal(applied.data?.outcome, "APPLIED", JSON.stringify(applied));
>   const head = await git(ctx.bare, ["rev-parse", branch]);
>   assert.notEqual(head, ctx.oldHead);
>   assert.equal(await git(ctx.bare, ["cat-file", "-t", tagRef("1.0.1")]), "tag");
>   assert.equal(await git(ctx.bare, ["rev-parse", `${tagRef("1.0.1")}^{}`]), head);
>   assert.equal(ctx.service.store.getLedger(`${project}/${spec}`).find((row) => row.version === "1.0.1").commitSha, head);
>   const prior = await tool(ctx.url, ctx.auth.owner, "spec_documents", { action: "read", project, spec, doc: "USER_STORIES.md", version: "1.0.0" });
>   assert.equal(prior.ok, true, JSON.stringify(prior.error));
>   assert.equal(prior.data.content, oldStory);
>   const replay = await tool(ctx.url, ctx.auth.owner, "spec_patch", { ...args, dryRun: false, expectedProposalHash: preview.data.proposalHash });
>   assert.equal(replay.data?.outcome, "APPLIED", JSON.stringify(replay));
>   assert.equal(await git(ctx.bare, ["rev-parse", branch]), head);
>   assert.equal(ctx.service.store.getLedger(`${project}/${spec}`).filter((row) => row.version === "1.0.1").length, 1);
> });
> 
> test("a competing version tag during atomic push leaves the published branch and original tag unchanged", async (t) => {
>   const ctx = await setup(t);
>   const args = await migration(ctx, "1.0.1");
>   const preview = await tool(ctx.url, ctx.auth.owner, "spec_patch", { ...args, dryRun: true });
>   assert.equal(preview.data?.outcome, "PREVIEW", JSON.stringify(preview));
>   const oldTagObject = await git(ctx.bare, ["rev-parse", tagRef("1.0.0")]);
>   const hook = path.join(ctx.bare, "hooks", "pre-receive");
>   await writeFile(hook, `#!/bin/sh\nunset GIT_QUARANTINE_PATH GIT_OBJECT_DIRECTORY GIT_ALTERNATE_OBJECT_DIRECTORIES\ngit update-ref '${tagRef("1.0.1")}' '${oldTagObject}' || exit 1\n`, { mode: 0o755 });
>   await chmod(hook, 0o755);
>   const result = await tool(ctx.url, ctx.auth.owner, "spec_patch", { ...args, dryRun: false, expectedProposalHash: preview.data.proposalHash });
>   assert.notEqual(result.data?.outcome, "APPLIED", JSON.stringify(result));
>   assert.equal(result.error?.causeCode, "VERSION_EXISTS", JSON.stringify(result));
>   assert.equal(await git(ctx.bare, ["rev-parse", branch]), ctx.oldHead);
>   assert.equal(await git(ctx.bare, ["rev-parse", tagRef("1.0.0")]), oldTagObject);
>   assert.equal(await git(ctx.bare, ["rev-parse", tagRef("1.0.1")]), oldTagObject);
>   assert.equal(ctx.service.store.getLedger(`${project}/${spec}`).some((row) => row.version === "1.0.1"), false);
>   assert.equal(ctx.service.store.getPublicationReservation(`${project}/${spec}`, "1.0.1"), null);
>   const mirror = await ctx.service.mounts.ensureRepo(project, { fetch: false });
>   const local = await mirror.git.revParse(tagRef("1.0.1"), { cwd: mirror.mirrorDir }).catch(() => null);
>   assert.ok(local === null || local === oldTagObject, `owned temporary tag leaked locally: ${local}`);
> });
> 
> test("migration refuses a dirty managed worktree without erasing the local edits", async (t) => {
>   const ctx = await setup(t);
>   const args = await migration(ctx, "1.0.1");
>   const preview = await tool(ctx.url, ctx.auth.owner, "spec_patch", { ...args, dryRun: true });
>   assert.equal(preview.data?.outcome, "PREVIEW", JSON.stringify(preview));
>   const worktree = await ctx.service.mounts.worktreeFor(project, spec, { strict: true, preserveChanges: true });
>   const readme = path.join(worktree.cwd, ".specs", spec, "README.md");
>   const localText = "# Local unsaved work\n";
>   await writeFile(readme, localText);
>   const result = await tool(ctx.url, ctx.auth.owner, "spec_patch", { ...args, dryRun: false, expectedProposalHash: preview.data.proposalHash });
>   assert.notEqual(result.data?.outcome, "APPLIED", JSON.stringify(result));
>   assert.equal(await readFile(readme, "utf8"), localText);
>   assert.equal(await git(ctx.bare, ["rev-parse", branch]), ctx.oldHead);
> });
> 
> test("a published ACTIVE migration cannot be downgraded to DRAFT through a work-branch merge", async (t) => {
>   const ctx = await setup(t);
>   const topic = "downgrade";
>   const workBranch = `${branch}--${topic}`;
>   await git(ctx.bare, ["update-ref", `refs/heads/${workBranch}`, ctx.oldHead]);
>   const args = await migration(ctx, "1.0.1", topic);
>   const preview = await tool(ctx.url, ctx.auth.owner, "spec_patch", { ...args, dryRun: true });
>   assert.equal(preview.data?.outcome, "PREVIEW", JSON.stringify(preview));
>   const applied = await tool(ctx.url, ctx.auth.owner, "spec_patch", { ...args, dryRun: false, expectedProposalHash: preview.data.proposalHash });
>   assert.equal(applied.data?.outcome, "APPLIED", JSON.stringify(applied));
>   assert.equal(await git(ctx.bare, ["rev-parse", branch]), ctx.oldHead);
>   await commitToSpecBranch(ctx.bare, { spec, branch: workBranch, files: { "README.md": "# Published\n\nStatus: DRAFT\nVersion: 1.0.1\n" } });
>   const beforeTopic = await git(ctx.bare, ["rev-parse", workBranch]);
>   const result = await tool(ctx.url, ctx.auth.owner, "spec_branch", { action: "merge", project, spec, topic, requestId: "downgrade-merge" });
>   assert.equal(result.ok, false, JSON.stringify(result));
>   assert.equal(result.error?.causeCode, "MIGRATION_STATUS_CHANGED", JSON.stringify(result));
>   assert.equal(await git(ctx.bare, ["rev-parse", branch]), ctx.oldHead);
>   assert.equal(await git(ctx.bare, ["rev-parse", workBranch]), beforeTopic);
> });
> 
> test("merging a migrated ACTIVE work branch publishes the merge commit atomically", async (t) => {
>   const ctx = await setup(t);
>   const topic = "published-work";
>   const workBranch = `${branch}--${topic}`;
>   await git(ctx.bare, ["update-ref", `refs/heads/${workBranch}`, ctx.oldHead]);
>   const args = await migration(ctx, "1.0.1", topic);
>   const preview = await tool(ctx.url, ctx.auth.owner, "spec_patch", { ...args, dryRun: true });
>   assert.equal(preview.data?.outcome, "PREVIEW", JSON.stringify(preview));
>   const applied = await tool(ctx.url, ctx.auth.owner, "spec_patch", { ...args, dryRun: false, expectedProposalHash: preview.data.proposalHash });
>   assert.equal(applied.data?.outcome, "APPLIED", JSON.stringify(applied));
>   assert.equal(await git(ctx.bare, ["rev-parse", branch]), ctx.oldHead);
>   await assert.rejects(git(ctx.bare, ["rev-parse", "--verify", tagRef("1.0.1")]));
>   const merged = await tool(ctx.url, ctx.auth.owner, "spec_branch", { action: "merge", project, spec, topic, requestId: "published-merge" });
>   assert.equal(merged.ok, true, JSON.stringify(merged.error));
>   const head = await git(ctx.bare, ["rev-parse", branch]);
>   assert.equal(await git(ctx.bare, ["rev-parse", `${tagRef("1.0.1")}^{}`]), head);
>   assert.equal(ctx.service.store.getLedger(`${project}/${spec}`).find((row) => row.version === "1.0.1").commitSha, head);
> });
> 
> test("crash after durable reservation and before Git push resumes the same commit and tag", async (t) => {
>   const ctx = await setup(t);
>   const args = await migration(ctx, "1.0.1");
>   const preview = await tool(ctx.url, ctx.auth.owner, "spec_patch", { ...args, dryRun: true });
>   assert.equal(preview.data?.outcome, "PREVIEW", JSON.stringify(preview));
>   const mirrorDir = (await ctx.service.mounts.ensureRepo(project, { fetch: false })).mirrorDir;
>   await ctx.stop();
>   const gitUrl = pathToFileURL(path.resolve("src/service/git.js")).href;
>   const serviceUrl = pathToFileURL(path.resolve("src/service/index.js")).href;
>   const script = `import {GitClient} from ${JSON.stringify(gitUrl)}; const original=GitClient.prototype.runBounded; GitClient.prototype.runBounded=function(args,options){if(args[0]==='push'&&args.includes('--atomic')) process.exit(42); return original.call(this,args,options)}; const {startService}=await import(${JSON.stringify(serviceUrl)}); const service=await startService({configPath:process.argv[1],cloneDir:process.argv[2],storeFile:process.argv[3],port:0,identity:${JSON.stringify(identity)},logger:()=>{},env:process.env}); process.stdout.write('READY:'+service.server.address().port+'\\n');`;
>   const child = spawn(process.execPath, ["--experimental-sqlite", "--input-type=module", "-e", script, ctx.options.configPath, ctx.options.cloneDir, ctx.options.storeFile], { env: ctx.options.env, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
>   t.after(() => { if (child.exitCode === null) child.kill("SIGKILL"); });
>   let childError = "";
>   child.stderr.on("data", (chunk) => { childError += String(chunk); });
>   const exited = once(child, "exit");
>   const ready = await Promise.race([once(child.stdout, "data").then(([chunk]) => String(chunk)), exited.then(() => { throw new Error(`child exited before readiness: ${childError}`); })]);
>   const port = Number(/READY:(\d+)/u.exec(ready)?.[1]);
>   assert.ok(port, ready);
>   ctx.url = `http://127.0.0.1:${port}/mcp`;
>   await assert.rejects(tool(ctx.url, ctx.auth.owner, "spec_patch", { ...args, dryRun: false, expectedProposalHash: preview.data.proposalHash }));
>   const [exitCode] = await exited;
>   assert.equal(exitCode, 42, childError);
>   const store = await createStore({ file: ctx.options.storeFile });
>   const pending = store.getPublicationReservation(`${project}/${spec}`, "1.0.1");
>   assert.ok(pending, "reservation must survive process death");
>   assert.equal(store.insertLedgerIfAbsent({ specKey: `${project}/${spec}`, version: "1.0.1", digest: "a".repeat(40), commitSha: "b".repeat(40), repoUrl: ctx.bare, repoBranch: branch }), false);
>   store.putClaim({ specKey: `${project}/other`, holder: "writer", expiresAtMs: Date.now() + 60_000 });
>   store.close();
>   assert.equal(await git(ctx.bare, ["rev-parse", branch]), ctx.oldHead);
>   const protectedRef = `refs/omp-spec-kit/pending/${pending.requestHash}`;
>   assert.equal(await git(mirrorDir, ["rev-parse", protectedRef]), pending.tagObject);
>   await git(mirrorDir, ["gc", "--prune=now"]);
>   assert.equal(await git(mirrorDir, ["rev-parse", `${pending.tagObject}^{}`]), pending.commitSha);
>   await ctx.restart();
>   const replay = await tool(ctx.url, ctx.auth.owner, "spec_patch", { ...args, dryRun: false, expectedProposalHash: preview.data.proposalHash });
>   assert.equal(replay.data?.outcome, "APPLIED", JSON.stringify(replay));
>   assert.equal(await git(ctx.bare, ["rev-parse", branch]), pending.commitSha);
>   assert.equal(await git(ctx.bare, ["rev-parse", tagRef("1.0.1")]), pending.tagObject);
>   assert.equal(ctx.service.store.getPublicationReservation(`${project}/${spec}`, "1.0.1"), null);
>   assert.equal(ctx.service.store.getLedger(`${project}/${spec}`).find((row) => row.version === "1.0.1").commitSha, pending.commitSha);
>   await assert.rejects(git(mirrorDir, ["rev-parse", "--verify", protectedRef]));
> });
> 
> test("crash after protecting the tag but before reservation safely resumes the same request", async (t) => {
>   const ctx = await setup(t);
>   const args = await migration(ctx, "1.0.1");
>   const preview = await tool(ctx.url, ctx.auth.owner, "spec_patch", { ...args, dryRun: true });
>   assert.equal(preview.data?.outcome, "PREVIEW", JSON.stringify(preview));
>   const mirrorDir = (await ctx.service.mounts.ensureRepo(project, { fetch: false })).mirrorDir;
>   await ctx.stop();
>   const gitUrl = pathToFileURL(path.resolve("src/service/git.js")).href;
>   const serviceUrl = pathToFileURL(path.resolve("src/service/index.js")).href;
>   const script = `import {GitClient} from ${JSON.stringify(gitUrl)}; const original=GitClient.prototype.run; GitClient.prototype.run=async function(args,options){const value=await original.call(this,args,options); if(args[0]==='update-ref'&&args[1].startsWith('refs/omp-spec-kit/pending/')) process.exit(46); return value}; const {startService}=await import(${JSON.stringify(serviceUrl)}); const service=await startService({configPath:process.argv[1],cloneDir:process.argv[2],storeFile:process.argv[3],port:0,identity:${JSON.stringify(identity)},logger:()=>{},env:process.env}); process.stdout.write('READY:'+service.server.address().port+'\\n');`;
>   const child = spawn(process.execPath, ["--experimental-sqlite", "--input-type=module", "-e", script, ctx.options.configPath, ctx.options.cloneDir, ctx.options.storeFile], { env: ctx.options.env, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
>   t.after(() => { if (child.exitCode === null) child.kill("SIGKILL"); });
>   let childError = "";
>   child.stderr.on("data", (chunk) => { childError += String(chunk); });
>   const exited = once(child, "exit");
>   const ready = await Promise.race([once(child.stdout, "data").then(([chunk]) => String(chunk)), exited.then(() => { throw new Error(`child exited before readiness: ${childError}`); })]);
>   const port = Number(/READY:(\d+)/u.exec(ready)?.[1]);
>   assert.ok(port, ready);
>   ctx.url = `http://127.0.0.1:${port}/mcp`;
>   await assert.rejects(tool(ctx.url, ctx.auth.owner, "spec_patch", { ...args, dryRun: false, expectedProposalHash: preview.data.proposalHash }));
>   assert.equal((await exited)[0], 46, childError);
>   const store = await createStore({ file: ctx.options.storeFile });
>   assert.equal(store.getPublicationReservation(`${project}/${spec}`, "1.0.1"), null);
>   store.close();
>   const protectedRef = await git(mirrorDir, ["for-each-ref", "--format=%(refname)", "refs/omp-spec-kit/pending/"]);
>   assert.match(protectedRef, /^refs\/omp-spec-kit\/pending\/[0-9a-f]{64}$/u);
>   const tagObject = await git(mirrorDir, ["rev-parse", protectedRef]);
>   const commit = await git(mirrorDir, ["rev-parse", `${tagObject}^{}`]);
>   await git(mirrorDir, ["gc", "--prune=now"]);
>   assert.equal(await git(ctx.bare, ["rev-parse", branch]), ctx.oldHead);
>   await ctx.restart();
>   const replay = await tool(ctx.url, ctx.auth.owner, "spec_patch", { ...args, dryRun: false, expectedProposalHash: preview.data.proposalHash });
>   assert.equal(replay.data?.outcome, "APPLIED", JSON.stringify(replay));
>   assert.equal(await git(ctx.bare, ["rev-parse", branch]), commit);
>   assert.equal(await git(ctx.bare, ["rev-parse", tagRef("1.0.1")]), tagObject);
>   assert.equal(ctx.service.store.getLedger(`${project}/${spec}`).find((row) => row.version === "1.0.1").commitSha, commit);
>   await assert.rejects(git(mirrorDir, ["rev-parse", "--verify", protectedRef]));
> });
> 
> test("crash after atomic Git push recovers the ledger without a second commit or tag", async (t) => {
>   const ctx = await setup(t);
>   const args = await migration(ctx, "1.0.1");
>   const preview = await tool(ctx.url, ctx.auth.owner, "spec_patch", { ...args, dryRun: true });
>   assert.equal(preview.data?.outcome, "PREVIEW", JSON.stringify(preview));
>   await ctx.stop();
>   const gitUrl = pathToFileURL(path.resolve("src/service/git.js")).href;
>   const serviceUrl = pathToFileURL(path.resolve("src/service/index.js")).href;
>   const script = `import {GitClient} from ${JSON.stringify(gitUrl)}; const original=GitClient.prototype.runBounded; GitClient.prototype.runBounded=async function(args,options){const result=await original.call(this,args,options); if(args[0]==='push'&&args.includes('--atomic')) process.exit(43); return result}; const {startService}=await import(${JSON.stringify(serviceUrl)}); const service=await startService({configPath:process.argv[1],cloneDir:process.argv[2],storeFile:process.argv[3],port:0,identity:${JSON.stringify(identity)},logger:()=>{},env:process.env}); process.stdout.write('READY:'+service.server.address().port+'\\n');`;
>   const child = spawn(process.execPath, ["--experimental-sqlite", "--input-type=module", "-e", script, ctx.options.configPath, ctx.options.cloneDir, ctx.options.storeFile], { env: ctx.options.env, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
>   t.after(() => { if (child.exitCode === null) child.kill("SIGKILL"); });
>   let childError = "";
>   child.stderr.on("data", (chunk) => { childError += String(chunk); });
>   const exited = once(child, "exit");
>   const ready = await Promise.race([once(child.stdout, "data").then(([chunk]) => String(chunk)), exited.then(() => { throw new Error(`child exited before readiness: ${childError}`); })]);
>   const port = Number(/READY:(\d+)/u.exec(ready)?.[1]);
>   assert.ok(port, ready);
>   ctx.url = `http://127.0.0.1:${port}/mcp`;
>   await assert.rejects(tool(ctx.url, ctx.auth.owner, "spec_patch", { ...args, dryRun: false, expectedProposalHash: preview.data.proposalHash }));
>   assert.equal((await exited)[0], 43, childError);
>   const store = await createStore({ file: ctx.options.storeFile });
>   const pending = store.getPublicationReservation(`${project}/${spec}`, "1.0.1");
>   assert.ok(pending);
>   assert.equal(store.getLedger(`${project}/${spec}`).some((row) => row.version === "1.0.1"), false);
>   store.close();
>   assert.equal(await git(ctx.bare, ["rev-parse", branch]), pending.commitSha);
>   assert.equal(await git(ctx.bare, ["rev-parse", tagRef("1.0.1")]), pending.tagObject);
>   await ctx.restart();
>   const replay = await tool(ctx.url, ctx.auth.owner, "spec_patch", { ...args, dryRun: false, expectedProposalHash: preview.data.proposalHash });
>   assert.equal(replay.data?.outcome, "APPLIED", JSON.stringify(replay));
>   assert.equal(await git(ctx.bare, ["rev-parse", branch]), pending.commitSha);
>   assert.equal(await git(ctx.bare, ["rev-parse", tagRef("1.0.1")]), pending.tagObject);
>   assert.equal(ctx.service.store.getPublicationReservation(`${project}/${spec}`, "1.0.1"), null);
>   assert.equal(ctx.service.store.getLedger(`${project}/${spec}`).find((row) => row.version === "1.0.1").commitSha, pending.commitSha);
> });
> 
> for (const beforeReservation of [false, true]) {
> test(beforeReservation ? "crash before ACTIVE merge reservation resumes the protected merge commit" : "crash before ACTIVE merge push resumes the reserved merge commit without losing the work branch", async (t) => {
>   const ctx = await setup(t);
>   const topic = "recover-merge";
>   const workBranch = `${branch}--${topic}`;
>   await git(ctx.bare, ["update-ref", `refs/heads/${workBranch}`, ctx.oldHead]);
>   const args = await migration(ctx, "1.0.1", topic);
>   const preview = await tool(ctx.url, ctx.auth.owner, "spec_patch", { ...args, dryRun: true });
>   assert.equal(preview.data?.outcome, "PREVIEW", JSON.stringify(preview));
>   const applied = await tool(ctx.url, ctx.auth.owner, "spec_patch", { ...args, dryRun: false, expectedProposalHash: preview.data.proposalHash });
>   assert.equal(applied.data?.outcome, "APPLIED", JSON.stringify(applied));
>   const topicHead = await git(ctx.bare, ["rev-parse", workBranch]);
>   const mirrorDir = (await ctx.service.mounts.ensureRepo(project, { fetch: false })).mirrorDir;
>   await ctx.stop();
>   const gitUrl = pathToFileURL(path.resolve("src/service/git.js")).href;
>   const serviceUrl = pathToFileURL(path.resolve("src/service/index.js")).href;
>   const injection = beforeReservation
>     ? "const original=GitClient.prototype.run; GitClient.prototype.run=async function(args,options){const result=await original.call(this,args,options); if(args[0]==='update-ref'&&args[1].startsWith('refs/omp-spec-kit/pending/')) process.exit(47); return result}"
>     : "const original=GitClient.prototype.runBounded; GitClient.prototype.runBounded=function(args,options){if(args[0]==='push'&&args.includes('--atomic')) process.exit(44); return original.call(this,args,options)}";
>   const script = `import {GitClient} from ${JSON.stringify(gitUrl)}; ${injection}; const {startService}=await import(${JSON.stringify(serviceUrl)}); const service=await startService({configPath:process.argv[1],cloneDir:process.argv[2],storeFile:process.argv[3],port:0,identity:${JSON.stringify(identity)},logger:()=>{},env:process.env}); process.stdout.write('READY:'+service.server.address().port+'\\n');`;
>   const child = spawn(process.execPath, ["--experimental-sqlite", "--input-type=module", "-e", script, ctx.options.configPath, ctx.options.cloneDir, ctx.options.storeFile], { env: ctx.options.env, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
>   t.after(() => { if (child.exitCode === null) child.kill("SIGKILL"); });
>   let childError = "";
>   child.stderr.on("data", (chunk) => { childError += String(chunk); });
>   const exited = once(child, "exit");
>   const ready = await Promise.race([once(child.stdout, "data").then(([chunk]) => String(chunk)), exited.then(() => { throw new Error(`child exited before readiness: ${childError}`); })]);
>   const port = Number(/READY:(\d+)/u.exec(ready)?.[1]);
>   assert.ok(port, ready);
>   ctx.url = `http://127.0.0.1:${port}/mcp`;
>   const mergeArgs = { action: "merge", project, spec, topic, requestId: "recover-merge-request" };
>   await assert.rejects(tool(ctx.url, ctx.auth.owner, "spec_branch", mergeArgs));
>   assert.equal((await exited)[0], beforeReservation ? 47 : 44, childError);
>   const store = await createStore({ file: ctx.options.storeFile });
>   let pending = store.getPublicationReservation(`${project}/${spec}`, "1.0.1");
>   const protectedRef = await git(mirrorDir, ["for-each-ref", "--format=%(refname)", "refs/omp-spec-kit/pending/"]);
>   assert.match(protectedRef, /^refs\/omp-spec-kit\/pending\/[0-9a-f]{64}$/u);
>   if (beforeReservation) {
>     assert.equal(pending, null);
>     const tagObject = await git(mirrorDir, ["rev-parse", protectedRef]);
>     pending = { requestHash: protectedRef.split("/").at(-1), tagObject, commitSha: await git(mirrorDir, ["rev-parse", `${tagObject}^{}`]) };
>   } else {
>     assert.ok(pending);
>     assert.equal(protectedRef, `refs/omp-spec-kit/pending/${pending.requestHash}`);
>   }
>   store.close();
>   assert.equal(await git(ctx.bare, ["rev-parse", branch]), ctx.oldHead);
>   assert.equal(await git(ctx.bare, ["rev-parse", workBranch]), topicHead);
>   assert.equal(await git(mirrorDir, ["rev-parse", protectedRef]), pending.tagObject);
>   await git(mirrorDir, ["gc", "--prune=now"]);
>   assert.equal(await git(mirrorDir, ["rev-parse", `${pending.tagObject}^{}`]), pending.commitSha);
>   await ctx.restart();
>   const recovered = await tool(ctx.url, ctx.auth.owner, "spec_branch", mergeArgs);
>   assert.equal(recovered.ok, true, JSON.stringify(recovered.error));
>   assert.equal(recovered.data.commit, pending.commitSha);
>   assert.equal(await git(ctx.bare, ["rev-parse", branch]), pending.commitSha);
>   assert.equal(await git(ctx.bare, ["rev-parse", tagRef("1.0.1")]), pending.tagObject);
>   assert.equal(ctx.service.store.getPublicationReservation(`${project}/${spec}`, "1.0.1"), null);
>   assert.equal(ctx.service.store.getLedger(`${project}/${spec}`).find((row) => row.version === "1.0.1").commitSha, pending.commitSha);
>   await assert.rejects(git(mirrorDir, ["rev-parse", "--verify", protectedRef]));
> });
> }
> 
> test("crash after ACTIVE merge push recovers its ledger and safely removes the merged work branch", async (t) => {
>   const ctx = await setup(t);
>   const topic = "recover-landed-merge";
>   const workBranch = `${branch}--${topic}`;
>   await git(ctx.bare, ["update-ref", `refs/heads/${workBranch}`, ctx.oldHead]);
>   const args = await migration(ctx, "1.0.1", topic);
>   const preview = await tool(ctx.url, ctx.auth.owner, "spec_patch", { ...args, dryRun: true });
>   assert.equal(preview.data?.outcome, "PREVIEW", JSON.stringify(preview));
>   const applied = await tool(ctx.url, ctx.auth.owner, "spec_patch", { ...args, dryRun: false, expectedProposalHash: preview.data.proposalHash });
>   assert.equal(applied.data?.outcome, "APPLIED", JSON.stringify(applied));
>   await ctx.stop();
>   const gitUrl = pathToFileURL(path.resolve("src/service/git.js")).href;
>   const serviceUrl = pathToFileURL(path.resolve("src/service/index.js")).href;
>   const script = `import {GitClient} from ${JSON.stringify(gitUrl)}; const original=GitClient.prototype.runBounded; GitClient.prototype.runBounded=async function(args,options){const result=await original.call(this,args,options); if(args[0]==='push'&&args.includes('--atomic')) process.exit(45); return result}; const {startService}=await import(${JSON.stringify(serviceUrl)}); const service=await startService({configPath:process.argv[1],cloneDir:process.argv[2],storeFile:process.argv[3],port:0,identity:${JSON.stringify(identity)},logger:()=>{},env:process.env}); process.stdout.write('READY:'+service.server.address().port+'\\n');`;
>   const child = spawn(process.execPath, ["--experimental-sqlite", "--input-type=module", "-e", script, ctx.options.configPath, ctx.options.cloneDir, ctx.options.storeFile], { env: ctx.options.env, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
>   t.after(() => { if (child.exitCode === null) child.kill("SIGKILL"); });
>   let childError = "";
>   child.stderr.on("data", (chunk) => { childError += String(chunk); });
>   const exited = once(child, "exit");
>   const ready = await Promise.race([once(child.stdout, "data").then(([chunk]) => String(chunk)), exited.then(() => { throw new Error(`child exited before readiness: ${childError}`); })]);
>   const port = Number(/READY:(\d+)/u.exec(ready)?.[1]);
>   assert.ok(port, ready);
>   ctx.url = `http://127.0.0.1:${port}/mcp`;
>   const mergeArgs = { action: "merge", project, spec, topic, requestId: "recover-landed-merge-request" };
>   await assert.rejects(tool(ctx.url, ctx.auth.owner, "spec_branch", mergeArgs));
>   assert.equal((await exited)[0], 45, childError);
>   const store = await createStore({ file: ctx.options.storeFile });
>   const pending = store.getPublicationReservation(`${project}/${spec}`, "1.0.1");
>   assert.ok(pending);
>   store.close();
>   assert.equal(await git(ctx.bare, ["rev-parse", branch]), pending.commitSha);
>   await ctx.restart();
>   const recovered = await tool(ctx.url, ctx.auth.owner, "spec_branch", mergeArgs);
>   assert.equal(recovered.ok, true, JSON.stringify(recovered.error));
>   assert.equal(await git(ctx.bare, ["rev-parse", branch]), pending.commitSha);
>   assert.equal(await git(ctx.bare, ["rev-parse", tagRef("1.0.1")]), pending.tagObject);
>   assert.equal(ctx.service.store.getPublicationReservation(`${project}/${spec}`, "1.0.1"), null);
>   assert.equal(ctx.service.store.getLedger(`${project}/${spec}`).find((row) => row.version === "1.0.1").commitSha, pending.commitSha);
>   await assert.rejects(git(ctx.bare, ["rev-parse", "--verify", `refs/heads/${workBranch}`]));
> });
> 

> tests/service/http.test.mjs
> import { serviceKernelFixture } from "./lib/service-kernel-fixture.mjs";
> import assert from "node:assert/strict";
> import { execFile } from "node:child_process";
> import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
> import { DatabaseSync } from "node:sqlite";
> import { tmpdir } from "node:os";
> import path from "node:path";
> import { promisify } from "node:util";
> import { after, describe, it } from "node:test";
> import { startService } from "../../src/service/index.js";
> import { loadLiveFixture } from "../e2e/lib/live-fixture.mjs";
> import { seedSpecBranch } from "./lib/spec-repo.mjs";
> 
> const execFileAsync = promisify(execFile);
> const IDENTITY = { name: "spec-bot", email: "bot@example.invalid" };
> const servers = [];
> const services = [];
> const tempDirs = [];
> after(async () => {
>   for (const service of services) {
>     service.sync?.stop();
>     service.store?.close?.();
>   }
>   await Promise.all(servers.map((server) => new Promise((resolve) => server.close(resolve))));
>   await Promise.all(tempDirs.map((dir) => rm(dir, { recursive: true, force: true }).catch(() => {})));
> });
> 
> async function tempDir(prefix) {
>   const dir = await mkdtemp(path.join(tmpdir(), prefix));
>   tempDirs.push(dir);
>   return dir;
> }
> 
> /** Bare specs repo with one seeded project + a live-auth service in front of it. */
> async function setup({ projects = ["stgmt/alpha"], unbound = [], extraSpecs = [] } = {}) {
>   const fixture = await loadLiveFixture();
>   const base = await tempDir("spec-http-");
>   const bare = path.join(base, "specs.git");
>   await execFileAsync("git", ["init", "--bare", "--initial-branch=main", bare]);
>   await seedSpecBranch(bare, { project: "stgmt/alpha", spec: "spec-kernel", files: await serviceKernelFixture() });
>   for (const { project, spec } of extraSpecs) {
>     await seedSpecBranch(bare, { project, spec, files: await serviceKernelFixture(spec) });
>   }
> 
>   const configPath = await fixture.writeServiceConfig(bare, { projects });
>   if (unbound.length > 0) {
>     const config = JSON.parse(await readFile(configPath, "utf8"));
>     config.bindings = config.bindings.filter((binding) => !unbound.includes(binding.project));
>     await writeFile(configPath, JSON.stringify(config, null, 2));
>   }
>   const storePath = path.join(base, "registry.db");
>   const service = await startService({ configPath, storePath, cloneDir: path.join(base, "clone"), port: 0, identity: IDENTITY, logger: () => {} });
>   servers.push(service.server);
>   services.push(service);
>   const api = `http://127.0.0.1:${service.server.address().port}`;
>   await fixture.activateService({ api, projects });
>   return { fixture, service, bare, storePath, url: `${api}/mcp` };
> }
> 
> async function rpc(url, body, token) {
>   const response = await fetch(url, {
>     method: "POST",
>     headers: {
>       "content-type": "application/json",
>       accept: "application/json, text/event-stream",
>       ...(token ? { authorization: `Bearer ${token}` } : {}),
>     },
>     body: JSON.stringify(body),
>   });
>   const text = await response.text();
>   let json = null;
>   try {
>     json = JSON.parse(text);
>   } catch {}
>   return { status: response.status, sessionId: response.headers.get("mcp-session-id"), json, text };
> }
> 
> async function callTool(url, token, name, args) {
>   const { json } = await rpc(url, { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }, token);
>   return json?.result;
> }
> 
> function withoutProvenance(envelope) {
>   const copy = { ...envelope };
>   delete copy.provenance;
>   return copy;
> }
> 
> describe("POST /mcp — official SDK, stateless, registry-verified callers", () => {
>   it("serves tools/list and tools/call for a verified writer without an initialize handshake", async () => {
>     const { fixture, url } = await setup();
>     const token = await fixture.userToken("alice");
>     const listed = await rpc(url, { jsonrpc: "2.0", id: 1, method: "tools/list" }, token);
>     assert.equal(listed.status, 200);
>     assert.equal(listed.sessionId, null);
>     const names = listed.json.result.tools.map((tool) => tool.name);
>     assert.equal(names.length, 15, "9 kernel tools + 5 service ops + spec_repo for a writer");
>     assert.ok(names.includes("spec_patch"));
>     assert.ok(names.includes("spec_branch"));
>     assert.equal(names.includes("spec_evidence"), false);
>     const removedUpload = await fetch(`${url.replace(/\/mcp$/u, "")}/evidence?project=stgmt%2Falpha`, {
>       method: "POST",
>       headers: { authorization: `Bearer ${token}`, "content-type": "application/x-ndjson" },
>       body: "{}\n",
>     });
>     assert.equal(removedUpload.status, 404);
> 
>     const result = await callTool(url, token, "spec_catalog", { view: "specs", requestId: "http-1" });
>     assert.equal(result.isError, false, JSON.stringify(result.structuredContent?.error ?? {}));
>     const envelope = result.structuredContent;
>     assert.equal(envelope.ok, true);
>     assert.equal(envelope.operation, "catalog");
>     assert.equal(envelope.schemaVersion, "spec-kernel@2");
>     assert.deepEqual(envelope.data.specs, ["spec-kernel"]);
> 
>     const branchResult = await callTool(url, token, "spec_catalog", { view: "branches", requestId: "http-branches" });
>     assert.equal(branchResult.isError, false, JSON.stringify(branchResult.structuredContent?.error ?? {}));
>     const branchData = branchResult.structuredContent.data;
>     assert.equal(branchData.kind, "branches");
>     assert.deepEqual(branchData.branches.map((entry) => entry.branch), ["spec-spec-kernel"]);
>     assert.equal(branchData.branches[0].kind, "spec");
> 
>     const status = await fetch(`${url.replace(/\/mcp$/u, "")}/status`, { headers: { authorization: `Bearer ${token}` } });
>     assert.equal(status.status, 200);
>     const statusBody = await status.json();
>     assert.deepEqual(statusBody.projects.map((entry) => [entry.project, entry.binding, entry.specs, entry.setup.required]), [["stgmt/alpha", "active", 1, false]]);
>   });
> 
>   it("accepts a bounded MCP JSON request larger than the previous 4 MiB parser cap", async () => {
>     const { fixture, url } = await setup();
>     const token = await fixture.userToken("alice");
>     const response = await rpc(url, {
>       jsonrpc: "2.0",
>       id: "large-mcp-request",
>       method: "tools/call",
>       params: {
>         name: "spec_catalog",
>         arguments: { view: "types", requestId: "large-mcp-request", padding: "x".repeat(5 * 1024 * 1024) },
>       },
>     }, token);
>     assert.equal(response.status, 200, response.text.slice(0, 500));
>     assert.ok(response.json?.result || response.json?.error, "the oversized-to-old-cap body reached MCP JSON-RPC handling");
>   });
> 
>   it("deletes a demo-marked spec through the hosted spec_branch surface", async () => {
>     const { fixture, url } = await setup();
>     const token = await fixture.userToken("alice");
>     const created = await callTool(url, token, "spec_branch", { action: "create", spec: "demo-http", demo: true, requestId: "demo-create" });
>     assert.equal(created.isError, false, JSON.stringify(created.structuredContent?.error ?? {}));
>     const deleted = await callTool(url, token, "spec_branch", { action: "deleteSpec", spec: "demo-http", requestId: "demo-delete" });
>     assert.equal(deleted.isError, false, JSON.stringify(deleted.structuredContent?.error ?? {}));
>     assert.equal(deleted.structuredContent.data.action, "deleteSpec");
>   });
> 
> 
>   it("reports SETUP_REQUIRED only for an unbound project and keeps the bound one working", async () => {
>     const { fixture, url } = await setup({ projects: ["stgmt/alpha", "stgmt/beta"], unbound: ["stgmt/beta"] });
>     const token = await fixture.userToken("alice");
>     const unbound = await callTool(url, token, "spec_catalog", { project: "stgmt/beta", view: "specs" });
>     assert.equal(unbound.isError, true);
>     assert.equal(unbound.structuredContent.error.code, "SETUP_REQUIRED");
>     assert.equal(unbound.structuredContent.error.causeCode, "REPO_BINDING_REQUIRED");
>     assert.match(unbound.structuredContent.error.message, /spec_repo/u, "setup names the tool call an agent must make");
> 
>     const bound = await callTool(url, token, "spec_catalog", { project: "stgmt/alpha", view: "specs" });
>     assert.equal(bound.isError, false, JSON.stringify(bound.structuredContent?.error ?? {}));
>     assert.deepEqual(bound.structuredContent.data.specs, ["spec-kernel"]);
> 
>     const status = await fetch(`${url.replace(/\/mcp$/u, "")}/status`, { headers: { authorization: `Bearer ${token}` } });
>     const projects = (await status.json()).projects;
>     assert.deepEqual(projects.map((entry) => [entry.project, entry.binding, entry.setup.required]), [
>       ["stgmt/alpha", "active", false],
>       ["stgmt/beta", "required", true],
>     ]);
>   });
> 
>   it("rejects GET and DELETE with 405 and anonymous calls with 401", async () => {
>     const { url } = await setup();
>     assert.equal((await fetch(url)).status, 405);
>     assert.equal((await fetch(url, { method: "DELETE" })).status, 405);
>     const anonymous = await rpc(url, { jsonrpc: "2.0", id: 1, method: "tools/list" });
>     assert.equal(anonymous.status, 401);
>     assert.match(anonymous.json.error, /MISSING_TOKEN/);
>   });
> 
>   it("honors the project parameter and refuses out-of-scope projects", async () => {
>     const { fixture, url } = await setup({ projects: ["stgmt/alpha", "stgmt/beta"] });
>     const token = await fixture.userToken("alice");
>     const alpha = (await callTool(url, token, "spec_catalog", { project: "stgmt/alpha", view: "specs" })).structuredContent;
>     const beta = (await callTool(url, token, "spec_catalog", { project: "stgmt/beta", view: "specs" })).structuredContent;
>     assert.deepEqual(alpha.data.specs, ["spec-kernel"]);
>     assert.deepEqual(beta.data.specs, []);
> 
>     const outOfScope = await callTool(url, token, "spec_catalog", { project: "acme/unknown", view: "specs" });
>     assert.equal(outOfScope.isError, true);
>     assert.match(outOfScope.structuredContent.error.message, /outside the caller's allowed set/);
>   });
> 
>   it("advertises project on every tool's input schema", async () => {
>     const { fixture, url } = await setup();
>     const token = await fixture.userToken("alice");
>     const listed = await rpc(url, { jsonrpc: "2.0", id: 1, method: "tools/list" }, token);
>     assert.equal(listed.status, 200);
>     for (const tool of listed.json.result.tools) {
>       assert.equal(tool.inputSchema?.properties?.project?.type, "string", `${tool.name} must advertise project`);
>       assert.equal(tool.inputSchema?.properties?.declaredWorktree?.type, "string", `${tool.name} must advertise declaredWorktree`);
>       assert.equal((tool.inputSchema.required ?? []).includes("project"), false, `${tool.name} must not require project`);
>       // The root object closes unknown keys: an advertised argument cannot be
>       // rejected by a branch that does not repeat it.
>       assert.equal(tool.inputSchema.additionalProperties, false, `${tool.name} must close unknown root keys`);
>       for (const branch of tool.inputSchema.oneOf ?? []) {
>         assert.ok(!(branch.required ?? []).includes("project"), `${tool.name} branch must not require project`);
>       }
>     }
>     const initialized = await rpc(url, { jsonrpc: "2.0", id: 2, method: "initialize", params: { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "t", version: "1" } } }, token);
>     const instructions = initialized.json.result.instructions;
>     assert.match(instructions, /optional project/u);
>     assert.match(instructions, /local stdio\/test transport/u, "instructions describe worktree routing as local-only");
>   });
> 
>   it("honors a per-call project across A/B/A on one connection while the session default stays unchanged", async () => {
>     const { fixture, url } = await setup({ projects: ["stgmt/alpha", "stgmt/beta"], extraSpecs: [{ project: "stgmt/beta", spec: "spec-beta" }] });
>     const token = await fixture.userToken("alice");
>     const session = await rpc(url, { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "t", version: "1" } } }, token);
>     assert.equal(session.status, 200);
> 
>     const first = (await callTool(url, token, "spec_catalog", { project: "stgmt/alpha", view: "specs", requestId: "aba-1" })).structuredContent;
>     const second = (await callTool(url, token, "spec_catalog", { project: "stgmt/beta", view: "specs", requestId: "aba-2" })).structuredContent;
>     const third = (await callTool(url, token, "spec_catalog", { project: "stgmt/alpha", view: "specs", requestId: "aba-3" })).structuredContent;
> 
>     assert.deepEqual(first.data.specs, ["spec-kernel"]);
>     assert.deepEqual(second.data.specs, ["spec-beta"]);
>     assert.deepEqual(third.data.specs, ["spec-kernel"], "returning to A yields A's catalog again");
> 
>     assert.equal(first.provenance.project, "stgmt/alpha");
>     assert.equal(second.provenance.project, "stgmt/beta");
>     assert.equal(third.provenance.project, "stgmt/alpha");
> 
>     // The explicit per-call selection did not replace any session default.
>     const unselected = await callTool(url, token, "spec_catalog", { view: "specs", requestId: "aba-4" });
>     assert.equal(unselected.isError, true);
>     assert.equal(unselected.structuredContent.error.code, "PROJECT_SELECTION_REQUIRED", "two candidate scopes and no default: the caller must choose, and nothing was stored by the cross-project calls");
>     assert.deepEqual(unselected.structuredContent.error.candidates.sort(), ["stgmt/alpha", "stgmt/beta"]);
>   });
> 
>   it("records the project that actually served each hosted call in the audit log", async () => {
>     const { fixture, url, storePath } = await setup({ projects: ["stgmt/alpha", "stgmt/beta"], extraSpecs: [{ project: "stgmt/beta", spec: "spec-beta" }] });
>     const token = await fixture.userToken("alice");
>     const sequence = ["stgmt/alpha", "stgmt/beta", "stgmt/alpha"];
>     for (const [index, project] of sequence.entries()) {
>       const result = await callTool(url, token, "spec_catalog", { project, view: "specs", requestId: `audit-${index}` });
>       assert.equal(result.isError, false, JSON.stringify(result.structuredContent?.error ?? {}));
>       assert.equal(result.structuredContent.provenance.project, project);
>     }
> 
>     const db = new DatabaseSync(storePath);
>     const rows = db.prepare("SELECT project, op, request_id FROM access_log WHERE request_id LIKE 'audit-%' ORDER BY id").all();
>     db.close();
>     assert.deepEqual(
>       rows.map((row) => ({ project: row.project, op: row.op, requestId: row.request_id })),
>       sequence.map((project, index) => ({ project, op: "spec_catalog", requestId: `audit-${index}` })),
>       "each audit row names the project that served that call, not the session default",
>     );
>   });
> 
>   it("refuses declaredWorktree on the hosted transport instead of routing by a local path", async () => {
>     const { fixture, url } = await setup();
>     const token = await fixture.userToken("alice");
>     const result = await callTool(url, token, "spec_catalog", { project: "stgmt/alpha", declaredWorktree: path.resolve("."), view: "specs" });
>     assert.equal(result.isError, true);
>     assert.equal(result.structuredContent.error.code, "WORKTREE_ROUTING_UNSUPPORTED");
>     assert.match(result.structuredContent.error.message, /local stdio\/test transport/u);
>     assert.match(result.structuredContent.error.message, /project argument/u);
>   });
> 
>   it("refuses an unconfigured or malformed project before any corpus read", async () => {
>     const { fixture, url } = await setup({ projects: ["stgmt/alpha", "stgmt/beta"] });
>     const token = await fixture.userToken("alice");
>     const numeric = await callTool(url, token, "spec_catalog", { project: 42, view: "specs" });
>     assert.equal(numeric.isError, true);
>     assert.equal(numeric.structuredContent.error.code, "INVALID_REQUEST");
>     assert.equal(numeric.structuredContent.error.parameter, "project");
> 
>     const missing = await callTool(url, token, "spec_documents", { action: "list", spec: "spec-kernel" });
>     assert.equal(missing.isError, true);
>     assert.equal(missing.structuredContent.error.code, "PROJECT_SELECTION_REQUIRED");
>     assert.match(missing.structuredContent.error.message, /pass project/u);
>   });
> 
>   it("reports the selected project and binding truthfully through mcp_preflight", async () => {
>     const { fixture, url } = await setup({ projects: ["stgmt/alpha", "stgmt/beta"] });
>     const token = await fixture.userToken("alice");
>     const result = await callTool(url, token, "mcp_preflight", { project: "stgmt/alpha" });
>     assert.equal(result.isError, false, JSON.stringify(result.structuredContent?.error ?? {}));
>     const data = result.structuredContent.data;
>     assert.equal(result.structuredContent.provenance.project, "stgmt/alpha");
>     assert.equal(data.connection.healthy, true);
>     assert.equal(data.connection.transport, "http");
>     assert.equal(data.project.selected, "stgmt/alpha");
>     assert.equal(data.project.source, "explicit");
>     assert.equal(data.repository.binding, "active");
>     assert.equal(data.worktree.transport, "http");
>     assert.equal(data.worktree.declared, false);
>     assert.equal(data.corpus.present, true);
>     assert.equal(data.mutationReady, true);
>     assert.equal("matchesResolvedRoot" in data.worktree, false, "no self-comparison root match");
>     assert.equal(typeof data.repository.rootId, "string");
>     assert.doesNotMatch(JSON.stringify(data.repository), /[A-Za-z]:[\\/]/u, "no absolute path is echoed");
>     assert.equal(data.setup.required, false);
>   });
> 
>   it("refuses a caller without a registry token", async () => {
>     const { fixture, url } = await setup();
>     const daveToken = await fixture.userToken("dave");
>     const response = await rpc(url, { jsonrpc: "2.0", id: 1, method: "tools/list" }, daveToken);
>     assert.equal(response.status, 401);
>     assert.match(response.json.error, /MISSING_TOKEN/u);
>   });
> 
>   it("filters tools/list by role (reader has no write tools)", async () => {
>     const { fixture, url } = await setup();
>     const bobToken = await fixture.userToken("bob");
>     const listed = await rpc(url, { jsonrpc: "2.0", id: 1, method: "tools/list" }, bobToken);
>     assert.equal(listed.status, 200);
>     const tools = listed.json.result.tools;
>     const names = tools.map((tool) => tool.name);
>     assert.equal(names.length, 11, "reader sees 8 reads + registry + drift + spec_repo");
>     assert.ok(!names.includes("spec_patch"), "a mutating-only tool is hidden");
>     assert.ok(!names.includes("spec_claim"), "a mutating-only tool is hidden");
>     assert.ok(!names.includes("spec_branch"), "a mutating-only tool is hidden");
>     // spec_repo stays visible because it carries read-only actions, and its
>     // advertised truth is the union of those actions: mutating overall.
>     const repo = tools.find((tool) => tool.name === "spec_repo");
>     assert.ok(repo, "spec_repo stays visible for its read-only actions");
>     assert.equal(repo.annotations.readOnlyHint, false, "a tool with mutating actions is not advertised read-only");
>     const actions = repo.inputSchema.oneOf.map((branch) => branch.properties.action.enum[0]).sort();
>     assert.deepEqual(actions, ["bind", "bindings", "probe", "register", "status", "unbind"], "every action is advertised once");
>     // The root closes unknown keys and declares the transport context once; a
>     // caller that passes an undeclared field is rejected by the root, which is
>     // exactly what validateContractArguments enforces.
>     assert.equal(repo.inputSchema.additionalProperties, false, "the root closes unknown keys");
>     assert.ok(Object.keys(repo.inputSchema.properties).includes("project"), "the root accepts the transport project");
>     for (const branch of repo.inputSchema.oneOf) {
>       assert.equal(branch.additionalProperties, undefined, `branch ${branch.title} does not duplicate the root closure`);
>     }
>   });
> 
>   it("returns envelopes identical to the kernel dispatch modulo provenance", async () => {
>     const { fixture, service, url } = await setup();
>     const token = await fixture.userToken("alice");
>     for (const [tool, operation, args] of [
>       ["spec_catalog", "catalog", { view: "specs" }],
>       ["spec_catalog", "catalog", { view: "types" }],
>       ["spec_entities", "entities", { mode: "find", kinds: ["FUNCTIONAL_REQUIREMENT"] }],
>       ["spec_documents", "documents", { action: "list", spec: "spec-kernel" }],
>     ]) {
>       const viaHttp = (await callTool(url, token, tool, { ...args, requestId: "parity" })).structuredContent;
>       const viaKernel = await service.mounts.serviceFor("stgmt/alpha").runQuery(operation, args, { requestId: "parity" });
>       assert.deepEqual(withoutProvenance(viaHttp), withoutProvenance(viaKernel), `parity failed for ${tool}`);
>     }
>   });
> });
> 

> tests/service/integration.test.mjs
> import { serviceKernelFixture } from "./lib/service-kernel-fixture.mjs";
> import assert from "node:assert/strict";
> import { execFile } from "node:child_process";
> import { mkdir, mkdtemp, rm, stat, writeFile } from "node:fs/promises";
> import { tmpdir } from "node:os";
> import path from "node:path";
> import { promisify } from "node:util";
> import { after, describe, it } from "node:test";
> import { bootService } from "../../src/service/index.js";
> import { seedSpecBranch } from "./lib/spec-repo.mjs";
> 
> const execFileAsync = promisify(execFile);
> const tempDirs = [];
> const stores = [];
> after(async () => {
>   for (const store of stores) store?.close?.();
>   await Promise.all(tempDirs.map((dir) => rm(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 })));
> });
> 
> async function tempDir(prefix) {
>   const dir = await mkdtemp(path.join(tmpdir(), prefix));
>   tempDirs.push(dir);
>   return dir;
> }
> 
> async function git(cwd, args) {
>   return (await execFileAsync("git", args, { cwd })).stdout.trim();
> }
> 
> const IDENTITY = { name: "spec-bot", email: "bot@example.invalid" };
> 
> async function configFor(base, bare) {
>   const configPath = path.join(base, "projects.json");
>   await writeFile(configPath, JSON.stringify({
>     projects: [{ id: "stgmt/alpha" }],
>     bindings: [{ project: "stgmt/alpha", repoUrl: bare }],
>     auth: { mode: "registry" },
>   }));
>   return configPath;
> }
> 
> describe("service boot on a local bare remote", () => {
>   it("reads every canonical spec branch and reports ready", async () => {
>     const base = await tempDir("spec-service-");
>     const bare = path.join(base, "specs.git");
>     await execFileAsync("git", ["init", "--bare", "--initial-branch=main", bare]);
>     await seedSpecBranch(bare, { project: "stgmt/alpha", spec: "spec-kernel", files: await serviceKernelFixture() });
>     const cloneDir = path.join(base, "clone");
>     const configPath = await configFor(base, bare);
> 
>     const { report, mounts, store } = await bootService({ configPath, cloneDir, identity: IDENTITY, logger: () => {} });
>     stores.push(store);
>     assert.equal(report["stgmt/alpha"].graphStatus, "ready");
>     const root = await mounts.resolveProjectRoot("stgmt/alpha");
>     assert.equal((await stat(path.join(root, ".specs", "spec-kernel", "README.md"))).isFile(), true);
>     assert.equal(await git(bare, ["rev-parse", "--verify", "refs/heads/spec-spec-kernel"]).then(() => true), true);
>     // Boot never writes a skeleton commit: the branch is exactly what the
>     // operator seeded.
>     assert.equal(await git(bare, ["rev-list", "--count", "refs/heads/spec-spec-kernel"]), "1");
>   });
> 
>   it("second boot is idempotent and clears stale transaction artifacts", async () => {
>     const base = await tempDir("spec-service-");
>     const bare = path.join(base, "specs.git");
>     await execFileAsync("git", ["init", "--bare", "--initial-branch=main", bare]);
>     await seedSpecBranch(bare, { project: "stgmt/alpha", spec: "spec-kernel", files: await serviceKernelFixture() });
>     const cloneDir = path.join(base, "clone");
>     const configPath = await configFor(base, bare);
>     const { mounts, store } = await bootService({ configPath, cloneDir, identity: IDENTITY, logger: () => {} });
>     stores.push(store);
>     const commitsAfterFirst = Number(await git(bare, ["rev-list", "--count", "refs/heads/spec-spec-kernel"]));
> 
>     const root = await mounts.resolveProjectRoot("stgmt/alpha");
>     const specsDir = path.join(root, ".specs");
>     await mkdir(path.join(specsDir, ".omp-spec-kit-staging"), { recursive: true });
>     await writeFile(path.join(specsDir, ".omp-spec-kit-write.lock"), JSON.stringify({ pid: 999999999, requestId: "stale" }));
> 
>     const { report } = await bootService({ configPath, cloneDir, identity: IDENTITY, store, logger: () => {} });
>     assert.equal(report["stgmt/alpha"].graphStatus, "ready");
>     await assert.rejects(() => stat(path.join(specsDir, ".omp-spec-kit-write.lock")));
>     await assert.rejects(() => stat(path.join(specsDir, ".omp-spec-kit-staging")));
>     const commitsAfterSecond = Number(await git(bare, ["rev-list", "--count", "refs/heads/spec-spec-kernel"]));
>     assert.equal(commitsAfterSecond, commitsAfterFirst);
>   });
> });
> 

> tests/service/lib/migration-http-auth.mjs
> const TEST_BOOTSTRAP_TOKEN = "registry-test-bootstrap-token-0123456789";
> 
> /**
>  * Registry-auth test fixture: config plus owner/writer tokens provisioned
>  * through the owner-only admin API of each started service. There is no
>  * external IdP and no YouTrack protocol stub.
>  */
> export async function startMigrationAuthMock() {
>   const saved = {
>     token: process.env.SPEC_REGISTRY_BOOTSTRAP_TOKEN,
>     login: process.env.SPEC_REGISTRY_BOOTSTRAP_LOGIN,
>     role: process.env.SPEC_REGISTRY_BOOTSTRAP_ROLE,
>     projects: process.env.SPEC_REGISTRY_BOOTSTRAP_PROJECTS,
>   };
>   process.env.SPEC_REGISTRY_BOOTSTRAP_TOKEN = TEST_BOOTSTRAP_TOKEN;
>   delete process.env.SPEC_REGISTRY_BOOTSTRAP_LOGIN;
>   delete process.env.SPEC_REGISTRY_BOOTSTRAP_ROLE;
>   delete process.env.SPEC_REGISTRY_BOOTSTRAP_PROJECTS;
>   const auth = {
>     calls: [],
>     owner: null,
>     writer: null,
>     config(project, repoUrl) {
>       return {
>         projects: [{ id: project }],
>         bindings: [{ project, repoUrl }],
>         auth: { mode: "registry" },
>       };
>     },
>     async provision(api, projects) {
>       const headers = { "content-type": "application/json", authorization: `Bearer ${TEST_BOOTSTRAP_TOKEN}` };
>       const provisionOne = async (login, role) => {
>         const principal = await fetch(`${api}/access/principals`, {
>           method: "POST", headers,
>           body: JSON.stringify({ login, role, projects }),
>         });
>         if (!principal.ok) throw new Error(`fixture: cannot provision ${login}: ${principal.status} ${await principal.text()}`);
>         const issued = await fetch(`${api}/access/tokens`, {
>           method: "POST", headers, body: JSON.stringify({ login }),
>         });
>         if (!issued.ok) throw new Error(`fixture: cannot issue token for ${login}: ${issued.status} ${await issued.text()}`);
>         return (await issued.json()).token;
>       };
>       auth.owner = await provisionOne("carol", "owner");
>       auth.writer = await provisionOne("alice", "writer");
>       return { owner: auth.owner, writer: auth.writer };
>     },
>     async close() {
>       if (saved.token === undefined) delete process.env.SPEC_REGISTRY_BOOTSTRAP_TOKEN;
>       else process.env.SPEC_REGISTRY_BOOTSTRAP_TOKEN = saved.token;
>       if (saved.login === undefined) delete process.env.SPEC_REGISTRY_BOOTSTRAP_LOGIN;
>       else process.env.SPEC_REGISTRY_BOOTSTRAP_LOGIN = saved.login;
>       if (saved.role === undefined) delete process.env.SPEC_REGISTRY_BOOTSTRAP_ROLE;
>       else process.env.SPEC_REGISTRY_BOOTSTRAP_ROLE = saved.role;
>       if (saved.projects === undefined) delete process.env.SPEC_REGISTRY_BOOTSTRAP_PROJECTS;
>       else process.env.SPEC_REGISTRY_BOOTSTRAP_PROJECTS = saved.projects;
>     },
>   };
>   return auth;
> }
> 

> tests/service/lib/scoped-service.mjs
> import { serviceKernelFixture } from "./service-kernel-fixture.mjs";
> import { execFile } from "node:child_process";
> import { mkdtemp, rm, writeFile } from "node:fs/promises";
> import { tmpdir } from "node:os";
> import path from "node:path";
> import { pathToFileURL } from "node:url";
> import { promisify } from "node:util";
> import { startService } from "../../../src/service/index.js";
> import { loadLiveFixture } from "../../e2e/lib/live-fixture.mjs";
> import { seedSpecBranch } from "./spec-repo.mjs";
> 
> const execFileAsync = promisify(execFile);
> const IDENTITY = { name: "spec-bot", email: "bot@example.invalid" };
> const SECRETS_KEY = "suite-secrets-key-0123456789";
> 
> const servers = [];
> const services = [];
> const tempDirs = [];
> 
> /** Close everything a scoped-service test started, in reverse order. */
> export async function closeScopedServices() {
>   for (const service of services.splice(0)) {
>     service.sync?.stop();
>     service.store?.close?.();
>   }
>   await Promise.all(servers.splice(0).map((server) => new Promise((resolve) => server.close(resolve))));
>   await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true }).catch(() => {})));
> }
> 
> async function tempDir(prefix) {
>   const dir = await mkdtemp(path.join(tmpdir(), prefix));
>   tempDirs.push(dir);
>   return dir;
> }
> 
> /**
>  * One specs repo per project so a leak is visible in the data, not only in a
>  * scope refusal. `unbound` drops that project's config binding while keeping
>  * the project configured, which is exactly the "fresh setup" case.
>  */
> export async function setupScopedService({ projects = ["stgmt/alpha", "stgmt/beta"], tenants, unbound = [] } = {}) {
>   const fixture = await loadLiveFixture();
>   const base = await tempDir("spec-scope-");
>   const repos = {};
>   for (const project of projects) {
>     const bare = path.join(base, `${project.replace("/", "-")}.git`);
>     await execFileAsync("git", ["init", "--bare", "--initial-branch=main", bare]);
>     const slug = project === "stgmt/alpha" ? "spec-kernel" : `spec-${project.split("/")[1]}`;
>     await seedSpecBranch(bare, {
>       project,
>       spec: slug,
>       repoUrl: pathToFileURL(bare).href,
>       files: { ...await serviceKernelFixture(slug), "README.md": `# ${project}\n\nStatus: ACTIVE\nVersion: 1.0.0\n` },
>     });
>     repos[project] = { bare, url: pathToFileURL(bare).href, spec: slug };
>   }
> 
>   const config = fixture.serviceConfigFor(repos["stgmt/alpha"].bare, { projects });
>   config.bindings = projects
>     .filter((project) => !unbound.includes(project))
>     .map((project) => ({ project, repoUrl: repos[project].bare }));
>   config.repoPolicy = { allowedHosts: ["file"] };
>   const configPath = path.join(base, "projects.json");
>   await writeFile(configPath, JSON.stringify(config, null, 2));
> 
>   const service = await startService({
>     configPath,
>     cloneDir: path.join(base, "clone"),
>     storeFile: path.join(base, "registry.db"),
>     port: 0,
>     identity: IDENTITY,
>     logger: () => {},
>     env: { ...process.env, SPEC_REGISTRY_SECRETS_KEY: SECRETS_KEY },
>   });
>   servers.push(service.server);
>   services.push(service);
>   const api = `http://127.0.0.1:${service.server.address().port}`;
>   await fixture.activateService({ api, projects, tenants });
>   return {
>     fixture,
>     repos,
>     service,
>     configPath,
>     api,
>     url: `${api}/mcp`,
>     tokens: {
>       alice: await fixture.userToken("alice"),
>       bob: await fixture.userToken("bob"),
>       frank: await fixture.userToken("frank"),
>     },
>   };
> }
> 
> export async function rpc(url, token, body, headers = {}) {
>   const response = await fetch(url, {
>     method: "POST",
>     headers: {
>       "content-type": "application/json",
>       accept: "application/json, text/event-stream",
>       authorization: `Bearer ${token}`,
>       ...headers,
>     },
>     body: JSON.stringify(body),
>   });
>   return { status: response.status, json: await response.json().catch(() => null) };
> }
> 
> export async function callTool(url, token, name, args, headers = {}) {
>   const { status, json } = await rpc(url, token, { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }, headers);
>   if (!json?.result) throw new Error(`tool call failed (${status}): ${JSON.stringify(json).slice(0, 300)}`);
>   return json.result;
> }
> 
> export async function content(url, token, name, args, headers = {}) {
>   const result = await callTool(url, token, name, args, headers);
>   if (!result.structuredContent) throw new Error(`${name} returned no structured content: ${JSON.stringify(result).slice(0, 300)}`);
>   return result.structuredContent;
> }
> 
> export async function tools(url, token) {
>   const { json } = await rpc(url, token, { jsonrpc: "2.0", id: 1, method: "tools/list" });
>   return json.result.tools;
> }
> 
> export async function restGet(api, route, token) {
>   const response = await fetch(`${api}${route}`, { headers: { authorization: `Bearer ${token}` } });
>   return { status: response.status, json: await response.json().catch(() => null) };
> }
> 

> tests/service/migration-http.test.mjs
> import { content as tool } from "./lib/scoped-service.mjs";
> import assert from "node:assert/strict";
> import { execFile } from "node:child_process";
> import { access, chmod, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
> import { tmpdir } from "node:os";
> import path from "node:path";
> import { promisify } from "node:util";
> import { test } from "node:test";
> import { startService } from "../../src/service/index.js";
> import { specWorkBranchName } from "../../src/service/spec-binding.js";
> import { commitToSpecBranch, seedSpecBranch } from "./lib/spec-repo.mjs";
> import { startMigrationAuthMock } from "./lib/migration-http-auth.mjs";
> import { isolateGitEnvironment } from "../helpers/git-env.mjs";
> 
> const exec = promisify(execFile);
> const project = "stgmt/alpha";
> const spec = "migration-http";
> const branch = `spec-${spec}`;
> const storyDoc = `${spec}-user-stories.feature`;
> const caseDoc = `${spec}-use-cases.feature`;
> const oldFeatureDoc = `${spec}.feature`;
> const identity = { name: "spec-bot", email: "bot@example.invalid" };
> const rmOptions = { recursive: true, force: true, maxRetries: 20, retryDelay: 250 };
> 
> const oldStory = "# Stories\n## US-1: Review\nActor: Author\nGoal: Inspect\nBenefit: Safety\n";
> const oldCase = "# Cases\n## UC-1: Review\nActor: Author\n";
> const oldFeature = "Feature: Preview\n  @id:SCEN-preview\n  Scenario: Show\n    Given one edit\n    When the author requests preview\n    Then the diff appears\n";
> const story = `Feature: Stories
>   Context: Feature Preview
>   @story:US-1
>   Rule: Review
>     Actor: Author
>     Goal: Inspect
>     Benefit: Safety
>     @id:SCEN-preview
>     Scenario: Show
>       Given one edit
>       When the author requests preview
>       Then the diff appears
> `;
> const useCase = `Feature: Cases
>   @case:UC-1 @story:US-1
>   Rule: Review
>     Actor: Author
>     Boundary: MCP
>     Trigger: Request
>     Precondition: An edit exists
>     Success: The diff appears
>     Step: inspect | Inspect the edit
>     Branch: ok | inspect | An edit exists | The diff appears | end
>     ScenarioRef: ok | SCEN-preview
> `;
> 
> async function git(cwd, args) {
>   return (await exec("git", args, { cwd, maxBuffer: 32 * 1024 * 1024 })).stdout.trim();
> }
> 
> async function setup(t, { sourceLink = false, userStories = oldStory } = {}) {
>   isolateGitEnvironment();
>   const base = await mkdtemp(path.join(tmpdir(), "spec-migration-http-"));
>   let service;
>   const authMock = await startMigrationAuthMock();
>   t.after(async () => {
>     service?.sync?.stop();
>     service?.store?.close?.();
>     if (service?.server) {
>       service.server.closeAllConnections?.();
>       await new Promise((resolve) => service.server.close(resolve));
>     }
>     await authMock.close();
>     await rm(base, rmOptions);
>   });
>   const bare = path.join(base, "specs.git");
>   const sentinel = path.join(base, "scenario-executed");
>   await exec("git", ["init", "--bare", "--initial-branch=main", bare]);
>   const legacyFiles = {
>     "README.md": "# Migration test\n\nStatus: DRAFT\n",
>     "USER_STORIES.md": userStories,
>     "USE_CASES.md": oldCase,
>     [oldFeatureDoc]: oldFeature,
>     "FR.md": "# Requirements\n",
>     "execution-probe.mjs": `import { writeFileSync } from 'node:fs'; writeFileSync(${JSON.stringify(sentinel)}, 'executed');\n`,
>   };
>   const canonicalFiles = {
>     "README.md": "# Migration test\n\nStatus: DRAFT\n\n[Future](../demo-http/demo-http-user-stories.feature#us-1)\n",
>     [storyDoc]: "Feature: Stories\n",
>     [caseDoc]: "Feature: Cases\n",
>   };
>   await seedSpecBranch(bare, { project, spec, files: sourceLink ? canonicalFiles : legacyFiles });
>   const neighborLegacy = {
>     "README.md": "# Neighbor\n\nStatus: DRAFT\n",
>     "USER_STORIES.md": "# Stories\n",
>     "USE_CASES.md": "# Cases\n",
>     "neighbor.feature": "Feature: Neighbor\n",
>   };
>   const neighborCanonical = { "README.md": "# Neighbor\n\nStatus: DRAFT\n", "neighbor-user-stories.feature": "Feature: Stories\n", "neighbor-use-cases.feature": "Feature: Cases\n" };
>   await seedSpecBranch(bare, { project, spec: "neighbor", files: sourceLink ? neighborCanonical : neighborLegacy });
>   const configPath = path.join(base, "config.json");
>   await writeFile(configPath, JSON.stringify(authMock.config(project, bare)));
>   const env = { ...process.env };
>   const start = () => startService({ configPath, cloneDir: path.join(base, "clone"), storeFile: path.join(base, "registry.db"), port: 0, identity, logger: () => {}, env });
>   service = await start();
>   await authMock.provision(`http://127.0.0.1:${service.server.address().port}`, [project]);
>   const ctx = { base, bare, sentinel, service, authCalls: authMock.calls, owner: authMock.owner, writer: authMock.writer };
>   ctx.url = `http://127.0.0.1:${service.server.address().port}/mcp`;
>   ctx.restart = async () => {
>     service.sync?.stop();
>     service.store?.close?.();
>     service.server.closeAllConnections?.();
>     await new Promise((resolve) => service.server.close(resolve));
>     service = await start();
>     ctx.service = service;
>     ctx.url = `http://127.0.0.1:${service.server.address().port}/mcp`;
>   };
>   return ctx;
> }
> 
> async function inventory(ctx, topic) {
>   const result = await tool(ctx.url, ctx.owner, "spec_documents", { action: "list", project, spec, includeSnapshot: true, ...(topic ? { topic } : {}) });
>   assert.equal(result.ok, true, JSON.stringify(result.error));
>   assert.ok(result.data.docs.includes("USER_STORIES.md"));
>   assert.ok(result.data.docs.includes(oldFeatureDoc));
>   assert.match(result.data.snapshot, /^snapshot-v1\./u);
>   return result.data;
> }
> 
> function migration(inventoryData, topic) {
>   const hashes = Object.fromEntries(inventoryData.files.map((item) => [item.path, item.sha256]));
>   const map = (sourceDocument, sourceStartLine, sourceEndLine, targetDocument, targetStartLine, targetEndLine) => ({
>     sourceDocument, sourceSha256: hashes[sourceDocument], sourceStartLine, sourceEndLine, targetDocument, targetStartLine, targetEndLine,
>   });
>   return {
>     intent: "migrateSpec", project, spec, ...(topic ? { topic } : {}), requestId: `migrate-${topic ?? "canonical"}`,
>     reason: "Migrate this specification", snapshot: inventoryData.snapshot,
>     decisions: [{ caseId: "UC-1", storyId: "US-1", reason: "Owner confirmed the relation" }],
>     fieldDecisions: Object.entries({ Boundary: "MCP", Trigger: "Request", Precondition: "An edit exists", Success: "The diff appears",
>       "Step:inspect": "Inspect the edit", "Branch:ok": "inspect | An edit exists | The diff appears | end", "ScenarioRef:ok": "SCEN-preview" })
>       .map(([field, value]) => ({ entityId: "UC-1", field, value, reason: "Test owner approved the case field",
>         sourceDocument: "USE_CASES.md", sourceSha256: hashes["USE_CASES.md"], sourceStartLine: 2, sourceEndLine: 3 })),
>     mapping: [
>       map("USER_STORIES.md", 1, 1, storyDoc, 1, 1),
>       map("USER_STORIES.md", 2, 5, storyDoc, 3, 7),
>       map("USE_CASES.md", 1, 1, caseDoc, 1, 1),
>       map("USE_CASES.md", 2, 3, caseDoc, 2, 4),
>       map(oldFeatureDoc, 1, 1, storyDoc, 1, 2),
>       map(oldFeatureDoc, 2, 6, storyDoc, 8, 12),
>     ],
>     operations: [
>       { kind: "replace_document", document: storyDoc, content: story },
>       { kind: "replace_document", document: caseDoc, content: useCase },
>     ],
>   };
> }
> 
> async function preview(ctx, data, topic) {
>   const args = migration(data, topic);
>   const result = await tool(ctx.url, ctx.owner, "spec_patch", { ...args, dryRun: true });
>   assert.equal(result.ok, true, JSON.stringify(result.error ?? result.data));
>   assert.equal(result.data.outcome, "PREVIEW", JSON.stringify(result));
>   return { args, hash: result.data.proposalHash };
> }
> 
> async function remoteFile(ctx, ref, file) {
>   return git(ctx.bare, ["show", `${ref}:.specs/${spec}/${file}`]);
> }
> 
> test("hosted HTTP MCP reads legacy and atomically migrates exactly one specification", async (t) => {
>   const ctx = await setup(t);
>   const initialHead = await git(ctx.bare, ["rev-parse", branch]);
>   const neighborHead = await git(ctx.bare, ["rev-parse", "spec-neighbor"]);
>   const data = await inventory(ctx);
>   const read = await tool(ctx.url, ctx.writer, "spec_documents", { action: "read", project, spec, doc: "USER_STORIES.md", snapshot: data.snapshot, readForEdit: true });
>   assert.equal(read.ok, true, JSON.stringify(read.error));
>   assert.equal(read.data.content, oldStory);
>   const patch = { intent: "patch", project, spec, requestId: "ordinary-write", reason: "Update requirements", operations: [{ kind: "replace_document", document: "FR.md", content: "# Updated requirements\n" }], dryRun: false };
>   const blocked = await tool(ctx.url, ctx.writer, "spec_patch", patch);
>   assert.equal(blocked.ok, false, JSON.stringify(blocked));
>   assert.equal(blocked.error.causeCode, "LEGACY_SPEC_LAYOUT");
>   assert.equal(await git(ctx.bare, ["rev-parse", branch]), initialHead);
>   const { args, hash } = await preview(ctx, data);
>   const denied = await tool(ctx.url, ctx.writer, "spec_patch", { ...args, expectedProposalHash: hash, dryRun: false });
>   assert.equal(denied.ok, false, JSON.stringify(denied));
>   assert.equal(await git(ctx.bare, ["rev-parse", branch]), initialHead);
>   const applied = await tool(ctx.url, ctx.owner, "spec_patch", { ...args, expectedProposalHash: hash, dryRun: false });
>   assert.equal(applied.ok, true, JSON.stringify(applied.error ?? applied.data));
>   assert.equal(applied.data.outcome, "APPLIED", JSON.stringify(applied));
>   const migratedHead = await git(ctx.bare, ["rev-parse", branch]);
>   assert.notEqual(migratedHead, initialHead);
>   assert.equal(await git(ctx.bare, ["rev-parse", "spec-neighbor"]), neighborHead);
>   assert.equal(await remoteFile(ctx, branch, storyDoc), story.trimEnd());
>   assert.equal(await remoteFile(ctx, branch, caseDoc), useCase.trimEnd());
>   const tree = await git(ctx.bare, ["ls-tree", "--name-only", `${branch}:.specs/${spec}`]);
>   for (const name of ["USER_STORIES.md", "USE_CASES.md", oldFeatureDoc]) assert.ok(!tree.split("\n").includes(name));
>   assert.ok(tree.split("\n").includes("execution-probe.mjs"));
>   const replay = await tool(ctx.url, ctx.owner, "spec_patch", { ...args, expectedProposalHash: hash, dryRun: false });
>   assert.equal(replay.ok, true, JSON.stringify(replay.error ?? replay.data));
>   assert.equal(replay.data.outcome, "APPLIED", JSON.stringify(replay));
>   assert.equal(await git(ctx.bare, ["rev-parse", branch]), migratedHead, "replay must not create a second commit");
>   await ctx.restart();
>   const replayAfterRestart = await tool(ctx.url, ctx.owner, "spec_patch", { ...args, expectedProposalHash: hash, dryRun: false });
>   assert.equal(replayAfterRestart.ok, true, JSON.stringify(replayAfterRestart.error ?? replayAfterRestart.data));
>   assert.equal(replayAfterRestart.data.outcome, "APPLIED", JSON.stringify(replayAfterRestart));
>   assert.equal(await git(ctx.bare, ["rev-parse", branch]), migratedHead, "replay after process restart must not create a second commit");
>   const retried = await tool(ctx.url, ctx.writer, "spec_patch", patch);
>   assert.equal(retried.ok, true, JSON.stringify(retried.error ?? retried.data));
>   assert.equal(retried.data.outcome, "APPLIED");
>   assert.equal(await remoteFile(ctx, branch, "FR.md"), "# Updated requirements");
>   await assert.rejects(access(ctx.sentinel), { code: "ENOENT" }, "the specification scenario and attached executable were never run");
> });
> 
> test("hosted HTTP MCP migrates a 7 MiB legacy story through preview and apply", async (t) => {
>   const largeContext = "APIKey-Case-Sensitive ".repeat(330000);
>   const sourceStory = `${oldStory}Context: ${largeContext}\n`;
>   const ctx = await setup(t, { userStories: sourceStory });
>   const neighborHead = await git(ctx.bare, ["rev-parse", "spec-neighbor"]);
>   const inventoryData = await inventory(ctx);
>   assert.ok(Buffer.byteLength(sourceStory) > 2 * 1024 * 1024);
>   assert.ok(Buffer.byteLength(sourceStory) < 8 * 1024 * 1024);
> 
>   let offset = 0;
>   let readBack = "";
>   for (;;) {
>     const page = await tool(ctx.url, ctx.writer, "spec_documents", {
>       action: "read", project, spec, doc: "USER_STORIES.md", snapshot: inventoryData.snapshot,
>       byteOffset: offset, byteLimit: 1_500_000,
>     });
>     assert.equal(page.ok, true, JSON.stringify(page.error));
>     readBack += page.data.content;
>     offset = page.data.nextByteOffset;
>     if (!page.data.truncated) break;
>   }
>   assert.equal(readBack, sourceStory);
> 
>   const targetStory = story.replace("    Benefit: Safety\n", `    Benefit: Safety\n    Context: ${largeContext}\n`);
>   const proposal = migration(inventoryData);
>   const sourceHash = proposal.mapping.find((item) => item.sourceDocument === "USER_STORIES.md").sourceSha256;
>   proposal.mapping.push({
>     sourceDocument: "USER_STORIES.md", sourceSha256: sourceHash, sourceStartLine: 6, sourceEndLine: 6,
>     targetDocument: storyDoc, targetStartLine: 8, targetEndLine: 8,
>   });
>   proposal.mapping = proposal.mapping.map((item) => item.sourceDocument === oldFeatureDoc && item.sourceStartLine === 2
>     ? { ...item, targetStartLine: item.targetStartLine + 1, targetEndLine: item.targetEndLine + 1 }
>     : item);
>   proposal.operations[0].content = targetStory;
>   const preview = await tool(ctx.url, ctx.owner, "spec_patch", { ...proposal, dryRun: true });
>   assert.equal(preview.ok, true, JSON.stringify(preview.error ?? preview.data));
>   assert.equal(preview.data.outcome, "PREVIEW");
> 
>   const applied = await tool(ctx.url, ctx.owner, "spec_patch", {
>     ...proposal, expectedProposalHash: preview.data.proposalHash, dryRun: false,
>   });
>   assert.equal(applied.ok, true, JSON.stringify(applied.error ?? applied.data));
>   assert.equal(applied.data.outcome, "APPLIED");
>   assert.equal(await remoteFile(ctx, branch, storyDoc), targetStory.trimEnd());
>   const tree = await git(ctx.bare, ["ls-tree", "--name-only", `${branch}:.specs/${spec}`]);
>   for (const name of ["USER_STORIES.md", "USE_CASES.md", oldFeatureDoc]) assert.ok(!tree.split("\n").includes(name));
>   assert.equal(await git(ctx.bare, ["rev-parse", "spec-neighbor"]), neighborHead);
>   await assert.rejects(access(ctx.sentinel), { code: "ENOENT" });
> });
> 
> test("hosted migration refuses a snapshot after remote HEAD changed", async (t) => {
>   const ctx = await setup(t);
>   const data = await inventory(ctx);
>   const { args, hash } = await preview(ctx, data);
>   await commitToSpecBranch(ctx.bare, { spec, files: { "FR.md": "# Changed by another writer\n" } });
>   const changedHead = await git(ctx.bare, ["rev-parse", branch]);
>   const result = await tool(ctx.url, ctx.owner, "spec_patch", { ...args, expectedProposalHash: hash, dryRun: false });
>   assert.equal(result.ok, false, JSON.stringify(result));
>   assert.equal(result.error?.code ?? result.data?.error?.code, "CONFLICT", JSON.stringify(result));
>   assert.equal(await git(ctx.bare, ["rev-parse", branch]), changedHead);
>   assert.equal(await remoteFile(ctx, branch, "USER_STORIES.md"), oldStory.trimEnd());
> });
> 
> test("hosted topic migration changes only its selected work branch", async (t) => {
>   const ctx = await setup(t);
>   const topic = "try-migration";
>   const topicBranch = specWorkBranchName(spec, topic);
>   const initialHead = await git(ctx.bare, ["rev-parse", branch]);
>   await git(ctx.bare, ["update-ref", `refs/heads/${topicBranch}`, initialHead]);
>   const neighborHead = await git(ctx.bare, ["rev-parse", "spec-neighbor"]);
>   const data = await inventory(ctx, topic);
>   const incompatible = await tool(ctx.url, ctx.owner, "spec_documents", { action: "list", project, spec, topic, includeArchived: true, includeSnapshot: true });
>   assert.equal(incompatible.ok, false, JSON.stringify(incompatible));
>   const beforeCatalog = await tool(ctx.url, ctx.owner, "spec_catalog", { view: "branches", project });
>   assert.equal(beforeCatalog.ok, true, JSON.stringify(beforeCatalog));
>   assert.equal(beforeCatalog.data.branches.find((item) => item.branch === branch)?.layout, "legacy");
>   assert.equal(beforeCatalog.data.branches.find((item) => item.branch === topicBranch)?.layout, "legacy");
>   const { args, hash } = await preview(ctx, data, topic);
>   const wrongScope = await tool(ctx.url, ctx.owner, "spec_patch", { ...args, topic: undefined, expectedProposalHash: hash, dryRun: false });
>   assert.equal(wrongScope.ok, false, JSON.stringify(wrongScope));
>   assert.equal(await git(ctx.bare, ["rev-parse", branch]), initialHead);
>   const result = await tool(ctx.url, ctx.owner, "spec_patch", { ...args, expectedProposalHash: hash, dryRun: false });
>   assert.equal(result.ok, true, JSON.stringify(result.error ?? result.data));
>   assert.equal(result.data.outcome, "APPLIED", JSON.stringify(result));
>   assert.notEqual(await git(ctx.bare, ["rev-parse", topicBranch]), initialHead);
>   assert.equal(await git(ctx.bare, ["rev-parse", branch]), initialHead);
>   assert.equal(await git(ctx.bare, ["rev-parse", "spec-neighbor"]), neighborHead);
>   assert.equal(await remoteFile(ctx, topicBranch, storyDoc), story.trimEnd());
>   assert.equal(await remoteFile(ctx, branch, "USER_STORIES.md"), oldStory.trimEnd());
>   const afterCatalog = await tool(ctx.url, ctx.owner, "spec_catalog", { view: "branches", project });
>   assert.equal(afterCatalog.ok, true, JSON.stringify(afterCatalog));
>   assert.equal(afterCatalog.data.branches.find((item) => item.branch === branch)?.layout, "legacy");
>   assert.equal(afterCatalog.data.branches.find((item) => item.branch === topicBranch)?.layout, "canonical");
> });
> 
> test("failed push does not report success and retry applies only after the remote accepts it", async (t) => {
>   const ctx = await setup(t);
>   const oldHead = await git(ctx.bare, ["rev-parse", branch]);
>   const data = await inventory(ctx);
>   const { args, hash } = await preview(ctx, data);
>   const hook = path.join(ctx.bare, "hooks", "pre-receive");
>   await writeFile(hook, "#!/bin/sh\necho 'test denies push' >&2\nexit 1\n", { mode: 0o755 });
>   await chmod(hook, 0o755);
>   const denied = await tool(ctx.url, ctx.owner, "spec_patch", { ...args, expectedProposalHash: hash, dryRun: false });
>   assert.equal(denied.ok, false, JSON.stringify(denied));
>   assert.notEqual(denied.data?.outcome, "APPLIED", JSON.stringify(denied));
>   assert.equal(await git(ctx.bare, ["rev-parse", branch]), oldHead);
>   assert.equal(await remoteFile(ctx, branch, "USER_STORIES.md"), oldStory.trimEnd());
>   await rm(hook, { force: true });
>   const retried = await tool(ctx.url, ctx.owner, "spec_patch", { ...args, expectedProposalHash: hash, dryRun: false });
>   assert.equal(retried.ok, true, JSON.stringify(retried.error ?? retried.data));
>   assert.equal(retried.data.outcome, "APPLIED", JSON.stringify(retried));
>   assert.notEqual(await git(ctx.bare, ["rev-parse", branch]), oldHead);
> });
> 
> test("a fresh demo scaffold with an unresolved inbound reference is not deleted", async (t) => {
>   const ctx = await setup(t, { sourceLink: true });
>   const created = await tool(ctx.url, ctx.writer, "spec_branch", { action: "create", project, spec: "demo-http", demo: true, requestId: "demo-create" });
>   assert.equal(created.ok, true, JSON.stringify(created.error));
>   const oldHead = await git(ctx.bare, ["rev-parse", "spec-demo-http"]);
>   const denied = await tool(ctx.url, ctx.writer, "spec_branch", { action: "deleteSpec", project, spec: "demo-http", requestId: "demo-delete" });
>   assert.equal(denied.ok, false, JSON.stringify(denied));
>   assert.equal(denied.error.code, "DEPENDENTS_UNVERIFIED", JSON.stringify(denied));
>   assert.equal(await git(ctx.bare, ["rev-parse", "spec-demo-http"]), oldHead);
> });
> 
> test("migration refuses an unrelated staged binding without modifying it", async (t) => {
>   const ctx = await setup(t);
>   const data = await inventory(ctx);
>   const { args, hash } = await preview(ctx, data);
>   const worktree = await ctx.service.mounts.worktreeFor(project, spec, { preserveChanges: true });
>   const filename = path.join(worktree.cwd, ".spec-kit.json");
>   const original = JSON.parse(await readFile(filename, "utf8"));
>   const userBytes = `${JSON.stringify({ ...original, userNote: "not part of migration" }, null, 2)}\n`;
>   await writeFile(filename, userBytes);
>   await git(worktree.cwd, ["add", "--", ".spec-kit.json"]);
>   const staged = await git(worktree.cwd, ["diff", "--cached", "--", ".spec-kit.json"]);
>   const before = await git(ctx.bare, ["rev-parse", branch]);
>   const result = await tool(ctx.url, ctx.owner, "spec_patch", { ...args, expectedProposalHash: hash, dryRun: false });
>   assert.equal(result.ok, false, JSON.stringify(result));
>   assert.equal(result.error?.causeCode, "SPEC_WORKTREE_DIRTY", JSON.stringify(result));
>   assert.equal(await git(ctx.bare, ["rev-parse", branch]), before);
>   assert.equal(await readFile(filename, "utf8"), userBytes);
>   assert.equal(await git(worktree.cwd, ["diff", "--cached", "--", ".spec-kit.json"]), staged);
>   assert.equal(await remoteFile(ctx, branch, "USER_STORIES.md"), oldStory.trimEnd());
> });
> 
> test("merge refuses an unrelated staged binding without modifying it", async (t) => {
>   const ctx = await setup(t, { sourceLink: true });
>   const topic = "dirty-index";
>   const workBranch = specWorkBranchName(spec, topic);
>   const created = await tool(ctx.url, ctx.owner, "spec_branch", { action: "create", project, spec, topic, requestId: "create-dirty-index" });
>   assert.equal(created.ok, true, JSON.stringify(created));
>   await commitToSpecBranch(ctx.bare, { spec, branch: workBranch, files: { "FR.md": "# A planned change\n" } });
>   const worktree = await ctx.service.mounts.worktreeFor(project, spec, { preserveChanges: true });
>   const filename = path.join(worktree.cwd, ".spec-kit.json");
>   const original = JSON.parse(await readFile(filename, "utf8"));
>   const userBytes = `${JSON.stringify({ ...original, userNote: "not part of merge" }, null, 2)}\n`;
>   await writeFile(filename, userBytes);
>   await git(worktree.cwd, ["add", "--", ".spec-kit.json"]);
>   const staged = await git(worktree.cwd, ["diff", "--cached", "--", ".spec-kit.json"]);
>   const before = await git(ctx.bare, ["rev-parse", branch]);
>   const result = await tool(ctx.url, ctx.owner, "spec_branch", { action: "merge", project, spec, topic, requestId: "merge-dirty-index" });
>   assert.equal(result.ok, false, JSON.stringify(result));
>   assert.equal(result.error?.code, "SPEC_WORKTREE_DIRTY", JSON.stringify(result));
>   assert.equal(await git(ctx.bare, ["rev-parse", branch]), before);
>   assert.equal(await readFile(filename, "utf8"), userBytes);
>   assert.equal(await git(worktree.cwd, ["diff", "--cached", "--", ".spec-kit.json"]), staged);
> });
> 

> tests/service/publish.test.mjs
> import { callTool } from "./lib/scoped-service.mjs";
> import { serviceKernelFixture, copyServiceKernelFixture } from "./lib/service-kernel-fixture.mjs";
> import assert from "node:assert/strict";
> import { execFile } from "node:child_process";
> import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
> import { tmpdir } from "node:os";
> import path from "node:path";
> import { promisify } from "node:util";
> import { after, describe, it } from "node:test";
> import { startService } from "../../src/service/index.js";
> import { RequestScope } from "../../src/service/scope.js";
> import { loadLiveFixture } from "../e2e/lib/live-fixture.mjs";
> import { seedSpecBranch } from "./lib/spec-repo.mjs";
> 
> const execFileAsync = promisify(execFile);
> const IDENTITY = { name: "spec-bot", email: "bot@example.invalid" };
> const SPEC_KEY = "stgmt/alpha/spec-kernel";
> const SPEC_BRANCH = "spec-spec-kernel";
> const servers = [];
> const services = [];
> const tempDirs = [];
> after(async () => {
>   for (const service of services) {
>     service.sync?.stop();
>     service.store?.close?.();
>   }
>   await Promise.all(servers.map((server) => new Promise((resolve) => server.close(resolve))));
>   await Promise.all(tempDirs.map((dir) => rm(dir, { recursive: true, force: true }).catch(() => {})));
> });
> 
> async function tempDir(prefix) {
>   const dir = await mkdtemp(path.join(tmpdir(), prefix));
>   tempDirs.push(dir);
>   return dir;
> }
> 
> async function git(cwd, args) {
>   return (await execFileAsync("git", args, { cwd })).stdout.trim();
> }
> 
> async function cloneSpec(bare, dir) {
>   await execFileAsync("git", ["clone", bare, dir]);
>   await git(dir, ["checkout", "-B", SPEC_BRANCH, `origin/${SPEC_BRANCH}`]);
> }
> 
> async function setup({ syncIntervalMs = 0 } = {}) {
>   const fixture = await loadLiveFixture();
>   const base = await tempDir("spec-publish-");
>   const bare = path.join(base, "specs.git");
>   await execFileAsync("git", ["init", "--bare", "--initial-branch=main", bare]);
>   await seedSpecBranch(bare, { project: "stgmt/alpha", spec: "spec-kernel", files: await serviceKernelFixture() });
> 
>   const configPath = await fixture.writeServiceConfig(bare);
>   const service = await startService({ configPath, cloneDir: path.join(base, "clone"), port: 0, identity: IDENTITY, logger: () => {}, syncIntervalMs });
>   servers.push(service.server);
>   services.push(service);
>   const api = `http://127.0.0.1:${service.server.address().port}`;
>   await fixture.activateService({ api, projects: ["stgmt/alpha"] });
>   const worktree = await service.mounts.worktreeFor("stgmt/alpha", "spec-kernel");
>   return {
>     fixture,
>     service,
>     bare,
>     cloneDir: worktree.cwd,
>     url: `${api}/mcp`,
>     tokens: { alice: await fixture.userToken("alice") },
>   };
> }
> 
> function patchArgs(overrides = {}) {
>   return {
>     intent: "patch",
>     spec: "spec-kernel",
>     reason: "publish test",
>     dryRun: false,
>     operations: [{ kind: "insert_at_eof", document: "README.md", text: "\nStatus: ACTIVE\nVersion: 1.0.0\n" }],
>     requestId: "p1",
>     ...overrides,
>   };
> }
> 
> async function flipActive(url, token, version) {
>   const result = await callTool(url, token, "spec_patch", patchArgs({
>     operations: [{ kind: "insert_at_eof", document: "README.md", text: `\nStatus: ACTIVE\nVersion: ${version}\n` }],
>     requestId: `flip-${version}`,
>   }));
>   assert.equal(result.isError, false, JSON.stringify(result.structuredContent?.error ?? result.structuredContent?.data?.error ?? {}));
>   assert.equal(result.structuredContent.data.outcome, "APPLIED");
> }
> 
> const TAG = "spec/stgmt/alpha/spec-kernel";
> 
> describe("publish pipeline (TASK-9): ACTIVE → immutable tag + ledger", () => {
>   it("tags and ledgers a spec flipped to ACTIVE, and is a no-op on repeat", async () => {
>     const { bare, service, url, tokens } = await setup();
>     await flipActive(url, tokens.alice, "1.0.0");
> 
>     const head = await git(bare, ["rev-parse", `refs/heads/${SPEC_BRANCH}`]);
>     const tags = await git(bare, ["tag", "-l"]);
>     assert.match(tags, new RegExp(`^${TAG.replaceAll("/", "\\/")}\\/1\\.0\\.0$`, "m"), `remote tags: ${tags}`);
>     // The tag peels to the exact commit the spec went ACTIVE on.
>     const tagCommit = await git(bare, ["rev-parse", `refs/tags/${TAG}/1.0.0^{}`]);
>     assert.equal(tagCommit, head);
>     // Annotated tag carries the bot identity — that is the attestation.
>     const tagger = await git(bare, ["for-each-ref", `refs/tags/${TAG}/1.0.0`, "--format=%(taggeremail)"]);
>     assert.equal(tagger, `<${IDENTITY.email}>`);
> 
>     const rows = service.store.getLedger(SPEC_KEY);
>     assert.equal(rows.length, 1);
>     assert.equal(rows[0].version, "1.0.0");
>     assert.equal(rows[0].commitSha, head);
>     // The digest is the tree hash of the spec dir at that commit.
>     const tree = await git(bare, ["rev-parse", `${head}:.specs/spec-kernel`]);
>     assert.equal(rows[0].digest, tree);
> 
>     const again = await service.publisher.publishSpec("stgmt/alpha", "spec-kernel");
>     assert.equal(again.outcome, "noop");
>     assert.equal(service.store.getLedger(SPEC_KEY).length, 1);
>     assert.equal((await git(bare, ["tag", "-l"])).split("\n").filter(Boolean).length, 1);
>   });
> 
>   it("does not skip a spec while its project snapshot is being rebuilt", async () => {
>     const { service } = await setup();
>     const mounts = service.mounts;
>     const mount = mounts.readableRepo("stgmt/alpha");
>     const originalRoot = mounts.projectRoot.bind(mounts);
>     const originalRun = mount.git.run.bind(mount.git);
>     let releaseRebuild;
>     let notifyPaused;
>     let notifyRoot;
>     let startRebuild;
>     const resume = new Promise((resolve) => { releaseRebuild = resolve; });
>     const paused = new Promise((resolve) => { notifyPaused = resolve; });
>     const rootSeen = new Promise((resolve) => { notifyRoot = resolve; });
>     const started = new Promise((resolve) => { startRebuild = resolve; });
>     let rebuild;
>     let armRoot = true;
>     let armGit = true;
>     mount.git.run = async (args, ...rest) => {
>       if (armGit && args[0] === "ls-tree") {
>         armGit = false;
>         notifyPaused();
>         await resume;
>       }
>       return originalRun(args, ...rest);
>     };
>     mounts.projectRoot = async (...args) => {
>       const root = await originalRoot(...args);
>       if (armRoot && args[0] === "stgmt/alpha") {
>         armRoot = false;
>         notifyRoot();
>         await started;
>         await Promise.race([paused, new Promise((resolve) => setTimeout(resolve, 1500))]);
>       }
>       return root;
>     };
>     const timer = setTimeout(() => releaseRebuild(), 6000);
>     try {
>       const publishing = service.publisher.publishAll();
>       await rootSeen;
>       rebuild = mounts.refreshProject("stgmt/alpha");
>       startRebuild();
>       const results = await publishing;
>       assert.equal(results.length, 1, "the draft spec must remain visible during snapshot replacement");
>       assert.equal(results[0].outcome, "skipped");
>     } finally {
>       clearTimeout(timer);
>       releaseRebuild();
>       await rebuild;
>       mounts.projectRoot = originalRoot;
>       mount.git.run = originalRun;
>     }
>   });
> 
>   it("reports an unreadable project instead of silently publishing nothing", async () => {
>     const { service, cloneDir } = await setup();
>     const originalRoot = service.mounts.projectRoot;
>     service.mounts.projectRoot = async () => path.join(cloneDir, "nonexistent-publish-root");
>     try {
>       const results = await service.publisher.publishAll();
>       assert.equal(results.length, 1);
>       assert.equal(results[0].outcome, "error");
>     } finally {
>       service.mounts.projectRoot = originalRoot;
>     }
>   });
> 
>   it("leaves DRAFT specs unpublished", async () => {
>     const { bare, service, url, tokens } = await setup();
>     const result = await callTool(url, tokens.alice, "spec_patch", patchArgs({
>       operations: [{ kind: "insert_at_eof", document: "TASKS.md", text: "\ndraft edit marker\n" }],
>       requestId: "draft-1",
>     }));
>     assert.equal(result.structuredContent.data.outcome, "APPLIED");
>     const results = await service.publisher.publishAll();
>     assert.ok(results.every((r) => r.outcome === "skipped"));
>     assert.equal(await git(bare, ["tag", "-l"]), "");
>     assert.equal(service.store.getLedger(SPEC_KEY).length, 0);
>   });
> 
>   it("publishes a bumped version as a second tag without touching the first", async () => {
>     const { bare, service, url, tokens } = await setup();
>     await flipActive(url, tokens.alice, "1.0.0");
>     // Bump the version in place: replace the README wholesale.
>     const readme = await git(bare, ["show", `${SPEC_BRANCH}:.specs/spec-kernel/README.md`]);
>     const bumped = readme.replace("Version: 1.0.0", "Version: 1.1.0");
>     const result = await callTool(url, tokens.alice, "spec_patch", patchArgs({
>       operations: [{ kind: "replace_document", document: "README.md", content: bumped }],
>       requestId: "bump-1.1",
>     }));
>     assert.equal(result.structuredContent.data.outcome, "APPLIED");
> 
>     const tags = (await git(bare, ["tag", "-l"])).split("\n").sort();
>     assert.deepEqual(tags, [`${TAG}/1.0.0`, `${TAG}/1.1.0`]);
>     const rows = service.store.getLedger(SPEC_KEY);
>     assert.equal(rows.length, 2);
>     assert.equal(rows[0].version, "1.1.0");
>     // The old tag still resolves to its original commit — immutable.
>     const first = rows.find((r) => r.version === "1.0.0");
>     assert.equal(await git(bare, ["rev-parse", `refs/tags/${TAG}/1.0.0^{}`]), first.commitSha);
>   });
> 
>   it("rejects different content under an existing version and surfaces it in /drift", async () => {
>     const { bare, service, url, tokens } = await setup();
>     await flipActive(url, tokens.alice, "1.0.0");
>     const publishedTag = await git(bare, ["rev-parse", `refs/tags/${TAG}/1.0.0^{}`]);
> 
>     // Same version, changed content — version squatting must be refused.
>     const readme = await git(bare, ["show", `${SPEC_BRANCH}:.specs/spec-kernel/README.md`]);
>     const tampered = readme + "\n\nSilent rewrite under the same version.\n";
>     const result = await callTool(url, tokens.alice, "spec_patch", patchArgs({
>       operations: [{ kind: "replace_document", document: "README.md", content: tampered }],
>       requestId: "squat-1",
>     }));
>     assert.equal(result.structuredContent.data.outcome, "APPLIED", "the spec write itself still lands — publication is what is refused");
> 
>     assert.equal(service.store.getLedger(SPEC_KEY).length, 1, "no second ledger row");
>     assert.equal(await git(bare, ["rev-parse", `refs/tags/${TAG}/1.0.0^{}`]), publishedTag, "the tag is never moved");
> 
>     const drift = await service.driftReport({ scope: new RequestScope({ projects: ["stgmt/alpha"] }) });
>     const rejected = drift.events.filter((event) => event.kind === "publish-rejected");
>     assert.ok(rejected.some((event) => event.spec === "spec-kernel"), `drift must surface the rejection: ${JSON.stringify(drift.events)}`);
>   });
> 
>   it("serves versioned reads from the tagged commit, not the moved HEAD", async () => {
>     const { service, url, tokens } = await setup();
>     await flipActive(url, tokens.alice, "1.0.0");
> 
>     // Move the document after publishing.
>     const moved = await callTool(url, tokens.alice, "spec_patch", patchArgs({
>       operations: [{ kind: "insert_at_eof", document: "TASKS.md", text: "\nafter publish marker\n" }],
>       requestId: "after-publish",
>     }));
>     assert.equal(moved.structuredContent.data.outcome, "APPLIED");
> 
>     const live = await callTool(url, tokens.alice, "spec_documents", { action: "read", spec: "spec-kernel", doc: "TASKS.md" });
>     assert.match(live.structuredContent.data.content, /after publish marker/u, "live read sees the moved HEAD");
> 
>     const frozen = await callTool(url, tokens.alice, "spec_documents", { action: "read", spec: "spec-kernel", doc: "TASKS.md", version: "1.0.0" });
>     assert.equal(frozen.isError, false, JSON.stringify(frozen.structuredContent?.error ?? {}));
>     assert.ok(!frozen.structuredContent.data.content.includes("after publish marker"), "versioned read returns the published snapshot");
>     assert.equal(frozen.structuredContent.data.published.version, "1.0.0");
>     assert.equal(frozen.structuredContent.data.published.commit, service.store.getLedger(SPEC_KEY)[0].commitSha);
> 
>     const missing = await callTool(url, tokens.alice, "spec_documents", { action: "read", spec: "spec-kernel", doc: "TASKS.md", version: "9.9.9" });
>     assert.equal(missing.isError, true);
>     assert.equal(missing.structuredContent.error.code, "VERSION_NOT_FOUND");
>   });
> 
>   it("concurrent publishes of one spec produce exactly one tag and one row", async () => {
>     const { bare, cloneDir, service } = await setup();
>     // An ACTIVE spec lands out-of-band so no publish has run yet — then two
>     // callers race the same publish path (post-push and post-reconcile style).
>     const operator = await tempDir("spec-pub-race-");
>     const work = path.join(operator, "work");
>     await cloneSpec(bare, work);
>     await git(work, ["config", "user.email", "operator@example.invalid"]);
>     await git(work, ["config", "user.name", "operator"]);
>     await copyServiceKernelFixture(path.join(work, ".specs", "spec-kernel"));
>     await writeFile(path.join(work, ".specs", "spec-kernel", "README.md"), "# Spec Kernel\n\nStatus: ACTIVE\nVersion: 1.0.0\n");
>     await execFileAsync("git", ["-C", work, "add", "."]);
>     await execFileAsync("git", ["-C", work, "commit", "-m", "break-glass: activate spec-kernel"]);
>     await execFileAsync("git", ["-C", work, "push", "-q", "origin", `HEAD:refs/heads/${SPEC_BRANCH}`]);
>     await execFileAsync("git", ["-C", cloneDir, "fetch", "origin"]);
>     await execFileAsync("git", ["-C", cloneDir, "merge", "--ff-only", `origin/${SPEC_BRANCH}`]);
> 
>     const [a, b] = await Promise.all([
>       service.publisher.publishSpec("stgmt/alpha", "spec-kernel"),
>       service.publisher.publishSpec("stgmt/alpha", "spec-kernel"),
>     ]);
>     const outcomes = [a.outcome, b.outcome].sort();
>     assert.ok(outcomes.every((o) => ["published", "adopted", "noop"].includes(o)), JSON.stringify([a, b]));
>     assert.equal((await git(bare, ["tag", "-l"])).split("\n").filter(Boolean).length, 1);
>     assert.equal(service.store.getLedger(SPEC_KEY).length, 1);
>   });
> 
>   it("refuses versioned reads that escape the spec directory", async () => {
>     const { service, url, tokens } = await setup();
>     await flipActive(url, tokens.alice, "1.0.0");
>     for (const bad of ["../../package.json", "..\\..\\secrets.txt", "/etc/passwd", "a//b.md"]) {
>       const result = await callTool(url, tokens.alice, "spec_documents", { action: "read", spec: "spec-kernel", doc: bad, version: "1.0.0" });
>       assert.equal(result.isError, true, `doc ${bad} must be refused`);
>       assert.equal(result.structuredContent.error.code, "PATH_FORBIDDEN");
>     }
>     const badSpec = await callTool(url, tokens.alice, "spec_documents", { action: "read", spec: "../alpha", doc: "README.md", version: "1.0.0" });
>     assert.equal(badSpec.isError, true);
>     assert.equal(badSpec.structuredContent.error.code, "PATH_FORBIDDEN");
>     void service;
>   });
> 
>   it("refuses versioned reads of directories and binary blobs", async () => {
>     const { bare, cloneDir, service, url, tokens } = await setup();
>     // Plant a subdirectory and a binary blob inside the spec, then flip ACTIVE.
>     const operator = await tempDir("spec-pub-types-");
>     const work = path.join(operator, "work");
>     await cloneSpec(bare, work);
>     await git(work, ["config", "user.email", "operator@example.invalid"]);
>     await git(work, ["config", "user.name", "operator"]);
>     const specDir = path.join(work, ".specs", "spec-kernel");
>     await execFileAsync("git", ["-C", work, "checkout", "-q", SPEC_BRANCH]);
>     await mkdir(path.join(specDir, "docs"), { recursive: true });
>     await writeFile(path.join(specDir, "docs", "nested.md"), "# nested\n");
>     await writeFile(path.join(specDir, "blob.bin"), Buffer.from([0x89, 0x50, 0x00, 0x0d]));
>     await execFileAsync("git", ["-C", work, "add", "."]);
>     await execFileAsync("git", ["-C", work, "commit", "-m", "add dir and binary"]);
>     await execFileAsync("git", ["-C", work, "push", "-q", "origin", `HEAD:refs/heads/${SPEC_BRANCH}`]);
>     await execFileAsync("git", ["-C", cloneDir, "fetch", "origin"]);
>     await execFileAsync("git", ["-C", cloneDir, "merge", "--ff-only", `origin/${SPEC_BRANCH}`]);
>     await flipActive(url, tokens.alice, "1.0.0");
> 
>     for (const doc of ["docs", "docs/nested.md/../../spec-kernel.feature", "blob.bin"]) {
>       const result = await callTool(url, tokens.alice, "spec_documents", { action: "read", spec: "spec-kernel", doc, version: "1.0.0" });
>       assert.equal(result.isError, true, `doc ${doc} must be refused`);
>       assert.equal(result.structuredContent.error.code === "DOCUMENT_NOT_FOUND" || result.structuredContent.error.code === "PATH_FORBIDDEN", true, `${doc}: ${JSON.stringify(result.structuredContent.error)}`);
>     }
>     // Sanity: a real document still reads fine at the same version.
>     const good = await callTool(url, tokens.alice, "spec_documents", { action: "read", spec: "spec-kernel", doc: "README.md", version: "1.0.0" });
>     assert.equal(good.isError, false, JSON.stringify(good.structuredContent?.error));
>   });
> 
>   it("rejects a ref-unsafe version without stalling the rest of the publish pass", async () => {
>     const { bare, service, url, tokens } = await setup();
>     const result = await callTool(url, tokens.alice, "spec_patch", patchArgs({
>       operations: [{ kind: "insert_at_eof", document: "README.md", text: "\nStatus: ACTIVE\nVersion: 1.0..0\n" }],
>       requestId: "bad-version",
>     }));
>     assert.equal(result.structuredContent.data.outcome, "APPLIED");
>     // The post-push publish already ran — the invalid version is rejected, not thrown.
>     const results = await service.publisher.publishAll();
>     const entry = results.find((r) => r.spec === SPEC_KEY);
>     assert.equal(entry.outcome, "rejected");
>     assert.equal(entry.code, "VERSION_INVALID");
>     assert.equal(await git(bare, ["tag", "-l"]), "", "no tag for a bad version");
>     const drift = await service.driftReport({ scope: new RequestScope({ projects: ["stgmt/alpha"] }) });
>     assert.ok(drift.events.some((e) => e.kind === "publish-rejected" && e.spec === "spec-kernel"));
>   });
> 
>   it("adopts a remote tag pointing at the same commit and records the peeled sha", async () => {
>     const { bare, cloneDir, service } = await setup();
>     // Operator creates the tag out-of-band at current HEAD — no ledger row.
>     const head = await git(bare, ["rev-parse", `refs/heads/${SPEC_BRANCH}`]);
>     await execFileAsync("git", ["-C", cloneDir, "config", "user.email", IDENTITY.email]);
>     await execFileAsync("git", ["-C", cloneDir, "config", "user.name", IDENTITY.name]);
>     const work = await tempDir("spec-pub-tagger-");
>     const wc = path.join(work, "wc");
>     await cloneSpec(bare, wc);
>     await git(wc, ["config", "user.email", "operator@example.invalid"]);
>     await git(wc, ["config", "user.name", "operator"]);
>     await copyServiceKernelFixture(path.join(wc, ".specs", "spec-kernel"));
>     await writeFile(path.join(wc, ".specs", "spec-kernel", "README.md"), "# Spec Kernel\n\nStatus: ACTIVE\nVersion: 1.0.0\n");
>     await execFileAsync("git", ["-C", wc, "add", "."]);
>     await execFileAsync("git", ["-C", wc, "commit", "-m", "activate"]);
>     await execFileAsync("git", ["-C", wc, "tag", "-a", "-m", "published", `${TAG}/1.0.0`]);
>     await execFileAsync("git", ["-C", wc, "push", "-q", "origin", `HEAD:refs/heads/${SPEC_BRANCH}`, `refs/tags/${TAG}/1.0.0`]);
>     await execFileAsync("git", ["-C", cloneDir, "fetch", "origin"]);
>     await execFileAsync("git", ["-C", cloneDir, "merge", "--ff-only", `origin/${SPEC_BRANCH}`]);
> 
>     const result = await service.publisher.publishSpec("stgmt/alpha", "spec-kernel");
>     assert.equal(result.outcome, "adopted", JSON.stringify(result));
>     const row = service.store.getLedger(SPEC_KEY)[0];
>     const newHead = await git(bare, ["rev-parse", `refs/heads/${SPEC_BRANCH}`]);
>     assert.equal(row.commitSha, newHead, "the ledger records the commit sha, not the tag object sha");
>     assert.equal(row.commitSha.length, 40);
>   });
> 
>   it("recovers when a failed earlier push left the local tag behind", async () => {
>     const { bare, cloneDir, service } = await setup();
>     // Reproduce a crashed publish: ACTIVE spec + local tag, remote never got it.
>     const operator = await tempDir("spec-pub-wedge-");
>     const work = path.join(operator, "work");
>     await cloneSpec(bare, work);
>     await git(work, ["config", "user.email", "operator@example.invalid"]);
>     await git(work, ["config", "user.name", "operator"]);
>     await copyServiceKernelFixture(path.join(work, ".specs", "spec-kernel"));
>     await writeFile(path.join(work, ".specs", "spec-kernel", "README.md"), "# Spec Kernel\n\nStatus: ACTIVE\nVersion: 1.0.0\n");
>     await execFileAsync("git", ["-C", work, "add", "."]);
>     await execFileAsync("git", ["-C", work, "commit", "-m", "activate"]);
>     await execFileAsync("git", ["-C", work, "push", "-q", "origin", `HEAD:refs/heads/${SPEC_BRANCH}`]);
>     await execFileAsync("git", ["-C", cloneDir, "fetch", "origin"]);
>     await execFileAsync("git", ["-C", cloneDir, "merge", "--ff-only", `origin/${SPEC_BRANCH}`]);
>     await execFileAsync("git", ["-C", cloneDir, "-c", "user.name=operator", "-c", "user.email=operator@example.invalid", "tag", "-a", "-m", "leftover", `${TAG}/1.0.0`]);
> 
>     const result = await service.publisher.publishSpec("stgmt/alpha", "spec-kernel");
>     assert.equal(result.outcome, "published", `the leftover local tag must be pushed, not wedged: ${JSON.stringify(result)}`);
>     const remoteSha = (await execFileAsync("git", ["ls-remote", bare, `refs/tags/${TAG}/1.0.0^{}`])).stdout.trim().split("\t")[0];
>     assert.equal(remoteSha, await git(bare, ["rev-parse", `refs/heads/${SPEC_BRANCH}`]));
>     assert.equal(service.store.getLedger(SPEC_KEY).length, 1);
>   });
> 
>   it("rejects when the remote tag diverged from the ledger row", async () => {
>     const { bare, service, url, tokens } = await setup();
>     await flipActive(url, tokens.alice, "1.0.0");
>     // Break-glass operator deletes the published tag and re-creates it elsewhere.
>     const operator = await tempDir("spec-pub-diverge-");
>     const work = path.join(operator, "work");
>     await cloneSpec(bare, work);
>     await git(work, ["config", "user.email", "operator@example.invalid"]);
>     await git(work, ["config", "user.name", "operator"]);
>     await execFileAsync("git", ["-C", work, "commit", "--allow-empty", "-m", "operator commit"]);
>     await execFileAsync("git", ["-C", work, "push", "-q", "origin", `:${`refs/tags/${TAG}/1.0.0`}`]);
>     await execFileAsync("git", ["-C", work, "tag", "-f", "-a", "-m", "hijacked", `${TAG}/1.0.0`]);
>     await execFileAsync("git", ["-C", work, "push", "-q", "origin", `refs/tags/${TAG}/1.0.0`]);
> 
>     const result = await service.publisher.publishSpec("stgmt/alpha", "spec-kernel");
>     assert.equal(result.outcome, "rejected", `divergent remote tag must surface, not noop: ${JSON.stringify(result)}`);
>     assert.equal(result.code, "VERSION_EXISTS");
>     const drift = await service.driftReport({ scope: new RequestScope({ projects: ["stgmt/alpha"] }) });
>     assert.ok(drift.events.some((e) => e.kind === "publish-rejected" && e.spec === "spec-kernel"));
>     // The divergent tag is left untouched — the service never force-overwrites.
>     const remoteSha = (await execFileAsync("git", ["ls-remote", bare, `refs/tags/${TAG}/1.0.0^{}`])).stdout.trim().split("\t")[0];
>     assert.equal(remoteSha, await git(work, ["rev-parse", "HEAD"]));
>   });
> 
>   it("publishes an ACTIVE spec that arrived by an out-of-band push after reconcile", async () => {
>     const { bare, cloneDir, service, url, tokens } = await setup({ syncIntervalMs: 0 });
>     // Operator pushes an ACTIVE spec straight to the remote (break-glass).
>     const operator = await tempDir("spec-pub-operator-");
>     const work = path.join(operator, "work");
>     await cloneSpec(bare, work);
>     await git(work, ["config", "user.email", "operator@example.invalid"]);
>     await git(work, ["config", "user.name", "operator"]);
>     await copyServiceKernelFixture(path.join(work, ".specs", "spec-kernel"));
>     await writeFile(path.join(work, ".specs", "spec-kernel", "README.md"), "# Spec Kernel\n\nStatus: ACTIVE\nVersion: 2.0.0\n");
>     await execFileAsync("git", ["-C", work, "add", "."]);
>     await execFileAsync("git", ["-C", work, "commit", "-m", "break-glass: activate spec-kernel 2.0.0"]);
>     await execFileAsync("git", ["-C", work, "push", "-q", "origin", `HEAD:refs/heads/${SPEC_BRANCH}`]);
> 
>     // Reconcile the clone, then run the publish pass the sync loop would run.
>     await execFileAsync("git", ["-C", cloneDir, "fetch", "origin"]);
>     await execFileAsync("git", ["-C", cloneDir, "merge", "--ff-only", `origin/${SPEC_BRANCH}`]);
>     const results = await service.publisher.publishAll();
>     assert.ok(results.some((r) => r.outcome === "published" && r.version === "2.0.0"), JSON.stringify(results));
>     const tagCommit = await git(bare, ["rev-parse", `refs/tags/${TAG}/2.0.0^{}`]);
>     assert.equal(tagCommit, await git(bare, ["rev-parse", `refs/heads/${SPEC_BRANCH}`]));
>     assert.equal(service.store.getLedger(SPEC_KEY).length, 1);
>     void tokens; void url;
>   });
> });
> 

> tests/service/registry-access.test.mjs
> import assert from "node:assert/strict";
> import { execFile } from "node:child_process";
> import { mkdtemp, rm, writeFile } from "node:fs/promises";
> import { tmpdir } from "node:os";
> import path from "node:path";
> import { promisify } from "node:util";
> import { DatabaseSync } from "node:sqlite";
> import { after, describe, it } from "node:test";
> import { startService } from "../../src/service/index.js";
> import { initBare, seedSpecBranch } from "./lib/spec-repo.mjs";
> import { serviceKernelFixture } from "./lib/service-kernel-fixture.mjs";
> 
> const execFileAsync = promisify(execFile);
> const BOOTSTRAP = "bootstrap-token-registry-mode-123456";
> const PROJECT = "stgmt/alpha";
> const IDENTITY = { name: "spec-bot", email: "bot@example.invalid" };
> const cleanups = [];
> 
> after(async () => {
>   while (cleanups.length) await cleanups.pop()();
> });
> 
> async function rpc(url, body, token) {
>   const response = await fetch(url, {
>     method: "POST",
>     headers: {
>       "content-type": "application/json",
>       accept: "application/json, text/event-stream",
>       ...(token ? { authorization: `Bearer ${token}` } : {}),
>     },
>     body: JSON.stringify(body),
>   });
>   const text = await response.text();
>   let json = null;
>   try { json = JSON.parse(text); } catch {}
>   return { status: response.status, json, text };
> }
> 
> async function callTool(url, token, name, args) {
>   const response = await rpc(url, { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }, token);
>   assert.equal(response.status, 200, response.text.slice(0, 500));
>   return response.json.result;
> }
> 
> async function setup() {
>   const base = await mkdtemp(path.join(tmpdir(), "omp-registry-access-e2e-"));
>   const bare = path.join(base, "specs.git");
>   await execFileAsync("git", ["init", "--bare", "--initial-branch=main", bare]);
>   await seedSpecBranch(bare, { project: PROJECT, spec: "spec-kernel", files: await serviceKernelFixture() });
>   const configPath = path.join(base, "projects.json");
>   await writeFile(configPath, JSON.stringify({
>     projects: [{ id: PROJECT }],
>     bindings: [{ project: PROJECT, repoUrl: bare }],
>     auth: { mode: "registry" },
>   }, null, 2));
>   const storePath = path.join(base, "registry.db");
>   const service = await startService({
>     configPath,
>     storePath,
>     cloneDir: path.join(base, "clone"),
>     port: 0,
>     identity: IDENTITY,
>     logger: () => {},
>     env: {
>       SPEC_REGISTRY_PROJECTION: "1",
>       SPEC_REGISTRY_LOCAL_BOOTSTRAP_LOGIN: "operator",
>       SPEC_REGISTRY_BOOTSTRAP_TOKEN: BOOTSTRAP,
>       SPEC_REGISTRY_BOOTSTRAP_LOGIN: "operator",
>       SPEC_REGISTRY_BOOTSTRAP_PROJECTS: PROJECT,
>     },
>   });
>   cleanups.push(async () => {
>     service.sync?.stop();
>     service.store?.close?.();
>     await new Promise((resolve) => {
>       service.server.close(resolve);
>       service.server.closeAllConnections?.();
>     });
>     await rm(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }).catch(() => {});
>   });
>   const origin = `http://127.0.0.1:${service.server.address().port}`;
>   return { url: `${origin}/mcp`, base: origin, storePath, service };
> }
> 
> function adminHeaders(token = BOOTSTRAP) {
>   return { "content-type": "application/json", authorization: `Bearer ${token}` };
> }
> 
> async function createPrincipal(base, body, token = BOOTSTRAP) {
>   const response = await fetch(`${base}/access/principals`, { method: "POST", headers: adminHeaders(token), body: JSON.stringify(body) });
>   return { status: response.status, body: await response.json() };
> }
> 
> async function issueToken(base, login, extra = {}, token = BOOTSTRAP) {
>   const response = await fetch(`${base}/access/tokens`, {
>     method: "POST", headers: adminHeaders(token), body: JSON.stringify({ login, ...extra }),
>   });
>   return { status: response.status, body: await response.json() };
> }
> 
> describe("registry-issued access over HTTP", () => {
>   it("serves MCP with a registry token and no YouTrack", async () => {
>     const { url, base, service } = await setup();
>     assert.equal("projection" in service, false, "startService must not expose a projection object");
>     const listed = await rpc(url, { jsonrpc: "2.0", id: 1, method: "tools/list" }, BOOTSTRAP);
>     assert.equal(listed.status, 200, listed.text.slice(0, 300));
>     assert.ok(listed.json.result.tools.some((tool) => tool.name === "spec_catalog"));
>     const catalog = await callTool(url, BOOTSTRAP, "spec_catalog", { view: "specs", requestId: "registry-access-1" });
>     assert.equal(catalog.isError, false, JSON.stringify(catalog.structuredContent?.error ?? {}));
>     assert.deepEqual(catalog.structuredContent.data.specs, ["spec-kernel"]);
>     const anonymous = await rpc(url, { jsonrpc: "2.0", id: 2, method: "tools/list" });
>     assert.equal(anonymous.status, 401);
>     assert.match(anonymous.json.error, /MISSING_TOKEN/u);
>     const headers = { "content-type": "application/json", authorization: `Bearer ${BOOTSTRAP}` };
>     for (const [method, route, body] of [
>       ["GET", "/idp/bindings", undefined],
>       ["POST", "/onboarding/token", JSON.stringify({ project: PROJECT })],
>       ["POST", "/local/token", "{}"],
>       ["GET", "/projection/status", undefined],
>       ["POST", "/projection/sync", "{}"],
>     ]) {
>       const removed = await fetch(`${base}${route}`, { method, headers, ...(body === undefined ? {} : { body }) });
>       if (removed.status !== 404) throw new Error(`registry mode must not expose ${route}: got ${removed.status}`);
>     }
>     const me = await fetch(`${base}/me`, { headers: { authorization: `Bearer ${BOOTSTRAP}` } }).then((response) => response.json());
>     assert.equal(Object.hasOwn(me, "tenant"), false);
>     assert.equal(Object.hasOwn(me, "idp"), false);
>   });
> 
>   it("manages principals, grants, token issuance, rotation and cascade revocation", async () => {
>     const { url, base } = await setup();
>     for (const invalid of [
>       { login: "", role: "reader", projects: [PROJECT] },
>       { login: "x".repeat(257), role: "reader", projects: [PROJECT] },
>       { login: "reader", role: "admin", projects: [PROJECT] },
>       { login: "reader", role: "reader", projects: ["unknown/project"] },
>     ]) {
>       assert.equal((await createPrincipal(base, invalid)).status, 400);
>     }
>     const created = await createPrincipal(base, { login: "reader", role: "reader", projects: [PROJECT] });
>     assert.equal(created.status, 201);
>     assert.equal(created.body.role, "reader");
>     const principals = await fetch(`${base}/access/principals`, { headers: adminHeaders() }).then((response) => response.json());
>     assert.ok(principals.principals.some((principal) => principal.login === "reader" && principal.role === "reader"));
>     assert.equal((await issueToken(base, "missing")).status, 400);
>     assert.equal((await issueToken(base, "reader", { ttlMinutes: 0 })).status, 400);
>     const issued = await issueToken(base, "reader");
>     assert.equal(issued.status, 201);
>     assert.match(issued.body.token, /^rst_/u);
>     assert.equal((await rpc(url, { jsonrpc: "2.0", id: 3, method: "tools/list" }, issued.body.token)).status, 200);
>     const metadata = await fetch(`${base}/access/tokens`, { headers: adminHeaders() }).then((response) => response.json());
>     assert.equal(metadata.tokens.find((token) => token.id === issued.body.id).role, "reader");
>     assert.deepEqual(metadata.tokens.find((token) => token.id === issued.body.id).projects, [PROJECT]);
>     assert.equal(metadata.tokens.find((token) => token.id === issued.body.id).tokenHash, undefined, "token hashes are never listed");
>     const rotatedResponse = await fetch(`${base}/access/tokens/${issued.body.id}/rotate`, { method: "POST", headers: adminHeaders(), body: JSON.stringify({ ttlMinutes: 10 }) });
>     assert.equal(rotatedResponse.status, 201);
>     const rotated = await rotatedResponse.json();
>     assert.equal(rotated.rotatedFrom, issued.body.id);
>     assert.equal((await rpc(url, { jsonrpc: "2.0", id: 4, method: "tools/list" }, issued.body.token)).status, 401);
>     assert.equal((await rpc(url, { jsonrpc: "2.0", id: 5, method: "tools/list" }, rotated.token)).status, 200);
>     const second = await issueToken(base, "reader");
>     const revokedPrincipal = await fetch(`${base}/access/principals/reader`, { method: "DELETE", headers: adminHeaders() });
>     assert.equal(revokedPrincipal.status, 200);
>     const revoked = await revokedPrincipal.json();
>     assert.equal(revoked.revoked, true);
>     assert.ok(revoked.tokensRevoked >= 2);
>     for (const token of [rotated.token, second.body.token]) {
>       assert.equal((await rpc(url, { jsonrpc: "2.0", id: 6, method: "tools/list" }, token)).status, 401);
>     }
>     assert.equal((await issueToken(base, "reader")).status, 400);
>   });
> 
>   it("refuses admin routes to a non-owner token", async () => {
>     const { base, url } = await setup();
>     assert.equal((await createPrincipal(base, { login: "writer", role: "writer", projects: [PROJECT] })).status, 201);
>     const issued = await issueToken(base, "writer");
>     assert.equal(issued.status, 201);
>     assert.equal((await createPrincipal(base, { login: "target", role: "reader", projects: [PROJECT] })).status, 201);
>     const targetToken = (await issueToken(base, "target")).body.token;
>     for (const [method, url, body] of [
>       ["POST", "/access/principals", { login: "other", role: "reader", projects: [PROJECT] }],
>       ["GET", "/access/principals", null],
>       ["DELETE", "/access/principals/target", null],
>       ["POST", "/access/tokens", { login: "writer" }],
>       ["GET", "/access/tokens", null],
>       ["DELETE", "/access/tokens/bootstrap", null],
>       ["POST", `/access/tokens/${issued.body.id}/rotate`, {}],
>     ]) {
>       const response = await fetch(`${base}${url}`, {
>         method,
>         headers: adminHeaders(issued.body.token),
>         ...(body ? { body: JSON.stringify(body) } : {}),
>       });
>       assert.equal(response.status, 403);
>     }
>     const stillAuthenticated = await rpc(url, { jsonrpc: "2.0", id: 7, method: "tools/list" }, targetToken);
>     assert.equal(stillAuthenticated.status, 200, "a refused principal delete must not revoke the target");
>   });
> 
>   it("allows grants for a self-registered project", async () => {
>     const { base, url, service } = await setup();
>     service.store.putRegistration({
>       project: "stgmt/registered",
>       repoUrl: "https://example.invalid/stgmt/registered.git",
>       branch: "main",
>       status: "active",
>       registeredBy: "operator",
>     });
>     const principal = await createPrincipal(base, { login: "registered-reader", role: "reader", projects: ["stgmt/registered"] });
>     assert.equal(principal.status, 201);
>     const issued = await issueToken(base, "registered-reader");
>     assert.equal(issued.status, 201);
>     assert.equal((await rpc(url, { jsonrpc: "2.0", id: 8, method: "tools/list" }, issued.body.token)).status, 200);
>   });
> 
>   it("audits owner-only token administration without recording token values", async () => {
>     const { base, storePath } = await setup();
>     assert.equal((await createPrincipal(base, { login: "audit-user", role: "writer", projects: [PROJECT] })).status, 201);
>     const issued = await issueToken(base, "audit-user");
>     const rotatedResponse = await fetch(`${base}/access/tokens/${issued.body.id}/rotate`, { method: "POST", headers: adminHeaders(), body: "{}" });
>     const rotated = await rotatedResponse.json();
>     await fetch(`${base}/access/tokens/${rotated.id}`, { method: "DELETE", headers: adminHeaders() });
>     await createPrincipal(base, { login: "audit-user", role: "writer", projects: [PROJECT] });
>     const second = await issueToken(base, "audit-user");
>     await fetch(`${base}/access/principals/audit-user`, { method: "DELETE", headers: adminHeaders() });
>     const db = new DatabaseSync(storePath);
>     try {
>       const rows = db.prepare("SELECT login, role, op, project, result FROM access_log WHERE op LIKE 'access-%' ORDER BY id").all();
>       const ops = new Set(rows.map((row) => row.op));
>       for (const op of ["access-principal-upsert", "access-token-issue", "access-token-rotate", "access-token-revoke", "access-principal-revoke"]) {
>         assert.ok(ops.has(op), `missing audit op ${op}`);
>       }
>       assert.ok(rows.every((row) => row.login === "operator" && row.role === "owner"));
>       const serialized = JSON.stringify(rows);
>       for (const token of [issued.body.token, rotated.token, second.body.token]) {
>         assert.equal(serialized.includes(token), false, "audit rows must not contain clear token values");
>       }
>       assert.ok(rows.some((row) => row.op === "access-principal-revoke" && /tokens=\d+/u.test(row.result)));
>     } finally {
>       db.close();
>     }
>   });
> });
> 

> tests/service/task6.test.mjs
> import { callTool } from "./lib/scoped-service.mjs";
> import { serviceKernelFixture } from "./lib/service-kernel-fixture.mjs";
> import assert from "node:assert/strict";
> import { execFile } from "node:child_process";
> import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
> import { tmpdir } from "node:os";
> import path from "node:path";
> import { promisify } from "node:util";
> import { after, describe, it } from "node:test";
> import { startService } from "../../src/service/index.js";
> import { createStore } from "../../src/service/ledger.js";
> import { loadLiveFixture } from "../e2e/lib/live-fixture.mjs";
> import { seedSpecBranch } from "./lib/spec-repo.mjs";
> 
> const execFileAsync = promisify(execFile);
> const IDENTITY = { name: "spec-bot", email: "bot@example.invalid" };
> const SPEC_BRANCH = "spec-spec-kernel";
> const servers = [];
> const services = [];
> const tempDirs = [];
> after(async () => {
>   for (const service of services) {
>     service.sync?.stop();
>     service.store?.close?.();
>   }
>   await Promise.all(servers.map((server) => new Promise((resolve) => server.close(resolve))));
>   await Promise.all(tempDirs.map((dir) => rm(dir, { recursive: true, force: true }).catch(() => {})));
> });
> 
> async function tempDir(prefix) {
>   const dir = await mkdtemp(path.join(tmpdir(), prefix));
>   tempDirs.push(dir);
>   return dir;
> }
> 
> async function git(cwd, args) {
>   return (await execFileAsync("git", args, { cwd })).stdout.trim();
> }
> 
> async function setup({ syncIntervalMs = 0 } = {}) {
>   const fixture = await loadLiveFixture();
>   const base = await tempDir("spec-task6-");
>   const bare = path.join(base, "specs.git");
>   await execFileAsync("git", ["init", "--bare", "--initial-branch=main", bare]);
>   await seedSpecBranch(bare, {
>     project: "stgmt/alpha",
>     spec: "spec-kernel",
>     files: { ...await serviceKernelFixture(), "README.md": "# Spec Kernel\n\nStatus: DRAFT\n\nSeeded fixture corpus for service tests.\n" },
>   });
> 
>   const configPath = await fixture.writeServiceConfig(bare);
>   const service = await startService({
>     configPath,
>     cloneDir: path.join(base, "clone"),
>     storeFile: path.join(base, "registry.db"),
>     syncIntervalMs,
>     port: 0,
>     identity: IDENTITY,
>     logger: () => {},
>   });
>   servers.push(service.server);
>   services.push(service);
>   const api = `http://127.0.0.1:${service.server.address().port}`;
>   await fixture.activateService({ api, projects: ["stgmt/alpha"] });
>   return {
>     fixture,
>     base,
>     bare,
>     service,
>     url: `${api}/mcp`,
>     token: await fixture.userToken("alice"),
>   };
> }
> 
> async function get(url, pathname, token) {
>   const response = await fetch(`${url.replace(/\/mcp$/, "")}${pathname}`, {
>     headers: token ? { authorization: `Bearer ${token}` } : {},
>   });
>   // A removed route answers with Express's HTML 404: the status is the fact.
>   return { status: response.status, body: await response.json().catch(() => null) };
> }
> 
> describe("store persistence (TASK-6, live-verified identity)", () => {
>   it("claims survive a restart via the store and carry the verified login", async () => {
>     const { base, service, url, token } = await setup();
>     const claim = await callTool(url, token, "spec_claim", { spec: "spec-kernel", ttlMinutes: 30, requestId: "c1" });
>     assert.equal(claim.isError, false, JSON.stringify(claim.structuredContent?.error ?? {}));
>     assert.equal(claim.structuredContent.data.holder, "alice");
> 
>     const reopened = await createStore({ file: path.join(base, "registry.db") });
>     const persisted = reopened.getClaim("stgmt/alpha/spec-kernel");
>     assert.ok(persisted, "claim must be persisted");
>     assert.equal(persisted.holder, "alice");
>     reopened.close();
>     void service;
>   });
> 
>   it("expired leases auto-release on read", async () => {
>     const { base } = await setup();
>     const store = await createStore({ file: path.join(base, "registry.db") });
>     store.putClaim({ specKey: "stgmt/alpha/spec-old", holder: "alice", expiresAtMs: Date.now() - 1000 });
>     const { createClaimStore } = await import("../../src/service/claims.js");
>     const claims = createClaimStore({ store });
>     assert.equal(claims.get("stgmt/alpha", "spec-old"), null);
>     store.close();
>   });
> });
> 
> describe("registry index and drift over MCP (TASK-6)", () => {
>   it("spec_registry serves the projected index and spec_drift reports non-bot commits", async () => {
>     const { bare, url, token } = await setup();
>     const registry = await callTool(url, token, "spec_registry", {});
>     const projects = registry.structuredContent.data.projects;
>     const alpha = projects.find((project) => project.id === "stgmt/alpha");
>     const entry = alpha.specs.find((spec) => spec.slug === "spec-kernel");
>     assert.equal(entry.status, "DRAFT");
>     assert.match(entry.digest, /^[0-9a-f]{64}$/u);
>     assert.equal(entry.claim, null);
>     assert.equal(entry.owner, "seed", "owner comes from the last commit touching the spec");
>     assert.match(entry.updatedAt, /^\d{4}-\d{2}-\d{2}T/u, "updatedAt is the last commit timestamp");
> 
>     // break-glass push by a non-bot identity
>     const rogue = path.join(await tempDir("spec-rogue-"), "rogue");
>     await execFileAsync("git", ["clone", bare, rogue]);
>     await git(rogue, ["checkout", "-B", SPEC_BRANCH, "origin/" + SPEC_BRANCH]);
>     await git(rogue, ["config", "user.email", "admin@example.invalid"]);
>     await git(rogue, ["config", "user.name", "admin"]);
>     await writeFile(path.join(rogue, ".specs", "spec-kernel", "README.md"), "# Spec Kernel\n\nStatus: DRAFT\n\ntampered\n");
>     await execFileAsync("git", ["-C", rogue, "add", "."]);
>     await execFileAsync("git", ["-C", rogue, "commit", "-m", "break-glass edit"]);
>     await execFileAsync("git", ["-C", rogue, "push", "-q", "origin", "HEAD:refs/heads/" + SPEC_BRANCH]);
> 
>     const drift = await callTool(url, token, "spec_drift", {});
>     const nonBot = drift.structuredContent.data.events.filter((event) => event.kind === "non-bot-commit");
>     assert.ok(nonBot.some((event) => event.author === "admin"), "break-glass commit must appear in drift");
>   });
> 
>   it("the removed REST listings answer 404 while /health stays public", async () => {
>     const { url } = await setup();
>     for (const pathname of ["/registry", "/drift"]) {
>       const gone = await get(url, pathname, null);
>       assert.equal(gone.status, 404, pathname + " is served by MCP only");
>     }
>     const health = await get(url, "/health", null);
>     assert.equal(health.status, 200);
>     assert.equal(health.body.ok, true);
>   });
> });
> 
> describe("sync loop (TASK-6)", () => {
>   it("fast-forwards the clone when only the remote moved", async () => {
>     const { bare, service, url, token } = await setup({ syncIntervalMs: 50 });
>     const second = path.join(await tempDir("spec-second-"), "second");
>     await execFileAsync("git", ["clone", bare, second]);
>     await git(second, ["checkout", "-B", SPEC_BRANCH, `origin/${SPEC_BRANCH}`]);
>     await git(second, ["config", "user.email", "bot@example.invalid"]);
>     await git(second, ["config", "user.name", "spec-bot"]);
>     await writeFile(path.join(second, ".specs", "spec-kernel", "NFR.md"), "# NFR\n\nStatus: DRAFT\n\nremote-only change\n");
>     await execFileAsync("git", ["-C", second, "add", "."]);
>     await execFileAsync("git", ["-C", second, "commit", "-m", "docs(spec): remote-only"]);
>     await execFileAsync("git", ["-C", second, "push", "-q", "origin", `HEAD:refs/heads/${SPEC_BRANCH}`]);
> 
>     // A coalesced reconcile may still be in flight from before the push;
>     // poll until the clone catches up (eventual consistency, FR-10).
>     let cloneNfr = "";
>     for (let attempt = 0; attempt < 20; attempt += 1) {
>       await service.sync.reconcile();
>       cloneNfr = await readFile(path.join(await service.mounts.projectRoot("stgmt/alpha"), ".specs", "spec-kernel", "NFR.md"), "utf8").catch(() => "");
>       if (cloneNfr.includes("remote-only change")) break;
>       await new Promise((resolve) => setTimeout(resolve, 50));
>     }
>     assert.match(cloneNfr, /remote-only change/u);
>     void url;
>     void token;
>   });
> });
> 

> tests/service/writepath.test.mjs
> import { callTool } from "./lib/scoped-service.mjs";
> import { serviceKernelFixture } from "./lib/service-kernel-fixture.mjs";
> import assert from "node:assert/strict";
> import { execFile } from "node:child_process";
> import { chmod, mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
> import { tmpdir } from "node:os";
> import path from "node:path";
> import { promisify } from "node:util";
> import { after, describe, it } from "node:test";
> import { startService } from "../../src/service/index.js";
> import { createWritePipeline } from "../../src/service/writepath.js";
> import { loadLiveFixture } from "../e2e/lib/live-fixture.mjs";
> import { seedSpecBranch } from "./lib/spec-repo.mjs";
> 
> const execFileAsync = promisify(execFile);
> const IDENTITY = { name: "spec-bot", email: "bot@example.invalid" };
> const SPEC_BRANCH = "spec-spec-kernel";
> const servers = [];
> const services = [];
> const tempDirs = [];
> after(async () => {
>   for (const service of services) {
>     service.sync?.stop();
>     service.store?.close?.();
>   }
>   await Promise.all(servers.map((server) => new Promise((resolve) => server.close(resolve))));
>   await Promise.all(tempDirs.map((dir) => rm(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 }).catch(() => {})));
> });
> 
> async function tempDir(prefix) {
>   const dir = await mkdtemp(path.join(tmpdir(), prefix));
>   tempDirs.push(dir);
>   return dir;
> }
> 
> async function git(cwd, args) {
>   return (await execFileAsync("git", args, { cwd })).stdout.trim();
> }
> 
> async function setup() {
>   const fixture = await loadLiveFixture();
>   const base = await tempDir("spec-write-");
>   const bare = path.join(base, "specs.git");
>   await execFileAsync("git", ["init", "--bare", "--initial-branch=main", bare]);
>   await seedSpecBranch(bare, { project: "stgmt/alpha", spec: "spec-kernel", files: await serviceKernelFixture() });
> 
>   const configPath = await fixture.writeServiceConfig(bare);
>   const service = await startService({ configPath, cloneDir: path.join(base, "clone"), port: 0, identity: IDENTITY, logger: () => {} });
>   servers.push(service.server);
>   services.push(service);
>   const api = `http://127.0.0.1:${service.server.address().port}`;
>   await fixture.activateService({ api, projects: ["stgmt/alpha"] });
>   const worktree = await service.mounts.worktreeFor("stgmt/alpha", "spec-kernel");
>   return {
>     fixture,
>     base,
>     bare,
>     service,
>     worktree,
>     cloneDir: worktree.cwd,
>     projectRoot: await service.mounts.projectRoot("stgmt/alpha"),
>     url: `${api}/mcp`,
>     tokens: {
>       alice: await fixture.userToken("alice"),
>       erin: await fixture.userToken("erin"),
>       carol: await fixture.userToken("carol"),
>     },
>   };
> }
> 
> 
> 
> function patchArgs(overrides = {}) {
>   return {
>     intent: "patch",
>     spec: "spec-kernel",
>     reason: "e2e write path",
>     dryRun: false,
>     operations: [{ kind: "insert_at_eof", document: "TASKS.md", text: "\ne2e write marker\n" }],
>     requestId: "w1",
>     ...overrides,
>   };
> }
> 
> describe("write path over POST /mcp (live-verified identity)", () => {
>   it("blocks stale reads after boot recovery fails and serves committed data after repair", async () => {
>     const { service, worktree, projectRoot, url, tokens } = await setup();
>     const project = "stgmt/alpha";
>     const read = () => callTool(url, tokens.alice, "spec_documents", {
>       action: "read", spec: "spec-kernel", doc: "README.md", requestId: "boot-read",
>     });
>     const before = await read();
>     assert.equal(before.isError, false);
>     const committed = before.structuredContent.data.content;
>     const configPath = path.join(worktree.mirrorDir, "config");
>     const config = await readFile(configPath, "utf8");
>     assert.match(config, /repositoryformatversion\s*=\s*0/iu);
>     await writeFile(path.join(projectRoot, ".specs", "spec-kernel", "README.md"), `${committed}\nSTALE_BOOT_MARKER\n`);
>     service.mounts.projectRoots.delete(project);
>     await writeFile(configPath, config.replace(/repositoryformatversion\s*=\s*0/iu, "repositoryformatversion = 999"));
>     try {
>       const report = await service.mounts.boot();
>       assert.ok(report[project].error);
>       assert.equal(service.mounts.recoveryRequired.has(project), true);
>       const blocked = await read();
>       assert.equal(blocked.isError, true);
>       assert.equal(blocked.structuredContent.error?.code, "RECOVERY_REQUIRED");
>       assert.equal(blocked.structuredContent.provenance?.project, project);
>       assert.doesNotMatch(JSON.stringify(blocked), /STALE_BOOT_MARKER/u);
>       const blockedEntity = await callTool(url, tokens.alice, "spec_entities", {
>         mode: "get", canonicalId: "spec-kernel:DEC-999",
>       });
>       assert.equal(blockedEntity.structuredContent.error?.code, "RECOVERY_REQUIRED");
>       assert.equal(blockedEntity.structuredContent.provenance?.project, project);
>     } finally {
>       await writeFile(configPath, config);
>     }
>     const recovered = await read();
>     assert.equal(recovered.isError, false, JSON.stringify(recovered.structuredContent?.error));
>     assert.equal(recovered.structuredContent.data.content, committed);
>     assert.equal(service.mounts.recoveryRequired.has(project), false);
>   });
> 
>   it("does not mark an absent boot cache as stale after repository failure", async () => {
>     const { service, worktree, base } = await setup();
>     const project = "stgmt/alpha";
>     const configPath = path.join(worktree.mirrorDir, "config");
>     const config = await readFile(configPath, "utf8");
>     const cacheRoot = service.mounts.cacheRootFor.bind(service.mounts);
>     service.mounts.cacheRootFor = () => path.join(base, "never-materialized-cache");
>     service.mounts.projectRoots.delete(project);
>     await writeFile(configPath, config.replace(/repositoryformatversion\s*=\s*0/iu, "repositoryformatversion = 999"));
>     try {
>       const report = await service.mounts.boot();
>       assert.ok(report[project].error);
>       assert.equal(service.mounts.recoveryRequired.has(project), false);
>     } finally {
>       service.mounts.cacheRootFor = cacheRoot;
>       await writeFile(configPath, config);
>     }
>   });
> 
>   it("serializes branch creation with a patch and releases the lock after a claim refusal", async () => {
>     const { service, bare, url, tokens } = await setup();
>     let unlock;
>     let locked;
>     const acquired = new Promise((resolve) => { locked = resolve; });
>     const hold = new Promise((resolve) => { unlock = resolve; });
>     const owner = service.mounts.withProjectLock("stgmt/alpha", async () => { locked(); await hold; });
>     await acquired;
>     let branchFinished = false;
>     const branch = callTool(url, tokens.alice, "spec_branch", {
>       action: "create", spec: "spec-kernel", topic: "race", requestId: "race-branch",
>     }).then((result) => { branchFinished = true; return result; });
>     const writer = callTool(url, tokens.alice, "spec_patch", patchArgs({ requestId: "race-patch" }));
>     try {
>       await new Promise((resolve) => setTimeout(resolve, 1500));
>       assert.equal(branchFinished, false, "branch mutation must wait for the project lock");
>     } finally {
>       unlock();
>     }
>     await owner;
>     const [created, written] = await Promise.all([branch, writer]);
>     assert.equal(created.isError, false, JSON.stringify(created.structuredContent?.error));
>     assert.equal(written.isError, false, JSON.stringify(written.structuredContent?.error));
>     const ref = created.structuredContent.data.branch;
>     assert.ok(await git(bare, ["rev-parse", `refs/heads/${ref}`]));
>     const topicRead = await callTool(url, tokens.alice, "spec_documents", {
>       action: "read", spec: "spec-kernel", topic: "race", doc: "README.md", requestId: "race-read",
>     });
>     assert.equal(topicRead.isError, false, JSON.stringify(topicRead.structuredContent?.error));
>     const tip = await git(bare, ["show", `${ref}:.specs/spec-kernel/README.md`]);
>     assert.equal(topicRead.structuredContent.data.content.trimEnd(), tip);
>     const claim = await callTool(url, tokens.alice, "spec_claim", { spec: "spec-kernel", ttlMinutes: 30, requestId: "race-claim" });
>     assert.equal(claim.isError, false);
>     const refused = await callTool(url, tokens.erin, "spec_branch", {
>       action: "merge", spec: "spec-kernel", topic: "race", requestId: "race-refusal",
>     });
>     assert.equal(refused.structuredContent.error?.code, "CLAIM_HELD");
>     const preview = await callTool(url, tokens.alice, "spec_patch", patchArgs({ requestId: "race-after-refusal", dryRun: true }));
>     assert.equal(preview.isError, false, "claim refusal must release the project lock");
>   });
> 
>   it("holds the project lock while materializing a topic snapshot", async () => {
>     const { service, bare, url, tokens } = await setup();
>     const created = await callTool(url, tokens.alice, "spec_branch", {
>       action: "create", spec: "spec-kernel", topic: "snapshot-race", requestId: "snapshot-branch",
>     });
>     assert.equal(created.isError, false, JSON.stringify(created.structuredContent?.error));
>     const expected = await git(bare, ["show", `${created.structuredContent.data.branch}:.specs/spec-kernel/README.md`]);
>     const mounts = service.mounts;
>     const original = mounts.projectRoot.bind(mounts);
>     const originalAcquire = mounts.acquireWriteLock.bind(mounts);
>     let entered, resume;
>     const rootReady = new Promise((resolve) => { entered = resolve; });
>     const paused = new Promise((resolve) => { resume = resolve; });
>     let armed = true;
>     mounts.projectRoot = async (...args) => {
>       const fromSnapshot = new Error().stack.includes("materializeBranchRootLocked");
>       const root = await original(...args);
>       if (armed && fromSnapshot) { armed = false; entered(); await paused; }
>       return root;
>     };
>     const reader = callTool(url, tokens.alice, "spec_documents", {
>       action: "read", spec: "spec-kernel", topic: "snapshot-race", doc: "README.md", requestId: "snapshot-read",
>     });
>     await rootReady;
>     let writeAcquired = false;
>     mounts.acquireWriteLock = async (...args) => {
>       const release = await originalAcquire(...args);
>       writeAcquired = true;
>       return release;
>     };
>     const writer = callTool(url, tokens.alice, "spec_patch", patchArgs({ requestId: "snapshot-writer" }));
>     try {
>       await new Promise((resolve) => setTimeout(resolve, 5000));
>       assert.equal(writeAcquired, false, "canonical write must wait for topic snapshot materialization");
>     } finally {
>       resume();
>       mounts.projectRoot = original;
>       mounts.acquireWriteLock = originalAcquire;
>     }
>     const [snapshot, written] = await Promise.all([reader, writer]);
>     assert.equal(snapshot.isError, false, JSON.stringify(snapshot.structuredContent?.error));
>     assert.equal(snapshot.structuredContent.data.content.trimEnd(), expected);
>     assert.equal(written.isError, false, JSON.stringify(written.structuredContent?.error));
>   });
> 
>   it("refuses patch previews until a failed snapshot recovery succeeds", async () => {
>     const { base, worktree, url, tokens } = await setup();
>     const preview = (requestId) => callTool(url, tokens.alice, "spec_patch", patchArgs({
>       requestId,
>       dryRun: true,
>       operations: [{ kind: "insert_at_eof", document: "DESIGN.md", text: "\npreview marker\n" }],
>     }));
>     const readDecision = () => callTool(url, tokens.alice, "spec_entities", {
>       mode: "get", canonicalId: "spec-kernel:DEC-999",
>     });
>     const baseline = await preview("recovery-baseline");
>     assert.equal(baseline.isError, false);
>     const expected = baseline.structuredContent.data.operations[0].beforeSha256;
>     const hooks = path.join(base, "reject-commit-hooks");
>     const ready = path.join(base, "commit-hook-ready");
>     await mkdir(hooks);
>     const shellPath = ready.replaceAll("\\", "/").replaceAll("'", "'\\''");
>     await writeFile(path.join(hooks, "prepare-commit-msg"), `#!/bin/sh\necho ready > '${shellPath}'\nsleep 4\nexit 1\n`);
>     await chmod(path.join(hooks, "prepare-commit-msg"), 0o755);
>     await git(worktree.cwd, ["config", "core.hooksPath", hooks]);
>     const configPath = path.join(worktree.mirrorDir, "config");
>     const relative = path.relative(base, configPath);
>     assert.ok(relative && !relative.startsWith("..") && !path.isAbsolute(relative), "config belongs to the test repository");
>     const config = await readFile(configPath, "utf8");
>     assert.match(config, /repositoryformatversion\s*=\s*0/iu);
>     const writer = callTool(url, tokens.alice, "spec_patch", patchArgs({
>       requestId: "recovery-writer",
>       operations: [{ kind: "insert_at_eof", document: "DESIGN.md", text: "\n## DEC-999: FAILED_WRITE_MARKER\n" }],
>     }));
>     try {
>       let hookStarted = false;
>       for (let i = 0; i < 500 && !hookStarted; i += 1) {
>         hookStarted = await stat(ready).then(() => true, () => false);
>         if (!hookStarted) await new Promise((resolve) => setTimeout(resolve, 20));
>       }
>       assert.equal(hookStarted, true, "Git must reach the rejecting commit hook");
>       await writeFile(configPath, config.replace(/repositoryformatversion\s*=\s*0/iu, "repositoryformatversion = 999"));
>       const pending = preview("recovery-blocked");
>       const pendingRead = readDecision();
>       const [rejected, blocked, blockedRead] = await Promise.all([writer, pending, pendingRead]);
>       assert.equal(rejected.isError, true);
>       assert.equal(blocked.isError, true);
>       assert.equal(blocked.structuredContent.error?.code, "RECOVERY_REQUIRED");
>       assert.equal(blocked.structuredContent.provenance?.project, "stgmt/alpha");
>       assert.equal(blockedRead.isError, true);
>       assert.equal(blockedRead.structuredContent.error?.code, "RECOVERY_REQUIRED");
>       assert.equal(blockedRead.structuredContent.provenance?.project, "stgmt/alpha");
>     } finally {
>       await writeFile(configPath, config);
>     }
>     const recovered = await preview("recovery-restored");
>     assert.equal(recovered.isError, false, JSON.stringify(recovered.structuredContent?.error));
>     assert.equal(recovered.structuredContent.data.operations[0].beforeSha256, expected,
>       "recovery must restore the committed snapshot before serving requests");
>     const missing = await readDecision();
>     assert.equal(missing.isError, true, "the rejected decision must not be readable after recovery");
>     assert.doesNotMatch(JSON.stringify(missing.structuredContent.data), /FAILED_WRITE_MARKER/u);
>   });
>   it("never previews an uncommitted change when Git rejects staging", async () => {
>     const { base, worktree, url, tokens } = await setup();
>     const preview = (requestId) => callTool(url, tokens.alice, "spec_patch", patchArgs({
>       requestId,
>       dryRun: true,
>       operations: [{ kind: "insert_at_eof", document: "DESIGN.md", text: "\npreview marker\n" }],
>     }));
>     const baseline = await preview("failed-write-baseline");
>     assert.equal(baseline.isError, false);
>     const expected = baseline.structuredContent.data.operations[0].beforeSha256;
>     const lockPath = path.resolve(worktree.cwd, await git(worktree.cwd, ["rev-parse", "--git-path", "index.lock"]));
>     const relative = path.relative(base, lockPath);
>     assert.ok(relative && !relative.startsWith("..") && !path.isAbsolute(relative), "lock belongs to the test repository");
>     await writeFile(lockPath, "held by test", { flag: "wx" });
>     try {
>       const writer = callTool(url, tokens.alice, "spec_patch", patchArgs({
>         requestId: "failed-write-writer",
>         operations: [{ kind: "insert_at_eof", document: "DESIGN.md", text: "\nfailed write marker\n" }],
>       }));
>       await new Promise((resolve) => setTimeout(resolve, 25));
>       const previews = Array.from({ length: 5 }, (_, i) => preview(`failed-write-preview-${i}`));
>       const [rejected, ...results] = await Promise.all([writer, ...previews]);
>       assert.equal(rejected.isError, true);
>       assert.equal(rejected.structuredContent.error?.causeCode, "WRITE_STAGING_FAILED");
>       for (const result of results) {
>         assert.equal(result.isError, false, JSON.stringify(result.structuredContent?.error));
>         assert.equal(result.structuredContent.data.operations[0].beforeSha256, expected,
>           "a rejected write must not become visible to another request");
>       }
>     } finally {
>       await rm(lockPath, { force: true });
>     }
>   });
>   it("keeps patch previews readable while other requests update the project", async () => {
>     const { url, tokens } = await setup();
>     const writer = async () => {
>       for (let i = 0; i < 6; i += 1) {
>         const result = await callTool(url, tokens.alice, "spec_patch", patchArgs({
>           requestId: `race-write-${i}`,
>           operations: [{ kind: "insert_at_eof", document: "DESIGN.md", text: `race writer ${i}\n` }],
>         }));
>         assert.equal(result.isError, false, JSON.stringify(result.structuredContent?.error ?? result.structuredContent?.data?.error));
>         assert.equal(result.structuredContent.data.outcome, "APPLIED");
>       }
>     };
>     const reader = async (readerId) => {
>       for (let i = 0; i < 12; i += 1) {
>         const result = await callTool(url, tokens.alice, "spec_patch", patchArgs({
>           requestId: `race-preview-${readerId}-${i}`,
>           dryRun: true,
>           operations: [{ kind: "insert_at_eof", document: "DESIGN.md", text: "preview marker\n" }],
>         }));
>         assert.equal(result.isError, false, JSON.stringify(result.structuredContent?.error ?? result.structuredContent?.data?.error));
>         assert.equal(result.structuredContent.data.outcome, "PREVIEW");
>       }
>     };
>     await Promise.all([writer(), reader(1), reader(2), reader(3)]);
>     const saved = await callTool(url, tokens.alice, "spec_documents", {
>       action: "read", spec: "spec-kernel", doc: "DESIGN.md", requestId: "race-final-read",
>     });
>     assert.equal(saved.isError, false, JSON.stringify(saved.structuredContent?.error));
>     const content = saved.structuredContent.data.content;
>     for (let i = 0; i < 6; i += 1) {
>       assert.equal(content.split(`race writer ${i}\n`).length - 1, 1, `write ${i} must be saved exactly once`);
>     }
>     assert.equal(content.includes("preview marker\n"), false, "previews must not write their content");
>   });
>   it("lands a remote spec_patch as a bot commit with the verified login trailer", async () => {
>     const { bare, url, tokens } = await setup();
>     const result = await callTool(url, tokens.alice, "spec_patch", patchArgs());
>     assert.equal(result.isError, false, JSON.stringify(result?.structuredContent?.error ?? {}));
>     assert.equal(result.structuredContent.data.outcome, "APPLIED");
> 
>     const body = await git(bare, ["log", "--format=%B", "-1", SPEC_BRANCH]);
>     assert.match(body, /spec\(stgmt\/alpha\): apply/u);
>     assert.match(body, /Spec-Author: alice/u, "the trailer must carry the registry-verified login");
>     assert.match(body, /Spec-Request-Id: w1/u);
>     assert.equal(await git(bare, ["log", "--format=%an", "-1", SPEC_BRANCH]), "spec-bot");
> 
>     const remoteTasks = await git(bare, ["show", `${SPEC_BRANCH}:.specs/spec-kernel/TASKS.md`]);
>     assert.match(remoteTasks, /e2e write marker/u);
>   });
> 
>   it("lands archiveSpec as a bot commit that removes the source tree", async () => {
>     const { bare, url, tokens } = await setup();
>     const result = await callTool(url, tokens.alice, "spec_patch", {
>       intent: "archiveSpec",
>       spec: "spec-kernel",
>       reason: "archive the fixture",
>       dryRun: false,
>       requestId: "w-archive",
> 
>     });
>     assert.equal(result.isError, false, JSON.stringify(result.structuredContent?.error ?? result.structuredContent?.data?.error ?? {}));
>     assert.equal(result.structuredContent.data.outcome, "APPLIED");
> 
>     const body = await git(bare, ["log", "--format=%B", "-1", SPEC_BRANCH]);
>     assert.match(body, /spec\(stgmt\/alpha\): archive/u, "the archive must land as a bot commit");
>     assert.match(body, /Spec-Author: alice/u);
>     const tree = await git(bare, ["ls-tree", "-r", "--name-only", SPEC_BRANCH, ".specs"]);
>     assert.ok(!tree.split("\n").includes(".specs/spec-kernel/README.md"), "the source tree must be removed on the branch");
>     assert.ok(tree.split("\n").includes(".specs/archive/spec-kernel/README.md"), "the archived documents must be committed");
>     const binding = JSON.parse(await git(bare, ["show", `${SPEC_BRANCH}:.spec-kit.json`]));
>     assert.equal(binding.archive.path, ".specs/archive/spec-kernel");
>     assert.equal(binding.archive.by, "alice");
>   });
> 
>   it("hides an archived spec until includeArchived and keeps it read-only", async () => {
>     const { bare, url, tokens } = await setup();
>     const archived = await callTool(url, tokens.alice, "spec_patch", {
>       intent: "archiveSpec",
>       spec: "spec-kernel",
>       reason: "archive for visibility",
>       dryRun: false,
>       requestId: "w-archive-visibility",
> 
>     });
>     assert.equal(archived.isError, false, JSON.stringify(archived.structuredContent?.error ?? archived.structuredContent?.data?.error ?? {}));
> 
>     const hidden = await callTool(url, tokens.alice, "spec_catalog", { view: "branches", requestId: "archive-hidden" });
>     assert.equal(hidden.isError, false, JSON.stringify(hidden.structuredContent?.error ?? {}));
>     assert.equal(hidden.structuredContent.data.branches.some((entry) => entry.spec === "spec-kernel"), false, "archived specs stay out of the normal branch list");
> 
>     const shown = await callTool(url, tokens.alice, "spec_catalog", { view: "branches", includeArchived: true, requestId: "archive-shown" });
>     assert.equal(shown.isError, false, JSON.stringify(shown.structuredContent?.error ?? {}));
>     const entry = shown.structuredContent.data.branches.find((candidate) => candidate.spec === "spec-kernel");
>     assert.ok(entry, "includeArchived must expose the archived branch");
>     assert.equal(entry.archived, true);
>     assert.equal(entry.archive.path, ".specs/archive/spec-kernel");
> 
>     const doc = await callTool(url, tokens.alice, "spec_documents", {
>       action: "read",
>       spec: "spec-kernel",
>       doc: "README.md",
>       includeArchived: true,
>       requestId: "archive-doc",
>     });
>     assert.equal(doc.isError, false, JSON.stringify(doc.structuredContent?.error ?? {}));
>     assert.equal(doc.structuredContent.data.archived.path, ".specs/archive/spec-kernel");
>     assert.ok(doc.structuredContent.data.content.length > 0);
> 
>     const hiddenDoc = await callTool(url, tokens.alice, "spec_documents", {
>       action: "read",
>       spec: "spec-kernel",
>       doc: "README.md",
>       requestId: "archive-doc-hidden",
>     });
>     assert.equal(hiddenDoc.isError, true, "the archived document must not be readable without the flag");
> 
>     const write = await callTool(url, tokens.alice, "spec_patch", patchArgs({ requestId: "archive-write" }));
>     assert.equal(write.isError, true);
>     assert.equal(write.structuredContent.error.code, "SPEC_ARCHIVED");
> 
>     const claim = await callTool(url, tokens.alice, "spec_claim", { spec: "spec-kernel", requestId: "archive-claim" });
>     assert.equal(claim.isError, true);
>     assert.equal(claim.structuredContent.error.code, "SPEC_ARCHIVED");
> 
>     const branchDelete = await callTool(url, tokens.carol, "spec_branch", {
>       action: "deleteSpec",
>       spec: "spec-kernel",
>       requestId: "archive-branch-delete",
>     });
>     assert.equal(branchDelete.isError, true);
>     assert.equal(branchDelete.structuredContent.error.code, "SPEC_ARCHIVED");
>   });
> 
>   it("replays a successful patch with the same requestId without a second effect", async () => {
>     const { bare, url, tokens } = await setup();
>     const args = patchArgs({
>       requestId: "w-patch-replay",
>       operations: [{ kind: "insert_at_eof", document: "TASKS.md", text: "\nreplay marker\n" }],
>     });
>     const first = await callTool(url, tokens.alice, "spec_patch", args);
>     assert.equal(first.isError, false, JSON.stringify(first.structuredContent?.error ?? first.structuredContent?.data?.error ?? {}));
>     assert.equal(first.structuredContent.data.outcome, "APPLIED");
>     const before = await git(bare, ["rev-parse", SPEC_BRANCH]);
> 
>     const replay = await callTool(url, tokens.alice, "spec_patch", args);
>     assert.equal(replay.isError, false, JSON.stringify(replay.structuredContent ?? {}).slice(0, 1000));
>     assert.equal(replay.structuredContent.data.outcome, "APPLIED");
>     assert.equal(await git(bare, ["rev-parse", SPEC_BRANCH]), before, "a replay must not create another commit");
>     const remoteTasks = await git(bare, ["show", `${SPEC_BRANCH}:.specs/spec-kernel/TASKS.md`]);
>     assert.equal(remoteTasks.split("replay marker").length - 1, 1, "a replay must not apply the patch twice");
>   });
> 
>   it("replays a successful archive with the same requestId as APPLIED", async () => {
>     const { bare, url, tokens } = await setup();
>     const args = {
>       intent: "archiveSpec",
>       spec: "spec-kernel",
>       reason: "archive the fixture",
>       dryRun: false,
>       requestId: "w-archive-replay",
> 
>     };
>     const first = await callTool(url, tokens.alice, "spec_patch", args);
>     assert.equal(first.isError, false, JSON.stringify(first.structuredContent?.error ?? first.structuredContent?.data?.error ?? {}));
>     assert.equal(first.structuredContent.data.outcome, "APPLIED");
>     const before = await git(bare, ["rev-parse", SPEC_BRANCH]);
> 
>     const replay = await callTool(url, tokens.alice, "spec_patch", args);
>     assert.equal(replay.isError, false, JSON.stringify(replay.structuredContent ?? {}).slice(0, 1000));
>     assert.equal(replay.structuredContent.data.outcome, "APPLIED");
>     assert.equal(await git(bare, ["rev-parse", SPEC_BRANCH]), before, "a replay must not create another commit");
>   });
> 
>   it("reconciles a diverged clone so a moved remote never blocks the next write", async () => {
>     const { bare, cloneDir, url, tokens } = await setup();
>     // Simulate a push that was rejected earlier: the clone carries a local
>     // commit of its own while the remote moves ahead out of band.
>     await git(cloneDir, ["config", "user.email", "bot@example.invalid"]);
>     await git(cloneDir, ["config", "user.name", "spec-bot"]);
>     await git(cloneDir, ["commit", "--allow-empty", "-m", "local-only: simulated rejected push"]);
> 
>     const operator = await tempDir("spec-write-operator-");
>     await execFileAsync("git", ["clone", bare, operator]);
>     await git(operator, ["checkout", "-B", SPEC_BRANCH, `origin/${SPEC_BRANCH}`]);
>     await git(operator, ["config", "user.email", "operator@example.invalid"]);
>     await git(operator, ["config", "user.name", "operator"]);
>     await writeFile(path.join(operator, "BREAK-GLASS.md"), "# break-glass\n\nOperator pushed directly.\n");
>     await execFileAsync("git", ["-C", operator, "add", "."]);
>     await execFileAsync("git", ["-C", operator, "commit", "-m", "chore: operator break-glass note"]);
>     await execFileAsync("git", ["-C", operator, "push", "-q", "origin", `HEAD:refs/heads/${SPEC_BRANCH}`]);
>     await rm(operator, { recursive: true, force: true });
> 
>     const result = await callTool(url, tokens.alice, "spec_patch", patchArgs({ requestId: "w-reconcile" }));
>     assert.equal(result.isError, false, JSON.stringify(result?.structuredContent?.error ?? {}));
>     assert.equal(result.structuredContent.data.outcome, "APPLIED", "the write must land even though the remote moved");
> 
>     const log = await git(bare, ["log", "--format=%s", "-4", SPEC_BRANCH]);
>     assert.match(log, /operator break-glass note/u, "the out-of-band commit must stay on the remote");
>     assert.match(log, /local-only: simulated rejected push/u, "the local commit must be replayed, not dropped");
>     assert.match(log, /apply/u, "the bot commit must land on top of both");
>     assert.match(await git(bare, ["show", `${SPEC_BRANCH}:.specs/spec-kernel/TASKS.md`]), /e2e write marker/u);
>   });
> 
>   it("keeps the local commit and stays up when a break-glass rewrite conflicts", async () => {
>     const { bare, cloneDir, url, tokens } = await setup();
>     await git(cloneDir, ["config", "user.email", "bot@example.invalid"]);
>     await git(cloneDir, ["config", "user.name", "spec-bot"]);
>     // A local commit rewriting a document the remote will rewrite too.
>     await writeFile(
>       path.join(cloneDir, ".specs", "spec-kernel", "TASKS.md"),
>       "# Tasks\n\nStatus: DRAFT\n\n## TASK-77 — local only\n- **Status:** todo\n",
>     );
>     await git(cloneDir, ["add", "."]);
>     await git(cloneDir, ["commit", "-m", "local-only: conflicting write"]);
> 
>     const operator = await tempDir("spec-write-conflict-");
>     await execFileAsync("git", ["clone", bare, operator]);
>     await git(operator, ["checkout", "-B", SPEC_BRANCH, `origin/${SPEC_BRANCH}`]);
>     await git(operator, ["config", "user.email", "operator@example.invalid"]);
>     await git(operator, ["config", "user.name", "operator"]);
>     await writeFile(
>       path.join(operator, ".specs", "spec-kernel", "TASKS.md"),
>       "# Tasks\n\nStatus: DRAFT\n\n## TASK-78 — operator rewrite\n- **Status:** todo\n",
>     );
>     await execFileAsync("git", ["-C", operator, "add", "."]);
>     await execFileAsync("git", ["-C", operator, "commit", "-m", "chore: operator rewrite of TASKS.md"]);
>     await execFileAsync("git", ["-C", operator, "push", "-q", "origin", `HEAD:refs/heads/${SPEC_BRANCH}`]);
>     await rm(operator, { recursive: true, force: true });
> 
>     const result = await callTool(url, tokens.alice, "spec_patch", patchArgs({ requestId: "w-conflict" }));
>     assert.equal(result.isError, true, "a conflicting divergence must surface as an error, not a crash");
>     assert.equal(result.structuredContent.error.retryable, true);
>     assert.equal(result.structuredContent.error.causeCode, "GIT_PUSH_FAILED");
>     // The local commits are never dropped, and no rebase is left half-done.
>     const subjects = await git(cloneDir, ["log", "--format=%s", "-3"]);
>     assert.match(subjects, /local-only: conflicting write/u, "the local commit must survive the aborted rebase");
>     const status = await git(cloneDir, ["status", "--porcelain"]);
>     assert.ok(!status.includes("rebase"), `no rebase must be left in progress: ${status}`);
>     assert.equal(await git(cloneDir, ["rev-parse", "--abbrev-ref", "HEAD"]), "work/spec-spec-kernel");
>   });
> 
>   it("refuses to publish commits the service did not author", async () => {
>     const { bare, cloneDir, url, tokens } = await setup();
>     await git(cloneDir, ["config", "user.email", "bot@example.invalid"]);
>     await git(cloneDir, ["config", "user.name", "spec-bot"]);
>     // A foreign commit inside the clone — what a hijacked git context or an
>     // operator committing into the clone looks like.
>     await writeFile(path.join(cloneDir, "FOREIGN.md"), "# foreign\n");
>     await git(cloneDir, ["add", "."]);
>     await git(cloneDir, ["-c", "user.email=intruder@example.invalid", "-c", "user.name=intruder", "commit", "-m", "foreign: not the service"]);
> 
>     const remoteBefore = await git(bare, ["rev-parse", `refs/heads/${SPEC_BRANCH}`]);
>     const result = await callTool(url, tokens.alice, "spec_patch", patchArgs({ requestId: "w-foreign" }));
>     assert.equal(result.isError, true, "a foreign author must be refused, not published");
>     assert.equal(result.structuredContent.error.causeCode, "FOREIGN_COMMITS");
>     assert.equal(result.structuredContent.error.retryable, false);
>     assert.equal(await git(bare, ["rev-parse", `refs/heads/${SPEC_BRANCH}`]), remoteBefore, "nothing may reach the remote");
>     assert.match(await git(bare, ["log", "--format=%s", "-1", SPEC_BRANCH]), /seed/u);
>   });
> 
>   it("keeps the foreign-commit refusal non-retryable when it surfaces after a reconcile", async () => {
>     const { bare, cloneDir, url, tokens } = await setup();
>     await git(cloneDir, ["config", "user.email", "bot@example.invalid"]);
>     await git(cloneDir, ["config", "user.name", "spec-bot"]);
>     // A foreign commit in the clone AND a moved remote: the first push is
>     // rejected, the reconcile replays both sides, and the retry must still
>     // refuse on authorship — as a policy refusal, not a transient failure.
>     await writeFile(path.join(cloneDir, "FOREIGN.md"), "# foreign\n");
>     await git(cloneDir, ["add", "."]);
>     await git(cloneDir, ["-c", "user.email=intruder@example.invalid", "-c", "user.name=intruder", "commit", "-m", "foreign: not the service"]);
> 
>     const operator = await tempDir("spec-write-foreign-");
>     await execFileAsync("git", ["clone", bare, operator]);
>     await git(operator, ["checkout", "-B", SPEC_BRANCH, `origin/${SPEC_BRANCH}`]);
>     await git(operator, ["config", "user.email", "operator@example.invalid"]);
>     await git(operator, ["config", "user.name", "operator"]);
>     await writeFile(path.join(operator, "BREAK-GLASS.md"), "# break-glass\n");
>     await execFileAsync("git", ["-C", operator, "add", "."]);
>     await execFileAsync("git", ["-C", operator, "commit", "-m", "chore: operator note"]);
>     await execFileAsync("git", ["-C", operator, "push", "-q", "origin", `HEAD:refs/heads/${SPEC_BRANCH}`]);
>     await rm(operator, { recursive: true, force: true });
> 
>     const result = await callTool(url, tokens.alice, "spec_patch", patchArgs({ requestId: "w-foreign-retry" }));
>     assert.equal(result.isError, true);
>     assert.equal(result.structuredContent.error.causeCode, "FOREIGN_COMMITS", JSON.stringify(result.structuredContent.error));
>     assert.equal(result.structuredContent.error.retryable, false, "a policy refusal must never be reported as retryable");
>   });
> 
>   it("refuses a stale fingerprint with CONFLICT retryable", async () => {
>     const { url, tokens } = await setup();
>     const result = await callTool(url, tokens.alice, "spec_patch", patchArgs({ repositoryRootFingerprint: "stale-fingerprint", requestId: "w2" }));
>     assert.equal(result.isError, true);
>     assert.equal(result.structuredContent.data.outcome, "REFUSED");
>     assert.equal(result.structuredContent.data.error.code, "CONFLICT");
>     assert.equal(result.structuredContent.data.error.retryable, true);
>   });
> 
>   it("enforces claim discipline and owner-only force with verified logins", async () => {
>     const { url, tokens } = await setup();
>     const claim = await callTool(url, tokens.alice, "spec_claim", { spec: "spec-kernel", ttlMinutes: 30, requestId: "c1" });
>     assert.equal(claim.isError, false, JSON.stringify(claim.structuredContent?.error ?? {}));
>     assert.equal(claim.structuredContent.data.holder, "alice", "claim holder is the verified login");
> 
>     const blocked = await callTool(url, tokens.erin, "spec_patch", patchArgs({ requestId: "w3" }));
>     assert.equal(blocked.isError, true);
>     assert.equal(blocked.structuredContent.error.code, "CLAIM_HELD");
>     assert.equal(blocked.structuredContent.error.holder, "alice");
> 
>     const writerForce = await callTool(url, tokens.erin, "spec_patch", patchArgs({ requestId: "w4", force: true }));
>     assert.equal(writerForce.isError, true);
>     assert.match(writerForce.structuredContent.error.message, /force requires owner role/);
> 
>     const ownerForce = await callTool(url, tokens.carol, "spec_patch", patchArgs({ requestId: "w5", force: true, dryRun: true }));
>     assert.equal(ownerForce.isError, false, JSON.stringify(ownerForce.structuredContent?.error ?? {}));
>   });
> 
>   it("serializes concurrent writes on one spec into a linear bot-only history", async () => {
>     const { bare, url, tokens } = await setup();
>     const N = 6;
>     const before = Number(await git(bare, ["rev-list", "--count", `refs/heads/${SPEC_BRANCH}`]));
>     // Ten-users-at-once, scaled to the CI box: the writes race through HTTP at
>     // the same instant; the write lock and the serialized git queue must turn
>     // them into a linear sequence — never interleaved, never dropped.
>     const attempt = (i) =>
>       callTool(url, tokens.alice, "spec_patch", patchArgs({
>         requestId: `w-concurrent-${i}`,
>         // A plain marker, not a task heading: the admission gate refuses a raw
>         // heading in TASKS.md, and this case is about the write queue, not the
>         // corpus rules.
>         operations: [{ kind: "insert_at_eof", document: "TASKS.md", text: `concurrent write ${i}\n` }],
>       }));
>     const results = await Promise.all(Array.from({ length: N }, (_, i) => attempt(i)));
> 
>     const refusals = results.filter((r) => r.isError === true);
>     assert.ok(results.some((r) => r.isError === false), "at least the first writer must land");
>     for (const refusal of refusals) {
>       // Kernel refusals carry data.error; service-level errors carry error.
>       const error = refusal.structuredContent.error ?? refusal.structuredContent.data?.error;
>       assert.equal(error?.retryable, true, `a loser of the race must be retryable, not destructive: ${JSON.stringify(refusal.structuredContent)}`);
>     }
>     // Losers retry as any client would (CONFLICT is retryable by contract):
>     // every refused write must land on top of the winner's commit.
>     for (let i = 0; i < N; i += 1) {
>       if (results[i].isError !== true) continue;
>       const retried = await attempt(i);
>       assert.equal(retried.isError, false, `retry of ${i}: ${JSON.stringify(retried.structuredContent?.error ?? retried.structuredContent?.data?.error)}`);
>       assert.equal(retried.structuredContent.data.outcome, "APPLIED");
>       results[i] = retried;
>     }
> 
>     const after = Number(await git(bare, ["rev-list", "--count", `refs/heads/${SPEC_BRANCH}`]));
>     assert.equal(after - before, N, "exactly one commit per write — no merge commits, no lost writes");
>     const authors = await git(bare, ["log", `--format=%ae`, `-${N}`, SPEC_BRANCH]);
>     for (const author of authors.split("\n")) {
>       assert.equal(author, IDENTITY.email, "every landed commit is bot-authored");
>     }
>     const remoteTasks = await git(bare, ["show", `${SPEC_BRANCH}:.specs/spec-kernel/TASKS.md`]);
>     for (let i = 0; i < N; i += 1) {
>       assert.match(remoteTasks, new RegExp(`concurrent write ${i}`, "u"), `write ${i} must reach the remote`);
>     }
>   });
> 
>   it("publishes the createSpec scaffold only after the first write is allowed", async () => {
>     const { bare, url, tokens } = await setup();
>     const args = {
>       intent: "createSpec",
>       spec: "created-spec",
>       title: "Created Spec",
>       reason: "branch bootstrap",
>       dryRun: false,
>       requestId: "create-spec-1",
>     };
>     // The first creation of canonical Markdown is refused by the elicitation
>     // guard. That refusal must not leave a remote branch behind.
>     const first = await callTool(url, tokens.alice, "spec_patch", args);
>     assert.equal(first.structuredContent.ok, true);
>     assert.equal(first.structuredContent.data.outcome, "REFUSED");
>     assert.equal(first.structuredContent.data.error.code, "ELICITATION_REQUIRED");
>     await assert.rejects(git(bare, ["rev-parse", "--verify", "refs/heads/spec-created-spec"]), /fatal|unknown revision|Needed a single revision/iu);
> 
>     const second = await callTool(url, tokens.alice, "spec_patch", { ...args, requestId: "create-spec-2" });
>     if (second.isError) assert.fail(JSON.stringify(second.structuredContent ?? {}).slice(0, 1500));
>     assert.equal(second.structuredContent.data.outcome, "APPLIED");
>     assert.equal(await git(bare, ["rev-parse", "--verify", "refs/heads/spec-created-spec"]).then(() => true), true);
>     const metadata = JSON.parse(await git(bare, ["show", "spec-created-spec:.spec-kit.json"]));
>     assert.equal(metadata.project, "stgmt/alpha");
>     assert.equal(metadata.spec, "created-spec");
>     assert.match(await git(bare, ["show", "spec-created-spec:.specs/created-spec/README.md"]), /# Created Spec/u);
>     assert.match(await git(bare, ["show", "spec-created-spec:.specs/created-spec/REQUIREMENTS.md"]), /Status: DRAFT/u);
>   });
> 
>   it("reports a push failure as retryable and keeps the commit on the clone", async () => {
>     const { bare, cloneDir, url, tokens } = await setup();
>     await rm(bare, { recursive: true, force: true });
>     const result = await callTool(url, tokens.alice, "spec_patch", patchArgs({ requestId: "w6" }));
>     assert.equal(result.isError, true);
>     assert.equal(result.structuredContent.error.code, "INTERNAL_ERROR");
>     assert.equal(result.structuredContent.error.causeCode, "GIT_PUSH_FAILED");
>     assert.equal(result.structuredContent.error.retryable, true);
>     assert.match(await git(cloneDir, ["log", "--format=%s", "-1"]), /spec\(stgmt\/alpha\): apply/u);
>   });
> });
> 
> const ARCHIVE_RECEIPT = Object.freeze({
>   proposalHash: "a".repeat(64),
>   archive: { spec: "demo", destination: ".specs/archive/demo", fileCount: 1 },
> });
> 
> async function pipelineFixture({
>   receipt = ARCHIVE_RECEIPT,
>   commitError = null,
>   staged = true,
>   branchArchived = false,
>   readArchive = true,
>   worktreeArchived = false,
>   applied = false,
> } = {}) {
>   const base = await tempDir("spec-pipeline-");
>   const readRoot = path.join(base, "read");
>   const worktreeDir = path.join(base, "worktree");
>   if (readArchive) {
>     await mkdir(path.join(readRoot, ".specs", "archive", "demo"), { recursive: true });
>     await writeFile(path.join(readRoot, ".specs", "archive", "demo", "README.md"), "# archived\n");
>   }
>   await mkdir(path.join(worktreeDir, ".specs", "demo"), { recursive: true });
>   await writeFile(path.join(worktreeDir, ".specs", "demo", "README.md"), "# live\n");
>   await writeFile(path.join(worktreeDir, ".spec-kit.json"), `${JSON.stringify({
>     schema: "omp-spec-kit/spec-binding@1",
>     project: "stgmt/alpha",
>     spec: "demo",
>     repo: "stgmt/alpha",
>     branch: "spec-demo",
>     createdAt: "2026-11-21T00:00:00.000Z",
>   }, null, 2)}\n`);
>   const calls = [];
>   const refreshes = [];
>   const forgotten = [];
>   const git = {
>     run: async () => ({ stdout: "" }),
>     add: async (paths) => { calls.push({ op: "add", paths }); },
>     commit: async () => {
>       calls.push({ op: "commit" });
>       if (commitError) throw commitError;
>     },
>     commitAuthors: async () => [],
>     revParse: async () => null,
>     objectType: async (_revision, filePath) => (
>       branchArchived && filePath === ".specs/archive/demo" ? "tree" : null
>     ),
>     hasStagedChanges: async () => staged,
>     push: async () => { calls.push({ op: "push" }); },
>   };
>   const pipeline = createWritePipeline({
>     mounts: {
>       withProjectLock: async (_project, run) => run(() => {}),
>       worktreeFor: async () => ({ git, cwd: worktreeDir, branch: "spec-demo", archived: worktreeArchived }),
>       projectRoot: async () => readRoot,
>       serviceFor: () => ({
>         runQuery: async () => ({ ok: true, data: { outcome: "APPLIED", receipt } }),
>         forgetApplied: (requestId) => { forgotten.push(requestId); },
>         hasApplied: () => applied,
>       }),
>       refreshProject: async () => { refreshes.push("refresh"); },
>     },
>     claims: { get: () => null },
>     identity: IDENTITY,
>     logger: () => {},
>   });
>   const result = await pipeline.specPatch({
>     args: { spec: "demo", dryRun: false, requestId: "pipeline-1", reason: "archive the demo" },
>     ctx: { identity: { login: "alice" }, role: "owner" },
>     project: "stgmt/alpha",
>     requestId: "pipeline-1",
>   });
>   return { result, calls, refreshes, forgotten, worktreeDir };
> }
> 
> describe("write pipeline archive staging", () => {
>   it("stages the archive move instead of copying the source the kernel removed", async () => {
>     const { result, calls, worktreeDir } = await pipelineFixture();
>     assert.equal(result.envelope.ok, true, JSON.stringify(result.envelope.error ?? {}));
>     assert.deepEqual(calls[0], { op: "add", paths: [".spec-kit.json", ".specs/demo", ".specs/archive/demo"] });
>     assert.equal(await readFile(path.join(worktreeDir, ".specs", "archive", "demo", "README.md"), "utf8"), "# archived\n");
>     const marker = JSON.parse(await readFile(path.join(worktreeDir, ".spec-kit.json"), "utf8"));
>     assert.equal(marker.archive.by, "alice");
>     assert.equal(marker.archive.path, ".specs/archive/demo");
>     assert.equal(marker.archive.reason, "archive the demo");
>     await assert.rejects(
>       readFile(path.join(worktreeDir, ".specs", "demo", "README.md")),
>       (error) => error?.code === "ENOENT",
>     );
>     assert.equal(calls.filter((call) => call.op === "commit").length, 1);
>     assert.equal(calls.filter((call) => call.op === "push").length, 1);
>   });
> 
>   it("reports a failed commit instead of a successful push of an empty range", async () => {
>     const { result, calls, refreshes, forgotten } = await pipelineFixture({ commitError: new Error("index is corrupt") });
>     assert.equal(result.envelope.ok, false);
>     assert.equal(result.envelope.error.causeCode, "GIT_COMMIT_FAILED");
>     assert.equal(result.envelope.error.stage, "commit");
>     assert.equal(result.envelope.error.retryable, true);
>     assert.equal(calls.some((call) => call.op === "push"), false, "an uncommitted apply must never be pushed as success");
>     assert.deepEqual(refreshes, ["refresh"], "the materialised root must be rebuilt from the branches");
>     assert.deepEqual(forgotten, ["pipeline-1"], "a failed commit must drop the APPLIED memo so a retry can recompile");
>   });
> 
>   it("reports a failed staging step with its own cause code", async () => {
>     const { result, calls, refreshes, forgotten } = await pipelineFixture({ readArchive: false });
>     assert.equal(result.envelope.ok, false);
>     assert.equal(result.envelope.error.causeCode, "WRITE_STAGING_FAILED");
>     assert.equal(result.envelope.error.stage, "sync");
>     assert.equal(calls.some((call) => call.op === "commit"), false);
>     assert.equal(calls.some((call) => call.op === "push"), false);
>     assert.deepEqual(refreshes, ["refresh"]);
>     assert.deepEqual(forgotten, ["pipeline-1"]);
>   });
> 
>   it("returns APPLIED without a second commit when the archive already landed", async () => {
>     const { result, calls, forgotten } = await pipelineFixture({ branchArchived: true, staged: false });
>     assert.equal(result.envelope.ok, true, JSON.stringify(result.envelope.error ?? {}));
>     assert.equal(calls.some((call) => call.op === "commit"), false, "a replay must not create another commit");
>     assert.equal(calls.some((call) => call.op === "push"), true);
>     assert.deepEqual(forgotten, []);
>   });
> 
>   it("refuses a write on an archived spec before the kernel sees it", async () => {
>     const { result, calls } = await pipelineFixture({ worktreeArchived: true, applied: false });
>     assert.equal(result.envelope.ok, false);
>     assert.equal(result.envelope.error.code, "SPEC_ARCHIVED");
>     assert.equal(result.envelope.error.retryable, false);
>     assert.deepEqual(calls, [], "an archived spec must not reach git");
>   });
> 
>   it("refuses an archive receipt that names a destination outside the archive root", async () => {
>     const { result, calls, refreshes } = await pipelineFixture({
>       receipt: { proposalHash: "a".repeat(64), archive: { spec: "demo", destination: ".specs/elsewhere" } },
>     });
>     assert.equal(result.envelope.ok, false);
>     assert.equal(result.envelope.error.causeCode, "ARCHIVE_DESTINATION_INVALID");
>     assert.deepEqual(calls, []);
>     assert.deepEqual(refreshes, ["refresh"]);
>   });
> });
> 

> tests/unit/service/hosted-migration-read.test.mjs
> import assert from "node:assert/strict";
> import { mkdtemp, rm } from "node:fs/promises";
> import { tmpdir } from "node:os";
> import path from "node:path";
> import { test } from "node:test";
> import { MountManager, parseProjectsConfig } from "../../../src/service/mounts.js";
> import { createVersionedReads } from "../../../src/service/versioned.js";
> import { decodeHostedSnapshot, repositoryBindingId } from "../../../src/service/migration-snapshot.js";
> import { commitToSpecBranch, initBare, seedSpecBranch } from "../../service/lib/spec-repo.mjs";
> 
> const project = "owner/demo";
> const spec = "legacy-example";
> const auth = { mode: "registry" };
> 
> test("hosted read snapshot binds project, selected branch and remote tip", async (t) => {
>   const base = await mkdtemp(path.join(tmpdir(), "hosted-snapshot-"));
>   t.after(() => rm(base, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 }));
>   const bare = await initBare(path.join(base, "specs.git"));
>   const files = { "README.md": "# Legacy\n", "USER_STORIES.md": "# Stories\r\n## US-1: old\r\n", [`${spec}.feature`]: "Feature: Old\n" };
>   await seedSpecBranch(bare, { project, spec, files });
>   await seedSpecBranch(bare, { project, spec, branch: `spec-${spec}--work`, extra: { branch: `spec-${spec}` }, files: { ...files, "USER_STORIES.md": "# Stories\n## US-1: topic\n" } });
>   const store = { getBinding: (id) => id === project ? { project, repoUrl: bare, branch: "main", status: "active" } : null, getCredential: () => null };
>   const mounts = new MountManager({ config: parseProjectsConfig({ projects: [{ id: project }], auth }), cloneDir: path.join(base, "clones"), store });
>   const documents = createVersionedReads({ mounts, store });
>   const read = (args) => documents({ args, project, requestId: "read-1" }).then(({ envelope }) => envelope);
> 
>   const topicList = await read({ action: "list", spec, topic: "work", includeSnapshot: true });
>   assert.equal(topicList.ok, true, JSON.stringify(topicList.error));
>   assert.ok(topicList.data.docs.includes("USER_STORIES.md"));
>   const token = topicList.data.snapshot;
>   const repository = repositoryBindingId(bare);
>   const decoded = decodeHostedSnapshot(token, { project, spec, topic: "work", repository });
>   assert.ok(decoded);
>   assert.equal(decodeHostedSnapshot(token, { project, spec, topic: null, repository }), null);
>   assert.equal(decodeHostedSnapshot(token, { project: "owner/other", spec, topic: "work", repository }), null);
>   assert.equal(decodeHostedSnapshot(token, { project, spec, topic: "work", repository: repositoryBindingId("another-repository") }), null);
>   const topicRead = await read({ action: "read", spec, doc: "USER_STORIES.md", topic: "work", snapshot: token, readForEdit: true });
>   assert.equal(topicRead.ok, true, JSON.stringify(topicRead.error));
>   assert.match(topicRead.data.content, /topic/u);
>   const ordinary = await read({ action: "read", spec, doc: "USER_STORIES.md", readForEdit: true });
>   assert.equal(ordinary.ok, true, JSON.stringify(ordinary.error));
>   assert.match(ordinary.data.content, /old/u);
>   await commitToSpecBranch(bare, { spec, branch: `spec-${spec}--work`, files: { "README.md": "# Changed remotely\n" } });
>   const stale = await read({ action: "read", spec, doc: "USER_STORIES.md", topic: "work", snapshot: token });
>   assert.equal(stale.ok, false);
>   assert.equal(stale.error.code, "CONFLICT");
>   const invalid = await read({ action: "read", spec, doc: "USER_STORIES.md", topic: "work", version: "1.0.0" });
>   assert.equal(invalid.error.code, "INVALID_REQUEST");
> });
> 

> tests/unit/service/mounts.test.mjs
> import assert from "node:assert/strict";
> import { mkdir, mkdtemp, rm, stat, writeFile } from "node:fs/promises";
> import { tmpdir } from "node:os";
> import path from "node:path";
> import { describe, it, after } from "node:test";
> import { MountManager, durableAudit, parseProjectsConfig, validateProjectId } from "../../../src/service/mounts.js";
> import { ConfigError } from "../../../src/service/mounts.js";
> 
> const tempDirs = [];
> after(async () => {
>   await Promise.all(tempDirs.map((dir) => rm(dir, { recursive: true, force: true })));
> });
> 
> async function tempDir() {
>   const dir = await mkdtemp(path.join(tmpdir(), "spec-mounts-"));
>   tempDirs.push(dir);
>   return dir;
> }
> 
> const AUTH = {
>   mode: "registry",
> };
> 
> function config(projects = ["stgmt/omp-spec-kit"]) {
>   return parseProjectsConfig({ projects: projects.map((id) => ({ id })), auth: AUTH });
> }
> 
> function storeWith(project, overrides = {}) {
>   const row = {
>     project,
>     repoUrl: "file:///tmp/specs.git",
>     branch: "main",
>     status: "active",
>     migratedFrom: null,
>     migratedFromBranch: null,
>     ...overrides,
>   };
>   return {
>     getBinding: (id) => (id === project ? row : null),
>     getCredential: () => null,
>     row,
>   };
> }
> 
> describe("projects config parsing", () => {
>   it("accepts a config without a default repository", () => {
>     const parsed = config(["stgmt/omp-spec-kit", "acme/billing"]);
>     assert.deepEqual(parsed.projects, ["stgmt/omp-spec-kit", "acme/billing"]);
>     assert.equal("specsRepo" in parsed, false);
>     assert.equal("branch" in parsed, false);
>   });
> 
>   it("refuses the retired specsRepo/branch with MIGRATION_REQUIRED", () => {
>     assert.throws(
>       () => parseProjectsConfig({ specsRepo: "file:///tmp/specs.git", projects: [{ id: "a/b" }], auth: AUTH }),
>       (error) => error.code === "MIGRATION_REQUIRED",
>     );
>     assert.throws(
>       () => parseProjectsConfig({ branch: "main", projects: [{ id: "a/b" }], auth: AUTH }),
>       (error) => error.code === "MIGRATION_REQUIRED",
>     );
>   });
> 
>   it("rejects retired tenants and idpPolicy keys", () => {
>     assert.throws(
>       () => parseProjectsConfig({ projects: [{ id: "a/b" }], auth: AUTH, tenants: [{ tenant: "t", projects: ["a/b"], hubGroups: ["g"] }] }),
>       (error) => error instanceof ConfigError && /tenants are retired/u.test(error.message),
>     );
>     assert.throws(
>       () => parseProjectsConfig({ projects: [{ id: "a/b" }], auth: AUTH, idpPolicy: { allowedHosts: ["x"] } }),
>       (error) => error instanceof ConfigError && /idpPolicy is retired/u.test(error.message),
>     );
>   });
> 
>   it("rejects empty projects and duplicate ids", () => {
>     assert.throws(() => parseProjectsConfig({ projects: [], auth: AUTH }), ConfigError);
>     assert.throws(() => parseProjectsConfig({ projects: [{ id: "a/b" }, { id: "a/b" }], auth: AUTH }), ConfigError);
>   });
> 
>   it("rejects unsafe project ids", () => {
>     for (const bad of ["../etc", "a/../b", "/abs", "trailing/", "a//b", "a/b/c", ".hidden/x", "a/", 42]) {
>       assert.throws(() => validateProjectId(bad), ConfigError, `expected rejection: ${bad}`);
>     }
>     assert.equal(validateProjectId("stgmt/omp-spec-kit"), "stgmt/omp-spec-kit");
>   });
> });
> 
> describe("mount manager", () => {
>   it("derives the materialized project root inside the repo workspace", async () => {
>     const dir = await tempDir();
>     const project = "stgmt/omp-spec-kit";
>     const store = storeWith(project);
>     const mounts = new MountManager({ config: config(), cloneDir: dir, store });
>     const mount = mounts.for(project);
>     assert.equal(path.dirname(mounts.cacheRootFor(project, mount)), path.join(mount.cwd, "projects"));
>     assert.notEqual(mounts.cacheRootFor("a__/b", mount), mounts.cacheRootFor("a/__b", mount));
>     await assert.rejects(() => mounts.resolveProjectRoot("../outside"), ConfigError);
>   });
> 
>   it("refuses an unbound project with REPO_BINDING_REQUIRED", async () => {
>     const dir = await tempDir();
>     const mounts = new MountManager({ config: config(), cloneDir: dir, store: { getBinding: () => null } });
>     assert.throws(() => mounts.for("stgmt/omp-spec-kit"), (error) => error.code === "REPO_BINDING_REQUIRED");
>     assert.equal(mounts.forSource("stgmt/omp-spec-kit"), null);
>   });
> 
>   it("resolves a migrating project read through its previous repository", async () => {
>     const dir = await tempDir();
>     const project = "stgmt/omp-spec-kit";
>     const store = storeWith(project, { status: "migrating", migratedFrom: "file:///old.git", migratedFromBranch: "main" });
>     const mounts = new MountManager({ config: config(), cloneDir: dir, store });
>     assert.equal(mounts.readableRepo(project).repoUrl, "file:///old.git");
>     await assert.rejects(() => mounts.repoFor(project), (error) => error.code === "REPO_BINDING_REQUIRED");
>   });
> 
>   it("keys a mirror by repository and credential, not by URL alone", async () => {
>     const dir = await tempDir();
>     const project = "stgmt/omp-spec-kit";
>     const other = "acme/other";
>     const mounts = new MountManager({
>       config: config([project, other]),
>       cloneDir: dir,
>       store: { getBinding: () => null, getCredential: () => null },
>       gitFactory: ({ gitAuth }) => ({ gitAuth }),
>     });
>     mounts.authFor = (id) => ({ token: id === project ? "token-a" : "token-b" });
>     const first = mounts.repoDescriptor("https://github.com/stgmt/repo.git", project);
>     const second = mounts.repoDescriptor("https://github.com/stgmt/repo.git", other);
>     assert.notEqual(first.key, second.key);
>     assert.equal(first.git.gitAuth.token, "token-a");
>     assert.equal(second.git.gitAuth.token, "token-b");
>   });
> 
>   it("fails closed when a strict fetch cannot reach the remote", async () => {
>     const dir = await tempDir();
>     const project = "stgmt/omp-spec-kit";
>     const store = storeWith(project, { repoUrl: "file:///definitely-missing/specs.git" });
>     const mounts = new MountManager({ config: config(), cloneDir: path.join(dir, "clone"), store, logger: () => {} });
>     const mount = await mounts.repoFor(project);
>     await mkdir(mount.mirrorDir, { recursive: true });
>     await writeFile(path.join(mount.mirrorDir, "HEAD"), "ref: refs/heads/main\n");
>     await mounts.ensureRepo(project, { fetch: true });
>     await assert.rejects(() => mounts.ensureRepo(project, { fetch: true, strict: true }));
>   });
> 
>   it("requireConfigured refuses unknown projects with PROJECT_NOT_CONFIGURED", async () => {    const dir = await tempDir();
>     const mounts = new MountManager({ config: config(), cloneDir: dir });
>     assert.throws(() => mounts.requireConfigured("acme/billing"), /PROJECT_NOT_CONFIGURED|not configured/u);
>   });
> 
>   it("caches one createSpecService instance per project", async () => {
>     const dir = await tempDir();
>     const project = "stgmt/omp-spec-kit";
>     const mounts = new MountManager({ config: config(), cloneDir: dir, store: storeWith(project) });
>     const first = mounts.serviceFor(project);
>     const second = mounts.serviceFor(project);
>     assert.equal(first, second);
>   });
> 
>   it("forSource follows an in-flight binding instead of a default repository", async () => {
>     const dir = await tempDir();
>     const project = "acme/gamma";
>     const store = storeWith(project, { status: "error", repoUrl: "git://git/acme.git" });
>     const mounts = new MountManager({ config: config([project]), cloneDir: dir, store, extraProjects: () => [project] });
>     assert.throws(() => mounts.for(project), (error) => error.code === "REPO_BINDING_REQUIRED");
>     assert.equal(mounts.forSource(project), null);
>     store.row.migratedFrom = "git://git/old.git";
>     assert.equal(mounts.forSource(project).repoUrl, "git://git/old.git");
>     store.row.status = "active";
>     assert.equal(mounts.forSource(project).repoUrl, "git://git/acme.git");
>     assert.equal(mounts.for(project).repoUrl, "git://git/acme.git");
>   });
> 
>   it("boot reports an unbound project without failing the other projects", async () => {
>     const dir = await tempDir();
>     const project = "stgmt/omp-spec-kit";
>     const mounts = new MountManager({
>       config: config([project, "acme/billing"]),
>       cloneDir: path.join(dir, "clone"),
>       store: { getBinding: (id) => (id === project ? storeWith(project).row : null), getCredential: () => null },
>       identity: { name: "spec-bot", email: "bot@example.invalid" },
>     });
>     mounts.serviceFor = () => ({ ensure: async () => ({ status: "ready" }) });
>     mounts.projectRoot = async (id) => {
>       if (id === project) return path.join(dir, "root");
>       const error = new Error("unbound");
>       error.code = "REPO_BINDING_REQUIRED";
>       throw error;
>     };
>     const report = await mounts.boot();
>     assert.equal(report[project].graphStatus, "ready");
>     assert.deepEqual(report["acme/billing"], { error: "REPO_BINDING_REQUIRED" });
>   });
> 
>   it("accepts per-project bindings and rejects duplicates", () => {
>     const parsed = parseProjectsConfig({
>       projects: [{ id: "stgmt/omp-spec-kit" }],
>       bindings: [{ project: "stgmt/omp-spec-kit", repoUrl: "file:///tmp/specs.git", tokenEnv: "SPEC_TOKEN" }],
>       auth: AUTH,
>     });
>     assert.deepEqual(parsed.bindings, [{ project: "stgmt/omp-spec-kit", repoUrl: "file:///tmp/specs.git", tokenEnv: "SPEC_TOKEN", username: null }]);
>     assert.throws(() => parseProjectsConfig({
>       projects: [{ id: "stgmt/omp-spec-kit" }],
>       bindings: [{ project: "stgmt/omp-spec-kit", repoUrl: "a" }, { project: "stgmt/omp-spec-kit", repoUrl: "b" }],
>       auth: AUTH,
>     }), /duplicate binding/u);
>     assert.throws(() => parseProjectsConfig({
>       projects: [{ id: "stgmt/omp-spec-kit" }],
>       bindings: [{ project: "acme/other", repoUrl: "a" }],
>       auth: AUTH,
>     }), /unconfigured project/u);
>   });
> });
> 
> describe("materialised corpus cache", () => {
>   async function corpusManager() {
>     const dir = await tempDir();
>     const mounts = new MountManager({
>       config: config(["acme/widgets"]),
>       cloneDir: path.join(dir, "specs"),
>       store: storeWith("acme/widgets"),
>       identity: { name: "bot", email: "bot@example.invalid" },
>     });
>     const mount = {
>       cwd: path.join(dir, "clones", "key"),
>       repoUrl: "file:///tmp/specs.git",
>       branch: "main",
>       mirrorDir: path.join(dir, "clones", "key", "mirror.git"),
>       git: { revParse: async () => null },
>     };
>     await mkdir(mount.mirrorDir, { recursive: true });
>     mounts.readableRepo = () => mount;
>     mounts.ensureReadableRepo = async () => mount;
>     mounts.discoverProject = async () => ({ mount, bindings: [], invalid: [] });
>     return { mounts, mount };
>   }
> 
>   it("re-materialises a root that disappeared instead of trusting the cache", async () => {
>     const { mounts } = await corpusManager();
>     const root = await mounts.projectRoot("acme/widgets");
>     assert.equal((await stat(path.join(root, ".specs"))).isDirectory(), true, "the corpus is materialised");
>     await rm(root, { recursive: true, force: true });
>     assert.equal(await stat(path.join(root, ".specs")).catch(() => null), null, "the root is gone");
> 
>     const again = await mounts.projectRoot("acme/widgets");
>     assert.equal(again, root, "the same root path is reused");
>     assert.equal((await stat(path.join(root, ".specs"))).isDirectory(), true, "the corpus is rebuilt, not assumed from the cache");
>   });
> 
>   it("forgetting a project drops its cached signature", async () => {
>     const { mounts } = await corpusManager();
>     await mounts.projectRoot("acme/widgets");
>     assert.equal(typeof mounts.projectSignature("acme/widgets"), "string");
>     mounts.forgetProject("acme/widgets");
>     assert.equal(mounts.projectSignature("acme/widgets"), null, "a later registration must not reuse the old root");
>   });
> 
>   it("rebuilds a missing corpus on the read path and stays cheap when it exists", async () => {
>     const { mounts } = await corpusManager();
>     let materialised = 0;
>     const realProjectRoot = mounts.projectRoot.bind(mounts);
>     mounts.projectRoot = async (projectId) => {
>       materialised += 1;
>       return realProjectRoot(projectId);
>     };
> 
>     await mounts.ensureProjectCorpus("acme/widgets");
>     assert.equal(materialised, 1, "a missing corpus is materialised before the read");
>     await mounts.ensureProjectCorpus("acme/widgets");
>     assert.equal(materialised, 1, "an existing corpus costs one stat, not a rebuild");
>   });
> 
>   it("does not turn a failed repair into a different read failure", async () => {
>     const { mounts } = await corpusManager();
>     const logged = [];
>     mounts.logger = (line) => logged.push(line);
>     mounts.projectRoot = async () => {
>       const error = new Error("invalid spec binding in stgmt/alpha: spec-spec-kernel: repo does not match the binding");
>       error.code = "SPEC_BINDING_INVALID";
>       throw error;
>     };
>     assert.equal(await mounts.ensureProjectCorpus("acme/widgets"), "acme/widgets", "the read proceeds and reports its own problem");
>     assert.equal(logged.length, 1);
>     assert.match(logged[0], /corpus repair skipped for acme\/widgets/u);
>   });
> });
> 
> describe("durable admission log wiring", () => {
>   it("hands each refusal to the store's access log", () => {
>     const rows = [];
>     const audit = durableAudit({ logAccess: (entry) => rows.push(entry) });
>     audit({ result: "admission-refused:SPEC_NOT_READY:L0:NO_REQUIREMENTS" });
>     assert.equal(rows.length, 1);
>     assert.match(rows[0].result, /^admission-refused:SPEC_NOT_READY/u);
>   });
> 
>   it("survives a store without the log and a log that throws", () => {
>     assert.doesNotThrow(() => durableAudit(undefined)({ result: "admission-refused:X" }));
>     assert.doesNotThrow(() => durableAudit({})({ result: "admission-refused:X" }));
>     assert.doesNotThrow(() =>
>       durableAudit({
>         logAccess: () => {
>           throw new Error("disk full");
>         },
>       })({ result: "admission-refused:X" }),
>     );
>   });
> });
> 

> tests/unit/service/project-root-attachment.test.mjs
> import assert from "node:assert/strict";
> import { execFile } from "node:child_process";
> import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
> import { tmpdir } from "node:os";
> import path from "node:path";
> import { promisify } from "node:util";
> import { after, describe, it } from "node:test";
> import { MountManager, parseProjectsConfig } from "../../../src/service/mounts.js";
> import { seedSpecBranch } from "../../service/lib/spec-repo.mjs";
> 
> const execFileAsync = promisify(execFile);
> const AUTH = {
>   mode: "registry",
> };
> const tempDirs = [];
> after(async () => {
>   await Promise.all(tempDirs.map((dir) => rm(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 })));
> });
> 
> describe("materialised corpus", () => {
>   it("preserves binary attachment bytes", async () => {
>     const base = await mkdtemp(path.join(tmpdir(), "spec-materialise-"));
>     tempDirs.push(base);
>     const bare = path.join(base, "specs.git");
>     await execFileAsync("git", ["init", "--bare", "--initial-branch=main", bare]);
>     const source = path.join(base, "source");
>     await mkdir(source, { recursive: true });
>     const binary = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0xff, 0x01]);
>     await writeFile(path.join(source, "blob.bin"), binary);
>     await seedSpecBranch(bare, { project: "stgmt/demo", spec: "demo-spec", sourceDir: source });
>     const config = parseProjectsConfig({ projects: [{ id: "stgmt/demo" }], auth: AUTH });
>     const store = {
>       getBinding: (project) => (project === "stgmt/demo" ? { project, repoUrl: bare, branch: "main", status: "active" } : null),
>       getCredential: () => null,
>     };
>     const mounts = new MountManager({ config, cloneDir: path.join(base, "clone"), store, logger: () => {} });
>     const root = await mounts.projectRoot("stgmt/demo");
>     assert.deepEqual(await readFile(path.join(root, ".specs", "demo-spec", "blob.bin")), binary);
>   });
> });
> 

> tests/unit/service/registry-access.test.mjs
> import assert from "node:assert/strict";
> import { createHash } from "node:crypto";
> import { mkdtemp, rm } from "node:fs/promises";
> import { tmpdir } from "node:os";
> import path from "node:path";
> import { DatabaseSync } from "node:sqlite";
> import { afterEach, describe, it } from "node:test";
> import { createStore, JsonlStore } from "../../../src/service/ledger.js";
> import { createRegistryAccess, AccessConfigError } from "../../../src/service/access.js";
> import { AuthError, parseAuthConfig } from "../../../src/service/auth.js";
> import { createServiceApp } from "../../../src/service/http.js";
> 
> const PROJECTS = ["stgmt/omp-spec-kit", "acme/demo"];
> const TOKEN = "bootstrap-token-1234567890";
> const request = (token) => ({ headers: token ? { authorization: `Bearer ${token}` } : {} });
> const cleanups = [];
> afterEach(async () => {
>   while (cleanups.length) await cleanups.pop()();
> });
> 
> async function freshStore(prefix = "omp-registry-access-") {
>   const dir = await mkdtemp(path.join(tmpdir(), prefix));
>   const store = await createStore({ file: path.join(dir, "registry.db") });
>   cleanups.push(async () => { store.close?.(); await rm(dir, { recursive: true, force: true }); });
>   return store;
> }
> 
> function bootstrapEnv(env = {}) {
>   return {
>     SPEC_REGISTRY_BOOTSTRAP_TOKEN: TOKEN,
>     SPEC_REGISTRY_BOOTSTRAP_LOGIN: "operator",
>     SPEC_REGISTRY_BOOTSTRAP_PROJECTS: "stgmt/omp-spec-kit",
>     ...env,
>   };
> }
> 
> async function fixture({ env = {}, store: provided = null } = {}) {
>   const store = provided ?? await freshStore();
>   const access = createRegistryAccess({ store, projects: PROJECTS, env: bootstrapEnv(env) });
>   return { store, access };
> }
> 
> describe("registry-issued access", () => {
>   it("parses a registry auth mode without YouTrack fields", () => {
>     assert.deepEqual(parseAuthConfig({ mode: "registry" }), { mode: "registry" });
>     assert.throws(() => parseAuthConfig({ mode: "registry", youtrack: {} }), /does not accept YouTrack fields/u);
>     assert.throws(() => parseAuthConfig({ mode: "registry", appBridge: { token: "x" } }), /does not accept YouTrack fields/u);
>     assert.throws(() => parseAuthConfig({ mode: "registry", roleGroups: { reader: ["r"] } }), /does not accept YouTrack fields/u);
>     assert.throws(() => parseAuthConfig({}), /auth.mode must be "registry"/u);
>     assert.throws(() => parseAuthConfig({ mode: "none" }), /auth.mode must be/u);
>   });
> 
>   it("authenticates the bootstrap principal locally and reports its scope", async () => {
>     const { access } = await fixture();
>     const ctx = access.authenticate(request(TOKEN));
>     assert.equal(ctx.identity.login, "operator");
>     assert.equal(ctx.role, "owner");
>     assert.deepEqual(ctx.scopes, ["stgmt/omp-spec-kit"]);
>     assert.equal(ctx.defaultScope, "stgmt/omp-spec-kit");
>     const narrow = await fixture({ env: { SPEC_REGISTRY_BOOTSTRAP_PROJECTS: "acme/demo,stgmt/omp-spec-kit" } });
>     assert.deepEqual(narrow.access.authenticate(request(TOKEN)).scopes, ["acme/demo", "stgmt/omp-spec-kit"]);
>     const defaults = createRegistryAccess({ store: await freshStore(), projects: PROJECTS, env: { SPEC_REGISTRY_BOOTSTRAP_TOKEN: TOKEN } });
>     const defaultCtx = defaults.authenticate(request(TOKEN));
>     assert.equal(defaultCtx.identity.login, "owner");
>     assert.equal(defaultCtx.role, "owner");
>     assert.deepEqual(defaultCtx.scopes, PROJECTS);
>   });
> 
>   it("refuses missing, unknown, expired and revoked tokens", async () => {
>     const { access, store } = await fixture();
>     for (const token of [null, "not-a-token"]) {
>       assert.throws(() => access.authenticate(request(token)), (error) => error instanceof AuthError && error.status === 401);
>     }
>     access.createPrincipal({ login: "alice", role: "writer", projects: ["acme/demo"] });
>     const issued = access.issueToken({ login: "alice" });
>     assert.equal(access.authenticate(request(issued.token)).role, "writer");
>     assert.equal(access.authenticate(request(issued.token)).tokenId, issued.id);
>     const tokenHash = createHash("sha256").update(issued.token).digest("hex");
>     const record = store.getAccessTokenByHash(tokenHash);
>     assert.equal(record.id, issued.id);
>     store.putAccessToken({ ...record, expiresAt: new Date(Date.now() - 1_000).toISOString() });
>     assert.throws(() => access.authenticate(request(issued.token)), (error) => error instanceof AuthError && error.status === 401);
>     store.putAccessToken({ ...record, expiresAt: null });
>     assert.equal(access.authenticate(request(issued.token)).role, "writer");
>     access.revokeToken(issued.id);
>     assert.throws(() => access.authenticate(request(issued.token)), (error) => error instanceof AuthError && error.status === 401);
>   });
> 
>   it("binds tokens to principals so grant changes apply and revoking a principal revokes its tokens", async () => {
>     const { access, store } = await fixture();
>     const principal = access.createPrincipal({ login: "alice", role: "reader", projects: ["acme/demo"] });
>     assert.deepEqual(principal.projects, ["acme/demo"]);
>     const first = access.issueToken({ login: "alice" });
>     const second = access.issueToken({ login: "alice", ttlMinutes: 5 });
>     assert.equal(access.authenticate(request(first.token)).role, "reader");
>     access.createPrincipal({ login: "alice", role: "writer", projects: ["stgmt/omp-spec-kit"] });
>     const updated = access.authenticate(request(first.token));
>     assert.equal(updated.role, "writer");
>     assert.deepEqual(updated.scopes, ["stgmt/omp-spec-kit"]);
>     assert.equal(access.listTokens().find((token) => token.id === first.id).role, "writer");
>     const revoked = access.revokePrincipal("alice");
>     assert.equal(revoked.revoked, true);
>     assert.equal(revoked.tokensRevoked, 2);
>     for (const token of [first.token, second.token]) {
>       assert.throws(() => access.authenticate(request(token)), (error) => error instanceof AuthError && error.status === 401);
>     }
>     assert.equal(store.getAccessPrincipal("alice").revokedAt !== null, true);
>     assert.throws(() => access.issueToken({ login: "alice" }), (error) => error instanceof AuthError && error.status === 400);
>   });
> 
>   it("validates principal grants, logins, TTL boundaries and token issuance", async () => {
>     const { access } = await fixture();
>     assert.throws(() => access.issueToken({ login: "missing" }), (error) => error instanceof AuthError && error.status === 400);
>     assert.throws(() => access.createPrincipal({ login: "", role: "reader", projects: ["acme/demo"] }), (error) => error instanceof AuthError && error.status === 400);
>     assert.throws(() => access.createPrincipal({ login: "x".repeat(257), role: "reader", projects: ["acme/demo"] }), (error) => error instanceof AuthError && error.status === 400);
>     assert.throws(() => access.createPrincipal({ login: "x", role: "admin", projects: ["acme/demo"] }), (error) => error instanceof AuthError && error.status === 400);
>     assert.throws(() => access.createPrincipal({ login: "x", role: "writer", projects: ["unknown/project"] }), (error) => error instanceof AuthError && error.status === 400);
>     assert.throws(() => access.createPrincipal({ login: "x", role: "writer", projects: [] }), (error) => error instanceof AuthError && error.status === 400);
>     access.createPrincipal({ login: "x".repeat(256), role: "reader", projects: ["acme/demo"] });
>     for (const ttlMinutes of [0, -1, 1.5, 525601, "5", true]) {
>       assert.throws(() => access.issueToken({ login: "x".repeat(256), ttlMinutes }), (error) => error instanceof AuthError && error.status === 400);
>     }
>     const max = access.issueToken({ login: "x".repeat(256), ttlMinutes: 525600 });
>     assert.equal(max.login.length, 256);
>     assert.equal(max.expiresAt !== null, true);
>     const oneMinute = access.issueToken({ login: "x".repeat(256), ttlMinutes: 1 });
>     assert.equal(access.authenticate(request(oneMinute.token)).role, "reader");
>   });
> 
>   it("rotates a token by issuing a replacement and revoking the previous one", async () => {
>     const { access } = await fixture();
>     access.createPrincipal({ login: "bob", role: "writer", projects: ["acme/demo"] });
>     const original = access.issueToken({ login: "bob" });
>     const rotated = access.rotateToken(original.id, { ttlMinutes: 10 });
>     assert.equal(rotated.rotatedFrom, original.id);
>     assert.equal(rotated.login, "bob");
>     assert.equal(access.authenticate(request(rotated.token)).role, "writer");
>     assert.throws(() => access.authenticate(request(original.token)), (error) => error instanceof AuthError && error.status === 401);
>     assert.throws(() => access.rotateToken("missing"), (error) => error instanceof AuthError && error.status === 400);
>   });
> 
>   it("keeps normal tokens when the bootstrap environment is absent and revokes the bootstrap token", async () => {
>     const { access, store } = await fixture();
>     const issued = access.issueToken({ login: "operator" });
>     const second = createRegistryAccess({ store, projects: PROJECTS, env: {} });
>     assert.equal(second.authenticate(request(issued.token)).role, "owner");
>     assert.throws(() => second.authenticate(request(TOKEN)), (error) => error instanceof AuthError && error.status === 401);
>     const bootstrapHash = createHash("sha256").update(TOKEN).digest("hex");
>     assert.equal(store.getAccessTokenByHash(bootstrapHash).revokedAt !== null, true);
>   });
> 
>   it("does not revive a revoked bootstrap token and rotates only with a new token value", async () => {
>     const { access, store } = await fixture();
>     access.revokeToken("bootstrap");
>     assert.throws(() => createRegistryAccess({ store, projects: PROJECTS, env: bootstrapEnv() }), /no usable token/u);
>     const rotatedToken = "rotated-bootstrap-token-123456";
>     const rotated = createRegistryAccess({ store, projects: PROJECTS, env: bootstrapEnv({ SPEC_REGISTRY_BOOTSTRAP_TOKEN: rotatedToken }) });
>     assert.equal(rotated.authenticate(request(rotatedToken)).role, "owner");
>     assert.throws(() => rotated.authenticate(request(TOKEN)), (error) => error instanceof AuthError && error.status === 401);
>   });
> 
>   it("fails closed on corrupt principal rows, missing principals and a revoked or expired bootstrap principal", async () => {
>     const { access, store } = await fixture();
>     const timestamp = new Date().toISOString();
>     const seedToken = (id, login, role, projects) => {
>       store.putAccessToken({
>         id, login, role, projects, tokenHash: createHash("sha256").update(id).digest("hex"),
>         issuedAt: timestamp, expiresAt: null, revokedAt: null,
>       });
>     };
>     store.putAccessPrincipal({ login: "bad-role", role: "admin", projects: ["acme/demo"], createdAt: timestamp, updatedAt: timestamp, revokedAt: null });
>     seedToken("bad-role-token", "bad-role", "admin", ["acme/demo"]);
>     assert.throws(() => access.authenticate(request("bad-role-token")), (error) => error instanceof AuthError && error.status === 403);
>     store.putAccessPrincipal({ login: "bad-projects", role: "reader", projects: [], createdAt: timestamp, updatedAt: timestamp, revokedAt: null });
>     seedToken("bad-projects-token", "bad-projects", "reader", []);
>     assert.throws(() => access.authenticate(request("bad-projects-token")), (error) => error instanceof AuthError && error.status === 403);
>     seedToken("missing-principal-token", "ghost", "reader", ["acme/demo"]);
>     assert.throws(() => access.authenticate(request("missing-principal-token")), (error) => error instanceof AuthError && error.status === 401);
> 
>     access.revokePrincipal("operator");
>     assert.throws(() => createRegistryAccess({ store, projects: PROJECTS, env: bootstrapEnv() }), /no usable token/u);
> 
>     const expired = await fixture();
>     const record = expired.store.getAccessTokenByHash(createHash("sha256").update(TOKEN).digest("hex"));
>     expired.store.putAccessToken({ ...record, expiresAt: new Date(Date.now() - 1_000).toISOString() });
>     assert.throws(() => createRegistryAccess({ store: expired.store, projects: PROJECTS, env: bootstrapEnv() }), /no usable token/u);
>   });
> 
>   it("migrates a pre-principal SQLite store and keeps the old access_log insert path working", async () => {
>     const dir = await mkdtemp(path.join(tmpdir(), "omp-registry-legacy-"));
>     const file = path.join(dir, "registry.db");
>     const old = new DatabaseSync(file);
>     try {
>       old.exec(`
>         CREATE TABLE access_log (id INTEGER PRIMARY KEY AUTOINCREMENT, ts TEXT, login TEXT, role TEXT, tenant TEXT, project TEXT, op TEXT, spec TEXT, request_id TEXT, result TEXT);
>         CREATE TABLE access_tokens (id TEXT PRIMARY KEY, login TEXT NOT NULL, role TEXT NOT NULL, projects TEXT NOT NULL, token_hash TEXT NOT NULL UNIQUE, issued_at TEXT NOT NULL, expires_at TEXT, revoked_at TEXT, created_by TEXT);
>       `);
>       const hash = (value) => createHash("sha256").update(value).digest("hex");
>       const insert = old.prepare("INSERT INTO access_tokens (id, login, role, projects, token_hash, issued_at, expires_at, revoked_at, created_by) VALUES (?, ?, ?, ?, ?, ?, NULL, NULL, NULL)");
>       insert.run("old", "legacy", "reader", JSON.stringify(["acme/demo"]), hash("legacy-old-token"), "2025-01-01T00:00:00.000Z");
>       insert.run("new", "legacy", "writer", JSON.stringify(["acme/demo", "stgmt/omp-spec-kit"]), hash("legacy-new-token"), "2026-01-01T00:00:00.000Z");
>       old.prepare("INSERT INTO access_log (ts, login, role, tenant, project, op, result) VALUES (?, ?, ?, ?, ?, ?, ?)").run("2025-01-01T00:00:00.000Z", "legacy", "reader", "alpha", "acme/demo", "legacy-read", "ok");
>     } finally {
>       old.close();
>     }
>     const store = await createStore({ file });
>     cleanups.push(async () => { store.close?.(); await rm(dir, { recursive: true, force: true }); });
>     const principal = store.getAccessPrincipal("legacy");
>     assert.equal(principal.role, "writer");
>     assert.deepEqual(principal.projects, ["acme/demo", "stgmt/omp-spec-kit"]);
>     assert.equal(principal.revokedAt, null);
>     const access = createRegistryAccess({ store, projects: PROJECTS, env: bootstrapEnv() });
>     assert.equal(access.authenticate(request("legacy-new-token")).role, "writer");
>     assert.equal(access.authenticate(request("legacy-old-token")).role, "writer");
>     assert.deepEqual(access.authenticate(request("legacy-new-token")).scopes, ["acme/demo", "stgmt/omp-spec-kit"]);
>     store.logAccess({ login: "legacy", role: "writer", project: "acme/demo", op: "legacy-write", result: "ok:legacy" });
>     assert.equal(store.listAccess({ resultPrefix: "ok:" }).some((entry) => entry.op === "legacy-write"), true);
>   });
> 
>   it("creates the fresh principal-only schema without tenant or IdP tables", async () => {
>     const store = await freshStore();
>     const columns = store.db.prepare("PRAGMA table_info(access_log)").all().map((row) => row.name);
>     assert.equal(columns.includes("tenant"), false);
>     const principalColumns = store.db.prepare("PRAGMA table_info(access_principals)").all().map((row) => row.name);
>     assert.deepEqual(principalColumns, ["login", "role", "projects", "created_at", "updated_at", "revoked_at"]);
>     assert.deepEqual(store.db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('idp_bindings', 'idp_credentials')").all(), []);
>   });
> 
>   it("allows grants for projects that become configured after startup", async () => {
>     const store = await freshStore();
>     const projects = ["acme/demo"];
>     const access = createRegistryAccess({ store, projects: () => projects, env: bootstrapEnv({ SPEC_REGISTRY_BOOTSTRAP_PROJECTS: "acme/demo" }) });
>     assert.throws(() => access.createPrincipal({ login: "dynamic", role: "reader", projects: ["acme/new"] }), (error) => error instanceof AuthError && error.status === 400);
>     projects.push("acme/new");
>     const principal = access.createPrincipal({ login: "dynamic", role: "reader", projects: ["acme/new"] });
>     assert.deepEqual(principal.projects, ["acme/new"]);
>     const issued = access.issueToken({ login: "dynamic" });
>     assert.deepEqual(access.authenticate(request(issued.token)).scopes, ["acme/new"]);
>   });
> 
>   it("refuses to start without a usable token and rejects the JSONL fallback for auth", async () => {
>     const store = await freshStore("omp-registry-access-empty-");
>     assert.throws(() => createRegistryAccess({ store, projects: PROJECTS, env: {} }), /no usable token/u);
>     store.putAccessPrincipal({ login: "owner", role: "owner", projects: ["acme/demo"], createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), revokedAt: null });
>     store.putAccessToken({
>       id: "expired-only", login: "owner", role: "owner", projects: ["acme/demo"], tokenHash: "a".repeat(64),
>       issuedAt: new Date(Date.now() - 5_000).toISOString(), expiresAt: new Date(Date.now() - 1_000).toISOString(), revokedAt: null,
>     });
>     assert.throws(() => createRegistryAccess({ store, projects: PROJECTS, env: {} }), /no usable token/u);
>     store.putAccessToken({
>       id: "revoked-only", login: "owner", role: "owner", projects: ["acme/demo"], tokenHash: "b".repeat(64),
>       issuedAt: new Date(Date.now() - 5_000).toISOString(), expiresAt: null, revokedAt: new Date().toISOString(),
>     });
>     assert.throws(() => createRegistryAccess({ store, projects: PROJECTS, env: {} }), /no usable token/u);
>     const dir = await mkdtemp(path.join(tmpdir(), "omp-registry-access-jsonl-"));
>     cleanups.push(() => rm(dir, { recursive: true, force: true }));
>     const jsonl = await JsonlStore.open(path.join(dir, "store.json"));
>     assert.throws(() => createRegistryAccess({ store: jsonl, projects: PROJECTS, env: bootstrapEnv() }), AccessConfigError);
>   });
> 
>   it("validates bootstrap credentials before storing a principal", async () => {
>     const store = await freshStore("omp-registry-access-bootstrap-");
>     const projects = ["acme/demo"];
>     assert.throws(() => createRegistryAccess({ store, projects, env: { SPEC_REGISTRY_BOOTSTRAP_TOKEN: "a".repeat(15) } }), /at least 16 characters/u);
>     const minimum = createRegistryAccess({ store, projects, env: { SPEC_REGISTRY_BOOTSTRAP_TOKEN: "a".repeat(16) } });
>     assert.equal(minimum.authenticate(request("a".repeat(16))).role, "owner");
>     const second = await freshStore("omp-registry-access-bootstrap-");
>     assert.throws(() => createRegistryAccess({ store: second, projects, env: { SPEC_REGISTRY_BOOTSTRAP_TOKEN: TOKEN, SPEC_REGISTRY_BOOTSTRAP_ROLE: "admin" } }), /owner, writer or reader/u);
>     assert.throws(() => createRegistryAccess({ store: second, projects, env: { SPEC_REGISTRY_BOOTSTRAP_TOKEN: TOKEN, SPEC_REGISTRY_BOOTSTRAP_PROJECTS: "unknown/project" } }), /unconfigured project/u);
>   });
> 
>   it("returns 501 when access endpoints are not wired and requires owner for admin routes", async () => {
>     const app = createServiceApp({
>       mounts: {},
>       authenticate: async (req) => {
>         if (!req.headers.authorization) throw Object.assign(new Error("MISSING_TOKEN"), { status: 401 });
>         return { role: req.headers["x-role"] ?? "owner", scopes: ["demo/stack"], identity: { login: "t" } };
>       },
>       endpoints: {},
>     });
>     const server = app.listen(0, "127.0.0.1");
>     await new Promise((resolve) => server.once("listening", resolve));
>     const base = `http://127.0.0.1:${server.address().port}`;
>     try {
>       for (const [method, url] of [["POST", "/access/tokens"], ["GET", "/access/tokens"], ["DELETE", "/access/tokens/t1"], ["POST", "/access/principals"], ["GET", "/access/principals"], ["DELETE", "/access/principals/alice"], ["POST", "/access/tokens/t1/rotate"]]) {
>         const response = await fetch(`${base}${url}`, {
>           method,
>           headers: { authorization: "Bearer tok", "content-type": "application/json" },
>           ...(method === "POST" ? { body: "{}" } : {}),
>         });
>         assert.equal(response.status, 501);
>         assert.equal((await response.json()).error, "ACCESS_NOT_CONFIGURED");
>       }
>     } finally {
>       await new Promise((resolve) => server.close(resolve));
>     }
>     const readerApp = createServiceApp({
>       mounts: {},
>       authenticate: async () => ({ role: "reader", scopes: ["demo/stack"], identity: { login: "t" } }),
>       endpoints: { accessList: () => [], accessRevoke: (input) => ({ id: input.id, revoked: true }), accessPrincipalList: () => [] },
>     });
>     const readerServer = readerApp.listen(0, "127.0.0.1");
>     await new Promise((resolve) => readerServer.once("listening", resolve));
>     const readerBase = `http://127.0.0.1:${readerServer.address().port}`;
>     try {
>       for (const [method, url] of [["GET", "/access/tokens"], ["DELETE", "/access/tokens/bootstrap"], ["GET", "/access/principals"], ["DELETE", "/access/principals/alice"]]) {
>         const response = await fetch(`${readerBase}${url}`, { method, headers: { authorization: "Bearer tok" } });
>         assert.equal(response.status, 403);
>       }
>     } finally {
>       await new Promise((resolve) => readerServer.close(resolve));
>     }
>   });
> });
> 

> tests/unit/service/spec-branches.test.mjs
> import assert from "node:assert/strict";
> import { execFile } from "node:child_process";
> import { mkdtemp, rm, writeFile } from "node:fs/promises";
> import { tmpdir } from "node:os";
> import path from "node:path";
> import { promisify } from "node:util";
> import { after, describe, it } from "node:test";
> import { MountManager, parseProjectsConfig } from "../../../src/service/mounts.js";
> import { createDispatcher } from "../../../src/service/dispatch.js";
> import { scopeFromContext } from "../../../src/service/scope.js";
> import { BRANCH_CONTRACTS, createBranchOps } from "../../../src/service/ops/branch.js";
> import { createSpecBranchManager } from "../../../src/service/spec-branches.js";
> import { publishTagName } from "../../../src/service/publish.js";
> import { buildServiceStack } from "../../../src/service/index.js";
> import { seedDemo } from "../../../skills/spec-stack-setup/seed-demo.mjs";
> import { fileURLToPath } from "node:url";
> import { once } from "node:events";
> import { Client } from "@modelcontextprotocol/sdk/client/index.js";
> import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
> import { createServiceApp } from "../../../src/service/http.js";
> import { createStore } from "../../../src/service/ledger.js";
> import { commitToSpecBranch } from "../../service/lib/spec-repo.mjs";
> 
> const execFileAsync = promisify(execFile);
> const IDENTITY = { name: "spec-bot", email: "bot@example.invalid" };
> const PROJECT = "stgmt/demo";
> const OTHER = "stgmt/other";
> const AUTH = {
>   mode: "registry",
> };
> const tempDirs = [];
> after(async () => {
>   await Promise.all(tempDirs.map((dir) => rm(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 })));
> });
> 
> async function tempDir(prefix) {
>   const dir = await mkdtemp(path.join(tmpdir(), prefix));
>   tempDirs.push(dir);
>   return dir;
> }
> 
> async function git(cwd, args) {
>   return (await execFileAsync("git", args, { cwd })).stdout.trim();
> }
> 
> async function setup() {
>   const base = await tempDir("spec-branches-");
>   const bare = path.join(base, "specs.git");
>   await execFileAsync("git", ["init", "--bare", "--initial-branch=main", bare]);
>   const config = parseProjectsConfig({ projects: [{ id: PROJECT }], auth: AUTH });
>   const row = { project: PROJECT, repoUrl: bare, branch: "main", status: "active" };
>   const store = {
>     getBinding: (project) => (project === PROJECT ? row : null),
>     getCredential: () => null,
>   };
>   const mounts = new MountManager({ config, cloneDir: path.join(base, "clone"), store, identity: IDENTITY, logger: () => {} });
>   const manager = createSpecBranchManager({ mounts, identity: IDENTITY, logger: () => {}, store: { getLedger: () => [] }, dependents: async () => [] });
>   return { base, bare, mounts, manager, config };
> }
> 
> /** Two projects bound to the SAME repository: the branch namespace is shared. */
> async function setupShared() {
>   const base = await tempDir("spec-branches-shared-");
>   const bare = path.join(base, "specs.git");
>   await execFileAsync("git", ["init", "--bare", "--initial-branch=main", bare]);
>   const config = parseProjectsConfig({ projects: [{ id: PROJECT }, { id: OTHER }], auth: AUTH });
>   const row = { repoUrl: bare, branch: "main", status: "active" };
>   const store = {
>     getBinding: (project) => (project === PROJECT || project === OTHER ? { project, ...row } : null),
>     getCredential: () => null,
>   };
>   const mounts = new MountManager({ config, cloneDir: path.join(base, "clone"), store, identity: IDENTITY, logger: () => {} });
>   const manager = createSpecBranchManager({ mounts, identity: IDENTITY, logger: () => {}, store: { getLedger: () => [] }, dependents: async () => [] });
>   return { base, bare, mounts, manager };
> }
> 
> async function pushToWork(bare, { spec, topic, files, message = "work edit", includePair = true }) {
>   const dir = await tempDir("spec-work-");
>   const work = path.join(dir, "work");
>   const branch = `spec-${spec}--${topic}`;
>   await execFileAsync("git", ["clone", bare, work]);
>   await git(work, ["checkout", "-B", branch, `origin/${branch}`]);
>   await git(work, ["config", "user.email", "alice@example.invalid"]);
>   await git(work, ["config", "user.name", "alice"]);
>   const pair = includePair ? {
>     [`.specs/${spec}/${spec}-user-stories.feature`]: "Feature: Stories\n",
>     [`.specs/${spec}/${spec}-use-cases.feature`]: "Feature: Use cases\n",
>   } : {};
>   for (const [relative, content] of Object.entries({ ...pair, ...files })) {
>     await writeFile(path.join(work, relative), content);
>   }
>   await git(work, ["add", "-A"]);
>   await git(work, ["commit", "-m", message]);
>   await git(work, ["push", "-q", "origin", `HEAD:refs/heads/${branch}`]);
> }
> 
> async function markDemo(bare, manager, { project = PROJECT, spec = "demo-spec", topic = "demo" } = {}) {
>   const created = await manager.run({ args: { action: "create", spec, demo: true }, project, requestId: `mk-${topic}`, login: "alice" });
>   if (!created.ok && created.error?.code !== "SPEC_EXISTS") assert.fail(JSON.stringify(created.error ?? {}));
>   await manager.run({ args: { action: "create", spec, topic }, project, requestId: `mk-${topic}-w`, login: "alice" });
>   await pushToWork(bare, {
>     spec,
>     topic,
>     files: { [`.specs/${spec}/README.md`]: `# ${spec}\n\n**Demo:** true\n` },
>   });
>   const merged = await manager.run({ args: { action: "merge", spec, topic }, project, requestId: `mk-${topic}-m`, login: "alice" });
>   assert.equal(merged.ok, true, JSON.stringify(merged.error ?? {}));
> }
> 
> describe("spec_branch", () => {
>   it("refuses to create a work branch from a legacy canonical specification", async () => {
>     const { bare, manager } = await setup();
>     const spec = "legacy-block";
>     assert.equal((await manager.run({ args: { action: "create", spec }, project: PROJECT, requestId: "legacy-init", login: "alice" })).ok, true);
>     await commitToSpecBranch(bare, { spec, files: { "USER_STORIES.md": "# Existing stories\n" } });
>     const before = await git(bare, ["rev-parse", `refs/heads/spec-${spec}`]);
>     const result = await manager.run({ args: { action: "create", spec, topic: "edit" }, project: PROJECT, requestId: "legacy-work", login: "alice" });
>     assert.equal(result.error?.causeCode, "LEGACY_SPEC_LAYOUT", JSON.stringify(result));
>     assert.equal(await git(bare, ["rev-parse", `refs/heads/spec-${spec}`]), before);
>     await assert.rejects(git(bare, ["rev-parse", "--verify", `refs/heads/spec-${spec}--edit`]));
>   });
> 
>   it("refuses merging an uninitialized work branch without the complete pair", async () => {
>     const { bare, manager } = await setup();
>     const spec = "partial-block";
>     const topic = "edit";
>     assert.equal((await manager.run({ args: { action: "create", spec }, project: PROJECT, requestId: "partial-init", login: "alice" })).ok, true);
>     assert.equal((await manager.run({ args: { action: "create", spec, topic }, project: PROJECT, requestId: "partial-work", login: "alice" })).ok, true);
>     await pushToWork(bare, { spec, topic, includePair: false, files: { [`.specs/${spec}/README.md`]: "# Changed\n" } });
>     const refs = [`refs/heads/spec-${spec}`, `refs/heads/spec-${spec}--${topic}`];
>     const before = await git(bare, ["rev-parse", ...refs]);
>     const result = await manager.run({ args: { action: "merge", spec, topic }, project: PROJECT, requestId: "partial-merge", login: "alice" });
>     assert.equal(result.error?.code, "UNSUPPORTED_DOCUMENT", JSON.stringify(result));
>     assert.equal(await git(bare, ["rev-parse", ...refs]), before);
>   });
> 
>   it("seeds and reruns the shipped demo through HTTP MCP and Git", async (t) => {
>     const { base, bare, mounts, config } = await setup();
>     const store = await createStore({ file: path.join(base, "demo.db") });
>     t.after(() => store.close());
>     const stack = buildServiceStack({ mounts, config, identity: IDENTITY, store, env: { SPEC_REGISTRY_BOOTSTRAP_TOKEN: "demo-bootstrap-token-123456" } });
>     const identity = { role: "owner", scopes: [PROJECT], identity: { login: "alice" }, defaultScope: PROJECT };
>     const app = createServiceApp({ mounts, ...stack, authenticate: async () => identity });
>     const server = app.listen(0, "127.0.0.1");
>     await once(server, "listening");
>     t.after(() => new Promise((resolve) => server.close(resolve)));
>     const mcp = new Client({ name: "demo-seed-test", version: "1.0.0" }, { capabilities: {} });
>     await mcp.connect(new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${server.address().port}/mcp`)));
>     t.after(() => mcp.close());
>     const templateDir = fileURLToPath(new URL("../../../skills/spec-stack-setup/template", import.meta.url));
>     await seedDemo({ mcp, templateDir, project: PROJECT });
>     const branches = ["roadmap-demo", "spec-stack-skill", "roadmap-stack"];
>     const tips = () => Promise.all(branches.map((spec) => git(bare, ["rev-parse", `spec-${spec}`])));
>     const before = await tips();
>     await seedDemo({ mcp, templateDir, project: PROJECT });
>     assert.deepEqual(await tips(), before);
>     for (const spec of branches.slice(0, 2)) {
>       const prefix = `.specs/${spec}/`;
>       const files = (await git(bare, ["ls-tree", "-r", "--name-only", `spec-${spec}`, prefix])).split("\n");
>       assert.deepEqual(files.filter((file) => file.endsWith(".feature")).sort(), [
>         `${prefix}${spec}-use-cases.feature`, `${prefix}${spec}-user-stories.feature`,
>       ]);
>       const tasks = await git(bare, ["show", `spec-${spec}:${prefix}TASKS.md`]);
>       assert.match(tasks, /^## TASK-1\b/mu);
>     }
>   });
> 
>   it("refuses a topic that introduces any legacy specification file and preserves both refs", async () => {
>     const { bare, manager } = await setup();
>     const spec = "cutover-merge";
>     const topic = "legacy";
>     const run = (action, extra = {}) => manager.run({
>       args: { action, spec, ...extra }, project: PROJECT, requestId: `legacy-${action}`, login: "alice", role: "writer",
>     });
>     assert.equal((await run("create")).ok, true);
>     assert.equal((await run("create", { topic })).ok, true);
>     const canonical = `spec-${spec}`;
>     const work = `${canonical}--${topic}`;
>     const previous = await git(bare, ["rev-parse", canonical]);
>     const files = ["USER_STORIES.md", "USE_CASES.md", `${spec}.feature`].map((file) => `.specs/${spec}/${file}`);
>     await pushToWork(bare, { spec, topic, files: Object.fromEntries(files.map((file) => [file, "legacy\n"])) });
>     const pushed = await git(bare, ["rev-parse", work]);
>     const refused = await run("merge", { topic });
>     assert.equal(refused.error?.code, "UNSUPPORTED_DOCUMENT");
>     assert.deepEqual(refused.error.findings.map(({ path }) => path).sort(), files.sort());
>     assert.equal(await git(bare, ["rev-parse", canonical]), previous);
>     assert.equal(await git(bare, ["rev-parse", work]), pushed);
>   });
> 
>   it("creates an orphan canonical branch with valid metadata and a work branch", async () => {
>     const { bare, mounts, manager } = await setup();
>     const created = await manager.run({ args: { action: "create", spec: "demo-spec" }, project: PROJECT, requestId: "b1", login: "alice" });
>     assert.equal(created.ok, true, JSON.stringify(created.error ?? {}));
>     assert.equal(created.data.branch, "spec-demo-spec");
> 
>     const metadata = JSON.parse(await git(bare, ["show", "spec-demo-spec:.spec-kit.json"]));
>     assert.equal(metadata.project, PROJECT);
>     assert.equal(metadata.spec, "demo-spec");
>     assert.equal(metadata.branch, "spec-demo-spec");
>     assert.equal(await git(bare, ["rev-list", "--max-parents=0", "--count", "spec-demo-spec"]), "1", "root commit, no code history");
> 
>     const work = await manager.run({ args: { action: "create", spec: "demo-spec", topic: "rewrite" }, project: PROJECT, requestId: "b2", login: "alice" });
>     assert.equal(work.ok, true, JSON.stringify(work.error ?? {}));
>     assert.equal(work.data.branch, "spec-demo-spec--rewrite");
>     const listed = await mounts.listBranches(PROJECT);
>     assert.deepEqual(listed.branches.map((entry) => entry.branch).sort(), ["spec-demo-spec", "spec-demo-spec--rewrite"]);
>   });
> 
>   it("merges a work branch into its spec and deletes the work branch", async () => {
>     const { bare, mounts, manager } = await setup();
>     await manager.run({ args: { action: "create", spec: "demo-spec" }, project: PROJECT, requestId: "b1", login: "alice" });
>     await manager.run({ args: { action: "create", spec: "demo-spec", topic: "rewrite" }, project: PROJECT, requestId: "b2", login: "alice" });
>     await pushToWork(bare, {
>       spec: "demo-spec",
>       topic: "rewrite",
>       files: { ".specs/demo-spec/README.md": "# demo-spec\n\nStatus: DRAFT\nVersion: 1.0.0\n" },
>     });
> 
>     const merged = await manager.run({ args: { action: "merge", spec: "demo-spec", topic: "rewrite" }, project: PROJECT, requestId: "b3", login: "alice" });
>     assert.equal(merged.ok, true, JSON.stringify(merged.error ?? {}));
>     assert.match(merged.data.commit, /^[0-9a-f]{40}$/u);
>     assert.match(await git(bare, ["show", "spec-demo-spec:.specs/demo-spec/README.md"]), /Version: 1\.0\.0/u);
>     assert.match(await git(bare, ["log", "--format=%s", "-2", "spec-demo-spec"]), /merge spec-demo-spec--rewrite/u);
>     const listed = await mounts.listBranches(PROJECT);
>     assert.deepEqual(listed.branches.map((entry) => entry.branch), ["spec-demo-spec"], "merged work branch is gone");
>   });
> 
>   it("refuses a work merge that changes the protected BDD coverage section before updating either ref", async () => {
>     const { bare, manager } = await setup();
>     const spec = "demo-spec";
>     const topic = "coverage-edit";
>     await manager.run({ args: { action: "create", spec }, project: PROJECT, requestId: "cov1", login: "alice" });
>     await manager.run({ args: { action: "create", spec, topic }, project: PROJECT, requestId: "cov2", login: "alice" });
>     await pushToWork(bare, { spec, topic, files: {
>       [`.specs/${spec}/ACCEPTANCE_CRITERIA.md`]: "# Criteria\n\n## BDD coverage\n\n```json\n{}\n```\n",
>     } });
>     const refs = [`refs/heads/spec-${spec}`, `refs/heads/spec-${spec}--${topic}`];
>     const before = await git(bare, ["rev-parse", ...refs]);
>     const merge = await manager.run({
>       args: { action: "merge", spec, topic }, project: PROJECT, requestId: "cov3", login: "alice", role: "writer",
>     });
>     assert.equal(merge.error?.code, "BDD_COVERAGE_PROTECTED", JSON.stringify(merge));
>     assert.equal(await git(bare, ["rev-parse", ...refs]), before);
>   });
> 
>   for (const [label, files, expected, diagnostic] of [
>     ["an uncovered task", {
>       "FR.md": "# Requirements\n\n## FR-1: First\n\nA first requirement.\n",
>       "TASKS.md": "# Tasks\n\n## TASK-1: First\n\n**Requirements:** FR-1\n",
>     }, "BDD_COVERAGE_INCOMPLETE", null],
>     ["a duplicate task", {
>       "FR.md": "# Requirements\n\n## FR-1: First\n\nA first requirement.\n\n## FR-2: Second\n\nA second requirement.\n",
>       "TASKS.md": "# Tasks\n\n## TASK-1: First\n\n**Requirements:** FR-1\n\n## TASK-1: Second\n\n**Requirements:** FR-2\n",
>     }, "VALIDATION_FAILED", "DUPLICATE_DEFINITION"],
>     ["an unresolved story reference", {
>       "merge-check-user-stories.feature": "Feature: Stories\n  @story:US-1\n  Rule: Example\n    Actor: Author\n    Goal: Make a request\n    Benefit: Get a result\n    Covers: FR-99\n    @id:SCEN-request\n    Scenario: Request\n      Given a request\n      When it is submitted\n      Then a result is returned\n",
>       "merge-check-use-cases.feature": "Feature: Use cases\n",
>     }, "VALIDATION_FAILED", "BROKEN_REFERENCE"],
>   ]) {
>     it(`rejects ${label} without changing either Git ref`, async () => {
>       const { bare, manager } = await setup();
>       const spec = "merge-check";
>       const topic = "work";
>       const run = (args) => manager.run({ args: { spec, ...args }, project: PROJECT, requestId: label, login: "alice", role: "writer" });
>       assert.equal((await run({ action: "create" })).ok, true);
>       assert.equal((await run({ action: "create", topic })).ok, true);
>       const paths = Object.fromEntries(Object.entries(files).map(([name, content]) => [`.specs/${spec}/${name}`, content]));
>       await pushToWork(bare, { spec, topic, files: paths });
>       const refs = [`refs/heads/spec-${spec}`, `refs/heads/spec-${spec}--${topic}`];
>       const before = await git(bare, ["rev-parse", ...refs]);
>       const result = await run({ action: "merge", topic });
>       assert.equal(result.error?.code, expected, JSON.stringify(result));
>       if (diagnostic) assert.ok(result.error.findings?.some(({ code }) => code === diagnostic), JSON.stringify(result));
>       assert.equal(await git(bare, ["rev-parse", ...refs]), before);
>     });
>   }
> 
>   it("deletes only a spec explicitly marked Demo: true", async () => {
>     const { bare, manager } = await setup();
>     await manager.run({ args: { action: "create", spec: "demo-spec" }, project: PROJECT, requestId: "b1", login: "alice" });
>     await manager.run({ args: { action: "create", spec: "demo-spec", topic: "demo" }, project: PROJECT, requestId: "b2", login: "alice" });
>     await pushToWork(bare, {
>       spec: "demo-spec",
>       topic: "demo",
>       files: { ".specs/demo-spec/README.md": "# demo-spec\n\n**Demo:** true\n" },
>     });
>     const merged = await manager.run({ args: { action: "merge", spec: "demo-spec", topic: "demo" }, project: PROJECT, requestId: "b3", login: "alice" });
>     assert.equal(merged.ok, true, JSON.stringify(merged.error ?? {}));
> 
>     await manager.run({ args: { action: "create", spec: "real-spec" }, project: PROJECT, requestId: "b4", login: "alice" });
>     const refused = await manager.run({ args: { action: "deleteSpec", spec: "real-spec" }, project: PROJECT, requestId: "b5", login: "alice", role: "owner" });
>     assert.equal(refused.ok, false);
>     assert.equal(refused.error.code, "DELETE_FORBIDDEN");
> 
>     const removed = await manager.run({ args: { action: "deleteSpec", spec: "demo-spec" }, project: PROJECT, requestId: "b6", login: "alice", role: "owner" });
>     assert.equal(removed.ok, true, JSON.stringify(removed.error ?? {}));
>     assert.equal(await git(bare, ["ls-remote", "--heads", bare, "refs/heads/spec-demo-spec"]), "");
>   });
> 
>   it("refuses to mutate another project's branch in a shared repository", async () => {
>     const { bare, manager } = await setupShared();
>     await manager.run({ args: { action: "create", spec: "shared-a" }, project: PROJECT, requestId: "x1", login: "alice" });
>     await manager.run({ args: { action: "create", spec: "shared-b" }, project: OTHER, requestId: "x2", login: "alice" });
> 
>     const created = await manager.run({ args: { action: "create", spec: "shared-b", topic: "x" }, project: PROJECT, requestId: "x3", login: "alice" });
>     assert.equal(created.ok, false);
>     assert.equal(created.error.code, "SPEC_BINDING_INVALID");
> 
>     await manager.run({ args: { action: "create", spec: "shared-b", topic: "keep" }, project: OTHER, requestId: "x4", login: "alice" });
>     const deletedWork = await manager.run({ args: { action: "delete", spec: "shared-b", topic: "keep" }, project: PROJECT, requestId: "x5", login: "alice", force: true, role: "owner" });
>     assert.equal(deletedWork.ok, false);
>     assert.equal(deletedWork.error.code, "SPEC_BINDING_INVALID");
> 
>     await markDemo(bare, manager, { project: OTHER, spec: "shared-b", topic: "demo" });
>     const deletedSpec = await manager.run({ args: { action: "deleteSpec", spec: "shared-b" }, project: PROJECT, requestId: "x6", login: "alice", role: "owner" });
>     assert.equal(deletedSpec.ok, false);
>     assert.equal(deletedSpec.error.code, "SPEC_BINDING_INVALID");
>   });
> 
>   it("allows a writer to delete a metadata-marked demo spec", async () => {
>     const { bare, manager } = await setup();
>     await markDemo(bare, manager);
>     const deleted = await manager.run({ args: { action: "deleteSpec", spec: "demo-spec" }, project: PROJECT, requestId: "w1", login: "alice", role: "writer" });
>     assert.equal(deleted.ok, true, JSON.stringify(deleted.error ?? {}));
>     assert.equal(await git(bare, ["ls-remote", "--heads", bare, "refs/heads/spec-demo-spec"]), "");
>   });
> 
>   it("blocks demo deletion for unmerged work and published versions", async () => {
>     const { bare, manager } = await setup();
>     await markDemo(bare, manager);
> 
>     await manager.run({ args: { action: "create", spec: "demo-spec", topic: "pending" }, project: PROJECT, requestId: "d2", login: "alice" });
>     const workBlocked = await manager.run({ args: { action: "deleteSpec", spec: "demo-spec" }, project: PROJECT, requestId: "d3", login: "alice", role: "owner" });
>     assert.equal(workBlocked.ok, false);
>     assert.equal(workBlocked.error.code, "SPEC_HAS_WORK_BRANCHES");
> 
>     await manager.run({ args: { action: "delete", spec: "demo-spec", topic: "pending" }, project: PROJECT, requestId: "d4", login: "alice", force: true, role: "owner" });
>     await execFileAsync("git", ["--git-dir", bare, "tag", publishTagName(PROJECT, "demo-spec", "1.0.0"), "spec-demo-spec"]);
>     const tagBlocked = await manager.run({ args: { action: "deleteSpec", spec: "demo-spec" }, project: PROJECT, requestId: "d5", login: "alice", role: "owner" });
>     assert.equal(tagBlocked.ok, false);
>     assert.equal(tagBlocked.error.code, "SPEC_HAS_PUBLISHED_VERSIONS");
>   });
> 
>   it("lets an owner delete a demo despite another user's claim", async () => {
>     const { bare, mounts, manager } = await setup();
>     await markDemo(bare, manager);
>     const claimed = createSpecBranchManager({
>       mounts,
>       claims: { get: () => ({ holder: "bob", expiresAt: "2099-01-01T00:00:00.000Z" }) },
>       identity: IDENTITY,
>       logger: () => {},
>       store: { getLedger: () => [] },
>       dependents: async () => [],
>     });
>     const deleted = await claimed.run({ args: { action: "deleteSpec", spec: "demo-spec" }, project: PROJECT, requestId: "c1", login: "alice", role: "owner" });
>     assert.equal(deleted.ok, true, JSON.stringify(deleted.error ?? {}));
>   });
> 
>   it("refuses unresolved dependents unless an owner forces", async () => {
>     const { bare, mounts, manager } = await setup();
>     await markDemo(bare, manager);
>     const dependentManager = createSpecBranchManager({
>       mounts,
>       identity: IDENTITY,
>       logger: () => {},
>       store: { getLedger: () => [] },
>       dependents: async () => ["other-spec:FR-1"],
>     });
>     const blocked = await dependentManager.run({ args: { action: "deleteSpec", spec: "demo-spec" }, project: PROJECT, requestId: "p1", login: "alice", role: "writer" });
>     assert.equal(blocked.ok, false);
>     assert.equal(blocked.error.code, "SPEC_HAS_DEPENDENTS");
>     assert.deepEqual(blocked.error.references, ["other-spec:FR-1"]);
>     const forced = await dependentManager.run({ args: { action: "deleteSpec", spec: "demo-spec" }, project: PROJECT, requestId: "p2", login: "alice", role: "owner", force: true });
>     assert.equal(forced.ok, true, JSON.stringify(forced.error ?? {}));
>   });
> 
>   it("does not let a writer delete a legacy README-only demo", async () => {
>     const { bare, manager } = await setup();
>     await manager.run({ args: { action: "create", spec: "demo-spec" }, project: PROJECT, requestId: "lw1", login: "alice" });
>     await manager.run({ args: { action: "create", spec: "demo-spec", topic: "legacy" }, project: PROJECT, requestId: "lw2", login: "alice" });
>     await pushToWork(bare, {
>       spec: "demo-spec",
>       topic: "legacy",
>       files: { ".specs/demo-spec/README.md": "# demo-spec\n\n**Demo:** true\n" },
>     });
>     await manager.run({ args: { action: "merge", spec: "demo-spec", topic: "legacy" }, project: PROJECT, requestId: "lw3", login: "alice" });
>     const denied = await manager.run({ args: { action: "deleteSpec", spec: "demo-spec" }, project: PROJECT, requestId: "lw4", login: "alice", role: "writer" });
>     assert.equal(denied.ok, false);
>     assert.equal(denied.error.code, "DELETE_FORBIDDEN");
>     const owner = await manager.run({ args: { action: "deleteSpec", spec: "demo-spec" }, project: PROJECT, requestId: "lw5", login: "alice", role: "owner" });
>     assert.equal(owner.ok, true, JSON.stringify(owner.error ?? {}));
>   });
> 
>   it("refuses to delete while local worktree commits are unpushed", async () => {
>     const { bare, mounts, manager } = await setup();
>     await markDemo(bare, manager);
>     const worktree = await mounts.worktreeFor(PROJECT, "demo-spec");
>     await writeFile(path.join(worktree.cwd, ".specs", "demo-spec", "NOTES.md"), "# local note\n");
>     await git(worktree.cwd, ["add", "-A"]);
>     await git(worktree.cwd, ["-c", "user.name=alice", "-c", "user.email=alice@example.invalid", "commit", "-m", "local unpushed note"]);
>     const denied = await manager.run({ args: { action: "deleteSpec", spec: "demo-spec" }, project: PROJECT, requestId: "l2", login: "alice", role: "owner" });
>     assert.equal(denied.ok, false);
>     assert.equal(denied.error.code, "SPEC_WORKTREE_AHEAD");
>   });
> 
>   it("refuses to delete a canonical spec that is not marked Demo on the remote", async () => {
>     const { manager } = await setup();
>     await manager.run({ args: { action: "create", spec: "demo-spec" }, project: PROJECT, requestId: "m1", login: "alice" });
>     const denied = await manager.run({ args: { action: "deleteSpec", spec: "demo-spec" }, project: PROJECT, requestId: "m2", login: "alice", role: "owner" });
>     assert.equal(denied.ok, false);
>     assert.equal(denied.error.code, "DELETE_FORBIDDEN");
>   });
> 
>   it("fails closed when the published-version lookup fails", async () => {
>     const { bare, mounts, manager } = await setup();
>     await markDemo(bare, manager);
>     const original = mounts.ensureRepo.bind(mounts);
>     mounts.ensureRepo = async (project, options) => {
>       const mount = await original(project, options);
>       const git = Object.assign(Object.create(Object.getPrototypeOf(mount.git)), mount.git);
>       git.lsRemote = async () => { throw new Error("simulated ls-remote outage"); };
>       mount.git = git;
>       return mount;
>     };
>     const denied = await manager.run({ args: { action: "deleteSpec", spec: "demo-spec" }, project: PROJECT, requestId: "t1", login: "alice", role: "owner" });
>     assert.equal(denied.ok, false);
>     assert.equal(denied.error.code, "REPO_UNREACHABLE");
>     assert.equal(denied.error.retryable, true);
>     assert.equal(await git(bare, ["ls-remote", "--heads", bare, "refs/heads/spec-demo-spec"]).then((out) => out.length > 0), true);
>   });
> 
>   it("refuses demo deletion when only a ledger version remains", async () => {
>     const { bare, mounts } = await setup();
>     const ledgerManager = createSpecBranchManager({
>       mounts,
>       identity: IDENTITY,
>       logger: () => {},
>       store: { getLedger: (key) => (key === `${PROJECT}/demo-spec` ? [{ version: "1.0.0" }] : []) },
>       dependents: async () => [],
>     });
>     await markDemo(bare, ledgerManager);
>     const denied = await ledgerManager.run({ args: { action: "deleteSpec", spec: "demo-spec" }, project: PROJECT, requestId: "g1", login: "alice", role: "owner" });
>     assert.equal(denied.ok, false);
>     assert.equal(denied.error.code, "SPEC_HAS_PUBLISHED_VERSIONS");
>   });
> 
>   it("honors an active claim before merging another user's spec", async () => {
>     const { mounts, manager } = await setup();
>     await manager.run({ args: { action: "create", spec: "demo-spec" }, project: PROJECT, requestId: "b1", login: "alice" });
>     const claimed = createSpecBranchManager({
>       mounts,
>       claims: { get: (project, spec) => (project === PROJECT && spec === "demo-spec" ? { holder: "bob", expiresAt: "2099-01-01T00:00:00.000Z" } : null) },
>       identity: IDENTITY,
>     });
>     const result = await claimed.run({ args: { action: "merge", spec: "demo-spec", topic: "topic" }, project: PROJECT, requestId: "b2", login: "alice" });
>     assert.equal(result.ok, false);
>     assert.equal(result.error.code, "CLAIM_HELD");
>     assert.equal(result.error.holder, "bob");
>   });
> 
>   it("refuses an invalid spec slug with a typed error", async () => {
>     const { manager } = await setup();
>     const result = await manager.run({ args: { action: "create", spec: "Not A Slug" }, project: PROJECT, requestId: "b1", login: "alice" });
>     assert.equal(result.ok, false);
>     assert.equal(result.error.code, "INVALID_REQUEST");
>   });
> 
>   it("refuses a merge that carries code and protects the canonical branch", async () => {
>     const { bare, manager } = await setup();
>     await manager.run({ args: { action: "create", spec: "demo-spec" }, project: PROJECT, requestId: "b1", login: "alice" });
>     await manager.run({ args: { action: "create", spec: "demo-spec", topic: "code" }, project: PROJECT, requestId: "b2", login: "alice" });
>     await pushToWork(bare, { spec: "demo-spec", topic: "code", files: { "CODE.md": "# code\n" } });
> 
>     const merged = await manager.run({ args: { action: "merge", spec: "demo-spec", topic: "code" }, project: PROJECT, requestId: "b3", login: "alice" });
>     assert.equal(merged.ok, false);
>     assert.equal(merged.error.code, "PATH_FORBIDDEN");
> 
>     const deleted = await manager.run({ args: { action: "delete", spec: "demo-spec" }, project: PROJECT, requestId: "b4", login: "alice" });
>     assert.equal(deleted.ok, false);
>     assert.equal(deleted.error.code, "BRANCH_PROTECTED");
> 
>     const unmerged = await manager.run({ args: { action: "delete", spec: "demo-spec", topic: "code" }, project: PROJECT, requestId: "b5", login: "alice" });
>     assert.equal(unmerged.ok, false);
>     assert.equal(unmerged.error.code, "BRANCH_NOT_MERGED");
> 
>     const removedWork = await manager.run({ args: { action: "delete", spec: "demo-spec", topic: "code" }, project: PROJECT, requestId: "b6", login: "alice", force: true, role: "owner" });
>     assert.equal(removedWork.ok, true, JSON.stringify(removedWork.error ?? {}));
>     assert.equal(await git(bare, ["ls-remote", "--heads", bare, "refs/heads/spec-demo-spec--code"]), "");
>   });
> });
> 
> describe("spec_branch dispatch", () => {
>   it("passes the transport-level force flag to the branch manager", async () => {
>     let seen = null;
>     const dispatcher = createDispatcher({
>       mounts: { requireConfigured: () => {}, requireRepoReady: () => {} },
>       serviceOps: {
>         specBranch: createBranchOps({
>           branches: {
>             async run(payload) {
>               seen = payload;
>               return { ok: true };
>             },
>           },
>         }).specBranch,
>       },
>       serviceContracts: BRANCH_CONTRACTS,
>     });
>     const ctx = { role: "owner", scopes: [PROJECT], identity: { login: "alice" }, defaultScope: null };
>     await dispatcher.callTool({
>       tool: "spec_branch",
>       args: { schemaVersion: "spec-kernel@2", project: PROJECT, action: "delete", spec: "demo-spec", topic: "topic", force: true },
>       ctx: { ...ctx, scope: scopeFromContext(ctx) },
>     });
>     assert.equal(seen?.force, true, "force must survive the dispatcher's transport-field split");
>     assert.equal(seen?.args?.force, undefined, "force is a transport field, not a closed op argument");
>     assert.equal(seen?.role, "owner");
>   });
> });
> 

> tests/unit/service/tenants-claims.test.mjs
> import assert from "node:assert/strict";
> import { describe, it } from "node:test";
> import { createClaimStore } from "../../../src/service/claims.js";
> 
> describe("claim store", () => {
>   it("grants, renews, and releases a lease", () => {
>     const claims = createClaimStore();
>     const first = claims.claim({ project: "a/b", spec: "spec-x", holder: "alice", ttlMinutes: 30 });
>     assert.equal(first.holder, "alice");
>     assert.equal(typeof first.expiresAt, "string");
>     const renewed = claims.claim({ project: "a/b", spec: "spec-x", holder: "alice", ttlMinutes: 5 });
>     assert.equal(renewed.holder, "alice");
>     const released = claims.release({ project: "a/b", spec: "spec-x", holder: "alice" });
>     assert.equal(released.released, true);
>     assert.equal(claims.get("a/b", "spec-x"), null);
>   });
> 
>   it("refuses a second holder with CLAIM_HELD naming holder and expiry", () => {
>     const claims = createClaimStore();
>     claims.claim({ project: "a/b", spec: "spec-x", holder: "alice" });
>     assert.throws(() => claims.claim({ project: "a/b", spec: "spec-x", holder: "bob" }), (error) => {
>       assert.equal(error.code, "CLAIM_HELD");
>       assert.equal(error.holder, "alice");
>       assert.equal(typeof error.expiresAt, "string");
>       return true;
>     });
>   });
> 
>   it("expires leases without manual action and refuses foreign release", () => {
>     const claims = createClaimStore();
>     claims.claim({ project: "a/b", spec: "spec-x", holder: "alice", ttlMinutes: 1 });
>     const record = claims.get("a/b", "spec-x");
>     record.expiresAtMs = Date.now() - 1;
>     assert.equal(claims.get("a/b", "spec-x"), null);
>     claims.claim({ project: "a/b", spec: "spec-y", holder: "alice" });
>     const foreign = claims.release({ project: "a/b", spec: "spec-y", holder: "bob" });
>     assert.equal(foreign.released, false);
>     assert.equal(foreign.reason, "CLAIM_HELD");
>   });
> });
> 

## DSH session setup injection

Behavior: internal-test
Covers: hosts/dsh/omp-spec-kit-dsh/lib/session.js, plugins/omp-spec-kit/dsh/lib/session.js, tests/dsh/session.test.mjs

{"scenario":"DSH session with missing registry credentials","unit":"1","test_name":"injects SPEC_SETUP_REQUIRED into the agent when the registry token is missing","outcome":"PASS","assertions":{"setups.length":1}}
{"scenario":"DSH session with missing registry credentials","unit":"1","test_name":"injects SPEC_SETUP_REQUIRED into the agent when the registry token is missing","outcome":"PASS","assertions":{"text":"OMP_SPEC_REGISTRY_TOKEN is not configured"}}
{"scenario":"DSH session with missing registry credentials","unit":"1","test_name":"injects SPEC_SETUP_REQUIRED into the agent when the registry token is missing","outcome":"PASS","assertions":{"text":"credential store"}}
{"scenario":"DSH session with missing registry credentials","unit":"1","test_name":"injects SPEC_SETUP_REQUIRED into the agent when the registry token is missing","outcome":"PASS","assertions":{"text":"docs/registry-access.md#owner-administration-api"}}
{"scenario":"DSH session with missing registry credentials","unit":"1","test_name":"injects SPEC_SETUP_REQUIRED into the agent when the registry token is missing","outcome":"PASS","assertions":{"text":"must not ask anyone to paste a token into chat"}}
{"scenario":"DSH session with missing registry credentials","unit":"1","test_name":"injects SPEC_SETUP_REQUIRED into the agent when the registry token is missing","outcome":"PASS","assertions":{"text":"absent"}}
{"scenario":"DSH session with missing registry credentials","unit":"1","test_name":"injects SPEC_SETUP_REQUIRED into the agent when the registry token is missing","outcome":"PASS","assertions":{"setups[0].source.kind":"plugin:omp-spec-kit"}}
{"scenario":"same setup problem injected twice for one agent","unit":"1","test_name":"injects SPEC_SETUP_REQUIRED into the agent when the registry token is missing","outcome":"PASS","assertions":{"setupMessages.length":1}}
{"scenario":"DSH session with credentials but zero registered spec tools","unit":"1","test_name":"injects rotation guidance when credentials exist but no spec tools registered","outcome":"PASS","assertions":{"setups.length":1}}
{"scenario":"DSH session with credentials but zero registered spec tools","unit":"1","test_name":"injects rotation guidance when credentials exist but no spec tools registered","outcome":"PASS","assertions":{"text":"MCP tools 0/9"}}
{"scenario":"DSH session with credentials but zero registered spec tools","unit":"1","test_name":"injects rotation guidance when credentials exist but no spec tools registered","outcome":"PASS","assertions":{"text":"rotate/reissue"}}
{"scenario":"DSH session with credentials but zero registered spec tools","unit":"1","test_name":"injects rotation guidance when credentials exist but no spec tools registered","outcome":"PASS","assertions":{"text":"restart DSH"}}
{"scenario":"DSH session with credentials, tools and binding ready","unit":"1","test_name":"injects no setup message when credentials, tools and binding are ready","outcome":"PASS","assertions":{"agent.messages.length":1}}
{"scenario":"DSH session with credentials, tools and binding ready","unit":"1","test_name":"injects no setup message when credentials, tools and binding are ready","outcome":"PASS","assertions":{"setupMessages.length":0}}
{"scenario":"first DSH setup injection throws","unit":"1","test_name":"retries setup injection after a failed inject","outcome":"PASS","assertions":{"setups.length":0}}
{"scenario":"DSH setup injection succeeds on retry","unit":"1","test_name":"retries setup injection after a failed inject","outcome":"PASS","assertions":{"setups.length":1}}

Measured test source snapshot (following code change). The evidence-only base commit cannot contain the changed test file or the session.js change it measures, so the exact source of tests/dsh/session.test.mjs measured by the rows above is reproduced here; it lands in the immediately following code commit together with hosts/dsh/omp-spec-kit-dsh/lib/session.js.

> tests/dsh/session.test.mjs
> import assert from "node:assert/strict";
> import { writeFileSync } from "node:fs";
> import path from "node:path";
> import { after, describe, it } from "node:test";
> import { apply } from "../../hosts/dsh/omp-spec-kit-dsh/lib/session.js";
> import { writeBinding } from "../../hosts/dsh/omp-spec-kit-dsh/lib/binding.js";
> import { SPEC_TOOLS } from "../../hosts/dsh/omp-spec-kit-dsh/lib/tool-names.js";
> import { bindingOptions, cleanupTempDirs, gitWorkspace, tempDir, workspace, writeJson } from "./helpers.mjs";
> 
> after(cleanupTempDirs);
> 
> function legacy(root, project) {
>   writeJson(path.join(root, ".omp-spec-kit", "project.json"), {
>     schema: "omp-spec-kit/project-binding@1",
>     project,
>   });
> }
> 
> function fakeCtx({ credentialsConfigured = true, toolCount = SPEC_TOOLS.length, warnings = [] } = {}) {
>   const handlers = new Map();
>   return {
>     handlers,
>     warnings,
>     on(name, handler) {
>       handlers.set(name, handler);
>     },
>     effect(factory) {
>       const disposer = factory();
>       if (typeof disposer === "function") disposer();
>     },
>     get(name) {
>       if (name === "credentials") {
>         return { describe: async () => ({ configured: credentialsConfigured }) };
>       }
>       return undefined;
>     },
>     tools: {
>       definitions: () => SPEC_TOOLS.slice(0, toolCount).map((name) => ({ name: `mcp__omp-spec-kit__${name}` })),
>     },
>     logger: { warn(message) { warnings.push(message); }, info() {} },
>   };
> }
> 
> function fakeAgent(root, { throwOnInjectCalls = new Set() } = {}) {
>   const messages = [];
>   let injectCalls = 0;
>   return {
>     id: "session-1",
>     session: { id: "session-1", header: { cwd: root } },
>     messages,
>     inject(message) {
>       injectCalls += 1;
>       if (throwOnInjectCalls.has(injectCalls)) throw new Error("transient inject failure");
>       messages.push(message);
>     },
>   };
> }
> 
> async function flushDiagnose() {
>   for (let index = 0; index < 5; index += 1) await new Promise((resolve) => setImmediate(resolve));
> }
> 
> function setupMessages(agent) {
>   return agent.messages.filter((message) => message.content[0].text.includes("SPEC_SETUP_REQUIRED"));
> }
> 
> describe("DSH session wiring", () => {
>   it("injects the binding on agent/created and refreshes it on a workspace change", () => {
>     const base = tempDir("dsh-session-binding-");
>     const root = gitWorkspace("github.com/owner/first");
>     const options = bindingOptions(base);
>     legacy(root, "owner/first");
>     const ctx = fakeCtx();
>     apply(ctx, options);
>     assert.equal(ctx.handlers.has("agent/created"), true);
>     assert.equal(ctx.handlers.has("agent/session-start"), false);
> 
>     const agent = fakeAgent(root);
>     ctx.handlers.get("agent/created")({ agent, source: "startup" });
>     assert.equal(agent.messages.length, 1);
>     assert.match(agent.messages[0].content[0].text, /"project": "owner\/first"/u);
>     assert.equal(agent.messages[0].source.kind, "plugin:omp-spec-kit");
> 
>     ctx.handlers.get("session/event")(agent.session, { type: "working-directory/change" });
>     assert.equal(agent.messages.length, 1, "unchanged binding must not republish");
> 
>     writeBinding(root, "owner/second", options);
>     ctx.handlers.get("session/event")(agent.session, { type: "working-directory/change" });
>     assert.equal(agent.messages.length, 2);
>     assert.match(agent.messages[1].content[0].text, /"project": "owner\/second"/u);
> 
>     ctx.handlers.get("agent/disposed")({ agent });
>   });
> 
>   it("keeps a PROJECT_REQUIRED context for an unbound workspace", () => {
>     const root = workspace();
>     const ctx = fakeCtx();
>     apply(ctx);
>     const agent = fakeAgent(root);
>     ctx.handlers.get("agent/created")({ agent, source: "startup" });
>     assert.equal(agent.messages.length, 1);
>     assert.match(agent.messages[0].content[0].text, /PROJECT_REQUIRED/u);
>   });
> 
>   it("does not throw when the optional services are absent", () => {
>     const root = tempDir("dsh-session-empty-");
>     const ctx = fakeCtx();
>     ctx.tools = undefined;
>     ctx.get = () => undefined;
>     apply(ctx);
>     const agent = fakeAgent(root);
>     assert.doesNotThrow(() => ctx.handlers.get("agent/created")({ agent, source: "startup" }));
>   });
> 
>   it("injects SPEC_SETUP_REQUIRED into the agent when the registry token is missing", async () => {
>     const root = gitWorkspace("github.com/owner/first");
>     legacy(root, "owner/first");
>     const ctx = fakeCtx({ credentialsConfigured: false });
>     apply(ctx);
>     const agent = fakeAgent(root);
>     ctx.handlers.get("agent/created")({ agent, source: "startup" });
>     await flushDiagnose();
>     const setups = setupMessages(agent);
>     assert.equal(setups.length, 1);
>     const text = setups[0].content[0].text;
>     assert.match(text, /OMP_SPEC_REGISTRY_TOKEN is not configured/u);
>     assert.match(text, /credential store/u);
>     assert.match(text, /docs\/registry-access\.md#owner-administration-api/u);
>     assert.match(text, /must not ask anyone to paste a token into chat/u);
>     assert.doesNotMatch(text, /rst_/u);
>     assert.equal(setups[0].source.kind, "plugin:omp-spec-kit");
> 
>     ctx.handlers.get("agent/created")({ agent, source: "startup" });
>     await flushDiagnose();
>     assert.equal(setupMessages(agent).length, 1, "the same setup problem is injected once");
>     ctx.handlers.get("agent/disposed")({ agent });
>   });
> 
>   it("injects rotation guidance when credentials exist but no spec tools registered", async () => {
>     const root = gitWorkspace("github.com/owner/first");
>     legacy(root, "owner/first");
>     const ctx = fakeCtx({ toolCount: 0 });
>     apply(ctx);
>     const agent = fakeAgent(root);
>     ctx.handlers.get("agent/created")({ agent, source: "startup" });
>     await flushDiagnose();
>     const setups = setupMessages(agent);
>     assert.equal(setups.length, 1);
>     const text = setups[0].content[0].text;
>     assert.match(text, /MCP tools 0\/9/u);
>     assert.match(text, /rotate\/reissue/u);
>     assert.match(text, /restart DSH/u);
>     ctx.handlers.get("agent/disposed")({ agent });
>   });
> 
>   it("injects no setup message when credentials, tools and binding are ready", async () => {
>     const root = gitWorkspace("github.com/owner/first");
>     legacy(root, "owner/first");
>     const ctx = fakeCtx();
>     apply(ctx);
>     const agent = fakeAgent(root);
>     ctx.handlers.get("agent/created")({ agent, source: "startup" });
>     await flushDiagnose();
>     assert.equal(agent.messages.length, 1, "only the binding context is injected");
>     assert.equal(setupMessages(agent).length, 0);
>     ctx.handlers.get("agent/disposed")({ agent });
>   });
> 
>   it("retries setup injection after a failed inject", async () => {
>     const root = gitWorkspace("github.com/owner/first");
>     legacy(root, "owner/first");
>     const ctx = fakeCtx({ credentialsConfigured: false });
>     apply(ctx);
>     // Inject call 1 is the binding context; call 2 is the first setup
>     // injection and throws. A failed delivery must not be deduplicated.
>     const agent = fakeAgent(root, { throwOnInjectCalls: new Set([2]) });
>     assert.doesNotThrow(() => ctx.handlers.get("agent/created")({ agent, source: "startup" }));
>     await flushDiagnose();
>     assert.equal(setupMessages(agent).length, 0);
>     assert.ok(ctx.warnings.some((message) => message.includes("setup injection failed")));
> 
>     ctx.handlers.get("agent/created")({ agent, source: "startup" });
>     await flushDiagnose();
>     assert.equal(setupMessages(agent).length, 1, "the next diagnose retries the undelivered setup message");
>     ctx.handlers.get("agent/disposed")({ agent });
>   });
> });
> 

## BPMN DMN trace hardening (4.1.3)

Behavior: internal-test
Covers: src/kernel/parsers/dmn.js, src/kernel/parsers/bpmn.js, src/kernel/graph/build.js, src/kernel/graph/resolve-edges.js, src/kernel/types.js, src/kernel/query/extended.js, src/service/access.js, src/service/dispatch.js, src/service/http.js, src/service/ledger.js, src/service/mounts.js, src/service/repos.js, scripts/host-delivery.mjs, tests/kernel-bpmn-inspect.test.mjs, tests/host-delivery.test.mjs, tests/unit/service/registry-access.test.mjs, tests/project-registration.test.mjs, tests/service/project-scope.test.mjs

{"scenario":"flows derive traced DMN rows","unit":"1","test_name":"accepts flows whose conditions derive the traced DMN rows","outcome":"PASS","assertions":{"errorCount":0}}
{"scenario":"flow traced to wrong DMN row","unit":"1","test_name":"reports a flow traced to the wrong DMN row","outcome":"PASS","assertions":{"code":"DMN_FLOW_ROW_MISMATCH"}}
{"scenario":"prose condition over boolean table","unit":"1","test_name":"reports a prose condition over a boolean table as unverifiable","outcome":"PASS","assertions":{"code":"DMN_FLOW_CONDITION_UNVERIFIABLE"}}
{"scenario":"exclusive gateway flow without condition","unit":"1","test_name":"reports an exclusive gateway flow without a condition","outcome":"PASS","assertions":{"code":"BPMN_GATEWAY_CONDITIONS_MISSING"}}
{"scenario":"condition-less default flow","unit":"1","test_name":"accepts a condition-less flow that is the gateway default","outcome":"PASS","assertions":{"code":"absent"}}
{"scenario":"DMN-sourced traces and row identity","unit":"1","test_name":"projects DMN-sourced traces and row identity into graph edges","outcome":"PASS","assertions":{"edge.from":"bpmn-lab:DMN-1"}}
{"scenario":"DMN-sourced traces and row identity","unit":"1","test_name":"projects DMN-sourced traces and row identity into graph edges","outcome":"PASS","assertions":{"dmnRow":1}}
{"scenario":"DSH audit with no bundle and no credential store","unit":"1","test_name":"reports a missing bundle and a missing credential store","outcome":"PASS","assertions":{"version":"null"}}
{"scenario":"DSH audit accepts current bundle with credentials","unit":"1","test_name":"accepts a current bundle with both credentials configured and never echoes the token","outcome":"PASS","assertions":{"versionOk":true}}
{"scenario":"DSH audit reports stale bundle and missing token","unit":"1","test_name":"reports a stale bundle and a missing token credential","outcome":"PASS","assertions":{"versionOk":false}}
{"scenario":"DSH audit reports credential URL mismatch","unit":"1","test_name":"reports a credential URL mismatch without printing the token","outcome":"PASS","assertions":{"problems":"contains expected"}}
{"scenario":"createRegistryAccess with writer bootstrap role","unit":"1","test_name":"validates bootstrap credentials before storing a principal","outcome":"PASS","assertions":{"error.message":"must be owner"}}
{"scenario":"caller-registered project in auth scope","unit":"1","test_name":"does not add the project the caller registered","outcome":"PASS","assertions":{"scopes":"[\"acme/existing\"]"}}
{"scenario":"reader refused on mutating spec_repo variant","unit":"1","test_name":"refuses a reader on every mutating variant and annotates each variant honestly","outcome":"PASS","assertions":{"error.code":"FORBIDDEN_ROLE"}}

Measured test source snapshot (following code change). The evidence-only base commit cannot contain the changed test files or the code changes they measure, so the exact sources of the following measured test files are reproduced here; they land in the immediately following code commit.

> tests/kernel-bpmn-inspect.test.mjs
> import assert from "node:assert/strict";
> import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
> import { tmpdir } from "node:os";
> import path from "node:path";
> import { describe, it } from "node:test";
> import { buildKernelGraph } from "../src/kernel/graph/build.js";
> import { parseBpmnDocument } from "../src/kernel/parsers/bpmn.js";
> import { bpmnCoverage } from "../src/kernel/query/extended.js";
> import { bpmnProcessTemplate } from "../src/authoring/bpmn-template.js";
> import { operationForFacade } from "../src/authoring/proposals.js";
> import { createSpecService } from "../src/adapters/query-service.js";
> 
> const SLUG = "bpmn-lab";
> const BPMN_NS = `xmlns:bpmn="http://www.omg.org/spec/BPMN/20100524/MODEL" xmlns:omp="https://omp.dev/bpmn" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"`;
> const DI_NS = `xmlns:bpmndi="http://www.omg.org/spec/BPMN/20100524/DI" xmlns:dc="http://www.omg.org/spec/DD/20100524/DC" xmlns:di="http://www.omg.org/spec/DD/20100524/DI"`;
> 
> function bpmnXml({ gatewayTraces = true } = {}) {
>   const traces = gatewayTraces
>     ? `<bpmn:extensionElements><omp:trace ref="bpmn-lab:FR-1" kind="COVERS"/><omp:trace ref="bpmn-lab:DMN-1" kind="REFS"/></bpmn:extensionElements>`
>     : "";
>   return `<?xml version="1.0" encoding="UTF-8"?>
> <bpmn:definitions ${BPMN_NS} ${DI_NS} id="Definitions_1" targetNamespace="https://example.com/bpmn-lab">
>   <bpmn:process id="P1" isExecutable="false">
>     <bpmn:startEvent id="Start_1"><bpmn:outgoing>F1</bpmn:outgoing></bpmn:startEvent>
>     <bpmn:task id="Task_check" name="Проверить модель"><bpmn:incoming>F1</bpmn:incoming><bpmn:outgoing>F2</bpmn:outgoing></bpmn:task>
>     <bpmn:exclusiveGateway id="Gateway_1" name="Ссылки и DI разрешаются?">${traces}<bpmn:incoming>F2</bpmn:incoming><bpmn:outgoing>F3</bpmn:outgoing><bpmn:outgoing>F4</bpmn:outgoing></bpmn:exclusiveGateway>
>     <bpmn:task id="Task_store" name="Сохранить документ"><bpmn:incoming>F3</bpmn:incoming></bpmn:task>
>     <bpmn:task id="Task_diag" name="Вернуть диагностику"><bpmn:incoming>F4</bpmn:incoming></bpmn:task>
>     <bpmn:sequenceFlow id="F1" sourceRef="Start_1" targetRef="Task_check"/>
>     <bpmn:sequenceFlow id="F2" sourceRef="Task_check" targetRef="Gateway_1"/>
>     <bpmn:sequenceFlow id="F3" name="accepted" sourceRef="Gateway_1" targetRef="Task_store">
>       <bpmn:extensionElements><omp:trace ref="bpmn-lab:DMN-1#R1" kind="REFS"/></bpmn:extensionElements>
>       <bpmn:conditionExpression xsi:type="bpmn:tFormalExpression">ссылки разрешаются и DI полная</bpmn:conditionExpression>
>     </bpmn:sequenceFlow>
>     <bpmn:sequenceFlow id="F4" name="rejected" sourceRef="Gateway_1" targetRef="Task_diag">
>       <bpmn:extensionElements><omp:trace ref="bpmn-lab:DMN-1#R2" kind="REFS"/></bpmn:extensionElements>
>       <bpmn:conditionExpression xsi:type="bpmn:tFormalExpression">ссылка не разрешается</bpmn:conditionExpression>
>     </bpmn:sequenceFlow>
>   </bpmn:process>
>   <bpmndi:BPMNDiagram id="Diagram_1"><bpmndi:BPMNPlane id="Plane_1" bpmnElement="P1">
>     ${["Start_1", "Task_check", "Gateway_1", "Task_store", "Task_diag"].map((id) => `<bpmndi:BPMNShape id="${id}_di" bpmnElement="${id}"><dc:Bounds x="0" y="0" width="100" height="80"/></bpmndi:BPMNShape>`).join("")}
>     ${["F1", "F2", "F3", "F4"].map((id) => `<bpmndi:BPMNEdge id="${id}_di" bpmnElement="${id}"><di:waypoint x="0" y="0"/></bpmndi:BPMNEdge>`).join("")}
>   </bpmndi:BPMNPlane></bpmndi:BPMNDiagram>
> </bpmn:definitions>`;
> }
> 
> const DMN = `<?xml version="1.0" encoding="UTF-8"?>
> <definitions xmlns="https://www.omg.org/spec/DMN/20191111/MODEL/" id="D" targetNamespace="x">
>   <decision id="Decision_1" name="Сохранять?"><decisionTable id="T1" hitPolicy="FIRST">
>     <output id="O1" name="outcome"/>
>     <rule id="R1"><outputEntry id="R1o"><text>"accepted"</text></outputEntry></rule>
>     <rule id="R2"><outputEntry id="R2o"><text>"rejected"</text></outputEntry></rule>
>   </decisionTable></decision>
> </definitions>`;
> 
> function corpus({ bpmn = bpmnXml(), dmn = DMN } = {}) {
>   const texts = new Map([
>     [`.specs/${SLUG}/FR.md`, "# Functional requirements\n\n## FR-1: Store process\n\nBody.\n"],
>     [`.specs/${SLUG}/${SLUG}-process.bpmn`, bpmn],
>     [`.specs/${SLUG}/${SLUG}-decisions.dmn`, dmn],
>   ]);
>   return [...texts].filter(([, text]) => text !== null).map(([filePath, text]) => ({ path: filePath, bytes: Buffer.from(text, "utf8") }));
> }
> 
> const coverage = (readme, options) => {
>   const { graph } = buildKernelGraph({ files: corpus(options) });
>   const result = bpmnCoverage(graph, SLUG, readme);
>   assert.equal(result.ok, true, JSON.stringify(result.error));
>   return result.data;
> };
> 
> describe("bpmnCoverage inspect", () => {
>   it("passes a required specification with attached DMN", () => {
>     const data = coverage("# bpmn-lab\n\nProcess-Model: required\n");
>     assert.equal(data.status, "required");
>     assert.equal(data.errorCount, 0);
>     assert.deepEqual(data.findings, []);
>     assert.equal(data.document, `.specs/${SLUG}/${SLUG}-process.bpmn`);
>   });
> 
>   it("warns only when the flag line is absent and leaves errorCount at zero", () => {
>     const data = coverage("# bpmn-lab\n");
>     assert.equal(data.status, "not-required");
>     assert.equal(data.errorCount, 0);
>     assert.ok(data.findings.some((finding) => finding.code === "BPMN_COVERAGE_FLAG_MISSING" && finding.severity === "warning"));
>   });
> 
>   it("errors when a required specification has no process document", () => {
>     const data = coverage("Process-Model: required\n", { bpmn: null });
>     assert.ok(data.findings.some((finding) => finding.code === "BPMN_COVERAGE_DOCUMENT_MISSING" && finding.severity === "error"));
>     assert.equal(data.errorCount, 1);
>   });
> 
>   it("requires a reason for an exemption and honors a reasoned one", () => {
>     const bare = coverage("Process-Model: exempt:\n", { bpmn: null });
>     assert.ok(bare.findings.some((finding) => finding.code === "BPMN_COVERAGE_EXEMPTION_REASON_MISSING" && finding.severity === "error"));
>     assert.equal(bare.status, "not-required");
>     const reasoned = coverage("Process-Model: exempt: process is trivial\n", { bpmn: null });
>     assert.equal(reasoned.status, "exempt");
>     assert.equal(reasoned.exemptionReason, "process is trivial");
>     assert.equal(reasoned.errorCount, 0);
>   });
> 
>   it("rejects a malformed flag and a duplicated flag", () => {
>     const malformed = coverage("Process-Model: yes\n");
>     assert.ok(malformed.findings.some((finding) => finding.code === "BPMN_COVERAGE_FLAG_MALFORMED"));
>     const duplicated = coverage("Process-Model: required\nProcess-Model: exempt: x\n");
>     assert.ok(duplicated.findings.some((finding) => finding.code === "BPMN_COVERAGE_FLAG_DUPLICATED"));
>   });
> 
>   it("reports a partial DMN attachment on the gateway", () => {
>     const data = coverage("Process-Model: required\n", { bpmn: bpmnXml({ gatewayTraces: false }) });
>     assert.ok(data.findings.some((finding) => finding.code === "DMN_FLOW_UNBOUND" && finding.severity === "error"));
>   });
> 
>   it("reports a fully unattached conditional gateway", () => {
>     const text = bpmnXml().replaceAll("<omp:trace", "<omp:other");
>     const data = coverage("Process-Model: required\n", { bpmn: text });
>     assert.ok(data.findings.some((finding) => finding.code === "DMN_GATEWAY_UNATTACHED"));
>   });
> 
>   const DMN_BOOL = `<?xml version="1.0" encoding="UTF-8"?>
> <definitions xmlns="https://www.omg.org/spec/DMN/20191111/MODEL/" xmlns:omp="https://omp.dev/bpmn" id="D" targetNamespace="x">
>   <decision id="Decision_1" name="Доступ?">
>     <extensionElements><omp:trace ref="bpmn-lab:FR-1" kind="REFS"/></extensionElements>
>     <decisionTable id="T1" hitPolicy="FIRST">
>       <input id="i1"><inputExpression id="e1" typeRef="boolean">principal_active</inputExpression></input>
>       <input id="i2"><inputExpression id="e2" typeRef="boolean">token_valid</inputExpression></input>
>       <output id="o1" name="outcome"/>
>       <rule id="r1"><inputEntry id="r1a">false</inputEntry><inputEntry id="r1b">-</inputEntry><outputEntry id="r1o"><text>"unauthorized"</text></outputEntry></rule>
>       <rule id="r2"><inputEntry id="r2a">true</inputEntry><inputEntry id="r2b">false</inputEntry><outputEntry id="r2o"><text>"unauthorized"</text></outputEntry></rule>
>       <rule id="r3"><inputEntry id="r3a">true</inputEntry><inputEntry id="r3b">true</inputEntry><outputEntry id="r3o"><text>"admitted"</text></outputEntry></rule>
>     </decisionTable>
>   </decision>
> </definitions>`;
> 
>   const literalConditions = (text) => text
>     .replace("ссылки разрешаются и DI полная", "principal_active = false")
>     .replace("ссылка не разрешается", "principal_active = true and token_valid = false");
> 
>   it("accepts flows whose conditions derive the traced DMN rows", () => {
>     const data = coverage("Process-Model: required\n", { bpmn: literalConditions(bpmnXml()), dmn: DMN_BOOL });
>     assert.equal(data.errorCount, 0, JSON.stringify(data.findings));
>     assert.deepEqual(data.findings, []);
>   });
> 
>   it("reports a flow traced to the wrong DMN row", () => {
>     const shifted = literalConditions(bpmnXml()).replace(
>       "principal_active = false",
>       "principal_active = true and token_valid = false",
>     );
>     const data = coverage("Process-Model: required\n", { bpmn: shifted, dmn: DMN_BOOL });
>     assert.ok(data.findings.some((finding) => finding.code === "DMN_FLOW_ROW_MISMATCH" && finding.severity === "error"));
>   });
> 
>   it("reports a prose condition over a boolean table as unverifiable", () => {
>     const data = coverage("Process-Model: required\n", { dmn: DMN_BOOL });
>     assert.ok(data.findings.some((finding) => finding.code === "DMN_FLOW_CONDITION_UNVERIFIABLE" && finding.severity === "error"));
>   });
> 
>   it("reports an exclusive gateway flow without a condition", () => {
>     const text = literalConditions(bpmnXml()).replace(
>       '<bpmn:conditionExpression xsi:type="bpmn:tFormalExpression">principal_active = true and token_valid = false</bpmn:conditionExpression>',
>       "",
>     );
>     const data = coverage("Process-Model: required\n", { bpmn: text, dmn: DMN_BOOL });
>     assert.ok(data.findings.some((finding) => finding.code === "BPMN_GATEWAY_CONDITIONS_MISSING" && finding.severity === "error"));
>   });
> 
>   it("accepts a condition-less flow that is the gateway default", () => {
>     const text = literalConditions(bpmnXml())
>       .replace('<bpmn:exclusiveGateway id="Gateway_1"', '<bpmn:exclusiveGateway id="Gateway_1" default="F4"')
>       .replace(
>         '<bpmn:conditionExpression xsi:type="bpmn:tFormalExpression">principal_active = true and token_valid = false</bpmn:conditionExpression>',
>         "",
>       );
>     const data = coverage("Process-Model: required\n", { bpmn: text, dmn: DMN_BOOL });
>     assert.equal(data.findings.some((finding) => finding.code === "BPMN_GATEWAY_CONDITIONS_MISSING"), false);
>   });
> 
>   it("projects DMN-sourced traces and row identity into graph edges", () => {
>     const { graph } = buildKernelGraph({ files: corpus({ bpmn: literalConditions(bpmnXml()), dmn: DMN_BOOL }) });
>     const fromDmn = graph.edges.filter((edge) => edge.type === "BPMN_TRACE" && edge.from === `${SLUG}:DMN-1` && edge.to === `${SLUG}:FR-1`);
>     assert.equal(fromDmn.length, 1);
>     const flowRow = graph.edges.find((edge) => edge.type === "BPMN_TRACE" && edge.from === `${SLUG}:F3`);
>     assert.equal(flowRow?.dmnRow, 1);
>     const table = graph.nodes.find((node) => node.canonicalId === `${SLUG}:DMN-1`);
>     assert.deepEqual(table.attributes.ruleInputs, [["false", "-"], ["true", "false"], ["true", "true"]]);
>   });
> });
> 
> describe("BPMN scaffold template", () => {
>   it("parses cleanly, is diagram-complete, and is deterministic", () => {
>     const first = bpmnProcessTemplate(SLUG);
>     assert.equal(first, bpmnProcessTemplate(SLUG));
>     const parsed = parseBpmnDocument({ path: "x.bpmn", specSlug: SLUG, text: first });
>     assert.deepEqual(parsed.diagnostics, []);
>     assert.equal(parsed.diagramComplete, true);
>     assert.deepEqual(parsed.elements.map((entry) => entry.id), ["Start_1", "Task_1", "End_1", "Flow_1", "Flow_2"]);
>   });
> });
> 
> describe("createSpec scaffold", () => {
>   it("writes a BPMN template, skips DMN and keeps the Gherkin pair", () => {
>     const proposal = operationForFacade("createSpec", { spec: SLUG, title: "BPMN lab" }, {});
>     assert.ok(Array.isArray(proposal.operations), JSON.stringify(proposal));
>     const documents = proposal.operations.map((operation) => operation.document);
>     assert.ok(documents.includes(`${SLUG}-process.bpmn`));
>     assert.equal(documents.includes(`${SLUG}-decisions.dmn`), false);
>     assert.ok(documents.includes(`${SLUG}-user-stories.feature`));
>     assert.ok(documents.includes(`${SLUG}-use-cases.feature`));
>     const bpmn = proposal.operations.find((operation) => operation.document === `${SLUG}-process.bpmn`);
>     assert.match(bpmn.content, /^<\?xml version="1\.0"/);
>     assert.match(bpmn.content, /<bpmn:definitions/);
>     const parsed = parseBpmnDocument({ path: "x.bpmn", specSlug: SLUG, text: bpmn.content });
>     assert.deepEqual(parsed.diagnostics, []);
>   });
> });
> 
> describe("inspect adapter for bpmnCoverage", () => {
>   it("reads README through the adapter and returns the kernel verdict", async () => {
>     const root = await mkdtemp(path.join(tmpdir(), "omp-bpmn-inspect-"));
>     try {
>       const dir = path.join(root, ".specs", SLUG);
>       await mkdir(dir, { recursive: true });
>       await writeFile(path.join(dir, `${SLUG}-process.bpmn`), bpmnXml());
>       await writeFile(path.join(dir, `${SLUG}-decisions.dmn`), DMN);
>       await writeFile(path.join(dir, "README.md"), "# bpmn-lab\n\nProcess-Model: required\n");
>       const service = createSpecService(root, {});
>       const envelope = await service.runQuery("inspect", { check: "bpmnCoverage", spec: SLUG });
>       assert.equal(envelope.ok, true, JSON.stringify(envelope.error ?? envelope));
>       assert.equal(envelope.data.status, "required");
>       assert.equal(envelope.data.errorCount, 0);
>     } finally {
>       await rm(root, { recursive: true, force: true });
>     }
>   });
> 
>   it("pages a README longer than the per-read limit before judging the declaration", async () => {
>     const root = await mkdtemp(path.join(tmpdir(), "omp-bpmn-inspect-long-"));
>     try {
>       const dir = path.join(root, ".specs", SLUG);
>       await mkdir(dir, { recursive: true });
>       await writeFile(path.join(dir, `${SLUG}-process.bpmn`), bpmnXml());
>       await writeFile(path.join(dir, `${SLUG}-decisions.dmn`), DMN);
>       const longReadme = ["# bpmn-lab", "", "Process-Model: required", ...Array.from({ length: 700 }, (_, index) => `line ${index + 1}`)].join("\n");
>       await writeFile(path.join(dir, "README.md"), longReadme);
>       const service = createSpecService(root, {});
>       const envelope = await service.runQuery("inspect", { check: "bpmnCoverage", spec: SLUG });
>       assert.equal(envelope.ok, true, JSON.stringify(envelope.error ?? envelope));
>       assert.equal(envelope.data.status, "required");
>       assert.equal(envelope.data.errorCount, 0);
>       assert.equal(envelope.data.findings.some((finding) => finding.code === "BPMN_COVERAGE_FLAG_MISSING"), false);
>     } finally {
>       await rm(root, { recursive: true, force: true });
>     }
>   });
> });
> 

> tests/host-delivery.test.mjs
> import assert from "node:assert/strict";
> import { execFileSync } from "node:child_process";
> import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
> import { tmpdir } from "node:os";
> import path from "node:path";
> import { after, describe, it } from "node:test";
> 
> import { auditCodexEntry, auditDsh, auditEntry, run as runHostDelivery } from "../scripts/host-delivery.mjs";
> import { PLUGIN_VERSION } from "../src/adapters/plugin-version.js";
> import { installerArguments } from "../scripts/lib/installer-arguments.mjs";
> import { inspectCopy, readStamp, writeStamp } from "../scripts/install-stamp.mjs";
> import { checkVersions, setVersion } from "../scripts/version.mjs";
> 
> const scratch = [];
> function scratchRoot(name) {
>   const root = mkdtempSync(path.join(tmpdir(), `omp-spec-kit-${name}-`));
>   scratch.push(root);
>   return root;
> }
> 
> after(() => {
>   for (const root of scratch) rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
> });
> 
> describe("installer arguments", () => {
>   it("has one owner for the registry-target triple", () => {
>     const options = { url: "http://127.0.0.1:8650/mcp", project: "acme/widgets", workspace: "/tmp/workspace" };
>     assert.deepEqual(installerArguments(null, options), ["--url", options.url, "--project", options.project, "--workspace", options.workspace]);
>     assert.deepEqual(installerArguments("claude", options), ["--host", "claude", "--url", options.url, "--project", options.project, "--workspace", options.workspace]);
>   });
> });
> 
> describe("Claude repair forwards the project scope", () => {
>   const environmentKeys = ["HOME", "USERPROFILE", "PI_CONFIG_DIR", "PATH", "APPDATA", "XDG_CONFIG_HOME"];
>   const originalEnvironment = Object.fromEntries(environmentKeys.map((key) => [key, process.env[key]]));
> 
>   function fakeClaude(root) {
>     const bin = path.join(root, "bin");
>     mkdirSync(bin, { recursive: true });
>     const marker = path.join(root, "updated.marker");
>     const current = `[{"id":"omp-spec-kit@omp-spec-kit","version":"${PLUGIN_VERSION}"}]`;
>     const stale = '[{"id":"omp-spec-kit@omp-spec-kit","version":"0.0.0"}]';
>     if (process.platform === "win32") {
>       writeFileSync(path.join(bin, "claude.cmd"), [
>         "@echo off",
>         `if "%~2"=="list" (if exist "${marker}" (echo ${current}) else (echo ${stale}))`,
>         `if "%~2"=="update" echo.> "${marker}"`,
>         "exit /b 0",
>         "",
>       ].join("\r\n"));
>     } else {
>       const shim = path.join(bin, "claude");
>       writeFileSync(shim, `#!/bin/sh\nif [ "$2" = "list" ]; then\n  if [ -f "${marker}" ]; then echo '${current}'; else echo '${stale}'; fi\nelif [ "$2" = "update" ]; then : > "${marker}"; fi\nexit 0\n`);
>       chmodSync(shim, 0o755);
>     }
>     return bin;
>   }
> 
>   async function repairWith({ explicitProject, recordOnly }) {
>     const root = scratchRoot("claude-repair");
>     const workspace = path.join(root, "workspace");
>     mkdirSync(workspace, { recursive: true });
>     execFileSync("git", ["-C", workspace, "init", "-q"], { stdio: "ignore" });
>     execFileSync("git", ["-C", workspace, "remote", "add", "origin", "https://github.com/acme/widgets.git"], { stdio: "ignore" });
>     process.env.APPDATA = path.join(root, "appdata");
>     process.env.XDG_CONFIG_HOME = path.join(root, "config");
>     if (recordOnly) {
>       mkdirSync(path.join(workspace, ".omp-spec-kit"), { recursive: true });
>       writeFileSync(path.join(workspace, ".omp-spec-kit", "project.json"), '{"schema":"omp-spec-kit/project-binding@1","project":"acme/widgets"}\n');
>       // The installer rewrites this config only after the project check passes;
>       // a dropped resolved project leaves the stale endpoint untouched.
>       writeFileSync(path.join(workspace, ".mcp.json"), '{"mcpServers":{"omp-spec-kit":{"type":"http","url":"http://127.0.0.1:1/stale"}}}\n');
>     }
>     process.env.HOME = root;
>     process.env.USERPROFILE = root;
>     process.env.PI_CONFIG_DIR = path.join(root, ".omp");
>     process.env.PATH = `${fakeClaude(root)}${path.delimiter}${originalEnvironment.PATH ?? ""}`;
>     const args = ["--fix", "--host", "claude", "--url", "http://127.0.0.1:8650/mcp", "--workspace", workspace];
>     if (explicitProject) args.push("--project", "acme/widgets");
>     const lines = [];
>     await runHostDelivery(args, {}, (line) => lines.push(line));
>     return { root, workspace, lines };
>   }
> 
>   after(() => {
>     for (const [key, value] of Object.entries(originalEnvironment)) {
>       if (value === undefined) delete process.env[key];
>       else process.env[key] = value;
>     }
>   });
> 
>   it("passes an explicit --project through the Claude repair installer", async () => {
>     const { root, workspace, lines } = await repairWith({ explicitProject: true, recordOnly: false });
>     assert.ok(lines.some((line) => line.includes("repaired claude:")), lines.join("\n"));
>     const configFile = process.platform === "win32"
>       ? path.join(root, "appdata", "omp-spec-kit", "config.json")
>       : path.join(root, "config", "omp-spec-kit", "config.json");
>     const config = JSON.parse(readFileSync(configFile, "utf8"));
>     assert.equal(config.repositories["github.com/acme/widgets"].project, "acme/widgets", lines.join("\n"));
>     assert.equal(existsSync(path.join(workspace, ".omp-spec-kit", "project.json")), false);
>   });
> 
>   it("resolves the project from the workspace record when --project is absent", async () => {
>     const { workspace, lines } = await repairWith({ explicitProject: false, recordOnly: true });
>     assert.ok(lines.some((line) => line.includes("repaired claude:")), lines.join("\n"));
>     const config = JSON.parse(readFileSync(path.join(workspace, ".mcp.json"), "utf8"));
>     assert.equal(config.mcpServers["omp-spec-kit"].url, "http://127.0.0.1:8650/mcp", lines.join("\n"));
>   });
> });
> 
> describe("MCP entry audit", () => {
>   const url = "http://127.0.0.1:8650/mcp";
> 
>   it("accepts an entry that references the environment", () => {
>     const entry = { type: "http", url, headers: { Authorization: "Bearer ${OMP_SPEC_REGISTRY_TOKEN}" } };
>     assert.deepEqual(auditEntry(entry, { url }), []);
>   });
> 
>   it("accepts a url that points at the environment variable", () => {
>     const entry = { type: "http", url: "${OMP_SPEC_REGISTRY_URL}", headers: { Authorization: "Bearer ${OMP_SPEC_REGISTRY_TOKEN}" } };
>     assert.deepEqual(auditEntry(entry, { url }), []);
>   });
> 
>   it("reports a literal bearer token", () => {
>     const entry = { url, headers: { Authorization: "Bearer perm-YWRtaW4=.NDItMw==.4GaC0NcO8TJh9aIsMmRVatesn78FKb" } };
>     assert.match(auditEntry(entry, { url }).join(";"), /embeds a literal token/u);
>   });
> 
>   it("reports the removed project header", () => {
>     const entry = {
>       url,
>       headers: { Authorization: "Bearer ${OMP_SPEC_REGISTRY_TOKEN}", "X-Spec-Project": "stgmt/omp-spec-kit" },
>     };
>     assert.match(auditEntry(entry, { url }).join(";"), /removed X-Spec-Project header/u);
>   });
> 
>   it("reports a missing entry and a url mismatch", () => {
>     assert.deepEqual(auditEntry(undefined, { url }), ["no entry"]);
>     assert.match(auditEntry({ url: "http://elsewhere:8650/mcp" }, { url }).join(";"), /url is/u);
>   });
> 
>   it("reports a stdio entry as not being an HTTP endpoint", () => {
>     assert.match(auditEntry({ command: "node", args: ["server.mjs"] }, { url }).join(";"), /launches a command/u);
>   });
> 
>   it("checks the Codex TOML table the same way", () => {
>     assert.deepEqual(
>       auditCodexEntry({ url: `"${url}"`, bearer_token_env_var: '"OMP_SPEC_REGISTRY_TOKEN"', http_headers: "-" }, { url }),
>       [],
>     );
>     const wrong = auditCodexEntry({ url: `"${url}"`, bearer_token_env_var: '"OTHER_TOKEN"' }, { url }).join(";");
>     assert.match(wrong, /bearer_token_env_var/u);
>   });
> 
>   it("rejects Codex headers that carry a token or the removed header", () => {
>     const table = {
>       url: `"${url}"`,
>       bearer_token_env_var: '"OMP_SPEC_REGISTRY_TOKEN"',
>       http_headers: '["Authorization" = "Bearer perm-YWRtaW4=.NDItMw==", "X-Spec-Project" = "a/b"]',
>     };
>     const problems = auditCodexEntry(table, { url }).join(";");
>     assert.match(problems, /removed X-Spec-Project header/u);
>     assert.match(problems, /embeds a literal token/u);
>   });
> });
> 
> describe("install stamp", () => {
>   function copy(name, files) {
>     const root = scratchRoot(name);
>     for (const [relative, content] of Object.entries(files)) {
>       const target = path.join(root, relative);
>       mkdirSync(path.dirname(target), { recursive: true });
>       writeFileSync(target, content);
>     }
>     return root;
>   }
> 
>   it("reads a current copy, a stale copy, and a missing one", () => {
>     const root = copy("current", { "dist/adapters/plugin-version.js": 'export const PLUGIN_VERSION = "3.2.1";\n' });
>     writeStamp(root, { version: "3.2.1", source: "repo" });
>     assert.equal(inspectCopy(root, "3.2.1").state, "current");
>     assert.equal(inspectCopy(root, "3.3.0").state, "stale");
>     assert.equal(inspectCopy(path.join(root, "absent"), "3.2.1").state, "missing");
>   });
> 
>   it("reports bytes that changed under an unchanged version", () => {
>     const root = copy("edited", { "dist/a.js": "one\n" });
>     writeStamp(root, { version: "3.2.1", source: "repo" });
>     writeFileSync(path.join(root, "dist", "a.js"), "two\n");
>     const inspected = inspectCopy(root, "3.2.1");
>     assert.equal(inspected.state, "edited");
>     assert.equal(inspected.edits, true);
>   });
> 
>   it("treats a copy without a stamp as unstamped, not as current", () => {
>     const root = copy("unstamped", { "dist/a.js": "one\n" });
>     assert.equal(readStamp(root), null);
>     assert.equal(inspectCopy(root, "3.2.1").state, "unstamped");
>   });
> });
> 
> describe("release version", () => {
>   function repository(version) {
>     const root = scratchRoot("version");
>     const json = (file, value) => writeFileSync(path.join(root, file), `${JSON.stringify(value, null, 2)}\n`);
>     mkdirSync(path.join(root, "plugins", "omp-spec-kit", ".claude-plugin"), { recursive: true });
>     mkdirSync(path.join(root, "src", "adapters"), { recursive: true });
>     mkdirSync(path.join(root, "src", "v0.1"), { recursive: true });
>     mkdirSync(path.join(root, ".claude-plugin"), { recursive: true });
>     json("package.json", { name: "omp-spec-kit", version });
>     json("plugins/omp-spec-kit/package.json", { name: "omp-spec-kit", version });
>     json("plugins/omp-spec-kit/.claude-plugin/plugin.json", { name: "omp-spec-kit", version });
>     json(".claude-plugin/marketplace.json", { metadata: { version }, plugins: [{ name: "omp-spec-kit", version }] });
>     writeFileSync(path.join(root, "src", "adapters", "plugin-version.js"), `export const PLUGIN_VERSION = "${version}";\n`);
>     writeFileSync(path.join(root, "src", "v0.1", "extension.js"), `export const PLUGIN_VERSION = "${version}";\n`);
>     return root;
>   }
> 
>   it("reports a copy that disagrees with the record", () => {
>     const root = repository("3.2.1");
>     writeFileSync(path.join(root, "src", "v0.1", "extension.js"), 'export const PLUGIN_VERSION = "3.2.0";\n');
>     const result = checkVersions(root);
>     assert.equal(result.ok, false);
>     assert.equal(result.record, "3.2.1");
>     assert.deepEqual(
>       result.rows.filter((row) => !row.ok).map((row) => row.file),
>       ["src/v0.1/extension.js"],
>     );
>   });
> 
>   it("writes every copy from one argument", () => {
>     const root = repository("3.2.1");
>     const result = setVersion("3.3.0", root);
>     assert.equal(result.ok, true);
>     assert.equal(result.record, "3.3.0");
>     assert.equal(result.rows.length, 7);
>     assert.ok(result.rows.every((row) => row.value === "3.3.0"));
>   });
> 
>   it("refuses a version that is not a bare semver", () => {
>     const root = repository("3.2.1");
>     assert.throws(() => setVersion("v3.3.0", root), /bare semver/u);
>   });
> });
> 
> describe("DSH audit", () => {
>   function dshPaths(root) {
>     return { dsh: { home: root, profiles: path.join(root, "profiles"), credentials: path.join(root, ".credentials.yaml") } };
>   }
> 
>   function installBundle(root, profile, version) {
>     const dir = path.join(root, "profiles", profile, "node_modules", "omp-spec-kit");
>     mkdirSync(dir, { recursive: true });
>     writeFileSync(path.join(dir, "package.json"), JSON.stringify({ name: "omp-spec-kit", version }));
>   }
> 
>   function writeCredentials(root, entries) {
>     const lines = ["version: 1", "records: []", "refs:", ...entries.map(([key, value]) => `  ${key}: ${value}`), ""];
>     writeFileSync(path.join(root, ".credentials.yaml"), lines.join("\n"));
>   }
> 
>   it("reports a missing bundle and a missing credential store", () => {
>     const root = scratchRoot("dsh-audit-empty");
>     const row = auditDsh({ paths: dshPaths(root), url: "http://127.0.0.1:8650/mcp" });
>     assert.equal(row.host, "dsh");
>     assert.equal(row.version, null);
>     assert.equal(row.versionOk, false);
>     assert.ok(row.problems.some((problem) => problem.includes("not installed")));
>     assert.ok(row.problems.some((problem) => problem.includes("credential store not found")));
>   });
> 
>   it("accepts a current bundle with both credentials configured and never echoes the token", () => {
>     const root = scratchRoot("dsh-audit-ok");
>     installBundle(root, "desktop", PLUGIN_VERSION);
>     writeCredentials(root, [
>       ["OMP_SPEC_REGISTRY_URL", "http://127.0.0.1:8650/mcp"],
>       ["OMP_SPEC_REGISTRY_TOKEN", "rst_secretvalue1234567890"],
>     ]);
>     const row = auditDsh({ paths: dshPaths(root), url: "http://127.0.0.1:8650/mcp" });
>     assert.equal(row.version, PLUGIN_VERSION);
>     assert.equal(row.versionOk, true);
>     assert.deepEqual(row.problems, []);
>     assert.doesNotMatch(JSON.stringify(row), /rst_secretvalue/u);
>   });
> 
>   it("reports a stale bundle and a missing token credential", () => {
>     const root = scratchRoot("dsh-audit-stale");
>     installBundle(root, "desktop", "4.0.7");
>     writeCredentials(root, [["OMP_SPEC_REGISTRY_URL", "http://127.0.0.1:8650/mcp"]]);
>     const row = auditDsh({ paths: dshPaths(root), url: "http://127.0.0.1:8650/mcp" });
>     assert.equal(row.versionOk, false);
>     assert.ok(row.problems.some((problem) => problem.includes("stale")));
>     assert.ok(row.problems.some((problem) => problem.includes("OMP_SPEC_REGISTRY_TOKEN is not configured")));
>   });
> 
>   it("reports a credential URL mismatch without printing the token", () => {
>     const root = scratchRoot("dsh-audit-url");
>     installBundle(root, "desktop", PLUGIN_VERSION);
>     writeCredentials(root, [
>       ["OMP_SPEC_REGISTRY_URL", "http://127.0.0.1:9999/mcp"],
>       ["OMP_SPEC_REGISTRY_TOKEN", "rst_secretvalue1234567890"],
>     ]);
>     const row = auditDsh({ paths: dshPaths(root), url: "http://127.0.0.1:8650/mcp" });
>     assert.ok(row.problems.some((problem) => problem.includes("expected")));
>     assert.doesNotMatch(JSON.stringify(row), /rst_secretvalue/u);
>   });
> });
{"scenario":"projects DMN-sourced traces and row identity into graph edges","unit":"1","test_name":"projects DMN-sourced traces and row identity into graph edges","outcome":"PASS","assertions":{"edge.from":"bpmn-lab:DMN-1"}}
{"scenario":"projects DMN-sourced traces and row identity into graph edges","unit":"1","test_name":"projects DMN-sourced traces and row identity into graph edges","outcome":"PASS","assertions":{"dmnRow":1}}
{"scenario":"projects DMN-sourced traces and row identity into graph edges","unit":"1","test_name":"projects DMN-sourced traces and row identity into graph edges","outcome":"PASS","assertions":{"fromDmn.length":1}}
- The edge.from row above encodes the measured filter predicate in the disclosed test source (exactly one BPMN_TRACE edge from bpmn-lab:DMN-1, asserted by length); it is not a separate assertion.
