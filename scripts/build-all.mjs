/**
 * Rebuilds both faces of the plugin and the generated Remote manifest.
 *
 * The plugin has three build products that have to agree with each other:
 * the Web client bundle, the Host service modules, and the typert manifest
 * that tells the client which Remote methods exist. Running them in the wrong
 * order — or forgetting the last step — produces a plugin that loads but
 * cannot call its own new methods, so this script owns the sequence.
 *
 * Run: node scripts/build-all.mjs
 */
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const lib = path.join(root, 'lib')

/**
 * Run one step, failing loudly on a non-zero exit.
 *
 * Use Node directly, including when the executable path contains spaces.
 */
function run(label, command, args) {
  process.stdout.write(`\n=== ${label} ===\n`)
  execFileSync(command, args, { cwd: root, stdio: 'inherit' })
}

// The browser bundles the generated codecs. Emit declarations and update
// both manifests before it reads them, including on the very first build.
const tsdown = fileURLToPath(import.meta.resolve('tsdown/run'))
run('host face', process.execPath, [tsdown, '--config', 'tsdown.host.config.ts'])
run('host declarations', process.execPath, [
  path.join('node_modules', 'typescript', 'bin', 'tsc'), '-p', 'tsconfig.host.json',
  '--noEmit', 'false', '--declaration', '--emitDeclarationOnly',
  '--rootDir', 'packages/workspace/session-categories/src', '--outDir', 'lib/types',
])

// Restore all four upstream manifests from the repository. This also works
// when lib/ is absent, without borrowing an installed plugin or an old build.
for (const file of ['typert.remote-client.js', 'typert.host.js', 'typert.remote-client.d.ts', 'typert.host.d.ts']) {
  fs.copyFileSync(path.join(root, 'seed', file), path.join(lib, file))
}
// Keep legacy deep imports on the same service implementation as the main entry.
for (const module of ['index', 'invariant', 'spec']) {
  fs.writeFileSync(path.join(lib, 'types', module + '.js'), "export * from '../" + module + ".js'\n")
}
fs.copyFileSync(path.join(lib, 'types.js'), path.join(lib, 'types', 'types.js'))
run('inject recycle descriptors', process.execPath, [path.join('scripts', 'inject-recycle-descriptors.mjs')])
run('client face', process.execPath, [tsdown])
run('inline css', process.execPath, [path.join('scripts', 'inline-css.mjs')])

run('verify client bundle', process.execPath, [path.join('scripts', 'verify-build.cjs')])
run('verify client source map', process.execPath, [path.join('scripts', 'test-source-map.mjs')])
run('verify scoped styles', process.execPath, [path.join('scripts', 'test-emitted-styles.mjs')])
run('verify typert manifest', process.execPath, [path.join('scripts', 'verify-typert-manifest.mjs')])
for (const name of ['test-recycle', 'test-recycle-client', 'test-session-visibility', 'test-pin-hoist']) {
  run(name, process.execPath, [path.join('scripts', name + '.mjs')])
}

console.log('\nBUILD_ALL_DONE')
