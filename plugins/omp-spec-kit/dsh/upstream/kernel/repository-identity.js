/** Canonical, credential-free identity of a remote Git repository, or null. */
export function canonicalGitRepository(raw) {
  if (typeof raw !== "string" || raw.length === 0 || raw !== raw.trim() || /[\s\\?#\u0000-\u001f\u007f]/u.test(raw)) return null;

  let url;
  let rawPath;
  try {
    const remote = raw.match(/^(https?|ssh|git):\/\/[^/]+(\/.*)$/iu);
    if (remote) {
      rawPath = remote[2];
      url = new URL(raw);
    } else {
      const scp = raw.match(/^(?:[^/@:]+@)?([^/:]+):([^/].*)$/u);
      if (!scp || /^[a-z]$/iu.test(scp[1])) return null;
      rawPath = `/${scp[2]}`;
      url = new URL(`ssh://${scp[1]}${rawPath}`);
    }
  } catch {
    return null;
  }
  if (!url.hostname || url.search || url.hash) return null;
  // URL parsing resolves dot segments: reject them before they can change the
  // repository being identified, including encoded separators or dot segments.
  if (/%(?:2e|2f|5c|00|0a|0d)/iu.test(rawPath) || /(?:^|\/)\.{1,2}(?:\/|$)/u.test(rawPath)) return null;
  let path = url.pathname.replace(/\/+$/u, "").replace(/\.git$/iu, "");
  if (!path || path === "/" || path.includes("//")) return null;
  const host = url.hostname.toLowerCase();
  if (host === "github.com") path = path.toLowerCase();
  const port = url.port && !(url.protocol === "ssh:" && url.port === "22")
    ? `:${url.port}`
    : url.protocol === "http:" ? ":80" : url.protocol === "git:" ? ":9418" : "";
  return `${host}${port}${path}`;
}
