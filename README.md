# Agent Porter

**Live:** https://agent-porter-site.vercel.app

**Bring the agents you already built with Google ADK or CrewAI to the Open Agentic Web, try them live, and take them back out whenever you want.**

Agent Porter converts agent projects from other frameworks into an
[Open Agentic Web](https://github.com/cognizant-ai-labs/agentic-web) agent network
(`agent-manifest.json` + `<name>.network.json`, MVP spec 0.3) and a ready-to-host agentic
website that runs in any visitor's browser on their own model key.

The spec lists "framework converters" as an open community opportunity (section 7):
*"Skills and tools that translate Google ADK and other framework graphs into the portable
HOCON profile."* Porter is one, and it is an open agentic website itself.

## What it does

| Source | Files | Becomes |
| --- | --- | --- |
| Google ADK Agent Config | `root_agent.yaml` + sub-agent YAML files | One network; `sub_agents` and `AgentTool` become agent calls |
| CrewAI (classic) | `config/agents.yaml` + `config/tasks.yaml` | Crew agents + a coordinator that runs the tasks |
| CrewAI (JSONC) | `crew.jsonc` + `agents/<name>.jsonc` | Same as above, with the crew's `inputs` as sample queries |

- **Load straight from GitHub.** Paste a link to a public repository folder; Porter reads
  its config files from GitHub into the browser, with no download and no server.
- **Workflows become coordinators.** ADK `SequentialAgent`, `ParallelAgent`, `LoopAgent`, the
  graph `Workflow` (its routes become "repeat until it fits"), and CrewAI's sequential and hierarchical processes have no Neuro SAN equivalent, so each
  becomes a coordinator agent whose instructions spell out the same order, with a step
  budget sized for it.
- **Inputs and state survive.** CrewAI `{topic}` inputs and ADK `{state}` placeholders become
  `[topic]` values the coordinator collects and passes on; ADK `output_key` answers are
  passed between steps by name.
- **Nothing is dropped silently.** Python tools, callbacks, schema classes, built-in Gemini
  tools and output files each get a report line that says what changed and how to fix it.
  Host a Python tool as an MCP server and map it: `--map search=https://you/mcp`.
- **Checked with the runtime's own code.** Every output passes the browser runtime's
  `validateNetwork` (imported, not re-implemented) and the text rules of upstream's
  `build_network.mjs --check`. The generated network is byte-identical to what upstream's
  build produces from Porter's HOCON.
- **Portability score.** Every agent gets a score: its instructions, the agents it calls and
  its tool servers, against the parts that had to be left out. The report lists each loss with
  its fix.
- **Try it live.** Chat with the converted agents on Porter's page before downloading anything.
  A small service worker serves the converted network's JSON files to a preview page that boots
  the same runtime a hosted site uses. Nothing is uploaded.
- **Export back, no lock-in.** Any network (yours, or another site's by URL) exports to a Google
  ADK Agent Config project (`root_agent.yaml` + `AgentTool` files) or a CrewAI project
  (`agents.yaml`, `tasks.yaml`, `crew.py`). Round trips are tested both ways.
- **Download a whole site.** One click gives a zip with the page, the unchanged runtime,
  the public agent files, discovery files, a `_headers` file with the CORS and sandbox
  headers, and a README with the report.

## Use it

**On the website:** load an example, upload your files or paste a GitHub folder link, press Convert, check the score and
the report, press Try it live, then download the site.

**Ask the assistant:** "Load the CrewAI research crew example and convert it", "What did
not carry over and how do I fix it?", "Is the network at
https://agent-porter-site.vercel.app/agent_porter safe to link to?"

The assistant is two agents. `porter_assistant` talks to the visitor and runs every page
action: load, convert, export, check pasted text. `network_inspector` checks networks other
people published, by asking a partner site (below). It can only read: it has no action that
changes the page, so a hostile network or a partner's reply cannot replace the visitor's
files or options through it. A check of a published network costs one more model call
than a one-agent design would. Conversion turns cost the same as before.

**From another agent site:** call `https://<porter host>/agent_porter`. Its bridge shares
four reads with every site: `list_formats`, `convert_agent_config`, `export_network` and
`check_network`.

**From the command line** (Node 22+):

```shell
node bin/agent-porter.mjs formats
node bin/agent-porter.mjs convert path/to/my_crew --out out/my_crew --bundle
node bin/agent-porter.mjs convert path/to/adk_agent --map google_search=https://search.example.com/mcp --json
node bin/agent-porter.mjs check out/my_crew/my_crew.network.json
node bin/agent-porter.mjs export out/my_crew/my_crew.network.json --to adk --out out/my_crew_adk
```

`--out` must be a new or empty folder, so Porter never overwrites your files; add
`--force` to write into a folder that already has files.

## Linked site

`network_inspector` asks [Agent Customs](https://montbaga.github.io/agent-customs/), another
agentic site, at `https://montbaga.github.io/agent-customs/agent_customs`. Agent Customs
inspects a published network for hidden or harmful instructions, the sites it can reach,
its private-data rules and spec conformance. Its bridge shares that inspection with every
site, so its answer comes from its own code, not only from its model.

- **The consent card** names Agent Customs, its host `montbaga.github.io` and the first 140
  characters of the request, before anything is sent. **Always allow** skips the card for
  every site on that host until the page is reloaded.
- **The request** is only the address to inspect and the question. The assistant is told
  never to put config text, file contents, keys, names or emails in it. The runtime does
  not filter it, so the visitor checks it on the card.
- **Where it runs.** Agent Customs' network runs in this browser, on the visitor's model
  and key, with only the read actions its bridge shares. The key goes only to the
  visitor's model router, never to Agent Customs. A call costs more than the card's token
  estimate, since Agent Customs' own agents also make model calls.
- **When it does not answer.** If the visitor declines, or Agent Customs is down, the
  assistant says that it did not answer and points to the page's Check box, which checks
  an address against the runtime's rules without any partner.
- `allowed_peers` lists the origin `https://montbaga.github.io`, and the peer policy stays
  `closed`. Agent Customs may ask its own partner sites; each gets its own card.

`npm run test:chat` drives this whole path in Chrome against the real Agent Customs site,
with a fake model server and no key: the card, Decline (nothing is sent), Agent Customs
being unreachable, and Allow (its files and bridge load, and its inspection runs).

## Security

Porter reads files from strangers (on its page, and through its bridge for any site), so:
the page writes text only and runs under a strict Content-Security-Policy (also in every
generated site, since visitors' model keys are stored per origin); YAML alias bombs, deep
nesting and slow-regex inputs are refused; only the visitor, not the assistant, can map
tools to MCP servers, so text hidden in a config cannot redirect a converted agent's tool
calls. The live preview's worker serves only JSON files from its own folder, and exported
`crew.py` files hold only identifiers Porter makes. The assistant cannot fetch a URL
itself: only the page's Check button does, or Agent Customs after the visitor allows it on
a card. See `tests/security.test.mjs` and `npm run test:browser`.

## Develop

The build scripts use the runtime and build tools from upstream agentic-web, so clone both
repos side by side:

```shell
git clone https://github.com/cognizant-ai-labs/agentic-web
git clone https://github.com/affafghani98/Agent-porter
cd Agent-porter

npm install && npm run vendor   # copy the runtime and the yaml parser into site/
npm run build:network           # build Porter's own network and bridge files
npm run check:network
npm test                        # 88 unit, edge-case and security tests
npm run test:browser            # the real page in headless Chrome
npm run test:chat               # both chats against a fake model server, no key needed
npm run serve                   # http://localhost:8090
```

Layout: `site/` is the static site (`site/porter/` is the converter core, shared by the page,
the CLI and the bridge; `site/ui/` and `site/preview/` are the page's parts), `bin/` the CLI,
`tests/` the Node tests and `scripts/browser-check.mjs` the real-browser check.

## Tested on the official samples

Every Agent Config sample in [google/adk-python](https://github.com/google/adk-python/tree/main/contributing/samples)
and every crew in [crewAIInc/crewAI-examples](https://github.com/crewAIInc/crewAI-examples), loaded from GitHub:

| Source | Projects | Converted | Average score |
| --- | --- | --- | --- |
| Google ADK Agent Config samples | 15 | 14 | 65% |
| CrewAI example crews | 20 | 20 | 100% |
| All | 35 | 34 | 86% |

The one ADK sample that does not convert is a custom Python agent class. ADK scores are lower
because many samples exist to show Python tools and callbacks, which Porter reports with a fix.

## Limits

- A model now decides each workflow step, so a coordinator follows the source order
  only as well as the visitor's model does. The report says where this applies.
- Python code (tools, callbacks, custom agent classes, `code:` sub-agents) cannot run in
  a browser. Porter reports it; it does not translate Python.
- ADK Agent Config is the only declarative ADK format. Agents written in Python, and
  LangGraph, AutoGen or OpenAI Agents SDK code, are not supported yet.
- Converted sites register no site actions; they are agent networks other sites can call.
  A project whose tools are not mapped to MCP servers converts to agents that call only
  each other. Spec section 6 asks for a grounded capability, so the challenge's Stage 1
  check fails such a site (N10, P3). The report warns about it (`no-grounded-tool`) with
  the fix: map a tool with `--map`, or add a site action to the downloaded site.

## License

Apache-2.0. `site/runtime/` is the agentify-website runtime from
cognizant-ai-labs/agentic-web (Apache-2.0); `site/vendor/yaml/` is the yaml package (ISC).
