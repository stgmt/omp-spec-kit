// Typed creation of one story or use case. Existing text is retained verbatim;
// the kernel's Gherkin parser and the transaction's final graph own validation.
import { canonicalDocumentFilename } from "../kernel/types.js";
import { isValidSpecSlug, localIdKind } from "../kernel/identity.js";
import { parseFeature, parseGherkinDocument } from "../kernel/parsers/gherkin.js";

const keyPattern = /^[a-z0-9]+(?:-[a-z0-9]+)*$/u;
const scenarioPattern = /^SCEN-[a-z0-9]+(?:-[a-z0-9]+)*$/u;
const scenarioRefPattern = /^(SCEN-[a-z0-9]+(?:-[a-z0-9]+)*)(?:#([a-z0-9]+(?:-[a-z0-9]+)*))?$/u;
const stepKeywords = new Set(["Given", "When", "Then", "And", "But"]);

class InvalidInput extends Error {}

function invalid(message) {
  throw new InvalidInput(message);
}

function object(value, name, allowed, required = []) {
  if (!value || typeof value !== "object" || Array.isArray(value)) invalid(`${name} must be an object`);
  for (const key of Object.keys(value)) {
    if (!allowed.includes(key)) invalid(`${name}.${key} is not supported`);
  }
  for (const key of required) {
    if (!Object.hasOwn(value, key)) invalid(`${name}.${key} is required`);
  }
  return value;
}

function line(value, name) {
  if (typeof value !== "string" || !value.isWellFormed() || !value.trim() || value !== value.trim() || /[\r\n\0]/u.test(value)) {
    invalid(`${name} must be a nonempty single line without surrounding whitespace`);
  }
  return value;
}

function text(value, name) {
  if (typeof value !== "string" || !value.isWellFormed() || !value.trim() || /[\r\0]/u.test(value)) {
    invalid(`${name} must be nonempty text using LF line endings`);
  }
  return value;
}

function values(value, name) {
  if (!Array.isArray(value)) invalid(`${name} must be an array`);
  return value;
}

function keyed(value, name) {
  line(value, name);
  if (!keyPattern.test(value)) invalid(`${name} must use lowercase kebab-case`);
  return value;
}

function component(value, name) {
  line(value, name);
  if (value.includes(" | ")) invalid(`${name} cannot contain the structured-field separator`);
  return value;
}

function unique(value, name) {
  if (new Set(value).size !== value.length) invalid(`${name} contains duplicate values`);
  return value;
}

function tags(value, name) {
  if (value === undefined) return [];
  const items = values(value, name).map((entry, index) => {
    line(entry, `${name}[${index}]`);
    if (!/^@[^\s@]+$/u.test(entry) || /^@(?:story:|case:|id:|contract$)/u.test(entry)) {
      invalid(`${name}[${index}] must be a non-reserved Gherkin tag`);
    }
    return entry;
  });
  return unique(items, name);
}

function references(value, name) {
  if (value === undefined) return [];
  const items = values(value, name).map((entry, index) => {
    line(entry, `${name}[${index}]`);
    if (/[\s,]/u.test(entry) || !/^[a-z0-9]+(?:-[a-z0-9]+)*:[A-Za-z][A-Za-z0-9.-]*$/u.test(entry)) {
      invalid(`${name}[${index}] must be a qualified <spec>:<ID> reference`);
    }
    return entry;
  });
  return unique(items, name);
}

function covered(value, name) {
  if (value === undefined) return [];
  const items = values(value, name).map((entry, index) => {
    line(entry, `${name}[${index}]`);
    if (!["FUNCTIONAL_REQUIREMENT", "NON_FUNCTIONAL_REQUIREMENT"].includes(localIdKind(entry))) {
      invalid(`${name}[${index}] must be a local FR or NFR identifier`);
    }
    return entry;
  });
  return unique(items, name);
}

function scenarioRef(value, name) {
  line(value, name);
  if (!scenarioRefPattern.test(value)) invalid(`${name} must be SCEN-id or SCEN-id#example_id`);
  return value;
}

function tableRows(rows, name, width = null) {
  const result = values(rows, name);
  if (!result.length) invalid(`${name} needs at least one row`);
  let expected = width;
  return result.map((row, rowIndex) => {
    const cells = values(row, `${name}[${rowIndex}]`);
    if (expected === null) expected = cells.length;
    if (!expected || cells.length !== expected) invalid(`${name}[${rowIndex}] has an inconsistent number of cells`);
    return cells.map((cell, cellIndex) => {
      if (typeof cell !== "string" || !cell.isWellFormed() || /[\r\0]/u.test(cell) || cell !== cell.trim()) {
        invalid(`${name}[${rowIndex}][${cellIndex}] must be text without surrounding whitespace or CR`);
      }
      return cell;
    });
  });
}

function escapeCell(cell) {
  return cell.replaceAll("\\", "\\\\").replaceAll("|", "\\|").replaceAll("\n", "\\n");
}

function renderTable(rows, indent) {
  return rows.map((row) => `${indent}| ${row.map(escapeCell).join(" | ")} |`);
}

// The Gherkin tokenizer closes a DocString when the trimmed line begins with
// its delimiter. It also decodes the first escaped delimiter on *every* content
// line, so an existing sequence of backslashes must not be silently changed.
function docStringLines(content, name) {
  const lines = content.split("\n");
  for (const delimiter of ['"""', "```"]) {
    const escaped = [...delimiter].map((character) => `\\${character}`).join("");
    const encoded = [];
    let possible = true;
    for (const line of lines) {
      const candidates = [line];
      const position = line.indexOf(delimiter);
      if (position >= 0) {
        candidates.push(line.slice(0, position) + escaped + line.slice(position + delimiter.length));
      }
      const candidate = candidates.find((value) => !value.trimStart().startsWith(delimiter) &&
        value.replace(escaped, delimiter) === line);
      if (candidate === undefined) {
        possible = false;
        break;
      }
      encoded.push(candidate);
    }
    if (possible) return { delimiter, lines: encoded };
  }
  invalid(`${name} cannot be represented without changing DocString content using either supported delimiter; adjust the content or use a separately referenced fixture`);
}

function renderSteps(steps, name, indent) {
  const result = [];
  const list = values(steps, name);
  if (!list.length) invalid(`${name} needs at least one step`);
  for (const [index, item] of list.entries()) {
    const here = `${name}[${index}]`;
    object(item, here, ["keyword", "text", "docString", "dataTable"], ["keyword", "text"]);
    if (!stepKeywords.has(item.keyword)) invalid(`${here}.keyword must be Given, When, Then, And or But`);
    line(item.text, `${here}.text`);
    result.push(`${indent}${item.keyword} ${item.text}`);
    if (item.docString !== undefined && item.dataTable !== undefined) invalid(`${here} cannot have both step arguments`);
    if (item.docString !== undefined) {
      const arg = object(item.docString, `${here}.docString`, ["content", "mediaType"], ["content"]);
      if (typeof arg.content !== "string" || !arg.content.isWellFormed() || /[\r\0]/u.test(arg.content)) invalid(`${here}.docString.content must use LF line endings`);
      const mediaType = arg.mediaType === undefined ? "" : line(arg.mediaType, `${here}.docString.mediaType`);
      if (mediaType && /[\s"`]/u.test(mediaType)) invalid(`${here}.docString.mediaType contains an unsupported character`);
      const { delimiter, lines } = docStringLines(arg.content, `${here}.docString.content`);
      result.push(`${indent}  ${delimiter}${mediaType}`);
      for (const part of lines) result.push(`${indent}  ${part}`);
      result.push(`${indent}  ${delimiter}`);
    }
    if (item.dataTable !== undefined) {
      const arg = object(item.dataTable, `${here}.dataTable`, ["rows"], ["rows"]);
      result.push(...renderTable(tableRows(arg.rows, `${here}.dataTable.rows`), `${indent}  `));
    }
  }
  return result;
}

function renderBackground(background, name, indent) {
  object(background, name, ["steps"], ["steps"]);
  return [`${indent}Background:`, ...renderSteps(background.steps, `${name}.steps`, `${indent}  `)];
}

function renderExamples(examples, name, indent) {
  const result = [];
  for (const [index, item] of values(examples, name).entries()) {
    const here = `${name}[${index}]`;
    object(item, here, ["title", "tags", "headers", "rows"], ["headers", "rows"]);
    const exampleTags = tags(item.tags, `${here}.tags`);
    if (exampleTags.length) result.push(`${indent}${exampleTags.join(" ")}`);
    const title = item.title === undefined ? "" : ` ${line(item.title, `${here}.title`)}`;
    result.push(`${indent}Examples:${title}`);
    const headers = values(item.headers, `${here}.headers`).map((header, at) => line(header, `${here}.headers[${at}]`));
    unique(headers, `${here}.headers`);
    if (!headers.includes("example_id")) invalid(`${here}.headers needs example_id`);
    const rows = tableRows(item.rows, `${here}.rows`, headers.length);
    const idColumn = headers.indexOf("example_id");
    unique(rows.map((row, at) => keyed(row[idColumn], `${here}.rows[${at}].example_id`)), `${here}.example_id`);
    result.push(...renderTable([headers, ...rows], `${indent}  `));
  }
  return result;
}

function renderScenarios(scenarios, name) {
  const result = [];
  const ids = [];
  for (const [index, item] of values(scenarios, name).entries()) {
    const here = `${name}[${index}]`;
    object(item, here, ["id", "title", "kind", "tags", "description", "steps", "examples"], ["id", "title", "kind", "steps"]);
    line(item.id, `${here}.id`);
    if (!scenarioPattern.test(item.id)) invalid(`${here}.id must be SCEN-<lowercase-slug>`);
    ids.push(item.id);
    line(item.title, `${here}.title`);
    if (!["scenario", "outline"].includes(item.kind)) invalid(`${here}.kind must be scenario or outline`);
    const scenarioTags = tags(item.tags, `${here}.tags`);
    result.push(`    @id:${item.id}${scenarioTags.length ? ` ${scenarioTags.join(" ")}` : ""}`);
    result.push(`    ${item.kind === "outline" ? "Scenario Outline" : "Scenario"}: ${item.title}`);
    if (item.description !== undefined) {
      for (const part of text(item.description, `${here}.description`).split("\n")) result.push(`      ${part}`);
    }
    result.push(...renderSteps(item.steps, `${here}.steps`, "      "));
    if (item.kind === "outline") {
      if (!Array.isArray(item.examples) || !item.examples.length) invalid(`${here}.examples needs at least one Examples table`);
      result.push(...renderExamples(item.examples, `${here}.examples`, "      "));
    } else if (item.examples !== undefined) {
      invalid(`${here}.examples is only supported for an outline`);
    }
  }
  unique(ids, name);
  return { lines: result, ids };
}

function renderRule(entity, story) {
  const base = ["id", "title", "actor", "refs", "covers", "context", "tags", "background", "scenarios"];
  const specifics = story ? ["goal", "benefit", "independentTest", "outcomes"] :
    ["storyId", "boundary", "trigger", "precondition", "success", "steps", "branches"];
  const required = story ? ["id", "title", "actor", "goal", "benefit", "scenarios"] :
    ["id", "title", "actor", "storyId", "boundary", "trigger", "precondition", "success", "steps"];
  object(entity, "entity", [...base, ...specifics], required);
  line(entity.id, "entity.id");
  if (!(story ? /^US-[1-9]\d*$/u : /^UC-[1-9]\d*$/u).test(entity.id)) invalid("entity.id has an invalid local identifier");
  line(entity.title, "entity.title");
  line(entity.actor, "entity.actor");
  if (!story && !/^US-[1-9]\d*$/u.test(line(entity.storyId, "entity.storyId"))) invalid("entity.storyId must be US-N");
  const ruleTags = tags(entity.tags, "entity.tags");
  const marker = story ? `@story:${entity.id}` : `@case:${entity.id} @story:${entity.storyId}`;
  const result = [`  ${marker}${ruleTags.length ? ` ${ruleTags.join(" ")}` : ""}`, `  Rule: ${entity.title}`, `    Actor: ${entity.actor}`];
  if (story) {
    result.push(`    Goal: ${line(entity.goal, "entity.goal")}`, `    Benefit: ${line(entity.benefit, "entity.benefit")}`);
    if (entity.independentTest !== undefined) result.push(`    Independent Test: ${line(entity.independentTest, "entity.independentTest")}`);
  } else {
    for (const [field, title] of [["boundary", "Boundary"], ["trigger", "Trigger"], ["precondition", "Precondition"], ["success", "Success"]]) {
      result.push(`    ${title}: ${line(entity[field], `entity.${field}`)}`);
    }
  }
  const refs = references(entity.refs, "entity.refs");
  const covers = covered(entity.covers, "entity.covers");
  if (refs.length) result.push(`    Refs: ${refs.join(", ")}`);
  if (covers.length) result.push(`    Covers: ${covers.join(", ")}`);
  if (story && entity.outcomes !== undefined) {
    const seen = [];
    for (const [index, outcome] of values(entity.outcomes, "entity.outcomes").entries()) {
      const here = `entity.outcomes[${index}]`;
      object(outcome, here, ["id", "text", "scenarioRef"], ["id", "text"]);
      seen.push(keyed(outcome.id, `${here}.id`));
      result.push(`    Outcome: ${outcome.id} | ${component(outcome.text, `${here}.text`)}`);
      if (outcome.scenarioRef !== undefined) result.push(`    ScenarioRef: ${outcome.id} | ${scenarioRef(outcome.scenarioRef, `${here}.scenarioRef`)}`);
    }
    unique(seen, "entity.outcomes");
  }
  if (!story) {
    const stepIds = [];
    for (const [index, step] of values(entity.steps, "entity.steps").entries()) {
      const here = `entity.steps[${index}]`;
      object(step, here, ["id", "text"], ["id", "text"]);
      stepIds.push(keyed(step.id, `${here}.id`));
      result.push(`    Step: ${step.id} | ${component(step.text, `${here}.text`)}`);
    }
    if (!stepIds.length) invalid("entity.steps needs at least one step");
    unique(stepIds, "entity.steps");
    const branches = entity.branches === undefined ? [] : values(entity.branches, "entity.branches");
    const branchIds = [];
    for (const [index, branch] of branches.entries()) {
      const here = `entity.branches[${index}]`;
      object(branch, here, ["id", "decision", "condition", "outcome", "exit", "scenarioRef"], ["id", "decision", "condition", "outcome", "exit"]);
      branchIds.push(keyed(branch.id, `${here}.id`));
      keyed(branch.decision, `${here}.decision`);
      if (!stepIds.includes(branch.decision)) invalid(`${here}.decision must name a step`);
      line(branch.exit, `${here}.exit`);
      if (branch.exit !== "end" && !stepIds.includes(branch.exit)) invalid(`${here}.exit must be end or a step`);
      result.push(`    Branch: ${branch.id} | ${branch.decision} | ${component(branch.condition, `${here}.condition`)} | ${component(branch.outcome, `${here}.outcome`)} | ${branch.exit}`);
      if (branch.scenarioRef !== undefined) result.push(`    ScenarioRef: ${branch.id} | ${scenarioRef(branch.scenarioRef, `${here}.scenarioRef`)}`);
    }
    unique(branchIds, "entity.branches");
  }
  if (entity.context !== undefined) {
    const lines = text(entity.context, "entity.context").split("\n");
    result.push(`    Context: ${lines[0]}`, ...lines.slice(1).map((part) => `    ${part}`));
  }
  const description = result.slice(2).join("\n");
  if (entity.background !== undefined) result.push(...renderBackground(entity.background, "entity.background", "    "));
  const scenarios = renderScenarios(entity.scenarios ?? [], "entity.scenarios");
  if (story && !scenarios.ids.length) invalid("entity.scenarios needs at least one complete story example");
  result.push(...scenarios.lines);
  return { lines: result, ids: scenarios.ids, description };
}

function same(actual, expected, name) {
  if (JSON.stringify(actual) !== JSON.stringify(expected)) invalid(`${name} did not round-trip through the Gherkin parser`);
}

function validateStepRoundTrip(actual, expected, name) {
  if (actual.length !== expected.length) invalid(`${name} changed its number of steps`);
  for (const [index, wanted] of expected.entries()) {
    const got = actual[index];
    const here = `${name}[${index}]`;
    same(got.keyword.trim(), wanted.keyword, `${here}.keyword`);
    same(got.text, wanted.text, `${here}.text`);
    if (wanted.docString !== undefined) {
      if (!got.docString || got.dataTable) invalid(`${here}.docString was not preserved`);
      same(got.docString.content, wanted.docString.content, `${here}.docString.content`);
      same(got.docString.mediaType ?? "", wanted.docString.mediaType ?? "", `${here}.docString.mediaType`);
    } else if (wanted.dataTable !== undefined) {
      if (!got.dataTable || got.docString) invalid(`${here}.dataTable was not preserved`);
      same(got.dataTable.rows.map((row) => row.cells.map(({ value }) => value)), wanted.dataTable.rows, `${here}.dataTable.rows`);
    } else if (got.docString || got.dataTable) {
      invalid(`${here} unexpectedly gained a step argument`);
    }
  }
}

function validateScenarioRoundTrip(rule, entity, story) {
  const wantedTags = story ? [`@story:${entity.id}`, ...(entity.tags ?? [])] :
    [`@case:${entity.id}`, `@story:${entity.storyId}`, ...(entity.tags ?? [])];
  same(rule.tags.map(({ name }) => name), wantedTags, "entity.tags");
  const backgrounds = rule.children.filter((child) => child.background).map((child) => child.background);
  if (backgrounds.length !== (entity.background === undefined ? 0 : 1)) invalid("entity.background was not preserved");
  if (entity.background !== undefined) validateStepRoundTrip(backgrounds[0].steps, entity.background.steps, "entity.background.steps");
  const actual = rule.children.filter((child) => child.scenario).map((child) => child.scenario);
  const expected = entity.scenarios ?? [];
  if (actual.length !== expected.length) invalid("entity.scenarios changed its number of scenarios");
  for (const [index, wanted] of expected.entries()) {
    const got = actual[index];
    const here = `entity.scenarios[${index}]`;
    same(got.name, wanted.title, `${here}.title`);
    same(got.keyword, wanted.kind === "outline" ? "Scenario Outline" : "Scenario", `${here}.kind`);
    same(got.tags.map(({ name }) => name), [`@id:${wanted.id}`, ...(wanted.tags ?? [])], `${here}.tags`);
    const description = wanted.description === undefined ? "" : wanted.description.split("\n").map((part) => `      ${part}`).join("\n");
    same(got.description, description, `${here}.description`);
    validateStepRoundTrip(got.steps, wanted.steps, `${here}.steps`);
    const expectedExamples = wanted.examples ?? [];
    if (got.examples.length !== expectedExamples.length) invalid(`${here}.examples changed its number of tables`);
    for (const [exampleIndex, table] of expectedExamples.entries()) {
      const parsedTable = got.examples[exampleIndex];
      const exampleName = `${here}.examples[${exampleIndex}]`;
      same(parsedTable.name, table.title ?? "", `${exampleName}.title`);
      same(parsedTable.tags.map(({ name }) => name), table.tags ?? [], `${exampleName}.tags`);
      same(parsedTable.tableHeader.cells.map(({ value }) => value), table.headers, `${exampleName}.headers`);
      same(parsedTable.tableBody.map((row) => row.cells.map(({ value }) => value)), table.rows, `${exampleName}.rows`);
    }
  }
}

function insertFeatureBackground(source, feature, background, newline) {
  if (feature.children.some((child) => child.background)) invalid("the Feature already has a Background");
  const rendered = renderBackground(background, "operation.featureBackground", "  ").join(newline) + newline;
  const firstRule = feature.children.find((child) => child.rule)?.rule;
  if (!firstRule) return source + (source.endsWith("\n") ? "" : newline) + rendered;
  let lineNumber = Math.min(firstRule.location.line, ...(firstRule.tags ?? []).map((tag) => tag.location.line));
  const lines = source.split(/(?<=\n)/u);
  while (lineNumber - 1 > feature.location.line) {
    const prior = lines[lineNumber - 2]?.replace(/\r?\n$/u, "") ?? "";
    if (prior.trim() !== "" && !prior.trimStart().startsWith("#")) break;
    lineNumber -= 1;
  }
  const offset = lines.slice(0, lineNumber - 1).join("").length;
  const prefix = source.slice(0, offset);
  return prefix + (prefix.endsWith("\n") ? "" : newline) + rendered + source.slice(offset);
}

/**
 * @param {{operation: object, currentText: string, spec: string}} input
 * @returns {{ok: true, text: string} | {ok: false, code: string, message: string}}
 */
export function applyTypedGherkinCreate({ operation, currentText, spec }) {
  try {
    if (!operation || !["create_user_story", "create_use_case"].includes(operation.kind)) invalid("unsupported typed Gherkin operation");
    if (!isValidSpecSlug(spec)) invalid("spec must be a valid specification slug");
    if (typeof currentText !== "string") invalid("currentText must be text");
    const story = operation.kind === "create_user_story";
    const expected = canonicalDocumentFilename(story ? "USER_STORIES" : "USE_CASES", spec);
    if (operation.document !== expected) invalid(`document must be ${expected}`);
    let before;
    try { before = parseFeature(currentText, expected).ast; }
    catch { invalid("the existing Gherkin document has invalid syntax"); }
    if (!before.feature) invalid("the existing Gherkin document must have a Feature");
    if (before.feature.language !== "en") invalid("only English Gherkin keywords are supported; values may use Unicode");
    const newline = currentText.includes("\r\n") ? "\r\n" : "\n";
    const rule = renderRule(operation.entity, story);
    let updated = currentText;
    if (operation.featureBackground !== undefined) updated = insertFeatureBackground(updated, before.feature, operation.featureBackground, newline);
    updated += (updated.endsWith("\n") ? newline : newline + newline) + rule.lines.join(newline) + newline;
    let parsed;
    try { parsed = parseFeature(updated, expected).ast; }
    catch { invalid("typed values cannot be represented as valid Gherkin; check multiline descriptions and arguments"); }
    const oldRules = before.feature.children.filter((child) => child.rule);
    const newRules = parsed.feature?.children.filter((child) => child.rule) ?? [];
    if (newRules.length !== oldRules.length + 1) invalid("typed values must create exactly one rule");
    const created = newRules.at(-1)?.rule;
    if (!created || created.name !== operation.entity.title) invalid("typed rule did not round-trip through the Gherkin parser");
    same(created.description, rule.description, "entity fields and context");
    validateScenarioRoundTrip(created, operation.entity, story);
    if (operation.featureBackground !== undefined) {
      const featureBackground = parsed.feature.children.find((child) => child.background)?.background;
      if (!featureBackground) invalid("operation.featureBackground was not preserved");
      validateStepRoundTrip(featureBackground.steps, operation.featureBackground.steps, "operation.featureBackground.steps");
    }
    const ids = created.children.filter((child) => child.scenario).map((child) => child.scenario.tags.find(({ name }) => name.startsWith("@id:"))?.name.slice(4));
    if (JSON.stringify(ids) !== JSON.stringify(rule.ids)) invalid("typed scenarios did not round-trip through the Gherkin parser");
    const interpreted = parseGherkinDocument({ path: expected, specSlug: spec, text: updated });
    if (interpreted.diagnostics.length) invalid(interpreted.diagnostics[0].message);
    if (!interpreted.rules.some(({ localId, kind }) => localId === operation.entity.id && kind === (story ? "USER_STORY" : "USE_CASE"))) {
      invalid("typed fields did not round-trip through the canonical Gherkin parser");
    }
    return { ok: true, text: updated };
  } catch (error) {
    if (error instanceof InvalidInput) return { ok: false, code: "INVALID_REQUEST", message: error.message };
    return { ok: false, code: "INVALID_REQUEST", message: "typed Gherkin creation could not parse the supplied values" };
  }
}
