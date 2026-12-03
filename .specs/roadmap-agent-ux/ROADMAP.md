# Roadmap: Agent UX across coding harnesses

> **Profile: roadmap**

## Authored narrative

This parent specification tracks the user-facing workflow shared by supported coding agents. It keeps domain ownership and cross-spec traceability in one place while each child specification remains authoritative for its own requirements.

### Phase 1: User-level harness setup
Make the shared workflow available in detected user harnesses, keep generated setup outside project checkouts, preserve unrelated settings, and report verified capabilities. Child: Agent UX: User-level harness setup (agent-harness-user-setup).

### Phase 2: Spec-backed work and path scope
Route specification discovery and authoring through MCP; use the active specification's explicit FILE_CHANGES path set for scoped writes; block and explain unsupported paths. Child: Agent UX: User-level harness setup (agent-harness-user-setup). Supporting specs: git-repository-project-selection and spec-mcp-access-gate.

### Phase 3: Safe specification creation
For first creation of a canonical spec document, elicit missing decisions and direct the agent through the supported authoring workflow. Child: Agent UX: Specification elicitation guard (agent-ux-elicitation-guard).

Implementation sequencing and module layout remain undecided pending the owner's selection of an implementation option.

## Auto-assembled items

<!-- roadmap:auto:start -->
<!-- roadmap:auto:end -->