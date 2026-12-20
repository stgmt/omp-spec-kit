// Synchronous XML tree builder on the vendored saxen pull parser (the same
// parser moddle-xml sits on). The kernel graph build is synchronous, while
// bpmn-moddle/dmn-moddle expose only promise-based fromXML over the same
// synchronous parse, so the corpus parsers project BPMN/DMN semantics from
// this tree instead. Entity decoding, namespace resolution, and
// well-formedness errors stay saxen's.
import Parser from "../vendor/saxen.js";

const NAMESPACES = Object.freeze({
  "http://www.omg.org/spec/BPMN/20100524/MODEL": "bpmn",
  "https://www.omg.org/spec/DMN/20191111/MODEL/": "dmn",
  "https://www.omg.org/spec/DMN/20240210/MODEL/": "dmn",
  "http://www.omg.org/spec/BPMN/20100524/DI": "bpmndi",
  "http://www.omg.org/spec/DD/20100524/DC": "dc",
  "http://www.omg.org/spec/DD/20100524/DI": "di",
  "https://omp.dev/bpmn": "omp",
  "http://www.w3.org/2001/XMLSchema-instance": "xsi",
});

function splitQName(qname) {
  const text = String(qname ?? "");
  const colon = text.indexOf(":");
  if (colon < 0) return { prefix: "", local: text };
  return { prefix: text.slice(0, colon), local: text.slice(colon + 1) };
}

/**
 * Parse XML text into { qname, local, prefix, attrs, children, text } nodes.
 * Returns { root, error } with root null when the text is not well-formed.
 */
export function parseXmlTree(text) {
  const sentinel = { qname: "", local: "", prefix: "", attrs: {}, children: [], text: "" };
  const stack = [sentinel];
  const parser = new Parser({ proxy: true });
  parser.ns({ ...NAMESPACES });
  parser.on("openTag", (obj, decodeStr) => {
    const attrs = {};
    for (const [key, value] of Object.entries(obj.attrs || {})) attrs[key] = decodeStr(value);
    const { prefix, local } = splitQName(obj.name ?? obj.originalName ?? "");
    const node = { qname: obj.name ?? obj.originalName ?? "", local, prefix, attrs, children: [], text: "" };
    stack[stack.length - 1].children.push(node);
    stack.push(node);
  });
  parser.on("closeTag", () => {
    if (stack.length > 1) stack.pop();
  });
  const appendText = (value) => {
    stack[stack.length - 1].text += value;
  };
  parser.on("text", (value, decode) => appendText(decode(value)));
  // saxen calls onCDATA(data, getContext): the second argument is the parse
  // context, not a decoder — CDATA content is appended verbatim.
  parser.on("cdata", (value) => appendText(value));
  try {
    parser.parse(text);
  } catch (error) {
    return { root: null, error };
  }
  return { root: sentinel.children[0] ?? null, error: null };
}

export function childrenByLocal(node, local) {
  return (node?.children ?? []).filter((child) => child.local === local);
}

export function childByLocal(node, local) {
  return childrenByLocal(node, local)[0] ?? null;
}

/** Concatenated descendant text (entity-decoded by the parser callbacks). */
export function allText(node) {
  if (!node) return "";
  let out = node.text;
  for (const child of node.children) out += allText(child);
  return out;
}

/** Depth-first walk over every element node, root included. */
export function walkTree(node, visit) {
  if (!node) return;
  visit(node);
  for (const child of node.children) walkTree(child, visit);
}
