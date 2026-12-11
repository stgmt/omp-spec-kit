import { appendFileSync, lstatSync, realpathSync } from "node:fs";
import path from "node:path";
import { prepareOwnedContour } from "../tests/e2e/lib/owned-contour.mjs";

const target = process.env.GITHUB_ENV, runnerTemp = process.env.RUNNER_TEMP;
if (typeof target !== "string" || !path.isAbsolute(target) || typeof runnerTemp !== "string" ||
    !path.isAbsolute(runnerTemp) || !process.env.GITHUB_ACTIONS) {
  throw new Error("run-owned delivery preparation requires the GitHub Actions environment file");
}
const targetInfo = lstatSync(target);
if (!targetInfo.isFile() || targetInfo.isSymbolicLink()) throw new Error("GitHub environment target must be a regular file");
const relative = path.relative(realpathSync(runnerTemp), realpathSync(target));
if (!relative || relative === ".." || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) throw new Error("GitHub environment target is outside the runner temporary directory");
const variables = await prepareOwnedContour();
for (const [key, value] of Object.entries(variables)) {
  if (/[\r\n]/u.test(value)) throw new Error("invalid run-owned delivery environment value");
  appendFileSync(target, `${key}=${value}\n`);
}
