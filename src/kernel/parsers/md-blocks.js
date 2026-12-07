// Block-level GLFM-subset scanner: headings (ATX/Setext), fenced and indented
// code, link reference definitions, pipe tables, and structured fields.
// Operates on one normalized document text and reports exact positions.

import MarkdownIt from "../vendor/markdown-it.js";
import { classifyFieldLine } from "./attributes.js";
import { REFERENCE_FIELD_EDGE_TYPES } from "../types.js";

const ATX_RE = /^ {0,3}(#{1,6})(?:[ \t]+(.*?))?[ \t]*$/u;
const FENCE_RE = /^ {0,3}(`{3,}|~{3,})(.*)$/u;
// GLFM Setext underlines are one or more `=`/`-`; thematic breaks stay 3+.
const SETEXT_RE = /^ {0,3}(={1,}|-{1,})[ \t]*$/u;
const THEMATIC_BREAK_RE = /^ {0,3}((?:-[ \t]*){3,}|(?:\*[ \t]*){3,}|(?:_[ \t]*){3,})$/u;
const REF_DEF_RE = /^ {0,3}\[([^[\]]+)\]:[ \t]*(.*?)[ \t]*$/u;
const HTML_START_RE = /^ {0,3}<(?:!--|[/!?A-Za-z])/u;
const blockParser = new MarkdownIt({ html: true });

function leadingIndent(lineText) {
  let count = 0;
  for (const ch of lineText) {
    if (ch === " ") count += 1;
    else if (ch === "\t") count += 4;
    else break;
  }
  return count;
}

export function splitLinesKeepEnds(text) {
  const lines = [];
  if (text.length === 0) {
    lines.push({ text: "", start: 0, endExcludingNewline: 0 });
    return lines;
  }
  let offset = 0;
  for (const part of text.split("\n")) {
    lines.push({ text: part, start: offset, endExcludingNewline: offset + part.length });
    offset += part.length + 1;
  }
  return lines;
}

export function scanBlocks(text) {
  const lines = splitLinesKeepEnds(text);
  const headings = [];
  const referenceDefinitions = new Map();
  const fieldLines = [];
  const scanSegments = [];
  const codeLineFlags = new Array(lines.length).fill(false);
  let blockInfo;
  const authoritativeBlocks = () => {
    if (blockInfo) return blockInfo;
    const tokens = [];
    blockParser.block.parse(text, blockParser, {}, tokens);
    const setext = new Map(), html = new Map();
    for (const token of tokens) {
      if (token.type === "heading_open" && token.level === 0 && token.map &&
          (token.markup === "-" || token.markup === "=")) setext.set(token.map[1] - 1, token.map[0]);
      if (token.type === "html_block" && token.map) html.set(token.map[0], token.map[1]);
    }
    blockInfo = { setext, html };
    return blockInfo;
  };

  let fenceMarker = null;
  let fenceCloseMin = 0;
  let previousLineWasFenceClose = false;
  let inIndentedCode = false;
  let previousBlank = true;
  let currentField = null;

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    const lineText = line.text;
    const indent = leadingIndent(lineText);

    // Fenced code blocks.
    if (fenceMarker !== null) {
      currentField = null;
      codeLineFlags[i] = true;
      const close = FENCE_RE.exec(lineText);
      if (close && close[1][0] === fenceMarker && close[1].length >= fenceCloseMin && close[2].trim() === "") {
        fenceMarker = null;
        previousLineWasFenceClose = true;
      }
      previousBlank = false;
      continue;
    }

    if (!inIndentedCode && indent < 4) {
      const open = FENCE_RE.exec(lineText);
      if (open) {
        currentField = null;
        fenceMarker = open[1][0];
        fenceCloseMin = open[1].length;
        codeLineFlags[i] = true;
        previousBlank = false;
        continue;
      }
    }

    // Indented code blocks (begin after blank/start, end at deindent).
    if (inIndentedCode) {
      if (lineText.trim() === "" || indent >= 4) {
        currentField = null;
        codeLineFlags[i] = true;
        previousBlank = false;
        continue;
      }
      inIndentedCode = false;
    } else if (
      indent >= 4 &&
      (previousBlank || previousLineWasFenceClose) &&
      lineText.trim() !== ""
    ) {
      // P3: an indented line directly after a closing fence opens indented code.
      currentField = null;
      codeLineFlags[i] = true;
      inIndentedCode = true;
      previousLineWasFenceClose = false;
      continue;
    }

    previousLineWasFenceClose = false;

    // Raw HTML is a block, not Markdown prose. Resolve it with the same
    // bundled block parser used for ambiguous Setext candidates, lazily.
    if (HTML_START_RE.test(lineText)) {
      const htmlEnd = authoritativeBlocks().html.get(i);
      if (htmlEnd !== undefined) {
        currentField = null;
        for (let at = i; at < htmlEnd; at += 1) codeLineFlags[at] = true;
        i = htmlEnd - 1;
        previousBlank = false;
        continue;
      }
    }

    // Setext underline converts the preceding paragraph line into a heading.
    const setext = SETEXT_RE.exec(lineText);
    const paraStart = setext && !previousBlank ? authoritativeBlocks().setext.get(i) : undefined;
    if (paraStart !== undefined) {
      currentField = null;
      const para = lines[paraStart];
      const level = setext[1][0] === "=" ? 1 : 2;
      const rawText = text.slice(para.start, lines[i - 1].endExcludingNewline).trim();
      headings.push(makeHeading(text, rawText, level, "SETEXT", para));
      while (scanSegments.length && scanSegments.at(-1).base >= para.start) scanSegments.pop();
      while (fieldLines.length && fieldLines.at(-1).valueStart >= para.start) fieldLines.pop();
      previousBlank = false;
      continue;
    }

    // ATX headings.
    if (indent < 4) {
      const atx = ATX_RE.exec(lineText);
      if (atx) {
        currentField = null;
        let rawText = atx[2] ?? "";
        // Optional closing sequence of same-character hashes preceded by space.
        const closing = /[ \t]+#+[ \t]*$/u.exec(rawText);
        if (closing) rawText = rawText.slice(0, closing.index);
        headings.push(makeHeading(text, rawText, atx[1].length, "ATX", line));
        previousBlank = false;
        continue;
      }
    }

    // Thematic breaks are ordinary block content, never paragraph material.
    if (indent < 4 && THEMATIC_BREAK_RE.test(lineText)) {
      currentField = null;
      previousBlank = false;
      continue;
    }

    // Link reference definitions (block-start position only).
    if (previousBlank && indent < 4) {
      const refDef = REF_DEF_RE.exec(lineText);
      if (refDef && refDef[2].trim() !== "") {
        currentField = null;
        recordReferenceDefinition(text, line, refDef, referenceDefinitions);
        previousBlank = false;
        continue;
      }
    }

    // The same grammar feeds attributes and reference edges. Continuation
    // bullets retain their own original line offsets for precise links.
    const parsedField = classifyFieldLine(lineText);
    if (parsedField.kind === "field") {
      currentField = null;
      if (Object.hasOwn(REFERENCE_FIELD_EDGE_TYPES, parsedField.name)) {
        const valueText = parsedField.value.trimEnd();
        const valueStart = line.start + parsedField.valueStart;
        currentField = { name: parsedField.name, valueText, valueStart, line: i + 1,
          valueSegments: [{ text: valueText, base: valueStart, line: i + 1 }] };
        fieldLines.push(currentField);
        scanSegments.push({ text: valueText, base: valueStart, line: i + 1 });
        previousBlank = false;
        continue;
      }
    } else if (parsedField.kind === "bullet" && currentField) {
      const valueText = parsedField.value.trimEnd(), valueStart = line.start + parsedField.valueStart;
      currentField.valueSegments.push({ text: valueText, base: valueStart, line: i + 1 });
      scanSegments.push({ text: valueText, base: valueStart, line: i + 1 });
      previousBlank = false;
      continue;
    } else if (parsedField.kind !== "blank") currentField = null;

    if (lineText.trim() === "") {
      previousBlank = true;
      continue;
    }

    scanSegments.push({ text: lineText, base: line.start, line: i + 1 });
    previousBlank = false;
  }

  return { lines, headings, referenceDefinitions, fieldLines, scanSegments, codeLineFlags };
}

function makeHeading(docText, rawText, level, syntax, lineInfo) {
  const trimmedLead = lineInfo.text.length - lineInfo.text.trimStart().length;
  const labelStartInLine = syntax === "ATX" ? labelStartForAtx(lineInfo.text, rawText) : trimmedLead;
  void docText;
  return {
    level,
    syntax,
    rawText,
    line: null, // filled by caller (1-based)
    column: labelStartInLine + 1,
    segStart: lineInfo.start + labelStartInLine,
    segEnd: lineInfo.start + labelStartInLine + rawText.length,
    blockLineStart: lineInfo.start,
  };
}

function labelStartForAtx(lineText, rawText) {
  const hashes = /^ {0,3}#{1,6}[ \t]?/u.exec(lineText);
  if (!hashes) return lineText.indexOf(rawText) >= 0 ? lineText.indexOf(rawText) : 0;
  const start = hashes[0].length;
  const found = lineText.indexOf(rawText, start);
  return found >= 0 ? found : start;
}

function recordReferenceDefinition(text, line, match, target) {
  const rest = match[2];
  let rawDestination = "";
  let destStartInRest = 0;
  let destEndInRest = 0;
  if (rest.startsWith("<")) {
    const close = rest.indexOf(">");
    if (close > 1) {
      rawDestination = rest.slice(1, close);
      destStartInRest = 1;
      destEndInRest = close;
    }
  } else {
    const spaceOrEnd = /\s/u.exec(rest);
    const end = spaceOrEnd ? spaceOrEnd.index : rest.length;
    rawDestination = rest.slice(0, end);
    destStartInRest = 0;
    destEndInRest = end;
  }
  if (destEndInRest <= destStartInRest) {
    rawDestination = "";
    destStartInRest = 0;
    destEndInRest = 0;
  }
  const absoluteStart = line.start + match.index + match[0].length - rest.length + destStartInRest;
  const absoluteEnd = absoluteStart + (destEndInRest - destStartInRest);
  const key = normalizeLabel(match[1]);
  if (!target.has(key)) {
    target.set(key, {
      rawDestination,
      destinationSpan: { charStart: absoluteStart, charEnd: absoluteEnd },
      line: null,
    });
    void text;
  }
}

export function normalizeLabel(label) {
  return label.replace(/\s+/gu, " ").trim().toLowerCase();
}
