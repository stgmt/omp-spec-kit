import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  GLOSSARY_ERROR_CODES,
  GLOSSARY_MAX_BYTES,
  findForbiddenForms,
  maskNonProse,
  normalizeGlossaryText,
  parseGlossary,
  serializeGlossary,
} from "../src/kernel/glossary.js";

const VALID = [
  "schema: omp-spec-kit/glossary@1",
  "terms:",
  "  пул:",
  "    definition: Элемент пула ресурсов.",
  "    forbidden:",
  "      - сиденье",
  "      - место",
  "  место:",
  "    definition: Позиция в зале.",
  "    broader:",
  "      - пул",
  "",
].join("\n");

describe("glossary parse", () => {
  it("reads the YAML mapping and keeps forbidden forms and relations", () => {
    const result = parseGlossary(VALID);
    assert.equal(result.ok, true, JSON.stringify(result.errors));
    assert.deepEqual(result.terms.map((term) => term.id), ["пул", "место"]);
    assert.deepEqual(result.terms[0].forbiddenForms, ["сиденье", "место"]);
    assert.deepEqual(result.terms[1].broader, ["пул"]);
    assert.match(result.sha256, /^[0-9a-f]{64}$/u);
  });

  it("accepts an empty terms mapping as the initial state", () => {
    const result = parseGlossary("schema: omp-spec-kit/glossary@1\nterms: {}\n");
    assert.equal(result.ok, true);
    assert.deepEqual(result.terms, []);
  });

  it("refuses a wrong schema", () => {
    const result = parseGlossary("schema: other@1\nterms: {}\n");
    assert.equal(result.ok, false);
    assert.ok(result.errors.some((error) => error.code === GLOSSARY_ERROR_CODES.SCHEMA_INVALID));
  });

  it("refuses invalid YAML", () => {
    const result = parseGlossary("schema: [omp-spec-kit/glossary@1\nterms: {\n");
    assert.equal(result.ok, false);
    assert.ok(result.errors.some((error) => error.code === GLOSSARY_ERROR_CODES.YAML_INVALID));
  });

  it("reports duplicate normalized terms and missing definitions", () => {
    const text = [
      "schema: omp-spec-kit/glossary@1",
      "terms:",
      "  пул:",
      "    definition: Первое.",
      "  Пул:",
      "    definition: Второе.",
      "  место:",
      "    synonyms: []",
      "",
    ].join("\n");
    const result = parseGlossary(text);
    const codes = result.errors.map((error) => error.code);
    assert.ok(codes.includes(GLOSSARY_ERROR_CODES.TERM_DUPLICATE));
    assert.ok(codes.includes(GLOSSARY_ERROR_CODES.DEFINITION_MISSING));
  });

  it("refuses a forbidden form equal to its term", () => {
    const text = "schema: omp-spec-kit/glossary@1\nterms:\n  пул:\n    definition: Элемент.\n    forbidden:\n      - Пул\n";
    const result = parseGlossary(text);
    assert.equal(result.ok, false);
    assert.ok(result.errors.some((error) => error.code === GLOSSARY_ERROR_CODES.FORM_EQUALS_TERM));
  });

  it("refuses a document above the size cap", () => {
    const result = parseGlossary(`schema: omp-spec-kit/glossary@1\n${"x".repeat(GLOSSARY_MAX_BYTES)}`);
    assert.equal(result.ok, false);
    assert.equal(result.errors[0].code, GLOSSARY_ERROR_CODES.TOO_LARGE);
  });

  it("refuses the same forbidden form in two terms", () => {
    const text = [
      "schema: omp-spec-kit/glossary@1",
      "terms:",
      "  пул:",
      "    definition: Элемент.",
      "    forbidden: [сиденье]",
      "  место:",
      "    definition: Другое.",
      "    forbidden: [Сиденье]",
      "",
    ].join("\n");
    const result = parseGlossary(text);
    assert.equal(result.ok, false);
    assert.ok(result.errors.some((error) => error.code === GLOSSARY_ERROR_CODES.FORM_DUPLICATE));
  });

  it("refuses a relation to an unknown term", () => {
    const text = "schema: omp-spec-kit/glossary@1\nterms:\n  пул:\n    definition: Элемент.\n    broader: [нет-такого]\n";
    const result = parseGlossary(text);
    assert.equal(result.ok, false);
    assert.ok(result.errors.some((error) => error.code === GLOSSARY_ERROR_CODES.RELATION_TARGET_MISSING));
  });

  it("refuses unknown fields", () => {
    const text = "schema: omp-spec-kit/glossary@1\nterms:\n  пул:\n    definition: Элемент.\n    colour: красный\n";
    const result = parseGlossary(text);
    assert.equal(result.ok, false);
    assert.ok(result.errors.some((error) => error.code === GLOSSARY_ERROR_CODES.UNKNOWN_FIELD));
  });

  it("normalizes with NFC and toLowerCase only", () => {
    assert.equal(normalizeGlossaryText("STRAẞE"), "straße");
    assert.equal(normalizeGlossaryText("STRASSE"), "strasse");
    assert.notEqual(normalizeGlossaryText("ß"), normalizeGlossaryText("ss"));
  });
});

