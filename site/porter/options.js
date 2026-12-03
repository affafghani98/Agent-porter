// User choices for one conversion, shared by the page, the CLI and the agent tools.

/** Validated conversion options. */
export class ConversionOptions {
  // The model the upstream examples use on hosted Otari, the default router Porter emits.
  static DEFAULT_MODEL = "alibaba/qwen3.8-flash";
  static PROCESSES = ["sequential", "hierarchical"];

  constructor(raw = {}) {
    this.format = raw.format || "auto";
    this.model = String(raw.model || ConversionOptions.DEFAULT_MODEL).trim();
    this.networkName = raw.networkName ? String(raw.networkName).trim() : "";
    this.process = raw.process || null;
    if (this.process && !ConversionOptions.PROCESSES.includes(this.process)) {
      throw new Error(`process must be one of ${ConversionOptions.PROCESSES.join(", ")}, not "${this.process}".`);
    }
    this.toolMap = new Map();
    for (const [name, url] of Object.entries(raw.toolMap || {})) {
      this.toolMap.set(String(name).trim(), ConversionOptions.checkUrl(name, url));
    }
  }

  /**
   * The MCP URL mapped to a tool, matching the full name first, then the part after the
   * last dot, so "tools.search" and "search" both match a "search" entry.
   */
  toolUrl(toolName) {
    const name = String(toolName);
    return this.toolMap.get(name) || this.toolMap.get(name.split(".").pop()) || null;
  }

  /** Check that an MCP URL is https, or http on a loopback host for local testing. */
  static checkUrl(name, url) {
    let parsed;
    try {
      parsed = new URL(String(url));
    } catch {
      throw new Error(`The MCP URL for "${name}" is not a URL: ${url}`);
    }
    const loopback = ["localhost", "127.0.0.1", "[::1]"].includes(parsed.hostname);
    if (parsed.protocol !== "https:" && !(parsed.protocol === "http:" && loopback)) {
      throw new Error(`The MCP URL for "${name}" must use https (http only on localhost): ${url}`);
    }
    return parsed.href;
  }
}
