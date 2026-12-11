import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { lstat, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { assessTestRun } from "../scripts/tool-surface-mutation-core.mjs";

const reporter = new URL("../scripts/tool-surface-test-reporter.mjs", import.meta.url).href;
const missingPackage = "omp-mutation-regression-package-that-does-not-exist";

for (const { label, assertion, baseline, mutant, errorCode } of [
  {
    label: "synchronous module loading failure wrapped by assert.throws",
    assertion: "assert.throws(reject, /EXPECTED_DOMAIN_ERROR/, 'deciding assertion')",
    baseline: "export function reject() { throw new Error('EXPECTED_DOMAIN_ERROR'); }",
    mutant: `import { createRequire } from 'node:module'; const require = createRequire(import.meta.url); export function reject() { require('${missingPackage}'); }`,
    errorCode: "MODULE_NOT_FOUND",
  },
  {
    label: "ESM module loading failure wrapped by assert.rejects",
    assertion: "await assert.rejects(reject, /EXPECTED_DOMAIN_ERROR/, 'deciding assertion')",
    baseline: "export async function reject() { throw new Error('EXPECTED_DOMAIN_ERROR'); }",
    mutant: `export async function reject() { await import('${missingPackage}'); }`,
    errorCode: "ERR_MODULE_NOT_FOUND",
  },
]) {
  test(label, async (t) => {
    const root = path.resolve(await mkdtemp(path.join(tmpdir(), "omp-mut-regression-")));
    t.after(async () => {
      if (path.dirname(root) !== path.resolve(tmpdir()) || !path.basename(root).startsWith("omp-mut-regression-")) {
        throw new Error("unsafe test scratch");
      }
      if ((await lstat(root)).isSymbolicLink()) throw new Error("refusing symlink test scratch");
      await rm(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
    });

    const fixture = path.join(root, "fixture.test.mjs");
    const product = path.join(root, "product.mjs");
    await writeFile(fixture, `import { test } from 'node:test'; import assert from 'node:assert/strict'; import { reject } from './product.mjs';\ntest('expected leaf', async () => { ${assertion}; });\n`);

    function run(mutated) {
      const env = { ...process.env };
      delete env.NODE_TEST_CONTEXT;
      const child = spawnSync(process.execPath, ["--test", `--test-reporter=${reporter}`, fixture], {
        cwd: root, encoding: "utf8", timeout: 10000, windowsHide: true, env,
      });
      let events;
      try { events = child.stdout.split(/\r?\n/u).filter(Boolean).map((line) => JSON.parse(line)); }
      catch { events = null; }
      return assessTestRun({ exitCode: child.status, signal: child.signal, error: child.error?.message, events }, {
        names: ["expected leaf"], testFile: fixture, mutant: mutated,
        decidingName: "expected leaf", marker: "deciding assertion",
      });
    }

    await writeFile(product, baseline);
    assert.equal(run(false).status, "PASS", "the expected domain rejection must pass on the original input");
    await writeFile(product, mutant);
    const probe = spawnSync(process.execPath, ["--input-type=module", "--eval",
      `import { reject } from ${JSON.stringify(pathToFileURL(product).href)}; try { await reject(); process.exitCode = 1; } catch (error) { console.log(error.code); }`,
    ], { cwd: root, encoding: "utf8", timeout: 10000, windowsHide: true });
    assert.equal(probe.status, 0, probe.stderr);
    assert.equal(probe.stdout.trim(), errorCode, "the product must actually raise the intended Node module-load error");
    const result = run(true);
    assert.equal(result.status, "INFRASTRUCTURE", JSON.stringify(result));
  });
}
