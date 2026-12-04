// Lists and reads a public GitHub folder in the browser: one GitHub API call for the
// file list, then the files themselves from raw.githubusercontent.com (both allow CORS).

/** A public GitHub repository folder, read as uploads for PorterPage.chooseUploads. */
export class GitHubSource {
  static API = "https://api.github.com";
  static RAW = "https://raw.githubusercontent.com";
  static NAME = /^[A-Za-z0-9_.-]{1,100}$/;
  static TIMEOUT_MS = 20000;

  /**
   * Splits a GitHub link into owner, repo and the parts after /tree/ or /blob/.
   * Accepts github.com/owner/repo with or without https:// and a trailing .git.
   */
  static parse(link) {
    const text = String(link || "").trim();
    let url;
    try {
      url = new URL(/^https?:\/\//i.test(text) ? text : `https://${text}`);
    } catch {
      throw new Error("Paste a GitHub link, such as https://github.com/owner/repo/tree/main/my_agent.");
    }
    if (url.protocol !== "https:" || !["github.com", "www.github.com"].includes(url.hostname.toLowerCase())) {
      throw new Error("Only public github.com links are supported.");
    }
    const parts = url.pathname.split("/").filter(Boolean).map((part) => decodeURIComponent(part));
    const [owner, rawRepo, kind, ...rest] = parts;
    const repo = (rawRepo || "").replace(/\.git$/, "");
    if (!GitHubSource.NAME.test(owner || "") || !GitHubSource.NAME.test(repo)) {
      throw new Error("The link needs an owner and a repository, such as github.com/owner/repo.");
    }
    if (kind && !["tree", "blob"].includes(kind)) {
      throw new Error("Link to the repository or to a folder in it (a /tree/ link).");
    }
    if (kind && !rest.length) {
      throw new Error("The link is missing the branch name after /tree/.");
    }
    // A link to one file means its folder.
    const after = kind === "blob" ? rest.slice(0, -1) : rest;
    return { owner, repo, after };
  }

  /** The ways to split "branch/folder" parts, shortest branch name first. */
  static refCandidates(after) {
    if (!after.length) {
      return [{ ref: "HEAD", folder: "" }];
    }
    const limit = Math.min(after.length, 3);
    return Array.from({ length: limit }, (_, i) => ({
      ref: after.slice(0, i + 1).join("/"),
      folder: after.slice(i + 1).join("/"),
    }));
  }

  /** Returns {label, files}; each file is {webkitRelativePath, name, size, text()}. */
  static async list(link, fetchFn = fetch) {
    const { owner, repo, after } = GitHubSource.parse(link);
    let found = null;
    for (const candidate of GitHubSource.refCandidates(after)) {
      const spec = candidate.folder ? `${candidate.ref}:${candidate.folder}` : candidate.ref;
      const url = `${GitHubSource.API}/repos/${owner}/${repo}/git/trees/${encodeURIComponent(spec)}?recursive=1`;
      const response = await GitHubSource.get(fetchFn, url, { Accept: "application/vnd.github+json" });
      if (response.status === 404 || response.status === 422) {
        continue;
      }
      if (response.status === 403 || response.status === 429) {
        throw new Error("GitHub allows 60 folder lookups an hour from one network, and that limit was reached. Try again later, or download the folder and upload it.");
      }
      if (!response.ok) {
        throw new Error(`GitHub answered HTTP ${response.status}. Try again in a minute.`);
      }
      found = { ...candidate, tree: await response.json() };
      break;
    }
    if (!found) {
      throw new Error(`Could not find that folder in ${owner}/${repo}. Check the link; the repository must be public.`);
    }
    if (found.tree.truncated) {
      throw new Error("That folder is too big to list. Link the agent project's own folder instead of the whole repository.");
    }
    const top = found.folder ? found.folder.split("/").pop() : repo;
    const rawBase = [owner, repo, ...found.ref.split("/"), ...(found.folder ? found.folder.split("/") : [])]
      .map((part) => encodeURIComponent(part)).join("/");
    const files = (Array.isArray(found.tree.tree) ? found.tree.tree : [])
      .filter((entry) => entry && entry.type === "blob" && typeof entry.path === "string")
      .filter((entry) => entry.path.split("/").every((part) => part && part !== "." && part !== ".."))
      .map((entry) => ({
        webkitRelativePath: `${top}/${entry.path}`,
        name: entry.path.split("/").pop(),
        size: Number(entry.size) || 0,
        text: () => GitHubSource.raw(fetchFn, `${GitHubSource.RAW}/${rawBase}/${entry.path.split("/").map(encodeURIComponent).join("/")}`, entry.path),
      }));
    const where = found.folder ? `${owner}/${repo}/${found.folder}` : `${owner}/${repo}`;
    return { label: where, files };
  }

  static async raw(fetchFn, url, path) {
    const response = await GitHubSource.get(fetchFn, url);
    if (!response.ok) {
      throw new Error(`${path} could not be downloaded (HTTP ${response.status}).`);
    }
    return response.text();
  }

  static async get(fetchFn, url, headers = {}) {
    try {
      return await fetchFn(url, { headers, credentials: "omit", signal: AbortSignal.timeout(GitHubSource.TIMEOUT_MS) });
    } catch (error) {
      throw new Error(error?.name === "TimeoutError" || error?.name === "AbortError"
        ? "GitHub did not answer in time. Try again in a minute."
        : "Could not reach GitHub. Check your connection and try again.");
    }
  }
}
