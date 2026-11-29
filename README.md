# aseprite-dsh

Aseprite pixel-art and animation workflows for **DeepSeek Harness**, on top of the
[`@pebbly/aseprite-ai-artist`](https://github.com/with-pebbly/aseprite-ai-artist) MCP bridge.

Installing the bundle does two things at once:

1. **Mounts the MCP server** — a stdio child running the bundle's launcher, which starts
   `npx -y @pebbly/aseprite-ai-artist@0.8.4 serve` and stops the whole process chain when the client
   goes away. It exposes 18 tools under `mcp__aseprite__*` (`draw`, `look`, `preflight`, `validate`, …).
2. **Registers fourteen skills** — `aseprite-new`, `aseprite-draw`, `aseprite-shade`,
   `aseprite-animate`, `aseprite-rig`, `aseprite-palette`, `aseprite-tileset`, `aseprite-export`,
   `aseprite-review`, `aseprite-fix`, `aseprite-concept`, `aseprite-brief`, `aseprite-submit`,
   `aseprite-studio` — vendored byte-for-byte from upstream and prefixed so they never collide with
   a project's own `draw`/`new`/`review` skills.

The 63-file pixel-art rulebook is **not** copied. It is read from the same server as MCP resources
(`rules://index`, `rules://05-animation`, …), so it stays current with upstream.

## Install

```sh
# once, in Aseprite: install the bridge extension, then restart Aseprite
npx @pebbly/aseprite-ai-artist install-extension
```

Then add the bundle to the DSH profile:

```
plugin_manager install_bundle  target: E:\workspace\dsh-plugins\aseprite-dsh
```

Open a new session — the fourteen skills appear in the catalog and the MCP tools mount on the host
plane. Nothing else is written: the bundle never edits another client's `mcp.json`.

## Use

Ask for pixel art the way you would ask a person:

> Draw a 32×32 slime on the `base` layer, shaded, with a one-pixel outline.

The skill walks the upstream order (block in → silhouette check → materials → shade → outline →
verify) and calls `mcp__aseprite__draw`, `mcp__aseprite__look`, `mcp__aseprite__validate` against the
Aseprite window that is open. One tool call is one undo step.

## Requirements and limits

- Aseprite **1.3+**, and the pebbly extension installed inside Aseprite.
- Node **22.6+** on `PATH` (the launcher is a Node script and the server runs through `npx`).
- Aseprite must be **open** for the drawing tools; with it closed the tools are still listed and
  return a readable "not connected" error instead of taking the session down.
- The first `npx` start downloads the package (tens of seconds). `startupTimeoutMs` is 120 s.
- Upstream "specialist" roles are not subagents here; the skills say to do that work yourself or
  hand it to a `subagent`.

Details, troubleshooting and uninstall: [docs/DETAIL.md](docs/DETAIL.md).
Upstream pin and sync procedure: [UPSTREAM.md](UPSTREAM.md).

## Development

```sh
node --test              # unit tests: loader, renames, catalog shape
node scripts/check.mjs   # manifest checks + vendored skill hashes
```

MIT. The vendored skill files and the upstream license text are upstream's, MIT as well — see
[UPSTREAM-LICENSE.md](UPSTREAM-LICENSE.md).
