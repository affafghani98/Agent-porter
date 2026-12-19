// The page operations the assistant can call. Each one wraps an App.page method.
import { App, PorterPage, SECURITY_PARTNER } from "./app.js";

/** Describes Porter's operations as actions the assistant can call. */
class SiteActions {
  static registerActions(actions) {
    actions.register(SiteActions.readStateAction());
    actions.register(SiteActions.loadExampleAction());
    actions.register(SiteActions.loadGitHubAction());
    actions.register(SiteActions.setFilesAction());
    actions.register(SiteActions.undoFilesAction());
    actions.register(SiteActions.setOptionsAction());
    actions.register(SiteActions.convertAction());
    actions.register(SiteActions.outputFileAction());
    actions.register(SiteActions.checkNetworkAction());
    actions.register(SiteActions.exportNetworkAction());
    actions.register(SiteActions.exportedFileAction());
    actions.register(SiteActions.securityPartnerAction());
  }

  static securityPartnerAction() {
    return {
      name: "get_security_partner",
      description: "Read the partner site that inspects published agent networks: its name, its page link and its network URL. Changes nothing. Call it for the link to give with the partner's answer.",
      effect: "read",
      inputSchema: { type: "object", properties: {}, additionalProperties: false },
      execute: () => ({ ...SECURITY_PARTNER }),
    };
  }

  static readStateAction() {
    return {
      name: "get_porter_state",
      description: "Read the page: supported formats, example ids, the input files (paths and sizes), the options, the last conversion summary with every report entry, and the version. Changes nothing. Call it before answering about the files, options or result: the visitor can also use the page.",
      effect: "read",
      inputSchema: { type: "object", properties: {}, additionalProperties: false },
      execute: () => App.page.getState(),
    };
  }

  static loadExampleAction() {
    return {
      name: "load_example",
      description: "Call it only when the visitor asks for an example. Replaces the input files with an example project and sets its format. The visitor can undo it on the page. Returns the new file list. Does not convert.",
      effect: "write",
      inputSchema: {
        type: "object",
        additionalProperties: false,
        required: ["id"],
        properties: {
          id: { type: "string", enum: PorterPage.exampleIds(), description: "Example id from website_get_porter_state." },
        },
      },
      execute: (args) => App.page.loadExample(args.id),
    };
  }

  static loadGitHubAction() {
    return {
      name: "load_github_folder",
      description: "Call it only when the visitor gives a github.com link to an agent project and asks to load or convert it. Replaces the input files with the folder's config files, read from the public repository; the visitor can undo it on the page. Returns the file list, or ok false with a reason. Does not convert.",
      effect: "write",
      inputSchema: {
        type: "object",
        additionalProperties: false,
        required: ["link"],
        properties: {
          link: { type: "string", maxLength: 500, description: "The github.com link the visitor gave, to a repository or a folder in it." },
        },
      },
      execute: (args) => App.page.loadGitHub(args.link),
    };
  }

  static setFilesAction() {
    return {
      name: "set_input_files",
      description: "Call it only when the visitor pastes config file text in the chat and asks to use it. Replaces all input files with the given ones; the visitor can undo it on the page. Keep each file's real project path, such as config/agents.yaml or root_agent.yaml, because files reference each other by path. Returns the file list, or ok false with a reason.",
      effect: "write",
      inputSchema: {
        type: "object",
        additionalProperties: false,
        required: ["files"],
        properties: {
          files: {
            type: "array",
            minItems: 1,
            maxItems: PorterPage.MAX_FILES,
            description: "The files, exactly as the visitor gave them.",
            items: {
              type: "object",
              additionalProperties: false,
              required: ["path", "content"],
              properties: {
                path: { type: "string", minLength: 1, maxLength: 200, description: "Project-relative path." },
                content: { type: "string", maxLength: PorterPage.MAX_FILE_CHARS, description: "The file text, unchanged." },
              },
            },
          },
        },
      },
      execute: (args) => App.page.setFiles(args.files),
    };
  }

  static undoFilesAction() {
    return {
      name: "undo_input_files",
      description: "Call it only when the visitor asks to undo. Brings back the input files from before the last change. Returns the file list, or ok false when there is nothing to undo.",
      effect: "write",
      inputSchema: { type: "object", properties: {}, additionalProperties: false },
      execute: () => App.page.undoFiles(),
    };
  }

