# Cucumber Message fixture

`cucumber-messages.ndjson` is an unmodified real Cucumber Message stream captured by the repository's unfiltered Docker BDD producer. Semantic rejection scenarios mutate parsed envelopes only in memory.

`cucumber-messages.provenance.json` is a closed v2 receipt. `cucumber-messages.inputs.json` lists every content-addressed producer input outside this fixture directory. The fixture loader re-hashes the stream, source manifest, every listed current input, and the aggregate before any release oracle or mutation is used. `parentFixtureSha256` records the prior real stream used by the self-hosting mutation scenarios during capture; it is not relabeled as current output.

| Field | Value |
|---|---|
| Fixture SHA-256 | `74f06cb8fce36c26ac0fedaa51bce94879c55152f995f9753af86b5d40e14526` |
| Repository base commit | `0f32612a070cf79c2a7e824e9d55e7805b48305d` |
| Source state | `working-tree-content-addressed` |
| Parent fixture SHA-256 | `6a9e3fe9a4949dc43a669d9bbc270d81476f1b9171c64534b33e2b69ade27012` |
| Source inputs | 760 files; aggregate `4e374f4c1cbfb9fdbc207cb4aa0656e8dd54337cf2dce52585f03677cf4b9f84` |
| Source manifest SHA-256 | `8c9a3cd18117f50a21c0c4e7df492ac6494ea73e3af0df1d63fd85c935aab235` |
| Docker image digest | `sha256:70e5e4a10144745b57e33b69c8bb5613414b7fa447cc953aa1686c0062a0f317` |
| Cucumber version | `@cucumber/cucumber` `13.2.1` |
| Capture command | `bash scripts/docker-bdd.sh` |
| Capture date | `2026-12-16` |
| Executed scenarios | `8` |
| Completed steps | `69` |

Ground truth: the stream contains the six required release contract scenarios and eight executed product-test scenarios in total. Every required pickle has one test case and a complete passing terminal chain; the stream has one final successful `testRunFinished`. The evaluator rejects malformed/meta-only, missing or duplicate chain members, missing non-first outline expansions, retry-only and non-passing evidence with named `CucumberEvidenceError` codes.
