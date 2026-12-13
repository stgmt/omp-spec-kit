import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createInterface } from "node:readline";

const ledgerUrl = new URL("../../../src/service/ledger.js", import.meta.url).href;

// Hold the actual scope guard in a different OS process until the test releases it.
export async function holdAuthorityLock(t, file, scope, requestHash) {
  const program = `import { createStore } from ${JSON.stringify(ledgerUrl)};
    const store = await createStore({file:process.env.LOCK_FILE,driver:"jsonl"});
    const scope = JSON.parse(process.env.LOCK_SCOPE);
    await store.withAuthorityLock(store.authorityPath("preservation",scope,process.env.LOCK_REQUEST),async()=>{
      process.stdout.write("locked\\n");
      await new Promise(resolve=>process.stdin.once("data",resolve));
    });
    await store.close(); process.stdin.destroy();`;
  const child = spawn(process.execPath, ["--input-type=module", "-e", program], {
    env: { ...process.env, LOCK_FILE: file, LOCK_SCOPE: JSON.stringify(scope), LOCK_REQUEST: requestHash },
    stdio: ["pipe", "pipe", "pipe"], windowsHide: true,
  });
  let stderr = "";
  child.stderr.setEncoding("utf8");
  child.stderr.on("data", (chunk) => { stderr += chunk; });
  const exited = once(child, "exit");
  t.after(async () => { if (child.exitCode === null && child.signalCode === null) child.kill(); await exited; });
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  assert.equal((await lines.next()).value, "locked", `lock holder failed to start: ${stderr}`);
  let released = false;
  return async () => {
    if (released) return;
    released = true;
    child.stdin.end("release\n");
    const [code, signal] = await exited;
    assert.equal(code, 0, `lock holder failed: ${stderr} (signal ${signal})`);
  };
}
