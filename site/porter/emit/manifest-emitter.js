// The public files around a network (spec section 3.3): manifest, links.json and discovery files.

/** Writes a static site's manifest and discovery files for one network. */
export class ManifestEmitter {
  // The runtime's protocol name (runtime/README.md), used in discovery file names.
  static PROTOCOL = "nsdeploy";
  static DEFAULT_ROUTER = "https://api.otari.ai/api/v1";
  static PORTER_VERSION = "0.1.0";

  static manifest(network, networkJson) {
    const front = networkJson.tools[0].name;
    return {
      brand: `${ManifestEmitter.title(network.name)} Assistant`,
      networks: [
        {
          name: network.name,
          front_man: front,
          hocon: `./${network.name}.network.json`,
          description: networkJson.metadata.description,
          tags: ["agent-porter", `ported-from-${network.sourceFormat}`],
          sample_queries: [...networkJson.metadata.sample_queries],
        },
      ],
      llm_router: {
        base_url: ManifestEmitter.DEFAULT_ROUTER,
        mock: false,
        byok_router: ManifestEmitter.DEFAULT_ROUTER,
      },
      allowed_peers: ManifestEmitter.peerOrigins(networkJson),
      peer_policy: {
        mode: "closed",
        deny_origins: [],
        note: "Local agents only, plus any MCP servers the visitor approves.",
      },
      agent_mcp: ManifestEmitter.agentMcp(network.name, front),
      theme: {
        primary: "#1f5f8b",
      },
      linking: {
        protocol: `${ManifestEmitter.PROTOCOL}-link/v1`,
        exports: [
          {
            network: network.name,
            front_man: front,
            aliases: [network.name, front],
            url: network.name,
          },
        ],
        imports: [],
        link_updates: {
          mode: "browser-local",
        },
      },
      deployment: {
        mode: "static",
        self_contained_runtime: true,
        browser_mock: false,
        direct_byok: true,
        direct_mcp_requires_cors: true,
        public_mcp_facade: false,
      },
      porter: {
        version: ManifestEmitter.PORTER_VERSION,
        source_format: network.sourceFormat,
        inputs: [...network.inputs],
      },
    };
  }

  /** The agent_mcp block, also written as agent-mcp.json and the -agent discovery file. */
  static agentMcp(name, front) {
    return {
      protocol: `${ManifestEmitter.PROTOCOL}-agent-mcp/v1`,
      network: name,
      front_man: front,
      available: false,
      reason: "This is a static bundle; a public MCP facade requires an application host.",
    };
  }

  /** Build links.json: no named peer links, since converted networks name URLs directly. */
  static links(name) {
    return {
      version: 1,
      networks: {
        [name]: {},
      },
    };
  }

  /** The text files of the public bundle, keyed by path. */
  static publicFiles(manifest, networkJson, hocon) {
    const name = manifest.networks[0].name;
    const json = (value) => `${JSON.stringify(value, null, 2)}\n`;
    return new Map([
      ["agent-manifest.json", json(manifest)],
      [`${name}.network.json`, json(networkJson)],
      [`${name}.hocon`, hocon],
      ["links.json", json(ManifestEmitter.links(name))],
      ["agent-mcp.json", json(manifest.agent_mcp)],
      [`.well-known/${ManifestEmitter.PROTOCOL}.json`, json(manifest.linking)],
      [`.well-known/${ManifestEmitter.PROTOCOL}-agent.json`, json(manifest.agent_mcp)],
    ]);
  }

  /**
   * The origins of peer networks the agents call; MCP servers are approved per call
   * instead, so they are not listed.
   */
  static peerOrigins(networkJson) {
    const origins = new Set();
    for (const agent of networkJson.tools) {
      for (const ref of agent.tools) {
        if (typeof ref === "string" && /^https?:\/\//.test(ref)) {
          origins.add(new URL(ref).origin);
        }
      }
    }
    return [...origins];
  }

  static title(name) {
    return name.split("_").filter(Boolean).map((word) => word[0].toUpperCase() + word.slice(1)).join(" ");
  }
}
