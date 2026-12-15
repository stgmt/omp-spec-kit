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

