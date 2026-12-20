/**
 * Register the bundled guidance skills from the package at load time.
 *
 * The bodies are read from the installed package, so a package upgrade changes
 * the instructions without leaving a stale copy in `~/.agents/skills`. Raw
 * upstream tool names are rewritten to the DSH-qualified names the model
 * actually sees.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { mapToolNamesInText } from "./tool-names.js";

export const SKILL_NAMES = Object.freeze(["spec-inventory", "spec-elicitation", "engineering-anti-bike", "bpmn-process-authoring", "spec-grill"]);
const packageRoot = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

function unquote(value) {
  const trimmed = value.trim();
  if (trimmed.startsWith('"') && trimmed.endsWith('"')) {
    try {
      return JSON.parse(trimmed);
    } catch {
      return trimmed.slice(1, -1);
    }
  }
  if (trimmed.startsWith("'") && trimmed.endsWith("'")) return trimmed.slice(1, -1);
  return trimmed;
}

/** Minimal frontmatter reader for the package's own SKILL.md files. */
export function parseSkillMarkdown(text) {
  const withoutBom = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  if (!withoutBom.startsWith("---\n")) {
    throw new Error("SKILL.md must start with a YAML frontmatter block");
  }
  const end = withoutBom.indexOf("\n---", 4);
  if (end === -1) throw new Error("SKILL.md frontmatter is not terminated");
  const frontmatter = withoutBom.slice(4, end);
  const body = withoutBom.slice(end + 4).replace(/^\r?\n/u, "");
  const data = {};
  for (const line of frontmatter.split(/\r?\n/u)) {
    if (line.trim() === "" || line.trimStart().startsWith("#")) continue;
    if (/^\s/u.test(line)) continue;
    const colon = line.indexOf(":");
    if (colon <= 0) continue;
    const key = line.slice(0, colon).trim();
    data[key] = unquote(line.slice(colon + 1));
  }
  if (typeof data.name !== "string" || data.name === "") throw new Error("SKILL.md frontmatter has no name");
  if (typeof data.description !== "string" || data.description === "") {
    throw new Error(`skill ${data.name} has no description`);
  }
  return {
    name: data.name,
    description: data.description,
    ...(typeof data.whenToUse === "string" && data.whenToUse !== "" ? { whenToUse: data.whenToUse } : {}),
    content: body,
  };
}

/** Load and map the package-owned skills without touching the user's tree. */
export function loadRuntimeSkills({ root = packageRoot } = {}) {
  return SKILL_NAMES.map((name) => {
    const file = path.join(root, "skills", name, "SKILL.md");
    const parsed = parseSkillMarkdown(readFileSync(file, "utf8"));
    if (parsed.name !== name) {
      throw new Error(`skill directory ${name} declares name ${parsed.name}`);
    }
    return {
      name,
      description: mapToolNamesInText(parsed.description),
      ...(parsed.whenToUse === undefined ? {} : { whenToUse: mapToolNamesInText(parsed.whenToUse) }),
      content: mapToolNamesInText(parsed.content),
      path: file,
      source: "runtime",
      provider: "omp-spec-kit",
      resourceBase: { kind: "directory", path: path.dirname(file) },
    };
  });
}

export const name = "omp-spec-kit-skills";
export const inject = ["skills", "agents"];

function registerSkill(registry, effect, skill) {
  const register = () => registry.register(skill);
  if (typeof effect === "function") effect(register);
  else register();
}

export function apply(ctx) {
  const skills = loadRuntimeSkills();
  for (const skill of skills) registerSkill(ctx.skills, ctx.effect?.bind(ctx), skill);

  // A scoped skill provider (for example the user filesystem provider mounted
  // in an agent's preset) wins a duplicate name by layer before rank. Register
  // the runtime bodies again in the agent's own layer so package guidance
  // outranks a same-name user copy without deleting the user's files.
  const registered = new WeakSet();
  const registerForAgent = (agent) => {
    if (registered.has(agent)) return;
    registered.add(agent);
    try {
      const registry = agent.ctx.get?.("skills");
      if (registry === undefined || typeof registry.register !== "function") return;
      for (const skill of skills) registerSkill(registry, agent.ctx.effect?.bind(agent.ctx), skill);
    } catch (error) {
      ctx.logger?.warn?.(`[omp-spec-kit] agent skill registration failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  };

  for (const agent of ctx.agents.list()) registerForAgent(agent);
  ctx.on("agent/created", ({ agent }) => registerForAgent(agent));
}