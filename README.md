# Jarvis for Tony-V2

Jarvis runs as one local workspace. Its launcher starts the pinned OpenBot backend, opens the native Open Skydive client, and starts Jarvis once both service interfaces are ready. The dashboard binds to loopback.

## First launch on your Mac

Install Node 24, [Docker Desktop](https://docs.docker.com/desktop/setup/install/mac-install/), and [Open Skydive](https://github.com/Anil-matcha/open-skydive/releases) with a bundled Python runtime and MCP HTTP support. Complete Open Skydive’s onboarding once, including model selection and macOS permissions. Jarvis finds the app in `/Applications` or `~/Applications`; set `OPENSKYDIVE_APP` only for a custom location.

Copy `.env.example` to `.env`. Enter a CopilotKit Intelligence project runtime key and your Gemini API key for Live voice. Managed Intelligence URLs are preset. For an existing self-hosted Intelligence deployment, override `INTELLIGENCE_API_URL` and `INTELLIGENCE_GATEWAY_WS_URL` with endpoints reachable from Docker. You can use OpenRouter or OpenAI for Bots by providing the corresponding provider key and choosing the model; choose a model appropriate to that provider in OpenBot when configuring a Bot. Open Skydive uses its own provider selection from onboarding.

```sh
npm start
```

Open [Jarvis](http://127.0.0.1:3000). The first run fetches OpenBot’s pinned source release and pulls or builds its containers. Later launches reuse that checkout and the same OpenBot volumes. Jarvis chooses backend ports, generates the OpenBot install credential and the Open Skydive MCP token, and connects the services internally. OpenBot’s backend serves its API directly without requiring its separate frontend development server.

Stop Jarvis with Ctrl+C. The launcher stops its MCP subprocess and OpenBot Compose project. Bot routines run while the OpenBot backend is up. The macOS app remains open for its own consent, settings and emergency-stop controls. OpenBot data remains in the Docker volumes. If a forced termination leaves `.jarvis/runtime/launch.lock`, check that no Jarvis launcher is running before removing that lock directory.

## Use the workspace

- **Bots and browser tasks** go through OpenBot. Create Bots and routines in Jarvis and use the OpenBot task composer for browser work.
- **Mac tasks** can be typed or requested through Gemini Live. Jarvis shows the exact proposal and requires **Approve once**. Open Skydive runs with its existing Background-mode controls and step checks. Its selected provider may process screen data. **Stop Mac worker** stops the work in the shared Open Skydive session.
- **Project files** are optional. Set `JARVIS_PROJECT_ROOT` to an approved folder. Jarvis records before-and-after text under `.jarvis/history` and refuses to undo an edit over a newer version. The journal contains full file contents and is ignored by Git.

For UI development, `npm run dev` starts the dashboard by itself. Existing manual setups can still set `OPENBOT_URL`, `OPENBOT_ORG`, `OPENBOT_API_KEY`, `OPENSKYDIVE_MCP_URL`, and `OPENSKYDIVE_MCP_TOKEN` in that mode.

## Development and checks

```sh
npm run check
npm test
docker build -t jarvis-dev .
docker run --rm -it -v "$PWD:/work:ro" jarvis-dev
```

The development image includes Node, NVM, Python, Git, and build tools. The example mounts the checkout read-only. Use an isolated writable copy inside the development container when running commands that change files.

## Screen-analysis benchmark

Create a manifest of screenshots with reference answers. Use PNG or JPEG files and answers such as an exact control label.

```json
[
  { "image": "screens/export.png", "question": "What is the label of the button that exports this report?", "answer": "Export" }
]
```

With both model keys in `.env`, run:

```sh
node --env-file=.env scripts/vision-benchmark.js screens.json
```

The runner sends the same prompts and files to Flash-Lite and GPT-5.4 mini, alternating which provider goes first. It reports median and p95 end-to-end latency, correct answers within two seconds, and errors. Use representative native dialogs, dense pages, and canvas screens. Select images you can send to both APIs. Use the counts alongside p95 because fast errors and fast wrong answers also contribute latency samples. The runner currently measures single requests and exact text answers.

## Prototype boundary

The dashboard and file journal are available locally. Live OpenBot and Gemini require configured services. The integrated launch, Open Skydive input and Gemini Live tool calls need end-to-end verification on a Mac. Remaining work includes live browser takeover in Jarvis, offline voice and Bot fallback, OpenRouter routing, screen grounding benchmarks, and the shared Mac command broker.
