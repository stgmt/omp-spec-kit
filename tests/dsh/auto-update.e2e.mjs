#!/usr/bin/env node
// Run in a headless DSH container: node tests/dsh/auto-update.e2e.mjs
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { cpSync, existsSync, mkdtempSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const currentVersion = JSON.parse(readFileSync(path.join(root, "plugins/omp-spec-kit/package.json"), "utf8")).version;
const parts = /^(\d+)\.(\d+)\.(\d+)$/u.exec(currentVersion);
assert.ok(parts, `expected a stable package version, got ${currentVersion}`);
const nextVersion = `${parts[1]}.${parts[2]}.${Number(parts[3]) + 1}`;
const invalid = process.argv.includes("--invalid-candidate");
const hmr = process.argv.includes("--hmr");
const base = mkdtempSync(path.join(tmpdir(), "spec-kit-auto-update-"));
const home = path.join(base, "home");
const repo = path.join(base, "repo");
const bundle = path.join(repo, "plugins/omp-spec-kit");
mkdirSync(home, { recursive: true });
mkdirSync(path.dirname(bundle), { recursive: true });
cpSync(path.join(root, "plugins/omp-spec-kit"), bundle, { recursive: true });
const env = { ...process.env, HOME: home, DSH_HOME: home, USERPROFILE: home,
  XDG_CONFIG_HOME: path.join(home, ".config"), DSH_AGENTS_HOME: path.join(home, ".agents") };
const run = (cmd, args, options = {}) => execFileSync(cmd, args, {
  env, cwd: base, encoding: "utf8", timeout: 240_000, maxBuffer: 8 * 1024 * 1024, ...options,
});
const git = (...args) => run("git", ["-C", repo, ...args]).trim();
const setVersion = (version) => {
  const file = path.join(bundle, "package.json");
  const manifest = JSON.parse(readFileSync(file, "utf8"));
  manifest.version = version;
  writeFileSync(file, `${JSON.stringify(manifest, null, 2)}\n`);
  writeFileSync(path.join(bundle, "dsh", "release-e2e-marker.txt"), `fixture content ${version}\n`);
};
git("init", "-q");
git("config", "user.name", "E2E");
git("config", "user.email", "e2e@example.invalid");
setVersion(currentVersion);
git("add", ".");
git("commit", "-qm", "old release");
const oldCommit = git("rev-parse", "HEAD");
setVersion(nextVersion);
git("add", ".");
git("commit", "-qm", "new release");
const newCommit = git("rev-parse", "HEAD");
for (const commit of [oldCommit, newCommit]) {
  const bytes = execFileSync("git", ["-C", repo, "archive", "--format=tar.gz", `--prefix=omp-spec-kit-${commit}/`, commit]);
  writeFileSync(path.join(base, `${commit}.tar.gz`), bytes);
}
run("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1", "-subj", "/CN=codeload.github.com",
  "-addext", "subjectAltName=DNS:codeload.github.com", "-keyout", path.join(base, "fixture-key.pem"),
  "-out", path.join(base, "fixture-cert.pem")], { stdio: "ignore" });
const fixture = spawn(process.execPath, [path.join(root, "tests/dsh/fixtures/release-server.mjs"), base, oldCommit, newCommit], { stdio: "ignore" });
fixture.unref();
process.on("exit", () => fixture.kill());
for (let i = 0; i < 100 && !existsSync(path.join(base, "server-ready")); i += 1) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100);
}
assert.ok(existsSync(path.join(base, "server-ready")), "controlled GitHub archive server did not start");
const preload = path.join(base, "release-fixture.mjs");
writeFileSync(preload, `import dns from "node:dns"; import {syncBuiltinESMExports} from "node:module";\nconst lookup=dns.lookup; dns.lookup=function(host,options,callback){ if(host!=="codeload.github.com") return lookup.apply(this,arguments); if(typeof options==="function") {callback=options;options={}}; if(options?.all) callback(null,[{address:"127.0.0.1",family:4}]); else callback(null,"127.0.0.1",4); }; syncBuiltinESMExports();\nconst original = globalThis.fetch;\n globalThis.fetch = async (input, init) => {\n const url = String(input);\n if (url === "https://api.github.com/repos/stgmt/omp-spec-kit/releases/latest") return Response.json({tag_name:"v${nextVersion}", draft:false, prerelease:false});\n if (url === "https://github.com/stgmt/omp-spec-kit/releases/download/v${nextVersion}/candidate.json") { console.log("CANDIDATE_REQUEST"); return Response.json({schema:"omp-spec-kit-release-candidate@2",tag:"v${nextVersion}",version:"${nextVersion}",commit:"${invalid ? "invalid" : newCommit}"}); }\n return original(input, init); };\n`);
Object.assign(env, { NODE_OPTIONS: `--import=${preload}`, NODE_EXTRA_CA_CERTS: path.join(base, "fixture-cert.pem"),
  HTTPS_PROXY: "", HTTP_PROXY: "", ALL_PROXY: "", NO_PROXY: "*" });
