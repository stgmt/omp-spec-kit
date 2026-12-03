Feature: Agent UX across coding harnesses

  @case:UC-1 @story:US-1
  Rule: Resolve a spec-backed agent task across harnesses
    Actor: Coding agent
    Boundary: User-level harness configuration and canonical MCP specification registry
    Trigger: The user requests spec-backed software work
    Precondition: The spec-kit is installed and the current repository can be resolved
    Success: The agent follows the owning child specification and reports the next allowed action
    Refs: agent-harness-user-setup:FR-6 agent-harness-user-setup:FR-7 agent-harness-user-setup:FR-8 agent-harness-user-setup:FR-9 agent-harness-user-setup:FR-10 agent-ux-elicitation-guard:FR-3 agent-ux-elicitation-guard:FR-4 spec-mcp-access-gate:FR-7 spec-mcp-access-gate:FR-10
    Step: resolve | Resolve the current project and canonical spec through MCP
    Step: select | Select the relevant child requirement and read its declared paths
    Step: act | Continue through the installed harness adapter or stop with an actionable explanation
    Step: author | Create or update a spec through the supported MCP workflow
    Branch: setup | resolve | the user invokes install, repair, update, or doctor | reconcile user-level harness integration | end
    Branch: scoped-work | act | the requested write is inside or outside active FILE_CHANGES | allow declared paths or block and direct the agent to MCP | end
    Branch: elicitation | author | the canonical document is missing and this is its first creation | follow the elicitation child through MCP | end
    Branch: architecture | act | the shared scope policy is selected | evaluate through the shared policy and render in the host adapter | end
    ScenarioRef: setup | SCEN-agent-ux-install-case
    ScenarioRef: scoped-work | SCEN-agent-ux-scope-case
    ScenarioRef: elicitation | SCEN-agent-ux-elicitation-case
    ScenarioRef: architecture | SCEN-agent-ux-architecture-case

    @feature1 @AC-1.1 @ref:agent-harness-user-setup:FR-1 @ref:agent-harness-user-setup:FR-2 @ref:agent-harness-user-setup:FR-3 @id:SCEN-agent-ux-install-case
    Scenario: Explicit lifecycle action reconciles user-level setup
      Given the current user has at least one supported harness
      When install, repair, update, or doctor is invoked
      Then managed integration is reconciled in user-level configuration

    @feature2 @AC-2.1 @ref:agent-harness-user-setup:FR-6 @ref:agent-harness-user-setup:FR-7 @ref:agent-harness-user-setup:FR-8 @ref:agent-harness-user-setup:FR-9 @id:SCEN-agent-ux-scope-case
    Scenario: Spec-backed write is allowed or redirected by declared paths
      Given the active specification declares its permitted file paths
      When a supported harness write targets a declared or undeclared path
      Then the adapter allows the declared path or blocks and directs an MCP scope update

    @feature3 @AC-3.1 @ref:agent-ux-elicitation-guard:FR-1 @ref:agent-ux-elicitation-guard:FR-3 @ref:agent-ux-elicitation-guard:FR-4 @id:SCEN-agent-ux-elicitation-case
    Scenario: First creation follows the canonical elicitation guard
      Given a canonical spec document is missing
      When the agent attempts its first MCP creation
      Then the existing elicitation workflow directs the agent before the write
    @feature2 @AC-4.1 @ref:agent-harness-user-setup:FR-7 @ref:agent-harness-user-setup:FR-8 @id:SCEN-agent-ux-architecture-case
    Scenario: All harness adapters use the shared scope policy
      Given the shared path-scope policy is installed
      When an OMP and Codex adapter receive the same write event
      Then both adapters return the same allow or block decision
