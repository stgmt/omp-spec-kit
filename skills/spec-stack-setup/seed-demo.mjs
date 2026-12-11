import { randomUUID } from "node:crypto";
import { readFile, readdir } from "node:fs/promises";
import path from "node:path";
import { coverageRegion } from "../../src/authoring/bdd-coverage.js";
import { semanticReviewRegion } from "../../src/authoring/semantic-review.js";
import { applyOperation } from "../../src/authoring/proposals.js";
import { parseMarkdownDocument } from "../../src/kernel/parsers/markdown.js";
import { applyGuidedPatch, GuidedPatchError, patchError, prepareGuidedPatch, requireApplied } from "../../src/mcp/guided-client.js";
import { missingTemplateOperations, templateGherkin } from "../../src/mcp/template-gherkin.js";

function taskSections(content, spec) {
  const parsed = parseMarkdownDocument({ path: `.specs/${spec}/TASKS.md`, documentKind: "TASKS", text: content });
  const starts = [0];
  for (let i = 0; i < content.length; i += 1) if (content[i] === "\n") starts.push(i + 1);
  const result = new Map();
  for (const [index, heading] of parsed.headings.entries()) {
    const match = heading.level === 2 && /^(TASK-\d+)\s*(?:—|:)\s*(.+)$/u.exec(heading.rawText);
    if (!match) continue;
    const [, entity, subject] = match;
    if (result.has(entity)) throw new Error(`Duplicate ${entity} in ${spec}/TASKS.md`);
    const next = parsed.headings.slice(index + 1).find((item) => item.level <= heading.level);
    const start = starts[heading.span.startLine - 1];
    const end = next ? starts[next.span.startLine - 1] : content.length;
    const section = content.slice(start, end);
    const trace = [...section.matchAll(/^(?:- )?\*\*(?:Requirements|Implements|Refs):\*\*(.*)$/gmu)];
    const requirements = [...new Set(trace.flatMap(([, field]) =>
      field.match(/\b(?:FR-\d+|NFR-[A-Z][A-Z0-9-]*-\d+)\b/gu) ?? []))];
    const status = section.match(/^(?:- )?\*\*Status:\*\*\s*(\S+)/mu)?.[1];
    result.set(entity, { entity, subject, requirements, status, section, start, end });
  }
  return result;
}

function taskWithStatus(section, status) {
  return section.replace(/(^[ \t]*(?:- )?\*\*Status:\*\*[ \t]*)\S+/mu, `$1${status}`);
}

function sameSection(left, right) {
  return left.replace(/\r\n/gu, "\n").trimEnd() === right.replace(/\r\n/gu, "\n").trimEnd();
}

function newlineStyle(content, spec) {
  const crlf = /\r\n/u.test(content);
  if (crlf && /(^|[^\r])\n/u.test(content)) throw new Error(`Mixed line endings in ${spec}/TASKS.md; preserve and resolve before seeding`);
  return crlf ? "\r\n" : "\n";
}

function templateMarkdown(document, content, current) {
  if (!current) return content;
  const region = document === "ACCEPTANCE_CRITERIA.md" ? coverageRegion(current) :
    document === "README.md" ? semanticReviewRegion(current) : null;
  return region?.material ? `${content.trimEnd()}\n\n${region.material}\n` : content;
}

function requireSafeMarkdown(document, spec, current, expected) {
  if (!current || current.content === expected) return;
  const scaffold = `# ${spec}${document === `${spec}_SCHEMA.md` ? " Schema" : ""}\n\nStatus: DRAFT\n`;
  if (current.content !== scaffold) throw new Error(`Demo document ${spec}/${document} contains existing content; preserve it and resolve before seeding`);
}

function requireSafeTask(found, task, spec) {
  if (!found) return;
  if (sameSection(found.section, taskWithStatus(task.section, "todo")) || sameSection(found.section, task.section)) return;
  const stub = applyOperation("", { kind: "create_task", document: "TASKS.md", entity: task.entity,
    subject: task.subject, requirements: task.requirements, status: "todo" });
  if (!stub.ok || !sameSection(found.section, stub.text)) {
    throw new Error(`Existing ${spec}/${task.entity} differs from the demo template; preserve it and resolve before seeding`);
  }
}