// Git sees the genuine GitHub URL while this isolated HOME redirects only its
// transport to the controlled fixture repository.
run("git", ["config", "--global", "protocol.file.allow", "always"]);
run("git", ["config", "--global", `url.file://${repo}.insteadOf`, "https://github.com/stgmt/omp-spec-kit.git"]);
const spec = (commit) => `git+https://github.com/stgmt/omp-spec-kit.git#${commit}&path:plugins/omp-spec-kit`;
run("dsh", ["--profile", "update-e2e", "--from-default-profile", "headless", "--dump-config"]);
run("dsh", ["plugin", "--profile", "update-e2e", "add", spec(oldCommit)]);
const config = path.join(home, ".config/omp-spec-kit/config.json");
mkdirSync(path.dirname(config), { recursive: true });
const settings = '{"repositories":{"github.com/example/project":{"project":"example/project"}}}\n';
writeFileSync(config, settings);
const probe = path.join(base, "probe.mjs");
writeFileSync(probe, `export const name="update-probe"; export const inject=["tools"];\nexport function apply(ctx) { ctx.on("plugin-manager/update-state", event=>console.log("HOST_UPDATE_STAGE "+JSON.stringify(event))); ctx.effect(()=>{ let timer, stopped=false, i=0; const poll=async()=>{ const manager=ctx.get("pluginManager"); const b=manager && (await manager.listBundles()).find(x=>x.name==="omp-spec-kit"); if(stopped)return; const updater=b?.rows?.some(row=>row.rowId==="omp-spec-kit-update"); if(i===25) console.log("AUTO_UPDATE_START "+JSON.stringify({manager:!!manager,version:b?.version,updater})); if(b?.version==="${nextVersion}" && b.enabled && updater){ timer=setTimeout(()=>{console.log("AUTO_UPDATE_PASS");process.exit(0)},4000); return; } if(${invalid} && i===60 && b?.version==="${currentVersion}" && b.enabled && updater){console.log("AUTO_UPDATE_REJECTED");process.exit(0)} if(i++>=300){console.log("AUTO_UPDATE_FAIL");process.exit(1)} timer=setTimeout(()=>void poll(),200); }; void poll(); return ()=>{stopped=true;clearTimeout(timer)}; }); }\n`);
const patch = path.join(base, "probe.yml");
writeFileSync(patch, `${hmr ? "- id: hmr\n  disabled: false\n" : ""}- id: headless-runner\n  disabled: true\n- insert:\n    - id: update-e2e-probe\n      name: '${probe}'\n`);
let output;
try {
  output = run("dsh", ["--profile", "update-e2e", "--patch", patch, "--json", "e2e"], {
    env: { ...env, NODE_OPTIONS: `--import=${preload}` }, timeout: 200_000,
  });
} catch (error) {
  throw new Error(`automatic update did not complete; fixture ${base}\n${String(error.stdout ?? "").slice(-5000)}\n${String(error.stderr ?? "").slice(-5000)}`);
}
assert.match(output, /CANDIDATE_REQUEST/u, "release candidate was not checked");
assert.match(output, invalid ? /AUTO_UPDATE_REJECTED/u : /AUTO_UPDATE_PASS/u);
if (!invalid) assert.match(output, /HOST_UPDATE_STAGE .*"step":"installing"/u, "host did not install the new release");
const marker = path.join(home, "profiles/update-e2e/node_modules/omp-spec-kit/dsh/release-e2e-marker.txt");
assert.equal(readFileSync(marker, "utf8"), `fixture content ${invalid ? currentVersion : nextVersion}\n`, "installed package content has the wrong release");
assert.equal(readFileSync(config, "utf8"), settings, "project settings changed during update");
if (invalid) {
  console.log("headless DSH rejected an invalid candidate and kept the installed plugin and project settings");
  process.exit(0);
}
const restarted = run("dsh", ["--profile", "update-e2e", "--patch", patch, "--json", "e2e"], {
  env: { ...env, NODE_OPTIONS: `--import=${preload}` }, timeout: 90_000,
});
assert.match(restarted, /AUTO_UPDATE_PASS/u, "updated plugin was not enabled after restart");
assert.equal(readFileSync(marker, "utf8"), `fixture content ${nextVersion}\n`, "updated content was not retained after restart");
assert.equal(readFileSync(config, "utf8"), settings, "project settings changed after restart");
console.log(`headless DSH automatically updated ${currentVersion} to ${nextVersion}; plugin enabled after restart; project settings preserved`);
