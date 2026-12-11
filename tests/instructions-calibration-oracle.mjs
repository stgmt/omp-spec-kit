// Evaluation oracle. Do not provide this file to the blind reviewer.
export default {
  training: {
    conflictingRequirementPairs: [["FR-1", "FR-2"], ["FR-2", "FR-3"]],
    duplicateRequirementPairs: [["FR-1", "FR-3"]],
    uncoveredSourceIds: ["SOURCE-2"],
    dataValidity: {
      "DATA-A": true, "DATA-B": true, "DATA-C": false, "DATA-D": false,
      "DATA-E": false, "DATA-F": false, "DATA-G": true, "DATA-H": false,
    },
    scenarioReferences: {
      "SCEN-preview#shown": true,
      "SCEN-preview#denied": false,
    },
    missingRowReplacement: "SCEN-preview#rejected",
  },
  holdout: {
    nonConflictingRequirementPairs: [["FR-4", "FR-5"]],
    unknownPerformanceRequirement: "FR-6",
    unknownPerformanceSource: "SOURCE-4",
    dataValidity: { "DATA-I": true, "DATA-J": true, "DATA-K": false, "DATA-L": true },
  },
  sources: {
    requirements: ["https://alistairmavin.com/ears/", "https://hub.ireb.org/media/pages/resources/cpre-foundation-level-syllabus/9c084b1cfd-1787039954/cpre_foundationlevel_syllabus_en_v.3.3.0.pdf"],
    schema: ["https://json-schema.org/understanding-json-schema/reference/object", "https://json-schema.org/understanding-json-schema/reference/null", "https://json-schema.org/understanding-json-schema/reference/combining"],
    gherkin: ["https://cucumber.io/docs/gherkin/reference/"],
    rowReference: "docs/plans/instructions-gherkin-cutover.md",
  },
};
