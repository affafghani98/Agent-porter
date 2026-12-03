// Read-only actions other agent sites can call through Porter's bridge. They only compute
// on what the caller sends (no page, no visitor data, nothing stored), so any site may call them.
import { NetworkChecker, Porter } from "../porter/index.js";

/** Shares conversion, export and checking with any agent site. */
class BridgeActions {
  /** Every site on the web. These reads only compute on what the caller sends. */
  static EVERY_SITE = ["*"];
  static MAX_FILES = 60;
  static MAX_FILE_CHARS = 300000;
  // Results are capped at 64 KB by the runtime; leave room for the receipt.
  static MAX_RESULT_CHARS = 56000;

  static registerActions(actions) {
    actions.register(BridgeActions.formatsAction());
    actions.register(BridgeActions.convertAction());
    actions.register(BridgeActions.checkAction());
    actions.register(BridgeActions.exportAction());
  }

  static formatsAction() {
    return {
      name: "list_formats",
      description: "List the agent project formats Porter converts (id, label, which files). Changes nothing.",
      effect: "read",
      availability: "bridge",
      callerOrigins: BridgeActions.EVERY_SITE,
      inputSchema: { type: "object", properties: {}, additionalProperties: false },
      execute: () => ({ formats: Porter.formats() }),
    };
  }

  static convertAction() {
    return {
      name: "convert_agent_config",
      description: "Convert Google ADK or CrewAI config files into an Open Agentic Web network. Changes nothing and stores nothing. Returns ok, the report (what did not carry over and how to fix it), and when it fits, the network JSON and agent-manifest.json.",
      effect: "read",
      availability: "bridge",
      callerOrigins: BridgeActions.EVERY_SITE,
      inputSchema: {
        type: "object",
        additionalProperties: false,
        required: ["files"],
        properties: {
          files: {
            type: "array",
            minItems: 1,
            maxItems: BridgeActions.MAX_FILES,
            description: "The project's config files with their project paths.",
            items: {
              type: "object",
              additionalProperties: false,
              required: ["path", "content"],
              properties: {
                path: { type: "string", minLength: 1, maxLength: 200, description: "Project-relative path, such as config/agents.yaml." },
                content: { type: "string", maxLength: BridgeActions.MAX_FILE_CHARS, description: "The file text." },
              },
            },
          },
          format: { type: "string", enum: ["auto", "adk", "crewai-yaml", "crewai-jsonc"], description: "Source format, or auto." },
          network_name: { type: "string", maxLength: 80, description: "Optional network name." },
          process: { type: "string", enum: ["sequential", "hierarchical"], description: "Optional CrewAI process." },
        },
      },
      execute: BridgeActions.convert,
    };
  }

  /** Convert, returning the outputs only while the answer stays under the result cap. */
  static convert(args) {
    const result = Porter.convert(args.files, {
      format: args.format || "auto",
      networkName: args.network_name,
      process: args.process || null,
    });
    const answer = result.summary();
    if (result.ok) {
      const withFiles = { ...answer, network_json: result.networkJson, manifest: result.manifest };
      if (JSON.stringify(withFiles).length <= BridgeActions.MAX_RESULT_CHARS) {
        return withFiles;
      }
      answer.note = "The files are too large to return here; convert on the Agent Porter page to download them.";
    }
    return answer;
  }

  static checkAction() {
    return {
      name: "check_network",
      description: "Check an agent network definition (JSON or HOCON text) with the browser runtime's validator and upstream's text rules. Changes nothing. Returns ok, errors, warnings, front agent and agents.",
      effect: "read",
      availability: "bridge",
      callerOrigins: BridgeActions.EVERY_SITE,
      inputSchema: {
        type: "object",
        additionalProperties: false,
        required: ["network"],
        properties: {
          network: { type: "string", minLength: 2, maxLength: BridgeActions.MAX_FILE_CHARS, description: "The network JSON or HOCON." },
        },
      },
      execute: (args) => NetworkChecker.check(args.network),
    };
  }

  static exportAction() {
    return {
      name: "export_network",
      description: "Turn an agent network definition (JSON or HOCON text) back into a Google ADK or CrewAI project, so it can run outside the browser. Changes nothing and stores nothing. Returns ok, the report and, when they fit, the project files.",
      effect: "read",
      availability: "bridge",
      callerOrigins: BridgeActions.EVERY_SITE,
      inputSchema: {
        type: "object",
        additionalProperties: false,
        required: ["network", "target"],
        properties: {
          network: { type: "string", minLength: 2, maxLength: BridgeActions.MAX_FILE_CHARS, description: "The network JSON or HOCON." },
          target: { type: "string", enum: ["adk", "crewai"], description: "The framework to export to." },
          network_name: { type: "string", maxLength: 80, description: "Optional project name." },
        },
      },
      execute: BridgeActions.export,
    };
  }

  /** Export, returning the files only while the answer stays under the result cap. */
  static export(args) {
    const result = Porter.export(args.network, { target: args.target, name: args.network_name });
    const answer = result.summary();
    if (result.ok) {
      const withFiles = { ...answer, files: Object.fromEntries(result.files) };
      if (JSON.stringify(withFiles).length <= BridgeActions.MAX_RESULT_CHARS) {
        return withFiles;
      }
      answer.note = "The files are too large to return here; export on the Agent Porter page to download them.";
    }
    return answer;
  }
}

export const registerActions = BridgeActions.registerActions;
