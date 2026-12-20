import { extractReferenceTarget, isValidSpecSlug, localIdKind, splitCanonicalId } from "../kernel/identity.js";
import { endpointAllowed } from "../kernel/graph/resolve-edges.js";
import { scanBlocks } from "../kernel/parsers/md-blocks.js";
import { extractPipeTables, tokenizeTargets } from "../kernel/parsers/markdown.js";

const REQUIRED_FIELDS = new Set(["Requirements", "Implements", "Refs", "Related", "Depends On"]);
const REQUIREMENT_KINDS = new Set(["FUNCTIONAL_REQUIREMENT", "NON_FUNCTIONAL_REQUIREMENT", "ACCEPTANCE_CRITERION"]);

function overlaps(left, right) {
  return left?.startOffset < right?.endOffset && right?.startOffset < left?.endOffset;
}

/** Resolve task links through the kernel's own Markdown links and headings. */
export function taskReferenceLinks({ graph, task }) {
  if (!Array.isArray(graph?.markdownLinkOccurrences) || !Array.isArray(graph?.markdownHeadingOccurrences) ||
      !Array.isArray(graph?.referenceOccurrences) || typeof task?.body !== "string" || !task.span?.path) {
    return { links: [], spans: [], findings: [] };
  }
  const headings = graph.markdownHeadingOccurrences;
  const taskHeadings = headings.filter((heading) => heading.path === task.span.path &&
    heading.span?.startOffset === task.span.startOffset);
  if (taskHeadings.length !== 1) return { links: [], spans: [], findings: [{ code: "CROSS_SPEC_REFERENCE_UNAVAILABLE", message: "The task heading is absent or ambiguous" }] };
  const taskHeading = taskHeadings[0];
  const bodyBase = task.span.endOffset + 1;
  const blocks = scanBlocks(task.body);
  const ranges = blocks.fieldLines.filter((field) => REQUIRED_FIELDS.has(field.name)).flatMap((field) =>
    (field.valueSegments ?? [{ text: field.valueText, base: field.valueStart }]).map((segment) => ({
      field: field.name, start: bodyBase + segment.base, end: bodyBase + segment.base + segment.text.length,
    })));
  for (const table of extractPipeTables(task.body)) {
    if (blocks.codeLineFlags[table.startLine - 1]) continue;
    for (const [column, header] of table.header.entries()) {
      const field = header.text.trim();
      if (!REQUIRED_FIELDS.has(field)) continue;
      for (const row of table.rows) if (row[column]) ranges.push({ field,
        start: bodyBase + row[column].charStart, end: bodyBase + row[column].charEnd });
    }
  }
  const references = graph.referenceOccurrences.filter((entry) => entry.sourceCanonicalId === task.canonicalId &&
    ["REFS", "IMPLEMENTS", "DEPENDS_ON"].includes(entry.requestedEdgeType));
  const links = [];
  const spans = [];
  const findings = [];
  for (const link of graph.markdownLinkOccurrences) {
    if (link.path !== task.span.path || link.useSpan.startOffset < taskHeading.sectionSpan.startOffset ||
        link.useSpan.startOffset >= taskHeading.sectionSpan.endOffset) continue;
    const field = ranges.find((range) => link.useSpan.startOffset >= range.start && link.useSpan.startOffset < range.end)?.field ?? null;
    const referenced = references.some((entry) => entry.span?.path === link.path && overlaps(entry.span, link.useSpan));
    if (!field && !referenced) continue;
    spans.push(link.useSpan);
    // BPMN element ids are deliberately permissive words, so a prose link
    // label ("See alpha requirement") must not turn ordinary words into entity
    // labels. Only actual referenced identities participate in label checks.
    const referencedIdentity = ({ text }) => {
      const target = extractReferenceTarget(text)?.target;
      if (!target) return null;
      const qualified = splitCanonicalId(target);
      const kind = qualified ? localIdKind(qualified.localId) : localIdKind(target);
      return kind === "BPMN_ELEMENT" ? null : target;
    };
    const labels = [...new Set(tokenizeTargets(link.labelText ?? "").map(referencedIdentity).filter(Boolean))];
    const exactLabel = String(link.labelText ?? "").trim().replace(/^`|`$/gu, "");
    const malformedLabel = /^(?:[A-Za-z0-9._-]+:)?(?:FR|NFR|AC)-[A-Za-z0-9._-]+$/u.test(exactLabel) && (() => {
      const at = exactLabel.indexOf(":");
      const owner = at < 0 ? task.specSlug : exactLabel.slice(0, at);
      const localId = at < 0 ? exactLabel : exactLabel.slice(at + 1);
      return !isValidSpecSlug(owner) || !REQUIREMENT_KINDS.has(localIdKind(localId));
    })();
    if (malformedLabel) {
      findings.push({ code: "CROSS_SPEC_REFERENCE_MISMATCH", message: "The link label is not a valid requirement identity", target: exactLabel });
      continue;
    }
    let candidates;
    if (link.outcome === "INTERNAL_HEADING") {
      const targetHeadings = headings.filter((heading) => heading.headingOccurrenceId === link.targetHeadingOccurrenceId && heading.path === link.targetPath);
      if (targetHeadings.length !== 1) {
        findings.push({ code: "CROSS_SPEC_REFERENCE_UNAVAILABLE", message: "The linked heading is missing or ambiguous", target: link.rawDestination });
        continue;
      }
      const target = targetHeadings[0];
      candidates = graph.nodes.flatMap((node) => {
        if (["DOCUMENT", "FILE", "ROADMAP"].includes(node.kind) || node.span?.path !== target.path) return [];
        const owners = headings.filter((heading) => heading.path === node.span.path && heading.span?.startOffset === node.span.startOffset &&
          heading.sectionSpan.startOffset <= target.span.startOffset && target.span.startOffset < heading.sectionSpan.endOffset);
        return owners.length === 1 ? [{ node, start: owners[0].sectionSpan.startOffset }] : [];
      }).sort((a, b) => b.start - a.start);
    } else if (link.outcome === "INTERNAL_DOCUMENT" && labels.length === 1) {
      const qualified = splitCanonicalId(labels[0]);
      candidates = graph.nodes.filter((node) => !["DOCUMENT", "FILE", "ROADMAP"].includes(node.kind) && node.span?.path === link.targetPath &&
        (qualified ? node.canonicalId === labels[0] : node.localId === labels[0])).map((node) => ({ node, start: 0 }));
    } else {
      if (field === "Requirements" || field === "Implements" || labels.length) {
        findings.push({ code: "CROSS_SPEC_REFERENCE_UNRESOLVED", message: "A task requirement link does not resolve to an indexed requirement", target: link.rawDestination });
      }
      continue;
    }
    const chosen = candidates[0];
    if (!chosen || (candidates[1] && candidates[1].start === chosen.start)) {
      if (field === "Requirements" || field === "Implements" || labels.length) {
        findings.push({ code: "CROSS_SPEC_REFERENCE_UNAVAILABLE", message: "The linked heading is not a unique indexed entity", target: link.rawDestination });
      }
      continue;
    }
    if ((field === "Requirements" && !REQUIREMENT_KINDS.has(chosen.node.kind)) ||
        (field === "Implements" && !endpointAllowed("IMPLEMENTS", "TASK", chosen.node.kind)) ||
        (field === "Depends On" && !endpointAllowed("DEPENDS_ON", "TASK", chosen.node.kind))) {
      findings.push({ code: "CROSS_SPEC_REFERENCE_MISMATCH", message: "The linked entity is not allowed in this task field", target: link.rawDestination });
      continue;
    }
    if (labels.length > 1 || labels.some((id) => {
      const qualified = splitCanonicalId(id);
      return qualified ? id !== chosen.node.canonicalId : id !== chosen.node.localId;
    })) {
      findings.push({ code: "CROSS_SPEC_REFERENCE_MISMATCH", message: "The link label and its destination identify different entities", target: link.rawDestination });
      continue;
    }
    const from = link.useSpan.startOffset - bodyBase;
    const to = link.useSpan.endOffset - bodyBase;
    const sourceText = from >= 0 && to <= task.body.length ? task.body.slice(from, to) : null;
    if (!sourceText) {
      findings.push({ code: "CROSS_SPEC_REFERENCE_UNAVAILABLE", message: "The linked task source span cannot be verified", target: link.rawDestination });
      continue;
    }
    links.push({ target: chosen.node.canonicalId, field, sourceText, span: link.useSpan });
  }
  return { links, spans, findings };
}
