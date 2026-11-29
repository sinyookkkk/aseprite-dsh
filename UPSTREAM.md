# Upstream

- Repository: https://github.com/with-pebbly/aseprite-ai-artist
- Package: `@pebbly/aseprite-ai-artist@0.8.4` (npm)
- Commit: `d1cb4e545610e1eeceb513e3982dce8028c5e1eb` (`gitHead` of the 0.8.4 publish)
- Tarball: `pebbly-aseprite-ai-artist-0.8.4.tgz`, 189 files, `sha512-kbVtS5pzoLEhfjNV44uEiVGjQ+gJjpjUEy/c/kayh+eab6CUYB6SdO2akc1EjV7dMm12lEryUd2Dx34z5ByA9g==`
- License: MIT, © the pebbly authors (see [UPSTREAM-LICENSE.md](UPSTREAM-LICENSE.md))

## Copied verbatim

```
skills/<name>/SKILL.md   for name in animate brief concept draw export fix new palette
                                  review rig shade studio submit tileset   (14 files)
```

These fourteen `SKILL.md` files are byte-identical to the published package. `index.js` rewrites two
things **at load time**, never on disk:

1. `aseprite:<skill>` cross-references become `aseprite-<skill>`, the names this bundle registers.
   Only the fourteen known names are rewritten, so prose that merely contains a colon survives.
2. A preamble names the skill's own absolute directory (upstream packs everything into one
   `SKILL.md` per skill, and the bodies reference sibling material by name), and states the three
   DSH-side differences: tools arrive as `mcp__aseprite__*`, the rulebook is read through
   `read_mcp_resource` rather than a vendored file tree, and the upstream specialist roles
   (`palette-smith`, `rig-builder`, `animation-director`, `pixel-critic`) are not installed as
   subagents here.

Line endings are LF and stay LF: `.gitattributes` marks `skills/**` and the two license files
`-text`, so neither `autocrlf` on commit nor a Windows checkout rewrites a byte, and hashing the
working tree matches the packed tarball on every platform.

## Deliberately not copied

- **The 63 rule files** (`rules/<NN-name>.md`, ~1 MB). They are served by the same MCP server as
  `rules://<NN-name>` resources with `rules://index` as the list, so `read_mcp_resource` reads them
  from the one place upstream keeps them current. Vendoring them would ship a second copy that
  silently drifts; `skill://studio` and the skill bodies already point at `rules://`.
- **`skills/README.md`** — an index for humans, not a skill. It has no frontmatter, so it would
  either fail validation or register as an empty skill.
- **`extension/`, `dist/`, `bin/`** — installed by npm and by
  `npx @pebbly/aseprite-ai-artist install-extension`; the bundle only mounts the server.

## Known upstream defect

`skills/draw/SKILL.md` links to `../../docs/TOOLS.md#font-format`, a path relative to the upstream
repository that is **not shipped in the published package** (no `docs/` directory in the tarball), so
the link is already dead for every npm consumer. The file stays byte-identical; `docs/DETAIL.md`
carries the font-format pointer instead.

## Process lifecycle (Windows)

`npx` is not a program: it is a `cmd.exe` shim that resolves to `node npx-cli.js`, which resolves once
more to `node .../aseprite-ai-artist/dist/cli.js serve`. Observed chain when DSH mounts the server:

```
dsh.exe → cmd.exe /d /s /c "cd /d %LOCALAPPDATA%\aseprite-dsh && node serve.mjs"
        → node serve.mjs (this bundle's launcher)
        → cmd.exe /d /s /c npx -y @pebbly/aseprite-ai-artist@0.8.4 serve
        → node npx-cli.js → cmd.exe /d /s /c aseprite-ai-artist serve
        → node .../cli.js serve → (child, detached) node .../cli.js bridge --plugin-port 9931 --control-port 9932
```

Two upstream behaviours make this chain outlive its owner, and both are handled by the launcher:

- **The bridge is spawned `detached: true`** (`dist/bridge/client.js`, `spawnBridge`), explicitly so it
  "survives this MCP process", and the server re-spawns it after a reconnect. A `taskkill /T` races
  that spawn and leaves the bridge holding both ports.
