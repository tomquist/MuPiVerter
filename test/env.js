// Loads the vendored sql.js and zip.js in Node, exactly the files the web page uses.
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)))
const require = createRequire(import.meta.url)

export const zip = await import(path.join(root, 'vendor/zip.js/zip.min.js'))
zip.configure({ useWebWorkers: false })

const initSqlJs = require(path.join(root, 'vendor/sql.js/sql-wasm.js'))
export const SQL = await initSqlJs({ locateFile: (f) => path.join(root, 'vendor/sql.js', f) })
