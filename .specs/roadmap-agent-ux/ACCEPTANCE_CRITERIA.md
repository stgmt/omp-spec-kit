# Acceptance Criteria

Status: DRAFT

## AC-1.1: Harness setup child is traceable
**Given** the roadmap parent and the harness-setup child exist
**When** the specification graph is queried
**Then** Phase 1 scenarios resolve to the intended agent-harness-user-setup FRs
**And** the user-level project-selection dependency is visible as a supporting reference

## AC-2.1: Spec workflow and scope are traceable
**Given** the roadmap parent and access/routing specifications exist
**When** Phase 2 scenarios resolve
**Then** they reference the harness-setup MCP and write-scope requirements
**And** existing spec-mcp-access-gate and git-repository-project-selection requirements remain separately owned

## AC-3.1: Elicitation remains a separate child
**Given** agent-ux-elicitation-guard is a child of the Agent UX roadmap
**When** Phase 3 is traversed
**Then** its FR-1 through FR-7 are directly reachable
**And** the roadmap does not duplicate or rewrite the legacy child content

## AC-4.1: Shared policy and thin adapters are selected
**Given** the owner selected the shared-policy recommendation
**When** the Agent UX implementation shape is reviewed
**Then** one shared module owns write-scope decisions and host adapters translate native events and responses
**And** the design preserves user-level installation, MCP-only specification access, and the existing .specs guard

## AC-4.2: Child display name preserves the public slug
**Given** the user-level harness setup child is already referenced by its registry slug
**When** the Agent UX catalog is presented
**Then** the child keeps slug agent-harness-user-setup and displays as Agent UX: User-level harness setup
**And** the roadmap traces to the existing child without creating or migrating a duplicate