- **Server generations die on their own.** DSH closes the server's stdin when it reloads the MCP row;
  the server exits cleanly (code 0) and its bridge stays behind, parented to a pid that no longer
  exists.

`bin/serve.mjs` is the answer to both: the client kills its direct child (`cmd.exe`), and the launcher
— a Node process — survives long enough to sweep. It enumerates its own descendants through
`Win32_Process`, kills ancestors before children so a dying server cannot replace its bridge, and also
kills any bridge whose parent pid is gone, which is how a previous generation's leftover is reached
from a later one. It does this on every exit path (parent gone, SIGTERM/SIGINT, and a child that
exited on its own), repeats the sweep three times because a process can appear between a listing and
the kill, and sweeps once at startup for a generation whose launcher was killed with it.

Measured: five install/remove cycles, the chain (7 processes, 2 listening ports) reaches zero
processes and zero ports about 5–8 s after `remove_bundle`, and stays there.

The launcher has to live outside the profile: the patch invokes `node serve.mjs` from
`%LOCALAPPDATA%\aseprite-dsh`, where `index.js` copies it on every plugin load (rewriting it only when
the bytes differ). Inside the profile the path would contain no spaces today but the MCP row would
still have to quote it, and Node's Windows argument escaping turns `"` into `\"`, which `cmd` passes
through literally — that is why the row is the quote-free `cd /d … && node serve.mjs` form.

## Syncing

```sh
npm pack @pebbly/aseprite-ai-artist@<version> --pack-destination _research
# unpack, replace skills/ wholesale, keep the trees LF, then:
node scripts/check.mjs --update
# update the version, gitHead and tarball hash above
```

Never edit the copied files in place: a local change is lost on the next sync, and the pin below
fails CI. Upstream accepts fixes in its own repository.

## SHA-256 of the copied files

`node scripts/check.mjs` recomputes these and fails when a byte moved; `--update` rewrites the block
between the markers.

<!-- hashes:begin -->
```
1239d49fe85493f16352484e04314ddb90bc1e9f2041b310fac866b7a8e49cca  skills/animate/SKILL.md
c76d61b51042f053a63993e81cd8f649f27d17eb4f97e517e407912e50ee498d  skills/brief/SKILL.md
b9a9b001d3747661038090011e690be5defec67ce33757f94e9b11b6c21f8649  skills/concept/SKILL.md
240c8311040812e7c44c279ac2bdd49993651ab855ee009da1c9a7de50f36d96  skills/draw/SKILL.md
e727fcf07feaf5306121f1b315e299810f99208382de7787ed7594d8b4a56387  skills/export/SKILL.md
c9964f130748919b5e1206eaa731f3fea79a931d2473c8e9d59334802e338977  skills/fix/SKILL.md
7c9d9526ddab85bf96f25a770adf1c79bb7cf02e4ce5fe9fd1b40e3fac685a4a  skills/new/SKILL.md
752a0a662fa8048223d2cd88cfc014f5fb0e5c6c5ccb18edb047a8c9472b7cc2  skills/palette/SKILL.md
52330d8db6cad70700a49f63bc9dc0803745ff8f7e72b4fc8b04522e446d258c  skills/review/SKILL.md
eb68b4a6788b5c7a0ccd04096d46570914c8e32a0d717ec1048b8df7099978ad  skills/rig/SKILL.md
972a8479510622a0d85642307cc07dcf76b3e803952888c89fa422452c05e07d  skills/shade/SKILL.md
784d32db669d69725d19c19a04edf2782204596258a4bcc40857220f28467631  skills/studio/SKILL.md
be24bde68eb9f5727a3a07e0dd4eb28fcb742c6a459b8ef91fd95c0b5b10e878  skills/submit/SKILL.md
37ba05403e127dce9f892055cc1750ccc775d17833c547ea871da3ba378fd030  skills/tileset/SKILL.md
```
<!-- hashes:end -->
