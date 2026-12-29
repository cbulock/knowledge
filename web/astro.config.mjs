import { defineConfig } from 'astro/config'
import { cpSync } from 'node:fs'
// PDF.js resolves named assets relative to a directory, not a Vite hash.
for (const dir of ['cmaps', 'standard_fonts', 'wasm', 'iccs', 'LICENSE']) {
  cpSync(
    new URL('../node_modules/pdfjs-dist/' + dir, import.meta.url),
    new URL('public/pdf-assets/' + dir, import.meta.url),
    { recursive: true },
  )
}
const proxy = { '/api': 'http://127.0.0.1:8080' }
export default defineConfig({
  output: 'static',
  vite: { server: { proxy }, preview: { proxy } },
  integrations: [
    {
      name: 'local-reader-routes',
      hooks: {
        'astro:server:setup': ({ server }) => {
          server.middlewares.use((req, _res, next) => {
            if (req.url?.startsWith('/read/')) req.url = '/'
            next()
          })
        },
      },
    },
  ],
})
