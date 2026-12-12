// Creates an isolated synthetic Git repository for an interactive local-owner
// acceptance check. The path printed on stdout belongs solely to this test.
import { execFile } from "node:child_process";
import { mkdtemp, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { specificationDirectoryDigest } from "../../src/authoring/transactions.js";
import * as fixture from "./migration-fixture.mjs";

const git = promisify(execFile);
const root = await mkdtemp(path.join(tmpdir(), "omp-local-migration-review-"));
const legacyMetadata = process.argv.includes("--legacy-metadata");
const directory = path.join(root, ".specs", fixture.spec);
await mkdir(directory, { recursive: true });
const files = {
  "README.md": legacyMetadata ? "# Legacy\n\nStatus: active\n**Version:** 1.0.0\n" : "# Legacy\n\nStatus: ACTIVE\nVersion: 1.0.0\n",
  "FR.md": "# Requirements\n\n## FR-1: Preview\n\nShow the diff.\n",
  "USER_STORIES.md": fixture.oldStory,
  "USE_CASES.md": fixture.oldCase,
  [`${fixture.spec}.feature`]: fixture.oldFeature.replace("@id:SCEN-preview", "@feature1 @spec-ready @id:SCEN-preview"),
};
for (const [name, text] of Object.entries(files)) await writeFile(path.join(directory, name), text);
await git("git", ["init", "--initial-branch=main"], { cwd: root });
await git("git", ["config", "user.name", "Isolated Test Owner"], { cwd: root });
await git("git", ["config", "user.email", "owner@example.invalid"], { cwd: root });
await git("git", ["add", ".specs"], { cwd: root });
await git("git", ["commit", "-m", "Synthetic legacy source"], { cwd: root });
const source = await specificationDirectoryDigest(root, fixture.spec);
const proposal = fixture.migrationInput({ snapshot: source.digest, files: source.files });
proposal.operations[0].content = fixture.story.replace("@id:SCEN-preview", "@feature1 @spec-ready @id:SCEN-preview");
if (legacyMetadata) proposal.operations.push({ kind: "replace_document", document: "README.md", content: "# Legacy\n\nStatus: ACTIVE\nVersion: 1.0.0\n" });
await writeFile(path.join(root, "migration-proposal.json"), JSON.stringify(proposal, null, 2));
process.stdout.write(`${root}\n`);
