Feature: Automatic project selection from the Git repository

  @story:US-1
  Rule: The agent selects the repository it is actually working in
    Actor: Developer using a supported coding agent
    Goal: Open the project's specifications without configuring each working copy
    Benefit: Concurrent sessions cannot silently open another project's specifications
    Covers: FR-1, FR-2, FR-3
    Outcome: unique | A registered authorized repository selects its project
    Outcome: unknown | An unknown repository is refused instead of using a default
    Outcome: safe | Credentials, paths and inaccessible projects are not disclosed
    ScenarioRef: unique | SCEN-git-unique-story
    ScenarioRef: unknown | SCEN-git-unknown-story
    ScenarioRef: safe | SCEN-git-secret-isolation-story

    @feature1 @feature2 @feature3 @AC-1.1 @AC-2.1 @AC-3.1 @id:SCEN-git-unique-story
    Scenario: A linked worktree selects the registered repository
      Given a registered authorized repository with one Git origin
      And a linked worktree has the same effective origin
      When the agent requests specifications without a project argument
      Then the service returns specifications of that repository's project
      And no project selection file is created in either worktree

    @feature3 @AC-3.1 @id:SCEN-git-unknown-story
    Scenario: An unknown repository does not use a default project
      Given the current Git origin has no authorized active registry binding
      And the caller has a tenant default project
      When the agent requests project specifications
      Then the service refuses the request without selecting the default

    @feature2 @feature3 @AC-2.1 @AC-3.1 @ref:git-repository-project-selection:NFR-SECURITY-1 @AC-NFR-SECURITY-1.1 @id:SCEN-git-secret-isolation-story
    Scenario: Repository identity does not disclose credentials or another project
      Given a Git origin contains a credential and another project is outside the caller's access
      When the agent requests the permitted repository specifications
      Then the hosted request contains no credential or local filesystem path
      And the response and diagnostics contain no credential or inaccessible project identity

  @story:US-2
  Rule: Configuration belongs to the user not the project
    Actor: Developer installing or repairing the agent connection
    Goal: Keep user-specific settings outside the Git repository
    Benefit: A project checkout contains no generated connection settings or tokens
    Covers: FR-4, FR-5
    Outcome: clean | Installation preserves other agent settings without a project file
    ScenarioRef: clean | SCEN-git-clean-install-story

    @feature4 @feature5 @AC-4.1 @AC-5.1 @id:SCEN-git-clean-install-story
    Scenario: User-level installation preserves another server
      Given the user has an unrelated MCP server configured
      And the current project is a Git repository
      When the spec-kit connection is installed or repaired
      Then the unrelated server remains configured
      And the project repository gains no spec-kit selection or MCP configuration file
