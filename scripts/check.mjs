#!/usr/bin/env node
/**
 * Repository checks: manifest sanity and the vendored skills' SHA-256 block.
 *
 *   node scripts/check.mjs           # verify, exit 1 on mismatch
 *   node scripts/check.mjs --update  # rewrite the hash block in UPSTREAM.md
 */
import { createHash } from 'node:crypto'
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)))
const UPSTREAM = join(ROOT, 'UPSTREAM.md')
const update = process.argv.includes('--update')
const failures = []

/** The fourteen workflows the bundle registers, in catalog order. */
const SKILLS = [
  'animate',
  'brief',
  'concept',
  'draw',
  'export',
  'fix',
  'new',
  'palette',
  'review',
  'rig',
  'shade',
  'studio',
  'submit',
  'tileset',
]

/** Fail with one line and keep going. */
function check(condition, message) {
  if (!condition) failures.push(message)
}

// ---------------------------------------------------------------- manifests
const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'))
check(pkg.name === 'aseprite-dsh', 'package.json: unexpected name')
check(pkg.type === 'module', 'package.json: type must be module')
check(pkg.dsh?.bundle?.patch === './cordis.patch.yml', 'package.json: dsh.bundle.patch not declared')
check(existsSync(join(ROOT, 'cordis.patch.yml')), 'cordis.patch.yml is missing')
check(typeof pkg.engines?.dsh === 'string', 'package.json: engines.dsh is missing')
check(existsSync(join(ROOT, 'LICENSE')), 'LICENSE is missing')
check(existsSync(join(ROOT, 'UPSTREAM-LICENSE.md')), 'UPSTREAM-LICENSE.md is missing')

// The patch mounts the server, so its config must name the same serverName the
// skill bodies expect (`mcp__aseprite__*`), and the args must pin the upstream
// version whose skills are vendored below.
const patch = readFileSync(join(ROOT, 'cordis.patch.yml'), 'utf8')
check(/serverName:\s*aseprite\b/.test(patch), 'cordis.patch.yml: serverName must be aseprite')
check(patch.includes('@pebbly/aseprite-ai-artist@0.8.4'), 'cordis.patch.yml: upstream version pin is missing')

// The MCP row must start the launcher, not npx: `bin/serve.mjs` is what turns
// "the client killed cmd.exe and left a node chain behind" into a clean stop.
const launcher = join(ROOT, 'bin', 'serve.mjs')
check(existsSync(launcher), 'bin/serve.mjs is missing')
check(pkg.files?.includes('bin'), 'package.json: files must ship bin/')
check(
  /command:\s*cmd\b/.test(patch) && patch.includes('cd /d %LOCALAPPDATA%\\aseprite-dsh && node serve.mjs'),
  'cordis.patch.yml: the MCP row must cd into %LOCALAPPDATA%\\aseprite-dsh and run the launcher',
)
check(!patch.includes('node "'), 'cordis.patch.yml: the launcher path must not be quoted (cmd sees \\" literally)')
check(
  !/^\s*command:\s*npx\b/m.test(patch),
  'cordis.patch.yml: the MCP row must not spawn npx directly (leaves a process chain behind)',
)
// Row order matters: the host row installs the launcher the MCP row runs.
const hostRow = patch.indexOf("id: aseprite-dsh\n")
const mcpRow = patch.indexOf("id: aseprite-mcp\n")
check(hostRow !== -1 && mcpRow !== -1 && hostRow < mcpRow, 'cordis.patch.yml: aseprite-dsh must come before aseprite-mcp')

for (const locale of readdirSync(join(ROOT, 'locale'))) {
  const file = join(ROOT, 'locale', locale)
  const json = JSON.parse(readFileSync(file, 'utf8'))
  check(typeof json.meta?.title === 'string' && json.meta.title !== '', `${locale}: meta.title is missing`)
  check(typeof json.meta?.description === 'string', `${locale}: meta.description is missing`)
  if (json.meta?.detail) {
    check(existsSync(join(ROOT, json.meta.detail)), `${locale}: meta.detail does not exist`)
  }
}
check(existsSync(join(ROOT, 'icon.svg')), 'icon.svg is missing')

// ------------------------------------------------------------ vendored trees
/** Every file under skills/, relative to ROOT, sorted. */
function vendoredFiles(dir = join(ROOT, 'skills'), out = []) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) vendoredFiles(full, out)
    else out.push(relative(ROOT, full).split('\\').join('/'))
  }
  return out.sort()
}

const vendored = vendoredFiles()
const expected = SKILLS.map((name) => `skills/${name}/SKILL.md`)
check(vendored.length === expected.length, `skills/: ${vendored.length} files for ${expected.length} skills`)
for (const file of expected) check(vendored.includes(file), `skills/: ${file} is missing`)
for (const file of vendored) {
  if (!expected.includes(file)) failures.push(`skills/: unexpected file ${file} (upstream ships only SKILL.md per skill)`)
}

// -------------------------------------------------------------- hash block
const BEGIN = '<!-- hashes:begin -->'
const END = '<!-- hashes:end -->'
const text = readFileSync(UPSTREAM, 'utf8')
const begin = text.indexOf(BEGIN)
const end = text.indexOf(END)
check(begin !== -1 && end > begin, 'UPSTREAM.md: the hash markers are missing')
const block = begin !== -1 && end > begin ? text.slice(begin + BEGIN.length, end) : ''
const fenced = /```\n([\s\S]*?)```/.exec(block)
if (!update) check(block !== '' && fenced !== null, 'UPSTREAM.md: the hash markers hold no fenced block')
const rows = (fenced ? fenced[1] : '')
  .split('\n')
  .filter((line) => line.trim() !== '')
  .map((line) => {
    const match = /^(\S+)\s{2}(.+)$/.exec(line)
    return match ? { hash: match[1], path: match[2] } : null
  })
  .filter(Boolean)

const actual = new Map(
  vendored.map((file) => [file, createHash('sha256').update(readFileSync(join(ROOT, file))).digest('hex')]),
)

if (update) {
  const rendered = vendored.map((file) => `${actual.get(file)}  ${file}`).join('\n')
  const next =
    begin !== -1 && end > begin
      ? `${text.slice(0, begin + BEGIN.length)}\n\`\`\`\n${rendered}\n\`\`\`\n${text.slice(end)}`
      : null
  check(next !== null, 'UPSTREAM.md: no hash markers to update')
  if (next !== null) writeFileSync(UPSTREAM, next)
  else failures.push('UPSTREAM.md: add the hash markers first')
} else {
  check(rows.length === vendored.length, `UPSTREAM.md: ${rows.length} hashes for ${vendored.length} files`)
  for (const row of rows) {
    check(actual.has(row.path), `UPSTREAM.md: unknown path ${row.path}`)
    if (actual.has(row.path)) {
      check(actual.get(row.path) === row.hash, `UPSTREAM.md: ${row.path} changed since the pin`)
    }
  }
}

if (failures.length > 0) {
  for (const failure of failures) console.error(`FAIL ${failure}`)
  process.exit(1)
}
console.log(update ? `updated ${vendored.length} hashes` : `ok: ${vendored.length} vendored files match the pin`)
