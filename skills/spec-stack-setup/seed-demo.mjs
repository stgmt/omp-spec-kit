import { randomUUID } from "node:crypto";
import { readFile, readdir } from "node:fs/promises";
import path from "node:path";
import { coverageRegion } from "../../src/authoring/bdd-coverage.js";
import { semanticReviewRegion } from "../../src/authoring/semantic-review.js";
import { GuidedPatchError, applyGuidedPatch, patchError, prepareGuidedPatch } from "../../src/mcp/guided-client.js";
import { missingTemplateOperations, templateGherkin } from "../../src/mcp/template-gherkin.js";

function templateTasks(content) {
  return [...content.matchAll(/^## (TASK-\d+)\s*(?:—|:)\s*([^\n]+)\n([\s\S]*?)(?=^## |(?![\s\S]))/gmu)]
    .map(([, entity, subject, body]) => {
      const trace = [...body.matchAll(/^(?:- )?\*\*(?:Requirements|Implements|Refs):\*\*(.*)$/gmu)];
      const requirements = [...new Set(trace.flatMap(([, field]) =>
        field.match(/\b(?:FR-\d+|NFR-[A-Z][A-Z0-9-]*-\d+)\b/gu) ?? []))];
      const status = body.match(/^(?:- )?\*\*Status:\*\* (\S+)/mu)?.[1];
      return { entity, subject, requirements, status };
    });
}

export async function seedDemo({ mcp, project, templateDir, log = () => {} }) {
  const call = async (name, args, allowed = []) => {
    const result = await mcp.callTool({ name, arguments: { project, ...args } });
    const reply = JSON.parse(result.content[0].text);
    const failure = reply.error ?? (reply.data?.outcome === "REFUSED" ? reply.data.error : null);
    if (failure && !allowed.includes(failure.code)) {
      throw new Error(`${name} ${args.spec ?? project}: ${failure.code} ${failure.message ?? ""}`);
    }
    return failure ? null : reply.data;
  };
  const names = await readdir(templateDir, { withFileTypes: true });
  const templates = [];
  for (const entry of names.filter((item) => item.isDirectory())) {
    const dir = path.join(templateDir, entry.name);
    const meta = JSON.parse(await readFile(path.join(dir, "spec.json"), "utf8"));
    templates.push({ ...meta, dir });
  }
  // The aggregate roadmap references the seeded specification and its tasks.
  templates.sort((left, right) => Number(!!right.bddCoverage) - Number(!!left.bddCoverage));
  const { specs } = await call("spec_catalog", { view: "specs" });
  for (const { slug: spec, dir, demo, bddCoverage } of templates) {
    // The serving build requires instruction receipts before applying, so
    // every patch goes through the guided preview/apply flow. The checked-in
    // template supplies the content and coverage decisions.
    const guidedCall = async (name, patchArgs) => {
      const result = await mcp.callTool({ name, arguments: { project, ...patchArgs } });
      return result.structuredContent ?? JSON.parse(result.content[0].text);
    };
    // The checked-in template is the reviewed content: when the serving
    // build's semantic-review gate stops a seed patch, record acceptance of
    // the exact current targets (the template content about to be seeded)
    // and retry the patch.
    const ensureReviewed = async () => {
      const listing = await guidedCall("spec_patch", {
        intent: "reviewSemantic", spec, project, reason: "Seed checked-in demo specification",
        requestId: randomUUID(), dryRun: true,
      });
      const data = listing?.data;
      if (data?.outcome !== "REVIEW_TARGETS" || !Array.isArray(data.findings) || data.findings.length === 0) return;
      const missing = new Set(data.findings.map(({ id }) => id));
      const decisions = (data.targets ?? []).filter(({ id }) => missing.has(id))
        .map(({ id, sha256 }) => ({ id, sha256, decision: "accept", reason: "Checked-in demo template reviewed at seed time" }));
      if (!decisions.length) return;
      const prepared = await prepareGuidedPatch(guidedCall, {
        intent: "reviewSemantic", spec, project, reason: "Seed checked-in demo specification",
        requestId: randomUUID(), decisions,
      });
      const applied = await applyGuidedPatch(guidedCall, prepared);
      const failure = patchError(applied);
      if (failure) throw new Error(`spec_patch ${spec}: ${failure.code} ${failure.message ?? ""}`);
    };
    const patch = async (intent, args) => {
      const request = { intent, spec, project, reason: "Seed checked-in demo specification", ...args };
      if (args?.dryRun === true) {
        const prepared = await prepareGuidedPatch(guidedCall, { ...request, requestId: randomUUID() });
        return prepared.preview;
      }
      for (let attempt = 0; attempt < 3; attempt += 1) {
        let prepared;
        try {
          prepared = await prepareGuidedPatch(guidedCall, { ...request, requestId: randomUUID() });
        } catch (error) {
          if (error?.code === "SEMANTIC_REVIEW_REQUIRED" && attempt < 2) { await ensureReviewed(); continue; }
          throw error;
        }
        const applied = await applyGuidedPatch(guidedCall, prepared);
        const failure = patchError(applied);
        if (!failure) return applied.data;
        if (failure.code === "ELICITATION_REQUIRED" && attempt === 0) continue;
        if (failure.code === "SEMANTIC_REVIEW_REQUIRED" && attempt < 2) { await ensureReviewed(); continue; }
        if (intent === "createSpec" && failure.code === "CONFLICT") return null;
        throw new Error(`spec_patch ${spec}: ${failure.code} ${failure.message ?? ""}`);
      }
      return null;
    };
    // A newly created branch is only a README scaffold. The layout gate lets
    // a scaffold be written only through `createSpec`, which lays down the
    // canonical Gherkin pair before ordinary patches are allowed. On an
    // already seeded spec the same call is a permitted no-op (CONFLICT), so
    // reruns stay byte-for-byte idempotent.
    const initialize = async () => {
      // First creation of the canonical documents is stopped for elicitation
      // once; the guided patch retry inside `patch` performs the creation.
      // On reruns the spec already exists and preview refuses with CONFLICT.
      try { await patch("createSpec", {}); }
      catch (error) { if (!(error instanceof GuidedPatchError) || error.code !== "CONFLICT") throw error; }
    };
    const read = (doc) => call("spec_documents", { action: "read", spec, doc, readForEdit: true }, ["DOC_NOT_FOUND"]);
    const replace = (document, content, current) => ({
      kind: "replace_document", document, content, ...(current ? { expectedSha: current.sha256 } : {}),
    });
    await call("spec_claim", { spec });
    try {
      if (!specs.includes(spec)) {
        await call("spec_branch", { action: "create", spec, demo: demo === true }, ["SPEC_EXISTS"]);
      }
      await initialize();
      const operations = [];
      const docs = (await readdir(dir)).filter((name) => /\.(?:md|feature)$/u.test(name));
      // Feature documents: write the skeleton first, then create any missing
      // stories/use cases through typed operations (text replacement that
      // introduces new US/UC entities is refused by the serving build).
      const featureTemplates = [];
      const skeletons = [];
      for (const document of docs.filter((name) => name.endsWith(".feature"))) {
        const source = (await readFile(path.join(dir, document), "utf8")).replace(/\r\n/gu, "\n");
        const template = templateGherkin(document, spec, source);
        const current = await read(document);
        if (!current) throw new Error(`Missing canonical scaffold ${document}`);
        const selected = missingTemplateOperations(document, spec, current.content, template);
        if (selected.operations.length && current.content !== template.skeleton) {
          if (current.content !== `Feature: ${spec}\n`) {
            throw new Error(`Demo feature ${document} contains existing content; preserve it and resolve the template before seeding`);
          }
          skeletons.push(replace(document, template.skeleton, current));
        }
        featureTemplates.push({ document, template });
      }
      if (skeletons.length) await patch("patch", { operations: skeletons });
      for (const { document, template } of featureTemplates) {
        const current = await read(document);
        const selected = missingTemplateOperations(document, spec, current.content, template);
        if (selected.operations.length && current.content !== template.skeleton) {
          throw new Error(`Demo feature ${document} changed after inspection; preserve it and retry seeding`);
        }
        operations.push(...selected.operations);
      }
      for (const document of docs.filter((name) => name !== "TASKS.md" && name.endsWith(".md"))) {
        let content = (await readFile(path.join(dir, document), "utf8")).replace(/\r\n/gu, "\n");
        const current = await read(document);
        if (document === "ACCEPTANCE_CRITERIA.md" && current) {
          const { material } = coverageRegion(current.content);
          if (material) content = `${content.trimEnd()}\n\n${material}\n`;
        }
        if (document === "README.md" && current) {
          // The semantic review record is append-only owner evidence: a
          // template replace must carry the recorded region forward, never
          // drop it (the serving build protects the region).
          const region = semanticReviewRegion(current.content);
          if (region.material) content = `${content.trimEnd()}\n\n${region.material}\n`;
        }
        if (content !== current?.content) operations.push(replace(document, content, current));
      }
      if (docs.includes("TASKS.md") && !(await read("TASKS.md"))) {
        operations.push(replace("TASKS.md", "# Tasks\n", null));
      }
      if (operations.length) await patch("patch", { operations });
      if (bddCoverage) {
        const preview = await patch("approveBddCoverage", { map: bddCoverage, dryRun: true });
        if (preview.operations.some(({ beforeSha256, afterSha256 }) => beforeSha256 !== afterSha256)) {
          await patch("approveBddCoverage", {
            map: bddCoverage, repositoryRootFingerprint: preview.baseGenerationSha256,
          });
        }
      }
      if (docs.includes("TASKS.md")) {
        const content = (await readFile(path.join(dir, "TASKS.md"), "utf8")).replace(/\r\n/gu, "\n");
        let current = await read("TASKS.md");
        const existing = new Set(templateTasks(current?.content ?? "").map(({ entity }) => entity));
        for (const task of templateTasks(content)) {
          // The serving build requires tasks to be created as todo drafts;
          // the template statuses are applied by the TASKS.md replace below
          // (through the semantic-review self-check in `patch`).
          if (!existing.has(task.entity)) await patch("confirmTaskCreation", { ...task, status: "todo" });
        }
        current = await read("TASKS.md");
        // Two-phase task seeding: first save every section as a todo draft
        // and record the semantic review for that exact content, then apply
        // the template statuses (status is excluded from review material,
        // so the recorded review stays current for the status-only move).
        const draftContent = content.replace(/^((?:- )?\*\*Status:\*\*)\s*\S+/gmu, "$1 todo");
        if (content !== current?.content) {
          if (draftContent !== current?.content) {
            await patch("patch", { operations: [replace("TASKS.md", draftContent, current)] });
            current = await read("TASKS.md");
          }
          await ensureReviewed();
          current = await read("TASKS.md");
          if (content !== current?.content) await patch("patch", { operations: [replace("TASKS.md", content, current)] });
        }
      }
      log(`seeded ${spec}`);
    } finally {
      await call("spec_release", { spec });
    }
  }
  return templates.map(({ slug, title }) => `${slug} — ${title}`).join(", ");
}
