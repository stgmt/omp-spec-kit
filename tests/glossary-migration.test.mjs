import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { convertLegacyGlossaryMarkdown, migrateGlossaryInRepository } from "../scripts/lib/glossary-migration.mjs";
import { parseGlossary } from "../src/kernel/glossary.js";

const LEGACY = [
  "# Глоссарий",
  "",
  "| id | термин | определение | запрещённые формы |",
  "|---|---|---|---|",
  "| pool | пул | Элемент пула ресурсов. | сиденье; место |",
  "| seat | место | Позиция в зале. |  |",
  "",
].join("\n");

function git(cwd, args) {
  return execFileSync("git", ["-C", cwd, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], windowsHide: true }).trim();
}

async function withRepository(run, { createGlossaryBranch = true } = {}) {
  const root = await mkdtemp(path.join(tmpdir(), "omp-glossary-migrate-"));
  try {
    git(root, ["init", "-b", "main"]);
    git(root, ["config", "user.name", "Glossary Migration Test"]);
    git(root, ["config", "user.email", "glossary-migration@example.invalid"]);
    await writeFile(path.join(root, "README.md"), "# Fixture\n", "utf8");
    git(root, ["add", "README.md"]);
    git(root, ["commit", "-m", "initial"]);
    if (createGlossaryBranch) {
      git(root, ["checkout", "--orphan", "glossary"]);
      git(root, ["rm", "-rf", "."]);
      const own = path.join(root, "glossary", "acme", "booking");
      const other = path.join(root, "glossary", "acme", "other");
      await mkdir(own, { recursive: true });
      await mkdir(other, { recursive: true });
      await writeFile(path.join(own, "GLOSSARY.md"), LEGACY, "utf8");
      await writeFile(path.join(other, "GLOSSARY.yaml"), "schema: omp-spec-kit/glossary@1\nterms: {}\n", "utf8");
      git(root, ["add", "glossary"]);
      git(root, ["commit", "-m", "seed glossaries"]);
      git(root, ["checkout", "main"]);
    }
    return await run(root);
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
}

describe("legacy glossary conversion", () => {
  it("converts Markdown terms, definitions and forbidden forms into valid YAML", () => {
    const result = convertLegacyGlossaryMarkdown(LEGACY);
    const parsed = parseGlossary(result.yaml);
    assert.equal(parsed.ok, true, JSON.stringify(parsed.errors));
    assert.deepEqual(parsed.terms.map((term) => term.term), ["место", "пул"]);
    const pool = parsed.terms.find((term) => term.term === "пул");
    assert.equal(pool.definition, "Элемент пула ресурсов.");
    assert.deepEqual(pool.forbiddenForms, ["сиденье", "место"]);
    assert.match(result.yaml, /schema: omp-spec-kit\/glossary@1/u);
    assert.equal(result.legacyTerms, 2);
  });

  it("refuses invalid legacy Markdown instead of producing a partial glossary", () => {
    assert.throws(
      () => convertLegacyGlossaryMarkdown("# Not a glossary\n"),
      (error) => error.code === "GLOSSARY_LEGACY_INVALID" && error.errors.length > 0,
    );
  });
});

describe("glossary branch migration", () => {
  it("previews without changing the branch", async () => {
    await withRepository(async (root) => {
      const before = git(root, ["rev-parse", "refs/heads/glossary"]);
      const result = migrateGlossaryInRepository({ cwd: root, project: "acme/booking" });
      assert.equal(result.status, "preview");
      assert.equal(result.changed, false);
      assert.equal(result.yamlPath, "glossary/acme/booking/GLOSSARY.yaml");
      assert.equal(result.legacyPath, "glossary/acme/booking/GLOSSARY.md");
      assert.match(result.yaml, /пул:/u);
      assert.equal(git(root, ["rev-parse", "refs/heads/glossary"]), before);
    });
  });

  it("replaces GLOSSARY.md with GLOSSARY.yaml in one commit and preserves other projects", async () => {
    await withRepository(async (root) => {
      const before = git(root, ["rev-parse", "refs/heads/glossary"]);
      const otherBefore = git(root, ["show", "refs/heads/glossary:glossary/acme/other/GLOSSARY.yaml"]);
      const result = migrateGlossaryInRepository({ cwd: root, project: "acme/booking", apply: true });
      assert.equal(result.status, "migrated");
      assert.equal(result.changed, true);
      assert.equal(git(root, ["rev-parse", `${result.commit}^`]), before);
      assert.equal(git(root, ["rev-parse", "refs/heads/glossary"]), result.commit);
      const yaml = git(root, ["show", `${result.commit}:${result.yamlPath}`]);
      assert.equal(`${yaml}\n`, result.yaml.endsWith("\n") ? result.yaml : `${result.yaml}\n`);
      assert.equal(parseGlossary(yaml).ok, true);
      assert.equal(git(root, ["show", `${result.commit}:glossary/acme/other/GLOSSARY.yaml`]), otherBefore);
      assert.throws(() => git(root, ["cat-file", "-e", `${result.commit}:${result.legacyPath}`]), /Command failed|fatal/u);
      assert.equal(git(root, ["status", "--porcelain"]), "");
    });
  });

  it("is idempotent after migration and refuses ambiguous dual-format state", async () => {
    await withRepository(async (root) => {
      const first = migrateGlossaryInRepository({ cwd: root, project: "acme/booking", apply: true });
      const second = migrateGlossaryInRepository({ cwd: root, project: "acme/booking", apply: true });
      assert.equal(second.status, "already-migrated");
      assert.equal(second.changed, false);
      assert.equal(second.commit, first.commit);
      assert.equal(second.terms.length, 2);

      git(root, ["checkout", "glossary"]);
      const other = path.join(root, "glossary", "acme", "other");
      await writeFile(path.join(other, "GLOSSARY.md"), LEGACY, "utf8");
      git(root, ["add", "glossary/acme/other/GLOSSARY.md"]);
      git(root, ["commit", "-m", "simulate ambiguous state"]);
      git(root, ["checkout", "main"]);
      assert.throws(
        () => migrateGlossaryInRepository({ cwd: root, project: "acme/other", apply: true }),
        (error) => error.code === "GLOSSARY_MIGRATION_CONFLICT",
      );
    });
  });

  it("refuses a repository without the glossary branch", async () => {
    await withRepository(async (root) => {
      assert.throws(
        () => migrateGlossaryInRepository({ cwd: root, project: "acme/booking" }),
        (error) => error.code === "GLOSSARY_BRANCH_MISSING",
      );
    }, { createGlossaryBranch: false });
  });

  it("runs through the CLI entry point", async () => {
    await withRepository(async (root) => {
      const script = path.resolve(process.cwd(), "scripts", "migrate-glossary-md-to-yaml.mjs");
      const preview = execFileSync(process.execPath, [script, "--project", "acme/booking", "--cwd", root], { encoding: "utf8" });
      assert.match(preview, /schema: omp-spec-kit\/glossary@1/u);
      const applied = execFileSync(process.execPath, [script, "--project", "acme/booking", "--cwd", root, "--apply"], { encoding: "utf8" });
      assert.match(applied, /^Migrated glossary\/acme\/booking\/GLOSSARY\.md -> glossary\/acme\/booking\/GLOSSARY\.yaml/u);
      const again = execFileSync(process.execPath, [script, "--project", "acme/booking", "--cwd", root, "--apply"], { encoding: "utf8" });
      assert.match(again, /^Already migrated:/u);
    });
  });
});
