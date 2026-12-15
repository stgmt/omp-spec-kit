Feature: Use Cases

  @case:UC-1 @story:US-1
  Rule: Read a task neighborhood
    Actor: Task owner
    Boundary: YouTrack issue panel and committed snapshot
    Trigger: Opening the issue panel
    Precondition: A committed SPEC:SYNC-STATE snapshot exists
    Success: Related requirements and acceptance criteria are shown with click-through
    Step: read | Load the committed snapshot and show outgoing and incoming neighbors
    Context: An issue panel loads the committed snapshot, finds the task by SpecId, and shows its outgoing and incoming neighbors with click-through. It does not query tracker links to rebuild the graph.

  @case:UC-2 @story:US-5
  Rule: Synchronize the corpus
    Actor: Projection adapter
    Boundary: MCP spec_graph board and YouTrack tracker
    Trigger: A synchronization run starts
    Precondition: The registry is reachable and the full corpus scope is available
    Success: Cards, links and the marker match one complete board projection
    Step: sync | Read one board projection, validate, translate, compare and commit the marker last
    Context: The composition root asks MCP spec_graph view board for the full corpus once, validates the response, translates cards and links, compares actual tracker state, and commits a snapshot marker last. A valid equal projection returns skipped with zero writes.

  @case:UC-3 @story:US-5
  Rule: Repair tracker drift
    Actor: Projection adapter
    Boundary: YouTrack tracker and committed snapshot
    Trigger: Source fingerprint is unchanged while a card or link differs
    Precondition: A valid marker and source fingerprint exist
    Success: The projection is repaired and the marker republished with a new projection digest
    Step: repair | Run read-only parity, repair differing cards or links and republish the marker
    Context: A source fingerprint is unchanged but a card or link differs. Read-only parity detects the difference, the adapter repairs the projection, and the marker is republished with the same source fingerprint and a new projection digest.

  @case:UC-4 @story:US-4
  Rule: Write back task status
    Actor: Reviewer
    Boundary: YouTrack TASK card and spec_patch
    Trigger: Approve, Verify or Reopen is clicked on a TASK card
    Precondition: The card has a valid TASK SpecId
    Success: Tracker state and specification TASK status stay in agreement
    Step: write | Validate card identity and transition, change tracker state and call spec_patch when required
    Context: A user clicks Approve, Verify, or Reopen on a TASK card. The workflow validates the card identity and transition, changes the tracker state, and calls spec_patch for the corresponding TASK status when required.

  @case:UC-5 @story:US-6
  Rule: Explore three board views
    Actor: User
    Boundary: Spec Stack dashboard
    Trigger: Switching between V1 Flow, V2 Cluster and V3 Lineage
    Precondition: A committed full-corpus snapshot exists
    Success: All views show the same nodes and edges with independent filters and direction labels
    Step: view | Render the selected view from the same committed snapshot
    Context: A user switches between V1 Flow, V2 Cluster, and V3 Lineage. Each view reads the same committed snapshot and full corpus. Filters change visibility only; they never change the source edge set. V3 labels outgoing and incoming relations separately.

  @case:UC-6 @story:US-5
  Rule: Survive a failed sync
    Actor: Projection adapter
    Boundary: YouTrack tracker and committed snapshot
    Trigger: Card or link reconciliation fails
    Precondition: A previous complete snapshot is visible
    Success: No new partial snapshot or marker is published and the previous snapshot stays visible
    Step: recover | Abort publication and let the next run repair from the same source projection
    Context: Card or link reconciliation fails. The adapter does not publish a new snapshot or marker. Readers continue to see the previous complete snapshot, and the next run can repair from the same source projection.
