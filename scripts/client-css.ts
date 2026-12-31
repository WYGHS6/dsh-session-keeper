import { bundle } from 'lightningcss'
import path from 'node:path'
import type { TsdownPlugin } from 'tsdown'

/**
 * Expose scoped CSS classes as virtual JS modules. Each export table has
 * its own source, so it can participate in ordinary bundle mapping.
 * Collect sheets in chunk order, independent of parallel load completion.
 */
export function clientCssModules(): TsdownPlugin {
  const prefix = '\0dsh-css:'
  const styles = new Map<string, string>()
  return {
    name: 'dsh:css-modules',
    resolveId(source, importer) {
      if (importer && source.endsWith('.module.css')) {
        const file = path.relative(process.cwd(), path.resolve(path.dirname(importer), source))
        return prefix + file.split(path.sep).join('/') + '.js'
      }
    },
    load(id) {
      if (!id.startsWith(prefix)) return
      const filename = path.resolve(id.slice(prefix.length, -3))
      this.addWatchFile(filename)
      const result = bundle({ filename, projectRoot: process.cwd(), cssModules: true })
      if (!result.exports) throw new Error('Missing CSS module exports for ' + filename)
      const entries = Object.entries(result.exports).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)
      const classes = Object.fromEntries(entries.map(([key, value]) => [
        key, [value.name, ...value.composes.map(ref => ref.name)].join(' '),
      ]))
      styles.set(id, new TextDecoder().decode(result.code))
      return { code: 'export default ' + JSON.stringify(classes), moduleType: 'js' }
    },
    generateBundle(_, output) {
      const client = output['client.js']
      if (client?.type !== 'chunk') throw new Error('Missing client chunk')
      const source = client.moduleIds.map(id => styles.get(id) ?? '').join('')
      if (!source) throw new Error('No CSS collected for the client')
      this.emitFile({ type: 'asset', fileName: 'style.css', source })
    },
  }
}
