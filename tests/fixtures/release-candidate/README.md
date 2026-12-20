# Cucumber Message fixture

`cucumber-messages.ndjson` is an unmodified real Cucumber Message stream captured by the repository's unfiltered Docker BDD producer. Semantic rejection scenarios mutate parsed envelopes only in memory.

`cucumber-messages.provenance.json` is a closed v2 receipt. `cucumber-messages.inputs.json` lists every content-addressed producer input outside this fixture directory. The fixture loader re-hashes the stream, source manifest, every listed current input, and the aggregate before any release oracle or mutation is used. `parentFixtureSha256` records the prior real stream used by the self-hosting mutation scenarios during capture; it is not relabeled as current output.

| Field | Value |
|---|---|
| Fixture SHA-256 | `a29cde141e3a34ccf5faf15bd46118732cb18d7064ef4a317a3d36f3c9400552` |
| Repository base commit | `34df8b6d9e4dab03fb7c3bcaee729d29a63823b6` |
| Source state | `working-tree-content-addressed` |
| Parent fixture SHA-256 | `74f06cb8fce36c26ac0fedaa51bce94879c55152f995f9753af86b5d40e14526` |
| Source inputs | 613 files; aggregate `38a7a5b59304b5b8546a55389e089d4e008a95f86c5aacd357959a687b2ef19e` |
| Source manifest SHA-256 | `f8594dfa2288fa784bad5e51ddf3efeb624774aff1e0a6b571be6a5e26d8d6eb` |
| Docker image digest | `sha256:43ce3eeb179bedbcc98164bb84b02924012ec7211b4a88a2e12a103cf4af45f6` |
| Cucumber version | `@cucumber/cucumber` `13.2.1` |
| Capture command | `bash scripts/docker-bdd.sh` |
| Capture date | `2026-12-20` |
| Executed scenarios | `8` |
| Completed steps | `69` |

Ground truth: the stream contains the six required release contract scenarios and eight executed product-test scenarios in total. Every required pickle has one test case and a complete passing terminal chain; the stream has one final successful `testRunFinished`. The evaluator rejects malformed/meta-only, missing or duplicate chain members, missing non-first outline expansions, retry-only and non-passing evidence with named `CucumberEvidenceError` codes.
