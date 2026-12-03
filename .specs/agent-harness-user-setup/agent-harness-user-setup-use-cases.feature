Feature: User-level agent setup and spec-guided task UX

  @case:UC-1 @story:US-1
  Rule: Reconcile the current user's installed harnesses
    Actor: Developer
    Boundary: User-level installer and supported agent harnesses
    Trigger: The developer invokes install, repair, update, or doctor
    Precondition: One or more supported harnesses may be installed for this OS user
    Success: Each detected harness has managed guidance and a verified capability status
    Step: detect | Discover installed supported harnesses and versions
    Step: plan | Compute only spec-kit-owned user-level changes
    Step: apply | Reconcile managed user configuration and shared payload
    Step: report | Report changed, current, degraded, or unsupported status
    Branch: current | report | managed configuration already matches | no duplicate changes | end
    Branch: degraded | report | destination or pre-execution hook is unavailable | show recovery without project writes | end
    ScenarioRef: current | SCEN-lifecycle-case
    ScenarioRef: degraded | SCEN-preserve-case

    @feature1 @feature2 @feature3 @feature4 @AC-1.1 @AC-3.1 @id:SCEN-lifecycle-case
    Scenario: Lifecycle reconciliation uses user-level destinations
      Given a clean project checkout and a detected supported harness
      When the user invokes install, repair, update, or doctor
      Then the managed integration is reconciled under the user profile
      And no project file is created or modified

    @feature4 @AC-2.1 @id:SCEN-preserve-case
    Scenario: The installer merges only its managed entries
      Given user configuration contains unmanaged server and hook entries
      When the spec-kit integration is reconciled
      Then unmanaged entries are preserved
      And only the spec-kit-owned section is changed

  @case:UC-2 @story:US-2
  Rule: Start and enforce a specification-backed task
    Actor: Coding agent
    Boundary: Canonical MCP service and a verified host pre-execution adapter
    Trigger: The user asks the agent to implement a specification-backed task
    Precondition: The spec-kit MCP is installed and the current project can be resolved
    Success: The agent uses canonical MCP content and writes only within the active specification's FILE_CHANGES path set
    Step: resolve | Discover current project and candidate specification through MCP
    Step: select | Identify the active task and read requirements and FILE_CHANGES
    Step: refresh | Refresh scope after task switch or specification update
    Step: classify | Normalize a supported write operation and all its targets
    Branch: allowed | classify | all targets are verified in scope | allow the operation | end
    Branch: denied | classify | a target is out of scope or unresolved | block and explain the MCP scope update | end
    ScenarioRef: allowed | SCEN-allowed-case
    ScenarioRef: denied | SCEN-denied-case

    @feature6 @feature7 @feature8 @AC-5.1 @AC-7.1 @id:SCEN-allowed-case
    Scenario: Every verified target is in scope
      Given the active specification's FILE_CHANGES lists source/a.ts
      When a supported write targets only source/a.ts
      Then the operation is allowed to reach the host

    @feature7 @feature8 @feature9 @AC-7.1 @AC-9.1 @id:SCEN-denied-case
    Scenario: One out-of-scope target blocks a multi-target operation
      Given the active specification's FILE_CHANGES lists source/a.ts but not source/b.ts
      When a supported operation targets both files
      Then the entire operation is blocked before execution
      And the response names the out-of-scope repository-relative path
      And the response directs the agent to update the active specification's FILE_CHANGES through MCP