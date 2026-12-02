Feature: Use cases

  Status: DRAFT

  @case:UC-1 @story:US-2
  Rule: Create a spec
    Actor: Caller submitting a createSpec intent
    Boundary: remote MCP or YouTrack app
    Trigger: createSpec intent with a title
    Precondition: the owner/project scope is known and the slug is free
    Success: skeleton documents commit to the spec branch and the index lists the spec as DRAFT
    Step: act | submit the createSpec intent with a title
    Branch: ok | act | skeleton documents compile and the transaction commits | the spec is DRAFT, unpublished and claimable | end
    ScenarioRef: ok | SCEN-specs-branch-isolation
    Context:
    
    1. Caller (agent via MCP, or human via YT app) submits `createSpec` intent with title.
    2. Service allocates the slug within the `owner/project` scope; if it is already taken (locally or on the remote spec-<slug> branch), the call fails with `CONFLICT` naming the existing spec — no silent disambiguation, the caller picks a distinct slug.
    3. Kernel compiles skeleton documents; transaction commits to the project's spec-<slug> branch; index updated.
    4. Spec is `DRAFT`, unpublished, claimable.

  @case:UC-2 @story:US-2
  Rule: Patch a spec (happy path)
    Actor: Caller patching a spec
    Boundary: remote MCP or YouTrack app
    Trigger: spec_patch with expectedSha and reason
    Precondition: the fetched document sha and repository fingerprint are current
    Success: the validated change commits, pushes and reprojects the index
    Step: act | submit spec_patch with expectedSha and reason
    Branch: ok | act | the kernel graph stays valid and the secrets check passes | the commit lands and the index is reprojected | end
    ScenarioRef: ok | SCEN-remote-mcp-parity
    Context:
    
    1. Caller fetches document with `readForEdit` → receives `sha256` + `repositoryRootFingerprint`.
    2. Caller submits `spec_patch` with `expectedSha` + `reason`.
    3. Service validates (kernel graph must stay valid; secrets check) → commits → pushes → reprojects index.

  @case:UC-3 @story:US-2
  Rule: Patch with stale base
    Actor: Caller whose base is stale
    Boundary: remote MCP
    Trigger: spec_patch after another writer committed
    Precondition: the submitted expectedSha no longer matches the current document
    Success: the call returns CONFLICT retryable with the current fingerprint and no partial state exists
    Step: act | re-read, rebase the intent and retry
    Branch: stale | act | another writer committed first | CONFLICT retryable with the current fingerprint | end
    ScenarioRef: stale | SCEN-optimistic-concurrency
    Context:
    
    1. As UC-2 but another writer committed first.
    2. Service returns `CONFLICT`/`retryable` + current fingerprint.
    3. Caller re-reads, re-bases its intent, retries — no partial state ever exists (transaction journal).

  @case:UC-4 @story:US-4
  Rule: Claimed work session
    Actor: Spec owner
    Boundary: remote MCP
    Trigger: spec_claim on a spec slug
    Precondition: no other live claim holds the spec
    Success: the lease is held and visible in the registry until it expires or releases
    Step: act | call spec_claim for the slug
    Branch: held | act | another user owns the lease | the write is refused naming the holder and expiry | end
    ScenarioRef: held | SCEN-claim-lease
    Context:
    
    1. `spec_claim(slug)` → lease held, visible in `/registry`.
    2. Other writers see claim; write attempts without `force` refused with holder+expiry.
    3. Lease expires or `spec_release` → normal rules resume.

  @case:UC-5 @story:US-5
  Rule: Publish a spec version
    Actor: Spec author
    Boundary: service change set review
    Trigger: Status ACTIVE and Version X.Y.Z set by a normal patch
    Precondition: the reviewed change set is merged to specs
    Success: the publish step packs the directory, enforces version and digest rules, attests and records the ledger
    Step: act | set Status ACTIVE and Version X.Y.Z
    Branch: ok | act | the change set is reviewed and merged | the new version is packed, attested and recorded | end
    ScenarioRef: ok | SCEN-versioned-read-integrity
    Context:
    
    1. Author sets `Status: ACTIVE` + `Version: X.Y.Z` via normal patch; PR-equivalent review on the service change set.
    2. Merge/commit reaches `specs` → publish step packs dir, enforces version-not-seen/digest rules, attests, records ledger.
    3. Versioned reads (UC-6) resolve against the new record; the registry view shows the new published version.

  @case:UC-6 @story:US-5
  Rule: Versioned read of a published spec
    Actor: Consumer of a published spec
    Boundary: spec_documents or spec_inspect
    Trigger: read with an explicit version
    Precondition: the ledger holds the requested version
    Success: immutable content is returned and verified against the digest
    Step: act | request the document with an explicit version
    Branch: ok | act | the ledger resolves version to digest and commit | the returned content matches the digest | end
    ScenarioRef: ok | SCEN-versioned-read-integrity
    Context:
    
    1. Consumer requests `spec_documents`/`spec_inspect` with `version: "1.4.0"` → ledger resolves `version → digest → commit` → immutable content returned, verifiable against the digest.
    2. Absent `version` → latest published. Unknown version → refused.
    
    (Consumer-side pin file — a committed `spec-refs.json` + `verify`/`install` commands — is deferred to TASK-15; the service is the only read path, so a local pin has nothing to resolve against.)

  @case:UC-7 @story:US-1
  Rule: Drift handling
    Actor: Break-glass admin
    Boundary: direct push to a spec branch
    Trigger: the next sync detects the direct push
    Precondition: a commit bypassed the service
    Success: the drift entry appears, the index reprojects and YouTrack surfaces the alert
    Step: act | let the service sync the clone
    Branch: ok | act | an admin pushed directly to the branch | the drift report names the commit and reprojects the index | end
    ScenarioRef: ok | SCEN-drift-report
    Context:
    
    1. Break-glass admin pushes directly to `specs`.
    2. Next sync: drift detected → `/drift` entry (commit, author, divergent paths) → index reprojected → alert surfaced in YouTrack (status sweep).

  @case:UC-8 @story:US-6
  Rule: Service outage
    Actor: Consumer when the service is down
    Boundary: service outage
    Trigger: any call while the service is stopped
    Precondition: consumers hold no repository credentials
    Success: calls answer UNAVAILABLE retryable and the operator can read clones offline
    Step: act | call the service while it is stopped
    Branch: down | act | the service is unreachable | UNAVAILABLE retryable until the service returns | end
    ScenarioRef: down | SCEN-read-outage-fallback
    Context:
    
    1. Service down → consumers see `UNAVAILABLE` (`retryable: true`) on every call — they hold no repo credentials, so there is no consumer-side fallback; the caller retries when the service is back.
    2. The operator clones the bound project repositories → full corpus readable offline; break-glass admin push possible (drift-reported on recovery — UC-7).

