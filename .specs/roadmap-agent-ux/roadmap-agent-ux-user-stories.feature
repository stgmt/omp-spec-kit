Feature: Agent UX across coding harnesses

  @story:US-1
  Rule: A developer uses one spec-aware agent workflow across harnesses
    Actor: Developer using supported coding agents
    Goal: Move from a user request to the correct canonical specification and permitted action
    Benefit: Agents give consistent guidance, keep spec work on MCP, and explain blocked writes
    Refs: agent-harness-user-setup:FR-1 agent-harness-user-setup:FR-2 agent-harness-user-setup:FR-3 agent-harness-user-setup:FR-4 agent-harness-user-setup:FR-5 agent-harness-user-setup:FR-6 agent-harness-user-setup:FR-7 agent-harness-user-setup:FR-8 agent-harness-user-setup:FR-9 agent-harness-user-setup:FR-10 agent-ux-elicitation-guard:FR-1 agent-ux-elicitation-guard:FR-2 agent-ux-elicitation-guard:FR-3 agent-ux-elicitation-guard:FR-4 agent-ux-elicitation-guard:FR-5 agent-ux-elicitation-guard:FR-6 agent-ux-elicitation-guard:FR-7 git-repository-project-selection:FR-1 git-repository-project-selection:FR-2 git-repository-project-selection:FR-3 git-repository-project-selection:FR-4 spec-mcp-access-gate:FR-7 spec-mcp-access-gate:FR-10
    Covers: FR-1, FR-2, FR-3
    Outcome: setup | User-level harness setup is traceable to its owner
    Outcome: spec-work | Spec-backed implementation follows declared paths and MCP
    Outcome: authoring | Missing spec documents follow the elicitation workflow
    Outcome: architecture | The shared policy owns scope decisions and adapters remain thin
    ScenarioRef: setup | SCEN-agent-ux-install-story
    ScenarioRef: spec-work | SCEN-agent-ux-scope-story
    ScenarioRef: authoring | SCEN-agent-ux-elicitation-story
    ScenarioRef: architecture | SCEN-agent-ux-architecture-story

    @feature1 @AC-1.1 @ref:agent-harness-user-setup:FR-1 @ref:agent-harness-user-setup:FR-2 @ref:agent-harness-user-setup:FR-3 @ref:agent-harness-user-setup:FR-4 @ref:agent-harness-user-setup:FR-5 @ref:git-repository-project-selection:FR-4 @id:SCEN-agent-ux-install-story
    Scenario: User-level setup spans the supported harnesses
      Given a user has one or more supported harnesses installed
      When the user configures the Agent UX workflow
      Then the harness integration is installed at user scope without project-local files

    @feature2 @AC-2.1 @ref:agent-harness-user-setup:FR-6 @ref:agent-harness-user-setup:FR-7 @ref:agent-harness-user-setup:FR-8 @ref:agent-harness-user-setup:FR-9 @ref:agent-harness-user-setup:FR-10 @ref:git-repository-project-selection:FR-1 @ref:git-repository-project-selection:FR-2 @ref:git-repository-project-selection:FR-3 @ref:spec-mcp-access-gate:FR-7 @ref:spec-mcp-access-gate:FR-10 @id:SCEN-agent-ux-scope-story
    Scenario: Spec-backed work follows MCP and declared paths
      Given the user asks for a specification-backed code change
      When the agent resolves the project and canonical spec through MCP
      Then the agent follows the active specification's declared file paths
      And an out-of-scope write is stopped with a useful MCP next step

    @feature3 @AC-3.1 @ref:agent-ux-elicitation-guard:FR-1 @ref:agent-ux-elicitation-guard:FR-2 @ref:agent-ux-elicitation-guard:FR-3 @ref:agent-ux-elicitation-guard:FR-4 @ref:agent-ux-elicitation-guard:FR-5 @ref:agent-ux-elicitation-guard:FR-6 @ref:agent-ux-elicitation-guard:FR-7 @ref:spec-mcp-access-gate:FR-10 @id:SCEN-agent-ux-elicitation-story
    Scenario: New canonical spec documents use the elicitation workflow
      Given the requested canonical spec document does not exist
      When the agent prepares its first creation through the supported MCP workflow
      Then the agent follows the elicitation guard and uses MCP to author the document
    @feature2 @AC-4.1 @ref:agent-harness-user-setup:FR-7 @ref:agent-harness-user-setup:FR-8 @id:SCEN-agent-ux-architecture-story
    Scenario: Shared policy owns the scope decision
      Given the user-level harness integration is installed
      When different supported harnesses evaluate the same declared path
      Then each adapter delegates to the shared policy and renders the same decision
