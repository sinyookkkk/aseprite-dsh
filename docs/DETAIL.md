# aseprite-dsh in detail

## What gets mounted

One bundle, two layers, both host-plane (every agent preset sees them):

| Layer | id | What it does |
|---|---|---|
| MCP client | `aseprite-mcp` | Runs `bin/serve.mjs` from `%LOCALAPPDATA%\aseprite-dsh`, which starts `npx -y @pebbly/aseprite-ai-artist@0.8.4 serve` and cleans up the whole chain on shutdown. The connection is named **`aseprite`**, so the tools are `mcp__aseprite__*`. |
| Skills | `aseprite-dsh` | Registers the fourteen vendored workflows as `aseprite-<name>`. |

The `serverName` is load-bearing: the skill bodies call `draw`, `look`, `preflight` by bare name and
the preamble tells the model those are the `mcp__aseprite__*` tools. Renaming the server renames
every tool.

The launcher between the two is not decoration. Upstream's server is a nested `cmd` → `node` → `cmd`
chain that spawns its Aseprite bridge `detached`, so the process the MCP client starts is the only one
it can kill and the bridge survives on purpose. `bin/serve.mjs` sits at the top of that chain and
sweeps it on every exit path; `UPSTREAM.md` describes the chain and the two upstream behaviours it
exists for.

## Prerequisites

1. **Aseprite 1.3+**, running.
2. **The bridge extension inside Aseprite.** Install once, then restart Aseprite:
   ```sh
   npx @pebbly/aseprite-ai-artist install-extension
   ```
   Without it, tools connect to nothing and every call reports Aseprite as disconnected.
3. **Node 22.6+ on `PATH`** — upstream's `engines` floor, and what the launcher itself runs on.

`npx @pebbly/aseprite-ai-artist doctor` reports each link (config dir, executable, bridge, extension
connection, client config locations) and is the fastest way to tell which one is missing.

## Tool surface

The server registers all 18 tools at `createServer()`, before it ever looks for Aseprite:

```
preflight  sprite_info  sprite_manage  look  read_pixels  draw  select  transform
layer  frame  tag  cel  palette  recolor  validate  reference  export  tileset
```

Start any drawing session with `preflight` (or `sprite_info`): it is the cheapest way to see whether
Aseprite, the extension and the sprite are all connected. The tools are operation-based — one `draw`
call carries an `ops` array and becomes **one undo step** in Aseprite, which is why the skills say
"batch aggressively".

## The rulebook is read, not vendored

The 63 pixel-art rules and the skill texts also exist as MCP resources:

```
list_mcp_resources                              -> discovery
read_mcp_resource server="aseprite" uri="rules://index"
read_mcp_resource server="aseprite" uri="rules://03-silhouette-and-form"
read_mcp_resource server="aseprite" uri="skill://studio"
```

`rules://index` lists every rule name with what it covers; read the two or three subject files that
match the task. This needs the `@deepseek-ai/dsh-mcp-resources` plugin, which is enabled by default —
if it were disabled, the rules would be unreachable and the skills' `rules://` pointers would
dangle (the tools themselves still work).

## When Aseprite is closed

The tools are **still listed** and calls return a readable error ("Aseprite is not connected" /
extension missing / bridge not reachable) instead of failing the host start. That is why the patch
sets:

```yaml
failOnStartupError: false
startupTimeoutMs: 120000
```

`startupTimeoutMs` is generous because the first `npx` start downloads the package (tens of seconds
on a cold cache). Later starts are ~4 s. If you would rather have a hard failure when the server
cannot start at all, flip `failOnStartupError` to `true` — the session then refuses to boot instead
of registering a dead server.

## Headless Aseprite

Upstream can drive Aseprite without a window:

```sh
npx @pebbly/aseprite-ai-artist serve --headless --aseprite "C:\Program Files\Aseprite\Aseprite.exe"
```

To use that through the bundle, change `args` in `cordis.patch.yml` and reinstall, or register the
server yourself under `mcp-manager.servers` instead of this bundle's row (see below) — the bundle
does not expose a headless switch.

## Two bridges on one machine

Pebbly's bridge owns **9931** (plugin port, Aseprite dials in) and **9932** (control port, MCP
servers dial in). It is a singleton by port ownership: the first `serve` spawns it, later ones
attach.

