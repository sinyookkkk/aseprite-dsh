/**
 * aseprite-dsh — Aseprite pixel-art workflows for DeepSeek Harness.
 *
 * Registers the fourteen workflows of `@pebbly/aseprite-ai-artist` as host-plane
 * skills, renamed `aseprite-<upstream>` so they read as one family in the
 * catalog and cannot collide with a project's own `draw`/`review`/`new` skills.
 *
 * Two things are rewritten at load time, not on disk:
 *
 *   1. `aseprite:<skill>` cross-references become `aseprite-<skill>`, the names
 *      this bundle actually registers.
 *   2. A preamble names the skill's directory and the DSH-side differences:
 *      tools arrive under `mcp__aseprite__*`, the rulebook is read through
 *      `read_mcp_resource`, and the upstream "specialist" roles are not
 *      installed as subagents here.
 *
 * The `skills/*\/SKILL.md` files are copied verbatim from upstream; see
 * UPSTREAM.md. Do not edit them in place.
 */
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

/** Plugin identity shown in loader diagnostics. */
export const name = 'aseprite-dsh'
/** The skill registry must exist before this plugin activates. */
export const inject = ['skills']

/** Catalog prefix applied to every upstream skill name. */
export const PREFIX = 'aseprite-'

const ROOT = dirname(fileURLToPath(import.meta.url))
const SKILLS_ROOT = join(ROOT, 'skills')
const SOURCE = 'aseprite-dsh'
/** Directory name the launcher is installed under, inside the user's data dir. */
export const LAUNCHER_DIRNAME = 'aseprite-dsh'
const LAUNCHER_SOURCE = join(ROOT, 'bin', 'serve.mjs')

/**
 * Where the stdio launcher is installed for the profile to run.
 *
 * The bundle patch starts `cmd /d /s /c "cd /d %LOCALAPPDATA%\aseprite-dsh && node serve.mjs"`,
 * because a patch file cannot know where it was installed but `cmd.exe` can
 * expand an environment variable. The `cd` form keeps the row quote-free: Node's
 * Windows argument escaping turns a `"` inside an arg into `\"`, which `cmd`
 * takes literally, so a quoted path would silently become a broken module path.
 * `bin/serve.mjs` ships in the package and is copied out on load, so the
 * launcher always matches the bundle version.
 */
export function launcherPath(env = process.env, platform = process.platform) {
  const base =
    env.LOCALAPPDATA ??
    (platform === 'win32'
      ? join(homedir(), 'AppData', 'Local')
      : (env.XDG_DATA_HOME ?? join(homedir(), '.local', 'share')))
  return join(base, LAUNCHER_DIRNAME, 'serve.mjs')
}

/**
 * Copy `bin/serve.mjs` to {@link launcherPath} when it is missing or stale.
 * Returns the installed path. Best-effort: a read-only profile must not stop
 * the skills from registering.
 */
export function ensureLauncher(log = () => {}) {
  const target = launcherPath()
  const source = readFileSync(LAUNCHER_SOURCE, 'utf8')
  let installed = null
  try {
    installed = readFileSync(target, 'utf8')
  } catch {
    installed = null
  }
  if (installed === source) return target
  mkdirSync(dirname(target), { recursive: true })
  writeFileSync(target, source)
  log(`aseprite-dsh: launcher installed at ${target}`)
  return target
}

