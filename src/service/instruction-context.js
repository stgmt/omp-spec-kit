import { createHash, createHmac, randomBytes } from "node:crypto";
import { link, mkdir, open, readFile, unlink } from "node:fs/promises";
import path from "node:path";

// The hosted server already authenticates this identity. Never accept an
// identity supplied as a tool argument or include the raw login in a receipt.
export function instructionPrincipal(ctx) {
  const identity = ctx?.identity;
  if (typeof identity?.login !== "string" || !identity.login) return null;
  return createHash("sha256").update(JSON.stringify([ctx.idp ?? null, identity.userId ?? null, identity.login])).digest("hex");
}

// Domain-separate from the existing service secret when configured. Otherwise
// keep a private deployment key next to the durable store. Exclusive creation
// lets service processes converge; corrupt material fails closed.
export async function loadInstructionKey(storeFile, secretsKey = null) {
  if (Buffer.isBuffer(secretsKey) && secretsKey.length === 32) {
    return createHmac("sha256", secretsKey).update("omp-spec-kit/instruction-delivery/v1").digest();
  }
  const filename = `${path.resolve(storeFile)}.instruction-key`;
  await mkdir(path.dirname(filename), { recursive: true });
  const temporary = `${filename}.${randomBytes(16).toString("hex")}.tmp`;
  try {
    const handle = await open(temporary, "wx", 0o600);
    try {
      await handle.writeFile(randomBytes(32));
      await handle.sync();
    } finally { await handle.close(); }
    try { await link(temporary, filename); }
    catch (error) { if (error?.code !== "EEXIST") throw error; }
  } finally {
    await unlink(temporary).catch((error) => { if (error?.code !== "ENOENT") throw error; });
  }
  const bytes = await readFile(filename);
  if (bytes.length !== 32) throw new Error("instruction delivery key is invalid");
  return bytes;
}
