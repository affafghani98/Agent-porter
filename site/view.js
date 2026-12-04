// Draws App.page and wires the controls. Visitor text is always set with textContent.
import { App, PorterPage } from "./app.js";
import { EXAMPLES } from "./examples/catalog.js";
import { ConversionOptions, Porter } from "./porter/index.js";
import { DropReader } from "./ui/drop-reader.js";
import { LivePreview } from "./ui/live-preview.js";
import { OutputViewer } from "./ui/output-viewer.js";
import { Tips, Toast, el, save } from "./ui/dom.js";

class PorterView {
  static LEVELS = ["error", "warning", "info"];
  static GUIDE_SEEN = "porter.guide.seen";
  static SESSION = "porter.session";
  static FEEDBACK_URL = "https://github.com/affafghani98/Agent-porter/issues/new";

  constructor(page) {
    this.page = page;
    this.reportFilter = "all";
    this.openFiles = new Set();
    this.selectedExample = null;
    this.$ = (id) => document.getElementById(id);
    this.toast = new Toast(this.$("toast"));
    this.output = new OutputViewer({ tabs: "output-tabs", view: "output-view", about: "output-about" });
    this.exportView = new OutputViewer({ tabs: "export-tabs", view: "export-view", about: "export-about" });
  }

  start() {
    this.buildExamples();
    for (const format of Porter.formats()) {
      this.$("opt-format").append(new Option(format.label, format.id));
    }
    this.$("network-url").textContent = new URL("agent_porter", document.baseURI).href;
    this.wireGuide();
    this.wireInput();
    this.wireOptions();
    this.wireResult();
    this.wireTools();
    this.wirePreview();
    this.wireFeedback();
    document.addEventListener("keydown", (event) => {
      if ((event.ctrlKey || event.metaKey) && event.key === "Enter" && !this.$("convert-button").disabled) {
        event.preventDefault();
        this.convert();
      }
    });
    new Tips();
    Tips.describe();
    this.restoreSession();
    this.page.onChange(() => {
      this.render();
      this.saveSession();
    });
    this.render();
  }

  /** Keep the files and options for this tab, so a refresh does not lose them. */
  saveSession() {
    try {
      sessionStorage.setItem(PorterView.SESSION, JSON.stringify({
        files: this.page.files.map((file) => ({ path: file.path, content: file.content })),
        options: this.page.options,
        converted: Boolean(this.page.result),
      }));
    } catch {
      // Too large for storage, or storage is blocked: a refresh starts empty.
    }
  }

  restoreSession() {
    let saved;
    try {
      saved = JSON.parse(sessionStorage.getItem(PorterView.SESSION) || "null");
    } catch {
      return;
    }
    if (!saved || !Array.isArray(saved.files) || !saved.files.length) {
      return;
    }
    if (saved.options && this.page.setOptions(saved.options).ok) {
      this.$("opt-name").value = this.page.options.networkName || "";
      this.$("opt-process").value = this.page.options.process || "";
      this.$("opt-map").value = Object.entries(this.page.options.toolMap || {}).map(([tool, url]) => `${tool}=${url}`).join("\n");
    }
    if (this.page.setFiles(saved.files).ok) {
      this.page.previousFiles = [];
      this.openFiles = new Set([this.page.files[0]?.path]);
      if (saved.converted) {
        this.page.convert();
      }
    }
  }

  wireGuide() {
    const guide = this.$("guide");
    let seen = true;
    try {
      seen = localStorage.getItem(PorterView.GUIDE_SEEN) === "1";
    } catch {
      // Storage can be blocked; then the guide simply stays closed.
    }
    guide.hidden = seen;
    const close = () => {
      guide.hidden = true;
      try {
        localStorage.setItem(PorterView.GUIDE_SEEN, "1");
      } catch {
        // Nothing to remember it in.
      }
    };
    this.$("guide-close").addEventListener("click", close);
    this.$("open-guide").addEventListener("click", () => {
      guide.hidden = false;
      guide.scrollIntoView({ block: "start" });
      this.$("guide-example").focus({ preventScroll: true });
    });
    this.$("guide-example").addEventListener("click", () => this.busy(this.$("guide-example"), async () => {
      close();
      const result = await this.loadExample(EXAMPLES[0]);
      if (result.ok) {
        await this.convert();
      }
      return result;
    }));
  }

