import { execFile } from "node:child_process";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { isolateGitEnvironment } from "./git-env.mjs";

export const metadataSpec = "local-metadata";
export const metadataOriginal = "\uFEFF# Local metadata\r\n\n- **Status:** active\r\n- **Version:** 1.2.3\n\nA reviewed example.\r\n";

export async function createMetadataFixture() {
  isolateGitEnvironment();
  const git = promisify(execFile);
  const root = await mkdtemp(path.join(tmpdir(), "omp-local-metadata-owner-"));
  const directory = path.join(root, ".specs", metadataSpec);
  await mkdir(directory, { recursive: true });
  await writeFile(path.join(directory, "README.md"), metadataOriginal);
  await writeFile(path.join(directory, `${metadataSpec}-user-stories.feature`), "Feature: Stories\n");
  await writeFile(path.join(directory, `${metadataSpec}-use-cases.feature`), "Feature: Cases\n");
  await git("git", ["init", "--quiet", "--initial-branch=main"], { cwd: root });
  await git("git", ["add", ".specs"], { cwd: root });
  await git("git", ["-c", "user.name=Owner", "-c", "user.email=owner@example.invalid", "-c", "commit.gpgsign=false",
    "commit", "--quiet", "-m", "Synthetic fixture"], { cwd: root });
  return root;
}
