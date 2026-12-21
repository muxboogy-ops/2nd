import express from 'express'
import path from 'node:path'
import fs from 'node:fs'
import { fileURLToPath } from 'node:url'

const __filename = fileURLToPath(import.meta.url)
const __dirname = path.dirname(__filename)

const app = express()
const PORT = Number(process.env.PORT || 3000)

app.get('/api/health', (_req, res) => {
  res.json({ ok: true, app: 'Boogie Replay', mode: 'offline' })
})

async function start() {
  const isProd = process.env.NODE_ENV === 'production'
  const distDir =
    path.basename(__dirname) === 'dist' ? __dirname : path.resolve(__dirname, 'dist')
  const useDist = isProd && fs.existsSync(path.join(distDir, 'index.html'))

  if (useDist) {
    app.use(express.static(distDir))
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'))
    })
  } else {
    const { createServer: createViteServer } = await import('vite')
    const vite = await createViteServer({
      server: { middlewareMode: true, hmr: false, ws: false },
      appType: 'spa'
    })
    app.use(vite.middlewares)
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Boogie Replay (offline server) listening on http://localhost:${PORT}`)
  })
}

start().catch((err) => {
  console.error('Failed to start Boogie Replay server:', err)
  process.exit(1)
})