  buildExamples() {
    const box = this.$("examples");
    for (const example of EXAMPLES) {
      const button = el("button", { className: "example", attrs: { type: "button", "data-example": example.id } },
        el("span", { className: "tag", text: example.framework }),
        el("strong", { text: example.title }),
        el("span", { className: "blurb", text: example.blurb }));
      button.addEventListener("click", () => this.busy(button, () => this.loadExample(example)));
      box.append(button);
    }
  }

  async loadExample(example) {
    const result = await this.page.loadExample(example.id);
    if (result.ok) {
      this.selectedExample = example.id;
      this.openFiles = new Set([this.page.files[0]?.path]);
      this.render();
      this.toast.show(`Loaded the ${example.title} example. Press Convert next.`);
    }
    return result;
  }

  wireInput() {
    const zone = this.$("dropzone");
    zone.addEventListener("click", (event) => {
      if (!event.target.closest("label, input")) {
        this.$("file-upload").click();
      }
    });
    zone.addEventListener("keydown", (event) => {
      if ((event.key === "Enter" || event.key === " ") && event.target === zone) {
        event.preventDefault();
        this.$("file-upload").click();
      }
    });
    for (const type of ["dragenter", "dragover"]) {
      zone.addEventListener(type, (event) => {
        event.preventDefault();
        zone.classList.add("dragging");
      });
    }
    for (const type of ["dragleave", "dragend"]) {
      zone.addEventListener(type, () => zone.classList.remove("dragging"));
    }
    zone.addEventListener("drop", async (event) => {
      event.preventDefault();
      zone.classList.remove("dragging");
      this.upload(await DropReader.read(event.dataTransfer));
    });
    // A file dropped next to the zone must not open in the tab.
    window.addEventListener("dragover", (event) => event.preventDefault());
    window.addEventListener("drop", (event) => event.preventDefault());
    for (const id of ["file-upload", "folder-upload"]) {
      this.$(id).addEventListener("change", (event) => {
        this.upload([...event.target.files]);
        event.target.value = "";
      });
    }
    this.$("file-add").addEventListener("click", () => {
      const path = this.freePath();
      this.openFiles.add(path);
      this.act(this.page.setFiles([...this.page.files, { path, content: "" }]));
    });
    this.$("file-undo").addEventListener("click", () => {
      if (this.act(this.page.undoFiles()).ok !== false) {
        this.toast.show("Undone");
      }
    });
    this.$("file-clear").addEventListener("click", () => {
      this.selectedExample = null;
      if (this.act(this.page.clearFiles()).ok !== false) {
        this.toast.show("Cleared. Undo brings the files back.");
      }
    });
  }

  freePath() {
    const taken = new Set(this.page.files.map((file) => file.path));
    let n = this.page.files.length + 1;
    while (taken.has(`new_file_${n}.yaml`)) {
      n += 1;
    }
    return `new_file_${n}.yaml`;
  }

  async upload(files) {
    const choice = PorterPage.chooseUploads(files);
    if (choice.reason) {
      this.toast.show(choice.reason);
      return;
    }
    try {
      const loaded = await Promise.all(choice.files.map(async (file) => ({
        path: file.webkitRelativePath || file.name,
        content: await file.text(),
      })));
      this.selectedExample = null;
      this.openFiles = new Set(loaded.slice(0, 1).map((file) => file.path));
      if (this.act(this.page.setFiles(loaded)).ok !== false) {
        this.toast.show(`Added ${loaded.length} file${loaded.length === 1 ? "" : "s"}. Press Convert next.`);
      }
    } catch (error) {
      this.toast.show(`Could not read the files: ${error.message}`);
    }
  }

  wireOptions() {
    for (const id of ["opt-format", "opt-name", "opt-model", "opt-process", "opt-map"]) {
      this.$(id).addEventListener("change", () => this.applyOptions());
    }
  }

