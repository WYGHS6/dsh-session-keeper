/**
 * Assemble the publishable package and pack it.
 *
 * The repository carries the declaration tree and both typert manifests.
 * Read the Host, browser and declarations from this checkout only.
 *
 * Usage: node scripts/pack-release.mjs
 *   -> dist/dsh-session-keeper-<version>.tgz
 */
import fs from 'node:fs/promises'
import path from 'node:path'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

const run = promisify(execFile)
const root = path.resolve(import.meta.dirname, '..')
const dist = path.join(root, 'dist')
await fs.mkdir(dist, { recursive: true })
const stage = await fs.mkdtemp(path.join(dist, 'package-'))

const copy = async (from, to) => {
  await fs.mkdir(path.dirname(to), { recursive: true })
  await fs.copyFile(from, to)
}

const exists = p => fs.access(p).then(() => true, () => false)

const copyDir = async (from, to) => {
  await fs.mkdir(to, { recursive: true })
  for (const entry of await fs.readdir(from, { withFileTypes: true })) {
    if (entry.name === 'backups' || entry.name.includes('.bak')) continue
    const src = path.join(from, entry.name)
    const dst = path.join(to, entry.name)
    if (entry.isDirectory()) await copyDir(src, dst)
    else await copy(src, dst)
  }
}

// Version comes from the release manifest this fork maintains.
const manifest = JSON.parse(await fs.readFile(path.join(root, 'package.upstream.json'), 'utf8'))
const version = manifest.version

if (manifest.version !== JSON.parse(await fs.readFile(path.join(root, 'package.json'), 'utf8')).version) {
  throw new Error('Build and release versions disagree')
}

// 1. The release manifest, carrying this fork's version.
await fs.writeFile(path.join(stage, 'package.json'), JSON.stringify(manifest, null, 2) + '\n')

// Declarations, runtime and descriptors must come from the same build.
const libDst = path.join(stage, 'lib')
await copyDir(path.join(root, 'lib', 'types'), path.join(libDst, 'types'))
for (const entry of manifest.files) {
  if (entry.startsWith('lib/') && !entry.includes('*')) {
    await copy(path.join(root, entry), path.join(stage, entry))
  }
}

// The upstream protocol and legacy module names can refer to the old
// distribution. Two of these strings affect loading and type resolution.
//
//       - `PACKAGE_NAME` in types/invariant.js is the key the plugin registers
//         with `ctx.invariants.register()`, and that key must be unique per
//         package. A stale key collides if the upstream package is ever
//         co-installed.
//       - `... from 'dsh-session-categories/types'` in the .d.ts files is a
//         type-only import, so it breaks consumers' typecheck rather than the
//         runtime.
//
//     Rewrite the distribution name there and leave every `@deepseek-ai/...`
//     specifier alone: those are internal build-time module names, aliased by
//     tsdown and never resolved at install time.
const RENAMES = [
  ["'dsh-session-categories#", "'dsh-session-keeper#"],
  ['"dsh-session-categories#', '"dsh-session-keeper#'],
  ["'dsh-session-categories/types", "'dsh-session-keeper/types"],
  ['"dsh-session-categories/types', '"dsh-session-keeper/types'],
  ["'dsh-session-categories/invariant", "'dsh-session-keeper/invariant"],
  ['"dsh-session-categories/invariant', '"dsh-session-keeper/invariant'],
  ["'dsh-session-categories/src/", "'dsh-session-keeper/src/"],
  ['"dsh-session-categories/src/', '"dsh-session-keeper/src/'],
  ["PACKAGE_NAME = 'dsh-session-categories'", "PACKAGE_NAME = 'dsh-session-keeper'"],
  // lib/invariant.js spells the register() key with double quotes and the
  // upstream scope, which none of the single-quoted rules above match.
  ['"@deepseek-ai/dsh-session-categories"', '"dsh-session-keeper"'],
  ["PACKAGE_NAME = \"@deepseek-ai/dsh-session-categories\"", "PACKAGE_NAME = 'dsh-session-keeper'"],
]
let rewritten = 0
const walkStaged = async (dir) => {
  for (const entry of await fs.readdir(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) { await walkStaged(full); continue }
    if (entry.name.includes('.bak')) continue
    if (!entry.name.endsWith('.js') && !entry.name.endsWith('.d.ts')) continue
    const before = await fs.readFile(full, 'utf8')
    let after = before
    for (const [from, to] of RENAMES) if (after.includes(from)) after = after.split(from).join(to)
    if (after === before) continue
    await fs.writeFile(full, after)
    rewritten += 1
  }
}
await walkStaged(libDst)
console.log(`identity rewritten in ${rewritten} staged file(s)`)

