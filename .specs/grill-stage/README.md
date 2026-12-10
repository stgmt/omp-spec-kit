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
          "sha256": "d4174ede95e8c02a9ed733587174e5656b3cd07b8cb7e4c86fd0d30b9bc7679d",
          "decision": "accept",
          "reason": "Owner confirmed the readable line for this target in the session.",
          "reviewer": "dd839272e818992de506bc052b018fae9558f6aa15e9aefe50592c34d77b5db8"
        },
        "grill-stage:DOC:grill-stage-user-stories.feature": {
          "sha256": "9486f6be0c938d1fee48d00f61e6fcaa76baf835dbfaaaa0eb8034ed60ba62a8",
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
          "sha256": "77d5e31f77a05790c985f8eed6aceb4181b32df08bb4bf6dca49595fa948c020",
          "decision": "accept",
          "reason": "Owner confirmed the readable line for this target in the session.",
          "reviewer": "dd839272e818992de506bc052b018fae9558f6aa15e9aefe50592c34d77b5db8"
        },
        "grill-stage:SCEN-grill-receipt-required": {
          "sha256": "87614e4de78bf30c6ef6f9e26f597d92db8373909d219a60626e28e1b311ce17",
          "decision": "accept",
          "reason": "Owner confirmed the readable line for this target in the session.",
          "reviewer": "dd839272e818992de506bc052b018fae9558f6aa15e9aefe50592c34d77b5db8"
        },
        "grill-stage:SCEN-grill-refusal-package": {
          "sha256": "6759257648df3a12549a6ff25366731b7ccca4e8e3b307df2b4e5069b595f3b9",
          "decision": "accept",
          "reason": "Owner confirmed the readable line for this target in the session.",
          "reviewer": "dd839272e818992de506bc052b018fae9558f6aa15e9aefe50592c34d77b5db8"
        },
        "grill-stage:SCEN-grill-stale": {
          "sha256": "a888da866cc1b14eec70b7bfecc6b012ff42563020d65cb967476d890b595298",
          "decision": "accept",
          "reason": "Owner confirmed the readable line for this target in the session.",
          "reviewer": "dd839272e818992de506bc052b018fae9558f6aa15e9aefe50592c34d77b5db8"
        },
        "grill-stage:SCEN-grill-vendored": {
          "sha256": "1cef8ea60797dccb80ac041d2d9370584f45cf3910cc4539f8c1498c53aa3fa2",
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
          "sha256": "981876169663d721b1a8ab3a7b1a3d0c0a911808e003325e1364e6329450aee7",
          "decision": "accept",
          "reason": "Owner confirmed the readable line for this target in the session.",
          "reviewer": "dd839272e818992de506bc052b018fae9558f6aa15e9aefe50592c34d77b5db8"
        },
        "grill-stage:UC-2": {
          "sha256": "b6d3e967c856a53eefd8cfb0e4f5dc263b65534fc57f0f871e35c6b520f7890a",
          "decision": "accept",
          "reason": "Owner confirmed the readable line for this target in the session.",
          "reviewer": "dd839272e818992de506bc052b018fae9558f6aa15e9aefe50592c34d77b5db8"
        },
        "grill-stage:US-1": {
          "sha256": "c16e0d7b6540f7d18436c35167c0c54220a38075d006db0e8726197043a31c2f",
          "decision": "accept",
          "reason": "Owner confirmed the readable line for this target in the session.",
          "reviewer": "dd839272e818992de506bc052b018fae9558f6aa15e9aefe50592c34d77b5db8"
        },
        "grill-stage:US-2": {
          "sha256": "1ee1a24d17efd974a9f4f3da3564915a134e64304133102d72f42e062912ac46",
          "decision": "accept",
          "reason": "Owner confirmed the readable line for this target in the session.",
          "reviewer": "dd839272e818992de506bc052b018fae9558f6aa15e9aefe50592c34d77b5db8"
        },
        "grill-stage:US-3": {
          "sha256": "62a9cdd5d2b0449a0762f86719b19b3bf738848637b6ad8e9a287fcb83e783f5",
          "decision": "accept",
          "reason": "Owner confirmed the readable line for this target in the session.",
          "reviewer": "dd839272e818992de506bc052b018fae9558f6aa15e9aefe50592c34d77b5db8"
        },
        "grill-stage:US-4": {
          "sha256": "65a13b1722c49c5fd8a441e2fd0ab27ad5f94467269ef0573d82a0ed6af7f8ff",
          "decision": "accept",
          "reason": "Owner confirmed the readable line for this target in the session.",
          "reviewer": "dd839272e818992de506bc052b018fae9558f6aa15e9aefe50592c34d77b5db8"
        }
      }
    }
  }
}
```