  readOptions() {
    const toolMap = {};
    for (const line of this.$("opt-map").value.split("\n")) {
      const at = line.indexOf("=");
      if (at > 0) {
        toolMap[line.slice(0, at).trim()] = line.slice(at + 1).trim();
      }
    }
    return {
      format: this.$("opt-format").value,
      networkName: this.$("opt-name").value.trim(),
      model: this.$("opt-model").value.trim() || ConversionOptions.DEFAULT_MODEL,
      process: this.$("opt-process").value,
      toolMap: toolMap,
    };
  }

  /** Apply the option fields; on a refusal, open the options and say why. */
  applyOptions() {
    const result = this.page.setOptions(this.readOptions());
    if (result.ok === false) {
      this.$("options").open = true;
      this.toast.show(result.reason);
      return false;
    }
    return true;
  }

  wireResult() {
    this.$("convert-button").addEventListener("click", () => this.convert());
    this.$("download-zip").addEventListener("click", () => this.busy(this.$("download-zip"), () => this.downloadZip()));
    this.$("download-file").addEventListener("click", () => {
      if (this.output.text !== undefined) {
        save(this.output.selected.split("/").pop(), new Blob([this.output.text], { type: "text/plain" }));
      }
    });
    this.$("copy-file").addEventListener("click", () => this.copy(this.output));
    this.$("export-last").addEventListener("click", () => {
      this.$("tools").scrollIntoView({ block: "start" });
      this.$("export-adk").focus({ preventScroll: true });
      this.toast.show(this.$("check-input").value.trim()
        ? "Clear the box to export your last conversion, then pick a framework."
        : "Pick a framework: the empty box exports your last conversion.");
    });
  }

  async convert() {
    if (!this.applyOptions()) {
      return;
    }
    await this.busy(this.$("convert-button"), async () => {
      // Let the spinner paint before the (synchronous) conversion runs.
      await new Promise((done) => requestAnimationFrame(() => setTimeout(done, 0)));
      return this.page.convert();
    });
    if (this.page.result) {
      this.$("result-card").scrollIntoView({ block: "start" });
      this.$("result-banner").focus({ preventScroll: true });
    }
  }

  async downloadZip() {
    const bytes = await this.page.siteZip();
    save(`${this.page.result.networkName}-site.zip`, new Blob([bytes], { type: "application/zip" }));
    this.toast.show("Site downloaded. Unzip it and upload the folder to a static host.");
  }

  async copy(viewer) {
    if (viewer.text === undefined) {
      return;
    }
    try {
      await navigator.clipboard.writeText(viewer.text);
      this.toast.show(`Copied ${viewer.selected}`);
    } catch {
      // Without clipboard permission, select the text so Ctrl+C works.
      window.getSelection().selectAllChildren(viewer.view);
      this.toast.show("Press Ctrl+C to copy the selected text");
    }
  }

  wireTools() {
    this.$("check-run").addEventListener("click", () => this.busy(this.$("check-run"), () => this.check()));
    for (const [id, target] of [["export-adk", "adk"], ["export-crewai", "crewai"]]) {
      this.$(id).addEventListener("click", () => this.busy(this.$(id), () => this.exportNetwork(target)));
    }
    this.$("export-copy").addEventListener("click", () => this.copy(this.exportView));
    this.$("export-zip").addEventListener("click", () => this.busy(this.$("export-zip"), () => {
      const exported = this.page.exported;
      save(`${exported.networkName}-${exported.target}.zip`, new Blob([this.page.exportZip()], { type: "application/zip" }));
      this.toast.show("Project downloaded");
    }));
  }

  async check() {
    const input = this.$("check-input").value.trim();
    const result = /^https?:\/\/\S+$/.test(input)
      ? await this.page.checkNetworkUrl(input)
      : this.page.checkNetworkText(input);
    const rows = [
      ...(result.reason ? [["error", result.reason]] : []),
      ...(result.errors || []).map((message) => ["error", message]),
      ...(result.warnings || []).map((message) => ["warning", message]),
    ];
    if (result.ok) {
      rows.unshift(["ok", `Valid. Front agent ${result.frontAgent}; agents ${result.agents.join(", ")}${result.loadedFrom ? `; loaded from ${result.loadedFrom}` : ""}.`]);
    }
    this.$("export-area").hidden = true;
    PorterView.fillReport(this.$("check-result"), rows);
  }

