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

## AC-4.1: Implementation choice remains open
**Given** the owner has not chosen an implementation option
**When** the roadmap is reviewed
**Then** no implementation task or file-change plan claims that an option has been selected