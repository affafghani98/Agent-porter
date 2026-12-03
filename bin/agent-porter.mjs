#!/usr/bin/env node
// Agent Porter CLI: the same converter as the website, for files on disk.
//
//   agent-porter formats
//   agent-porter convert <file or folder...> [--format id] [--model name] [--name network]
//                        [--process sequential|hierarchical] [--map tool=url ...]
//                        [--out dir] [--bundle] [--force] [--json]
//   agent-porter check <network.json or .hocon>
//   agent-porter export <network.json or .hocon> --to adk|crewai [--name project] [--model name]
//                       [--out dir] [--force] [--json]
import { mkdir, readdir, readFile, stat, writeFile } from "node:fs/promises";
import { basename, dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { InputFile, InputFileSet, NetworkChecker, Porter } from "../site/porter/index.js";
import { SiteBundle } from "../site/porter/bundle/site-bundle.js";

/** Parses arguments and runs one command. */
class Cli {
  static SITE_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "site");
  static INPUT_EXTENSIONS = new Set(["yaml", "yml", "jsonc", "json"]);
  static SKIP_DIRS = new Set(["node_modules", ".git", ".venv", "venv", "__pycache__"]);
  static USAGE = `Usage:
  agent-porter formats
  agent-porter convert <file or folder...> [--format id] [--model name] [--name network]
                       [--process sequential|hierarchical] [--map tool=url ...]
                       [--out dir] [--bundle] [--force] [--json]
  agent-porter check <network.json or .hocon>
  agent-porter export <network.json or .hocon> --to adk|crewai [--name project] [--model name]
                      [--out dir] [--force] [--json]`;

  static async main(argv) {
    const [command, ...rest] = argv;
    const { positional, flags } = Cli.parseFlags(rest);
    if (command === "formats") {
      for (const format of Porter.formats()) {
        console.log(`${format.id.padEnd(14)} ${format.label}: ${format.description}`);
      }
      return 0;
    }
    if (command === "convert" && positional.length) {
      return Cli.convert(positional, flags);
    }
    if (command === "export" && positional.length === 1 && flags.to) {
      return Cli.export(positional[0], flags);
    }
    if (command === "check" && positional.length === 1) {
      return Cli.check(positional[0]);
    }
    console.error(Cli.USAGE);
    return 2;
  }

  /** Split arguments into positional values and --flags. --map may repeat. */
  static parseFlags(args) {
    const positional = [];
    const flags = { map: [] };
    for (let i = 0; i < args.length; i += 1) {
      const arg = args[i];
      if (!arg.startsWith("--")) {
        positional.push(arg);
      } else if (["--bundle", "--json", "--force"].includes(arg)) {
        flags[arg.slice(2)] = true;
      } else if (arg === "--map") {
        flags.map.push(args[++i]);
      } else {
        flags[arg.slice(2)] = args[++i];
      }
    }
    return { positional, flags };
  }

  /** Convert files or folders and print or write the result. */
  static async convert(paths, flags) {
    const toolMap = {};
    for (const pair of flags.map) {
      const at = String(pair).indexOf("=");
      if (at < 1) {
        console.error(`--map needs tool=url, not "${pair}".`);
        return 2;
      }
      toolMap[pair.slice(0, at)] = pair.slice(at + 1);
    }
    let files;
    try {
      files = await Cli.readInputs(paths);
    } catch (error) {
      if (error.code === "ENOENT") {
        console.error(`ERROR: ${error.path} does not exist. Give the folder or files of your ADK or CrewAI project, for example site/examples/crewai/research_crew.`);
        return 2;
      }
      throw error;
    }
    const result = Porter.convert(files, {
      format: flags.format || "auto",
      model: flags.model,
      networkName: flags.name,
      process: flags.process,
      toolMap: toolMap,
    });
    if (flags.json) {
      console.log(JSON.stringify(result.summary(), null, 2));
    } else {
      Cli.printReport(result);
    }
    if (result.ok && flags.out) {
      // Never overwrite someone's project by a mistyped --out.
      if (!flags.force && await Cli.hasFiles(resolve(flags.out))) {
        console.error(`ERROR: ${resolve(flags.out)} already has files, and Porter would overwrite some of them (such as README.md or index.html). Choose an empty or new folder, or add --force.`);
        return 2;
      }
      const outputs = flags.bundle ? await SiteBundle.files(result, Cli.readAsset) : result.files;
      await Cli.writeAll(resolve(flags.out), outputs);
      if (!flags.json) {
        console.log(`\nWrote ${outputs.size} files to ${resolve(flags.out)}`);
      }
    }
    return result.ok ? 0 : 1;
  }

  /** Export a network file to an ADK or CrewAI project. */
  static async export(path, flags) {
    let text;
    try {
      text = await readFile(path, "utf8");
    } catch (error) {
      if (error.code === "ENOENT") {
        console.error(`ERROR: ${error.path} does not exist. Give a network file, such as out/my_crew/my_crew.network.json.`);
        return 2;
      }
      throw error;
    }
    const name = flags.name || basename(path).replace(/.(network.json|json|hocon|conf)$/i, "");
    const result = Porter.export(text, { target: flags.to, name: name, model: flags.model });
    if (flags.json) {
      console.log(JSON.stringify(result.summary(), null, 2));
    } else {
      Cli.printReport(result);
      if (result.ok) {
        console.log(`OK: ${result.networkName} -> ${result.target} project with ${[...result.files.keys()].join(", ")}`);
      }
    }
    if (result.ok && flags.out) {
      if (!flags.force && await Cli.hasFiles(resolve(flags.out))) {
        console.error(`ERROR: ${resolve(flags.out)} already has files. Choose an empty or new folder, or add --force.`);
        return 2;
      }
      await Cli.writeAll(resolve(flags.out), result.files);
      if (!flags.json) {
        console.log(`
Wrote ${result.files.size} files to ${resolve(flags.out)}`);
      }
    }
    return result.ok ? 0 : 1;
  }

  static async check(path) {
    const result = NetworkChecker.check(await readFile(path, "utf8"));
    result.errors.forEach((message) => console.log(`ERROR: ${message}`));
    result.warnings.forEach((message) => console.log(`WARNING: ${message}`));
    if (result.ok) {
      console.log(`OK: front agent ${result.frontAgent}; agents ${result.agents.join(", ")}`);
    }
    return result.ok ? 0 : 1;
  }

  /**
   * Read the input files. A folder contributes its config files, with paths starting at
   * the folder's own name (it often names the crew); single files use paths relative to
   * their common folder.
   */
  static async readInputs(paths) {
    const set = new InputFileSet();
    const loose = [];
    for (const path of paths.map((p) => resolve(p))) {
      if ((await stat(path)).isDirectory()) {
        for (const file of await Cli.walk(path)) {
          set.add(new InputFile(relative(dirname(path), file), await readFile(file, "utf8")));
        }
      } else {
        loose.push(path);
      }
    }
    const base = Cli.commonFolder(loose);
    for (const file of loose) {
      set.add(new InputFile(relative(base, file), await readFile(file, "utf8")));
    }
    return set;
  }

  static async walk(dir) {
    const out = [];
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory() && !Cli.SKIP_DIRS.has(entry.name)) {
        out.push(...await Cli.walk(path));
      } else if (entry.isFile() && Cli.INPUT_EXTENSIONS.has(entry.name.split(".").pop().toLowerCase())) {
        out.push(path);
      }
    }
    return out;
  }

  static commonFolder(files) {
    if (!files.length) {
      return process.cwd();
    }
    let base = dirname(files[0]);
    while (!files.every((file) => !relative(base, file).startsWith(".."))) {
      base = dirname(base);
    }
    return base;
  }

  /** Read a file from Porter's own site, for the bundle. */
  static async readAsset(path) {
    return new Uint8Array(await readFile(join(Cli.SITE_ROOT, path)));
  }

  /** Say whether a folder exists and has anything in it. */
  static async hasFiles(dir) {
    try {
      return (await readdir(dir)).length > 0;
    } catch (error) {
      if (error.code === "ENOENT") {
        return false;
      }
      throw error;
    }
  }

  static async writeAll(outDir, outputs) {
    for (const [path, content] of outputs) {
      const target = join(outDir, path);
      await mkdir(dirname(target), { recursive: true });
      await writeFile(target, content);
    }
  }

  /** Print the report the way upstream's scripts do: ERROR/WARNING/INFO lines, then OK. */
  static printReport(result) {
    for (const entry of result.report.entries) {
      const where = entry.source ? ` (${entry.source})` : "";
      console.log(`${entry.level.toUpperCase()}: ${entry.message}${where}`);
      if (entry.fix) {
        console.log(`  Fix: ${entry.fix}`);
      }
    }
    if (result.ok && result.portability) {
      const summary = result.summary();
      const scores = result.portability.agents.map((agent) => `${agent.name} ${agent.score}%`).join(", ");
      console.log(`PORTABILITY: ${result.portability.score}% carried over (${scores})`);
      console.log(`OK: ${summary.format} -> network ${summary.network}, front agent ${summary.front_agent}, agents ${summary.agents.join(", ")}`);
    }
  }
}

process.exitCode = await Cli.main(process.argv.slice(2));
