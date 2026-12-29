import { defineConfig } from 'astro/config'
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
