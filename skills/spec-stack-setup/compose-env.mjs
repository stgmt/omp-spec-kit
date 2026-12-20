// Compose expands variables even for services in inactive profiles. Supply
// placeholders only to this child process when the optional writeback profile
// is demonstrably disabled; never replace a value provided by the operator.
export function composeEnvironment({ env, args = [], hasEnvFile = false }) {
  const result = { ...env };
  const profiles = String(env.COMPOSE_PROFILES ?? "").split(",").map((item) => item.trim());
  for (let index = 0; index < args.length; index++) {
    if (args[index] === "--profile") profiles.push(args[index + 1]);
    else if (args[index].startsWith("--profile=")) profiles.push(args[index].slice("--profile=".length));
  }
  const unknownProfile = hasEnvFile || Boolean(env.COMPOSE_ENV_FILES);
  if (!unknownProfile && !profiles.includes("writeback") && !profiles.includes("*")) {
    for (const name of ["YOUTRACK_TOKEN", "SPEC_AGENT_TOKEN", "SPEC_WRITEBACK_TOKEN"]) {
      if (!result[name]) result[name] = "inactive-writeback-profile";
    }
    if (!result.SPEC_SYNC_MARKER_KEY) result.SPEC_SYNC_MARKER_KEY = "demo-projection-marker-key-not-for-production";
  }
  return result;
}
