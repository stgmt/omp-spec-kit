import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { pathToFileURL } from "node:url";
import { test } from "node:test";
import { materializeCreateRoot } from "../../../src/service/migration-snapshot.js";

const cleanup = { recursive: true, force: true, maxRetries: 20, retryDelay: 250 };
const exec = promisify(execFile);

test("create snapshot is outside the project and excludes hidden top-level specs", async (t) => {
  const source = await mkdtemp(path.join(tmpdir(), "create-snapshot-source-"));
  t.after(() => rm(source, cleanup));
  await mkdir(path.join(source, ".specs", "visible"), { recursive: true });
  await mkdir(path.join(source, ".specs", ".hidden"), { recursive: true });
  await writeFile(path.join(source, ".specs", "visible", "README.md"), "visible content\n");
  await writeFile(path.join(source, ".specs", ".hidden", "README.md"), "hidden content\n");
  const copy = await materializeCreateRoot({ mounts: { projectRoot: async () => source }, project: "team/project" });
  t.after(() => copy.cleanup());
  const relative = path.relative(source, copy.root);
  assert.ok(relative === ".." || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative));
  assert.equal(await readFile(path.join(copy.root, ".specs", "visible", "README.md"), "utf8"), "visible content\n");
  assert.deepEqual(await readdir(path.join(copy.root, ".specs")), ["visible"]);
  await writeFile(path.join(copy.root, ".specs", "visible", "README.md"), "changed copy\n");
  assert.equal(await readFile(path.join(source, ".specs", "visible", "README.md"), "utf8"), "visible content\n");
  await copy.cleanup();
  await assert.rejects(stat(copy.root), (error) => error.code === "ENOENT");
});

test("a failed create snapshot copy removes its private temporary directory", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "create-snapshot-failure-"));
  t.after(() => rm(root, cleanup));
  const source = path.join(root, "source"), temp = path.join(root, "temp");
  await mkdir(source);
  await mkdir(temp);
  const moduleUrl = pathToFileURL(path.resolve("src/service/migration-snapshot.js")).href;
  const program = `import { materializeCreateRoot } from ${JSON.stringify(moduleUrl)};
    import { readdir } from "node:fs/promises";
    try { await materializeCreateRoot({ mounts: { projectRoot: async () => process.env.CREATE_TEST_SOURCE }, project: "team/project" });
      process.stdout.write(JSON.stringify({ unexpectedlySucceeded: true }));
    } catch (error) {
      process.stdout.write(JSON.stringify({ code: error.code, remaining: await readdir(process.env.CREATE_TEST_TEMP) }));
    }`;
  const child = await exec(process.execPath, ["--input-type=module", "-e", program], { env: { ...process.env,
    CREATE_TEST_SOURCE: source, CREATE_TEST_TEMP: temp, TEMP: temp, TMP: temp, TMPDIR: temp }, windowsHide: true });
  assert.deepEqual(JSON.parse(child.stdout), { code: "ENOENT", remaining: [] });
});
