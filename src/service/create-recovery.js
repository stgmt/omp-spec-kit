import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { canonicalDocumentKind } from "../kernel/types.js";
import { canonicalJson, sha256 } from "../authoring/transactions.js";

const fallback = randomBytes(32);
const signature = (payload, secret) => createHmac("sha256", secret ?? fallback)
  .update("omp-hosted-scaffold-recovery-v1\0").update(canonicalJson(payload)).digest("hex");
const hashFiles = (files) => sha256(canonicalJson(files.map(({ document, bytes }) =>
  ({ document, sha256: sha256(bytes) })).sort((a, b) => a.document.localeCompare(b.document))));
const requestHash = ({ project, principal, args }) => sha256(canonicalJson({ project, principal, args: { ...args, dryRun: false } }));

export function createScaffoldProof({ project, spec, principal, args, files, proposalHash, secret }) {
  const payload = { version: 1, project, spec, principal, requestHash: requestHash({ project, principal, args }),
    contentHash: hashFiles(files), proposalHash };
  return { ...payload, signature: signature(payload, secret) };
}

export async function matchScaffoldProof({ project, spec, principal, args, worktree, secret }) {
  if (!worktree?.head || !worktree?.git || typeof principal !== "string") return null;
  try {
    const message = await worktree.git.run(["show", "-s", "--format=%B", worktree.head], { cwd: worktree.cwd });
    const field = (name) => {
      const matches = [...message.stdout.matchAll(new RegExp(`^Spec-Create-${name}: ([a-f0-9]{64})$`, "gmu"))];
      return matches.length === 1 ? matches[0][1] : null;
    };
    const expectedRequest = field("Request"), contentHash = field("Content"), proposalHash = field("Proposal"), signed = field("Signature");
    if (!expectedRequest || !contentHash || !proposalHash || !signed ||
        expectedRequest !== requestHash({ project, principal, args })) return null;
    const payload = { version: 1, project, spec, principal, requestHash: expectedRequest, contentHash, proposalHash };
    const expected = Buffer.from(signature(payload, secret), "hex"), actual = Buffer.from(signed, "hex");
    if (expected.length !== actual.length || !timingSafeEqual(expected, actual)) return null;
    const prefix = `.specs/${spec}/`;
    const listed = await worktree.git.run(["ls-tree", "-r", "-z", worktree.head, "--", prefix], { cwd: worktree.cwd });
    const files = [];
    for (const line of listed.stdout.split("\0").filter(Boolean)) {
      const match = /^(100644|100755) blob [a-f0-9]+\t(.+)$/u.exec(line);
      if (!match || !match[2].startsWith(prefix)) return null;
      const document = match[2].slice(prefix.length);
      if (!canonicalDocumentKind(document, spec)) return null;
      files.push({ document, bytes: await worktree.git.showBytes(worktree.head, match[2], { cwd: worktree.cwd }) });
    }
    if (!files.length || hashFiles(files) !== contentHash) return null;
    return { proposalHash, files: files.map(({ document, bytes }) => ({
      path: prefix + document, beforeSha256: sha256(Buffer.alloc(0)), afterSha256: sha256(bytes),
    })) };
  } catch { return null; }
}
