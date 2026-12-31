// Drives both chats (Porter's assistant and Try it live) against a fake OpenAI-compatible
// model server, so the whole chat path is tested without a real AI key.
// Usage: npm run test:chat
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
const ROOT = fileURLToPath(new URL("../..", import.meta.url));
const REPO = fileURLToPath(new URL("..", import.meta.url)).replace(/[\\/]$/, "");
const CHROME = ["C:/Program Files/Google/Chrome/Application/chrome.exe", "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe", "/usr/bin/google-chrome", "/usr/bin/chromium"].find((path) => existsSync(path));
if (!CHROME) {
  console.log("SKIP: no Chrome or Edge found.");
  process.exit(0);
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const requests = [];
// A public network for Agent Customs to inspect; its bridge refuses loopback addresses.
const INSPECTED = "https://agent-porter-site.vercel.app/agent_porter";
const PARTNER_HOST = "montbaga.github.io";
const pageRequests = [];
const keySentToPartner = [];
const sse = (res, chunks) => {
  res.writeHead(200, { "Content-Type": "text/event-stream", "Access-Control-Allow-Origin": "*" });
  for (const c of chunks) res.write(`data: ${JSON.stringify(c)}\n\n`);
  res.end("data: [DONE]\n\n");
};
const call = (res, id, name, args) => sse(res, [
  { choices: [{ delta: { tool_calls: [{ index: 0, id, type: "function", function: { name, arguments: JSON.stringify(args) } }] } }] },
  { choices: [{ delta: {}, finish_reason: "tool_calls" }] },
]);
const say = (res, text) => sse(res, [{ choices: [{ delta: { content: text } }] }, { choices: [{ delta: {}, finish_reason: "stop" }] }]);
const llm = createServer((req, res) => {
  if (req.method === "OPTIONS") {
    res.writeHead(204, { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "*", "Access-Control-Allow-Methods": "POST, GET, OPTIONS" });
    return res.end();
  }
  if (req.url.endsWith("/models")) {
    res.writeHead(200, { "Content-Type": "application/json", "Access-Control-Allow-Origin": "*" });
    return res.end(JSON.stringify({ data: [{ id: "mock-model" }] }));
  }
  let body = "";
  req.on("data", (d) => { body += d; });
  req.on("end", () => {
    let b; try { b = JSON.parse(body); } catch { res.writeHead(200, { "Content-Type": "application/json", "Access-Control-Allow-Origin": "*" }); return res.end("{}"); }
    if (!Array.isArray(b.messages)) { res.writeHead(200, { "Content-Type": "application/json", "Access-Control-Allow-Origin": "*" }); return res.end("{}"); }
    const tools = (b.tools || []).map((t) => t.function.name);
    const lastUser = b.messages.map((m) => m.role).lastIndexOf("user");
    const toolMsgs = b.messages.slice(lastUser).filter((m) => m.role === "tool");
    const lastTool = toolMsgs.at(-1);
    const userText = String(b.messages[lastUser]?.content ?? "");
    requests.push({ tools, toolMsgs: toolMsgs.length, lastTool: lastTool ? String(lastTool.content) : "" });
    // The partner path: Porter's front agent, then network_inspector, then Agent Customs' own
    // front agent, each told apart by the tools it is offered.
    const inspectAction = tools.find((n) => n.endsWith("inspect_agent_network"));
    const customs = tools.find((n) => n === "agent_customs_agent_customs");
    const inspector = tools.find((n) => n === "network_inspector");
    if (inspectAction && !toolMsgs.length) return call(res, "call_inspect", inspectAction, { url: INSPECTED });
    if (customs && !toolMsgs.length) return call(res, "call_customs", customs, { request: `Inspect ${INSPECTED} and give the verdict and each finding with its fix.` });
    if (inspector && /safe to link/.test(userText) && !toolMsgs.length) return call(res, "call_inspector", inspector, { request: INSPECTED });
    const load = tools.find((n) => n.endsWith("load_example"));
    const conv = tools.find((n) => n.endsWith("convert_files"));
    const agentTool = tools.find((n) => !/render_cruse|website_/.test(n));
    if (load && !toolMsgs.length) return call(res, "call_load", load, { id: "crewai-research-crew" });
    if (conv && lastTool?.tool_call_id === "call_load") return call(res, "call_convert", conv, {});
    if (agentTool && !toolMsgs.length) return call(res, "call_agent", agentTool, { request: "Triage: my thermostat is broken." });
    const seen = lastTool ? String(lastTool.content).slice(0, 60).replace(/\s+/g, " ") : "";
    say(res, `MOCK-REPLY (${toolMsgs.length} tool results) ${seen}\n\nNetwork: \`mock_network\``);
  });
}).listen(0);
await new Promise((r) => llm.once("listening", r));
const llmUrl = `http://127.0.0.1:${llm.address().port}/v1`;

mkdirSync(`${REPO}/out`, { recursive: true });
const sitePort = 8400 + Math.floor(Math.random() * 300);
const site = spawn(process.execPath, [`${ROOT}/agentic-web/skills/agentify-website/scripts/serve_site.mjs`, `${REPO}/site`, "--port", String(sitePort)], { stdio: "ignore" });
const chrome = spawn(CHROME, ["--headless=new", "--remote-debugging-port=9335", `--user-data-dir=${mkdtempSync(join(tmpdir(), "chat-"))}`, "--window-size=1280,1800", "about:blank"], { stdio: "ignore" });
let list; for (let i = 0; i < 60; i++) { try { list = await (await fetch("http://127.0.0.1:9335/json/list")).json(); if (list.length) break; } catch {} await sleep(200); }
const ws = new WebSocket(list.find((t) => t.type === "page").webSocketDebuggerUrl); await new Promise((r) => ws.addEventListener("open", r));
let id = 0; const pending = new Map(); const problems = [];
ws.addEventListener("message", (e) => { const m = JSON.parse(e.data); if (m.id) { pending.get(m.id)?.(m); pending.delete(m.id); }
  if (m.method === "Runtime.exceptionThrown") problems.push(m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text);
  if (m.method === "Log.entryAdded" && m.params.entry.level === "error") problems.push(m.params.entry.text + " " + (m.params.entry.url || ""));
  if (m.method === "Network.requestWillBeSent") {
    const { url: sent, headers = {}, postData = "" } = m.params.request;
    pageRequests.push(sent);
    const carried = Object.keys(headers).some((h) => /^(authorization|x-api-key|api-key)$/i.test(h)) || postData.includes("test-key");
    if (sent.includes(PARTNER_HOST) && carried) keySentToPartner.push(sent);
  } });
const send = (method, params = {}) => new Promise((r) => { const i = ++id; pending.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
const ev = async (expression) => (await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true })).result?.result?.value;
const wait = async (expr, what, ms = 30000) => { const end = Date.now() + ms; while (Date.now() < end) { try { if (await ev(expr)) return true; } catch {} await sleep(300); } console.log("TIMEOUT:", what); return false; };
const failures = [];
const ok = (c, m) => {
  console.log(`${c ? "PASS" : "FAIL"}: ${m}`);
  if (!c) failures.push(m);
};
for (const d of ["Runtime", "Log", "Page", "Network"]) await send(`${d}.enable`);
const url = `http://localhost:${sitePort}/`;
for (let i = 0; i < 40; i++) { try { if ((await fetch(url)).ok) break; } catch {} await sleep(200); }
await send("Page.navigate", { url }); await sleep(1500);
const now = new Date().toISOString();
await ev(`localStorage.setItem("nsweb-byok-profiles-v1", JSON.stringify({ version: 1, selectedId: "t", updatedAt: "${now}", profiles: [{ id: "t", name: "Mock", key: "test-key", model: "mock-model", router: "${llmUrl}", runner: false, updatedAt: "${now}" }] }))`);
await send("Page.reload");
await wait("document.querySelector('#assistant-status')?.textContent.startsWith('Assistant connected')", "assistant to connect with the key");
ok(await ev("document.querySelector('#assistant-status').textContent.startsWith('Assistant connected')"), "assistant connects with a saved key");
await ev("const i = document.querySelector('#ns-input'); i.value = 'Load the CrewAI research crew example and convert it.'; i.dispatchEvent(new Event('input', { bubbles: true })); document.querySelector('#ns-send').click()");
await wait("[...document.querySelectorAll('#ns-msgs .ns-msg')].some((m) => m.textContent.includes('MOCK-REPLY'))", "the assistant's final reply", 45000);
ok(await ev("[...document.querySelectorAll('#file-list .file-path')].some((i) => i.value.startsWith('research_crew/'))"), "assistant's load_example action changed the page");
ok(await ev("document.querySelector('#result-status').textContent.includes('research_crew')"), "assistant's convert_files action converted on the page");
const reply = await ev("[...document.querySelectorAll('#ns-msgs .ns-msg')].map((m) => m.textContent).filter((t) => t.includes('MOCK-REPLY')).pop()");
ok(/2 tool results/.test(reply || ""), `assistant answered after both actions: ${reply?.slice(0, 120)}`);

// The chat stays light in dark mode, so the page's dark theme must not reach inside it.
await send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: "dark" }] });
const contrast = await ev(`(() => {
  const code = [...document.querySelectorAll('#ns-msgs .ns-msg code')].find((c) => c.textContent === 'mock_network');
  if (!code) return 0;
  const luminance = (color) => {
    const [r, g, b] = color.match(/[\\d.]+/g).slice(0, 3).map((v) => { const c = v / 255; return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; });
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const style = getComputedStyle(code);
  const [dark, light] = [luminance(style.color), luminance(style.backgroundColor)].sort((a, b) => a - b);
  return (light + 0.05) / (dark + 0.05);
})()`);
ok(contrast >= 4.5, `code in a chat reply is readable in dark mode (contrast ${contrast?.toFixed(1)})`);
await send("Emulation.setEmulatedMedia", { features: [] });

