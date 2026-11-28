import assert from 'node:assert/strict'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import test from 'node:test'

import { PREFIX, apply, loadSkills, rename, splitFrontmatter, withFiles } from '../index.js'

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
