Feature: User stories

  Context: Feature Centralized spec registry service

  Status: DRAFT

  Every spec is an orphan spec-<slug> branch of its project repository,
  bound by .spec-kit.json and stored under .specs/<slug>/. The hosted
  service is the single write path; agents use remote MCP, humans use the
  YouTrack app.

  @story:US-1
  Rule: Engineering manager
    Actor: manager
    Goal: one catalog where I can see every spec across projects — status, owner, version, freshness — without cloning repos
    Benefit: spec state is a management surface, not an excavation.
    Context:
    
    As a manager, I want one catalog where I can see every spec across projects — status, owner, version, freshness — without cloning repos, so that spec state is a management surface, not an excavation.
    
    Acceptance: `GET /registry` and the YouTrack app show the same projected index; entries name owner and last-change author.
    @id:SCEN-drift-report
    Scenario: Break-glass push is visible
      Given an admin pushed directly to a spec branch
      When the service next syncs the clone
      Then the commit appears in the drift report for that branch
      And the index is reprojected
    @id:SCEN-multi-project-routing
    Scenario: Project scoping isolates namespaces
      Given scopes "stgmt/a" and "acme/b" both contain spec "shared-name"
      When a request addresses project "acme/b"
      Then only "acme/b" content is reachable
      And no "stgmt/a" path or slug is touched

  @story:US-2
  Rule: Developer with an AI agent
    Actor: developer
    Goal: my agent to read and patch specs through the team endpoint with my identity attached
    Benefit: spec edits are attributed, conflict-safe, and visible to the team.
    Context:
    
    As a developer, I want my agent to read and patch specs through the team endpoint with my identity attached, so that spec edits are attributed, conflict-safe, and visible to the team.
    
    Acceptance: remote MCP works with the plugin's stock config; commits carry `Spec-Author:`; stale edits get a retryable conflict, not corruption.
    @id:SCEN-specs-branch-isolation
    Scenario: Spec content is rejected on code branches
      Given a project repository
      When a pull request on `main` adds a file under `.specs/`
      Then the required check fails
      And only `spec-*` branches carry `.specs/`
    @id:SCEN-service-only-writes
    Scenario: Direct push to a canonical branch is rejected
      Given a project repository with a canonical spec branch
      When a non-bot identity pushes a commit to the `spec-<slug>` branch
      Then the push is rejected by repository rules
    @id:SCEN-optimistic-concurrency
    Scenario: Concurrent patch loses safely
      Given spec "alpha" with document sha S on the service
      And writer A submits spec_patch with expectedSha S
      And writer B submits spec_patch with expectedSha S
      When both requests complete
      Then exactly one commit lands on the spec branch
      And the losing response is CONFLICT with retryable true
    @id:SCEN-remote-mcp-parity
    Scenario: Remote MCP serves the same contract
      Given an agent connected to the remote MCP endpoint
      When it invokes the nine read operations and spec_patch
      Then every envelope matches the stdio contract field-for-field
    @id:SCEN-verified-identity
    Scenario: Identity is verified, never asserted
      Given a request arrives with a caller-supplied X-Spec-Author header and a registry-issued bearer token
      When the service authenticates the caller from its SQLite principal/token store
      Then the header value is ignored
      And the commit trailer and access log carry the verified registry principal login
    @id:SCEN-role-gates
    Scenario: Roles gate operations
      Given a registry principal whose role is "reader"
      When the caller lists tools
      Then no write tool is listed
      And a write attempt is refused as requiring the writer role
      When an owner principal forces a write over another principal's active claim
      Then the write is applied and the forced override is logged

  @story:US-3
  Rule: Non-developer (PM/analyst)
    Actor: PM
    Goal: to read specs and propose edits from YouTrack — where my work already lives — without git knowledge
    Benefit: spec authoring isn't gated on developer tooling.
    Context:
    
    As a PM, I want to read specs and propose edits from YouTrack — where my work already lives — without git knowledge, so that spec authoring isn't gated on developer tooling.
    
    Acceptance: proposal → preview → apply flow works in the YT app (new UI capability built by this feature on top of the existing projection infrastructure); the applied result is a normal service commit.
    @id:SCEN-youtrack-proposal
    Scenario: Human proposes edit via YouTrack
      Given a human edits a requirement in the YouTrack app
      When the app backend calls /mcp (tools/call) with the patch intent
      Then the response contains document previews and a proposalHash
      And applying without that proposalHash is refused

  @story:US-4
  Rule: Tech lead / spec owner
    Actor: spec owner
    Goal: to claim a spec while I restructure it
    Benefit: teammates get a clear "held by X until T" signal instead of a merge surprise.
    Context:
    
    As a spec owner, I want to claim a spec while I restructure it, so that teammates get a clear "held by X until T" signal instead of a merge surprise.
    
    Acceptance: claim visible in index; non-holder writes require explicit `force` and are logged.
    @id:SCEN-claim-lease
    Scenario: Claim blocks unmanaged writes
      Given user A holds a claim on spec "alpha" with 30 minutes TTL
      When user B submits spec_patch on "alpha" without force
      Then the response refuses naming holder A and the expiry
      When the lease expires
      Then B can claim "alpha" and write normally

  @story:US-5
  Rule: Consumer repo maintainer
    Actor: maintainer of a repo that implements specs
    Goal: "which spec version does this code implement" answerable from service state — the publish ledger and registry view —
    Benefit: the linkage is a queryable fact, not a convention.
    Context:
    
    As a maintainer of a repo that implements specs, I want "which spec version does this code implement" answerable from service state — the publish ledger and registry view — so the linkage is a queryable fact, not a convention.
    
    Acceptance: registry/YouTrack view shows published version + digest per spec; versioned reads resolve through the ledger and fail closed on unknown versions.
    @id:SCEN-versioned-read-integrity
    Scenario: Versioned read resolves through the ledger
      Given spec "alpha" is published at version 1.4.0 with ledger digest D
      When a read requests alpha at version "1.4.0"
      Then the returned content matches digest D
      And a version unknown to the ledger fails closed
    @id:SCEN-branch-discovery
    Scenario: Invalid branch metadata fails closed
      Given a project repository with several `spec-*` branches
      When one branch lacks readable `.spec-kit.json` or names another repository
      Then discovery reports SPEC_BINDING_INVALID for that branch
      And the spec is not listed in the catalog
      And valid spec branches stay readable
    @id:SCEN-work-branch-merge
    Scenario: Work branch merge is path-limited
      Given a canonical spec branch and its work branch
      When the work branch changes a file outside `.specs/<slug>/`
      Then spec_branch merge returns PATH_FORBIDDEN
      And the canonical branch is unchanged
      When the work branch changes only `.specs/<slug>/README.md`
      Then the merge lands on the canonical branch and the work branch is deleted

  @story:US-6
  Rule: On-call / ops
    Actor: ops
    Goal: the whole registry to come up with `docker compose up` and degrade to read-only-via-git on outage
    Benefit: a service restart never blocks the team from reading truth.
    Context:
    
    As ops, I want the whole registry to come up with `docker compose up` and degrade to read-only-via-git on outage, so that a service restart never blocks the team from reading truth.
    @id:SCEN-read-outage-fallback
    Scenario: Operator read survives service outage
      Given the service is stopped
      When the operator reads the bound project repositories
      Then every spec-<slug> branch tree validates offline with the kernel rules
