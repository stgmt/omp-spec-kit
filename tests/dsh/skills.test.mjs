import assert from "node:assert/strict";
import { after, describe, it } from "node:test";
import {
  apply,
  loadRuntimeSkills,
  parseSkillMarkdown,
  SKILL_NAMES,
} from "../../hosts/dsh/omp-spec-kit-dsh/lib/skills.js";
import { mapToolNamesInText, SPEC_TOOLS } from "../../hosts/dsh/omp-spec-kit-dsh/lib/tool-names.js";
import { cleanupTempDirs } from "./helpers.mjs";

after(cleanupTempDirs);

function bareNamePattern(rawName) {
  return new RegExp(`(?<!mcp__omp-spec-kit__)\\b${rawName}\\b`, "u");
}

describe("DSH runtime skills", () => {
  it("registers the package skills globally and again in each agent scope", () => {
    const globalRegistrations = [];
    const agentRegistrations = [];
    let created;
    const liveRegistrations = [];
    const liveAgent = {
      ctx: {
        get: () => ({ register: (skill) => { liveRegistrations.push(skill); return () => {}; } }),
        effect: (factory) => factory(),
      },
    };
    const ctx = {
      skills: { register: (skill) => { globalRegistrations.push(skill); return () => {}; } },
      agents: { list: () => [liveAgent] },
      effect: (factory) => factory(),
      on: (event, handler) => { if (event === "agent/created") created = handler; },
      logger: { warn() {} },
    };
    apply(ctx);
    assert.equal(liveRegistrations.length, SKILL_NAMES.length);
    assert.equal(globalRegistrations.length, SKILL_NAMES.length);
    assert.equal(created !== undefined, true);
    const agent = {
      ctx: {
        get: () => ({ register: (skill) => { agentRegistrations.push(skill); return () => {}; } }),
        effect: (factory) => factory(),
      },
    };
    created({ agent });
    assert.equal(agentRegistrations.length, SKILL_NAMES.length);
    assert.deepEqual(agentRegistrations.map((skill) => skill.name), SKILL_NAMES);
    assert.equal(agentRegistrations[0].source, "runtime");
  });


  it("loads the package-owned skills with frontmatter metadata", () => {
    const skills = loadRuntimeSkills();
    assert.deepEqual(skills.map((skill) => skill.name), SKILL_NAMES);
    for (const skill of skills) {
      assert.ok(skill.description.length > 20, skill.name);
      assert.equal(skill.source, "runtime");
      assert.equal(skill.provider, "omp-spec-kit");
      assert.equal(skill.resourceBase.kind, "directory");
      assert.ok(skill.content.length > 100, skill.name);
    }
  });

  it("rewrites every raw spec tool name to the DSH-qualified name", () => {
    for (const skill of loadRuntimeSkills()) {
      for (const rawName of SPEC_TOOLS) {
        assert.doesNotMatch(skill.content, bareNamePattern(rawName), `${skill.name} content still names ${rawName}`);
        assert.doesNotMatch(skill.description, bareNamePattern(rawName), `${skill.name} description still names ${rawName}`);
        if (skill.whenToUse !== undefined) {
          assert.doesNotMatch(skill.whenToUse, bareNamePattern(rawName), `${skill.name} whenToUse still names ${rawName}`);
        }
      }
    }
    const inventory = loadRuntimeSkills().find((skill) => skill.name === "spec-inventory");
    assert.match(inventory.content, /mcp__omp-spec-kit__spec_catalog/u);
  });

  it("maps prose exactly once and leaves existing qualified names alone", () => {
    assert.equal(
      mapToolNamesInText("Call spec_catalog, then mcp__omp-spec-kit__spec_catalog."),
      "Call mcp__omp-spec-kit__spec_catalog, then mcp__omp-spec-kit__spec_catalog.",
    );
    assert.equal(
      mapToolNamesInText("spec_patch and spec_documents"),
      "mcp__omp-spec-kit__spec_patch and mcp__omp-spec-kit__spec_documents",
    );
  });

  it("rejects malformed frontmatter instead of registering an empty skill", () => {
    assert.throws(() => parseSkillMarkdown("# no frontmatter\n"), /frontmatter/u);
    assert.throws(
      () => parseSkillMarkdown("---\nname: sample\n---\nbody\n"),
      /no description/u,
    );
  });

  it("keeps the elicitation refusal vocabulary in the skill body", () => {
    const elicitation = loadRuntimeSkills().find((skill) => skill.name === "spec-elicitation");
    assert.match(elicitation.content, /ELICITATION_REQUIRED/u);
  });
});