// 4. Docs, license and the patch travel with the package.
for (const extra of ['README.md', 'README.zh.md', 'LICENSE', 'CHANGELOG.md', 'FORK-NOTES.md', 'BUILD.md', 'cordis.patch.yml']) {
  const src = path.join(root, extra)
  if (await exists(src)) await copy(src, path.join(stage, extra))
}
if (await exists(path.join(root, 'docs'))) await copyDir(path.join(root, 'docs'), path.join(stage, 'docs'))

// 5. Confirm every path the manifest promises actually shipped.
const listed = []
for (const entry of manifest.files) {
  if (!entry.includes('*')) { listed.push(entry); continue }
  const dir = path.posix.dirname(entry).replace(/\/\*\*$/, '')
  const ext = entry.endsWith('.d.ts') ? '.d.ts' : path.posix.extname(entry)
  const names = await fs.readdir(path.join(stage, dir), { recursive: true })
  for (const name of names) if (name.endsWith(ext)) listed.push(path.posix.join(dir, name.split(path.sep).join('/')))
}
const missing = []
for (const rel of listed) if (!await exists(path.join(stage, rel))) missing.push(rel)

console.log(`release layout: ${path.basename(root)} -> ${version}`)
console.log(`manifest lists ${listed.length} files; staged under ${path.relative(root, stage)}`)
if (missing.length > 0) {
  console.log('NOT PRESENT:')
  for (const rel of missing) console.log('  - ' + rel)
}

// The stage is a direct child of dist. A fixed relative destination keeps
// spaces and shell metacharacters in the checkout path out of npm.cmd.
const packArgs = ['pack', '--ignore-scripts', '--pack-destination', '..', '--silent']
const packResult = process.platform === 'win32'
  ? await run(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', 'npm.cmd', ...packArgs], { cwd: stage })
  : await run('npm', packArgs, { cwd: stage })
const tarball = path.join(dist, `${manifest.name}-${version}.tgz`)
const stat = await fs.stat(tarball)
console.log(`packed ${path.relative(root, tarball)} (${stat.size} bytes, npm said ${packResult.stdout.trim()})`)

// 7. Verify the tarball carries what the loader needs.
// GNU tar on Windows reads "E:\..." as an rsh host spec and dies with
// "Cannot connect to E" — pass the bare filename with cwd instead.
const { stdout: listing } = await run('tar', ['-tzf', path.basename(tarball)], { cwd: dist })
const entries = listing.split(/\r?\n/).filter(Boolean)
const required = [
  'package/package.json',
  'package/lib/client.js',
  'package/lib/index.js',
  'package/lib/typert.host.js',
  'package/lib/types/index.js',
  'package/lib/types/recycle-types.d.ts',
  'package/lib/typert.remote-client.d.ts',
  'package/cordis.patch.yml',
]
const absent = [...new Set([...required, ...listed.map(name => 'package/' + name)])].filter(name => !entries.includes(name))
console.log(`tarball entries: ${entries.length}`)
if (absent.length > 0) {
  console.log('MISSING FROM TARBALL:', absent.join(', '))
  process.exitCode = 1
} else {
  console.log('tarball carries the manifest, host entry, typert host, types tree, client bundle and patch')
}
if (missing.length > 0) process.exitCode = 1
