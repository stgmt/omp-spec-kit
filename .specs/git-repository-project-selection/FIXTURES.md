# Fixtures

## FIXTURE-1: Two authorized Git repositories

Two temporary repositories A and B have distinguishable specification content and active authorized registry bindings. A second worktree of A shares its effective origin. A third remote has the same owner/name on another host. Fixtures are isolated from the user profile and the live registry.

## FIXTURE-2: Refusal and authorization

Use missing origin, unknown remote, inaccessible project and two active authorized bindings for one repository. No failure may silently select a tenant default or register a project.
