// sql.js and zip.js in Node: the same packages the web page bundles.
import initSqlJs from 'sql.js'

export { zip } from '../src/zip.ts'

export const SQL = await initSqlJs()
