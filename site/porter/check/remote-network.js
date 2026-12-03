// Loads a published network by its network URL, the way the spec's peer protocol does
// (section 3.2): the last path part is the network name, the rest is the site base.

/** Resolves and fetches a network from a live agent site. */
export class RemoteNetwork {
  /** Split a network URL into the manifest URL and the network name. */
  static resolve(networkUrl) {
    const url = new URL(String(networkUrl).trim());
    if (!["http:", "https:"].includes(url.protocol)) {
      throw new Error("A network URL starts with https://.");
    }
    const parts = url.pathname.split("/");
    const name = parts.pop();
    if (!name) {
      throw new Error("The URL must end with the network name, such as https://site.example/my_network.");
    }
    const base = new URL(`${parts.join("/")}/`, url.origin).href;
    return { manifestUrl: new URL("agent-manifest.json", base).href, name: name, base: base };
  }

  static async load(networkUrl, fetchFn = fetch) {
    const { manifestUrl, name, base } = RemoteNetwork.resolve(networkUrl);
    const manifest = await RemoteNetwork.json(fetchFn, manifestUrl, "agent-manifest.json");
    const entry = (Array.isArray(manifest.networks) ? manifest.networks : []).find((item) => item?.name === name);
    if (!entry) {
      throw new Error(`The manifest at ${manifestUrl} lists no network named exactly "${name}". The runtime would refuse it.`);
    }
    if (!entry.hocon) {
      throw new Error(`The manifest entry "${name}" has no "hocon" path.`);
    }
    const definitionUrl = new URL(entry.hocon, base).href;
    const network = await RemoteNetwork.text(fetchFn, definitionUrl, "network definition");
    return { name, manifestUrl, networkUrl: definitionUrl, entry, network };
  }

  static async json(fetchFn, url, what) {
    const body = await RemoteNetwork.text(fetchFn, url, what);
    try {
      return JSON.parse(body);
    } catch {
      throw new Error(`${what} at ${url} is not valid JSON.`);
    }
  }

  static async text(fetchFn, url, what) {
    let response;
    try {
      response = await fetchFn(url, { credentials: "omit" });
    } catch {
      throw new Error(`Could not load the ${what} at ${url}. The site may be down, or it does not send Access-Control-Allow-Origin, which other sites' browsers need.`);
    }
    if (!response.ok) {
      throw new Error(`The ${what} at ${url} answered HTTP ${response.status}.`);
    }
    return response.text();
  }
}
