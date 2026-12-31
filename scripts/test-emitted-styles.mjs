import assert from 'node:assert/strict'
import fs from 'node:fs'
import { test } from 'node:test'
import vm from 'node:vm'

const source = fs.readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8')
test('shipped client mounts all five stylesheets once and consumes their scoped names', () => {
  const tags = []
  const document = {
    querySelector(selector) {
      return tags.find(tag => selector === 'style[data-plugin-css=' + JSON.stringify(tag.dataset.pluginCss) + ']') ?? null
    },
    createElement(name) {
      assert.equal(name, 'style')
      return { dataset: {} }
    },
    head: { appendChild(tag) { tags.push(tag) } },
  }
  let entry
  const window = { __ModuleLoader__: { load(value) { entry = value } } }
  vm.runInNewContext(source, { window, document, console })
  const external = name => name === '@deepseek-ai/dsh-client-store' ? { defineStore: spec => spec } : {}
  entry.factory(external)
  entry.factory(external)
  assert.equal(tags.length, 1)
  assert.equal(tags[0].dataset.pluginCss, 'dsh-session-keeper/style.css')
  const styles = tags[0].textContent
  const prefixes = new Set()
  for (const local of ['dialogContent', 'filterInput', 'draftError', 'modalAction', 'projectRow']) {
    const match = styles.match(new RegExp('\\.([\\w-]+)_' + local + '\\b'))
    assert.ok(match, 'missing ' + local + ' selector')
    assert.ok(source.includes('"' + match[1] + '_' + local + '"'), 'missing ' + local + ' export')
    prefixes.add(match[1])
  }
  assert.equal(prefixes.size, 5)
})
