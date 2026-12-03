// Lists files dropped on the page, folders included, without reading them:
// PorterPage.chooseUploads decides what is read.

export class DropReader {
  // Stop walking huge trees (a dropped home folder) long before the tab struggles.
  static MAX_ENTRIES = 5000;
  static SKIP_DIRS = new Set(["node_modules", ".git", ".venv", "venv", "__pycache__", "dist", "build"]);

  /** Returns file-like objects {webkitRelativePath, name, size, text()}. */
  static async read(dataTransfer) {
    const entries = [...dataTransfer.items]
      .map((item) => (item.webkitGetAsEntry ? item.webkitGetAsEntry() : null))
      .filter(Boolean);
    if (!entries.length) {
      return [...dataTransfer.files];
    }
    const out = [];
    const budget = { left: DropReader.MAX_ENTRIES };
    for (const entry of entries) {
      await DropReader.walk(entry, "", out, budget);
    }
    return out;
  }

  static async walk(entry, prefix, out, budget) {
    if (budget.left-- <= 0) {
      return;
    }
    const path = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isFile) {
      const file = await new Promise((done, fail) => entry.file(done, fail));
      out.push({ webkitRelativePath: path, name: file.name, size: file.size, text: () => file.text() });
      return;
    }
    if (DropReader.SKIP_DIRS.has(entry.name)) {
      return;
    }
    const reader = entry.createReader();
    for (;;) {
      const batch = await new Promise((done, fail) => reader.readEntries(done, fail));
      if (!batch.length || budget.left <= 0) {
        break;
      }
      for (const child of batch) {
        await DropReader.walk(child, path, out, budget);
      }
    }
  }
}
