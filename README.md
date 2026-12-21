# Jarvis for Tony-V2

Jarvis is a local desktop workspace served on loopback. It uses CopilotKit OpenBot as its Bot runtime, scheduler, and browser worker. The repository contains the Jarvis interface and adapters.

## Run on your Mac

Use Node 24. If NVM is installed, run `nvm install` and `nvm use` in this checkout. There are no npm dependencies.

```sh
cp .env.example .env
npm start
```

Open [Jarvis](http://127.0.0.1:3000). With no configuration, the dashboard opens and shows which connections require setup.

- Start your local OpenBot installation, then set its API origin and an organization-scoped OpenBot API key in `.env`. In OpenBot, configure Bot models, web research connectors, browser access, and policies. Jarvis creates Bots and routines using the published OpenBot API. If a task asks for approval, use the upstream app.
- Set a Gemini API key and a supported native-audio model ID to use **Start voice**. Voice can request native Mac tasks when Open Skydive is configured. OpenBot tasks still use the text composer.
- Set `JARVIS_PROJECT_ROOT` to a specific approved project directory. The file editor saves UTF-8 edits with a private before-and-after journal under `.jarvis/history`. Undo checks the current contents before restoring a version. The journal contains full file contents and is ignored by Git.

## Connect Open Skydive on macOS

Install and configure [Anil Matcha’s Open Skydive](https://github.com/Anil-matcha/open-skydive). Follow its onboarding for Screen Recording, Accessibility and model configuration. Run the upstream dry run before connecting Jarvis. Keep Open Skydive.app open. Its native client performs live input.

Start the upstream MCP server in a Mac terminal using a random token of at least 32 printable characters:

```sh
read -rs OPENSKYDIVE_MCP_TOKEN
export OPENSKYDIVE_MCP_TOKEN
openskydive mcp --http 127.0.0.1:8766
```

Enter the same token as `OPENSKYDIVE_MCP_TOKEN` in Jarvis’s local `.env`, then restart Jarvis. If you use a different port, set `OPENSKYDIVE_MCP_URL` to its loopback URL ending in `/mcp`. The MCP token stays on the Jarvis server.

Type a task in **Mac computer**, or start Gemini Live and ask by voice. The card shows the exact task that would be sent to Open Skydive. Choose **Approve once** or **Deny** within 60 seconds. Approved tasks run in Background mode with upstream step checks enabled. Screen data may be processed by the model provider selected in Open Skydive. Jarvis sends no screen frames to Gemini Live through this integration.

**Stop Mac worker** cancels the current task in the shared Open Skydive session. Keep that session dedicated to Jarvis while testing, since this is Open Skydive’s session-wide stop. A stop cannot undo actions already delivered. If a start or stop cannot be confirmed, Jarvis holds further Mac requests and shows the recovery action.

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

The dashboard and file journal are available locally. Live OpenBot and Gemini require configured services. Open Skydive input and Gemini Live tool calls need end-to-end verification on a Mac. Remaining work includes live browser takeover in Jarvis, offline voice and Bot fallback, OpenRouter routing, screen grounding benchmarks, and the shared Mac command broker.