  async exportNetwork(target) {
    const input = this.$("check-input").value.trim();
    const answer = /^https?:\/\/\S+$/.test(input)
      ? await this.page.exportNetworkUrl(input, target)
      : this.page.exportNetwork(input, target);
    this.$("check-result").replaceChildren();
    if (answer.reason) {
      PorterView.fillReport(this.$("check-result"), [["error", answer.reason]]);
      this.$("export-area").hidden = true;
      return answer;
    }
    this.renderExport();
    if (answer.ok) {
      this.toast.show(`Exported ${answer.network} to ${target === "adk" ? "Google ADK" : "CrewAI"}`);
    }
    return answer;
  }

  renderExport() {
    const exported = this.page.exported;
    this.$("export-area").hidden = false;
    const label = exported.target === "adk" ? "Google ADK" : "CrewAI";
    this.$("export-heading").textContent = exported.ok ? `${exported.networkName}: ${label} project` : "The export failed";
    const rows = exported.report.entries.map((entry) => [entry.level, entry.message, entry.fix]);
    PorterView.fillReport(this.$("export-report"), rows.length ? rows : [["ok", "Everything was exported as is."]]);
    this.exportView.show(exported.files, exported.target === "adk" ? "root_agent.yaml" : "agents.yaml", "No files: see the report above.");
    this.$("export-zip").disabled = !exported.ok;
    this.$("export-copy").disabled = !exported.ok;
  }

  wireFeedback() {
    const dialog = this.$("feedback-dialog");
    const text = this.$("feedback-text");
    const open = (event) => {
      event?.preventDefault();
      dialog.showModal();
      text.focus();
    };
    this.$("open-feedback").addEventListener("click", () => open());
    this.$("footer-feedback").addEventListener("click", open);
    this.$("feedback-cancel").addEventListener("click", () => dialog.close());
    this.$("feedback-form").addEventListener("submit", (event) => {
      event.preventDefault();
      const message = text.value.trim();
      if (!message) {
        text.focus();
        return;
      }
      const kind = this.$("feedback-kind").value;
      const firstLine = message.split("\n")[0].slice(0, 60);
      const url = new URL(PorterView.FEEDBACK_URL);
      url.searchParams.set("title", `${kind}: ${firstLine}`);
      url.searchParams.set("body", `${message}\n\n---\nSent from the Agent Porter feedback form.`);
      window.open(url.href, "_blank", "noopener");
      text.value = "";
      dialog.close();
      this.toast.show("Thanks! Finish posting it on the GitHub tab.");
    });
  }

  wirePreview() {
    const dialog = this.$("preview-dialog");
    const frame = this.$("preview-frame");
    this.$("preview-open").addEventListener("click", () => this.busy(this.$("preview-open"), async () => {
      if (!LivePreview.supported()) {
        return { ok: false, reason: "The live preview needs the page on HTTPS or localhost. Download the site to try it instead." };
      }
      frame.src = await LivePreview.start(this.page.previewFiles());
      dialog.showModal();
      return { ok: true };
    }));
    this.$("preview-close").addEventListener("click", () => dialog.close());
    dialog.addEventListener("close", () => {
      frame.src = "about:blank";
      this.$("preview-open").focus();
    });
  }

  render() {
    const state = this.page.getState();
    this.$("opt-format").value = state.options.format;
    this.$("opt-model").value = state.options.model;
    this.$("file-undo").hidden = !state.canUndo;
    const hasFiles = state.files.length > 0;
    this.$("files-area").hidden = !hasFiles && !state.canUndo;
    this.$("file-count").textContent = hasFiles ? `(${state.files.length})` : "";
    this.$("convert-button").disabled = !hasFiles;
    this.$("convert-hint").textContent = hasFiles ? "Converts in your browser in a moment." : "Add files or pick an example first.";
    for (const button of this.$("examples").querySelectorAll(".example")) {
      button.classList.toggle("selected", button.dataset.example === this.selectedExample);
    }
    this.renderDetected();
    this.renderFiles();
    this.renderResult();
  }

  renderDetected() {
    const badge = this.$("detected");
    if (!this.page.files.length) {
      badge.textContent = "No files yet";
      badge.className = "badge muted";
      return;
    }
    const found = Porter.detect(this.page.files);
    badge.textContent = found.length ? `Detected: ${found[0].label}` : "Format not recognized yet";
    badge.className = `badge ${found.length === 1 ? "ok" : "warn"}`;
  }

