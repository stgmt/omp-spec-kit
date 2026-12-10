# Grill stage

Status: DRAFT

Process-Model: exempt — this specification governs the interview that precedes any process model; it does not model a business process of its own.

The interview is the first stage of the process-model pipeline and the only door into it. This specification owns that stage: the vendored skill, the receipt that proves the interview happened for this exact specification, and the gate that refuses every write while that proof is missing or stale.

## Boundary

In scope: vendoring and patching the three skill files, the receipt bound to the specification slug, the four gate states, the refusal package handed to the calling agent, and the human confirmation recorded with the receipt.

Out of scope: the brief, the model, decisions, compilation and the viewer — those belong to `bpmn-process-model`, which references this stage instead of restating it.

## Semantic reviews

```json
{
  "schema": "omp-spec-kit/semantic-reviews@1",
  "scopes": {
    "3a4db16fef4cb3a7705565ac293fb3eff85447fe470c0b17158dd1dd5492fc40": {
      "scope": {
        "project": "stgmt/omp-spec-kit",
        "spec": "grill-stage",
        "topic": null
      },
      "reviews": {
        "grill-stage:AC-1.1": {
          "sha256": "1e89e39382c7ef08e780e896fc5d22231e474dd3f5a94e63e2f6e0f670595963",
          "decision": "accept",
          "reason": "Owner confirmed the readable line for this target in the session.",
          "reviewer": "dd839272e818992de506bc052b018fae9558f6aa15e9aefe50592c34d77b5db8"
        },
        "grill-stage:AC-2.1": {
          "sha256": "eb5ef1a55df3f58703b52f33041d87c91383bc78338b61caa568c599770a3923",
          "decision": "accept",
          "reason": "Owner confirmed the readable line for this target in the session.",
          "reviewer": "dd839272e818992de506bc052b018fae9558f6aa15e9aefe50592c34d77b5db8"
        },
        "grill-stage:AC-3.1": {
          "sha256": "2a34bb7129afc5754dd1b01d7d66aa23e71ffec75744997d3aac3e12dd2aa187",
          "decision": "accept",
          "reason": "Owner confirmed the readable line for this target in the session.",
          "reviewer": "dd839272e818992de506bc052b018fae9558f6aa15e9aefe50592c34d77b5db8"
        },
        "grill-stage:AC-4.1": {
          "sha256": "265b423d7236b18561b9a32e14f1a8547ddc4169b1f56e3b38d400fec788983f",
          "decision": "accept",
          "reason": "Owner confirmed the readable line for this target in the session.",
          "reviewer": "dd839272e818992de506bc052b018fae9558f6aa15e9aefe50592c34d77b5db8"
        },
        "grill-stage:AC-5.1": {
          "sha256": "a130328c93fed4f44fabf5c7f2036c38d5188640750e9237d4195392ab0f0150",
          "decision": "accept",
          "reason": "Owner confirmed the readable line for this target in the session.",
          "reviewer": "dd839272e818992de506bc052b018fae9558f6aa15e9aefe50592c34d77b5db8"
        },
        "grill-stage:AC-NFR-COMPATIBILITY-1.1": {
          "sha256": "d8c58c3e16a34044a1ad19fa7ff2bf50f46c30fd1771ae22a08841bc3f896eb7",
          "decision": "accept",
          "reason": "Owner confirmed the readable line for this target in the session.",
          "reviewer": "dd839272e818992de506bc052b018fae9558f6aa15e9aefe50592c34d77b5db8"
        },
        "grill-stage:DOC:ACCEPTANCE_CRITERIA.md": {
          "sha256": "e3efc5b17cb6d1a9bce6f692e7b10d275ddb3dd244b034b8e38aa95d3e0f17b5",
          "decision": "accept",
          "reason": "Owner confirmed the readable line for this target in the session.",
          "reviewer": "dd839272e818992de506bc052b018fae9558f6aa15e9aefe50592c34d77b5db8"
        },
        "grill-stage:DOC:DESIGN.md": {
          "sha256": "b0a41c56ce7cf06bd89a8477bb81a822597c54995bc7b595b3595f439592607d",
          "decision": "accept",
          "reason": "Owner confirmed the readable line for this target in the session.",
          "reviewer": "dd839272e818992de506bc052b018fae9558f6aa15e9aefe50592c34d77b5db8"
        },
        "grill-stage:DOC:FR.md": {
          "sha256": "3a1e036445cb9af3e6b87343aff90fdfdd56e98f5bde85394cce21d26de1049e",
          "decision": "accept",
          "reason": "Owner confirmed the readable line for this target in the session.",
          "reviewer": "dd839272e818992de506bc052b018fae9558f6aa15e9aefe50592c34d77b5db8"
        },
        "grill-stage:DOC:GLOSSARY.yaml": {
          "sha256": "5a00256f54e68317626a0e771d6318058dd1d92cc5ac93f6e21fed59d7375884",
          "decision": "accept",
          "reason": "Owner confirmed the readable line for this target in the session.",
          "reviewer": "dd839272e818992de506bc052b018fae9558f6aa15e9aefe50592c34d77b5db8"
        },
        "grill-stage:DOC:grill-stage_SCHEMA.md": {
          "sha256": "8048cefba658f024324e943fd1b0bcf28b38ffecce0a81afc0ac4e093a632f92",
          "decision": "accept",
          "reason": "Owner confirmed the readable line for this target in the session.",
          "reviewer": "dd839272e818992de506bc052b018fae9558f6aa15e9aefe50592c34d77b5db8"
        },
        "grill-stage:DOC:grill-stage-use-cases.feature": {
          "sha256": "022327abdee61abfb8a176a4f603d109327547e54de1925190d2b6a17556ab09",
          "decision": "accept",
          "reason": "Owner confirmed the readable line for this target in the session.",
          "reviewer": "dd839272e818992de506bc052b018fae9558f6aa15e9aefe50592c34d77b5db8"
        },
        "grill-stage:DOC:grill-stage-user-stories.feature": {
          "sha256": "9b0f8f97817871e356f9327579714d5abba7e05b2547ee1f7027933a0a9b6cb5",
          "decision": "accept",
          "reason": "Owner confirmed the readable line for this target in the session.",
          "reviewer": "dd839272e818992de506bc052b018fae9558f6aa15e9aefe50592c34d77b5db8"
        },
        "grill-stage:DOC:NFR.md": {
          "sha256": "b3012cf6872d8021677d42f0acd7d2a29f7cbd402b2be05327ed629654690de2",
          "decision": "accept",
          "reason": "Owner confirmed the readable line for this target in the session.",
          "reviewer": "dd839272e818992de506bc052b018fae9558f6aa15e9aefe50592c34d77b5db8"
        },
        "grill-stage:DOC:PROCESS_BRIEF.yaml": {
          "sha256": "14617a67bc0d53b0074dc351b17f9481efe608e1a5eb8efb4afa794e14d5a32c",
          "decision": "accept",
          "reason": "Owner confirmed the readable line for this target in the session.",
          "reviewer": "dd839272e818992de506bc052b018fae9558f6aa15e9aefe50592c34d77b5db8"
        },
        "grill-stage:DOC:README.md": {
          "sha256": "467a28da2f31a90f09207fe34b8327d99f2eb5282c69330fc7e06fc9db57b8f9",
          "decision": "accept",
          "reason": "Owner confirmed the readable line for this target in the session.",
          "reviewer": "dd839272e818992de506bc052b018fae9558f6aa15e9aefe50592c34d77b5db8"
        },
        "grill-stage:DOC:REQUIREMENTS.md": {
          "sha256": "fe036b5d4e7322e52f1f8c890837f035e152074e202e54a20108fef53b6d9ccc",
          "decision": "accept",
          "reason": "Owner confirmed the readable line for this target in the session.",
          "reviewer": "dd839272e818992de506bc052b018fae9558f6aa15e9aefe50592c34d77b5db8"
        },
        "grill-stage:FR-1": {
          "sha256": "ff72e4796b6272100fe0b95444191ac6c6f915dcbe149dc152ef0e7cf73066b7",
          "decision": "accept",
          "reason": "Owner confirmed the readable line for this target in the session.",
          "reviewer": "dd839272e818992de506bc052b018fae9558f6aa15e9aefe50592c34d77b5db8"
        },
        "grill-stage:FR-2": {
          "sha256": "2727265c9c785b94a97b737c424692e01aaff08912d87616e5cb4a7553bf3698",
          "decision": "accept",
          "reason": "Owner confirmed the readable line for this target in the session.",
          "reviewer": "dd839272e818992de506bc052b018fae9558f6aa15e9aefe50592c34d77b5db8"
        },
        "grill-stage:FR-3": {
          "sha256": "ea62cf1095e35c6fc1e6f419c9ff85e56fdbd3bdb4d4cd67d108f72e46bb16f0",
          "decision": "accept",
          "reason": "Owner confirmed the readable line for this target in the session.",
          "reviewer": "dd839272e818992de506bc052b018fae9558f6aa15e9aefe50592c34d77b5db8"
        },
        "grill-stage:FR-4": {
          "sha256": "1e8c8887509dd63f7902be90794bb3d0e581fdff7a7def41f60fe994c32884d5",
          "decision": "accept",
          "reason": "Owner confirmed the readable line for this target in the session.",
          "reviewer": "dd839272e818992de506bc052b018fae9558f6aa15e9aefe50592c34d77b5db8"
        },
        "grill-stage:FR-5": {
          "sha256": "6f399453014ad895a83895ea6c0b895a59bf90f4a620c8698fca7f36b10c8e24",
          "decision": "accept",
          "reason": "Owner confirmed the readable line for this target in the session.",
          "reviewer": "dd839272e818992de506bc052b018fae9558f6aa15e9aefe50592c34d77b5db8"
        },
        "grill-stage:NFR-COMPATIBILITY-1": {
          "sha256": "fb614228c111f47a0cb07df9edf29aa35ebd9ba9f32ae27265adfb80965c52a7",
          "decision": "accept",
          "reason": "Owner confirmed the readable line for this target in the session.",
          "reviewer": "dd839272e818992de506bc052b018fae9558f6aa15e9aefe50592c34d77b5db8"
        },
        "grill-stage:SCEN-grill-human-brief": {
          "sha256": "4c2ccfe4f68af07b1ef6fffbc452970b13eb144e49246ba89fbb3ac567deeee8",
          "decision": "accept",
          "reason": "Owner confirmed the readable line for this target in the session.",
          "reviewer": "dd839272e818992de506bc052b018fae9558f6aa15e9aefe50592c34d77b5db8"
        },
        "grill-stage:SCEN-grill-receipt-required": {
          "sha256": "9142ed119337b8ebe1fd3b9035fcefa12e2ff6748ddd684ebc1adae44f8db915",
          "decision": "accept",
          "reason": "Owner confirmed the readable line for this target in the session.",
          "reviewer": "dd839272e818992de506bc052b018fae9558f6aa15e9aefe50592c34d77b5db8"
        },
        "grill-stage:SCEN-grill-refusal-package": {
          "sha256": "2b90186134acfe837169037928947eb3002de97e97251e7f7251c4aee1b8acd3",
          "decision": "accept",
          "reason": "Owner confirmed the readable line for this target in the session.",
          "reviewer": "dd839272e818992de506bc052b018fae9558f6aa15e9aefe50592c34d77b5db8"
        },
        "grill-stage:SCEN-grill-stale": {
          "sha256": "e3a070e655e33f45a182bce24a79ceaf643f8a01c879b798af9f87fc743a1e04",
          "decision": "accept",
          "reason": "Owner confirmed the readable line for this target in the session.",
          "reviewer": "dd839272e818992de506bc052b018fae9558f6aa15e9aefe50592c34d77b5db8"
        },
        "grill-stage:SCEN-grill-vendored": {
          "sha256": "6597535399f606257c8ed6efc56231126ed0a0cc19afae3467e70c31a95ba1fb",
          "decision": "accept",
          "reason": "Owner confirmed the readable line for this target in the session.",
          "reviewer": "dd839272e818992de506bc052b018fae9558f6aa15e9aefe50592c34d77b5db8"
        },
        "grill-stage:SCHEMA-1": {
          "sha256": "d02ea10581f76b9160dc71b5efb6a0b2c4a2e11e7b2e0623c3213231394fbd83",
          "decision": "accept",
          "reason": "Owner confirmed the readable line for this target in the session.",
          "reviewer": "dd839272e818992de506bc052b018fae9558f6aa15e9aefe50592c34d77b5db8"
        },
        "grill-stage:SCHEMA-2": {
          "sha256": "7a89ea5cc43b1e6a01b0a073ff5ed9998105fd7ad76c2e19ad0a8eb144cb85af",
          "decision": "accept",
          "reason": "Owner confirmed the readable line for this target in the session.",
          "reviewer": "dd839272e818992de506bc052b018fae9558f6aa15e9aefe50592c34d77b5db8"
        },
        "grill-stage:SCHEMA-3": {
          "sha256": "ce109dc1db393ca241fdc3a51752a85b552ac8521f2053c09b437683e39664d0",
          "decision": "accept",
          "reason": "Owner confirmed the readable line for this target in the session.",
          "reviewer": "dd839272e818992de506bc052b018fae9558f6aa15e9aefe50592c34d77b5db8"
        },
        "grill-stage:SCHEMA-4": {
          "sha256": "a3f15dec50bd6625bf0dca2d71650e9b8bdb084c7d3c27b517e9262db82eeba0",
          "decision": "accept",
          "reason": "Owner confirmed the readable line for this target in the session.",
          "reviewer": "dd839272e818992de506bc052b018fae9558f6aa15e9aefe50592c34d77b5db8"
        },
        "grill-stage:UC-1": {
          "sha256": "e3394c5188322675c84fabf10924e35343be253d526bca4b0e55a1f6a3d38aae",
          "decision": "accept",
          "reason": "Owner confirmed the readable line for this target in the session.",
          "reviewer": "dd839272e818992de506bc052b018fae9558f6aa15e9aefe50592c34d77b5db8"
        },
        "grill-stage:UC-2": {
          "sha256": "35817a62670b26f831b5ffab50e4a9ec36f48de86615fbc05a2507aedb222dae",
          "decision": "accept",
          "reason": "Owner confirmed the readable line for this target in the session.",
          "reviewer": "dd839272e818992de506bc052b018fae9558f6aa15e9aefe50592c34d77b5db8"
        },
        "grill-stage:US-1": {
          "sha256": "a42521f053e65c853c0c80068bbe66517d2af0e255600924407539063b6fec78",
          "decision": "accept",
          "reason": "Owner confirmed the readable line for this target in the session.",
          "reviewer": "dd839272e818992de506bc052b018fae9558f6aa15e9aefe50592c34d77b5db8"
        },
        "grill-stage:US-2": {
          "sha256": "9ad4c3d80a9e7f3f1e3eb5eb1de47deb0a5c085a370159ccfaa9dd134aeaeff4",
          "decision": "accept",
          "reason": "Owner confirmed the readable line for this target in the session.",
          "reviewer": "dd839272e818992de506bc052b018fae9558f6aa15e9aefe50592c34d77b5db8"
        },
        "grill-stage:US-3": {
          "sha256": "b7376a83595f6d43b7290dbfe6b72bf07b2132a33453e52c8bb4ff177911148f",
          "decision": "accept",
          "reason": "Owner confirmed the readable line for this target in the session.",
          "reviewer": "dd839272e818992de506bc052b018fae9558f6aa15e9aefe50592c34d77b5db8"
        },
        "grill-stage:US-4": {
          "sha256": "e14b3efd8018a3f99c73f681933253786156f5af5f990ae47060869b120cdc81",
          "decision": "accept",
          "reason": "Owner confirmed the readable line for this target in the session.",
          "reviewer": "dd839272e818992de506bc052b018fae9558f6aa15e9aefe50592c34d77b5db8"
        }
      }
    }
  }
}
```
