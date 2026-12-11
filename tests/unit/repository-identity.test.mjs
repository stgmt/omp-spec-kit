import assert from "node:assert/strict";
import { test } from "node:test";
import { canonicalGitRepository } from "../../src/kernel/repository-identity.js";

test("remote Git identities preserve repository boundaries without credentials", () => {
  assert.equal(canonicalGitRepository("https://user:secret@GitHub.com/Owner/Repo.git/"), "github.com/owner/repo");
  assert.equal(canonicalGitRepository("git@github.com:Owner/Repo.git"), "github.com/owner/repo");
  assert.equal(canonicalGitRepository("ssh://git@GITHUB.com:22/Owner/Repo.git"), "github.com/owner/repo");
  assert.equal(canonicalGitRepository("ssh://git@git.example:2222/Team/Repo.git"), "git.example:2222/Team/Repo");
  assert.equal(canonicalGitRepository("https://git.example:443/Team/Repo.git"), "git.example/Team/Repo");
  assert.equal(canonicalGitRepository("http://127.0.0.1:8651/Team/Repo.git"), "127.0.0.1:8651/Team/Repo");
  assert.equal(canonicalGitRepository("http://git.example/Team/Repo"), "git.example:80/Team/Repo");
  assert.equal(canonicalGitRepository("git://git.example/Team/Repo"), "git.example:9418/Team/Repo");
  assert.notEqual(canonicalGitRepository("http://git.example/Team/Repo"), canonicalGitRepository("https://git.example/Team/Repo"));
  assert.notEqual(canonicalGitRepository("https://git.example/Team/Repo"), canonicalGitRepository("https://other.example/Team/Repo"));
  assert.notEqual(canonicalGitRepository("https://git.example/Team/Repo"), canonicalGitRepository("https://git.example/Fork/Repo"));
  for (const raw of [null, "", "/tmp/repo", "../repo", "C:\\repo", "file:///repo", "https://example.com/a?token=secret", "https://example.com/a#secret", "https://example.com/a/../b", "git@example.com:org/%2e%2e/repo"]) {
    assert.equal(canonicalGitRepository(raw), null, String(raw));
  }
});