describe("glossary serialize", () => {
  it("round-trips the parsed document and is stable", () => {
    const parsed = parseGlossary(VALID);
    const once = serializeGlossary(parsed.terms);
    const twice = serializeGlossary(parseGlossary(once).terms);
    assert.equal(once, twice);
    assert.equal(parseGlossary(once).ok, true);
  });

  it("escapes values through YAML and keeps terms sorted", () => {
    const text = serializeGlossary([
      { term: "место", definition: "Позиция | в зале.", forbiddenForms: [] },
      { term: "пул", definition: "Элемент.", forbiddenForms: ["сиденье"] },
    ]);
    assert.match(text, /пул/u);
    assert.ok(text.indexOf("место:") < text.indexOf("пул:"));
    assert.match(text, /Позиция \| в зале\./u);
    assert.equal(parseGlossary(text).ok, true);
  });
});

describe("forbidden form scan", () => {
  const terms = parseGlossary(VALID).terms;

  it("finds a whole word and reports line and column", () => {
    const text = "Вступление.\nи сиденье тут\n";
    const findings = findForbiddenForms(text, terms);
    assert.equal(findings.length, 1);
    assert.equal(findings[0].form, "сиденье");
    assert.equal(findings[0].termId, "пул");
    assert.equal(findings[0].line, 2);
    assert.equal(findings[0].column, 3);
  });

  it("does not match inside a longer word", () => {
    assert.deepEqual(findForbiddenForms("сиденьице", terms), []);
  });

  it("skips fenced code and inline code", () => {
    const fenced = ["```js", "сиденье", "```", ""].join("\n");
    assert.deepEqual(findForbiddenForms(fenced, terms), []);
    assert.deepEqual(findForbiddenForms("поле `сиденье` здесь", terms), []);
  });

  it("skips link destinations but reads link text", () => {
    assert.deepEqual(findForbiddenForms("см. [x](https://example.invalid/сиденье)", terms), []);
    assert.equal(findForbiddenForms("см. [сиденье](https://example.invalid/a)", terms).length, 1);
  });

  it("keeps original columns when masking changes nothing else", () => {
    const source = "а `б` в";
    const masked = maskNonProse(source);
    assert.equal(masked.length, source.length);
    assert.equal(masked.includes("б"), false);
    assert.equal(masked, "а     в");
  });

  it("matches across markup inside a word boundary", () => {
    const findings = findForbiddenForms("си**денье**", terms);
    assert.equal(findings.length, 0);
  });

  it("matches decomposed prose against a precomposed forbidden form", () => {
    const hedgehog = parseGlossary("schema: omp-spec-kit/glossary@1\nterms:\n  ёж:\n    definition: Зверь.\n    forbidden: [ёжик]\n").terms;
    const findings = findForbiddenForms("\u0435\u0308\u0436\u0438\u043a", hedgehog);
    assert.equal(findings.length, 1);
    assert.equal(findings[0].form, "ёжик");
  });

  it("reports the column within the original line for a structured field", () => {
    const findings = findForbiddenForms("Covers: сиденье тут", terms);
    assert.equal(findings.length, 1);
    assert.equal(findings[0].column, 9);
  });

  it("keeps columns in code points after a non-BMP character", () => {
    const findings = findForbiddenForms("😀 сиденье", terms);
    assert.equal(findings.length, 1);
    assert.equal(findings[0].column, 3);
  });
});
