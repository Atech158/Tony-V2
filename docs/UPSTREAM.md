# Upstream components

- The original TONY UI, desktop shell, speech backend, and updater come from [TONY at 14098d6](https://github.com/Atech158/TONY/tree/14098d6370922086f3c821bedf77ebb4779f26bd). The design reference is preserved byte for byte. TONY V2 adds a Workspace entry and uses a separate app identifier and update feed.
- [Open Skydive v0.1.4](https://github.com/Anil-matcha/open-skydive/tree/6dc228ca6352938b2599c2b9901977278c661e5c) supplies the native capture, accessibility and input implementations and Python planner. The build links the client library into TONY’s process with a Unix transport adapter. The bundled planner and library include the upstream MIT license.
- [OpenBot v1.2.25](https://github.com/CopilotKit/OpenBot/tree/e0fd8e72519c9cd28cda3f15e1651a509e409dc2) supplies the published backend, browser container, and agent harness. TONY uses its internal request contract through a supervised stdio bridge.
