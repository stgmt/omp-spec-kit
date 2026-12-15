Feature: Use Cases

  @case:UC-1 @story:US-1
  Rule: Install and provision
    Actor: YouTrack administrator.
    Boundary: YouTrack Spec Service
    Trigger: An administrator installs the Spec Graph app
    Precondition: YouTrack and the release package are available
    Success: The shared Spec Stack dashboard opens for a non-admin user
    Step: install | Install the release, configure serviceUrl and serviceBridgeToken, attach the project, provision the dashboard and open it
    Context: 1. Install the release package through the UI or the official CLI.
    2. Configure `serviceUrl` and `serviceBridgeToken`; attach the app to the project.
    3. Provision `Spec Stack` with one full-width `spec-board` widget.
    4. Share the dashboard with `All Users`.
    5. Open the dashboard as a non-admin user and verify the board or an honest empty state.

  @case:UC-2 @story:US-2
  Rule: Fresh vs upgrade
    Actor: administrator or returning user.
    Boundary: YouTrack project and dashboard
    Trigger: Fresh install or upgrade/reinstall
    Precondition: The app is installed or upgraded in a project
    Success: Fresh shows empty state; upgrade preserves corpus, dashboard, settings and marker
    Step: install | Open the project after install or upgrade and inspect the state
    Context: Fresh project: no .specs corpus, no cards, no valid specs; dashboard empty state; optional demo button.
    - Upgrade/reinstall: existing corpus and cards are reprojected; settings, dashboard, share, and marker are preserved; no duplicate dashboard.

  @case:UC-3 @story:US-3
  Rule: Delete the demo
    Actor: owner or writer.
    Boundary: Demo specification and its cards
    Trigger: Owner or writer deletes the demo
    Precondition: The demo specification exists
    Success: Demo source, cards, links and snapshot nodes are removed; other specs stay
    Step: delete | Confirm deletion of the demo entity or the whole demo spec
    Context: 1. Open the demo spec or entity.
    2. Confirm deletion.
    3. The service removes the source, cards, links, and snapshot nodes; the board returns to its real state.
    4. A reader is refused; an audit record is written.

  @case:UC-4 @story:US-4
  Rule: Agent setup warning
    Actor: coding agent session.
    Boundary: Coding-agent session-start hook
    Trigger: Agent session starts with the plugin installed
    Precondition: Plugin is installed without corpus or MCP/registry configuration
    Success: One bounded warning with a concrete next action; work is not blocked
    Step: warn | Check configuration and emit one bounded warning; stay silent when configured
    Context: 1. The plugin is installed in a project.
    2. The session-start diagnostic finds no corpus or missing MCP/registry configuration.
    3. The hook injects one bounded warning with a concrete next action; work is not blocked.
    4. When configuration is complete, no warning is emitted.
