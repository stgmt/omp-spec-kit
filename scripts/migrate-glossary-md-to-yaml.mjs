#!/usr/bin/env node
// One-shot project glossary migration: glossary/<owner>/<project>/GLOSSARY.md
// on the `glossary` branch -> GLOSSARY.yaml. Preview by default; `--apply`
// commits the replacement locally. The runtime store reads YAML only.
import process from "node:process";
import { migrateGlossaryInRepository } from "./lib/glossary-migration.mjs";

const USAGE = [
  "Usage: node scripts/migrate-glossary-md-to-yaml.mjs --project <owner/project> [--branch glossary] [--apply] [--cwd <repository>]",
  "",
  "Without --apply the command prints the YAML preview and changes nothing.",
  "With --apply it commits GLOSSARY.yaml and removes GLOSSARY.md for the project on the local glossary branch.",
].join("\n");

function parseArgs(argv) {
  const options = { apply: false, branch: "glossary", cwd: process.cwd(), project: null };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--help" || arg === "-h") return { help: true };
    if (arg === "--apply") { options.apply = true; continue; }
    if (arg === "--project" || arg === "--branch" || arg === "--cwd") {
      const value = argv[index + 1];
      if (!value || value.startsWith("--")) throw new Error(`${arg} needs a value`);
      options[arg.slice(2)] = value;
      index += 1;
      continue;
    }
    throw new Error(`unknown argument: ${arg}`);
  }
  if (!options.project) throw new Error("--project <owner/project> is required");
  return options;
}

try {
  const options = parseArgs(process.argv.slice(2));
  if (options.help) {
    process.stdout.write(`${USAGE}\n`);
    process.exit(0);
  }
  const result = migrateGlossaryInRepository(options);
  if (result.status === "preview") {
    process.stdout.write(result.yaml);
    process.stderr.write(`Preview only: ${result.legacyPath} would be replaced by ${result.yamlPath} (${result.terms.length} terms). Rerun with --apply to commit.\n`);
  } else if (result.status === "already-migrated") {
    process.stdout.write(`Already migrated: ${result.yamlPath} is valid YAML with ${result.terms.length} terms on ${result.targetRef} (${result.commit}).\n`);
  } else {
    process.stdout.write(`Migrated ${result.legacyPath} -> ${result.yamlPath} (${result.terms.length} terms) in commit ${result.commit} on ${result.targetRef}.\n`);
  }
} catch (error) {
  process.stderr.write(`glossary migration refused: ${error?.code ? `${error.code}: ` : ""}${error?.message ?? error}\n`);
  process.exitCode = 1;
}
