// Turns a ConversionResult into a complete static agentic site: the public agent files,
// a page with the assistant, the unchanged browser runtime and hosting notes.
import { RUNTIME_FILES } from "./runtime-files.js";
import { ZipWriter } from "./zip-writer.js";

/** Builds the file set of a ready-to-host site for one converted network. */
export class SiteBundle {
  // Only the site's own scripts may run: the visitor's model key is stored for this origin.
  static CSP = [
    "default-src 'self'",
    "script-src 'self'",
    "worker-src 'self' blob:",
    "connect-src 'self' https: http://localhost:* http://127.0.0.1:*",
    "frame-src 'self' https: http://localhost:* http://127.0.0.1:*",
    "img-src 'self' data: blob:",
    "style-src 'self' 'unsafe-inline'",
    "font-src 'self' data:",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
  ].join("; ");

  // Files read from Porter's own site and copied into every bundle.
  static ASSETS = [
    ...RUNTIME_FILES.map((file) => `runtime/${file}`),
    "vendor/agentify/assistant.css",
  ];

  static async files(result, readAsset) {
    if (!result.networkJson) {
      throw new Error("There is no converted network to bundle.");
    }
    const out = new Map(result.files);
    const title = result.manifest.brand.replace(/ Assistant$/, "");
    out.set("index.html", SiteBundle.indexHtml(title, result));
    out.set("site.js", SiteBundle.SITE_JS);
    out.set("_headers", SiteBundle.headers(result.networkName));
    out.set("README.md", SiteBundle.readme(title, result));
    const assets = await Promise.all(SiteBundle.ASSETS.map((path) => readAsset(path)));
    SiteBundle.ASSETS.forEach((path, i) => {
      out.set(path === "vendor/agentify/assistant.css" ? "assistant.css" : path, assets[i]);
    });
    return out;
  }

  /** Build the site as a ZIP inside a folder named after the network. */
  static async zip(result, readAsset) {
    const zip = new ZipWriter();
    for (const [path, content] of await SiteBundle.files(result, readAsset)) {
      zip.add(`${result.networkName}/${path}`, content);
    }
    return zip.toBytes();
  }

  /**
   * The page: a heading, a short note and the assistant mount from upstream's
   * assistant-section template (ids kept, the runtime fills the slots).
   */
  static indexHtml(title, result) {
    const description = SiteBundle.escape(result.manifest.networks[0].description);
    return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <meta http-equiv="Content-Security-Policy" content="${SiteBundle.CSP}">
    <title>${SiteBundle.escape(title)}</title>
    <link rel="stylesheet" href="assistant.css">
    <script type="module" src="site.js"></script>
    <style>
      body { margin: 0 auto; max-width: 1100px; padding: 24px 16px; font: 16px/1.5 system-ui, sans-serif; }
    </style>
  </head>
  <body>
    <header>
      <h1>${SiteBundle.escape(title)}</h1>
      <p>${description}</p>
    </header>
    <main>
      <section id="assistant" class="assistant" aria-labelledby="assistant-heading">
        <h2 id="assistant-heading">Ask ${SiteBundle.escape(title)}</h2>
        <p class="assistant-note">Your messages go to the LLM provider you choose in the settings below.</p>
        <p id="assistant-status" role="status">Connecting the assistant… If this message stays, the assistant could not load.</p>
        <div id="agent-app">
          <div data-ns-slot="header"></div>
          <div class="assistant-panels">
            <div data-ns-slot="chat"></div>
            <div data-ns-slot="agents"></div>
          </div>
          <div data-ns-slot="settings"></div>
        </div>
      </section>
    </main>
    <footer>
      <p>Converted with Agent Porter. Other agent sites can call this network at <code>&lt;this folder's URL&gt;/${result.networkName}</code>.</p>
    </footer>
  </body>
</html>
`;
  }

  static headers(name) {
    const cors = ["/agent-manifest.json", `/${name}.network.json`, "/links.json", "/agent-mcp.json", "/.well-known/nsdeploy.json", "/.well-known/nsdeploy-agent.json"];
    return [
      ...cors.flatMap((path) => [path, "  Access-Control-Allow-Origin: *"]),
      "/runtime/sandbox-worker.js",
      "  Content-Security-Policy: default-src 'none'; script-src blob:; connect-src 'none'; worker-src 'none'",
      "",
    ].join("\n");
  }

  /** The bundle README: what it is, how to run, host and list it, and the report. */
  static readme(title, result) {
    const name = result.networkName;
    const entries = result.report.entries
      .filter((entry) => entry.level !== "info")
      .map((entry) => `- **${entry.level}** ${entry.message}${entry.fix ? ` Fix: ${entry.fix}` : ""}`);
    return `# ${title}

An open agentic website converted by Agent Porter from **${result.format}**.
Its agent network runs in the visitor's browser on the visitor's own model key
(Open Agentic Web MVP spec 0.3).

- Network: \`${name}\`, front agent \`${result.networkJson.tools[0].name}\`
- Agents: ${result.networkJson.tools.map((agent) => `\`${agent.name}\``).join(", ")}
- Inputs the agents expect in a request: ${result.manifest.porter.inputs.join(", ") || "none"}

## Run it locally

With a clone of https://github.com/cognizant-ai-labs/agentic-web next to this folder:

\`\`\`shell
node ../agentic-web/skills/agentify-website/scripts/build_network.mjs ${name}.hocon --manifest agent-manifest.json --check
node ../agentic-web/skills/agentify-website/scripts/serve_site.mjs . --port 8080
\`\`\`

Open http://localhost:8080/, expand **AI model settings** and connect a provider
(Otari or OpenRouter), or paste a key with a low spending limit.

## Host it

Upload this folder to any static host with HTTPS. \`_headers\` sets the CORS header on the
public agent files and the sandbox policy (Netlify, Cloudflare Pages). Other hosts: send
\`Access-Control-Allow-Origin: *\` on the files listed there.

Other agent sites call this network at \`https://<your host>/${name}\`. To be listed, open a
pull request that adds a row to \`docs/agentic_websites.md\` in the agentic-web repo.

## What did not carry over

${entries.length ? entries.join("\n") : "Nothing: every part of the source converted."}

Edit \`${name}.hocon\`, then rebuild with \`build_network.mjs\` (without \`--check\`).
`;
  }

  static escape(value) {
    return String(value).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;" })[c]);
  }

  // Boots the runtime, as upstream's templates/site.js does, without site actions.
  static SITE_JS = `// Boots the agent runtime in #agent-app. This site registers no site actions, so the
// runtime's own dialogs handle consent for MCP servers and partner sites.
const status = document.querySelector("#assistant-status");
const siteBase = new URL("./", import.meta.url).href;
try {
  const { boot } = await import("./runtime/index.js");
  const booted = await boot("#agent-app", {
    originUrl: siteBase,
    sandboxWorkerUrl: new URL("runtime/sandbox-worker.js", siteBase).href,
  });
  const engine = booted.engine;
  const needsKey = !engine.mockLLM && (!engine.byokKey || engine.byokKey === "demo");
  status.textContent = needsKey
    ? "The assistant needs your AI provider key. Add it in AI model settings below."
    : "Assistant connected.";
} catch (error) {
  status.textContent = "The assistant could not load.";
  console.error("Assistant startup failed", error);
}
`;
}
