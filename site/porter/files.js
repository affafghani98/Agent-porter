// The input files of one conversion, filled by the page (uploads) or the CLI (disk).

/** One input file: its path inside the project and its text. */
export class InputFile {
  constructor(path, content) {
    this.path = InputFileSet.normalize(path);
    // Windows editors often save a byte-order mark and CRLF line endings. JSON.parse
    // rejects the mark, and CR would leak into instructions, so both go here.
    this.content = String(content ?? "").replace(/^﻿/, "").replace(/\r\n?/g, "\n");
  }

  get basename() {
    return this.path.split("/").pop();
  }

  /** The lowercase extension without the dot, or "" when there is none. */
  get extension() {
    const dot = this.basename.lastIndexOf(".");
    return dot > 0 ? this.basename.slice(dot + 1).toLowerCase() : "";
  }
}

/** The files of one project, looked up by normalized path. */
export class InputFileSet {
  constructor(files = []) {
    this.byPath = new Map();
    for (const file of files) {
      this.add(file instanceof InputFile ? file : new InputFile(file.path, file.content));
    }
  }

  /** Add a file, replacing any file with the same path. */
  add(file) {
    this.byPath.set(file.path, file);
  }

  get files() {
    return [...this.byPath.values()];
  }

  get size() {
    return this.byPath.size;
  }

  get(path) {
    return this.byPath.get(InputFileSet.normalize(path)) || null;
  }

  /** Resolve a path written inside one file, relative to that file's folder. */
  resolve(fromPath, relativePath) {
    const folder = InputFileSet.normalize(fromPath).split("/").slice(0, -1);
    const parts = [...folder];
    for (const part of InputFileSet.normalize(relativePath).split("/")) {
      if (part === "..") {
        parts.pop();
      } else if (part !== "." && part !== "") {
        parts.push(part);
      }
    }
    return parts.join("/");
  }

  /** Find the files with one of the given extensions. */
  withExtension(...extensions) {
    return this.files.filter((file) => extensions.includes(file.extension));
  }

  /** Find the files whose base name matches exactly. */
  named(...names) {
    return this.files.filter((file) => names.includes(file.basename.toLowerCase()));
  }

  /** Normalize a path: forward slashes, no leading "./" or "/". */
  static normalize(path) {
    return String(path ?? "")
      .replace(/\\/g, "/")
      .replace(/\/{2,}/g, "/")
      .replace(/^(\.\/)+/, "")
      .replace(/^\/+/, "");
  }
}
