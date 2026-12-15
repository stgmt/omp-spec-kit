@youtrack-visualization
Feature: Tracker shows one governed spec projection
  Context: User Stories
  Cards and views mirror the authoritative specification graph.
  Only TASK status flows back through spec_patch.

  @story:US-1
  Rule: See a task neighborhood
    Actor: task owner
    Goal: the issue panel to show related requirements and acceptance criteria
    Benefit: I can navigate work without leaving the tracker.
    Context: As a task owner, I want the issue panel to show related requirements and acceptance criteria so that I can navigate work without leaving the tracker.

    @feature1 @FR-1 @AC-1.1 @id:SCEN-panel-board
    Scenario: Panel and board use the committed snapshot
      Given a committed SPEC:SYNC-STATE snapshot
      When the panel or board renders
      Then both views use the snapshot
      And neither view rebuilds topology from tracker links

    @feature9 @FR-9 @AC-9.1 @id:SCEN-readable-card
    Scenario: A card preserves source content
      Given any board kind
      When its card is opened
      Then the summary is the human title
      And the description contains body, grouped relations, provenance, hash, and evidence

  @story:US-2
  Rule: See the full corpus
    Actor: planner
    Goal: a full-corpus board with kind filters
    Benefit: I can understand scope and dependencies.
    Context: As a planner, I want a full-corpus board with kind filters so that I can understand scope and dependencies.

    @feature4 @FR-4 @AC-4.1 @id:SCEN-full-corpus
    Scenario: One board read transfers the full corpus
      Given the full corpus scope
      When sync calls spec_graph view board
      Then one complete response supplies all six board kinds and the source fingerprint
      And the committed snapshot has the same fingerprint

  @story:US-3
  Rule: Trust projection identity
    Actor: operator
    Goal: stable SpecId, source hash, and provenance
    Benefit: a card can be traced back to its specification node.
    Context: As an operator, I want stable SpecId, source hash, and provenance so that a card can be traced back to its specification node.

    @feature2 @FR-2 @AC-2.1 @id:SCEN-project-fields
    Scenario: Cards have stable identity and fields
      Given a complete board projection
      When sync creates or updates a card
      Then SpecId, SpecKind, ContentHash, Evidence when available, and native Type are present

    @feature3 @FR-3 @AC-3.1 @id:SCEN-link-types
    Scenario: The projection has exactly nine link types
      Given desired raw kernel edges
      When links are reconciled
      Then only the nine allowed tracker link types are present
      And forward and reverse labels remain truthful

    @feature10 @FR-10 @AC-10.1 @id:SCEN-honest-type
    Scenario: Native type matches node kind
      Given any board kind
      When its card is opened
      Then Type is Task, Feature, Criterion, Scenario, Constraint, or Roadmap according to kind

  @story:US-4
  Rule: Change task state safely
    Actor: reviewer
    Goal: Approve, Verify, and Reopen to update governed task state
    Benefit: tracker actions cannot silently diverge from the specification.
    Context: As a reviewer, I want Approve, Verify, and Reopen to update governed task state so that tracker actions cannot silently diverge from the specification.

    @feature6 @FR-6 @AC-6.1 @id:SCEN-sync-direction
    Scenario: Text is one way and task status is bidirectional
      Given changed specification text and changed TASK state
      When projection and writeback run
      Then specification text flows to YouTrack
      And only TASK status flows back through spec_patch

    @feature7 @FR-7 @AC-7.1 @id:SCEN-buttons-write-back
    Scenario: Task actions are governed
      Given a TASK card
      When Approve is used
      Then the tracker reaches Fixed and spec_patch requests done
      When Verify is used
      Then the tracker reaches Verified and the spec remains done
      When Reopen is used
      Then the tracker reaches Reopened and spec_patch requests todo

  @story:US-5
  Rule: Operate a repairable adapter
    Actor: integration maintainer
    Goal: ports, pure translators, parity checks, and a commit marker
    Benefit: transport failures and tracker drift do not corrupt the last complete read model.
    Context: As an integration maintainer, I want ports, pure translators, parity checks, and a commit marker so that transport failures and tracker drift do not corrupt the last complete read model.

    @feature5 @FR-5 @AC-5.1 @id:SCEN-fingerprint-skip
    Scenario: Equal projection skips writes
      Given a valid marker and equal source fingerprint
      When actual cards and links equal the desired projection
      Then sync performs zero writes
      When a card or link drifts at the same fingerprint
      Then sync repairs the drift

    @feature8 @FR-8 @AC-8.1 @id:SCEN-authoritative
    Scenario: Failure keeps the previous committed read model
      Given a previous valid marker and snapshot
      When card, link, or snapshot publication fails
      Then no partial marker is published
      And the previous snapshot remains visible

    @feature11 @FR-11 @AC-11.1 @id:SCEN-adapter-boundary
    Scenario: The composition root uses ports
      Given a valid BoardProjectionV1
      When sync runs in a fresh process
      Then it performs one complete MCP board read
      And pure translators and tracker ports produce the projection
      And direct kernel imports and duplicate edge maps are absent

    @feature13 @FR-13 @AC-13.1 @id:SCEN-marker-integrity
    Scenario: Only signed markers drive writeback
      Given a pointer issue whose marker was edited or planted without the local signing key
      When the sweep or writeback listener reads committed state
      Then the marker is not honored and the spec corpus wins
      And publishing keeps exactly one canonical pointer issue

  @story:US-6
  Rule: Explore one consistent board
    Actor: user
    Goal: Flow, Cluster, and Lineage views to show the same snapshot
    Benefit: changing a visualization cannot change the meaning of the graph.
    Context: As a user, I want Flow, Cluster, and Lineage views to show the same snapshot so that changing a visualization cannot change the meaning of the graph.

    @feature12 @FR-12 @AC-12.1 @id:SCEN-board-views
    Scenario: Three views show one graph
      Given a committed full-corpus snapshot
      When the user switches between Flow, Cluster, and Lineage
      Then all views show the same nodes and edges
      And kind filters, search, focus, directions, and safe empty states work
