// Builds the `mupiverter` command (tools/cli.ts) into dist-cli/mupiverter.js: one ES module for Node, with the
// runtime dependencies (sql.js, zip.js) left as imports. `npm run build:cli`.
import fs from 'node:fs'
import { defineConfig } from 'vite'

const { version: base } = JSON.parse(fs.readFileSync(new URL('./package.json', import.meta.url), 'utf8')) as { version: string }
// CI builds carry the commit: 1.0.0+abc1234
const version = process.env.GITHUB_SHA ? `${base}+${process.env.GITHUB_SHA.slice(0, 7)}` : base

export default defineConfig({
  define: { __MUPIVERTER_VERSION__: JSON.stringify(version) },
  build: {
    ssr: 'tools/cli.ts',
    outDir: 'dist-cli',
    emptyOutDir: true,
    target: 'node22',
    minify: false,
    rollupOptions: {
      output: { entryFileNames: 'mupiverter.js', banner: '#!/usr/bin/env node' },
    },
  },
})