/** Upstream skill directories, sorted; the source of truth for legal names. */
function skillDirs() {
  return readdirSync(SKILLS_ROOT, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort()
}

/** Split YAML frontmatter from a skill file's body. */
export function splitFrontmatter(text) {
  if (!text.startsWith('---')) return { data: {}, body: text }
  const end = text.indexOf('\n---', 3)
  if (end === -1) return { data: {}, body: text }
  const lines = text.slice(3, end).split(/\r?\n/)
  const data = {}
  for (let i = 0; i < lines.length; i += 1) {
    const match = /^([A-Za-z0-9_-]+):\s*(.*)$/.exec(lines[i])
    if (match === null) continue
    const key = match[1]
    const inline = match[2].trim()
    if (inline !== '' && !/^[|>][-+]?$/.test(inline)) {
      data[key] = inline.replace(/^["']|["']$/g, '')
      continue
    }
    // Block scalar: gather the indented lines that follow, dropping the
    // common indent, then fold per the declared style.
    const block = []
    while (i + 1 < lines.length && (lines[i + 1].trim() === '' || /^[ \t]/.test(lines[i + 1]))) {
      i += 1
      block.push(lines[i])
    }
    while (block.length > 0 && block[block.length - 1].trim() === '') block.pop()
    const indent = Math.min(
      ...block.filter((line) => line.trim() !== '').map((line) => /^[ \t]*/.exec(line)[0].length),
    )
    const dedented = block.map((line) => line.slice(Number.isFinite(indent) ? indent : 0))
    data[key] = (inline.startsWith('>') ? dedented.join(' ') : dedented.join('\n')).trim()
  }
  return { data, body: text.slice(end + 4).replace(/^\s*\n/, '') }
}

/** Collapse a multi-line description into one catalog line. */
function oneLine(text) {
  return text.replace(/\s+/g, ' ').trim()
}

/**
 * Rewrite upstream cross-skill references: `aseprite:draw` -> `aseprite-draw`.
 * Only names this bundle actually ships are rewritten, so prose that merely
 * contains a colon stays untouched.
 */
export function rename(text, names = skillDirs()) {
  return text.replace(/aseprite:([a-z0-9][a-z0-9-]*)/g, (whole, referred) =>
    names.includes(referred) ? `${PREFIX}${referred}` : whole,
  )
}

/** Read the bundled skills, prefixing their names and descriptions. */
export function loadSkills() {
  const skills = []
  for (const entry of readdirSync(SKILLS_ROOT, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue
    const dir = join(SKILLS_ROOT, entry.name)
    const { data, body } = splitFrontmatter(readFileSync(join(dir, 'SKILL.md'), 'utf8'))
    const declared = (data.name ?? '').trim()
    if (declared !== entry.name) {
      throw new Error(`aseprite-dsh: skills/${entry.name}/SKILL.md declares name "${declared}"`)
    }
    const description = oneLine(data.description ?? '')
    if (description === '') throw new Error(`aseprite-dsh: skill "${entry.name}" has no description`)
    if (body.trim() === '') throw new Error(`aseprite-dsh: skill "${entry.name}" is empty`)
    skills.push({ name: `${PREFIX}${entry.name}`, description, body, dir })
  }
  return skills
}

/** Banner prepended to every body: where its files are, and what DSH changes. */
export function withFiles(body, dir) {
  return [
    `> This skill's files live in \`${dir}\`.`,
    '> Read every file this skill names from that directory, and run bundled scripts by their full path.',
    '>',
    '> In DeepSeek Harness the Aseprite tools are the `mcp__aseprite__*` tools: call them by that name.',
    '> The rulebook is not vendored here: read a rule with `read_mcp_resource` (`server: "aseprite"`,',
    '> `uri: "rules://03-silhouette-and-form"`), and `rules://index` lists them all.',
    '> The upstream specialist roles (palette-smith, rig-builder, animation-director, pixel-critic)',
    '> are not installed as subagents: do that work yourself, or hand it to a `subagent`.',
    '',
    body,
  ].join('\n')
}

/** Register the bundled skills on the host plane. */
export function apply(ctx) {
  try {
    ensureLauncher((line) => process.stderr.write(`${line}\n`))
  } catch (error) {
    process.stderr.write(`aseprite-dsh: could not install the launcher: ${String(error)}\n`)
  }
  const names = skillDirs()
  for (const skill of loadSkills()) {
    ctx.skills.register({
      name: skill.name,
      description: skill.description,
      content: withFiles(rename(skill.body, names), skill.dir),
      source: SOURCE,
      invocation: { modelInvocable: true, userInvocable: true },
    })
  }
}
