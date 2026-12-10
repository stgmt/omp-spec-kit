# Non-Functional Requirements

## NFR-COMPATIBILITY-1: No file fallback and no legacy format

The vendored skill SHALL write only through the specification tools. When the tools are unavailable it SHALL stop and report the reason instead of creating a file, a directory or a Markdown glossary. Legacy artefacts (`GLOSSARY.md`, `docs/adr/`, `GLOSSARY-MAP.md`) SHALL NOT be read as evidence for the gate.

**Acceptance:** [AC-NFR-COMPATIBILITY-1.1](ACCEPTANCE_CRITERIA.md#ac-nfr-compatibility-11-no-fallback)
