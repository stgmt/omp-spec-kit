# Cucumber Message fixture

`cucumber-messages.ndjson` is an unmodified real Cucumber Message stream captured by the repository's unfiltered Docker BDD producer. Semantic rejection scenarios mutate parsed envelopes only in memory.

`cucumber-messages.provenance.json` is a closed v2 receipt. `cucumber-messages.inputs.json` lists every content-addressed producer input outside this fixture directory. The fixture loader re-hashes the stream, source manifest, every listed current input, and the aggregate before any release oracle or mutation is used. `parentFixtureSha256` records the prior real stream used by the self-hosting mutation scenarios during capture; it is not relabeled as current output.

| Field | Value |
|---|---|
| Fixture SHA-256 | `10f3f9762967793094e30366beee345275368db17f0ba7dcb30d24e05b181de7` |
| Repository base commit | `87f3f09b0274520fcfa9185aa56b12bdcc97cb61` |
| Source state | `working-tree-content-addressed` |
| Parent fixture SHA-256 | `87e2edaa5fa841c63b311882ea1d88a6e244a2d6d803fbea1e816a1cf9d94dcf` |
| Source inputs | 595 files; aggregate `da6f29f53f487a68d6ae61136a17f0a7cd1af9cf0e93f9631b2a8dd38d11584d` |
| Source manifest SHA-256 | `a27676404b4c161d6a45688e86232e0a6f223259c6a0c900e90a14d010692f96` |
| Docker image digest | `sha256:246fa5989e8c64c141ff2132e2b72c17b44c24a8d2fba361f1c36ea769ad77e2` |
| Cucumber version | `@cucumber/cucumber` `13.2.1` |
| Capture command | `bash scripts/docker-bdd.sh` |
| Capture date | `2026-12-10` |
| Executed scenarios | `8` |
| Completed steps | `69` |

Ground truth: the stream contains the six required release contract scenarios and eight executed product-test scenarios in total. Every required pickle has one test case and a complete passing terminal chain; the stream has one final successful `testRunFinished`. The evaluator rejects malformed/meta-only, missing or duplicate chain members, missing non-first outline expansions, retry-only and non-passing evidence with named `CucumberEvidenceError` codes.
