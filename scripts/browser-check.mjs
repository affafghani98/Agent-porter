// Drives the page in headless Chrome or Edge like a visitor and fails on any console error.
// Usage: npm run test:browser (screenshots go to out/)
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const OUT = join(ROOT, "out");

/** A minimal Chrome DevTools Protocol client over Node's built-in WebSocket. */
class Cdp {
  constructor(socket) {
    this.socket = socket;
    this.nextId = 1;
    this.pending = new Map();
    this.listeners = [];
    socket.addEventListener("message", (event) => {
      const message = JSON.parse(event.data);
      if (message.id && this.pending.has(message.id)) {
        const { resolve: done, reject } = this.pending.get(message.id);
        this.pending.delete(message.id);
        message.error ? reject(new Error(message.error.message)) : done(message.result);
      } else if (message.method) {
        this.listeners.forEach((listener) => listener(message));
      }
    });
  }

  static async connect(url) {
    const socket = new WebSocket(url);
    await new Promise((done, reject) => {
      socket.addEventListener("open", done, { once: true });
      socket.addEventListener("error", reject, { once: true });
    });
    return new Cdp(socket);
  }

  send(method, params = {}) {
    const id = this.nextId++;
    this.socket.send(JSON.stringify({ id, method, params }));
    return new Promise((done, reject) => this.pending.set(id, { resolve: done, reject }));
  }

  /** Evaluate an expression in the page and return its value. */
  async eval(expression) {
    const result = await this.send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
    if (result.exceptionDetails) {
      throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text);
    }
    return result.result.value;
  }
}

/** Starts the server and the browser, runs the visitor's steps and reports. */
class BrowserCheck {
  static BROWSERS = [
    "C:/Program Files/Google/Chrome/Application/chrome.exe",
    "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/usr/bin/google-chrome",
    "/usr/bin/chromium",
  ];

  constructor() {
    this.failures = [];
    this.problems = [];
    this.children = [];
  }

  static freePort() {
    return new Promise((done) => {
      const server = createServer().listen(0, () => {
        const { port } = server.address();
        server.close(() => done(port));
      });
    });
  }

  static sleep(ms) {
    return new Promise((done) => setTimeout(done, ms));
  }

  async waitFor(check, what, timeoutMs = 15000) {
    const until = Date.now() + timeoutMs;
    while (Date.now() < until) {
      try {
        if (await check()) {
          return;
        }
      } catch {
        // Not ready yet.
      }
      await BrowserCheck.sleep(200);
    }
    throw new Error(`Timed out waiting for ${what}.`);
  }

  expect(condition, message) {
    console.log(`${condition ? "PASS" : "FAIL"}: ${message}`);
    if (!condition) {
      this.failures.push(message);
    }
  }

  async run() {
    const binary = BrowserCheck.BROWSERS.find((path) => existsSync(path));
    if (!binary) {
      console.log("SKIP: no Chrome or Edge found.");
      return 0;
    }
    await mkdir(OUT, { recursive: true });
    const sitePort = await BrowserCheck.freePort();
    const debugPort = await BrowserCheck.freePort();
    const profile = join(OUT, "browser-profile");
    await rm(profile, { recursive: true, force: true });
    const serve = join(ROOT, "..", "agentic-web", "skills", "agentify-website", "scripts", "serve_site.mjs");
    this.children.push(spawn(process.execPath, [serve, join(ROOT, "site"), "--port", String(sitePort)], { stdio: "ignore" }));
    this.children.push(spawn(binary, [
      "--headless=new", `--remote-debugging-port=${debugPort}`, `--user-data-dir=${profile}`,
      "--no-first-run", "--no-default-browser-check", "--window-size=1280,2200", "about:blank",
    ], { stdio: "ignore" }));
    try {
      return await this.steps(sitePort, debugPort);
    } finally {
      this.children.forEach((child) => child.kill());
    }
  }

