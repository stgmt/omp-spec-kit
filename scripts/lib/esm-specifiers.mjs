const STATIC_IMPORT = /(?:^|[\n;])\s*(?:import|export)\s+(?:[^"'();]*?\s+from\s+)?["']([^"']+)["']/gu;
const DYNAMIC_IMPORT = /\bimport\s*\(\s*["']([^"']+)["']\s*\)/gu;

/** Return every local or bare ESM specifier a source text imports. */
export function importedSpecifiers(source) {
  const specifiers = [];
  for (const match of source.matchAll(STATIC_IMPORT)) specifiers.push(match[1]);
  for (const match of source.matchAll(DYNAMIC_IMPORT)) specifiers.push(match[1]);
  return specifiers;
}