// Partner path. Each run sends one message, waits for the consent card, answers it, then
// waits for the front agent's final reply.
const mockReplies = "[...document.querySelectorAll('#ns-msgs .ns-msg')].filter((m) => m.textContent.includes('MOCK-REPLY')).length";
const askInspection = async (answer) => {
  const before = await ev(mockReplies);
  await ev(`(() => { const box = document.querySelector('#ns-input'); box.value = 'Is the network at ${INSPECTED} safe to link to?'; box.dispatchEvent(new Event('input', { bubbles: true })); document.querySelector('#ns-send').click(); })()`);
  const shown = await wait("[...document.querySelectorAll('#ns-msgs .ns-consent')].some((c) => c.querySelector('.ns-consent-actions'))", "the Agent Customs consent card", 30000);
  const card = shown ? await ev("[...document.querySelectorAll('#ns-msgs .ns-consent')].find((c) => c.querySelector('.ns-consent-actions')).textContent") : "";
  await ev(`[...document.querySelectorAll('#ns-msgs .ns-consent-actions button')].find((b) => b.dataset.d === '${answer}')?.click()`);
  await wait(`${mockReplies} > ${before}`, `the reply after ${answer}`, 120000);
  return card;
};
const card = await askInspection("decline");
ok(/Agent Customs/.test(card) && card.includes(PARTNER_HOST) && card.includes(INSPECTED), `consent card names the partner, its host and the request: ${card.slice(0, 160)}`);
ok(!pageRequests.some((u) => u.includes(PARTNER_HOST)), "declining sends nothing to the partner");
ok(requests.some((r) => r.tools.includes("agent_customs_agent_customs") && r.lastTool.startsWith("The user declined")), "network_inspector is told the visitor declined");
ok(!requests.some((r) => r.tools.includes("agent_customs_agent_customs") && r.tools.some((n) => /load_example|set_input_files|convert_files|set_options/.test(n))), "network_inspector is offered no tool that changes the page");