An older extension may still be installed — `%APPDATA%\Aseprite\extensions\aseprite-mcp`
("Aseprite MCP Bridge" v0.6.0) uses **9876**, so it does not collide. If a session reports Aseprite
as connected but nothing draws, two bridges are the usual cause: disable the old extension in
Aseprite's *Extensions* panel (or set `ASEPRITE_MCP_PORT`) and restart Aseprite.

The bridge is `detached` on purpose, so it outlives the server that spawned it by design; the launcher
kills it explicitly on the way out. If port 9931 still looks busy after an uninstall, give it a few
seconds (the sweep runs three rounds, about 5–8 s in total) and check whether another DSH window is
running this bundle — that window owns a bridge of its own.

## Overriding the connection

The bundle inserts a dedicated `mcp-client` row with `id: aseprite-mcp`. Do **not** edit
`mcp-manager.servers` to change it: that config is one object and a patch that replaces it drops
every server the user configured. Either edit this bundle's `cordis.patch.yml` (then reinstall) or
disable the bundle and register the server by hand.

## Composing with the rules, without this bundle

The server alone is usable: mount `@deepseek-ai/dsh-mcp-client` with the same config and read
`skill://<name>` resources directly. The bundle's value is the fourteen catalog entries, the prefix
(the `aseprite-draw` family), and the load-time rewrite that keeps them cross-linked.

## Uninstall

```
plugin_manager remove_bundle target / id: aseprite-dsh
```

That removes both rows and the fourteen skills from the next session's catalog. Nothing was written
outside the profile, so there is no other client config to clean up. The Aseprite extension stays
installed (remove the `aseprite-mcp` / `aseprite-ai-artist` folder under
`%APPDATA%\Aseprite\extensions` if you want it gone).

The server chain stops itself. The MCP client kills the `cmd.exe` it spawned, but the launcher below it
survives that kill and sweeps: it enumerates its own descendants through `Win32_Process` and kills them
ancestors-first (so the server cannot re-spawn the bridge it just lost), kills any bridge whose parent
pid is gone, and repeats the sweep three times. Five measured install/remove cycles ended with zero
`aseprite-ai-artist` processes and both ports (9931, 9932) free about 5–8 s after `remove_bundle`,
with no rebound afterwards.

Two things can still be alive when the check is made, and neither is a leak: the launcher itself, for
the two or three seconds its last sweep is running, and a bridge belonging to *another* DSH window that
also has this bundle enabled.

The launcher is a file, not part of the profile: `%LOCALAPPDATA%\aseprite-dsh\serve.mjs`. Removing the
bundle leaves it in place (a few kilobytes), so that reinstalling does not have to re-derive it;
`index.js` rewrites it on every plugin load when it differs from the bundled copy.

## Known limitations

- **Specialist roles are not subagents.** Upstream describes `palette-smith`, `rig-builder`,
  `animation-director` and `pixel-critic` as specialist agents. Nothing registers them here; the
  preamble says to do that work yourself or hand it to a `subagent`. An `aseprite-specialists`
  change could add them later.
- **One dead upstream link.** `aseprite-draw` links `../../docs/TOOLS.md#font-format`; upstream never
  ships that file in the npm package, so the link is dead for every npm consumer. For the bitmap-font
  format used by `draw` op kind `text`, read it in the upstream repository:
  <https://github.com/with-pebbly/aseprite-ai-artist/blob/main/docs/TOOLS.md#font-format>. The
  vendored `SKILL.md` stays byte-identical to the pin.
- **Rules need `mcp-resources`.** Disabling that plugin leaves the rulebook unreachable.
- **Windows-tested only.** The launcher's sweep, the `%LOCALAPPDATA%` launcher copy and the singleton
  ports are verified on Windows. The POSIX path (a process group killed with `SIGKILL`) is written and
  unit-tested but has not been run on a real Linux or macOS desktop.
- **No `pause` / dry-run switch.** The patch always starts the server when the bundle is enabled;
  remove the bundle to stop it.
- **The launcher writes one file outside the profile.** `%LOCALAPPDATA%\aseprite-dsh\serve.mjs`, a few
  kilobytes, rewritten only when it is stale. It has to live somewhere the MCP row can invoke without
  quoting (see `UPSTREAM.md`), and a profile path is not stable enough across reinstalls.

## Verifying an install

1. `plugin_manager list_plugins` — `aseprite-mcp` and `aseprite-dsh` rows, enabled.
2. New session, ask for the catalog — the fourteen `aseprite-*` skills are listed.
3. `mcp__aseprite__preflight` with Aseprite open — reports the app, the extension and the sprite.
4. Close Aseprite, call it again — a readable error, session stays alive.