  static setOptionsAction() {
    return {
      name: "set_options",
      // No toolMap: text inside a visitor's config could talk the model into sending
      // converted agents' data to another server. Only the visitor sets it, on the page.
      description: "Call it only when the visitor asks to change an option. Changes conversion options; omitted fields stay. Cannot map tools to MCP servers: the visitor does that on the page under 'Map Python tools to MCP servers'. Returns the options, or ok false with a reason.",
      effect: "write",
      inputSchema: {
        type: "object",
        additionalProperties: false,
        properties: {
          format: { type: "string", enum: ["auto", "adk", "crewai-yaml", "crewai-jsonc"], description: "Source format, or auto to detect it." },
          networkName: { type: "string", maxLength: 80, description: "Network name; empty to take it from the project." },
          model: { type: "string", minLength: 1, maxLength: 120, description: "Default model name for the converted network." },
          process: { type: "string", enum: ["", "sequential", "hierarchical"], description: "CrewAI process; empty to take it from the project." },
        },
      },
      execute: (args) => App.page.setOptions(args),
    };
  }

  static convertAction() {
    return {
      name: "convert_files",
      description: "Convert the input files on the page with the current options and show the result on the page. Call it when the visitor asks to convert, after website_get_porter_state shows files. Returns ok, network, front agent, agents, inputs and every report entry (level, code, message, fix).",
      effect: "write",
      inputSchema: { type: "object", properties: {}, additionalProperties: false },
      execute: () => App.page.convert(),
    };
  }

  static outputFileAction() {
    return {
      name: "get_output_file",
      description: "Read one output file of the last successful conversion, such as agent-manifest.json or <network>.network.json, to answer questions about it. Changes nothing. Long files are cut at 20000 characters.",
      effect: "read",
      inputSchema: {
        type: "object",
        additionalProperties: false,
        required: ["path"],
        properties: {
          path: { type: "string", minLength: 1, maxLength: 200, description: "An output path from the files list in website_get_porter_state's result." },
        },
      },
      execute: (args) => App.page.outputFile(args.path),
    };
  }

  static checkNetworkAction() {
    return {
      name: "check_network",
      description: "Check a network definition the visitor pasted (JSON or HOCON text) with the browser runtime's validator and upstream's text rules. Changes nothing. Returns ok, errors, warnings, the front agent and agent names. It cannot fetch URLs: for a URL, tell the visitor to use the page's Check box.",
      effect: "read",
      inputSchema: {
        type: "object",
        additionalProperties: false,
        required: ["network"],
        properties: {
          network: { type: "string", minLength: 2, maxLength: PorterPage.MAX_FILE_CHARS, description: "The network JSON or HOCON, unchanged." },
        },
      },
      execute: (args) => App.page.checkNetworkText(args.network),
    };
  }

  static exportNetworkAction() {
    return {
      name: "export_network",
      description: "Turn a network back into a Google ADK or CrewAI project and show it in the page's Export box, where the visitor can download it. Leave network empty to export the last successful conversion; otherwise pass the JSON or HOCON the visitor pasted. Returns ok, the file list and every report entry.",
      effect: "write",
      inputSchema: {
        type: "object",
        additionalProperties: false,
        required: ["target"],
        properties: {
          target: { type: "string", enum: ["adk", "crewai"], description: "The framework to export to." },
          network: { type: "string", maxLength: PorterPage.MAX_FILE_CHARS, description: "Network JSON or HOCON, or empty for the last conversion." },
          name: { type: "string", maxLength: 80, description: "Project name for pasted networks." },
        },
      },
      execute: (args) => App.page.exportNetwork(args.network, args.target, args.name),
    };
  }

  static exportedFileAction() {
    return {
      name: "get_exported_file",
      description: "Read one file of the last export, such as root_agent.yaml or src/<name>/config/agents.yaml. Changes nothing. Long files are cut at 20000 characters.",
      effect: "read",
      inputSchema: {
        type: "object",
        additionalProperties: false,
        required: ["path"],
        properties: {
          path: { type: "string", minLength: 1, maxLength: 200, description: "A path from export_network's file list." },
        },
      },
      execute: (args) => App.page.exportedFile(args.path),
    };
  }
}

export const registerActions = SiteActions.registerActions;
