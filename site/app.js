// Page state and operations, shared by the buttons (view.js) and the assistant (site-actions.js).
import { EXAMPLES } from "./examples/catalog.js";
import { ZipWriter } from "./porter/bundle/zip-writer.js";
import { SiteBundle } from "./porter/bundle/site-bundle.js";
import { RemoteNetwork } from "./porter/check/remote-network.js";
import { GitHubSource } from "./porter/github-source.js";
import { ConversionOptions, InputFile, NetworkChecker, Porter } from "./porter/index.js";

/**
 * The partner site network_inspector asks, after the visitor agrees on the runtime's card.
 * Its link comes from here so the assistant never has to make one up.
 */
export const SECURITY_PARTNER = Object.freeze({
  name: "Agent Customs",
  page: "https://montbaga.github.io/agent-customs/",
  networkUrl: "https://montbaga.github.io/agent-customs/agent_customs",
});

/** The converter's state and operations, without any DOM. */
export class PorterPage {
  static MAX_FILES = 60;
  static MAX_FILE_CHARS = 300000;
  static OUTPUT_CHARS = 20000;

  constructor() {
    this.files = [];
    this.options = { format: "auto", model: ConversionOptions.DEFAULT_MODEL, networkName: "", process: "", toolMap: {} };
    this.result = null;
    this.exported = null;
    this.previousFiles = [];
    this.version = 0;
    this.listeners = [];
  }

  /** Call a function after every change, so the view redraws. */
  onChange(listener) {
    this.listeners.push(listener);
  }

  changed() {
    this.version += 1;
    this.listeners.forEach((listener) => listener());
  }

  getState() {
    return {
      formats: Porter.formats(),
      examples: EXAMPLES.map(({ id, label }) => ({ id, label })),
      files: this.files.map((file) => ({ path: file.path, characters: file.content.length })),
      canUndo: this.previousFiles.length > 0,
      options: { ...this.options },
      result: this.result ? this.result.summary() : null,
      exportTargets: Porter.exportTargets(),
      version: this.version,
    };
  }

  /**
   * Pick the config files to read from an upload, by name and size alone, before any
   * file is read.
   */
  static chooseUploads(files) {
    const skipped = /(^|\/)(node_modules|\.git|\.venv|venv|__pycache__|dist|build)\//;
    const wanted = files.filter((file) => {
      const path = file.webkitRelativePath || file.name;
      return /\.(ya?ml|jsonc?)$/i.test(path) && !skipped.test(path) && !/(^|\/)package(-lock)?\.json$/.test(path);
    });
    if (!wanted.length) {
      return { reason: "No .yaml, .yml, .json or .jsonc config files were found in the upload." };
    }
    if (wanted.length > PorterPage.MAX_FILES) {
      return { reason: `The upload has ${wanted.length} config files; Porter takes up to ${PorterPage.MAX_FILES}. Upload just the agent project folder.` };
    }
    // A UTF-8 character takes at most 4 bytes, so a file over this size is surely over
    // the character limit that setFiles enforces, and need not be read to know it.
    const big = wanted.find((file) => file.size > PorterPage.MAX_FILE_CHARS * 4);
    if (big) {
      return { reason: `${big.webkitRelativePath || big.name} is too large for an agent config.` };
    }
    return { files: wanted };
  }

  /** The ids of the examples, for the action schema. */
  static exampleIds() {
    return EXAMPLES.map((example) => example.id);
  }

  async loadExample(id) {
    const example = EXAMPLES.find((item) => item.id === id);
    if (!example) {
      return { ok: false, reason: `There is no example "${id}".` };
    }
    const folder = new URL(`./examples/${example.folder}/`, import.meta.url);
    const files = await Promise.all(example.files.map(async (path) => {
      const response = await fetch(new URL(path, folder));
      if (!response.ok) {
        throw new Error(`Example file ${path} answered ${response.status}.`);
      }
      return { path: `${example.folder.split("/").pop()}/${path}`, content: await response.text() };
    }));
    return this.setFiles(files);
  }

  /** Loads the config files of a public GitHub folder, the same way as a folder upload. */
  async loadGitHub(link, fetchFn = fetch) {
    const startVersion = this.version;
    let listed;
    let files;
    try {
      listed = await GitHubSource.list(link, fetchFn);
      const choice = PorterPage.chooseUploads(listed.files);
      if (choice.reason) {
        return { ok: false, reason: choice.reason.replace("in the upload", "in that folder").replace("Upload just", "Link just") };
      }
      files = await Promise.all(choice.files.map(async (file) => ({ path: file.webkitRelativePath, content: await file.text() })));
    } catch (error) {
      return { ok: false, reason: error.message };
    }
    // Files added another way while GitHub was answering win; never overwrite them.
    if (this.version !== startVersion) {
      return { ok: false, reason: "The files changed while GitHub was loading, so the GitHub folder was not used. Load it again if you want it." };
    }
    const result = this.setFiles(files);
    return result.ok ? { ...result, source: listed.label } : result;
  }

  setFiles(files) {
    if (!Array.isArray(files) || files.length > PorterPage.MAX_FILES) {
      return { ok: false, reason: `Give between 1 and ${PorterPage.MAX_FILES} files.` };
    }
    const prepared = files.map((file) => new InputFile(file.path, file.content));
    const paths = prepared.map((file) => file.path);
    const problem = prepared.find((file) => !file.path)
      ? "Every file needs a path, such as config/agents.yaml."
      : paths.find((path, i) => paths.indexOf(path) !== i)
        ? `Two files have the path ${paths.find((path, i) => paths.indexOf(path) !== i)}.`
        : prepared.find((file) => file.content.length > PorterPage.MAX_FILE_CHARS)
          ? `A file is longer than ${PorterPage.MAX_FILE_CHARS} characters.`
          : null;
    if (problem) {
      return { ok: false, reason: problem };
    }
    // Keep the files being replaced, so Undo can bring them back.
    this.previousFiles = this.files;
    this.files = prepared;
    this.result = null;
    this.changed();
    return { ok: true, files: this.getState().files, version: this.version, canUndo: this.previousFiles.length > 0 };
  }

