# Acceptance Criteria

## AC-1.1: Vendored skill

**Given** the package and the upstream skill files
**When** the vendored copy is installed
**Then** it contains no instruction to create `GLOSSARY.md` or `docs/adr`, it names the current specification as its write target, and every persistence step is a specification tool call.

## AC-2.1: Receipt binding

**Given** two specifications, one with a receipt and one without
**When** a write is attempted on each
**Then** the specification without a receipt is refused with `GRILL_REQUIRED`, a receipt naming another slug opens nothing, and a receipt whose artifact hash differs is reported as stale.

## AC-3.1: Gate states

**Given** the same specification in four situations
**When** the gate classifies the stage
**Then** no receipt is `not_started`, a receipt without artifacts is `in_progress`, a receipt with at least one term and one decision is `complete`, and changed artifacts after the receipt are `stale`; only `complete` admits a write.

## AC-4.1: Refusal package

**Given** a specification at `not_started`
**When** any write is attempted
**Then** the refusal names the state, the existing artifacts, the missing ones, the human question and the exact next call, and a receipt without `humanConfirmation` is not written.

## AC-NFR-COMPATIBILITY-1.1: No fallback
**Given** the specification tools are unavailable
**When** the interview reaches a term or a decision
**Then** the skill stops and reports the reason, writes no file, and a legacy `GLOSSARY.md` or `docs/adr` never satisfies the gate.

## AC-5.1: Human-readable brief

**Given** a specification with review targets and an owner who does not know the identifiers
**When** the agent prepares the confirmation
**Then** it presents one plain-language line per target with what it says and what changes, a decision without `reviewBrief` is refused with `REVIEW_BRIEF_REQUIRED`, and a brief made only of identifiers is refused as well.

## BDD coverage

```json
{
  "schema": "omp-spec-kit/bdd-coverage@1",
  "outcomes": {
    "vendored": {
      "requirements": [
        "FR-1"
      ],
      "criteria": [
        "AC-1.1"
      ],
      "rule": "US-1",
      "outcome": "vendored",
      "approvedSourceSha256": "86bbebe361320489328f45b6f347392beea03097b4ba4ebe2d98f8acb63b35ce",
      "approvedExamples": [
        {
          "ref": "SCEN-grill-vendored",
          "sha256": "3e18b7e44f029c5e47508cea22a927485bd1f86060c48c248220ce377a9aacab"
        }
      ]
    },
    "receipted": {
      "requirements": [
        "FR-2"
      ],
      "criteria": [
        "AC-2.1"
      ],
      "rule": "US-2",
      "outcome": "receipted",
      "approvedSourceSha256": "a65a0d7d64fa8797a0cd7f8e5a3c8289aed351bf3ae7e5033f539e65547e8b07",
      "approvedExamples": [
        {
          "ref": "SCEN-grill-receipt-required",
          "sha256": "bb4447682ecad7864daa5742ff77f28aedff6eb08145aaf6634cf4d537b58977"
        }
      ]
    },
    "states": {
      "requirements": [
        "FR-3"
      ],
      "criteria": [
        "AC-3.1"
      ],
      "rule": "US-2",
      "outcome": "states",
      "approvedSourceSha256": "5c19304a89964d9541a9713c211faaa32152b4d67bbaf10f69315b197dc0df2c",
      "approvedExamples": [
        {
          "ref": "SCEN-grill-stale",
          "sha256": "362ca89e22d2b6af06ece771ea77db6260cc5148f15fd3b6e3d259ec8a9a72c1"
        }
      ]
    },
    "guided": {
      "requirements": [
        "FR-4"
      ],
      "criteria": [
        "AC-4.1"
      ],
      "rule": "US-3",
      "outcome": "guided",
      "approvedSourceSha256": "9379b328e30a47c8b7469f5141d4ef69431541274bf597e155b117a515b5244f",
      "approvedExamples": [
        {
          "ref": "SCEN-grill-refusal-package",
          "sha256": "c1ed0243b88b66f57f2a29e3fd0ba702b95ddf16c84d5555e5eaac8770bf6235"
        }
      ]
    },
    "briefed": {
      "requirements": [
        "FR-5"
      ],
      "criteria": [
        "AC-5.1"
      ],
      "rule": "US-4",
      "outcome": "briefed",
      "approvedSourceSha256": "ce5110c0efe1ac47ffaa5f85d170c2d357a5e9e2bee88a2353364e3f4543bd50",
      "approvedExamples": [
        {
          "ref": "SCEN-grill-human-brief",
          "sha256": "acf1185773fc1ca1d2c99b2634a3fd72ec80ffd6a7edff2e6653ed65a09dab23"
        }
      ]
    }
  },
  "scopes": {
    "fr-1": {
      "requirements": [
        "FR-1"
      ],
      "outcomes": [
        "vendored"
      ]
    },
    "fr-2": {
      "requirements": [
        "FR-2"
      ],
      "outcomes": [
        "receipted"
      ]
    },
    "fr-3": {
      "requirements": [
        "FR-3"
      ],
      "outcomes": [
        "states"
      ]
    },
    "fr-4": {
      "requirements": [
        "FR-4"
      ],
      "outcomes": [
        "guided"
      ]
    },
    "fr-5": {
      "requirements": [
        "FR-5"
      ],
      "outcomes": [
        "briefed"
      ]
    }
  }
}
```
