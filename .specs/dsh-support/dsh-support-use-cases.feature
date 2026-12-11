Feature: DeepSeek Harness support

  @case:UC-1 @story:US-1
  Rule: Install and connect a DSH profile
    Actor: Developer
    Boundary: DSH profile composer and MCP client
    Trigger: The user installs the omp-spec-kit tarball
    Precondition: DSH 0.2.2-rc.5 or newer is running
    Success: The profile registers nine spec tools backed by the external registry
    Step: install | The user installs the main package tarball into the profile; its dsh layer is selected
    Step: compose | The composer applies the bundle patch and starts the MCP client
    Step: sync | The client resolves the credential templates and lists the server tools
    Branch: connected | sync | nine tools are discovered | the tools are available | end
    Branch: missing-credential | sync | a credential is absent | no tools are registered and the doctor reports it | end
    ScenarioRef: connected | SCEN-dsh-connect-case
    ScenarioRef: missing-credential | SCEN-dsh-missing-credential-case

    @feature1 @feature2 @AC-1.1 @AC-2.1 @id:SCEN-dsh-connect-case
    Scenario: A configured profile connects
      Given DSH with a registered registry URL and token
      When the bundle is installed and the profile starts
      Then the model can call the nine mcp__omp-spec-kit__* tools

    @feature2 @AC-2.1 @AC-NFR-SECURITY-1.1 @ref:dsh-support:NFR-SECURITY-1 @id:SCEN-dsh-missing-credential-case
    Scenario: A missing credential is visible and safe
      Given the token reference is not configured
      When the profile starts
      Then the MCP row registers no tools and reports the missing reference
      And no token value is written to the profile or logs

  @case:UC-2 @story:US-2
  Rule: Route a spec call to the workspace project
    Actor: Model
    Boundary: Session context, gate, and external registry
    Trigger: A spec MCP call names or omits a project
    Precondition: The agent was created in a workspace
    Success: The call is either bound to the workspace project or refused with PROJECT_REQUIRED
    Step: resolve | The session resolves workspace, repository, and binding
    Step: publish | The session publishes the required project argument as context
    Step: call | The model includes project or gitRepository in the call
    Branch: explicit | call | the model supplies project | the gate allows and the registry serves that project | end
    Branch: missing | call | neither project nor gitRepository is present | the gate denies with PROJECT_REQUIRED | end
    ScenarioRef: explicit | SCEN-dsh-explicit-project-case
    ScenarioRef: missing | SCEN-dsh-missing-project-case

    @feature3 @feature4 @AC-3.1 @AC-4.1 @id:SCEN-dsh-explicit-project-case
    Scenario: A bound session supplies the project
      Given the session context names owner/project
      When the model calls spec_catalog with project owner/project
      Then the gate allows the call and the registry answers for that project

    @feature3 @AC-3.1 @id:SCEN-dsh-missing-project-case
    Scenario: An unqualified call is refused
      Given the session context requires an explicit project
      When the model calls spec_catalog without project or gitRepository
      Then the gate denies with PROJECT_REQUIRED before the registry is called

  @case:UC-3 @story:US-3
  Rule: Protect specification bytes from direct tool access
    Actor: Model
    Boundary: DSH tools/pre-execute gate
    Trigger: A filesystem, search, or shell call addresses .specs
    Precondition: The project has a .specs directory
    Success: The call is denied with an actionable redirect, or passes if unrelated
    Step: classify | The gate maps the DSH tool to the upstream classifier
    Step: decide | The classifier returns allow or a typed block
    Step: deny | A block becomes a policy denial with the route to spec tools
    Branch: blocked | decide | the target is under .specs | the call is denied | end
    Branch: pass | decide | the target is unrelated | the call proceeds unchanged | end
    ScenarioRef: blocked | SCEN-dsh-gate-block-case
    ScenarioRef: pass | SCEN-dsh-gate-pass-case

    @feature5 @AC-5.1 @id:SCEN-dsh-gate-block-case
    Scenario: Direct access is denied
      Given a workspace with .specs/spec.md
      When the model reads, writes, edits, greps, globs, or shells into .specs
      Then the gate denies the call with SPEC_READ_REDIRECT or RAW_SPEC_WRITE

    @feature5 @AC-5.1 @id:SCEN-dsh-gate-pass-case
    Scenario: An unrelated call is unchanged
      Given a workspace with .specs/spec.md
      When the model reads README.md or runs an unrelated shell command
      Then the gate allows the call

  @case:UC-4 @story:US-4
  Rule: Publish package-owned guidance
    Actor: Model
    Boundary: DSH skill registry
    Trigger: The skills provider builds its catalog
    Precondition: The package is installed
    Success: The three skills are visible with DSH-qualified tool names
    Step: load | The provider reads SKILL.md from the installed package
    Step: map | Raw spec tool names are rewritten in description, whenToUse, and body
    Step: register | The skills are registered as runtime contributions
    Branch: visible | register | the catalog is complete | the model sees three skills | end
    ScenarioRef: visible | SCEN-dsh-skill-catalog-case

    @feature6 @AC-6.1 @id:SCEN-dsh-skill-catalog-case
    Scenario: The catalog contains mapped runtime skills
      Given the package is installed
      When the skills catalog is listed in a session
      Then spec-inventory, spec-elicitation, and engineering-anti-bike are present
      And their tool references use the mcp__omp-spec-kit__ prefix

  @case:UC-5 @story:US-5
  Rule: Diagnose and repair setup
    Actor: Developer
    Boundary: DSH commands and durable log
    Trigger: The user runs /spec-kit-doctor or /spec-kit-bind
    Precondition: The bundle is installed
    Success: The report names the missing pieces; binding writes only the user store
    Step: inspect | The doctor reads registered tools, credentials, skills, and binding
    Step: report | The command renders one next action per missing piece
    Step: bind | The bind command writes the user-level projects.json atomically
    Branch: report | inspect | a piece is missing | the report names it | end
    Branch: bind | bind | the project is valid | the user store is updated | end
    ScenarioRef: report | SCEN-dsh-doctor-case
    ScenarioRef: bind | SCEN-dsh-bind-case

    @feature7 @AC-7.1 @id:SCEN-dsh-doctor-case
    Scenario: The doctor reports incomplete setup
      Given a profile without credentials or a project binding
      When the user runs /spec-kit-doctor
      Then the report lists the missing credential, tool count, and binding
      And each missing piece has a next action

    @feature7 @AC-7.1 @id:SCEN-dsh-bind-case
    Scenario: Binding is user-level
      Given an unbound workspace
      When the user runs /spec-kit-bind owner/project
      Then ~/.agents/omp-spec-kit/projects.json contains the binding
      And the workspace has no .omp-spec-kit directory created by the command

  @case:UC-6 @story:US-6
  Rule: Verify a release candidate
    Actor: Maintainer
    Boundary: Local repository, packed tarball, stub registry
    Trigger: A release candidate is prepared
    Precondition: DSH and Node are available
    Success: The generated package and the installed behavior both pass
    Step: build | The maintainer rebuilds the package
    Step: verify | The verifier checks bytes, layout, patch, and imports
    Step: e2e | The e2e installs the tarball and probes a stub registry
    Branch: green | e2e | all assertions pass | the candidate is reproducible | end
    Branch: red | verify | a byte or contract differs | the release stops | end
    ScenarioRef: green | SCEN-dsh-verify-green-case
    ScenarioRef: red | SCEN-dsh-verify-red-case

    @feature8 @AC-8.1 @id:SCEN-dsh-verify-green-case
    Scenario: The package and installed behavior pass
      Given the generated bundle is current
      When the verifier and the stub-registry e2e run
      Then all checks pass
      And the e2e writes nothing into the workspace

    @feature8 @AC-8.1 @id:SCEN-dsh-verify-red-case
    Scenario: A drifted copy stops the release
      Given a generated upstream file differs from src/
      When the verifier runs
      Then it exits non-zero and names the stale file

  @case:UC-7 @story:US-7
  Rule: Update a plugin from a stable release
    Actor: Developer using DeepSeek Harness
    Boundary: DSH profile and GitHub release
    Trigger: A newer stable GitHub release is published
    Precondition: The older plugin is installed and user settings exist
    Success: The newer plugin is installed and settings remain unchanged
    Step: detect | The plugin detects the newer stable release
    Step: install | The host installs the new plugin
    Branch: updated | install | the newer release is available | the profile has the new plugin and unchanged settings | end
    ScenarioRef: updated | SCEN-dsh-auto-update-case

    @feature9 @AC-9.1 @id:SCEN-dsh-auto-update-case
    Scenario: A new stable release updates the profile
      Given a headless DSH profile with an older installed plugin and existing user settings
      When a newer stable GitHub release is published
      Then the plugin updates itself without a manual installation
      And the existing user settings remain unchanged
