# Cucumber Message fixture

`cucumber-messages.ndjson` is an unmodified real Cucumber Message stream captured by the repository's unfiltered Docker BDD producer. Semantic rejection scenarios mutate parsed envelopes only in memory.

`cucumber-messages.provenance.json` is a closed v2 receipt. `cucumber-messages.inputs.json` lists every content-addressed producer input outside this fixture directory. The fixture loader re-hashes the stream, source manifest, every listed current input, and the aggregate before any release oracle or mutation is used. `parentFixtureSha256` records the prior real stream used by the self-hosting mutation scenarios during capture; it is not relabeled as current output.

| Field | Value |
|---|---|
| Fixture SHA-256 | `511ab9546d0543760165dd5a64fadc4c74dd9cf7214e2901deb349186f02f9e0` |
| Repository base commit | `002e9aa9158d5d2ccea06c71d977c30e39602e07` |
| Source state | `working-tree-content-addressed` |
| Parent fixture SHA-256 | `852193eededc330d01147f68ad181cbfb4560ce52d1924cba72226bd83ddb479` |
| Source inputs | 599 files; aggregate `1eb75156c6f271f66271413f95a0b0588b0a210a65ae03d146061e9f4324210b` |
| Source manifest SHA-256 | `5e3162a760de3d008cae1f4acd0b96e6980cf50f91822bdd4b48ca419c71e592` |
| Docker image digest | `sha256:d50f9386bfb2bec95b831aedf6d007d76e3baa36787c4cd2cd666ebbfe478984` |
| Cucumber version | `@cucumber/cucumber` `13.2.1` |
| Capture command | `bash scripts/docker-bdd.sh` |
| Capture date | `2026-12-11` |
| Executed scenarios | `8` |
| Completed steps | `69` |

Ground truth: the stream contains the six required release contract scenarios and eight executed product-test scenarios in total. Every required pickle has one test case and a complete passing terminal chain; the stream has one final successful `testRunFinished`. The evaluator rejects malformed/meta-only, missing or duplicate chain members, missing non-first outline expansions, retry-only and non-passing evidence with named `CucumberEvidenceError` codes.
