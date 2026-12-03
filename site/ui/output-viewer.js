// Tabs over a set of generated files, with a plain-words line about the open file.
import { el } from "./dom.js";

/** What each generated file is for, matched on the end of its path. */
const ABOUT = [
  ["agent-manifest.json", "The site's ID card. Browsers and other agents read it first to find your agents."],
  [".network.json", "Your agents, in the format the browser runtime runs. This is the heart of the site."],
  [".hocon", "The same network with comments, easy to edit. Rebuild the .network.json after editing."],
  ["links.json", "Named links to other agent websites. Empty until you link one."],
  ["agent-mcp.json", "Says whether your agents can be reached as an MCP server. Not on a static host."],
  ["nsdeploy-agent.json", "A discovery file for MCP clients. Leave it as is."],
  ["nsdeploy.json", "A discovery file that lets other sites find your network and link to it. Leave it as is."],
  ["root_agent.yaml", "The front agent of the ADK project. Run the project with adk web."],
  ["agents.yaml", "The crew's agents, each with a role, a goal and a backstory."],
  ["tasks.yaml", "The crew's task: it hands each request to the front agent."],
  ["crew.py", "Puts the agents and the task together. Run it with crewai run."],
  ["README.md", "How to run the project."],
  [".yaml", "One agent of the ADK project, called from another agent with AgentTool."],
];

export class OutputViewer {
  /** Node ids: tabs, view (the pre) and about (the description line). */
  constructor(ids) {
    this.tabs = document.getElementById(ids.tabs);
    this.view = document.getElementById(ids.view);
    this.about = document.getElementById(ids.about);
    this.files = new Map();
    this.selected = null;
    this.tabs.addEventListener("keydown", (event) => this.moveTab(event));
  }

  static about(path) {
    return ABOUT.find(([end]) => path.endsWith(end))?.[1] || "";
  }

  /** Show a map of path to text, keeping the open tab when it still exists. */
  show(files, preferred = null, emptyText = "No files.") {
    this.files = files;
    const paths = [...files.keys()];
    if (!paths.includes(this.selected)) {
      this.selected = paths.find((path) => preferred && path.endsWith(preferred)) || paths[0] || null;
    }
    this.tabs.replaceChildren(...paths.map((path) => {
      const selected = path === this.selected;
      const tab = el("button", { className: "tab", text: path, attrs: { type: "button", role: "tab", "aria-selected": String(selected), tabindex: selected ? "0" : "-1", "data-path": path } });
      tab.addEventListener("click", () => {
        this.selected = path;
        this.show(this.files, preferred, emptyText);
      });
      return tab;
    }));
    this.view.textContent = this.selected ? files.get(this.selected) : emptyText;
    this.about.textContent = this.selected ? OutputViewer.about(this.selected) : "";
  }

  get text() {
    return this.selected ? this.files.get(this.selected) : undefined;
  }

  moveTab(event) {
    const tabs = [...this.tabs.querySelectorAll("[role=tab]")];
    const at = tabs.indexOf(document.activeElement);
    const step = { ArrowRight: 1, ArrowLeft: -1 }[event.key];
    if (at < 0 || !step) {
      return;
    }
    event.preventDefault();
    const next = tabs[(at + step + tabs.length) % tabs.length];
    next.click();
    this.tabs.querySelector(`[data-path="${CSS.escape(next.dataset.path)}"]`)?.focus();
  }
}
