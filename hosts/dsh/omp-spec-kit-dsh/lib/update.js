/** Apply published stable releases through the host's transactional bundle manager. */
const RELEASES = "https://api.github.com/repos/stgmt/omp-spec-kit/releases/latest";
const DOWNLOADS = "https://github.com/stgmt/omp-spec-kit/releases/download";
const SOURCE = "git+https://github.com/stgmt/omp-spec-kit.git";
const CHECK_INTERVAL = 6 * 60 * 60 * 1000;
const BUSY_INTERVAL = 60 * 1000;

export const name = "omp-spec-kit-update";
export const inject = ["pluginManager", "agents"];

function version(value) {
  const match = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/u.exec(value ?? "");
  return match?.slice(1).map(Number);
}

function newer(left, right) {
  const a = version(left);
  const b = version(right);
  if (!a || !b || [...a, ...b].some((n) => !Number.isSafeInteger(n))) return false;
  for (let i = 0; i < 3; i += 1) if (a[i] !== b[i]) return a[i] > b[i];
  return false;
}

async function json(url) {
  const response = await fetch(url, { headers: { Accept: "application/vnd.github+json" }, signal: AbortSignal.timeout(15_000) });
  if (!response.ok) throw new Error(`release lookup failed (${response.status})`);
  return response.json();
}

export function apply(ctx) {
  ctx.effect(() => {
    let disposed = false;
    let timer;
    const busy = () => ctx.agents.list().some((agent) => agent.status === "running");
    const schedule = (delay) => {
      if (disposed) return;
      timer = setTimeout(() => { void check(); }, delay);
      timer.unref?.();
    };
    const check = async () => {
      let delay = CHECK_INTERVAL;
      try {
        if (busy()) { delay = BUSY_INTERVAL; return; }
        const bundle = (await ctx.pluginManager.listBundles()).find((entry) => entry.name === "omp-spec-kit" && entry.installed);
        if (!bundle || bundle.update !== "git") return;
        const release = await json(RELEASES);
        const tag = release?.tag_name;
        if (release?.draft !== false || release?.prerelease !== false || typeof tag !== "string" || !tag.startsWith("v")) return;
        const target = tag.slice(1);
        if (!newer(target, bundle.version)) return;
        const candidate = await json(`${DOWNLOADS}/${tag}/candidate.json`);
        if (candidate?.schema !== "omp-spec-kit-release-candidate@2" || candidate.tag !== tag || candidate.version !== target
          || !/^[0-9a-f]{40}$/u.test(candidate.commit ?? "")) throw new Error("release candidate identity is invalid");
        if (disposed) return;
        if (busy()) { delay = BUSY_INTERVAL; return; }
        const result = await ctx.pluginManager.updateBundle("omp-spec-kit", target, {
          spec: `${SOURCE}#${candidate.commit}&path:plugins/omp-spec-kit`,
          requestId: `omp-spec-kit-update-${target}`,
        });
        if (result.result?.application === "failed" || result.result?.application === "cancelled") {
          throw new Error(`host rejected update to ${target} at ${result.step}: ${result.result?.error?.code ?? "unknown"}`);
        }
        ctx.logger?.info?.(`[omp-spec-kit] release ${target} installed (${result.result?.application ?? "unknown"})`);
      } catch (error) {
        delay = 5 * BUSY_INTERVAL;
        ctx.logger?.warn?.(`[omp-spec-kit] update check: ${error instanceof Error ? error.message : String(error)}`);
      } finally {
        schedule(delay);
      }
    };
    schedule(1000);
    return () => { disposed = true; clearTimeout(timer); };
  });
}