  renderFiles() {
    const list = this.$("file-list");
    if (!this.page.files.length) {
      list.replaceChildren(el("p", { className: "muted small", text: "No files. Press Undo to bring them back." }));
      return;
    }
    list.replaceChildren(...this.page.files.map((file, index) => {
      const box = el("details", { className: "file" });
      box.open = this.openFiles.has(file.path);
      box.addEventListener("toggle", () => {
        if (box.open) {
          this.openFiles.add(file.path);
        } else {
          this.openFiles.delete(file.path);
        }
      });
      const path = el("input", { className: "file-path", attrs: { "aria-label": "File path", spellcheck: "false" } });
      path.value = file.path;
      path.addEventListener("change", () => {
        this.openFiles.add(path.value);
        this.act(this.page.editFile(index, { path: path.value }));
      });
      const remove = el("button", { className: "ghost danger", text: "Remove", attrs: { type: "button", "aria-label": `Remove ${file.path}` } });
      remove.addEventListener("click", () => {
        if (this.act(this.page.removeFile(index)).ok !== false) {
          this.toast.show(`Removed ${file.path}. Undo brings it back.`);
        }
      });
      const lines = file.content ? file.content.split("\n").length : 0;
      const summary = el("summary", {}, path, el("span", { className: "file-size", text: `${lines} line${lines === 1 ? "" : "s"}` }), remove);
      // Clicking or typing in the path box or the button must not open or close the file.
      summary.addEventListener("click", (event) => {
        if (event.target.closest("input, button")) {
          event.preventDefault();
        }
      });
      summary.addEventListener("keydown", (event) => {
        if (event.target === path && (event.key === " " || event.key === "Enter")) {
          event.stopPropagation();
        }
      });
      const content = el("textarea", { attrs: { spellcheck: "false", "aria-label": `Contents of ${file.path}` } });
      content.value = file.content;
      content.rows = Math.min(18, Math.max(6, lines + 1));
      content.addEventListener("change", () => this.act(this.page.editFile(index, { content: content.value })));
      box.append(summary, content);
      return box;
    }));
  }

  renderResult() {
    const result = this.page.result;
    this.$("result-card").hidden = !result;
    if (!result) {
      return;
    }
    const summary = result.summary();
    const banner = this.$("result-banner");
    banner.className = `banner ${summary.ok ? "ok" : "error"}`;
    this.$("result-status").textContent = summary.ok
      ? `Converted ${summary.format} into the network ${summary.network}. Try it live or download it below.`
      : "The conversion has errors. Fix them in your files (the red lines say how), then convert again.";
    this.renderStats(summary);
    this.renderAgentMap(result.networkJson, result.portability);
    this.renderReport(result.report.entries);
    this.output.show(result.files, ".network.json", "No files: fix the errors above and convert again.");
    for (const id of ["copy-file", "download-file"]) {
      this.$(id).disabled = !this.output.selected;
    }
    for (const id of ["download-zip", "preview-open", "export-last"]) {
      this.$(id).disabled = !summary.ok;
    }
  }

  static scoreClass(score) {
    return score >= 90 ? "ok" : score >= 60 ? "warn" : "error";
  }

  renderStats(summary) {
    const stat = (value, label, kind = "", tip = "") => el("div", { className: `stat ${kind}`, attrs: tip ? { "data-tip": tip, tabindex: "0" } : {} },
      el("b", { text: String(value) }), el("span", { text: label }));
    const portability = summary.portability;
    this.$("stats").replaceChildren(
      ...(portability ? [stat(`${portability.score}%`, "carried over", PorterView.scoreClass(portability.score),
        `${portability.kept} of ${portability.total} parts of your agents came across. The report lists the rest, with fixes.`)] : []),
      stat(summary.agents.length, "agents"),
      stat(summary.inputs.length ? summary.inputs.join(", ") : "none", "inputs it asks for", "", "Values each request should include, such as a topic."),
      stat(summary.report.warnings, "warnings", summary.report.warnings ? "warn" : ""),
      stat(summary.report.errors, "errors", summary.report.errors ? "error" : ""),
    );
    Tips.describe(this.$("stats"));
  }

