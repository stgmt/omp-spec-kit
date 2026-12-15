Feature: YouTrack Spec Graph delivery and setup
  Context: User Stories
  The release delivers the app, the shared Spec Stack dashboard, and setup help.
  Fresh installs are empty; upgrades preserve existing specs; the demo is opt-in and deletable.

  @story:US-1
  Rule: Admin installs a working board
    Actor: YouTrack administrator
    Goal: to install the Spec Graph app and end with a shared dashboard
    Benefit: users see the specification graph without reading repository files.
    Independent Test: Clean YouTrack, install the release ZIP or CLI, configure the service, attach the project, provision the dashboard, and open it as a non-admin user.
    Context: As a YouTrack administrator, I want to install the Spec Graph app and end with a shared dashboard, so that users see the specification graph without reading repository files.
    **Independent Test:** Clean YouTrack, install the release ZIP or CLI, configure the service, attach the project, provision the dashboard, and open it as a non-admin user.

    @installation @placement @id:SCEN-delivery-placement
    Scenario: Fresh install keeps the main navigation clean
      Given the spec-graph-app ZIP is installed through Administration -> Apps
      When an administrator opens Administration -> Integrations
      Then Spec Service is listed there
      And no widget declares MAIN_MENU_ITEM
      And the main left navigation contains no Spec Graph item
      And the issue view contains no Open Spec Service link

    @setup @health @id:SCEN-delivery-health
    Scenario: The setup page explains what is missing before settings exist
      Given the app is installed without serviceUrl and serviceBridgeToken
      When the administrator opens the Spec Service page
      Then the Health panel renders before any service call
      And it names the missing settings and the next action
      And it offers Provision dashboard

    @dashboard @second-user @id:SCEN-delivery-second-user
    Scenario: A second user sees the shared Spec Stack dashboard
      Given the Spec Stack dashboard is provisioned with one spec-board widget
      And readSharingSettings includes All Users
      When a non-admin user signs in and opens Spec Stack
      Then the Spec Board renders committed snapshot nodes

  @story:US-2
  Rule: User starts clean or upgrades safely
    Actor: project member
    Goal: a fresh install to show no valid specs and an explicit demo, while an upgrade keeps my existing specs
    Benefit: the product never invents or loses a corpus.
    Independent Test: Fresh project shows zero valid specs; an existing project upgraded in place keeps its cards and board.
    Context: As a project member, I want a fresh install to show no valid specs and an explicit demo, while an upgrade keeps my existing specs, so that the product never invents or loses a corpus.
    **Independent Test:** Fresh project shows zero valid specs; an existing project upgraded in place keeps its cards and board.

    @upgrade @id:SCEN-delivery-upgrade
    Scenario: Reinstalling the app preserves specs and the dashboard
      Given an existing corpus and a provisioned Spec Stack dashboard
      When the same app ZIP is installed again
      Then the app id and version are unchanged
      And the spec catalog is unchanged
      And the dashboard keeps its spec-board widget without a duplicate

  @story:US-3
  Rule: User removes the demo
    Actor: user who loaded the demo
    Goal: to delete the demo spec or individual demo entities
    Benefit: my dashboard returns to its real state.
    Independent Test: Delete one entity and then the whole demo spec; source, cards, links, and snapshot nodes disappear without orphan cards.
    Context: As a user who loaded the demo, I want to delete the demo spec or individual demo entities, so that my dashboard returns to its real state.
    **Independent Test:** Delete one entity and then the whole demo spec; source, cards, links, and snapshot nodes disappear without orphan cards.

    @demo @delete @id:SCEN-delivery-demo
    Scenario: The opt-in demo can be loaded and deleted
      Given the explicit demo action runs
      Then one demo spec contains 1-2 instances of every entity kind
      When the owner deletes the demo spec
      Then all demo cards and snapshot nodes are removed
      And the other specs are untouched

  @story:US-4
  Rule: Agent warns about missing setup
    Actor: coding agent user
    Goal: a bounded warning when the spec plugin is installed but the project or MCP endpoint is not configured
    Benefit: I can fix setup before guessing.
    Independent Test: A fresh plugin project emits one non-blocking warning; a configured project emits none.
    Context: As a coding agent user, I want a bounded warning when the spec plugin is installed but the project or MCP endpoint is not configured, so that I can fix setup before guessing.
    **Independent Test:** A fresh plugin project emits one non-blocking warning; a configured project emits none.

    @agent @warning @id:SCEN-delivery-agent-warning
    Scenario: The coding agent warns once when the plugin is unconfigured
      Given the plugin is installed without a corpus or MCP configuration
      When a session starts
      Then one bounded warning names the next action
      And it does not block and contains no secrets
      And a configured project stays silent

