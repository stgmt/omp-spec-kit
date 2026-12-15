# Tracker spec-graph viewer

Process-Model: required

The integration projects the authoritative .specs corpus into YouTrack cards and three in-tracker views. YouTrack is never a second source of graph truth. The integration runs as an optional YouTrack connector outside the spec registry core; the registry is unaware of YouTrack and keeps working when the connector or YouTrack is stopped.

## Contract

1. The panel and board consume one committed BoardSnapshotV1 from SPEC:SYNC-STATE.
2. One complete MCP spec_graph board read supplies the desired source projection to sync.
3. Projected identity is SpecId=<specSlug>:<localId>; fields include SpecKind, ContentHash, Evidence, and native Type.
4. Exactly nine tracker link types are allowed: satisfies, satisfied-by, verifies, covers, implements, implemented-by, depends-on, constrains, contains.
5. Sync skips only after read-only parity match; same-fingerprint drift is repaired.
6. Only TASK status writes back through spec_patch.
7. V1 Flow, V2 Cluster, and V3 Lineage use the same full-corpus snapshot.
8. The connector authenticates to the registry with a registry-issued token and uses only its public MCP/HTTP contract; the registry core has no YouTrack configuration, projection hook or YouTrack-specific endpoint.

## Documents

- [Stories](youtrack-visualization-user-stories.feature)
- [Use cases](youtrack-visualization-use-cases.feature)
- [Requirements](REQUIREMENTS.md)
- [Functional requirements](FR.md)
- [Acceptance criteria](ACCEPTANCE_CRITERIA.md)
- [Schema](youtrack-visualization_SCHEMA.md)
- [Process](youtrack-visualization-process.bpmn)
- [Decisions](youtrack-visualization-decisions.dmn)
- [Design and ports](DESIGN.md)
- [Tasks](TASKS.md)
- [Research](RESEARCH.md)
- [Fixtures](FIXTURES.md)
- [File plan](FILE_CHANGES.md)
