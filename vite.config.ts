import { defineConfig } from 'vite'

export default defineConfig({
  // relative asset URLs: the page works under any path (GitHub Pages serves it below /<repo>/)
  base: './',
  build: {
    target: 'es2022',
    // keep the SQLite WebAssembly a file of its own
    assetsInlineLimit: 0,
  },
})
