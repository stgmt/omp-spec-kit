import { createServer } from "node:https";
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

const [base, oldCommit, newCommit] = process.argv.slice(2);
const archives = new Set([oldCommit, newCommit]);
const server = createServer({
  key: readFileSync(path.join(base, "fixture-key.pem")),
  cert: readFileSync(path.join(base, "fixture-cert.pem")),
}, (request, response) => {
  const match = /^\/stgmt\/omp-spec-kit\/tar\.gz\/([0-9a-f]{40})$/u.exec(request.url ?? "");
  if (!match || !archives.has(match[1])) { response.writeHead(404).end(); return; }
  response.writeHead(200, { "content-type": "application/x-gzip" });
  response.end(readFileSync(path.join(base, `${match[1]}.tar.gz`)));
});
server.listen(443, "127.0.0.1", () => writeFileSync(path.join(base, "server-ready"), "ready"));
