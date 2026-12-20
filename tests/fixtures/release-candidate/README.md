# Cucumber Message fixture

`cucumber-messages.ndjson` is an unmodified real Cucumber Message stream captured by the repository's unfiltered Docker BDD producer. Semantic rejection scenarios mutate parsed envelopes only in memory.

`cucumber-messages.provenance.json` is a closed v2 receipt. `cucumber-messages.inputs.json` lists every content-addressed producer input outside this fixture directory. The fixture loader re-hashes the stream, source manifest, every listed current input, and the aggregate before any release oracle or mutation is used. `parentFixtureSha256` records the prior real stream used by the self-hosting mutation scenarios during capture; it is not relabeled as current output.

| Field | Value |
|---|---|
| Fixture SHA-256 | `959cdce17d644d2fdc920188022242eb2e3fdc3a54072e1d8bfce300ebb95308` |
| Repository base commit | `e1e3f2d260e34d48940c576d812af3be7527822c` |
| Source state | `working-tree-content-addressed` |
| Parent fixture SHA-256 | `74f06cb8fce36c26ac0fedaa51bce94879c55152f995f9753af86b5d40e14526` |
| Source inputs | 598 files; aggregate `2694c2544aaeae5703485a690296ec373595bbe0db669250df614acfd5ff7fde` |
| Source manifest SHA-256 | `f837516cb8e0611c39f5b62fae4738fc4d0abecbce09f561bf05562f513307d2` |
| Docker image digest | `sha256:79d3c592349bc8e1518d9ad82c4a94c81e5081ae2e0a4834cc964f1cb7aab64d` |
| Cucumber version | `@cucumber/cucumber` `13.2.1` |
| Capture command | `bash scripts/docker-bdd.sh` |
| Capture date | `2026-12-20` |
| Executed scenarios | `8` |
| Completed steps | `69` |

Ground truth: the stream contains the six required release contract scenarios and eight executed product-test scenarios in total. Every required pickle has one test case and a complete passing terminal chain; the stream has one final successful `testRunFinished`. The evaluator rejects malformed/meta-only, missing or duplicate chain members, missing non-first outline expansions, retry-only and non-passing evidence with named `CucumberEvidenceError` codes.