  /**
   * Draw who calls whom from the front agent. `branch` holds a node and its ancestors, so
   * a loop stops while an agent shared by two callers still shows under both.
   */
  renderAgentMap(networkJson, portability) {
    const map = this.$("agent-map");
    if (!networkJson) {
      map.replaceChildren(el("li", { className: "muted", text: "No agents: the conversion stopped early." }));
      return;
    }
    const byName = new Map(networkJson.tools.map((agent) => [agent.name, agent]));
    const scores = new Map((portability?.agents || []).map((agent) => [agent.name, agent]));
    const node = (name, branch, front) => {
      const agent = byName.get(name);
      const children = (agent?.tools || []).filter((ref) => typeof ref === "string" && byName.has(ref));
      const mcps = (agent?.tools || []).filter((ref) => typeof ref === "object" && ref);
      const label = el("span", { className: `agent-node${front ? " front" : ""}`, text: name });
      if (front) {
        label.append(el("small", { text: "front agent" }));
      }
      for (const mcp of mcps) {
        label.append(el("small", { text: `MCP ${new URL(mcp.url).host}` }));
      }
      const score = scores.get(name);
      if (score) {
        const lost = score.lost.length ? `Left out: ${score.lost.join(" ")}` : "Everything came across.";
        label.append(el("span", {
          className: `score ${PorterView.scoreClass(score.score)}`,
          text: `${score.score}%`,
          attrs: { "data-tip": `${score.kept} of ${score.total} parts came across. ${lost}`, tabindex: "0" },
        }));
      }
      const item = el("li", {}, label);
      const nested = children.filter((child) => !branch.has(child));
      if (nested.length) {
        item.append(el("ul", {}, ...nested.map((child) => node(child, new Set([...branch, child]), false))));
      }
      return item;
    };
    const front = networkJson.tools[0].name;
    map.replaceChildren(node(front, new Set([front]), true));
    Tips.describe(map);
  }

  renderReport(entries) {
    const counts = Object.fromEntries(PorterView.LEVELS.map((level) => [level, entries.filter((entry) => entry.level === level).length]));
    const filters = [["all", `All ${entries.length}`], ...PorterView.LEVELS.filter((level) => counts[level]).map((level) => [level, `${level[0].toUpperCase()}${level.slice(1)}s ${counts[level]}`])];
    if (!filters.some(([key]) => key === this.reportFilter)) {
      this.reportFilter = "all";
    }
    this.$("report-filters").replaceChildren(...filters.map(([key, label]) => {
      const chip = el("button", { className: "chip", text: label, attrs: { type: "button", "aria-pressed": String(key === this.reportFilter) } });
      chip.addEventListener("click", () => {
        this.reportFilter = key;
        this.renderReport(entries);
      });
      return chip;
    }));
    const shown = entries
      .filter((entry) => this.reportFilter === "all" || entry.level === this.reportFilter)
      .sort((a, b) => PorterView.LEVELS.indexOf(a.level) - PorterView.LEVELS.indexOf(b.level));
    const rows = shown.map((entry) => [entry.level, entry.message, entry.fix]);
    PorterView.fillReport(this.$("report"), rows.length ? rows : [["ok", "Nothing to report: everything converted as is."]]);
  }

  static fillReport(list, rows) {
    list.replaceChildren(...rows.map(([level, message, fix]) => {
      const item = el("li", { className: level }, el("span", { className: "level", text: level === "ok" ? "OK" : level }), message);
      if (fix) {
        item.append(el("div", { className: "fix", text: `Fix: ${fix}` }));
      }
      return item;
    }));
  }

  /** Show a page operation's refusal, if any, and pass the answer on. */
  act(result) {
    if (result && result.ok === false && result.reason) {
      this.toast.show(result.reason);
    }
    return result;
  }

  /** Run work with the button disabled and a spinner, and show any refusal or error. */
  async busy(button, work) {
    button.setAttribute("aria-busy", "true");
    button.disabled = true;
    try {
      this.act(await work());
    } catch (error) {
      this.toast.show(error.message);
    } finally {
      button.removeAttribute("aria-busy");
      button.disabled = false;
      this.render();
    }
  }
}

new PorterView(App.page).start();
