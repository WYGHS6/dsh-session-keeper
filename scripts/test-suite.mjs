/** Run the offline release checks against this checkout, never a user's installed plugin. */
import { execFileSync } from 'node:child_process'
import path from 'node:path'

const root = path.resolve(import.meta.dirname, '..')
const client = path.join(root, 'lib', 'client.js')
const host = path.join(root, 'lib', 'index.js')
const checks = [
  ['verify-build.cjs'], ['verify-typert-manifest.mjs'],
  ['test-source-map.mjs'], ['test-emitted-styles.mjs'],
  ['test-tree-shim.mjs'], ['test-workspace-tree.mjs'], ['test-session-visibility.mjs'],
  ['test-pin-hoist.mjs'], ['test-session-actions.mjs'], ['test-bin-search.mjs'],
  ['test-menu-render.mjs', client], ['test-session-menu.mjs', client],
  ['verify-shipped-nesting.mjs', client], ['test-inline-css.mjs'],
  ['test-recycle.mjs'], ['test-recycle-client.mjs'],
  ['test-host-service.mjs', host], ['test-category-archive.mjs', host],
]
let failed = 0
for (const [name, ...args] of checks) {
  console.log('\n=== ' + name + ' ===')
  try {
    execFileSync(process.execPath, [path.join('scripts', name), ...args], {
      cwd: root, stdio: 'inherit', timeout: 120_000,
    })
  } catch (error) {
    failed++
    console.error(name + ' failed: ' + error.message)
  }
}
console.log('\nChecks passed: ' + (checks.length - failed) + '/' + checks.length)
if (failed) process.exitCode = 1
