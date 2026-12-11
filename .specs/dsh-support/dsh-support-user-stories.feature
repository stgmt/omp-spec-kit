Feature: DeepSeek Harness support

  @story:US-1
  Rule: A DSH profile gets the same nine specification tools
    Actor: Developer using DeepSeek Harness
    Goal: Query and patch a project's specifications without switching to OMP
    Benefit: One specification contract is available in every supported host
    Covers: FR-1, FR-2
    Outcome: connected | A configured profile registers all nine tools
    Outcome: secret | The bearer token is resolved from the credential store, not the profile
    ScenarioRef: connected | SCEN-dsh-nine-tools-story
    ScenarioRef: secret | SCEN-dsh-credential-story

    @feature1 @feature2 @AC-1.1 @AC-2.1 @id:SCEN-dsh-nine-tools-story
    Scenario: The bundle exposes the nine prefixed tools
      Given a DSH profile with the omp-spec-kit bundle installed
      And a reachable registry URL and a configured caller credential
      When the profile starts and the MCP client synchronizes
      Then exactly nine tools named mcp__omp-spec-kit__<rawName> are available
      And the raw names are the eight read tools and spec_patch
      And no short spec_* tool is exposed

    @feature2 @AC-2.1 @AC-NFR-SECURITY-1.1 @ref:dsh-support:NFR-SECURITY-1 @id:SCEN-dsh-credential-story
    Scenario: The token does not appear in the profile
      Given the profile stores the credential reference for OMP_SPEC_REGISTRY_TOKEN
      When the MCP client connects to the registry
      Then the request carries a Bearer token resolved at connect time
      And the profile, diagnostics, and logs contain no token value

  @story:US-2
  Rule: Each session selects the project of its own workspace
    Actor: Developer working in more than one repository
    Goal: Use one DSH installation without mixing two projects' specifications
    Benefit: A session cannot silently read or patch another project's corpus
    Covers: FR-3, FR-4
    Outcome: bound | A user-level binding supplies the project
    Outcome: missing | An unbound workspace is refused with PROJECT_REQUIRED
    Outcome: legacy | An existing repository-local binding still resolves during migration
    ScenarioRef: bound | SCEN-dsh-bound-project-story
    ScenarioRef: missing | SCEN-dsh-project-required-story
    ScenarioRef: legacy | SCEN-dsh-legacy-binding-story

    @feature3 @feature4 @AC-3.1 @AC-4.1 @id:SCEN-dsh-bound-project-story
    Scenario: The session context names the bound project
      Given the workspace is bound to owner/project in ~/.agents/omp-spec-kit/projects.json
      When a new agent is created in that workspace
      Then the durable session context names owner/project and the exact project argument
      And the repository contains no binding artifact

    @feature3 @AC-3.1 @id:SCEN-dsh-project-required-story
    Scenario: An unbound workspace is refused before the registry call
      Given the workspace has no user binding and no usable Git origin
      When the model calls spec_catalog without a project argument
      Then the call is denied with PROJECT_REQUIRED
      And the reason tells the model to bind or pass owner/project

    @feature3 @feature4 @AC-4.1 @id:SCEN-dsh-legacy-binding-story
    Scenario: A legacy repository binding remains readable
      Given the repository contains .omp-spec-kit/project.json with schema omp-spec-kit/project-binding@1
      And the user-level store has no entry for this repository
      When a new agent resolves its project
      Then the legacy project is used for context and for PROJECT_REQUIRED guidance
      And the legacy file is not rewritten

  @story:US-3
  Rule: Direct .specs access is blocked before the tool runs
    Actor: Developer relying on hash-checked specification writes
    Goal: Keep specification bytes behind spec_patch
    Benefit: A model cannot bypass review and hashing with read or write tools
    Covers: FR-5
    Outcome: read | Direct reads and searches under .specs are denied
    Outcome: write | Direct writes, edits, and shell commands addressing .specs are denied
    Outcome: pass | Unrelated shell and file calls are unchanged
    ScenarioRef: read | SCEN-dsh-block-read-story
    ScenarioRef: write | SCEN-dsh-block-write-story
    ScenarioRef: pass | SCEN-dsh-pass-shell-story

    @feature5 @AC-5.1 @id:SCEN-dsh-block-read-story
    Scenario: A direct read of .specs is redirected
      Given the session workspace contains .specs/my-spec/spec.md
      When the model calls read, read_image, grep, or a recursive glob on that path
      Then the call is denied with SPEC_READ_REDIRECT
      And the reason names spec_catalog and spec_documents

    @feature5 @AC-5.1 @id:SCEN-dsh-block-write-story
    Scenario: A direct write and a shell command are denied
      Given the same workspace
      When the model writes or edits .specs/my-spec/spec.md
      And a bash or pwsh command mentions .specs
      Then the call is denied with RAW_SPEC_WRITE
      And the reason names spec_patch

    @feature5 @AC-5.1 @id:SCEN-dsh-pass-shell-story
    Scenario: An unrelated command passes
      Given the same workspace
      When the model runs a shell command that does not mention .specs
      Then the gate allows the call unchanged

  @story:US-4
  Rule: The packaged skills name the tools the host actually exposes
    Actor: Model following the bundled guidance
    Goal: Call the correct DSH-qualified tool names
    Benefit: A package upgrade does not leave stale instructions in the home directory
    Covers: FR-6
    Outcome: mapped | Three runtime skills contain prefixed names in metadata and body
    ScenarioRef: mapped | SCEN-dsh-runtime-skills-story

    @feature6 @AC-6.1 @id:SCEN-dsh-runtime-skills-story
    Scenario: Runtime registration maps every raw name
      Given the installed package contains spec-inventory, spec-elicitation, and engineering-anti-bike
      When the skills provider is queried in a DSH session
      Then the three skills are present
      And every spec_* occurrence in their descriptions and bodies is mcp__omp-spec-kit__spec_*

  @story:US-5
  Rule: Setup problems are visible before the first specification call
    Actor: Developer installing or repairing the bundle
    Goal: Understand missing tools, credentials, or project binding
    Benefit: Configuration is repaired without reading host internals
    Covers: FR-7
    Outcome: missing | The doctor names the missing row, credential, or binding
    Outcome: bind | The bind command stores the project outside the repository
    ScenarioRef: missing | SCEN-dsh-doctor-story
    ScenarioRef: bind | SCEN-dsh-bind-story

    @feature7 @AC-7.1 @id:SCEN-dsh-doctor-story
    Scenario: The doctor explains an incomplete setup
      Given the profile has no reachable registry or no credential
      When the user runs /spec-kit-doctor
      Then the report shows the tool count, credential state, workspace, and binding source
      And it names one next action for each missing piece

    @feature7 @AC-7.1 @id:SCEN-dsh-bind-story
    Scenario: The bind command writes only the user-level store
      Given an unbound workspace
      When the user runs /spec-kit-bind owner/project
      Then the binding is stored under ~/.agents/omp-spec-kit/projects.json
      And the workspace gains no binding file

  @story:US-6
  Rule: Maintainers can reproduce the host contract
    Actor: Maintainer preparing a release
    Goal: Prove tool sync, authentication, gate, and project selection without YouTrack
    Benefit: A release claim rests on a repeatable test, not a manual observation
    Covers: FR-8
    Outcome: reproducible | Generated copies and package layout are byte-verified
    Outcome: e2e | A stub registry run proves the installed bundle end to end
    ScenarioRef: reproducible | SCEN-dsh-verify-story
    ScenarioRef: e2e | SCEN-dsh-e2e-story

    @feature8 @AC-8.1 @id:SCEN-dsh-verify-story
    Scenario: The generated bundle is current
      Given the repository source and the installed package
      When the maintainer runs the bundle verifier
      Then the upstream copies match src/ byte-for-byte
      And the patch, exports, and package layout match the declared contract

    @feature8 @AC-8.1 @id:SCEN-dsh-e2e-story
    Scenario: The installed bundle reaches a stub registry
      Given a temporary headless DSH profile and a stub Streamable HTTP registry
      When the probe installs the packed tarball and makes spec calls
      Then nine tools register and the bearer header reaches the stub
      And a direct .specs read is denied
      And a call without project is denied with PROJECT_REQUIRED
      And a call with project succeeds
      And the workspace and git status are unchanged

  @story:US-7
  Rule: A developer receives new stable plugin releases automatically
    Actor: Developer using DeepSeek Harness
    Goal: Receive the latest stable plugin release automatically
    Benefit: The plugin stays current without repeated manual installation
    Covers: FR-9
    Outcome: updated | A newer stable release is installed and settings are preserved
    ScenarioRef: updated | SCEN-dsh-auto-update-story

    @feature9 @AC-9.1 @id:SCEN-dsh-auto-update-story
    Scenario: A stable release updates an installed profile
      Given a headless DSH profile with an older installed plugin and existing user settings
      When a newer stable GitHub release is published
      Then the plugin updates itself without a manual installation
      And the existing user settings remain unchanged
