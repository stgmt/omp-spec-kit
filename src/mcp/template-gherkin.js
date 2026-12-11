import { parseFeature, parseGherkinDocument } from "../kernel/parsers/gherkin.js";

const step = ({ keyword, text, docString, dataTable }) => ({
  keyword: keyword.trim(), text,
  ...(docString ? { docString: { content: docString.content, ...(docString.mediaType ? { mediaType: docString.mediaType } : {}) } } : {}),
  ...(dataTable ? { dataTable: { rows: dataTable.rows.map((row) => row.cells.map((cell) => cell.value)) } } : {}),
});

function scenario(source) {
  const id = source.tags.find(({ name }) => name.startsWith("@id:"))?.name.slice(4);
  const outline = ["Scenario Outline", "Scenario Template"].includes(source.keyword);
  return {
    id, title: source.name, kind: outline ? "outline" : "scenario",
    tags: source.tags.map(({ name }) => name).filter((name) => !name.startsWith("@id:")),
    ...(source.description.trim() ? { description: source.description.trim() } : {}),
    steps: source.steps.map(step),
    ...(outline ? { examples: source.examples.map((example) => ({
      ...(example.name ? { title: example.name } : {}),
      tags: example.tags.map(({ name }) => name),
      headers: example.tableHeader.cells.map(({ value }) => value),
      rows: example.tableBody.map((row) => row.cells.map(({ value }) => value)),
    })) } : {}),
  };
}

function parsed(document, spec, text) {
  const graph = parseGherkinDocument({ path: document, specSlug: spec, text });
  if (graph.diagnostics.length) throw new Error(`Invalid demo template ${document}: ${graph.diagnostics[0].message}`);
  return graph;
}

// Convert the checked-in templates using the same parser as the kernel. The
// server still validates each typed operation and the final graph at preview.
export function templateGherkin(document, spec, text) {
  const graph = parsed(document, spec, text);
  const { feature } = parseFeature(text, document).ast;
  const rules = feature.children.filter((child) => child.rule).map(({ rule }) => rule);
  if (rules.length !== graph.rules.length) throw new Error(`Unsupported rule in demo template ${document}`);
  const firstLine = rules.length ? Math.min(...rules.flatMap((rule) => [rule.location.line, ...rule.tags.map((tag) => tag.location.line)])) : Infinity;
  const skeleton = Number.isFinite(firstLine) ? text.split("\n").slice(0, firstLine - 1).join("\n").replace(/\n*$/u, "\n") : text;
  const operations = rules.map((rule, index) => {
    const { localId, kind, attributes: a } = graph.rules[index];
    const children = rule.children.filter((child) => child.scenario).map(({ scenario: value }) => scenario(value));
    const background = rule.children.find((child) => child.background)?.background;
    const contextStart = rule.description.split("\n").findIndex((line) => line.trimStart().startsWith("Context:"));
    const context = contextStart < 0 ? null : rule.description.split("\n").slice(contextStart).map((line, at) =>
      at === 0 ? line.trimStart().slice("Context:".length).trimStart() : line.trimStart()).join("\n");
    const common = {
      id: localId, title: rule.name, actor: a.actor, ...(a.directRefs.length ? { refs: a.directRefs } : {}),
      ...(a.covers.length ? { covers: a.covers } : {}),
      ...(context ? { context } : {}),
      tags: rule.tags.map(({ name }) => name).filter((name) => !/^@(?:story:|case:)/u.test(name)),
      ...(background ? { background: { steps: background.steps.map(step) } } : {}), scenarios: children,
    };
    const entity = kind === "USER_STORY" ? {
      ...common, goal: a.goal, benefit: a.benefit, ...(a.independentTest ? { independentTest: a.independentTest } : {}),
      outcomes: Object.entries(a.outcomes).map(([id, values]) => ({ id, text: values[0], ...(a.refs[id] ? { scenarioRef: a.refs[id] } : {}) })),
    } : {
      ...common, storyId: a.storyId, boundary: a.boundary, trigger: a.trigger, precondition: a.precondition, success: a.success,
      steps: Object.entries(a.steps).map(([id, values]) => ({ id, text: values[0] })),
      branches: Object.entries(a.outcomes).map(([id, values]) => ({ id, decision: values[0], condition: values[1], outcome: values[2], exit: values[3], ...(a.refs[id] ? { scenarioRef: a.refs[id] } : {}) })),
    };
    return { kind: kind === "USER_STORY" ? "create_user_story" : "create_use_case", document, entity };
  });
  return { graph, skeleton, operations };
}

function semanticRule(graph, rule) {
  const scenarios = graph.scenarios.filter((entry) => rule.kind === "USER_STORY"
    ? entry.storyId === rule.localId && entry.caseId === null
    : entry.caseId === rule.localId);
  return JSON.stringify({
    kind: rule.kind, name: rule.name, attributes: rule.attributes,
    scenarios: scenarios.map((entry) => ({
      id: entry.localId, name: entry.name, keyword: entry.keyword, featureName: entry.featureName,
      steps: entry.steps, tags: entry.tags.map(({ tag }) => tag).sort(),
      examples: entry.examples, pickles: entry.pickles,
    })),
  });
}

export function missingTemplateOperations(document, spec, current, template) {
  const existing = parsed(document, spec, current);
  const missing = [];
  for (const operation of template.operations) {
    const wanted = template.graph.rules.find((rule) => rule.localId === operation.entity.id);
    const found = existing.rules.find((rule) => rule.localId === operation.entity.id);
    if (!found) missing.push(operation);
    else if (semanticRule(existing, found) !== semanticRule(template.graph, wanted)) {
      throw new Error(`Demo ${document} already contains different ${operation.entity.id}; preserve and resolve it before reseeding`);
    }
  }
  return { existing, operations: missing };
}
