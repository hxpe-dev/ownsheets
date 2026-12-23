import { createReadStream, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { defineConfig, type Plugin } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { VitePWA } from 'vite-plugin-pwa'

// Serves the decoders and fonts PDF.js fetches at runtime (see src/lib/pdf.ts).
// The version is part of the path so they can be cached forever.
function pdfjsAssets(): Plugin {
  const root = join(import.meta.dirname, 'node_modules/pdfjs-dist')
  const { version } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as { version: string }
  const files = ['wasm', 'cmaps', 'standard_fonts', 'iccs'].flatMap(dir =>
    readdirSync(join(root, dir))
      .filter(name => !name.startsWith('quickjs')) // PDF scripting, unused here
      .map(name => `${dir}/${name}`),
  )
  return {
    name: 'pdfjs-assets',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const file = req.url?.split('?')[0].split(`/pdfjs-${version}/`)[1]
        if (!file || !files.includes(file)) return next()
        if (file.endsWith('.wasm')) res.setHeader('Content-Type', 'application/wasm')
        if (file.endsWith('.js')) res.setHeader('Content-Type', 'text/javascript')
        createReadStream(join(root, file)).pipe(res)
      })
    },
    generateBundle() {
      for (const file of files) {
        this.emitFile({
          type: 'asset',
          fileName: `pdfjs-${version}/${file}`,
          source: readFileSync(join(root, file)),
        })
      }
    },
  }
}

export default defineConfig({
  plugins: [
    react(),
    tailwindcss(),
    pdfjsAssets(),
    VitePWA({
      registerType: 'autoUpdate',
      includeAssets: ['favicon.svg'],
      workbox: {
        // mjs is the PDF.js worker: without it nothing renders offline
        globPatterns: ['**/*.{js,mjs,css,html}'],
        globIgnores: ['pdfjs-*/**'],
        runtimeCaching: [{
          urlPattern: /\/pdfjs-[\d.]+\//,
          handler: 'CacheFirst',
          options: { cacheName: 'pdfjs-assets' },
        }],
      },
      manifest: {
        name: 'ownSheets',
        short_name: 'ownSheets',
        description: 'Self-hosted sheet music library and performance viewer',
        theme_color: '#080808',
        background_color: '#080808',
        display: 'standalone',
        icons: [
          { src: 'favicon.svg', sizes: 'any', type: 'image/svg+xml' },
        ],
      },
    }),
  ],
})
