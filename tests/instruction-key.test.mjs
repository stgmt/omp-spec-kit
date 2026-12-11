import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, readFile, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { loadInstructionKey } from "../src/service/instruction-context.js";
import { removeTempRepo } from "./helpers/kernel-world.mjs";

const exec = promisify(execFile);
test("parallel hosted processes persist one private instruction key and fail closed on corrupt storage", async (t) => {
  const base = await mkdtemp(path.join(tmpdir(), "omp-instruction-key-"));
  t.after(() => removeTempRepo(base));
  const store = path.join(base, "registry.db");
  const moduleUrl = pathToFileURL(path.resolve("src/service/instruction-context.js")).href;
  const script = `import { loadInstructionKey } from ${JSON.stringify(moduleUrl)};
    import { createHash } from "node:crypto";
    const key = await loadInstructionKey(process.env.INSTRUCTION_TEST_STORE);
    process.stdout.write(createHash("sha256").update(key).digest("hex"));`;
  const runs = await Promise.all(Array.from({ length: 8 }, () => exec(process.execPath, ["--input-type=module", "-e", script],
    { env: { ...process.env, INSTRUCTION_TEST_STORE: store } })));
  const hashes = runs.map((run) => run.stdout);
  assert.equal(new Set(hashes).size, 1);
  assert.match(hashes[0], /^[a-f0-9]{64}$/u);
  const keyPath = `${store}.instruction-key`;
  assert.equal((await readFile(keyPath)).length, 32);
  if (process.platform !== "win32") assert.equal((await stat(keyPath)).mode & 0o077, 0);
  await writeFile(keyPath, "broken");
  await assert.rejects(loadInstructionKey(store), /invalid/u);
  const blocker = path.join(base, "not-a-directory");
  await writeFile(blocker, "x");
  await assert.rejects(loadInstructionKey(path.join(blocker, "registry.db")));
});
