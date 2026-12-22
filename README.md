# TONY V2

TONY V2 brings the original [TONY desktop interface](https://github.com/Atech158/TONY), including its voice-driven core and waveform, into the macOS app with Bots, browser tasks, routines, file history, and Mac computer use. Open **Workspace** from the TONY window to use those tools. Opening a recognized Mac app or showing Desktop, Documents, or Downloads in Finder runs immediately. Explicitly requested Mac tasks start directly. TONY shows a corner approval card in its main window for steps Open Skydive flags as sensitive, such as sending, payments or deletion. Read-only terminal commands run directly inside the existing sandbox.

## First launch

- Install the TONY V2 release on an Apple silicon Mac running macOS 14 or later. Open TONY and finish the regular Gemini voice setup.
- Open **Workspace** to use Mac control with TONY’s existing Gemini credential. For Bots, routines, and OpenBot browser tasks, use **OpenBot setup**, save the CopilotKit Intelligence project key in Keychain, and restart TONY.
- Grant Screen Recording and Accessibility to **TONY** in macOS System Settings when prompted. Reopen Workspace after granting permission. Enable Input Monitoring for TONY if macOS asks for it to support the native stop gesture.
- If you enable OpenBot, its published backend uses Docker. Install Docker Desktop or select a compatible local Docker context once. TONY can start Docker Desktop if its daemon is offline.

TONY imports Anil Matcha’s Open Skydive planner in its existing Python backend and loads the Swift desktop client inside the TONY app. The two parts communicate through owner-only Unix sockets. TONY uses the upstream command-level safety checks. TONY prompts for sensitive actions. OpenBot runs its published backend in a private, app-managed Docker network, with an authenticated subprocess channel to TONY. OpenBot containers do not publish host ports. There are no user-configured OpenBot or Open Skydive API URLs, service ports, or local connection tokens. The Workspace is an app window served by a private loopback UI with a per-launch session credential.

OpenBot’s stored Bots and routines live in its Docker volumes. Scheduled work runs while Workspace’s managed backend is up. Quitting TONY stops its Workspace engine stack. Open TONY again to resume. Existing TONY installations keep their separate data and update channel.

## Development

Use Node 24, Python 3.12, Rust, and the Xcode toolchain on macOS.

```sh
npm ci &&
python3.12 -m venv .venv &&
.venv/bin/python -m pip install -r backend/requirements-lock.txt &&
npm start
```

If `.venv` was created with another Python version, move it aside before running these commands. Check with `.venv/bin/python --version`.

`npm start` prepares the built-in offline Hey Tony model and builds the embedded Mac engine on the first launch. `npm run dev` starts the original frontend with its Python backend for browser-based UI development. `npm run workspace:dev` runs the Workspace preview independently. For optional developer settings, copy `.env.example` to `.env`. Set `JARVIS_PROJECT_ROOT` only if you want Workspace file editing and undo against that specific folder. Journals contain before-and-after file contents.

## Signed releases

The GitHub release workflow builds and publishes an Apple silicon DMG and a signed update feed when a matching version tag is pushed or the workflow is dispatched. Configure `TAURI_SIGNING_PRIVATE_KEY` in the repository’s `release` environment with the private key matching the checked-in Tauri updater public key. To use a new dedicated signing key, replace both checked-in public key copies and configure the matching private key before publishing the first V2 build.

Installed apps check the Tony-V2 feed at startup and periodically. The app offers to install and restart only after verifying the signed release. For a private repository, add a repository-scoped, read-only GitHub token in TONY’s update settings. Apple Developer ID signing and notarization are separate from the updater signature. Set the release environment’s `APPLE_SIGNING_IDENTITY` variable and Developer ID certificate secrets for a stable macOS signing identity across releases. Without a Developer ID the build uses ad-hoc app signing, and macOS may require renewed consent after an update. The workflow also accepts the Apple notarization credentials used by Tauri.

## Screen timing

`node --env-file=.env scripts/vision-benchmark.js screens.json` runs the paired Flash-Lite and GPT‑5.4 mini benchmark with both provider keys configured. Each manifest entry supplies a PNG or JPEG path as `image`, a `question`, and the expected `answer`. The CLI reports latency and correct responses within two seconds. Native TCC behavior, action timing, and update installation still require verification on a real Mac.
