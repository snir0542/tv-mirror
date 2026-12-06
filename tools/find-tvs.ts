// Runs the shared TV search (src/discovery.ts) from the PC: npx tsx tools/find-tvs.ts [ip-on-the-tv-network]
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createServer, type Plugin } from 'vite'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const nodePlatform: Plugin = {
  name: 'tv-mirror-node-platform',
  enforce: 'pre',
  resolveId(source, importer) {
    if (source === './platform' && importer && importer.split(path.sep).join('/').includes('/src/')) return path.join(root, 'tools', 'node-platform.ts')
    return null
  },
}
const vite = await createServer({
  root, configFile: false, logLevel: 'error', appType: 'custom',
  server: { middlewareMode: true, hmr: false, ws: false, watch: null },
  plugins: [nodePlatform], resolve: { extensions: ['.ts', '.tsx', '.js'] },
  ssr: { noExternal: ['uni'] }, optimizeDeps: { noDiscovery: true, include: [] },
})
const platform = await vite.ssrLoadModule(path.join(root, 'tools', 'node-platform.ts'))
if (process.argv[2]) platform.hooks.ip = process.argv[2]
const discovery = await vite.ssrLoadModule('/src/discovery.ts')
console.log(`searching around ${platform.localIp()} …`)
const started = Date.now()
discovery.findTvs([], 2, async (tvs: { name: string; host: string; manufacturer: string }[]) => {
  console.log(`${tvs.length} device(s) in ${((Date.now() - started) / 1000).toFixed(1)} s`)
  for (const tv of tvs) console.log(`  ${tv.name} | ${tv.manufacturer} | ${tv.host}`)
  const pick = discovery.pickTv(tvs, null)
  console.log(`would mirror to: ${pick ? `${pick.name} (${pick.host})` : 'nothing'}`)
  await vite.close()
})
