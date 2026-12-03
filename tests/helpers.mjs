// Shared test helpers: read example projects from disk as Porter input.
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { EXAMPLES } from "../site/examples/catalog.js";

export const SITE = new URL("../site/", import.meta.url);

/** Read an example project the way the page does: paths start at the project folder. */
export async function exampleFiles(id) {
  const example = EXAMPLES.find((item) => item.id === id);
  const folderName = example.folder.split("/").pop();
  return Promise.all(example.files.map(async (path) => ({
    path: `${folderName}/${path}`,
    content: await readFile(fileURLToPath(new URL(`examples/${example.folder}/${path}`, SITE)), "utf8"),
  })));
}

/** Read a file under site/ as bytes, as the CLI's bundle reader does. */
export async function readSiteAsset(path) {
  return new Uint8Array(await readFile(fileURLToPath(new URL(path, SITE))));
}

/** The report codes of a result. */
export function codes(result) {
  return result.report.entries.map((entry) => entry.code);
}
