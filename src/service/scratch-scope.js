import { canonicalDocumentKind, isLegacySpecificationDocument } from "../kernel/types.js";

// Other tracked files remain in the Git index and are never materialized.
export function scratchMaterializesPath(file, spec, { includeAssets = false } = {}) {
  if (typeof file !== "string" || typeof spec !== "string") return false;
  if ([".spec-kit.json", ".gitignore", ".gitattributes", ".specs/.gitignore", ".specs/.gitattributes",
    `.specs/${spec}/.gitignore`, `.specs/${spec}/.gitattributes`].includes(file)) return true;
  const prefix = `.specs/${spec}/`;
  if (!file.startsWith(prefix)) return false;
  const rest = file.slice(prefix.length);
  if (!rest || rest.split("/").some((part) => !part || part === "." || part === ".." || part.includes("\\"))) return false;
  if (includeAssets) return true;
  return !rest.includes("/") && (canonicalDocumentKind(rest, spec) !== null || isLegacySpecificationDocument(rest, spec));
}