// The partner is down or blocked: Allow, then its files fail to load. The chat must still
// answer, and network_inspector must get an error, not a made-up report. This runs before
// the first successful call, because the runtime keeps a partner's network once loaded.
await send("Network.setBlockedURLs", { urls: [`*${PARTNER_HOST}*`] });
const beforeDown = requests.length;
await askInspection("allow");
await send("Network.setBlockedURLs", { urls: [] });
const downResult = requests.slice(beforeDown).filter((r) => r.tools.includes("agent_customs_agent_customs") && r.toolMsgs).map((r) => r.lastTool).pop() || "";
ok(/^Error from/.test(downResult), `when the partner is unreachable, network_inspector gets an error: ${downResult.slice(0, 140)}`);
ok(!requests.slice(beforeDown).some((r) => r.tools.some((n) => n.endsWith("inspect_agent_network"))), "no partner agent ran while the partner was unreachable");

await askInspection("allow");
const partnerFiles = ["agent-manifest.json", "agent_customs.network.json", "bridge/action-bridge.html"];
for (const file of partnerFiles) {
  ok(pageRequests.some((u) => u.startsWith(`https://${PARTNER_HOST}/agent-customs/${file}`)), `after Allow, the page loads the partner's ${file}`);
}
const inspected = requests.filter((r) => r.tools.some((n) => n.endsWith("inspect_agent_network")) && r.toolMsgs).map((r) => r.lastTool).pop() || "";
writeFileSync(`${REPO}/out/partner-inspection.json`, inspected);
ok(/"ok"\s*:\s*true/.test(inspected) && inspected.includes("agent_porter"), `Agent Customs' shared inspect action ran from Porter's page: ${inspected.slice(0, 160)}`);
ok(keySentToPartner.length === 0, `the visitor's key is in no request to the partner${keySentToPartner.length ? `: ${keySentToPartner.join(", ")}` : ""}`);
ok(requests.some((r) => r.tools.some((n) => n.endsWith("inspect_agent_network"))), "the partner's agents ran on this page's router (the fake model server)");

