# Requirements

## Product requirements

- Diagnose an unknown project with a clear unregistered message, the caller's allowed projects and exactly one next action.
- Allow an authorized principal to register a project through the tool, checking role before any remote access and making repeated registration idempotent.
- Bootstrap the first specification after registration through the scaffold path with no operator step.
- Diagnose missing or rejected credentials by naming the repair without exposing the credential value in any field, log or audit record.
- Refuse every registry-less fallback from a local working tree.
- Authorize registration, diagnosis and bootstrap with a registry-issued principal token and grants, independent of YouTrack and its connector.