export async function seedDemo({ mcp, project, templateDir, log = () => {}, collectPendingReview = false }) {
  const envelope = async (name, args) => {
    const result = await mcp.callTool({ name, arguments: { project, ...args } });
    return result.structuredContent ?? JSON.parse(result.content[0].text);
  };
  const call = async (name, args, allowed = []) => {
    const reply = await envelope(name, args);
    const failure = patchError(reply);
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
  // Check every existing demo before the first write. A previous partial seed
  // can be resumed, but no authored document is silently replaced by a
  // template merely because the two differ.
  for (const { slug: spec, dir } of templates.filter(({ slug }) => specs.includes(slug))) {
    const documents = (await readdir(dir)).filter((name) => /\.(?:md|feature)$/u.test(name));
    for (const document of documents) {
      const current = await call("spec_documents", { action: "read", spec, doc: document, readForEdit: true }, ["DOC_NOT_FOUND"]);
      if (!current) continue;
      const source = (await readFile(path.join(dir, document), "utf8")).replace(/\r\n/gu, "\n");
      if (document.endsWith(".feature")) {
        const template = templateGherkin(document, spec, source);
        const selected = missingTemplateOperations(document, spec, current.content, template);
        if (selected.operations.length && current.content !== template.skeleton && current.content !== `Feature: ${spec}\n`) {
          throw new Error(`Demo feature ${document} contains existing content; preserve it and resolve the template before seeding`);
        }
      } else if (document === "TASKS.md") {
        newlineStyle(current.content, spec);
        const existing = taskSections(current.content, spec);
        for (const task of taskSections(source, spec).values()) requireSafeTask(existing.get(task.entity), task, spec);
      } else {
        requireSafeMarkdown(document, spec, current, templateMarkdown(document, source, current.content));
      }
    }
  }
  const pendingReviews = [];
  for (const { slug: spec, dir, demo, bddCoverage } of templates) {
    // The aggregate roadmap refers to tasks from the other templates. Do not
    // pretend it is complete before those owner-reviewed tasks exist.
    if (collectPendingReview && pendingReviews.length && !bddCoverage) {
      pendingReviews.push({ spec, code: "WAITING_FOR_REVIEWED_DEPENDENCIES" });
      continue;
    }
    const patch = async (intent, args) => {
      const request = { intent, spec, project, reason: "Seed checked-in demo specification", ...args, requestId: randomUUID() };
      try {
        const prepared = await prepareGuidedPatch(envelope, request);
        if (args.dryRun === true) return prepared.preview;
        let result = await applyGuidedPatch(envelope, prepared);
        // The checked-in template supplies the elicitation input. Retry the
        // identical signed request; no owner-review decision is manufactured.
        if (patchError(result)?.code === "ELICITATION_REQUIRED") result = await applyGuidedPatch(envelope, prepared);
        return requireApplied(result);
      } catch (error) {
        if (error instanceof GuidedPatchError && error.code === "SEMANTIC_REVIEW_REQUIRED") {
          error.message += `; ${project}/${spec} remains a draft. The project owner must inspect spec_patch intent=reviewSemantic with dryRun=true, review the returned content and record explicit decisions, then rerun setup.`;
        }
        throw error;
      }
    };
    // A newly created branch is only a README scaffold. The layout gate lets
    // a scaffold be written only through `createSpec`, which lays down the
    // canonical Gherkin pair before ordinary patches are allowed. On an
    // already seeded spec the same call is a permitted no-op (CONFLICT), so
    // reruns stay byte-for-byte idempotent.
    const initialize = async () => {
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
      const features = [];
      const skeletons = [];
      for (const document of docs.filter((name) => name.endsWith(".feature"))) {
        const source = (await readFile(path.join(dir, document), "utf8")).replace(/\r\n/gu, "\n");
        const template = templateGherkin(document, spec, source);
        const current = await read(document);
        if (!current) throw new Error(`Missing canonical scaffold ${document}`);
        const selected = missingTemplateOperations(document, spec, current.content, template);
        if (selected.operations.length && current.content !== template.skeleton) {
          // createSpec with no title emits exactly this empty Feature. A graph
          // with no US/UC is not evidence of an empty file: @contract rules,
          // backgrounds, tags and comments may all carry existing data.
          if (current.content !== `Feature: ${spec}\n`) {
            throw new Error(`Demo feature ${document} contains existing content; preserve it and resolve the template before seeding`);
          }
          skeletons.push(replace(document, template.skeleton, current));
        }
        features.push({ document, template });
      }
      for (const document of docs.filter((name) => name !== "TASKS.md" && name.endsWith(".md"))) {
        const source = (await readFile(path.join(dir, document), "utf8")).replace(/\r\n/gu, "\n");
        const current = await read(document);
        const content = templateMarkdown(document, source, current?.content);
        requireSafeMarkdown(document, spec, current, content);
        if (content !== current?.content) operations.push(replace(document, content, current));
      }
      if (skeletons.length) await patch("patch", { operations: skeletons });
      for (const { document, template } of features) {
        const current = await read(document);
        const selected = missingTemplateOperations(document, spec, current.content, template);
        if (selected.operations.length && current.content !== template.skeleton) {
          throw new Error(`Demo feature ${document} changed after inspection; preserve it and retry seeding`);
        }
        operations.push(...selected.operations);
      }
      if (docs.includes("TASKS.md") && !(await read("TASKS.md"))) {
        operations.push(replace("TASKS.md", "# Tasks\n", null));
      }
      if (operations.length) await patch("patch", { operations });
      if (bddCoverage) {
        const preview = await patch("approveBddCoverage", { map: bddCoverage, dryRun: true });
        const unchanged = !preview.operations.some(({ beforeSha256, afterSha256 }) => beforeSha256 !== afterSha256);
        if (!unchanged || preview.bddAuthority?.status !== "trusted") {
          throw new GuidedPatchError({ code: "BDD_REVIEW_REQUIRED",
            message: `The owner must inspect the current documents and checked-in BDD map for ${project}/${spec}, then explicitly approve it through MCP before setup resumes`,
            fix: [{ tool: "spec_patch", arguments: { intent: "approveBddCoverage", project, spec, map: bddCoverage, dryRun: true } }] });
        }
      }
      if (docs.includes("TASKS.md")) {
        const content = (await readFile(path.join(dir, "TASKS.md"), "utf8")).replace(/\r\n/gu, "\n");
        const tasks = [...taskSections(content, spec).values()];
        for (const task of tasks) {
          if (!task.status || !task.requirements.length) throw new Error(`Invalid template ${spec}/${task.entity}`);
          let current = await read("TASKS.md");
          let newline = newlineStyle(current.content, spec);
          let found = taskSections(current.content, spec).get(task.entity);
          if (!found) {
            await patch("confirmTaskCreation", { entity: task.entity, subject: task.subject, requirements: task.requirements, status: "todo" });
            current = await read("TASKS.md");
            newline = newlineStyle(current.content, spec);
            found = taskSections(current.content, spec).get(task.entity);
          }
          if (!found) throw new Error(`MCP did not create ${spec}/${task.entity}`);
          const draft = taskWithStatus(task.section, "todo").replace(/\n/gu, newline);
          if (sameSection(found.section, draft) || sameSection(found.section, task.section)) continue;
          const stub = applyOperation("", { kind: "create_task", document: "TASKS.md", entity: task.entity,
            subject: task.subject, requirements: task.requirements, status: "todo" });
          if (!stub.ok || !sameSection(found.section, stub.text)) {
            throw new Error(`Existing ${spec}/${task.entity} differs from the demo template; preserve it and resolve before seeding`);
          }
          const trailing = /(?:\r?\n[ \t]*)*$/u.exec(found.section)[0];
          const replacement = draft.replace(/(?:\r?\n[ \t]*)+$/u, "") + trailing;
          const updated = current.content.slice(0, found.start) + replacement + current.content.slice(found.end);
          await patch("patch", { operations: [replace("TASKS.md", updated, current)] });
        }
        // Do not treat the checked-in status as a reviewer decision: moving a
        // prepared task to ready/done still goes through the real owner gate.
        for (const task of tasks.filter(({ status }) => status !== "todo")) {
          const current = await read("TASKS.md");
          const newline = newlineStyle(current.content, spec);
          const found = taskSections(current.content, spec).get(task.entity);
          if (!found) throw new Error(`Missing ${spec}/${task.entity}`);
          if (sameSection(found.section, task.section)) continue;
          if (!sameSection(found.section, taskWithStatus(task.section, "todo"))) {
            throw new Error(`Existing ${spec}/${task.entity} differs from the demo template; preserve it and resolve before seeding`);
          }
          const updatedSection = taskWithStatus(found.section, task.status).replace(/\r?\n/gu, newline);
          const updated = current.content.slice(0, found.start) + updatedSection + current.content.slice(found.end);
          await patch("patch", { operations: [replace("TASKS.md", updated, current)] });
        }
      }
      log(`seeded ${spec}`);
    } catch (error) {
      if (!collectPendingReview || !(error instanceof GuidedPatchError) ||
          !["BDD_REVIEW_REQUIRED", "SEMANTIC_REVIEW_REQUIRED"].includes(error.code)) throw error;
      pendingReviews.push({ spec, code: error.code });
      log(`${spec} is a draft awaiting an explicit owner decision (${error.code})`);
    } finally {
      await call("spec_release", { spec });
    }
  }
  const summary = templates.map(({ slug, title }) => `${slug} — ${title}`).join(", ");
  return collectPendingReview ? { summary, pendingReviews } : summary;
}
