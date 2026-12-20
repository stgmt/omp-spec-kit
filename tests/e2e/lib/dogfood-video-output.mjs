import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { lstat, realpath, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { verifyDogfoodTarget } from "./dogfood-video-context.mjs";

const exec = promisify(execFile);

/** Save one video outside the run root. Existing output is never replaced. */
export async function concatDogfoodVideo(context, parts, { run = exec } = {}) {
  verifyDogfoodTarget(context, "spec-git");
  assert.ok(Array.isArray(parts) && parts.length > 0, "no recorded video clips were produced");
  const tempParent = await realpath(tmpdir());
  const dirInfo = await lstat(context.outputDir);
  assert.ok(dirInfo.isDirectory() && !dirInfo.isSymbolicLink(), "video output directory is not owned");
  assert.equal(await realpath(context.outputDir), context.outputDir, "video output directory was redirected");
  assert.equal(path.dirname(context.outputDir), tempParent, "video output must be outside the contour");
  assert.match(path.basename(context.outputDir), /^omp-spec-video-[A-Za-z0-9]+$/u);
  assert.equal(context.outputFile, path.join(context.outputDir, "omp-spec-kit-onboarding.mp4"));
  try {
    await lstat(context.outputFile);
    throw new Error("video output already exists; refusing to replace it");
  } catch (error) { if (error?.code !== "ENOENT") throw error; }
  const scratch = await realpath(context.scratch);
  assert.equal(scratch, context.scratch, "video scratch directory was redirected");
  assert.equal(path.dirname(scratch), context.owner.artifacts, "video scratch is outside the owned root");
  assert.match(path.basename(scratch), /^dogfood-[A-Za-z0-9]+$/u);
  const quoted = [];
  for (const part of parts) {
    const info = await lstat(part);
    assert.ok(info.isFile() && !info.isSymbolicLink(), "recorded clip is not an owned file");
    assert.equal(await realpath(part), part, "recorded clip was redirected");
    const relative = path.relative(scratch, part);
    assert.ok(relative && relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative),
      "recorded clip is outside this run");
    assert.doesNotMatch(part, /[\r\n]/u, "recorded clip path contains a line break");
    quoted.push("file '" + part.replace(/\\/gu, "/").replace(/'/gu, "'\\''") + "'");
  }
  const listFile = path.join(scratch, "concat.txt");
  await writeFile(listFile, quoted.join("\n"), { flag: "wx" });
  await run("ffmpeg", ["-n", "-f", "concat", "-safe", "0", "-i", listFile,
    "-c:v", "libx264", "-pix_fmt", "yuv420p", "-crf", "20", "-movflags", "+faststart", context.outputFile], { timeout: 300_000 });
}
