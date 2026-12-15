# YouTrack Spec Graph delivery and setup

Status: DRAFT

Process-Model: required

This specification owns the **delivery** of the Spec Graph app to YouTrack users and the setup help around it. It does not redefine projection, the registry write path, or the kernel graph.

The release outcome is a working shared **Spec Stack** dashboard, not only a ZIP file. Fresh installs start empty; upgrades preserve existing specs. A demo corpus is an explicit opt-in and can be deleted by the user. The coding agent receives setup warnings through hooks when the plugin is installed but not configured.

The app and its setup flow belong to the optional YouTrack connector outside the registry core. The connector authenticates to the registry with a registry-issued credential; the registry never verifies a YouTrack app bridge and does not depend on YouTrack for delivery or setup.

## Documents

- [Stories](youtrack-spec-delivery-user-stories.feature)
- [Use cases](youtrack-spec-delivery-use-cases.feature)
- [Requirements](REQUIREMENTS.md)
- [Functional requirements](FR.md)
- [Acceptance criteria](ACCEPTANCE_CRITERIA.md)
- [Design](DESIGN.md)
- [Process](youtrack-spec-delivery-process.bpmn)
- [Decisions](youtrack-spec-delivery-decisions.dmn)
- [Tasks](TASKS.md)
- [File changes](FILE_CHANGES.md)
- [Fixtures](FIXTURES.md)
- [Schema](youtrack-spec-delivery_SCHEMA.md)
