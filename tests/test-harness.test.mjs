import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function testUnitTokens() {
  const manifest = JSON.parse(readFileSync(path.join(ROOT, "package.json"), "utf8"));
  return (manifest.scripts["test:unit"] ?? "").split(/\s+/).filter(Boolean);
}

describe("test:unit user-config isolation", () => {
  it("preloads the user-config isolator exactly once before the runner", () => {
    const tokens = testUnitTokens();
    const positions = [];
    for (let index = 0; index + 1 < tokens.length; index += 1) {
      if (tokens[index] === "--import" && tokens[index + 1] === "./tests/helpers/isolate-user-env.mjs") positions.push(index);
    }
    assert.equal(positions.length, 1, "test:unit must preload isolate-user-env.mjs exactly once");
    assert.ok(tokens.includes("./tests/helpers/isolate-git-env.mjs"), "the git isolator must remain preloaded");
    assert.ok(existsSync(path.join(ROOT, "tests/helpers/isolate-user-env.mjs")), "the isolator must exist on disk");
    assert.ok(positions[0] < tokens.indexOf("--test"), "the isolator must load before the test runner");
  });

  it("redirects all four user-config roots to one temporary home", () => {
    const decoy = path.join(ROOT, "decoy-home");
    const probe = "console.log(JSON.stringify([process.env.HOME, process.env.USERPROFILE, process.env.APPDATA, process.env.XDG_CONFIG_HOME]))";
    const output = execFileSync(process.execPath, ["--import", "./tests/helpers/isolate-user-env.mjs", "--input-type=module", "-e", probe], {
      cwd: ROOT,
      env: {
        ...process.env,
        HOME: decoy,
        USERPROFILE: decoy,
        APPDATA: path.join(decoy, "appdata"),
        XDG_CONFIG_HOME: path.join(decoy, "config"),
      },
      encoding: "utf8",
    }).trim();
    const [home, userProfile, appData, xdg] = JSON.parse(output);
    for (const value of [home, userProfile, appData, xdg]) {
      assert.ok(path.isAbsolute(value), `${value} must be an absolute path`);
      assert.notEqual(value, decoy, "the decoy home must not survive");
    }
    assert.equal(home, userProfile, "HOME and USERPROFILE must name the same temporary home");
    assert.notEqual(appData, path.join(decoy, "appdata"));
    assert.notEqual(xdg, path.join(decoy, "config"));
    assert.equal(path.dirname(appData), home);
    assert.equal(path.dirname(xdg), home);
    assert.equal(path.basename(appData), "appdata");
    assert.equal(path.basename(xdg), "config");
  });
});

describe("test:unit registration guards", () => {
  // Mutual guard with tests/deploy-dockerignore.test.mjs: this file asserts
  // that file's registration, that file asserts this one — removing either
  // token from test:unit trips the surviving guard.
  for (const registered of [
    "tests/deploy-dockerignore.test.mjs",
  ]) {
    it(`${registered} runs under test:unit exactly once and exists on disk`, () => {
      const hits = testUnitTokens().filter((token) => token === registered);
      assert.equal(hits.length, 1, `${registered} must be listed in test:unit`);
      assert.ok(existsSync(path.join(ROOT, registered)), `${registered} missing on disk`);
    });
  }
});
