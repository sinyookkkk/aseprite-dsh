# Changelog

## 0.1.1

- Starts the server through `bin/serve.mjs` instead of a bare `npx` row. The launcher sweeps the whole
  `cmd`/`node` chain on every exit path — including a bridge that upstream spawns `detached` and a
  bridge left behind by a server generation that already died — so `remove_bundle` leaves no
  `aseprite-ai-artist` process and no listening bridge port (measured: zero within 5–8 s).

## 0.1.0

First release.

- Mounts `@pebbly/aseprite-ai-artist@0.8.4` as a stdio MCP server named `aseprite`, so its 18 tools
  arrive as `mcp__aseprite__*`. The server registers every tool at startup, so the tools exist even
  when Aseprite is closed; calls then fail with a readable "not connected" error
  (`failOnStartupError: false`, `startupTimeoutMs: 120000`).
- Registers the fourteen upstream workflows as `aseprite-*` skills, with `aseprite:<skill>`
  cross-references rewritten at load time.
- Reads the 63-file rulebook through MCP resources (`rules://index`, `rules://<NN-name>`) instead of
  vendoring it.
- Adds a load-time preamble naming each skill's directory, the `mcp__aseprite__*` tool names, and the
  `subagent` fallback for the upstream specialist roles.
- Pins the upstream version and the SHA-256 of every vendored `SKILL.md` in `UPSTREAM.md`,
  checked by `scripts/check.mjs` in CI on Linux and Windows.