  async steps(sitePort, debugPort) {
    let target;
    await this.waitFor(async () => {
      const list = await (await fetch(`http://127.0.0.1:${debugPort}/json/list`)).json();
      target = list.find((item) => item.type === "page");
      return Boolean(target);
    }, "the browser");
    const cdp = await Cdp.connect(target.webSocketDebuggerUrl);
    cdp.listeners.push((message) => {
      if (message.method === "Runtime.exceptionThrown") {
        this.problems.push(`exception: ${message.params.exceptionDetails.exception?.description || message.params.exceptionDetails.text}`);
      } else if (message.method === "Runtime.consoleAPICalled" && message.params.type === "error") {
        this.problems.push(`console.error: ${message.params.args.map((arg) => arg.value ?? arg.description).join(" ")}`);
      } else if (message.method === "Log.entryAdded" && message.params.entry.level === "error") {
        this.problems.push(`log: ${message.params.entry.text} ${message.params.entry.url || ""}`);
      }
    });
    await cdp.send("Runtime.enable");
    await cdp.send("Log.enable");
    await cdp.send("Page.enable");
    // Light theme first, whatever this machine prefers; dark is checked later.
    await cdp.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: "light" }] });
    const url = `http://localhost:${sitePort}/`;
    await this.waitFor(async () => (await fetch(url)).ok, "the site server");
    await cdp.send("Page.navigate", { url });
    await this.waitFor(() => cdp.eval("document.querySelectorAll('#examples .example').length > 0"), "the page script");
    await this.screenshot(cdp, "screenshot-start.png");

    this.expect(await cdp.eval("document.querySelectorAll('#examples .example').length") === 3, "three example cards are shown");
    this.expect(await cdp.eval("document.querySelector('#convert-button').disabled"), "Convert is disabled until there are files");
    this.expect(await cdp.eval("document.querySelector('#files-area').hidden"), "the empty file list is hidden");
    this.expect(await cdp.eval("document.querySelectorAll('#opt-format option').length") === 4, "formats are listed");
    this.expect(await cdp.eval("!document.querySelector('#guide').hidden"), "a first visit shows the guide");
    await cdp.eval("document.querySelector('#guide-close').click()");
    this.expect(await cdp.eval("document.querySelector('#guide').hidden && localStorage.getItem('porter.guide.seen') === '1'"), "closing the guide is remembered");
    await cdp.eval("document.querySelector('#open-guide').click()");
    this.expect(await cdp.eval("!document.querySelector('#guide').hidden"), "New here? opens the guide again");
    await cdp.eval("document.querySelector('#guide-close').click()");
    const keyed = await cdp.eval("import('./ui/feedback-form.js').then((m) => m.FeedbackSender.configured())");
    if (!keyed) {
      this.expect(await cdp.eval("document.querySelector('#open-feedback').hidden && document.querySelector('#footer-feedback').hidden"), "Feedback stays hidden until an access key is set");
      await cdp.eval("import('./ui/feedback-form.js').then((m) => { m.FeedbackSender.ACCESS_KEY = 'test-key'; new m.FeedbackForm((id) => document.getElementById(id), { show: (t) => { window.toasted = t; } }).wire(); })");
    }
    await cdp.eval("window.sent = []; window.realFetch = window.fetch; window.fetch = async (url, init) => { window.sent.push({ url, body: JSON.parse(init.body) }); return new Response(JSON.stringify({ success: true }), { status: 200 }); }; document.querySelector('#open-feedback').click()");
    this.expect(await cdp.eval("document.querySelector('#feedback-dialog').open && document.activeElement.id === 'feedback-text'"), "Feedback opens its form with the text box focused");
    await cdp.eval("document.querySelector('#feedback-send').click()");
    this.expect(await cdp.eval("window.sent.length === 0 && document.querySelector('#feedback-status').textContent === 'Write something first.'"), "an empty message is not sent");
    await cdp.eval("document.querySelector('#feedback-kind').value = 'Bug'; document.querySelector('#feedback-text').value = 'Export <b>broke</b>'; document.querySelector('#feedback-email').value = 'a@b.co'; document.querySelector('#feedback-send').click()");
    await this.waitFor(() => cdp.eval("!document.querySelector('#feedback-dialog').open"), "the feedback form to close");
    const sent = await cdp.eval("window.sent[0]");
    this.expect(sent?.url === "https://api.web3forms.com/submit" && sent.body.message === "Export <b>broke</b>" && sent.body.kind === "Bug" && sent.body.email === "a@b.co" && sent.body.access_key, "Send posts the message to the inbox service");
    this.expect(await cdp.eval("document.querySelector('#feedback-text').value === '' && !document.querySelector('#toast').hidden || window.toasted?.startsWith('Thanks')"), "the form clears and says thanks after sending");
    await cdp.eval("window.fetch = window.realFetch");
    // Tooltips hide while the page scrolls; let the guide's smooth scroll finish first.
    await BrowserCheck.sleep(1200);
    const box = await cdp.eval("(() => { const r = document.querySelector('#open-guide').getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()");
    await cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: box.x, y: box.y });
    await BrowserCheck.sleep(200);
    this.expect(await cdp.eval("!document.querySelector('.tooltip').hidden && document.querySelector('.tooltip').textContent.length > 10"), "a button shows its tooltip on mouse hover");
    await cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: 5, y: 600 });
    this.expect(await cdp.eval("[...document.querySelectorAll('[data-tip]')].every((node) => node.getAttribute('aria-description') === node.dataset.tip)"), "every tooltip is also read by screen readers");
    await cdp.eval("document.activeElement.blur()");
    await this.waitFor(() => cdp.eval("!document.querySelector('#assistant-status').textContent.startsWith('Connecting')"), "the assistant to boot");
    const status = await cdp.eval("document.querySelector('#assistant-status').textContent");
    this.expect(/needs your AI provider key|connected/.test(status), `assistant booted: "${status}"`);
    this.expect(await cdp.eval("Boolean(document.querySelector('#ns-input'))"), "the runtime drew its chat input");
    // Booting under the CSP must not have produced any violation or error.
    this.expect(this.problems.length === 0, `page and runtime boot with no CSP violations or errors${this.problems.length ? `:\n  ${this.problems.join("\n  ")}` : ""}`);
    const before = this.problems.length;
    // A script injected into the page must not run under the CSP.
    await cdp.eval("const s = document.createElement('script'); s.textContent = 'window.__injected = true'; document.body.append(s);");
    this.expect(await cdp.eval("window.__injected !== true"), "an injected inline script is blocked by the CSP");
    // Drop only the report the injection itself caused; it is expected.
    await BrowserCheck.sleep(300);
    this.problems = this.problems.slice(0, before);

    // GitHub loading, against a fake GitHub so the check needs no network.
    await cdp.eval(`window.realFetch = window.fetch; window.fetch = async (url, init) => {
      const u = String(url);
      if (u.startsWith("https://api.github.com/")) return Response.json({ tree: [{ path: "root_agent.yaml", type: "blob", size: 90 }, { path: "tools.py", type: "blob", size: 10 }] });
      if (u.startsWith("https://raw.githubusercontent.com/")) return new Response("name: gh_helper\\nmodel: gemini-2.5-flash\\ninstruction: Help.\\n");
      return window.realFetch(url, init);
    }`);
    await cdp.eval("document.querySelector('#github-link').value = 'https://github.com/acme/agents/tree/main/gh_helper'; document.querySelector('#github-load').click()");
    await this.waitFor(() => cdp.eval("document.querySelector('#file-list input')?.value === 'gh_helper/root_agent.yaml'"), "the GitHub folder's files");
    this.expect(await cdp.eval("document.querySelectorAll('#file-list .file-path').length === 1 && /from acme\\/agents\\/gh_helper/.test(document.querySelector('#toast').textContent)"), "a GitHub folder link loads only its config files");
    await cdp.eval("document.querySelector('#github-link').value = 'https://gitlab.com/acme/agents'; document.querySelector('#github-load').click()");
    await this.waitFor(() => cdp.eval("/Only public github.com/.test(document.querySelector('#toast').textContent)"), "the GitHub error");
    this.expect(await cdp.eval("document.querySelector('#file-list input')?.value === 'gh_helper/root_agent.yaml'"), "a bad GitHub link explains itself and keeps the files");
    await cdp.eval("window.fetch = window.realFetch; document.querySelector('#github-link').value = ''");

    const examples = { "crewai-research-crew": "research_crew", "adk-trip-planner": "trip_planner", "crewai-support-crew": "support_crew" };
    for (const [id, folder] of Object.entries(examples)) {
      await cdp.eval(`document.querySelector('[data-example="${id}"]').click()`);
      // Wait for this example's files, not the previous example's.
      await this.waitFor(() => cdp.eval(`document.querySelector('#file-list input')?.value.startsWith('${folder}/')`), `${id} files`);
      this.expect(await cdp.eval(`document.querySelector('[data-example="${id}"]').classList.contains('selected')`), `${id}: its card is marked selected`);
      this.expect(/^Detected: /.test(await cdp.eval("document.querySelector('#detected').textContent")), `${id}: the format is detected live`);
      if (id === "adk-trip-planner") {
        // The keyboard shortcut converts too.
        await cdp.eval("document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', ctrlKey: true, bubbles: true }))");
      } else {
        await cdp.eval("document.querySelector('#convert-button').click()");
      }
      await this.waitFor(() => cdp.eval(`document.querySelector('#result-status').textContent.includes('${folder}')`), `${id} result`);
      const resultStatus = await cdp.eval("document.querySelector('#result-status').textContent");
      this.expect(resultStatus.startsWith("Converted"), `${id}: ${resultStatus}`);
      this.expect(await cdp.eval("document.querySelector('#result-banner').classList.contains('ok')"), `${id}: green success banner`);
      await this.waitFor(() => cdp.eval("!document.querySelector('#convert-button').hasAttribute('aria-busy')"), "the spinner to stop");
      this.expect(await cdp.eval("!document.querySelector('#convert-button').disabled"), `${id}: Convert is usable again after converting`);
      this.expect(await cdp.eval("getComputedStyle(document.querySelector('#convert-button')).cursor === 'pointer'"), `${id}: Convert shows the hand cursor`);
      this.expect(await cdp.eval("document.querySelectorAll('#stats .stat').length") === 5, `${id}: five stat cards`);
      this.expect(/^\d+%$/.test(await cdp.eval("document.querySelector('#stats .stat b').textContent")), `${id}: the portability score is shown`);
      this.expect(await cdp.eval("document.querySelectorAll('#agent-map .score').length === document.querySelectorAll('#agent-map .agent-node').length"), `${id}: every agent shows its score`);
      const nodes = await cdp.eval("document.querySelectorAll('#agent-map .agent-node').length");
      this.expect(nodes >= 3, `${id}: agent tree shows ${nodes} agents`);
      this.expect(await cdp.eval("document.querySelectorAll('#output-tabs [role=tab]').length") === 7, `${id}: seven output tabs`);
      const view = await cdp.eval("document.querySelector('#output-view').textContent");
      this.expect(view.includes("\"tools\""), `${id}: network JSON is shown`);
      const zipSize = await cdp.eval("import('./app.js').then(({ App }) => App.page.siteZip()).then((bytes) => bytes.length)");
      this.expect(zipSize > 100000, `${id}: site zip built in the browser (${zipSize} bytes)`);
      if (id === "crewai-research-crew") {
        await this.screenshot(cdp, "screenshot-converted.png");
        // Report filters: "Infos" shows only info lines.
        await cdp.eval("[...document.querySelectorAll('#report-filters .chip')].find((c) => c.textContent.startsWith('Info')).click()");
        this.expect(await cdp.eval("[...document.querySelectorAll('#report li')].every((li) => li.classList.contains('info'))"), "the Info filter shows only info lines");
        // Arrow keys move between file tabs.
        await cdp.eval("document.querySelector('#output-tabs [aria-selected=true]').focus(); document.querySelector('#output-tabs').dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }))");
        this.expect(await cdp.eval("document.activeElement.getAttribute('role') === 'tab' && document.activeElement.getAttribute('aria-selected') === 'true'"), "arrow keys move between file tabs");
      }
    }

    await cdp.eval("document.querySelector('#preview-open').click()");
    await this.waitFor(() => cdp.eval("document.querySelector('#preview-dialog').open && document.querySelector('#preview-frame').contentDocument?.querySelector('#preview-status')?.textContent.startsWith('Preview ready')"), "the live preview to boot", 25000);
    this.expect(await cdp.eval("Boolean(document.querySelector('#preview-frame').contentDocument.querySelector('#ns-input'))"), "Try it live runs the converted network in the runtime");
    this.expect(/support_crew/.test(await cdp.eval("document.querySelector('#preview-frame').contentDocument.body.textContent")), "the preview shows the converted crew");
    await this.screenshot(cdp, "screenshot-preview.png");
    await cdp.eval("document.querySelector('#preview-close').click()");
    this.expect(await cdp.eval("!document.querySelector('#preview-dialog').open"), "the preview closes");

    for (const [button, file] of [["export-adk", "root_agent.yaml"], ["export-crewai", "crew.py"]]) {
      await cdp.eval(`document.querySelector('#check-input').value = ''; document.querySelector('#${button}').click()`);
      await this.waitFor(() => cdp.eval(`[...document.querySelectorAll('#export-tabs [role=tab]')].some((tab) => tab.dataset.path.endsWith('${file}'))`), `the ${button} result`);
      this.expect(await cdp.eval("!document.querySelector('#export-area').hidden && !document.querySelector('#export-zip').disabled"), `${button}: the last conversion is exported, ready to download`);
    }
    await this.screenshot(cdp, "screenshot-export.png");

    await cdp.eval("const t = document.querySelector('#file-list textarea'); t.value = 'name: [broken'; t.dispatchEvent(new Event('change'))");
    await cdp.eval("document.querySelector('#convert-button').click()");
    await this.waitFor(() => cdp.eval("document.querySelector('#report li.error') !== null"), "an error for broken input");
    this.expect(await cdp.eval("document.querySelector('#result-banner').classList.contains('error')"), "broken input shows a red banner and the error");

    await cdp.eval("document.querySelector('#file-undo').click()");
    this.expect(await cdp.eval("!document.querySelector('#file-list textarea').value.startsWith('name: [broken')"), "undo restores the files");

    await cdp.eval("document.querySelector('#file-clear').click()");
    this.expect(await cdp.eval("!document.querySelector('#file-list .file') && document.querySelector('#convert-button').disabled"), "Clear all empties the list and disables Convert");
    this.expect(await cdp.eval("document.querySelector('#file-undo').offsetParent !== null"), "after Clear all, the Undo button is visible");
    this.expect(await cdp.eval("!document.querySelector('#toast').hidden"), "a toast confirms the action");
    await cdp.eval("document.querySelector('#file-undo').click()");
    this.expect(await cdp.eval("document.querySelectorAll('#file-list .file').length") === 3, "Undo brings the cleared files back");

    // A hostile file name is shown as text, not run as markup.
    await cdp.eval("import('./app.js').then(({ App }) => App.page.setFiles([{ path: '<img src=x onerror=window.__xss=1>.yaml', content: 'name: x' }]))");
    await BrowserCheck.sleep(200);
    this.expect(await cdp.eval("window.__xss === undefined && !document.querySelector('#file-list img')"), "a hostile file name stays text");

    await cdp.eval(`document.querySelector('#check-input').value = '${url}agent_porter'; document.querySelector('#check-run').click();`);
    await this.waitFor(() => cdp.eval("document.querySelector('#check-result').textContent.length > 0"), "the URL check");
    const check = await cdp.eval("document.querySelector('#check-result').textContent");
    this.expect(/Valid\. Front agent porter_assistant/.test(check), `checking Porter's own URL: ${check.slice(0, 90)}`);

    // Opening Options must not convert, and a refresh keeps the files and the result.
    const statusBefore = await cdp.eval("document.querySelector('#result-status').textContent");
    await cdp.eval("document.querySelector('#options > summary').click()");
    this.expect(await cdp.eval("document.querySelector('#result-status').textContent") === statusBefore, "opening Options does not convert");
    await cdp.eval("document.querySelector('#options').open = false");
    await cdp.eval("document.querySelector('[data-example=\"crewai-research-crew\"]').click()");
    await this.waitFor(() => cdp.eval("document.querySelector('#file-list input')?.value.startsWith('research_crew/')"), "the example before a refresh");
    await cdp.eval("document.querySelector('#convert-button').click()");
    await this.waitFor(() => cdp.eval("document.querySelector('#result-status').textContent.includes('research_crew')"), "the result before a refresh");
    await cdp.send("Page.reload");
    await this.waitFor(() => cdp.eval("document.querySelectorAll('#examples .example').length > 0"), "the page after a refresh");
    this.expect(await cdp.eval("document.querySelectorAll('#file-list .file').length === 2 && document.querySelector('#result-status').textContent.includes('research_crew')"), "a refresh keeps the files and the result");
    await this.screenshot(cdp, "screenshot-final.png");
    await cdp.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: "dark" }] });
    await cdp.eval("document.querySelector('[data-example=\"crewai-research-crew\"]').click()");
    await this.waitFor(() => cdp.eval("document.querySelector('#file-list input')?.value.startsWith('research_crew/')"), "the example in dark mode");
    await cdp.eval("document.querySelector('#convert-button').click()");
    await this.waitFor(() => cdp.eval("document.querySelector('#result-status').textContent.includes('research_crew')"), "the dark mode result");
    await this.screenshot(cdp, "screenshot-dark.png");
    // The chat's agent card has a white background from the runtime: its text must stay dark.
    const cardText = await cdp.eval("getComputedStyle(document.querySelector('.ns-anode') || document.body).color");
    this.expect(!/rgb\(2[0-9]{2}, 2[0-9]{2}, 2[0-9]{2}\)/.test(cardText), `dark mode: chat card text stays readable (${cardText})`);
    await cdp.send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: "light" }] });
    await cdp.send("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
    await cdp.eval("window.scrollTo(0, 0)");
    await this.screenshot(cdp, "screenshot-phone.png");
    this.expect(await cdp.eval("document.documentElement.scrollWidth <= window.innerWidth + 1"), "no sideways scrolling on a phone");
    await cdp.send("Emulation.clearDeviceMetricsOverride");
    await this.checkGeneratedSite(cdp);
    this.problems = this.problems.filter((problem) => !/favicon/.test(problem));
    this.expect(this.problems.length === 0, `no console errors or exceptions${this.problems.length ? `:\n  ${this.problems.join("\n  ")}` : ""}`);
    console.log(this.failures.length ? `\n${this.failures.length} check(s) failed.` : "\nOK: the page works in a real browser.");
    return this.failures.length ? 1 : 0;
  }

  /**
   * Write a converted example as a full site, serve it, and check it boots in the same
   * browser under its Content-Security-Policy.
   */
  async checkGeneratedSite(cdp) {
    const { Porter } = await import("../site/porter/index.js");
    const { SiteBundle } = await import("../site/porter/bundle/site-bundle.js");
    const { readFile } = await import("node:fs/promises");
    const files = [
      ["trip_planner/root_agent.yaml", "root_agent.yaml"],
      ["trip_planner/itinerary_pipeline.yaml", "itinerary_pipeline.yaml"],
      ["trip_planner/draft_writer.yaml", "draft_writer.yaml"],
      ["trip_planner/reviewer.yaml", "reviewer.yaml"],
      ["trip_planner/budget_helper.yaml", "budget_helper.yaml"],
    ];
    const input = await Promise.all(files.map(async ([path, name]) => ({
      path, content: await readFile(join(ROOT, "site", "examples", "adk", "trip_planner", name), "utf8"),
    })));
    const result = Porter.convert(input);
    const dir = join(OUT, "browser-bundle");
    await rm(dir, { recursive: true, force: true });
    const bundle = await SiteBundle.files(result, async (path) => new Uint8Array(await readFile(join(ROOT, "site", path))));
    for (const [path, content] of bundle) {
      await mkdir(dirname(join(dir, path)), { recursive: true });
      await writeFile(join(dir, path), content);
    }
    const port = await BrowserCheck.freePort();
    const serve = join(ROOT, "..", "agentic-web", "skills", "agentify-website", "scripts", "serve_site.mjs");
    this.children.push(spawn(process.execPath, [serve, dir, "--port", String(port)], { stdio: "ignore" }));
    const url = `http://localhost:${port}/`;
    await this.waitFor(async () => (await fetch(url)).ok, "the generated site's server");
    await cdp.send("Page.navigate", { url });
    await this.waitFor(() => cdp.eval("location.port === '" + port + "' && !document.querySelector('#assistant-status').textContent.startsWith('Connecting')"), "the generated site to boot");
    const status = await cdp.eval("document.querySelector('#assistant-status').textContent");
    this.expect(/needs your AI provider key|connected/i.test(status), `generated site boots under its CSP: "${status}"`);
    this.expect(await cdp.eval("Boolean(document.querySelector('#ns-input'))"), "generated site: the runtime drew its chat");
    this.expect(await cdp.eval("Boolean(document.querySelector('meta[http-equiv=\"Content-Security-Policy\"]'))"), "generated site: CSP is present");
    await this.screenshot(cdp, "screenshot-generated-site.png");
  }

  async screenshot(cdp, name) {
    const { data } = await cdp.send("Page.captureScreenshot", { format: "png", captureBeyondViewport: true });
    await writeFile(join(OUT, name), Buffer.from(data, "base64"));
    console.log(`Saved out/${name}`);
  }
}

process.exitCode = await new BrowserCheck().run();
