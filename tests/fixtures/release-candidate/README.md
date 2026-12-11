# Cucumber Message fixture

`cucumber-messages.ndjson` is an unmodified real Cucumber Message stream captured by the repository's unfiltered Docker BDD producer. Semantic rejection scenarios mutate parsed envelopes only in memory.

`cucumber-messages.provenance.json` is a closed v2 receipt. `cucumber-messages.inputs.json` lists every content-addressed producer input outside this fixture directory. The fixture loader re-hashes the stream, source manifest, every listed current input, and the aggregate before any release oracle or mutation is used. `parentFixtureSha256` records the prior real stream used by the self-hosting mutation scenarios during capture; it is not relabeled as current output.

| Field | Value |
|---|---|
| Fixture SHA-256 | `852193eededc330d01147f68ad181cbfb4560ce52d1924cba72226bd83ddb479` |
| Repository base commit | `e28f9b37494bc1c535d1e293c29d955ec9714705` |
| Source state | `working-tree-content-addressed` |
| Parent fixture SHA-256 | `51e4417ccdb046783589387bebbe8b6b343ace9c3f47ad2a39eb2af75a980c6a` |
| Source inputs | 599 files; aggregate `41b90bd61a3d25dce66a5e1f9c75d5c24c324a87b6769c585ba980521e5b234e` |
| Source manifest SHA-256 | `508d2ee7a606d1820e32fe5e3093952646c82b91057cfb4129522ad6978d00ff` |
| Docker image digest | `sha256:ebd7f9ea5391b531b8515299b502022e10c6902cee4df1eb23784c68f1767e40` |
| Cucumber version | `@cucumber/cucumber` `13.2.1` |
| Capture command | `bash scripts/docker-bdd.sh` |
| Capture date | `2026-12-11` |
| Executed scenarios | `8` |
| Completed steps | `69` |

Ground truth: the stream contains the six required release contract scenarios and eight executed product-test scenarios in total. Every required pickle has one test case and a complete passing terminal chain; the stream has one final successful `testRunFinished`. The evaluator rejects malformed/meta-only, missing or duplicate chain members, missing non-first outline expansions, retry-only and non-passing evidence with named `CucumberEvidenceError` codes.
