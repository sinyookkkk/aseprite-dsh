import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import test from 'node:test'

import { PREFIX, apply, ensureLauncher, launcherPath, loadSkills, rename, splitFrontmatter, withFiles } from '../index.js'

/** Bundle root: this file lives in <root>/test/. */
const ROOT = dirname(dirname(fileURLToPath(import.meta.url)))

/** The fourteen upstream workflows, as shipped. */
const UPSTREAM = [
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

test('frontmatter: flat values, block scalars and body', () => {
  const source = [
    '---',
    'name: demo',
    'title: Demo',
    'description: |',
    '  one line',
    '  two line',
    'license: MIT',
    '---',
    '',
    '# Body',
    '',
  ].join('\n')
  const { data, body } = splitFrontmatter(source)
  assert.equal(data.name, 'demo')
  assert.equal(data.title, 'Demo')
  assert.equal(data.description, 'one line\ntwo line')
  assert.equal(data.license, 'MIT')
  assert.equal(body.trim(), '# Body')
})

test('frontmatter: folded scalar and quoted value', () => {
  const source = [
    '---',
    'description: >',
    '  folded across',
    '  two lines',
    'name: "quoted"',
    '---',
    'Body',
  ].join('\n')
  const { data, body } = splitFrontmatter(source)
  assert.equal(data.description, 'folded across two lines')
  assert.equal(data.name, 'quoted')
  assert.equal(body, 'Body')
})

test('frontmatter: a file without frontmatter passes through', () => {
  const { data, body } = splitFrontmatter('# Body\n')
  assert.deepEqual(data, {})
  assert.equal(body, '# Body\n')
})

test('rename: every cross-skill reference points at a registered name', () => {
  const bodies = loadSkills().map((skill) => skill.body).join('\n')
  const rewritten = rename(bodies)
  assert.ok(bodies.includes('aseprite:'), 'the fixture lost its upstream references')
  assert.ok(!rewritten.includes('aseprite:'), 'an upstream reference survived the rewrite')
  for (const name of UPSTREAM) {
    if (!bodies.includes(`aseprite:${name}`)) continue
    assert.ok(rewritten.includes(`${PREFIX}${name}`), `${PREFIX}${name} is missing after the rewrite`)
  }
})

test('rename: unknown targets and bare prose are left alone', () => {
  const text = 'see aseprite:nonexistent, aseprite: and https://example.com/a:b'
  assert.equal(rename(text, ['draw']), text)
})

test('loadSkills: the fourteen upstream workflows, prefixed', () => {
  const skills = loadSkills()
  assert.equal(skills.length, 14)
  assert.deepEqual(skills.map((skill) => skill.name).sort(), UPSTREAM.map((name) => PREFIX + name).sort())
  for (const skill of skills) {
    assert.ok(skill.name.startsWith(PREFIX))
    assert.ok(!skill.description.includes('\n'), `${skill.name}: description spans lines`)
    assert.ok(skill.description.length > 40, `${skill.name}: description too short`)
    assert.ok(skill.description.length < 1200, `${skill.name}: description too long for a catalog row`)
    assert.ok(skill.body.trim().length > 200, `${skill.name}: body too short`)
    assert.ok(!skill.body.startsWith('---'), `${skill.name}: frontmatter leaked into the body`)
  }
})

test('withFiles: names the directory and the DSH-side differences first', () => {
  const content = withFiles('# Body', 'C:\\skills\\demo')
  assert.ok(content.includes('C:\\skills\\demo'))
  assert.ok(content.includes('mcp__aseprite__'))
  assert.ok(content.includes('read_mcp_resource'))
  assert.ok(content.includes('rules://03-silhouette-and-form'))
  assert.ok(content.includes('subagent'))
  assert.ok(content.indexOf('C:\\skills\\demo') < content.indexOf('# Body'))
})

test('apply: registers fourteen prefixed skills with this bundle as source', () => {
  const registered = []
  apply({ skills: { register: (skill) => registered.push(skill) } })

  assert.equal(registered.length, 14)
  for (const skill of registered) {
    assert.ok(skill.name.startsWith(PREFIX), `${skill.name}: not prefixed`)
    assert.equal(skill.source, 'aseprite-dsh')
    assert.deepEqual(skill.invocation, { modelInvocable: true, userInvocable: true })
    assert.ok(skill.content.includes(join(ROOT, 'skills', skill.name.slice(PREFIX.length))))
    assert.ok(!skill.content.includes('aseprite:'), `${skill.name}: a stale reference survived`)
  }
})

test('launcher: kills the tree oldest-first, sweeps orphans, and repeats', () => {
  const source = readFileSync(join(ROOT, 'bin', 'serve.mjs'), 'utf8')
  // Post-order enumeration is what beats upstream's detached bridge spawn.
  assert.ok(source.includes('ParentProcessId='), 'the launcher cannot enumerate descendants')
  assert.ok(source.includes("'/T'"), 'the launcher lost its taskkill tree fallback')
  assert.ok(source.includes('SWEEP_GAP_MS'), 'the launcher lost its repeated shutdown sweeps')
  assert.ok(source.includes('detached: !isWindows'), 'the POSIX group spawn is missing')
  // A bridge orphaned to a dead server generation needs its own list: no
  // descendant walk from a later generation can reach it.
  assert.ok(source.includes("CommandLine -match 'bridge'"), 'the launcher lost its orphan sweep')
  assert.ok(
    source.includes('-not $ids.ContainsKey([int]$_.ParentProcessId)'),
    'the orphan sweep does not test whether the bridge parent is gone',
  )
  // DSH reloads the MCP row by closing the server's stdin; the server exits and
  // its bridge stays. The child's exit path has to sweep, not just exit.
  assert.ok(
    !/child\.on\('exit'[\s\S]{0,400}?process\.exit\(/.test(source),
    'the child exit path exits without sweeping',
  )
  assert.ok(source.includes('STARTUP_SWEEP_DELAY_MS'), 'the launcher lost its startup orphan sweep')
})

test('launcher: a server that exits on its own is still swept before the launcher exits', () => {
  const base = mkdtempSync(join(tmpdir(), 'aseprite-dsh-exit-'))
  const log = join(base, 'launcher.log')
  try {
    // DSH reloads the MCP row by closing the server's stdin: the server exits
    // normally and its detached bridge stays. The launcher must not just pass
    // the code through — it has to sweep first.
    const result = spawnSync(process.execPath, [join(ROOT, 'bin', 'serve.mjs')], {
      env: {
        ...process.env,
        ASEPRITE_DSH_SERVER_COMMAND: `"${process.execPath}" -e "process.exit(3)"`,
        ASEPRITE_DSH_LAUNCHER_LOG: log,
      },
      encoding: 'utf8',
      timeout: 30_000,
    })
    assert.equal(result.status, 3, `the launcher lost the server's exit code: ${result.stderr}`)
    const text = readFileSync(log, 'utf8')
    assert.match(text, /child exit code=3/, 'the launcher never saw its child exit')
    assert.match(text, /shutdown code=3/, 'the exit path did not shut down')
    assert.match(text, /sweep root=/, 'no sweep ran before the launcher exited')
  } finally {
    rmSync(base, { recursive: true, force: true })
  }
})

test('manifest: the bundle patch and the vendored skills are present', () => {
  const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'))
  assert.equal(pkg.name, 'aseprite-dsh')
  assert.equal(pkg.type, 'module')
  assert.equal(pkg.dsh.bundle.patch, './cordis.patch.yml')
  assert.ok(existsSync(join(ROOT, 'cordis.patch.yml')))
  assert.match(pkg.engines.dsh, /0\.2\.3/)

  const dirs = readdirSync(join(ROOT, 'skills'), { withFileTypes: true })
  for (const entry of dirs) {
    assert.ok(entry.isDirectory(), `skills/${entry.name}: not a directory`)
    assert.ok(existsSync(join(ROOT, 'skills', entry.name, 'SKILL.md')))
  }
})

test('launcher: the MCP row runs the launcher, not npx, and after the host row', () => {
  const patch = readFileSync(join(ROOT, 'cordis.patch.yml'), 'utf8')
  assert.ok(existsSync(join(ROOT, 'bin', 'serve.mjs')), 'bin/serve.mjs is missing')
  assert.match(patch, /command:\s*cmd\b/)
  assert.ok(patch.includes('cd /d %LOCALAPPDATA%\\aseprite-dsh && node serve.mjs'))
  // Node's Windows quoting turns a `"` inside an arg into `\"`, which cmd takes
  // literally: the row must stay quote-free or the launcher never starts.
  assert.ok(!patch.includes('node "'), 'the MCP row must not quote the launcher path')
  assert.ok(!/^\s*command:\s*npx\b/m.test(patch), 'the MCP row still spawns npx directly')
  assert.ok(patch.indexOf('id: aseprite-dsh\n') < patch.indexOf('id: aseprite-mcp\n'))

  const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'))
  assert.ok(pkg.files.includes('bin'), 'package.json: files must ship bin/')
})

test('launcherPath: LOCALAPPDATA wins, POSIX falls back to the XDG data dir', () => {
  assert.equal(launcherPath({ LOCALAPPDATA: 'C:\\Users\\me\\AppData\\Local' }, 'win32'), join('C:\\Users\\me\\AppData\\Local', 'aseprite-dsh', 'serve.mjs'))
  assert.equal(launcherPath({ XDG_DATA_HOME: '/home/me/.share' }, 'linux'), join('/home/me/.share', 'aseprite-dsh', 'serve.mjs'))
})

test('ensureLauncher: installs a byte-identical copy and is idempotent', () => {
  const before = process.env.LOCALAPPDATA
  const base = mkdtempSync(join(tmpdir(), 'aseprite-dsh-'))
  try {
    process.env.LOCALAPPDATA = base
    const target = ensureLauncher()
    assert.equal(target, join(base, 'aseprite-dsh', 'serve.mjs'))
    assert.equal(readFileSync(target, 'utf8'), readFileSync(join(ROOT, 'bin', 'serve.mjs'), 'utf8'))
    const stamp = statSync(target).mtimeMs
    assert.equal(ensureLauncher(), target)
    assert.equal(statSync(target).mtimeMs, stamp, 'a second call rewrote an identical launcher')
    writeFileSync(target, 'stale')
    ensureLauncher()
    assert.equal(readFileSync(target, 'utf8'), readFileSync(join(ROOT, 'bin', 'serve.mjs'), 'utf8'))
  } finally {
    if (before === undefined) delete process.env.LOCALAPPDATA
    else process.env.LOCALAPPDATA = before
    rmSync(base, { recursive: true, force: true })
  }
})
