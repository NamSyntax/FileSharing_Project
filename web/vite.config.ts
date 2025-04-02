import { defineConfig } from 'vite'

export default defineConfig({
  server: {
    proxy: {
      '/ws': { target: 'ws://127.0.0.1:5000', ws: true },
      '/healthz': 'http://127.0.0.1:5000',
    },
  },
  build: { target: 'es2022' },
})