await ev("document.querySelector('[data-example=\"crewai-support-crew\"]').click()");
await wait("document.querySelector('#file-list .file-path')?.value.startsWith('support_crew/')", "support crew files");
await ev("document.querySelector('#convert-button').click()");
await wait("document.querySelector('#result-status').textContent.includes('support_crew')", "support crew result");
await ev("document.querySelector('#preview-open').click()");
await wait("document.querySelector('#preview-frame').contentDocument?.querySelector('#preview-status')?.textContent.startsWith('Preview ready')", "the preview");
const pstatus = await ev("document.querySelector('#preview-frame').contentDocument.querySelector('#preview-status').textContent");
ok(/Say hello/.test(pstatus), `preview uses the same saved key: ${pstatus}`);
await ev("(() => { const d = document.querySelector('#preview-frame').contentDocument; const box = d.querySelector('#ns-input'); box.value = 'My thermostat is broken, please help.'; d.querySelector('#ns-send').click(); })()"); await wait("[...document.querySelector('#preview-frame').contentDocument.querySelectorAll('#ns-msgs .ns-msg')].some((m) => m.textContent.includes('MOCK-REPLY'))", "the converted crew reply", 45000);
const preply = await ev("[...document.querySelector('#preview-frame').contentDocument.querySelectorAll('#ns-msgs .ns-msg')].map((m) => m.textContent).filter((t) => t.includes('MOCK-REPLY')).pop()");
ok(/1 tool results/.test(preply || ""), `converted coordinator called a sub-agent and answered: ${preply?.slice(0, 120)}`);
ok(requests.some((r) => r.tools.includes("triager") || r.tools.some((n) => n.includes("triager"))), "the coordinator was offered its crew agents as tools");
const shot = await send("Page.captureScreenshot", { format: "png" });
writeFileSync(`${REPO}/out/screenshot-chat.png`, Buffer.from(shot.result.data, "base64"));
console.log("model requests:", requests.length, "| tools seen:", [...new Set(requests.flatMap((r) => r.tools))].join(", "));
const errors = problems.filter((p) => !/favicon/.test(p));
ok(errors.length === 0, `no console errors${errors.length ? `: ${errors.join("; ")}` : ""}`);
chrome.kill(); site.kill(); llm.close();
console.log(failures.length ? `\n${failures.length} check(s) failed.` : "\nOK: both chats work end to end.");
process.exit(failures.length ? 1 : 0);
