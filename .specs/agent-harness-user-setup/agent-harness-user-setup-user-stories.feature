Feature: User-level agent setup and spec-guided task UX

  @story:US-1
  Rule: The user configures installed harnesses without project-local files
    Actor: Developer installing the spec-kit
    Goal: Make shared workflow guidance available in user-level harness settings
    Benefit: The same setup works across projects without adding files to checkouts
    Covers: FR-1, FR-2, FR-3, FR-4, FR-5
    Outcome: installed | Detected supported harnesses load managed user-level guidance
    Outcome: preserved | Unmanaged host settings and project files remain intact
    Outcome: unchanged | Ordinary startup does not reconcile host configuration
    ScenarioRef: installed | SCEN-user-lifecycle
    ScenarioRef: preserved | SCEN-idempotent-repair
    ScenarioRef: unchanged | SCEN-startup-read-only

    @feature1 @feature2 @feature3 @feature5 @AC-1.1 @AC-3.1 @id:SCEN-user-lifecycle
    Scenario: Explicit lifecycle actions configure installed harnesses
      Given the current user has OMP, Codex, Claude Code, and Antigravity installed
      And the current project has no spec-kit configuration
      When the user runs install, repair, update, or doctor
      Then detected harnesses receive managed integration in user-level locations
      And no project-local configuration is created

    @feature2 @feature4 @AC-2.1 @id:SCEN-idempotent-repair
    Scenario: Repair preserves unrelated host settings
      Given host settings contain another MCP server and unrelated hooks
      When the user runs repair twice with unchanged inputs
      Then unrelated settings remain unchanged
      And the second repair creates no duplicate spec-kit entry

    @feature2 @AC-3.1 @id:SCEN-startup-read-only
    Scenario: An ordinary session leaves host configuration alone
      Given the user has installed the spec-kit
      When a supported harness starts an ordinary session
      Then it loads user-level guidance
      And it does not modify harness configuration

  @story:US-2
  Rule: A specification-backed task follows MCP and declared write scope
    Actor: Coding agent working in a supported harness
    Goal: Discover the canonical task and change only its declared files
    Benefit: Spec work stays authoritative and source edits remain within the reviewed task
    Covers: FR-6, FR-7, FR-8, FR-9, FR-10
    Outcome: allowed | A verified in-scope write reaches the host tool
    Outcome: blocked | An out-of-scope or unverifiable write is stopped with a next action
    Outcome: recovery | MCP failure stops spec work without filesystem fallback
    ScenarioRef: allowed | SCEN-in-scope-write
    ScenarioRef: blocked | SCEN-out-of-scope-write
    ScenarioRef: recovery | SCEN-mcp-recovery

    @feature6 @feature7 @feature8 @AC-5.1 @AC-7.1 @id:SCEN-in-scope-write
    Scenario: A task-scoped source change proceeds
      Given the active specification's FILE_CHANGES lists source/a.ts
      And the agent loaded the task through MCP
      When the agent proposes a write to source/a.ts
      Then the host tool proceeds

    @feature7 @feature8 @feature9 @AC-7.1 @id:SCEN-out-of-scope-write
    Scenario: An undeclared source path is blocked before execution
      Given the active specification's FILE_CHANGES lists source/a.ts but not source/b.ts
      When the agent proposes a write to source/b.ts
      Then the verified host hook blocks before execution
      And the reason names source/b.ts relative to the repository
      And the reason directs the agent to update the task through MCP

    @feature6 @AC-6.1 @id:SCEN-mcp-recovery
    Scenario: MCP failure does not fall back to a local specification copy
      Given the spec-kit is installed and the canonical MCP service is unavailable
      When the agent is asked to read or change a canonical specification
      Then specification work stops
      And the response gives the user-level MCP repair action
      And no direct .specs filesystem access is attempted