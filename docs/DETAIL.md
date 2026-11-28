# aseprite-dsh in detail

## What gets mounted

One bundle, two layers, both host-plane (every agent preset sees them):

| Layer | id | What it does |
|---|---|---|
| MCP client | `aseprite-mcp` | Runs `npx -y @pebbly/aseprite-ai-artist@0.8.4 serve` and names the connection **`aseprite`**, so its tools are `mcp__aseprite__*`. |
| Skills | `aseprite-dsh` | Registers the fourteen vendored workflows as `aseprite-<name>`. |

The `serverName` is load-bearing: the skill bodies call `draw`, `look`, `preflight` by bare name and
the preamble tells the model those are the `mcp__aseprite__*` tools. Renaming the server renames
every tool.

## Prerequisites

1. **Aseprite 1.3+**, running.
2. **The bridge extension inside Aseprite.** Install once, then restart Aseprite:
   ```sh
   npx @pebbly/aseprite-ai-artist install-extension
   ```
   Without it, tools connect to nothing and every call reports Aseprite as disconnected.
3. **Node 22.6+ on `PATH`** — upstream's `engines` floor, and `npx` is how the server starts.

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

The bridge also outlives its server for a few seconds after a hard kill. If port 9931 looks busy
after an uninstall:

```powershell
Get-CimInstance Win32_Process -Filter "Name='node.exe'" |
  Where-Object { $_.CommandLine -like '*pebbly*' } |
  ForEach-Object { taskkill /PID $_.ProcessId /T /F }
```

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
`%APPDATA%\Aseprite\extensions` if you want it gone), and a running bridge exits with its last
client or with the command above.

On Windows the removal can leave the server's process chain behind: the MCP client terminates the
`cmd.exe` it spawned, but the `npx` → `node` → `cmd` → `node` chain below it survives as orphans and
keeps its Aseprite bridge connection. After a `remove_bundle`, check and clean up:

```powershell
Get-CimInstance Win32_Process -Filter "Name='node.exe'" |
  Where-Object { $_.CommandLine -match 'aseprite-ai-artist' } |
  ForEach-Object { Stop-Process -Id $_.ProcessId -Force }
```

Restarting DSH ends them too. Upstream's stdio transport goes through a `.cmd` shim, so no
`command`/`args` shape avoids the chain.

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
- **Windows-tested only.** The Windows `npx` shim path (resolved by the MCP client's cross-spawn) and
  the singleton ports are verified on Windows. Linux/macOS paths are untested by this change.
- **No `pause` / dry-run switch.** The patch always starts the server when the bundle is enabled;
  remove the bundle to stop it.
- **Uninstall may need a manual process sweep (Windows).** See the removal section above: the
  `aseprite-ai-artist serve` chain can outlive `remove_bundle` and must be killed by hand.

## Verifying an install

1. `plugin_manager list_plugins` — `aseprite-mcp` and `aseprite-dsh` rows, enabled.
2. New session, ask for the catalog — the fourteen `aseprite-*` skills are listed.
3. `mcp__aseprite__preflight` with Aseprite open — reports the app, the extension and the sprite.
4. Close Aseprite, call it again — a readable error, session stays alive.
