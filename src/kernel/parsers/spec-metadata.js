import { splitLinesKeepEnds } from "./md-blocks.js";
import MarkdownIt from "../vendor/markdown-it.js";

// Only fields in the README's root prose are specification metadata. A line
// in a subsection or code sample can describe an entirely different object.
const FIELD = /^([ ]{0,3}(?:(?:[-*+]|\d{1,9}[.)])[ \t]+)?(?:\*\*)?[ \t]*(Status|Version)[ \t]*(?:\*\*)?[ \t]*:(?:\*\*)?)([^\r\n]*)(\r?)$/iu;
const STATUSES = new Set(["DRAFT", "ACTIVE", "BACKLOG"]);
const blockParser = new MarkdownIt({ html: true });

export function parseSpecMetadata(text) {
  const source = typeof text === "string" ? text : "";
  const hasBom = source.startsWith("\uFEFF");
  // The scanner assumes normalized LF; substitutions preserve UTF-16 offsets.
  const normalized = source.replace(/\r(?=\n)/gu, " ").replace(/\r(?!\n)/gu, "\n");
  const scanText = hasBom ? ` ${normalized.slice(1)}` : normalized;
  const lines = splitLinesKeepEnds(scanText);
  const tokens = [];
  blockParser.block.parse(scanText, blockParser, {}, tokens);
  const rootHeading = tokens.find((token) => token.type === "heading_open" && token.level === 0 &&
    token.map && /^h[2-6]$/u.test(token.tag));
  const rootTitle = tokens.find((token) => token.type === "heading_open" && token.level === 0 && token.map && token.tag === "h1" &&
    (!rootHeading || token.map[0] < rootHeading.map[0]));
  const end = rootHeading ? lines[rootHeading.map[0]].start : source.length;
  const eligible = new Set(), listItems = new Map();
  for (const token of tokens) {
    // A root Markdown paragraph is eligible. A legacy bullet metadata field
    // is eligible only on the first line of an actual top-level list item;
    // lazy list or blockquote continuation remains ordinary nested content.
    if (token.type === "paragraph_open" && token.level === 0 && token.map) {
      for (let line = token.map[0]; line < token.map[1]; line += 1) eligible.add(line);
    } else if (token.type === "list_item_open" && token.level === 1 && token.map) {
      eligible.add(token.map[0]);
      listItems.set(token.map[0], token.map[1]);
    }
  }
  const found = { status: [], version: [] };
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    if (line.start >= end) break;
    if (!eligible.has(index)) continue;
    const start = line.start + (index === 0 && hasBom ? 1 : 0);
    const raw = source.slice(start, line.endExcludingNewline);
    const match = FIELD.exec(raw);
    if (!match) continue;
    const name = match[2].toLowerCase();
    const rawValue = match[3].trim();
    const normalizedValue = name === "status" ? rawValue.toUpperCase() : rawValue;
    const known = name === "status" ? STATUSES.has(normalizedValue) : rawValue.length > 0;
    const canonicalPrefix = match[1] === `${name === "status" ? "Status" : "Version"}:`;
    const canonicalValue = name !== "status" || rawValue === normalizedValue;
    const state = !known ? "invalid" : canonicalPrefix && canonicalValue ? "valid" : "unconfirmed";
    found[name].push({ state, value: rawValue, normalizedValue: known ? normalizedValue : null,
      line: index + 1, start, end: line.endExcludingNewline, prefix: match[1], raw,
      ...(listItems.has(index) ? { listEndLine: listItems.get(index) } : {}) });
  }
  const field = (entries) => entries.length === 0 ? { state: "missing", value: null, normalizedValue: null }
    : entries.length === 1 ? entries[0] : { state: "duplicate", value: null, normalizedValue: null,
      raw: entries.map((entry) => entry.raw).join("\n"), lines: entries.map((entry) => entry.line) };
  return { status: field(found.status), version: field(found.version), rootEnd: end,
    rootTitle: rootTitle ? { startLine: rootTitle.map[0], endLine: rootTitle.map[1] - 1 } : null };
}

export function specMetadataIssue(metadata, names = ["status", "version"]) {
  for (const name of names) {
    const field = metadata[name];
    if (!["invalid", "duplicate", "unconfirmed"].includes(field.state)) continue;
    const label = name === "status" ? "Status" : "Version";
    const location = field.line ? ` at line ${field.line}` : field.lines ? ` at lines ${field.lines.join(", ")}` : "";
    const detail = field.state === "duplicate" ? "appears more than once"
      : field.state === "invalid" ? (name === "status" ? "is empty or not a recognized lifecycle value" : "is empty")
      : "uses a legacy format that needs explicit owner confirmation";
    return { code: "SPEC_METADATA_INVALID", field: label, state: field.state,
      message: `README root ${label}${location} ${detail}; inspect README.md and explicitly correct the root field before this operation` };
  }
  return null;
}

// A legacy spelling is not authoritative. It may be normalized only in an
// explicit owner operation, and a status cannot be silently reinterpreted.
export function specMetadataTransitionIssue(before, after, { ownerResolution = false, allowActiveVersionBump = false } = {}) {
  const issue = specMetadataIssue(after);
  if (issue) return issue;
  for (const name of ["status", "version"]) {
    const source = before[name], target = after[name];
    if (!["invalid", "duplicate", "unconfirmed"].includes(source.state)) continue;
    if (ownerResolution && source.state === "unconfirmed" && target.state === "valid" &&
        (target.value === source.normalizedValue || (name === "version" && allowActiveVersionBump &&
          before.status.normalizedValue === "ACTIVE" && after.status.value === "ACTIVE"))) continue;
    const oldIssue = specMetadataIssue(before, [name]);
    return { ...oldIssue, message: `${oldIssue.message}; an owner may explicitly normalize a recognized legacy field` };
  }
  return null;
}
