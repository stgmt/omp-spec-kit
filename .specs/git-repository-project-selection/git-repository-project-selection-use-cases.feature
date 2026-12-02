Feature: Automatic project selection from the Git repository

  @case:UC-1 @story:US-1
  Rule: Route an ordinary authenticated call from its Git origin
    Actor: Coding agent
    Boundary: Hosted MCP service
    Trigger: A project-scoped specification call has no explicit project
    Precondition: The session is inside a Git working tree
    Success: The server selects exactly one active authorized matching repository binding
    Step: origin | The host obtains the effective Git origin
    Step: request | The host sends a credential-free repository identity with the ordinary call
    Step: resolve | The server matches only active bindings in the authenticated scope
    Branch: unique | resolve | exactly one binding matches | that project serves the call | end
    Branch: ambiguous | resolve | more than one binding matches | the call is refused | end
    ScenarioRef: unique | SCEN-git-unique-case
    ScenarioRef: ambiguous | SCEN-git-ambiguous-case

    @feature1 @feature2 @feature3 @AC-1.1 @AC-2.1 @AC-3.1 @id:SCEN-git-unique-case
    Scenario: Two projects do not exchange specifications
      Given repository A and repository B each have one different authorized project
      When unqualified specification calls are made from A then B then A
      Then the service returns A then B then A project content

    @feature3 @AC-3.1 @id:SCEN-git-ambiguous-case
    Scenario: One repository has multiple authorized projects
      Given two authorized active projects are bound to the same Git repository
      When the agent requests specifications without explicitly choosing a project
      Then the service reports that the repository identity is ambiguous
      And no default project is selected

  @case:UC-2 @story:US-2
  Rule: Install the connection without modifying a checkout
    Actor: Developer
    Boundary: Agent installer and user configuration
    Trigger: The developer installs or repairs the spec-kit connection
    Precondition: The agent has an existing user configuration
    Success: The connection is available without adding settings to the Git checkout
    Step: user-config | The installer merges the connection into user-level configuration
    Step: verify | The installer leaves existing unrelated entries and checkout files intact
    Branch: installed | verify | user configuration is writable | the user-level connection is installed | end
    ScenarioRef: installed | SCEN-git-clean-install-case

    @feature4 @AC-4.1 @id:SCEN-git-clean-install-case
    Scenario: Repair preserves existing project files
      Given a checkout contains unrelated user files and the agent has another MCP server
      When the spec-kit user connection is repaired
      Then the unrelated files and server are preserved
      And no spec-kit project-selection file is created in the checkout