  /** Bring back the files from before the last change. */
  undoFiles() {
    if (!this.previousFiles || !this.previousFiles.length) {
      return { ok: false, reason: "There is nothing to undo." };
    }
    const restore = this.previousFiles;
    const result = this.setFiles(restore);
    this.previousFiles = [];
    this.changed();
    return result;
  }

  editFile(index, fields) {
    const current = this.files[index];
    if (!current) {
      return { ok: false, reason: "There is no such file." };
    }
    const next = this.files.map((file, i) => (i === index
      ? { path: fields.path ?? file.path, content: fields.content ?? file.content }
      : file));
    return this.setFiles(next);
  }

  clearFiles() {
    return this.setFiles([]);
  }

  removeFile(index) {
    return this.setFiles(this.files.filter((_, i) => i !== index));
  }

  /** Change conversion options; omitted fields keep their value. */
  setOptions(options) {
    const next = { ...this.options, ...options };
    try {
      new ConversionOptions({ ...next, process: next.process || null });
    } catch (error) {
      return { ok: false, reason: error.message };
    }
    this.options = next;
    this.changed();
    return { ok: true, options: { ...this.options } };
  }

  convert() {
    if (!this.files.length) {
      return { ok: false, reason: "There are no files yet. Load an example or add your config files." };
    }
    this.result = Porter.convert(this.files, { ...this.options, process: this.options.process || null });
    this.changed();
    return this.result.summary();
  }

  outputFile(path) {
    if (!this.result || !this.result.ok) {
      return { ok: false, reason: "Convert first; there is no successful result yet." };
    }
    const text = this.result.files.get(path);
    if (text === undefined) {
      return { ok: false, reason: `No output named ${path}. Outputs: ${[...this.result.files.keys()].join(", ")}.` };
    }
    return { ok: true, path: path, text: text.slice(0, PorterPage.OUTPUT_CHARS), truncated: text.length > PorterPage.OUTPUT_CHARS };
  }

  checkNetworkText(text) {
    if (!String(text || "").trim()) {
      return { ok: false, reason: "Paste a network definition first." };
    }
    return NetworkChecker.check(String(text));
  }

  /**
   * Export a network to a framework project: the pasted text, or the last successful
   * conversion when the text is empty. The result is kept for exportZip().
   */
  exportNetwork(text, target, name = "") {
    const source = String(text || "").trim();
    if (!source && !(this.result && this.result.ok)) {
      return { ok: false, reason: "Paste a network definition, or convert a project first." };
    }
    this.exported = source
      ? Porter.export(source, { target, name: name || "agent_network" })
      : Porter.export(this.result.networkJson, { target, name: this.result.networkName });
    this.changed();
    return this.exported.summary();
  }

  /** Export a network loaded from its URL, named after the URL's last part. */
  async exportNetworkUrl(url, target) {
    try {
      const loaded = await RemoteNetwork.load(url);
      this.exported = Porter.export(loaded.network, { target, name: loaded.name });
    } catch (error) {
      return { ok: false, reason: error.message };
    }
    this.changed();
    return this.exported.summary();
  }

  /** One file of the last export, cut like outputFile(). */
  exportedFile(path) {
    const text = this.exported?.files.get(path);
    if (text === undefined) {
      return { ok: false, reason: this.exported ? `No exported file named ${path}.` : "Export a network first." };
    }
    return { ok: true, path: path, text: text.slice(0, PorterPage.OUTPUT_CHARS), truncated: text.length > PorterPage.OUTPUT_CHARS };
  }

  /** The last export as a ZIP inside a folder named after the network. */
  exportZip() {
    if (!this.exported || !this.exported.ok) {
      throw new Error("Export a network first.");
    }
    const zip = new ZipWriter();
    for (const [path, content] of this.exported.files) {
      zip.add(`${this.exported.networkName}-${this.exported.target}/${path}`, content);
    }
    return zip.toBytes();
  }

  /**
   * The public JSON files of the last result, which the live preview serves. Only JSON:
   * nothing the preview serves can run as a page or a script.
   */
  previewFiles() {
    if (!this.result || !this.result.ok) {
      return null;
    }
    return new Map([...this.result.files].filter(([path]) => path.endsWith(".json")));
  }

  /**
   * Load a live network by URL and check it. Only the page's own button calls this: the
   * visitor typed the address, so contacting that site is their choice.
   */
  async checkNetworkUrl(url) {
    try {
      const loaded = await RemoteNetwork.load(url);
      return { ...NetworkChecker.check(loaded.network), loadedFrom: loaded.networkUrl, manifest: loaded.manifestUrl };
    } catch (error) {
      return { ok: false, errors: [error.message], warnings: [] };
    }
  }

  async siteZip() {
    if (!this.result || !this.result.ok) {
      throw new Error("Convert first; there is no successful result yet.");
    }
    return SiteBundle.zip(this.result, async (path) => {
      const response = await fetch(new URL(path, import.meta.url));
      if (!response.ok) {
        throw new Error(`${path} answered ${response.status}.`);
      }
      return new Uint8Array(await response.arrayBuffer());
    });
  }
}

export class App {
  static page = new PorterPage();
}
