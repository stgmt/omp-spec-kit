# Cucumber Message fixture

`cucumber-messages.ndjson` is an unmodified real Cucumber Message stream captured by the repository's unfiltered Docker BDD producer. Semantic rejection scenarios mutate parsed envelopes only in memory.

`cucumber-messages.provenance.json` is a closed v2 receipt. `cucumber-messages.inputs.json` lists every content-addressed producer input outside this fixture directory. The fixture loader re-hashes the stream, source manifest, every listed current input, and the aggregate before any release oracle or mutation is used. `parentFixtureSha256` records the prior real stream used by the self-hosting mutation scenarios during capture; it is not relabeled as current output.

| Field | Value |
|---|---|
| Fixture SHA-256 | `864b025cfecdafb7e89a38fc97a45092ed99ef2655f0f746376888707ae2302e` |
| Repository base commit | `2b82de5ad0c5959cca487ea153dc7e40eaf00ffa` |
| Source state | `working-tree-content-addressed` |
| Parent fixture SHA-256 | `4087200e8b5526d0356ff4e599a1a7287607f0d085ccde9c03efbcd3469a1ea9` |
| Source inputs | 595 files; aggregate `ff9e5338886c13797b3dfac79265cb644a784f161c75417ed0924a28029340a8` |
| Source manifest SHA-256 | `44a8616df2bf76535465d3e0a686cdb294234cd5f449359d423b050328d08b79` |
| Docker image digest | `sha256:989310e7ff0b5b55ee279ca086df480efe8cd6c31404e3ca9716943e5dfa503c` |
| Cucumber version | `@cucumber/cucumber` `13.2.1` |
| Capture command | `bash scripts/docker-bdd.sh` |
| Capture date | `2026-12-10` |
| Executed scenarios | `8` |
| Completed steps | `69` |

Ground truth: the stream contains the six required release contract scenarios and eight executed product-test scenarios in total. Every required pickle has one test case and a complete passing terminal chain; the stream has one final successful `testRunFinished`. The evaluator rejects malformed/meta-only, missing or duplicate chain members, missing non-first outline expansions, retry-only and non-passing evidence with named `CucumberEvidenceError` codes.
