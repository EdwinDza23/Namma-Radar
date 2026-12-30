import { readFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { fileURLToPath } from 'node:url'
import { unpackBusRoutes, type PackedBusRoutes } from '../../src/features/bmtc/bus-network.ts'
import { loadMangaluruProxyConfig } from './config.ts'
import { createMangaluruProxyHandler } from './handler.ts'

const defaultRoutesPath = fileURLToPath(
  new URL('../../public/data/cities/mangaluru/bus/routes.json', import.meta.url),
)

function loadMangaluruRoutes(routesPath: string) {
  const packed = JSON.parse(readFileSync(routesPath, 'utf8')) as PackedBusRoutes
  return unpackBusRoutes(packed).routes
}

const config = loadMangaluruProxyConfig(process.env)
const routesPath = process.env.PROXY_ROUTES_PATH?.trim() || defaultRoutesPath
const routes = loadMangaluruRoutes(routesPath)

const handler = createMangaluruProxyHandler({ config, routes })
const server = createServer((req, res) => {
  void handler(req, res)
})

server.listen(config.port, config.host, () => {
  const activeProviders = Object.values(config.providers)
    .filter((p) => p.configured)
    .map((p) => p.key)
  console.log(
    `[mangaluru-proxy] Listening on http://${config.host}:${config.port} ` +
      `(routes=${routes.length}, configured=${activeProviders.length > 0 ? activeProviders.join(',') : 'none'})`,
  )
})

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, () => {
    server.close(() => process.exit(0))
  })
}
