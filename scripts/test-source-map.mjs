import assert from 'node:assert/strict'
import fs from 'node:fs'
import { SourceMap } from 'node:module'
import path from 'node:path'
import { test } from 'node:test'

const lib = path.resolve(import.meta.dirname, '..', 'lib')
const lines = fs.readFileSync(path.join(lib, 'client.js'), 'utf8').split('\n')
const data = JSON.parse(fs.readFileSync(path.join(lib, 'client.js.map'), 'utf8'))
const map = new SourceMap(data)
for (const [name, file] of [
  ['openCategoryDraft', 'sessionActions.ts'],
  ['WorkspaceBrowser', 'WorkspaceBrowser.tsx'],
  ['filterBinBatches', 'binSearch.ts'],
  ['SessionManagerSettings', 'SessionManagerSettings.tsx'],
]) {
  test(name + ' maps to its declaration after CSS inlining', () => {
    const key = 'function ' + name + '('
    const line = lines.findIndex(text => text.includes(key))
    assert.ok(line >= 0, 'missing ' + name)
    const column = lines[line].indexOf(key) + 'function '.length
    const entry = map.findEntry(line, column)
    assert.equal(entry.originalSource?.split('/').at(-1), file)
    const source = data.sourcesContent[data.sources.indexOf(entry.originalSource)]
    const original = source.split('\n')[entry.originalLine]
    assert.ok(original.includes('function ' + name), 'mapped to ' + original)
    assert.equal(entry.originalColumn, original.indexOf(name))
  })
}
