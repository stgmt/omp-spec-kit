export const name = "dsh-e2e-probe";
export const inject = ["tools"];

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export async function apply(ctx) {
  try {
    let tools = [];
    for (let attempt = 0; attempt < 600; attempt += 1) {
      tools = ctx.tools.definitions().map((definition) => definition.name)
        .filter((name) => name.startsWith("mcp__omp-spec-kit__"));
      if (tools.length >= 9) break;
      await sleep(100);
    }
    let skills = [];
    try {
      const registry = ctx.get("skills");
      if (registry !== undefined) {
        skills = (await registry.list({ cwd: process.cwd() }))
          .filter((entry) => ["spec-inventory", "spec-elicitation", "engineering-anti-bike", "bpmn-process-authoring", "spec-grill"].includes(entry.name))
          .map((entry) => ({ name: entry.name, provider: entry.provider, source: entry.source, base: entry.resourceBase?.path }))
          .sort((left, right) => left.name.localeCompare(right.name));
      }
    } catch {
      skills = [];
    }
    const execute = async (name, args) => {
      try {
        const batch = await ctx.tools.execute({
          calls: [{ type: "tool-call", id: "e2e-" + Math.random().toString(36).slice(2), name, arguments: JSON.stringify(args) }],
          signal: new AbortController().signal,
        });
        const result = batch.results[0]?.result;
        return {
          isError: result?.isError === true,
          text: Array.isArray(result?.content)
            ? result.content.filter((block) => block.type === "text").map((block) => block.text).join("\n")
            : String(result?.content ?? ""),
        };
      } catch (error) {
        return { isError: true, thrown: String(error?.message ?? error), cause: String(error?.cause?.message ?? error?.cause ?? "") };
      }
    };
    const result = {
      tools: tools.sort(),
      skills,
      cwd: process.cwd(),
      denyRead: await execute("read", { file_path: ".specs/spec.md" }),
      allowRead: await execute("read", { file_path: "README.md" }),
      denySpec: await execute("mcp__omp-spec-kit__spec_catalog", {}),
      allowSpec: await execute("mcp__omp-spec-kit__spec_catalog", { project: "owner/project" }),
    };
    console.log("E2E_RESULT " + JSON.stringify(result));
  } catch (error) {
    console.log("E2E_FAIL " + String(error?.stack ?? error));
  }
  await sleep(50);
  process.exit(0);
}