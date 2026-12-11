// Local owner proofs must use the repository containing the selected project,
// regardless of Git variables inherited from a parent hook or process. Preserve
// an explicitly supplied author identity for the owner's isolated review commit.
const IDENTITY = /^GIT_(?:AUTHOR|COMMITTER)_(?:NAME|EMAIL|DATE)$/iu;

export function localGitEnvironment({ source = process.env, preserveIdentity = false } = {}) {
  const env = { ...source };
  for (const name of Object.keys(env)) {
    if (/^GIT_/iu.test(name) && !(preserveIdentity && IDENTITY.test(name))) delete env[name];
  }
  // A replace ref must not silently change the contents of an approved SHA.
  env.GIT_NO_REPLACE_OBJECTS = "1";
  return env;
}
