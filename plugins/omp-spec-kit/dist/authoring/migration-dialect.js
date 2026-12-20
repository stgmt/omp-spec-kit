import { parseFeature } from "../kernel/parsers/gherkin.js";
import { GherkinClassicTokenMatcher, compile } from "../kernel/vendor/gherkin.js";
import { canonicalJson } from "./transactions.js";

// Translate syntax only, using the dialect and source locations from the same
// vendored Cucumber parser that validates migrations. Values, arguments and
// source line numbers are retained, so the existing span proof still applies.
export function normalizeMigrationDialect(text, document) {
  const original = parseFeature(text, document);
  const feature = original.ast.feature;
  if (!feature || feature.language === "en") return { text, directiveLine: null };

  const dialect = new GherkinClassicTokenMatcher(feature.language).dialect;
  const sourceLines = text.match(/[^\n]*\n|[^\n]+$/gu) ?? [];
  const commentLines = new Set((original.ast.comments ?? []).map((comment) => comment.location.line));
  const languagePattern = /^\s*#\s*language\s*:\s*([a-zA-Z\-_]+)\s*$/u;
  const directives = sourceLines.flatMap((line, index) => {
    const match = languagePattern.exec(line.replace(/\r?\n$/u, ""));
    return match && !commentLines.has(index + 1) && index + 1 < feature.location.line
      ? [{ line: index + 1, language: match[1] }] : [];
  });
  if (directives.length !== 1 || directives[0].language !== feature.language) {
    throw new Error(`cannot identify the Gherkin language directive in ${document}`);
  }
  const directiveLine = directives[0].line;
  sourceLines[directiveLine - 1] = sourceLines[directiveLine - 1].endsWith("\r\n") ? "\r\n" :
    sourceLines[directiveLine - 1].endsWith("\n") ? "\n" : "";

  const replaceKeyword = (node, replacement, isStep = false) => {
    const index = node.location.line - 1;
    const line = sourceLines[index];
    const indent = /^[ \t]*/u.exec(line)?.[0] ?? "";
    if (!line.slice(indent.length).startsWith(node.keyword)) {
      throw new Error(`cannot locate the Gherkin keyword at ${document}:${index + 1}`);
    }
    sourceLines[index] = indent + replacement + (isStep ? " " : "") + line.slice(indent.length + node.keyword.length);
  };
  const stepNames = [["given", "Given"], ["when", "When"], ["then", "Then"], ["and", "And"], ["but", "But"]];
  const normalizeStep = (step) => {
    const keyword = step.keyword.trim();
    // '*' is a valid shared Cucumber keyword; leave it as '*' on both sides.
    if (keyword === "*") return replaceKeyword(step, "*", true);
    const matches = stepNames.filter(([kind]) => dialect[kind].some((item) => item.trim() === keyword));
    if (matches.length !== 1 || step.keywordType === "Unknown") {
      throw new Error(`ambiguous Gherkin step keyword ${JSON.stringify(keyword)} in ${document}:${step.location.line}; use an unambiguous supported dialect before migration`);
    }
    replaceKeyword(step, matches[0][1], true);
  };
  const normalizeBackground = (background) => {
    replaceKeyword(background, "Background");
    for (const step of background.steps) normalizeStep(step);
  };
  const normalizeScenario = (scenario) => {
    const keyword = scenario.keyword.trim();
    const plain = dialect.scenario.includes(keyword);
    const outline = dialect.scenarioOutline.includes(keyword);
    if (plain === outline) {
      throw new Error(`ambiguous Gherkin scenario keyword ${JSON.stringify(keyword)} in ${document}:${scenario.location.line}; use an unambiguous supported dialect before migration`);
    }
    replaceKeyword(scenario, outline ? "Scenario Outline" : "Scenario");
    for (const step of scenario.steps) normalizeStep(step);
    for (const example of scenario.examples) replaceKeyword(example, "Examples");
  };
  const normalizeChild = (child) => {
    if (child.background) normalizeBackground(child.background);
    else if (child.scenario) normalizeScenario(child.scenario);
    else if (child.rule) {
      replaceKeyword(child.rule, "Rule");
      for (const nested of child.rule.children) normalizeChild(nested);
    }
  };
  replaceKeyword(feature, "Feature");
  for (const child of feature.children) normalizeChild(child);

  const normalizedText = sourceLines.join("");
  const normalized = parseFeature(normalizedText, document);
  // Check the whole official AST except parser-generated identities, locations
  // and the intentionally changed syntax/language. This includes comments,
  // names, descriptions, tags, backgrounds, step types, tables and DocStrings.
  const comparable = (value) => Array.isArray(value) ? value.map(comparable) :
    value && typeof value === "object" ? Object.fromEntries(Object.entries(value)
      .filter(([key]) => !["id", "location", "keyword", "language"].includes(key))
      .map(([key, child]) => [key, comparable(child)])) : value;
  const pickles = ({ ast, ids }) => compile(ast, document, ids).map((pickle) => ({
    name: pickle.name, tags: pickle.tags.map(({ name }) => name),
    steps: pickle.steps.map(({ type, text: value, argument }) => ({ type, text: value, argument: argument ?? null })),
  }));
  if (normalized.ast.feature?.language !== "en" ||
      canonicalJson(comparable(original.ast)) !== canonicalJson(comparable(normalized.ast)) ||
      canonicalJson(pickles(original)) !== canonicalJson(pickles(normalized))) {
    throw new Error(`Gherkin dialect normalization changed authored or compiled content in ${document}`);
  }
  return { text: normalizedText, directiveLine };
}
