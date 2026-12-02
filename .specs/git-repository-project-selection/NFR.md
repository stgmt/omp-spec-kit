# Non-functional Requirements

## NFR-SECURITY-1: Credential and tenant isolation

Git identity selection SHALL not transmit or log credentials or local absolute paths. Matching occurs only after authentication and is restricted to the caller's authorized active bindings. An inability to determine or match the current repository SHALL not select another project.
